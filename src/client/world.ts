// Greybox field: turf, lines, inflatable-style bunkers, lights.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { BUNKERS, FIELD, type Bunker } from '../shared/field';

export interface World {
  scene: THREE.Scene;
  solids: THREE.Mesh[]; // things paint can hit
  ground: THREE.Mesh;
}

const BUNKER_COLORS: Record<string, number> = {
  snake: 0x5b6b7d, can: 0x6c7a8a, brick: 0x6f6a80, temple: 0x5f7387, tree: 0x667788,
  dorito: 0x7a6f8a, cake: 0x5e7a7a, maya: 0x6a6f86,
};

function toonGradient() {
  const data = new Uint8Array([90, 170, 255]);
  const t = new THREE.DataTexture(data, 3, 1, THREE.RedFormat);
  t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true;
  return t;
}

function bunkerMesh(b: Bunker, grad: THREE.Texture): THREE.Mesh {
  let geo: THREE.BufferGeometry;
  if (b.kind === 'dorito') {
    // triangular prism, point up
    const s = new THREE.Shape();
    s.moveTo(-b.hx, 0); s.lineTo(b.hx, 0); s.lineTo(0, b.h); s.closePath();
    geo = new THREE.ExtrudeGeometry(s, { depth: b.hz * 2, bevelEnabled: true, bevelSize: 0.06, bevelThickness: 0.06, bevelSegments: 2 });
    geo.translate(0, 0, -b.hz);
  } else if (b.shape === 'cyl') {
    geo = new THREE.CapsuleGeometry(b.hx, Math.max(0.01, b.h - b.hx * 2), 6, 16);
    geo.translate(0, b.h / 2, 0);
  } else {
    geo = new RoundedBoxGeometry(b.hx * 2, b.h, b.hz * 2, 3, Math.min(0.18, b.h / 3));
    geo.translate(0, b.h / 2, 0);
  }
  const m = new THREE.Mesh(geo, new THREE.MeshToonMaterial({ color: BUNKER_COLORS[b.kind] ?? 0x667788, gradientMap: grad }));
  m.position.set(b.x, 0, b.z);
  m.userData.bunker = b;
  // team-colour stripe so the field reads at a glance
  const stripe = new THREE.Mesh(
    b.shape === 'cyl' ? new THREE.CylinderGeometry(b.hx + 0.005, b.hx + 0.005, 0.12, 16, 1, true) : new THREE.BoxGeometry(b.hx * 2 + 0.01, 0.12, b.hz * 2 + 0.01),
    new THREE.MeshBasicMaterial({ color: b.z > 0.1 ? 0xff4fa3 : b.z < -0.1 ? 0x3fb6ff : 0xeeeeee }),
  );
  stripe.position.y = b.kind === 'dorito' ? b.h * 0.35 : b.h * 0.72;
  if (b.kind !== 'dorito') m.add(stripe);
  return m;
}

export function buildWorld(): World {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9fc7e8);
  scene.fog = new THREE.Fog(0x9fc7e8, 45, 110);

  const hemi = new THREE.HemisphereLight(0xdfefff, 0x4a6a3a, 1.6);
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-8, 20, 6);
  scene.add(hemi, sun);

  const grad = toonGradient();
  const turf = new THREE.Mesh(
    new THREE.PlaneGeometry(FIELD.halfWidth * 2 + 30, FIELD.halfLength * 2 + 30),
    new THREE.MeshToonMaterial({ color: 0x3f7a3a, gradientMap: grad }),
  );
  turf.rotation.x = -Math.PI / 2;
  scene.add(turf);

  // field lines: boundary, 50 line, start boxes
  const lineMat = new THREE.MeshBasicMaterial({ color: 0xf2f2f2 });
  const line = (w: number, d: number, x: number, z: number) => {
    const l = new THREE.Mesh(new THREE.PlaneGeometry(w, d), lineMat);
    l.rotation.x = -Math.PI / 2; l.position.set(x, 0.01, z); scene.add(l);
  };
  const W = FIELD.halfWidth, L = FIELD.halfLength;
  line(W * 2, 0.1, 0, L); line(W * 2, 0.1, 0, -L); line(0.1, L * 2, W, 0); line(0.1, L * 2, -W, 0);
  line(W * 2, 0.06, 0, 0);
  for (const s of [1, -1]) { line(3, 0.08, 0, FIELD.startZ * s - 1.2 * s); line(0.08, 2.4, -1.5, FIELD.startZ * s); line(0.08, 2.4, 1.5, FIELD.startZ * s); }

  // netting around the field
  const netMat = new THREE.MeshBasicMaterial({ color: 0x1a1a1a, transparent: true, opacity: 0.18, side: THREE.DoubleSide });
  for (const [w, x, z, ry] of [[W * 2 + 6, 0, L + 3, 0], [W * 2 + 6, 0, -L - 3, 0], [L * 2 + 6, W + 3, 0, Math.PI / 2], [L * 2 + 6, -W - 3, 0, Math.PI / 2]] as const) {
    const n = new THREE.Mesh(new THREE.PlaneGeometry(w, 6), netMat);
    n.position.set(x, 3, z); n.rotation.y = ry; scene.add(n);
  }

  const solids: THREE.Mesh[] = [];
  for (const b of BUNKERS) { const m = bunkerMesh(b, grad); scene.add(m); solids.push(m); }

  return { scene, solids, ground: turf };
}
