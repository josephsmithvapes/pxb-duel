// Character art printed on the bunkers: cut-out pieces from one atlas, projected onto the vinyl as decals
// (one merged mesh, one material), sized to the bunker, a little see-through so the vinyl's shading shows through.
import * as THREE from 'three';
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Bunker } from '../shared/field';

/** where each piece sits in the atlas: u, v (bottom-left), width, height */
const ART: [number, number, number, number][] = [
  [0.00390625, 0.5771484375, 0.3251953125, 0.34619140625], [0.3369140625, 0.50537109375, 0.3251953125, 0.4892578125],
  [0.669921875, 0.58740234375, 0.3251953125, 0.3251953125], [0.00390625, 0.0888671875, 0.3251953125, 0.322265625],
  [0.3369140625, 0.0830078125, 0.3251953125, 0.33447265625], [0.669921875, 0.1103515625, 0.3251953125, 0.27978515625],
];

export function addBunkerArt(scene: THREE.Scene, meshes: THREE.Mesh[]) {
  let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const list = meshes.filter((m) => m.userData.bunker && !(m.userData.bunker as Bunker).practice && (m.userData.bunker as Bunker).h > 0.7);
  const parts: THREE.BufferGeometry[] = [];
  const ray = new THREE.Raycaster();
  let piece = 0;
  for (const m of list) {
    const b = m.userData.bunker as Bunker;
    m.updateMatrixWorld(true);
    // most bunkers get one, the big ones sometimes one each side; facing either end of the field
    const faces = rnd() < 0.3 ? [] : b.hx > 0.7 && rnd() < 0.5 ? [1, -1] : [rnd() < 0.5 ? 1 : -1];
    for (const sgn of faces) {
      const r = ART[piece++ % ART.length], aspect = (r[2] / r[3]);
      // size: from a small print to most of the face
      const H = Math.min(b.h * (0.45 + rnd() * 0.45), 1.5), W = H * aspect;
      const across = Math.max(0, (b.hx * 2 - W) / 2) * (rnd() * 2 - 1) * 0.8;
      const y = Math.max(H / 2 + 0.04, Math.min(b.h - H / 2 - 0.02, b.h * (0.35 + rnd() * 0.2)));
      const dir = new THREE.Vector3(0, 0, sgn), o = new THREE.Vector3(b.x + across, y, b.z).addScaledVector(dir, 3);
      ray.set(o, dir.clone().negate()); ray.far = 6;
      const hit = ray.intersectObject(m, false)[0]; if (!hit) continue;
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
      const dg = new DecalGeometry(m, hit.point, new THREE.Euler().setFromQuaternion(q), new THREE.Vector3(W, H, Math.max(0.5, b.hz * 1.2)));
      if (!dg.attributes.position || !dg.attributes.position.count) continue;
      // keep only the side facing out (the projector box would also print round the curve and onto the far wall)
      const uv = dg.attributes.uv as THREE.BufferAttribute;
      for (let v = 0; v < uv.count; v++) uv.setXY(v, r[0] + uv.getX(v) * r[2], r[1] + uv.getY(v) * r[3]);
      dg.deleteAttribute('normal'); dg.computeVertexNormals();
      parts.push(dg);
    }
  }
  if (!parts.length) return;
  const merged = mergeGeometries(parts, false); parts.forEach((p) => p.dispose()); if (!merged) return;
  const tex = new THREE.TextureLoader().load('ui/bunker_art.webp');
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({
    map: tex, transparent: true, opacity: 0.88, alphaTest: 0.04, depthWrite: false, roughness: 0.42,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  }));
  mesh.renderOrder = 0.5; scene.add(mesh);
}
