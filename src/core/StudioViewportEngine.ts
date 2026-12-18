import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  computeFitDistanceForBox,
  computeVisibleObjectBounds,
  syncCameraClipAndControlsForFocus,
} from './studioCameraFocus';
import type {
  StudioPlugin,
  StudioPluginContext,
  StudioPluginInstance,
  StudioPointerEventContext,
} from '../plugin';
import type {
  CameraBasisState,
  CameraPreset,
  CameraViewKey,
  ManipMode,
  ModelTransformSnapshot,
  ProjectionMode,
  StudioEngineCallbacks,
  StudioEnvironmentSettings,
  StudioViewportEngineOptions,
  WebGPUBackendKind,
} from '../types';

interface CameraTransition {
  active: boolean;
  targetPos: THREE.Vector3;
  targetLookAt: THREE.Vector3;
  targetUp: THREE.Vector3;
  targetOrthoZoom: number;
}

interface InternalWebGPUBackend {
  isWebGPUBackend?: boolean;
  device?: {
    lost?: Promise<{ reason?: string; message?: string }>;
  };
  gl?: WebGL2RenderingContext;
}

const _camMatrix = new THREE.Matrix4();
const _sunDir = new THREE.Vector3(0.45, 0.72, 0.52).normalize();
const _offsetVec = new THREE.Vector3();
const _spherical = new THREE.Spherical();
const _box = new THREE.Box3();
const _boxCenter = new THREE.Vector3();
const _boxSize = new THREE.Vector3();
const _rayMouse = new THREE.Vector2();

