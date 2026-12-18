import { STUDIO_BRIDGE_PY } from './studioBridgePy';
import type {
  BlenderAddonInfo,
  BlenderAddonPanelSchema,
  BlenderBridgeStatus,
  BlenderColliderInput,
  BlenderWasmBridgeOptions,
  StudioBlendMetadata,
} from './types';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

function createInlineWorkerUrl(): string {
  const source = `
let mod = null;
let bridgeReady = false;

self.onmessage = async (event) => {
  const { id, method, params } = event.data;
  try {
    if (method === 'boot') {
      self.postMessage({ kind: 'status', status: { phase: 'downloading', message: 'Loading studio-bpy.wasm' } });
      importScripts(params.jsUrl);
      const factory = self.createStudioBpyModule;
      if (typeof factory !== 'function') {
        throw new Error('createStudioBpyModule not exported by ' + params.jsUrl);
      }
      self.postMessage({ kind: 'status', status: { phase: 'booting', message: 'Initializing headless Blender WASM' } });
      mod = await factory({
        noInitialRun: true,
        print: (line) => self.postMessage({ kind: 'log', line: String(line) }),
        printErr: (line) => self.postMessage({ kind: 'log', line: String(line) }),
      });
      mod.FS.mkdirTree('/studio/work');
      mod.FS.mkdirTree('/studio/addons');
      mod.FS.writeFile('/studio/studio_bridge.py', params.bridgePy);
      bridgeReady = true;
      self.postMessage({ kind: 'status', status: { phase: 'ready', message: 'Headless Blender WASM ready' } });
      self.postMessage({ id, ok: true, result: { ready: true } });
      return;
    }
    if (!mod || !bridgeReady) {
      throw new Error('Blender WASM kernel is not booted');
    }
    if (method === 'writeFile') {
      mod.FS.writeFile(params.path, new Uint8Array(params.bytes));
      self.postMessage({ id, ok: true, result: { path: params.path } });
      return;
    }
    if (method === 'readFile') {
      const data = mod.FS.readFile(params.path);
      const copy = new Uint8Array(data).buffer;
      self.postMessage({ id, ok: true, result: copy }, [copy]);
      return;
    }
    if (method === 'runPython') {
      const payloadPath = '/studio/work/cmd_out.json';
      const expr = [
        'import sys, json',
        'sys.path.insert(0, "/studio")',
        'import studio_bridge',
        'studio_bridge.install_gpu_shim()',
        params.code,
      ].join('; ');
      mod.callMain(['--background', '--python-expr', expr]);
      let out = null;
      try {
        out = JSON.parse(new TextDecoder().decode(mod.FS.readFile(payloadPath)));
      } catch {
        out = { ok: true };
      }
      self.postMessage({ id, ok: true, result: out });
      return;
    }
    throw new Error('Unknown worker method: ' + method);
  } catch (error) {
    self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
`;
  return URL.createObjectURL(new Blob([source], { type: 'application/javascript' }));
}

export class BlenderWasmBridge {
  private readonly options: BlenderWasmBridgeOptions;
  private worker: Worker | null = null;
  private workerUrl: string | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private status: BlenderBridgeStatus = { phase: 'idle', message: 'Not started' };

  constructor(options: BlenderWasmBridgeOptions) {
    this.options = options;
  }

  getStatus(): BlenderBridgeStatus {
    return this.status;
  }

  async boot(): Promise<void> {
    if (this.worker && this.status.phase === 'ready') return;
    this.workerUrl = createInlineWorkerUrl();
    this.worker = new Worker(this.workerUrl);
    this.worker.onmessage = (event) => this.handleWorkerMessage(event.data);
    this.worker.onerror = (event) => {
      this.emitStatus({ phase: 'error', message: event.message, error: event.message });
    };
    await this.call('boot', {
      jsUrl: this.options.assets.jsUrl,
      wasmZstUrl: this.options.assets.wasmZstUrl,
      assetsTarZstUrl: this.options.assets.assetsTarZstUrl,
      bridgePy: STUDIO_BRIDGE_PY,
    });
  }

  async openBlend(bytes: ArrayBuffer, fileName = 'scene.blend'): Promise<{ metadata: StudioBlendMetadata | null; objects: string[] }> {
    const targetPath = `/studio/work/${fileName}`;
    await this.call('writeFile', { path: targetPath, bytes }, [bytes]);
    const code = `open('/studio/work/cmd_out.json','w').write(json.dumps(studio_bridge.open_blend(${JSON.stringify(targetPath)})))`;
    return (await this.call('runPython', { code })) as { metadata: StudioBlendMetadata | null; objects: string[] };
  }

