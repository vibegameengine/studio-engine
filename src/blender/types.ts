export type BlenderBridgePhase =
  | 'idle'
  | 'downloading'
  | 'booting'
  | 'ready'
  | 'busy'
  | 'error';

export interface BlenderBridgeStatus {
  phase: BlenderBridgePhase;
  message: string;
  progress?: number;
  error?: string | null;
}

export interface BlenderMeshDelta {
  objectId: string;
  name: string;
  topologyHash: string;
  positions: Float32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  indices?: Uint32Array;
  worldMatrix?: Float32Array;
  baseColor?: [number, number, number];
  roughness?: number;
  metallic?: number;
  visible?: boolean;
}

export interface BlenderInstanceDelta {
  sourceObjectId: string;
  matrices: Float32Array;
  count: number;
}

export interface BlenderAddonInfo {
  module: string;
  name: string;
  category: string;
  version: string;
  enabled: boolean;
}

export type BlenderUiControlKind =
  | 'section'
  | 'slider'
  | 'toggle'
  | 'select'
  | 'segmented'
  | 'text'
  | 'button'
  | 'readout';

export interface BlenderUiOption {
  label: string;
  value: string;
}

export interface BlenderUiControlNode {
  id: string;
  kind: BlenderUiControlKind;
  label: string;
  path?: string;
  prop?: string;
  operatorId?: string;
  operatorArgs?: Record<string, unknown>;
  value?: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: BlenderUiOption[];
  badge?: string;
  disabled?: boolean;
  children?: BlenderUiControlNode[];
}

export interface BlenderAddonPanelSchema {
  panelId: string;
  title: string;
  module: string;
  nodes: BlenderUiControlNode[];
}

export interface StudioBlendMetadata {
  schemaVersion: number;
  app: string;
  renderMode?: 'full' | 'lite';
  payload?: Record<string, unknown>;
}

export interface BlenderColliderInput {
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
}

export interface BlenderWasmAssetUrls {
  jsUrl: string;
  wasmZstUrl: string;
  assetsTarZstUrl: string;
  manifestUrl?: string;
}

export interface BlenderWasmBridgeOptions {
  assets: BlenderWasmAssetUrls;
  onStatusChange?: (status: BlenderBridgeStatus) => void;
  onMeshDelta?: (delta: BlenderMeshDelta) => void;
  onInstanceDelta?: (delta: BlenderInstanceDelta) => void;
  onLog?: (line: string) => void;
}