function detectSoftwareRasterizer(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2');
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(
      size * 0.5,
      size * 0.5,
      size * 0.06,
      size * 0.5,
      size * 0.5,
      size * 0.5
    );
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.52)');
    grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.2)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class StudioViewportEngine {
  private container: HTMLElement;
  private callbacks: StudioEngineCallbacks;
  private isSoftwareGl: boolean;
  private preCreatedRenderer: boolean;
  private onBeforeLiteRender?: StudioViewportEngineOptions['onBeforeLiteRender'];
  private liteEnvironment: THREE.Texture | null = null;
  private liteChromeVisible = true;

  private renderer: THREE.WebGPURenderer;
  private rendererReady = false;
  private readyPromise: Promise<void>;
  private backendKind: WebGPUBackendKind = 'initializing';

  private scene: THREE.Scene;
  private perspCamera: THREE.PerspectiveCamera;
  private orthoCamera: THREE.OrthographicCamera;
  private activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private projection: ProjectionMode = 'perspective';
  private viewKey: CameraViewKey = 'perspective';

  private orbitControls: OrbitControls;
  private transformControls: TransformControls;
  private transformHelper: THREE.Object3D;
  private customGizmoTarget: THREE.Object3D | null = null;
  private wasTransformDragging = false;

  private keyLight: THREE.DirectionalLight;
  private liteAuxLights: THREE.Light[] = [];
  private currentSunDir = new THREE.Vector3(0.45, 0.72, 0.52).normalize();
  private customRenderFrame: ((nowMs: number, dt: number) => void) | null = null;
  private customResize: ((width: number, height: number) => void) | null = null;
  private gridGroup: THREE.Group;
  private splitIndicatorLine: THREE.Line;

  private subjectRoot: THREE.Group;
  private leftClipGroup: THREE.Group;
  private rightClipGroup: THREE.Group;
  private leftClipWrapper: THREE.ClippingGroup | null = null;
  private rightClipWrapper: THREE.ClippingGroup | null = null;
  private defaultFallbackGroup: THREE.Group;
  private clipRightPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
  private clipLeftPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);

  private gltfLoader = new GLTFLoader();
  private raycaster = new THREE.Raycaster();
  private envSettings: StudioEnvironmentSettings;
  private manipMode: ManipMode = 'orbit';

  private pluginContext: StudioPluginContext;
  private plugins: Array<{
    id: string;
    instance: StudioPluginInstance<unknown>;
  }> = [];

  private resizeObserver: ResizeObserver;
  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private disposed = false;
  private loadGeneration = 0;
  private lastTickTime = performance.now();
  private lastBasisEmit = 0;

  private transition: CameraTransition = {
    active: false,
    targetPos: new THREE.Vector3(),
    targetLookAt: new THREE.Vector3(),
    targetUp: new THREE.Vector3(0, 1, 0),
    targetOrthoZoom: 1,
  };

  constructor(
    container: HTMLElement,
    initialEnv: StudioEnvironmentSettings,
    callbacks: StudioEngineCallbacks,
    options?: StudioViewportEngineOptions
  ) {
    this.container = container;
    this.envSettings = { ...initialEnv };
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareRasterizer();
    this.preCreatedRenderer = Boolean(options?.renderer);
    this.onBeforeLiteRender = options?.onBeforeLiteRender;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const aspect = width / height;

    this.renderer =
      options?.renderer ??
      new THREE.WebGPURenderer({
        antialias: !this.isSoftwareGl,
        powerPreference: 'high-performance',
      });
    this.configureRendererCanvas(width, height);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#191b20');
    this.scene.fog = new THREE.FogExp2('#191b20', 0.035);

    this.perspCamera = new THREE.PerspectiveCamera(38, aspect, 0.01, 200);
    this.perspCamera.position.set(0.42, 1.08, 2.38);

    const frustum = 2.4;
    this.orthoCamera = new THREE.OrthographicCamera(
      (-frustum * aspect) / 2,
      (frustum * aspect) / 2,
      frustum / 2,
      -frustum / 2,
      -50,
      100
    );
    this.orthoCamera.position.copy(this.perspCamera.position);
    this.activeCamera = this.perspCamera;

    const hemiLight = new THREE.HemisphereLight('#a2bce8', '#23262e', 0.65);
    this.scene.add(hemiLight);
    this.liteAuxLights.push(hemiLight);

    this.keyLight = new THREE.DirectionalLight('#fff4e4', 2.2);
    this.updateSunDirection(
      initialEnv.sunAzimuth,
      initialEnv.sunElevation,
      false
    );
    this.keyLight.castShadow = !this.isSoftwareGl;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.camera.near = 0.5;
    this.keyLight.shadow.camera.far = 16;
    const d = 2.2;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.02;
    this.scene.add(this.keyLight);

    const fillLight = new THREE.DirectionalLight('#8eb4ff', 0.72);
    fillLight.position.set(-3.5, 2.2, -1.8);
    this.scene.add(fillLight);
    this.liteAuxLights.push(fillLight);

    const rimLight = new THREE.DirectionalLight('#ffd9b3', 0.9);
    rimLight.position.set(0.4, 2.6, -3.6);
    this.scene.add(rimLight);
    this.liteAuxLights.push(rimLight);

    this.gridGroup = this.buildStudioFloor();
    if (typeof options?.floorY === 'number') {
      this.gridGroup.position.y = options.floorY;
    }
    this.gridGroup.visible = initialEnv.showGrid;
    this.scene.add(this.gridGroup);

    this.subjectRoot = new THREE.Group();
    this.subjectRoot.name = 'StudioSubjectRoot';
    this.scene.add(this.subjectRoot);

    this.leftClipGroup = new THREE.Group();
    this.leftClipGroup.name = 'StudioLeftClipGroup';
    this.subjectRoot.add(this.leftClipGroup);

    this.rightClipGroup = new THREE.Group();
    this.rightClipGroup.name = 'StudioRightClipGroup';
    this.subjectRoot.add(this.rightClipGroup);

    this.defaultFallbackGroup = new THREE.Group();
    this.defaultFallbackGroup.name = 'StudioDefaultAssetGroup';
    this.subjectRoot.add(this.defaultFallbackGroup);

    const splitGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0.02, 0.48),
      new THREE.Vector3(0, 1.88, 0.48),
      new THREE.Vector3(0, 1.88, -0.48),
      new THREE.Vector3(0, 0.02, -0.48),
      new THREE.Vector3(0, 0.02, 0.48),
    ]);
    const splitLineMat = new THREE.LineBasicNodeMaterial({
      color: '#f58220',
      transparent: true,
      opacity: 0.55,
    });
    this.splitIndicatorLine = new THREE.Line(splitGeo, splitLineMat);
    this.splitIndicatorLine.visible = false;
    this.scene.add(this.splitIndicatorLine);

    this.transformControls = new TransformControls(
      this.activeCamera,
      this.renderer.domElement
    );
    this.transformControls.setSize(0.78);
    this.transformControls.enabled = false;
    this.transformHelper = this.transformControls.getHelper();
    this.transformHelper.visible = false;
    this.scene.add(this.transformHelper);

    this.orbitControls = new OrbitControls(
      this.activeCamera,
      this.renderer.domElement
    );
    this.orbitControls.target.set(0, 0.96, 0);
    this.orbitControls.enableDamping = !this.isSoftwareGl;
    this.orbitControls.dampingFactor = 0.09;
    this.orbitControls.rotateSpeed = 0.85;
    this.orbitControls.zoomSpeed = 1.05;
    this.orbitControls.panSpeed = 0.85;
    this.orbitControls.minDistance = 0.12;
    this.orbitControls.maxDistance = 14;
    this.orbitControls.screenSpacePanning = true;
    this.orbitControls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.ROTATE,
      RIGHT: THREE.MOUSE.PAN,
    };
    this.orbitControls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };
    this.orbitControls.update();

    this.pluginContext = this.createPluginContext();

    this.bindEvents();
    this.applyEnvironmentSettings(initialEnv);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.emitCameraBasis(true);

    this.readyPromise = this.initializeWebGPU();
  }

  private configureRendererCanvas(width: number, height: number): void {
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2)
    );
    this.renderer.setSize(width, height);
    if (!this.preCreatedRenderer) {
      this.renderer.shadowMap.enabled = !this.isSoftwareGl;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }
    this.renderer.domElement.className =
      'block w-full h-full outline-none touch-none select-none';
    if (this.renderer.domElement.parentElement !== this.container) {
      this.container.appendChild(this.renderer.domElement);
    }
  }

  private async initializeWebGPU(): Promise<void> {
    try {
      if (!this.preCreatedRenderer) {
        await this.renderer.init();
      }
      if (this.disposed) return;

      const backend = this.renderer.backend as unknown as InternalWebGPUBackend;
      this.backendKind = backend?.isWebGPUBackend
        ? 'webgpu'
        : 'webgl2-fallback';
      this.callbacks.onBackendReady?.(this.backendKind);

      if (backend?.device?.lost) {
        void backend.device.lost.then((info) => {
          if (this.disposed || info?.reason === 'destroyed') return;
          void this.recoverFromDeviceLoss();
        });
      }

      if (!this.preCreatedRenderer) {
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
        this.liteEnvironment = envRT.texture;
        this.scene.environment = this.liteEnvironment;
        pmrem.dispose();
      }

      this.rendererReady = true;
      this.requestRender();
    } catch (err) {
      if (this.disposed) return;
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to initialize WebGPU renderer';
      this.callbacks.onLoadingChange?.(false, msg);
    }
  }

  private async recoverFromDeviceLoss(): Promise<void> {
    if (this.disposed) return;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.renderBusy = false;
    this.rendererReady = false;

    const oldCanvas = this.renderer.domElement;
    this.unbindCanvasEvents(oldCanvas);
    try {
      this.renderer.dispose();
    } catch {
      // Ignore disposal errors on lost GPU device
    }
    if (oldCanvas.parentElement === this.container) {
      this.container.removeChild(oldCanvas);
    }

    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.renderer = new THREE.WebGPURenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2)
    );
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.className =
      'block w-full h-full outline-none touch-none select-none';
    this.container.appendChild(this.renderer.domElement);

    this.orbitControls.domElement = this.renderer.domElement;
    this.orbitControls.connect(this.renderer.domElement);
    this.transformControls.domElement = this.renderer.domElement;
    this.transformControls.connect(this.renderer.domElement);
    this.bindCanvasEvents(this.renderer.domElement);

    await this.initializeWebGPU();
  }

  public waitUntilReady(): Promise<void> {
    return this.readyPromise;
  }

  public getBackendKind(): WebGPUBackendKind {
    return this.backendKind;
  }

  public registerPlugin<TApi>(plugin: StudioPlugin<TApi>): TApi {
    const existing = this.plugins.find((p) => p.id === plugin.id);
    if (existing) {
      return existing.instance.api as TApi;
    }
    const instance = plugin.activate(this.pluginContext);
    this.plugins.push({
      id: plugin.id,
      instance: instance as StudioPluginInstance<unknown>,
    });
    instance.onSunDirectionChange?.(this.currentSunDir);
    return instance.api as TApi;
  }

  public unregisterPlugin(id: string): void {
    const idx = this.plugins.findIndex((p) => p.id === id);
    if (idx < 0) return;
    const [removed] = this.plugins.splice(idx, 1);
    removed.instance.dispose?.();
    this.requestRender();
  }

  public getPlugin<TApi>(id: string): TApi | null {
    const found = this.plugins.find((p) => p.id === id);
    return found ? (found.instance.api as TApi) : null;
  }

  private createPluginContext(): StudioPluginContext {
    return {
      engine: this,
      scene: this.scene,
      subjectRoot: this.subjectRoot,
      leftClipGroup: this.leftClipGroup,
      rightClipGroup: this.rightClipGroup,
      getActiveCamera: () => this.activeCamera,
      getPerspCamera: () => this.perspCamera,
      getOrthoCamera: () => this.orthoCamera,
      getProjection: () => this.projection,
      getManipMode: () => this.manipMode,
      isSoftwareRasterizer: () => this.isSoftwareGl,
      getSunDirection: (target = new THREE.Vector3()) =>
        target.copy(this.currentSunDir),
      setOrbitEnabled: (enabled: boolean) => {
        this.orbitControls.enabled = enabled;
      },
      setCanvasCursor: (cursor: string) => {
        this.renderer.domElement.style.cursor = cursor;
      },
      setSplitPlane: (enabled: boolean, positionX: number) => {
        this.setSplitPlane(enabled, positionX);
      },
      attachCustomGizmo: (
        target: THREE.Object3D,
        mode: 'translate' | 'rotate' | 'scale' = 'translate',
        size = 0.62
      ) => {
        this.customGizmoTarget = target;
        this.transformControls.setMode(mode);
        this.transformControls.setSize(size);
        this.transformControls.enabled = true;
        this.transformHelper.visible = true;
        if (this.transformControls.object !== target) {
          this.transformControls.attach(target);
        }
        this.requestRender();
      },
      detachCustomGizmo: () => {
        this.customGizmoTarget = null;
        this.syncDefaultManipGizmo();
        this.requestRender();
      },
      isTransformGizmoHovered: () => this.transformControls.axis !== null,
      isTransformGizmoDragging: () => this.wasTransformDragging,
      getTransformGizmoObject: () => this.transformControls.object,
      frameSubject: () => this.frameModel(),
      requestRender: () => this.requestRender(),
    };
  }

  private buildStudioFloor(): THREE.Group {
    const group = new THREE.Group();

    const grid = new THREE.GridHelper(10, 10, '#343943', '#23262d');
    const gridMat = grid.material as THREE.Material;
    gridMat.transparent = true;
    gridMat.opacity = 0.65;
    gridMat.depthWrite = false;
    group.add(grid);

    const shadowMat = new THREE.MeshBasicNodeMaterial({
      map: createContactShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.72,
    });
    const shadowPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(1.9, 1.9),
      shadowMat
    );
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = 0.002;
    group.add(shadowPlane);

    return group;
  }

  private bindCanvasEvents(canvas: HTMLCanvasElement): void {
    canvas.addEventListener('pointerdown', this.onCanvasPointerDown, true);
    canvas.addEventListener('pointerleave', this.onCanvasPointerLeave);
    canvas.addEventListener('contextmenu', this.onContextMenu);
  }

  private unbindCanvasEvents(canvas: HTMLCanvasElement): void {
    canvas.removeEventListener('pointerdown', this.onCanvasPointerDown, true);
    canvas.removeEventListener('pointerleave', this.onCanvasPointerLeave);
    canvas.removeEventListener('contextmenu', this.onContextMenu);
  }

  private bindEvents(): void {
    this.orbitControls.addEventListener('start', () => {
      this.transition.active = false;
    });

    this.orbitControls.addEventListener('change', () => {
      this.emitCameraBasis(false);
      this.requestRender();
    });

    this.transformControls.addEventListener('dragging-changed', (event) => {
      const dragging = Boolean(event.value);
      this.orbitControls.enabled = !dragging;
      if (dragging) {
        this.wasTransformDragging = true;
      } else if (this.wasTransformDragging) {
        this.wasTransformDragging = false;
        const obj = this.transformControls.object;
        if (obj && this.customGizmoTarget && obj === this.customGizmoTarget) {
          for (const p of this.plugins) {
            p.instance.onTransformGizmoCommit?.(obj);
          }
        } else {
          this.callbacks.onTransformCommit?.(this.getModelTransform());
        }
      }
      this.requestRender();
    });

    this.transformControls.addEventListener('change', () => {
      const obj = this.transformControls.object;
      if (obj && this.customGizmoTarget && obj === this.customGizmoTarget) {
        for (const p of this.plugins) {
          p.instance.onTransformGizmoChange?.(obj);
        }
      }
      this.requestRender();
    });

    this.bindCanvasEvents(this.renderer.domElement);
    window.addEventListener('pointermove', this.onWindowPointerMove);
    window.addEventListener('pointerup', this.onWindowPointerUp);
  }

  private buildPointerContext(e: PointerEvent): StudioPointerEventContext {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    const insideCanvas =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;

    _rayMouse.x = (localX / width) * 2 - 1;
    _rayMouse.y = -(localY / height) * 2 + 1;
    this.raycaster.setFromCamera(_rayMouse, this.activeCamera);

    return {
      clientX: e.clientX,
      clientY: e.clientY,
      localX,
      localY,
      insideCanvas,
      width,
      height,
      button: e.button,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      raycaster: this.raycaster,
    };
  }

  private onCanvasPointerDown = (e: PointerEvent): void => {
    if (this.plugins.length === 0) return;
    const ptr = this.buildPointerContext(e);
    for (const p of this.plugins) {
      if (p.instance.onPointerDown?.(e, ptr)) {
        return;
      }
    }
  };

  private onWindowPointerMove = (e: PointerEvent): void => {
    if (this.plugins.length === 0) return;
    const ptr = this.buildPointerContext(e);
    for (const p of this.plugins) {
      if (p.instance.onPointerMove?.(e, ptr)) {
        return;
      }
    }
  };

  private onWindowPointerUp = (e: PointerEvent): void => {
    if (this.plugins.length === 0) return;
    const ptr = this.buildPointerContext(e);
    for (const p of this.plugins) {
      p.instance.onPointerUp?.(e, ptr);
    }
  };

  private onCanvasPointerLeave = (): void => {
    for (const p of this.plugins) {
      p.instance.onPointerLeave?.();
    }
  };

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  public async loadModelFromUrl(url: string, labelName: string): Promise<void> {
    if (this.disposed) return;
    const reqId = ++this.loadGeneration;
    this.callbacks.onLoadingChange?.(true, null);
    try {
      const gltf = await new Promise<{ scene: THREE.Group }>(
        (resolve, reject) => {
          this.gltfLoader.load(url, resolve, undefined, reject);
        }
      );
      if (this.disposed || reqId !== this.loadGeneration) return;
      const ingested = await this.ingestLoadedScene(gltf.scene, labelName, reqId);
      if (ingested && !this.disposed && reqId === this.loadGeneration) {
        this.callbacks.onLoadingChange?.(false, null);
      }
    } catch (err) {
      if (this.disposed || reqId !== this.loadGeneration) return;
      const msg =
        err instanceof Error ? err.message : 'Failed to load GLB model';
      this.callbacks.onLoadingChange?.(false, msg);
    }
  }

  public async loadModelFromFile(file: File): Promise<void> {
    if (this.disposed) return;
    const reqId = ++this.loadGeneration;
    this.callbacks.onLoadingChange?.(true, null);
    try {
      const buffer = await file.arrayBuffer();
      if (this.disposed || reqId !== this.loadGeneration) return;
      const gltf = await new Promise<{ scene: THREE.Group }>(
        (resolve, reject) => {
          this.gltfLoader.parse(buffer, '', resolve, reject);
        }
      );
      if (this.disposed || reqId !== this.loadGeneration) return;
      const ingested = await this.ingestLoadedScene(gltf.scene, file.name, reqId);
      if (ingested && !this.disposed && reqId === this.loadGeneration) {
        this.callbacks.onLoadingChange?.(false, null);
      }
    } catch (err) {
      if (this.disposed || reqId !== this.loadGeneration) return;
      const msg =
        err instanceof Error ? err.message : 'Failed to read GLB file';
      this.callbacks.onLoadingChange?.(false, msg);
    }
  }

  public async ingestObject3D(
    rawScene: THREE.Object3D,
    name: string
  ): Promise<void> {
    if (this.disposed) return;
    const reqId = ++this.loadGeneration;
    await this.ingestLoadedScene(rawScene, name, reqId);
  }

  private async ingestLoadedScene(
    rawScene: THREE.Object3D,
    name: string,
    reqId: number
  ): Promise<boolean> {
    if (this.disposed || reqId !== this.loadGeneration) return false;
    await new Promise((r) => globalThis.setTimeout(r, 16));
    if (this.disposed || reqId !== this.loadGeneration) return false;

    this.resetModelTransform(false);
    this.clearDefaultFallbackGroup();

    if (this.plugins.length > 0) {
      for (const p of this.plugins) {
        await p.instance.onModelLoaded?.(rawScene, name);
        if (this.disposed || reqId !== this.loadGeneration) return false;
      }
    } else {
      // Zero-plugin standalone workspace fallback: normalize asset to 1.8m studio height
      const clone = rawScene.clone(true);
      _box.setFromObject(clone);
      if (!_box.isEmpty()) {
        _box.getSize(_boxSize);
        _box.getCenter(_boxCenter);
        const maxDim = Math.max(0.001, _boxSize.x, _boxSize.y, _boxSize.z);
        const scale = 1.8 / maxDim;
        clone.scale.multiplyScalar(scale);
        clone.updateMatrixWorld(true);
        _box.setFromObject(clone);
        _box.getCenter(_boxCenter);
        clone.position.set(-_boxCenter.x, -_box.min.y, -_boxCenter.z);
      }
      clone.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.castShadow = !this.isSoftwareGl;
          child.receiveShadow = true;
        }
      });
      this.defaultFallbackGroup.add(clone);
    }

    this.callbacks.onModelIngested?.(name);
    this.frameModel();
    return true;
  }

  private clearDefaultFallbackGroup(): void {
    while (this.defaultFallbackGroup.children.length > 0) {
      const child = this.defaultFallbackGroup.children[0];
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry?.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            obj.material?.dispose();
          }
        }
      });
      this.defaultFallbackGroup.remove(child);
    }
  }

  public applyEnvironmentSettings(
    patch: Partial<StudioEnvironmentSettings>
  ): void {
    this.envSettings = { ...this.envSettings, ...patch };
    this.gridGroup.visible = this.liteChromeVisible && this.envSettings.showGrid;
    this.updateSunDirection(
      this.envSettings.sunAzimuth,
      this.envSettings.sunElevation,
      true
    );
    this.setSplitPlane(
      this.envSettings.splitEnabled,
      this.envSettings.splitPosition
    );
    this.requestRender();
  }

  public setSplitPlane(enabled: boolean, positionX: number): void {
    this.envSettings.splitEnabled = enabled;
    this.envSettings.splitPosition = positionX;

    this.splitIndicatorLine.visible = enabled && this.liteChromeVisible;
    this.splitIndicatorLine.position.x = positionX;

    this.clipRightPlane.set(new THREE.Vector3(1, 0, 0), -positionX);
    this.clipLeftPlane.set(new THREE.Vector3(-1, 0, 0), positionX);

    const active = enabled && this.liteChromeVisible;
    if (active) {
      if (!this.leftClipWrapper) {
        this.leftClipWrapper = new THREE.ClippingGroup();
        this.leftClipWrapper.clippingPlanes = [this.clipLeftPlane];
        this.leftClipWrapper.clipShadows = true;
        this.subjectRoot.add(this.leftClipWrapper);
        this.leftClipWrapper.add(this.leftClipGroup);
      }
      if (!this.rightClipWrapper) {
        this.rightClipWrapper = new THREE.ClippingGroup();
        this.rightClipWrapper.clippingPlanes = [this.clipRightPlane];
        this.rightClipWrapper.clipShadows = true;
        this.subjectRoot.add(this.rightClipWrapper);
        this.rightClipWrapper.add(this.rightClipGroup);
      }
      this.leftClipWrapper.enabled = true;
      this.rightClipWrapper.enabled = true;
    } else {
      this.unwrapClippingGroups();
    }
    this.requestRender();
  }

  private unwrapClippingGroups(): void {
    if (this.leftClipWrapper) {
      this.subjectRoot.add(this.leftClipGroup);
      this.subjectRoot.remove(this.leftClipWrapper);
      this.leftClipWrapper = null;
    }
    if (this.rightClipWrapper) {
      this.subjectRoot.add(this.rightClipGroup);
      this.subjectRoot.remove(this.rightClipWrapper);
      this.rightClipWrapper = null;
    }
  }

  private updateSunDirection(
    azimuthDeg: number,
    elevationDeg: number,
    notifyPlugins: boolean
  ): void {
    const az = THREE.MathUtils.degToRad(azimuthDeg);
    const el = THREE.MathUtils.degToRad(elevationDeg);
    const cosEl = Math.cos(el);
    _sunDir
      .set(Math.sin(az) * cosEl, Math.sin(el), Math.cos(az) * cosEl)
      .normalize();

    this.currentSunDir.copy(_sunDir);
    this.keyLight.position.copy(_sunDir).multiplyScalar(5.5);

    if (notifyPlugins && this.plugins) {
      for (const p of this.plugins) {
        p.instance.onSunDirectionChange?.(this.currentSunDir);
      }
    }
  }

  private syncDefaultManipGizmo(): void {
    this.transformControls.setSize(0.78);
    if (this.manipMode === 'orbit') {
      this.transformControls.detach();
      this.transformControls.enabled = false;
      this.transformHelper.visible = false;
      this.orbitControls.enabled = true;
    } else {
      this.transformControls.setMode(this.manipMode);
      this.transformControls.enabled = true;
      this.transformHelper.visible = true;
      if (this.transformControls.object !== this.subjectRoot) {
        this.transformControls.attach(this.subjectRoot);
      }
    }
  }

  public setManipMode(mode: ManipMode): void {
    if (this.manipMode === mode && !this.customGizmoTarget) return;
    this.manipMode = mode;

    let intercepted = false;
    for (const p of this.plugins) {
      if (p.instance.onManipModeChange?.(mode) === true) {
        intercepted = true;
      }
    }
    if (!intercepted) {
      this.customGizmoTarget = null;
      this.syncDefaultManipGizmo();
    }
    this.requestRender();
  }

  public getModelTransform(): ModelTransformSnapshot {
    return {
      position: [
        this.subjectRoot.position.x,
        this.subjectRoot.position.y,
        this.subjectRoot.position.z,
      ],
      rotation: [
        this.subjectRoot.rotation.x,
        this.subjectRoot.rotation.y,
        this.subjectRoot.rotation.z,
      ],
      scale: [
        this.subjectRoot.scale.x,
        this.subjectRoot.scale.y,
        this.subjectRoot.scale.z,
      ],
    };
  }

  public applyModelTransform(t: ModelTransformSnapshot): void {
    this.subjectRoot.position.set(t.position[0], t.position[1], t.position[2]);
    this.subjectRoot.rotation.set(t.rotation[0], t.rotation[1], t.rotation[2]);
    this.subjectRoot.scale.set(t.scale[0], t.scale[1], t.scale[2]);
    this.requestRender();
  }

  public resetModelTransform(render = true): void {
    this.subjectRoot.position.set(0, 0, 0);
    this.subjectRoot.rotation.set(0, 0, 0);
    this.subjectRoot.scale.set(1, 1, 1);
    if (render) {
      this.callbacks.onTransformCommit?.(this.getModelTransform());
      this.requestRender();
    }
  }

  public toggleProjection(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const aspect = width / height;
    const target = this.orbitControls.target;
    const dist = Math.max(0.04, this.activeCamera.position.distanceTo(target));

    if (this.projection === 'perspective') {
      this.projection = 'orthographic';
      const visibleHeight =
        2 *
        dist *
        Math.tan(THREE.MathUtils.degToRad(this.perspCamera.fov * 0.5));
      this.orthoCamera.left = (-visibleHeight * aspect) / 2;
      this.orthoCamera.right = (visibleHeight * aspect) / 2;
      this.orthoCamera.top = visibleHeight / 2;
      this.orthoCamera.bottom = -visibleHeight / 2;
      this.orthoCamera.zoom = 1;
      this.orthoCamera.position.copy(this.perspCamera.position);
      this.orthoCamera.quaternion.copy(this.perspCamera.quaternion);
      this.orthoCamera.up.copy(this.perspCamera.up);
      this.orthoCamera.updateProjectionMatrix();
      this.activeCamera = this.orthoCamera;
      if (this.viewKey === 'perspective') {
        this.viewKey = 'ortho';
      }
    } else {
      this.projection = 'perspective';
      const visibleHeight =
        (this.orthoCamera.top - this.orthoCamera.bottom) /
        Math.max(0.01, this.orthoCamera.zoom);
      const newDist =
        visibleHeight /
        (2 * Math.tan(THREE.MathUtils.degToRad(this.perspCamera.fov * 0.5)));
      _offsetVec
        .copy(this.orthoCamera.position)
        .sub(target)
        .normalize()
        .multiplyScalar(Math.max(0.04, newDist));
      this.perspCamera.position.copy(target).add(_offsetVec);
      this.perspCamera.up.copy(this.orthoCamera.up);
      this.perspCamera.lookAt(target);
      this.perspCamera.aspect = aspect;
      this.perspCamera.updateProjectionMatrix();
      this.activeCamera = this.perspCamera;
      if (this.viewKey === 'ortho') {
        this.viewKey = 'perspective';
      }
    }

    this.orbitControls.object = this.activeCamera;
    this.transformControls.camera = this.activeCamera;
    this.orbitControls.update();
    this.emitCameraBasis(true);
    this.requestRender();
  }

  private resolveFocusBounds(outBox: THREE.Box3): {
    hasBounds: boolean;
    isCustom: boolean;
    forwardSignZ: 1 | -1;
  } {
    outBox.makeEmpty();
    for (const p of this.plugins) {
      if (typeof p.instance.getCustomFocusBounds === 'function') {
        const res = p.instance.getCustomFocusBounds(outBox);
        if (res && !outBox.isEmpty()) {
          const forwardSignZ =
            typeof res === 'object' && res.forwardSignZ === -1 ? -1 : 1;
          return { hasBounds: true, isCustom: true, forwardSignZ };
        }
        outBox.makeEmpty();
      }
    }

    computeVisibleObjectBounds(this.subjectRoot, outBox);
    return {
      hasBounds: !outBox.isEmpty(),
      isCustom: false,
      forwardSignZ: 1,
    };
  }

  private fitCameraForBox(box: THREE.Box3, size: THREE.Vector3, isCustom: boolean): number {
    const { fitDist, orthoHeight } = computeFitDistanceForBox(
      size,
      isCustom,
      this.container,
      this.perspCamera.fov
    );
    syncCameraClipAndControlsForFocus({
      box,
      fitDist,
      orthoHeight,
      container: this.container,
      perspCamera: this.perspCamera,
      orthoCamera: this.orthoCamera,
      orbitControls: this.orbitControls,
    });
    return fitDist;
  }

  public setCameraPreset(preset: CameraPreset): void {
    const focus = this.resolveFocusBounds(_box);
    const target = this.orbitControls.target.clone();
    let dist = Math.max(0.08, this.activeCamera.position.distanceTo(target));
    let targetOrthoZoom = this.orthoCamera.zoom;

    if (focus.hasBounds) {
      _box.getCenter(_boxCenter);
      _box.getSize(_boxSize);
      _boxCenter.y =
        _box.min.y + _boxSize.y * (focus.isCustom ? 0.5 : 0.52);
      target.copy(_boxCenter);
      dist = this.fitCameraForBox(_box, _boxSize, focus.isCustom);
      targetOrthoZoom = 1;
    } else {
      dist = Math.max(1.6, Math.min(5, dist));
    }

    const fwdSign = focus.forwardSignZ;
    const nextPos = new THREE.Vector3();
    const nextUp = new THREE.Vector3(0, 1, 0);

    switch (preset) {
      case 'front':
        nextPos.set(target.x, target.y, target.z + dist * fwdSign);
        this.viewKey = 'front';
        break;
      case 'back':
        nextPos.set(target.x, target.y, target.z - dist * fwdSign);
        this.viewKey = 'back';
        break;
      case 'right':
        nextPos.set(target.x + dist * fwdSign, target.y, target.z);
        this.viewKey = 'right';
        break;
      case 'left':
        nextPos.set(target.x - dist * fwdSign, target.y, target.z);
        this.viewKey = 'left';
        break;
      case 'top':
        nextPos.set(target.x, target.y + dist, target.z + dist * 0.002 * fwdSign);
        nextUp.set(0, 1, 0);
        this.viewKey = 'top';
        break;
      case 'bottom':
        nextPos.set(target.x, target.y - dist, target.z + dist * 0.002 * fwdSign);
        nextUp.set(0, 1, 0);
        this.viewKey = 'bottom';
        break;
      case 'home':
      default:
        if (focus.hasBounds) {
          _offsetVec
            .set(0.18 * fwdSign, 0.06, 0.98 * fwdSign)
            .normalize()
            .multiplyScalar(dist);
          nextPos.copy(target).add(_offsetVec);
        } else {
          target.set(0, 0.96, 0);
          nextPos.set(0.42, 1.08, 2.38);
        }
        this.viewKey =
          this.projection === 'orthographic' ? 'ortho' : 'perspective';
        break;
    }

    this.transition = {
      active: true,
      targetPos: nextPos,
      targetLookAt: target,
      targetUp: nextUp,
      targetOrthoZoom,
    };
    this.lastTickTime = performance.now();
    this.emitCameraBasis(true);
    this.requestRender();
  }

  public frameModel(): void {
    const focus = this.resolveFocusBounds(_box);
    if (!focus.hasBounds) {
      this.setCameraPreset('home');
      return;
    }

    _box.getCenter(_boxCenter);
    _box.getSize(_boxSize);
    _boxCenter.y = _box.min.y + _boxSize.y * (focus.isCustom ? 0.5 : 0.52);

    const fitDist = this.fitCameraForBox(_box, _boxSize, focus.isCustom);

    _offsetVec
      .copy(this.activeCamera.position)
      .sub(this.orbitControls.target);
    if (_offsetVec.lengthSq() < 1e-6) {
      _offsetVec.set(
        0.18 * focus.forwardSignZ,
        0.06,
        0.98 * focus.forwardSignZ
      );
    }
    _offsetVec.normalize().multiplyScalar(fitDist);

    this.transition = {
      active: true,
      targetPos: _boxCenter.clone().add(_offsetVec),
      targetLookAt: _boxCenter.clone(),
      targetUp: new THREE.Vector3(0, 1, 0),
      targetOrthoZoom: 1,
    };
    this.lastTickTime = performance.now();
    this.requestRender();
  }

  public orbitByDelta(dx: number, dy: number): void {
    this.transition.active = false;
    const target = this.orbitControls.target;
    _offsetVec.copy(this.activeCamera.position).sub(target);
    _spherical.setFromVector3(_offsetVec);
    _spherical.theta -= dx * 0.011;
    _spherical.phi = THREE.MathUtils.clamp(
      _spherical.phi - dy * 0.011,
      0.04,
      Math.PI - 0.04
    );
    _offsetVec.setFromSpherical(_spherical);
    this.activeCamera.position.copy(target).add(_offsetVec);
    this.activeCamera.up.set(0, 1, 0);
    this.activeCamera.lookAt(target);
    this.orbitControls.update();
    this.viewKey =
      this.projection === 'orthographic' ? 'ortho' : 'perspective';
    this.emitCameraBasis(true);
    this.requestRender();
  }

  private emitCameraBasis(force: boolean): void {
    const now = performance.now();
    if (!force && now - this.lastBasisEmit < 28) return;
    this.lastBasisEmit = now;

    this.activeCamera.updateMatrixWorld();
    _camMatrix.copy(this.activeCamera.matrixWorldInverse);
    this.callbacks.onCameraBasisChange({
      matrixElements: Array.from(_camMatrix.elements),
      projection: this.projection,
      viewKey: this.viewKey,
    });
  }

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const aspect = width / height;

    this.perspCamera.aspect = aspect;
    this.perspCamera.updateProjectionMatrix();

    const orthoHeight = this.orthoCamera.top - this.orthoCamera.bottom;
    this.orthoCamera.left = (-orthoHeight * aspect) / 2;
    this.orthoCamera.right = (orthoHeight * aspect) / 2;
    this.orthoCamera.updateProjectionMatrix();

    this.renderer.setSize(width, height);
    this.customResize?.(width, height);
    this.requestRender();
  }

  public getRenderer(): THREE.WebGPURenderer {
    return this.renderer;
  }

  public getScene(): THREE.Scene {
    return this.scene;
  }

  public getPerspCamera(): THREE.PerspectiveCamera {
    return this.perspCamera;
  }

  public getOrbitControls(): OrbitControls {
    return this.orbitControls;
  }

  public getKeyLight(): THREE.DirectionalLight {
    return this.keyLight;
  }

  public getSubjectRoot(): THREE.Group {
    return this.subjectRoot;
  }

  public setCameraPose(position: [number, number, number], target: [number, number, number], fov = 18): void {
    this.transition.active = false;
    this.projection = 'perspective';
    this.activeCamera = this.perspCamera;
    this.perspCamera.fov = fov;
    this.perspCamera.near = 0.01;
    this.perspCamera.far = 200;
    this.perspCamera.position.fromArray(position);
    this.orbitControls.object = this.perspCamera;
    this.transformControls.camera = this.perspCamera;
    this.orbitControls.target.fromArray(target);
    this.perspCamera.updateProjectionMatrix();
    this.orbitControls.update();
    this.emitCameraBasis(true);
    this.requestRender();
  }

  public setLiteEnvironment(env: THREE.Texture | null): void {
    this.liteEnvironment = env;
    if (this.liteChromeVisible) {
      this.scene.environment = env;
    }
  }

  public setFloorY(y: number): void {
    this.gridGroup.position.y = y;
    this.requestRender();
  }

  public setLiteStudioChromeVisible(visible: boolean): void {
    this.liteChromeVisible = visible;
    const layer = visible ? 0 : 30;
    this.keyLight.layers.set(layer);
    this.keyLight.visible = true;
    this.keyLight.castShadow = !visible;
    this.renderer.shadowMap.enabled = !visible;
    for (const light of this.liteAuxLights) {
      light.layers.set(layer);
      light.visible = visible;
    }
    if (visible) {
      this.scene.matrixWorldAutoUpdate = true;
      if (this.gridGroup.parent !== this.scene) this.scene.add(this.gridGroup);
      if (this.splitIndicatorLine.parent !== this.scene) this.scene.add(this.splitIndicatorLine);
      if (this.transformHelper.parent !== this.scene) this.scene.add(this.transformHelper);
      this.gridGroup.visible = this.envSettings.showGrid;
      this.scene.background = new THREE.Color('#191b20');
      this.scene.fog = new THREE.FogExp2('#191b20', 0.035);
      if (this.liteEnvironment) this.scene.environment = this.liteEnvironment;
      this.renderer.setRenderTarget(null);
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.08;
    } else {
      this.unwrapClippingGroups();
      this.scene.remove(this.gridGroup);
      this.scene.remove(this.splitIndicatorLine);
      this.scene.remove(this.transformHelper);
      this.scene.background = null;
      this.scene.fog = null;
      this.renderer.toneMapping = THREE.NeutralToneMapping;
      this.renderer.toneMappingExposure = 1.0;
    }
    this.requestRender();
  }

  public setCustomRenderPipeline(
    renderFrame: ((nowMs: number, dt: number) => void) | null,
    onResize: ((width: number, height: number) => void) | null = null
  ): void {
    this.customRenderFrame = renderFrame;
    this.customResize = onResize;
    if (renderFrame && this.projection === 'orthographic') {
      this.projection = 'perspective';
      this.activeCamera = this.perspCamera;
      this.orbitControls.object = this.perspCamera;
      this.transformControls.camera = this.perspCamera;
    }
    this.requestRender();
  }

  private afterSoftwareDraw(cb: () => void): void {
    const backend = this.renderer.backend as unknown as InternalWebGPUBackend;
    const gl = backend?.gl;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) return;
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  public requestRender(): void {
    if (this.disposed) return;
    if (!this.rendererReady) {
      this.renderDirty = true;
      return;
    }
    if (this.renderBusy) {
      this.renderDirty = true;
      return;
    }
    this.renderBusy = true;

    this.frameId = requestAnimationFrame((now) => {
      if (this.disposed || !this.rendererReady) {
        this.renderBusy = false;
        return;
      }
      this.renderDirty = false;
      const dt = Math.min(
        0.05,
        Math.max(0.001, (now - this.lastTickTime) / 1000)
      );
      this.lastTickTime = now;

      let keepAnimating = false;

      if (this.transition.active) {
        const alpha = 1 - Math.exp(-12 * dt);
        this.activeCamera.position.lerp(this.transition.targetPos, alpha);
        this.orbitControls.target.lerp(this.transition.targetLookAt, alpha);
        this.activeCamera.up.lerp(this.transition.targetUp, alpha).normalize();

        if (this.projection === 'orthographic') {
          this.orthoCamera.zoom = THREE.MathUtils.lerp(
            this.orthoCamera.zoom,
            this.transition.targetOrthoZoom,
            alpha
          );
          this.orthoCamera.updateProjectionMatrix();
        }

        this.activeCamera.lookAt(this.orbitControls.target);
        this.emitCameraBasis(false);

        const posDist = this.activeCamera.position.distanceTo(
          this.transition.targetPos
        );
        const targetDist = this.orbitControls.target.distanceTo(
          this.transition.targetLookAt
        );

        const arriveEps = Math.max(
          0.0005,
          this.transition.targetPos.distanceTo(this.transition.targetLookAt) *
            0.002
        );

        if (posDist < arriveEps && targetDist < arriveEps) {
          this.activeCamera.position.copy(this.transition.targetPos);
          this.orbitControls.target.copy(this.transition.targetLookAt);
          this.activeCamera.up.copy(this.transition.targetUp);
          this.activeCamera.lookAt(this.orbitControls.target);
          if (this.projection === 'orthographic') {
            this.orthoCamera.zoom = this.transition.targetOrthoZoom;
            this.orthoCamera.updateProjectionMatrix();
          }
          this.transition.active = false;
          const prevDamping = this.orbitControls.enableDamping;
          this.orbitControls.enableDamping = false;
          this.orbitControls.update();
          this.orbitControls.enableDamping = prevDamping;
          this.emitCameraBasis(true);
        } else {
          keepAnimating = true;
        }
      } else if (this.orbitControls.enableDamping) {
        const changed = this.orbitControls.update();
        if (changed) keepAnimating = true;
      }

      const nowSec = now * 0.001;
      for (const p of this.plugins) {
        if (p.instance.onTick?.(dt, nowSec)) {
          keepAnimating = true;
        }
      }

      if (this.customRenderFrame) {
        this.customRenderFrame(now, dt);
      } else {
        this.onBeforeLiteRender?.(this.renderer, this.scene, this.activeCamera);
        this.renderer.render(this.scene, this.activeCamera);
      }

      const done = () => {
        this.renderBusy = false;
        if (this.renderDirty || keepAnimating) {
          this.requestRender();
        }
      };

      if (this.isSoftwareGl && this.backendKind !== 'webgpu') {
        this.afterSoftwareDraw(done);
      } else {
        done();
      }
    });
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.resizeObserver.disconnect();

    const canvas = this.renderer.domElement;
    this.unbindCanvasEvents(canvas);
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    window.removeEventListener('pointerup', this.onWindowPointerUp);

    for (const p of this.plugins) {
      p.instance.dispose?.();
    }
    this.plugins = [];

    this.orbitControls.dispose();
    this.transformControls.dispose();
    this.splitIndicatorLine.geometry.dispose();
    (this.splitIndicatorLine.material as THREE.Material).dispose();
    this.clearDefaultFallbackGroup();

    if (this.rendererReady) {
      try {
        this.renderer.dispose();
      } catch {
        // Ignore if disposed during async init
      }
    }
    if (canvas.parentElement === this.container) {
      this.container.removeChild(canvas);
    }
  }
}
