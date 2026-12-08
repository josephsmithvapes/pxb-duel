// Greybox field: turf, lines, inflatable-style bunkers, lights.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { bunkerGeometry } from './bunkers';
import { BUNKERS, FIELD, type Bunker } from '../shared/field';

export interface World {
  scene: THREE.Scene;
  solids: THREE.Mesh[]; // things paint can hit
  ground: THREE.Mesh;
}

function toonGradient() {
  const data = new Uint8Array([90, 170, 255]);
  const t = new THREE.DataTexture(data, 3, 1, THREE.RedFormat);
  t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true;
  return t;
}

const vinyl = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.0, envMapIntensity: 0.9 });

function bunkerMesh(b: Bunker): THREE.Mesh {
  const m = new THREE.Mesh(bunkerGeometry(b), vinyl);
  m.position.set(b.x, 0, b.z);
  m.userData.bunker = b;
  return m;
}

export function buildWorld(renderer: THREE.WebGLRenderer): World {
  const scene = new THREE.Scene();
  // soft studio reflections so the vinyl reads as glossy and inflated
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  pm.dispose();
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

  // 10 ft grid painted on the turf, like the layout sheets
  const cv = document.createElement('canvas'); cv.width = 960; cv.height = 1200; // 8 px per foot
  const cx = cv.getContext('2d')!;
  cx.strokeStyle = 'rgba(255,255,255,0.16)'; cx.lineWidth = 2;
  for (let f = 10; f < 120; f += 10) { cx.beginPath(); cx.moveTo(f * 8, 0); cx.lineTo(f * 8, 1200); cx.stroke(); }
  for (let f = 10; f < 150; f += 10) { cx.beginPath(); cx.moveTo(0, f * 8); cx.lineTo(960, f * 8); cx.stroke(); }
  const gridTex = new THREE.CanvasTexture(cv); gridTex.anisotropy = 4;
  const grid = new THREE.Mesh(new THREE.PlaneGeometry(W * 2, L * 2), new THREE.MeshBasicMaterial({ map: gridTex, transparent: true, depthWrite: false }));
  grid.rotation.x = -Math.PI / 2; grid.position.y = 0.006; scene.add(grid);

  // netting around the field
  const netMat = new THREE.MeshBasicMaterial({ color: 0x1a1a1a, transparent: true, opacity: 0.18, side: THREE.DoubleSide });
  for (const [w, x, z, ry] of [[W * 2 + 6, 0, L + 3, 0], [W * 2 + 6, 0, -L - 3, 0], [L * 2 + 6, W + 3, 0, Math.PI / 2], [L * 2 + 6, -W - 3, 0, Math.PI / 2]] as const) {
    const n = new THREE.Mesh(new THREE.PlaneGeometry(w, 6), netMat);
    n.position.set(x, 3, z); n.rotation.y = ry; scene.add(n);
  }

  const solids: THREE.Mesh[] = [];
  for (const b of BUNKERS) { const m = bunkerMesh(b); scene.add(m); solids.push(m); }

  return { scene, solids, ground: turf };
}
