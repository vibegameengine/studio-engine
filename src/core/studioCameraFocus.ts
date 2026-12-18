import * as THREE from 'three/webgpu';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const _childBox = new THREE.Box3();

export function computeVisibleObjectBounds(
  root: THREE.Object3D,
  outBox: THREE.Box3
): void {
  root.updateMatrixWorld(true);
  outBox.makeEmpty();

  const visit = (node: THREE.Object3D): void => {
    if (!node.visible) return;
    if (
      node instanceof THREE.Mesh ||
      node instanceof THREE.Line ||
      node instanceof THREE.LineSegments ||
      node instanceof THREE.Points
    ) {
      const geo = node.geometry as THREE.BufferGeometry | undefined;
      const pos = geo?.getAttribute('position');
      if (geo && pos && pos.count > 0) {
        if (!geo.boundingBox) geo.computeBoundingBox();
        if (geo.boundingBox && !geo.boundingBox.isEmpty()) {
          _childBox.copy(geo.boundingBox).applyMatrix4(node.matrixWorld);
          outBox.union(_childBox);
        }
      }
    }
    for (let i = 0; i < node.children.length; i++) {
      visit(node.children[i]);
    }
  };

  visit(root);
}

export function computeFitDistanceForBox(
  size: THREE.Vector3,
  isCustom: boolean,
  container: HTMLElement,
  fovDeg: number
): { fitDist: number; orthoHeight: number } {
  const width = Math.max(1, container.clientWidth);
  const height = Math.max(1, container.clientHeight);
  const aspect = width / height;

  const halfFovRad = THREE.MathUtils.degToRad(fovDeg * 0.5);
  const tanHalfVert = Math.max(0.15, Math.tan(halfFovRad));
  const tanHalfHoriz = Math.max(0.15, tanHalfVert * aspect);

  const sx = Math.max(0.01, size.x);
  const sy = Math.max(0.01, size.y);
  const sz = Math.max(0.01, size.z);
  const maxHorizHalf = Math.max(sx, sz) * 0.5;
  const margin = isCustom ? 1.18 : 1.06;
  const depthPad = isCustom ? maxHorizHalf : maxHorizHalf * 0.45;

  const distVert = (sy * 0.5 * margin) / tanHalfVert + depthPad;
  const distHoriz = (maxHorizHalf * margin) / tanHalfHoriz + depthPad;
  const fitDist = Math.max(0.06, distVert, distHoriz);
  const orthoHeight = Math.max(
    sy * 1.18,
    (maxHorizHalf * 2 * 1.18) / Math.max(0.2, aspect)
  );
  return { fitDist, orthoHeight };
}

export function syncCameraClipAndControlsForFocus(params: {
  box: THREE.Box3;
  fitDist: number;
  orthoHeight: number;
  container: HTMLElement;
  perspCamera: THREE.PerspectiveCamera;
  orthoCamera: THREE.OrthographicCamera;
  orbitControls: OrbitControls;
}): void {
  const { box, fitDist, orthoHeight, container, perspCamera, orthoCamera, orbitControls } = params;
  const width = Math.max(1, container.clientWidth);
  const height = Math.max(1, container.clientHeight);
  const aspect = width / height;

  const maxCoord = Math.max(
    1,
    Math.abs(box.min.x),
    Math.abs(box.max.x),
    Math.abs(box.min.y),
    Math.abs(box.max.y),
    Math.abs(box.min.z),
    Math.abs(box.max.z)
  );
  const span = Math.max(
    0.02,
    box.max.x - box.min.x,
    box.max.y - box.min.y,
    box.max.z - box.min.z
  );

  perspCamera.near = Math.max(0.002, Math.min(0.05, fitDist * 0.015));
  perspCamera.far = Math.max(100, maxCoord * 12 + fitDist * 30 + span * 40);
  perspCamera.updateProjectionMatrix();

  orthoCamera.left = (-orthoHeight * aspect) / 2;
  orthoCamera.right = (orthoHeight * aspect) / 2;
  orthoCamera.top = orthoHeight / 2;
  orthoCamera.bottom = -orthoHeight / 2;
  orthoCamera.near = -perspCamera.far;
  orthoCamera.far = perspCamera.far;
  orthoCamera.updateProjectionMatrix();

  orbitControls.minDistance = Math.max(0.02, Math.min(0.55, fitDist * 0.14));
  orbitControls.maxDistance = Math.max(14, maxCoord * 6 + fitDist * 14);
}