  async saveBlend(metadata?: StudioBlendMetadata, fileName = 'scene.blend'): Promise<ArrayBuffer> {
    const targetPath = `/studio/work/${fileName}`;
    const code = `open('/studio/work/cmd_out.json','w').write(json.dumps(studio_bridge.save_blend(${JSON.stringify(targetPath)}, ${JSON.stringify(metadata ?? null)})))`;
    await this.call('runPython', { code });
    return (await this.call('readFile', { path: targetPath })) as ArrayBuffer;
  }

  async installAddonZip(bytes: ArrayBuffer, zipName = 'addon.zip'): Promise<{ installedRoots: string[] }> {
    const zipPath = `/studio/work/${zipName}`;
    await this.call('writeFile', { path: zipPath, bytes }, [bytes]);
    const code = `open('/studio/work/cmd_out.json','w').write(json.dumps(studio_bridge.install_addon_zip(${JSON.stringify(zipPath)})))`;
    return (await this.call('runPython', { code })) as { installedRoots: string[] };
  }

  async setAddonEnabled(moduleName: string, enabled: boolean): Promise<void> {
    const code = `open('/studio/work/cmd_out.json','w').write(json.dumps(studio_bridge.set_addon_enabled(${JSON.stringify(moduleName)}, ${enabled ? 'True' : 'False'})))`;
    await this.call('runPython', { code });
  }

  async listAddons(): Promise<BlenderAddonInfo[]> {
    const code = `open('/studio/work/cmd_out.json','w').write(json.dumps(studio_bridge.list_addons()))`;
    return (await this.call('runPython', { code })) as BlenderAddonInfo[];
  }

  async setProperty(path: string, prop: string, value: string | number | boolean): Promise<void> {
    const code = `open('/studio/work/cmd_out.json','w').write(json.dumps(studio_bridge.set_property(${JSON.stringify(path)}, ${JSON.stringify(prop)}, ${JSON.stringify(value)})))`;
    await this.call('runPython', { code });
  }

  async invokeOperator(operatorId: string, args?: Record<string, unknown>, activeName?: string): Promise<void> {
    const code = `open('/studio/work/cmd_out.json','w').write(json.dumps(studio_bridge.invoke_operator(${JSON.stringify(operatorId)}, ${JSON.stringify(args ?? {})}, ${JSON.stringify(activeName ?? null)})))`;
    await this.call('runPython', { code });
  }

  async syncCollider(collider: BlenderColliderInput): Promise<void> {
    const posBuf = collider.positions.slice().buffer;
    const idxBuf = collider.indices.slice().buffer;
    await this.call('writeFile', { path: '/studio/work/collider_pos.bin', bytes: posBuf }, [posBuf]);
    await this.call('writeFile', { path: '/studio/work/collider_idx.bin', bytes: idxBuf }, [idxBuf]);
    const code = `import numpy as _np; open('/studio/work/cmd_out.json','w').write(json.dumps(studio_bridge.sync_collider_mesh(${JSON.stringify(collider.name)}, _np.fromfile('/studio/work/collider_pos.bin', dtype=_np.float32), _np.fromfile('/studio/work/collider_idx.bin', dtype=_np.uint32))))`;
    await this.call('runPython', { code });
  }

  async listPanels(): Promise<BlenderAddonPanelSchema[]> {
    return [];
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    if (this.workerUrl) {
      URL.revokeObjectURL(this.workerUrl);
      this.workerUrl = null;
    }
    for (const req of this.pending.values()) {
      req.reject(new Error('BlenderWasmBridge disposed'));
    }
    this.pending.clear();
  }

  private emitStatus(next: BlenderBridgeStatus): void {
    this.status = next;
    this.options.onStatusChange?.(next);
  }

  private handleWorkerMessage(msg: Record<string, unknown>): void {
    if (msg.kind === 'status' && msg.status) {
      this.emitStatus(msg.status as BlenderBridgeStatus);
      return;
    }
    if (msg.kind === 'log' && typeof msg.line === 'string') {
      this.options.onLog?.(msg.line);
      return;
    }
    const id = msg.id as number | undefined;
    if (typeof id !== 'number') return;
    const req = this.pending.get(id);
    if (!req) return;
    this.pending.delete(id);
    if (msg.ok) {
      req.resolve(msg.result);
    } else {
      req.reject(new Error(String(msg.error ?? 'Unknown worker error')));
    }
  }

  private call(method: string, params: Record<string, unknown>, transfer: Transferable[] = []): Promise<unknown> {
    if (!this.worker) return Promise.reject(new Error('Worker not initialized'));
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage({ id, method, params }, transfer);
    });
  }
}
