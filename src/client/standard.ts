// Standard sizes. Every arm / hand model and every marker is scaled to these before anything is authored on it, so a saved grip
// (wrist position and turn, finger bends) loads onto any model and gun and means the same thing.
// The numbers are measured from the first model: the original arms and the original marker, in the viewmodel's metres.
import * as THREE from 'three';

export const STANDARD = {
  /** wrist bone to the middle finger's first knuckle, averaged over both hands */
  handPalm: 0.1318,
  /** index to pinky first knuckle, averaged over both hands (a check, not used to scale) */
  handWidth: 0.0721,
  /** middle finger first to last knuckle (a check) */
  handFinger: 0.0444,
  /** the marker's longest side with hopper and barrel, in its own axes */
  gunLength: 0.614,
};

/** Scale factor that makes a measured palm length the standard one. */
export const handScale = (palm: number) => STANDARD.handPalm / palm;

/** Scale a new marker model so its longest side matches the standard marker; returns the factor used. Call before parenting it to the rig. */
export function standardizeGun(gun: THREE.Object3D): number {
  gun.updateMatrixWorld(true);
  const inv = gun.matrixWorld.clone().invert(), box = new THREE.Box3(), v = new THREE.Vector3();
  gun.traverse((o) => {
    const m = o as THREE.Mesh; if (!m.isMesh || !m.geometry) return;
    m.geometry.computeBoundingBox(); const b = m.geometry.boundingBox!;
    for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) box.expandByPoint(v.set(x, y, z).applyMatrix4(m.matrixWorld).applyMatrix4(inv));
  });
  const size = box.getSize(new THREE.Vector3()), f = STANDARD.gunLength / Math.max(size.x, size.y, size.z);
  gun.scale.multiplyScalar(f); gun.updateMatrixWorld(true);
  return f;
}
