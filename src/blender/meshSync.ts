import * as THREE from 'three/webgpu';
import type { BlenderColliderInput, BlenderInstanceDelta, BlenderMeshDelta } from './types';

function convertBlenderToThreePositions(src: Float32Array): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    out[i] = src[i];
    out[i + 1] = src[i + 2];
    out[i + 2] = -src[i + 1];
  }
  return out;
}

function convertThreeToBlenderPositions(src: Float32Array): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    out[i] = src[i];
    out[i + 1] = -src[i + 2];
    out[i + 2] = src[i + 1];
  }
  return out;
}

interface SyncedMeshEntry {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardNodeMaterial;
  topologyHash: string;
}

export class BlenderSceneSync {
  readonly root = new THREE.Group();
  private readonly meshes = new Map<string, SyncedMeshEntry>();
  private readonly instances = new Map<string, THREE.InstancedMesh>();

  constructor(name = 'BlenderWasmSceneRoot') {
    this.root.name = name;
  }

  applyMeshDelta(delta: BlenderMeshDelta): THREE.Mesh {
    const positions = convertBlenderToThreePositions(delta.positions);
    const existing = this.meshes.get(delta.objectId);

    if (existing && existing.topologyHash === delta.topologyHash) {
      const posAttr = existing.geometry.getAttribute('position') as THREE.BufferAttribute;
      if (posAttr && posAttr.array.length === positions.length) {
        (posAttr.array as Float32Array).set(positions);
        posAttr.needsUpdate = true;
        if (delta.normals) {
          const normals = convertBlenderToThreePositions(delta.normals);
          const normAttr = existing.geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
          if (normAttr && normAttr.array.length === normals.length) {
            (normAttr.array as Float32Array).set(normals);
            normAttr.needsUpdate = true;
          }
        } else {
          existing.geometry.computeVertexNormals();
        }
        this.applyCommonVisuals(existing.mesh, existing.material, delta);
        return existing.mesh;
      }
    }

    if (existing) {
      this.root.remove(existing.mesh);
      existing.geometry.dispose();
      existing.material.dispose();
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    if (delta.normals) {
      geometry.setAttribute('normal', new THREE.BufferAttribute(convertBlenderToThreePositions(delta.normals), 3));
    }
    if (delta.uvs) {
      geometry.setAttribute('uv', new THREE.BufferAttribute(delta.uvs, 2));
    }
    if (delta.indices) {
      geometry.setIndex(new THREE.BufferAttribute(delta.indices, 1));
    }
    if (!delta.normals) {
      geometry.computeVertexNormals();
    }

    const material = new THREE.MeshStandardNodeMaterial({
      color: delta.baseColor ? new THREE.Color(...delta.baseColor) : new THREE.Color('#c9ced6'),
      roughness: delta.roughness ?? 0.55,
      metalness: delta.metallic ?? 0.0,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = delta.name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.applyCommonVisuals(mesh, material, delta);
    this.root.add(mesh);
    this.meshes.set(delta.objectId, { mesh, geometry, material, topologyHash: delta.topologyHash });
    return mesh;
  }

  applyInstanceDelta(delta: BlenderInstanceDelta): THREE.InstancedMesh | null {
    const source = this.meshes.get(delta.sourceObjectId);
    if (!source) return null;

    const prev = this.instances.get(delta.sourceObjectId);
    if (prev) {
      this.root.remove(prev);
      prev.dispose();
    }

    const inst = new THREE.InstancedMesh(source.geometry, source.material, delta.count);
    const mat = new THREE.Matrix4();
    const basis = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
    const invBasis = new THREE.Matrix4().makeRotationX(Math.PI / 2);
    for (let i = 0; i < delta.count; i += 1) {
      mat.fromArray(delta.matrices, i * 16);
      mat.premultiply(basis).multiply(invBasis);
      inst.setMatrixAt(i, mat);
    }
    inst.instanceMatrix.needsUpdate = true;
    this.root.add(inst);
    this.instances.set(delta.sourceObjectId, inst);
    return inst;
  }

  removeObject(objectId: string): void {
    const entry = this.meshes.get(objectId);
    if (entry) {
      this.root.remove(entry.mesh);
      entry.geometry.dispose();
      entry.material.dispose();
      this.meshes.delete(objectId);
    }
    const inst = this.instances.get(objectId);
    if (inst) {
      this.root.remove(inst);
      inst.dispose();
      this.instances.delete(objectId);
    }
  }

  dispose(): void {
    for (const id of [...this.meshes.keys()]) {
      this.removeObject(id);
    }
  }

  private applyCommonVisuals(
    mesh: THREE.Mesh,
    material: THREE.MeshStandardNodeMaterial,
    delta: BlenderMeshDelta,
  ): void {
    mesh.visible = delta.visible ?? true;
    if (delta.baseColor) {
      material.color.setRGB(delta.baseColor[0], delta.baseColor[1], delta.baseColor[2]);
    }
    if (typeof delta.roughness === 'number') material.roughness = delta.roughness;
    if (typeof delta.metallic === 'number') material.metalness = delta.metallic;
    if (delta.worldMatrix && delta.worldMatrix.length === 16) {
      const basis = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
      const invBasis = new THREE.Matrix4().makeRotationX(Math.PI / 2);
      const m = new THREE.Matrix4().fromArray(delta.worldMatrix).premultiply(basis).multiply(invBasis);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(m);
      mesh.matrixWorldNeedsUpdate = true;
    }
  }
}

export function extractColliderFromObject(root: THREE.Object3D, name: string): BlenderColliderInput | null {
  root.updateMatrixWorld(true);
  const positions: number[] = [];
  const indices: number[] = [];
  const v = new THREE.Vector3();
  let baseVertex = 0;

  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const geom = node.geometry as THREE.BufferGeometry;
    const pos = geom.getAttribute('position');
    if (!pos) return;
    for (let i = 0; i < pos.count; i += 1) {
      v.fromBufferAttribute(pos, i).applyMatrix4(node.matrixWorld);
      positions.push(v.x, v.y, v.z);
    }
    const idx = geom.getIndex();
    if (idx) {
      for (let i = 0; i < idx.count; i += 1) {
        indices.push(baseVertex + idx.getX(i));
      }
    } else {
      for (let i = 0; i < pos.count; i += 1) {
        indices.push(baseVertex + i);
      }
    }
    baseVertex += pos.count;
  });

  if (positions.length === 0 || indices.length === 0) return null;
  return {
    name,
    positions: convertThreeToBlenderPositions(new Float32Array(positions)),
    indices: new Uint32Array(indices),
  };
}
