// Greybox field: turf, lines, inflatable-style bunkers, lights.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { bunkerGeometry } from './bunkers';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;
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
  const m = new THREE.Mesh(bunkerGeometry(b), vinyl.clone()); // own material so it can be highlighted
  m.position.set(b.x, 0, b.z);
  m.userData.bunker = b;
  return m;
}

// Arena looks. Each is a 360° panorama plus matching floor, fog, turf, wall and light colours.
export const ARENAS = {
  warehouse: { label: 'WAREHOUSE', pano: 'env/warehouse.jpg', fog: 0x4a3632, floor: 0x3e342f, turf: 0x2f5a3e, wall: 0x1b1a1d, sky: 0xffd9cf, ground: 0x3e342f, key: 0xffe4d6 },
  blue: { label: 'BLUE ARENA', pano: 'env/arena.jpg', fog: 0x21506f, floor: 0x163f5a, turf: 0x1e5a80, wall: 0x2f607b, sky: 0xd6e8ff, ground: 0x0d344d, key: 0xf2f8ff },
} as const;
export type ArenaId = keyof typeof ARENAS;

export function buildWorld(renderer: THREE.WebGLRenderer, arenaId: ArenaId = 'warehouse'): World {
  const A = ARENAS[arenaId];
  const scene = new THREE.Scene();
  // soft studio reflections so the vinyl reads as glossy and inflated
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  pm.dispose();
  // indoor arena: panorama for the surrounding space and for reflections on the vinyl
  scene.background = new THREE.Color(0x10202c);
  scene.fog = new THREE.Fog(A.fog, 40, 120);
  new THREE.TextureLoader().load(A.pano, (tex) => {
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    scene.background = tex;
    scene.backgroundIntensity = 0.95;
    const pm2 = new THREE.PMREMGenerator(renderer);
    scene.environment = pm2.fromEquirectangular(tex).texture;
    pm2.dispose();
  });

  // cool fluorescent overheads
  const hemi = new THREE.HemisphereLight(A.sky, A.ground, 1.5);
  const sun = new THREE.DirectionalLight(A.key, 1.7);
  sun.position.set(-4, 20, 3);
  scene.add(hemi, sun);

  const grad = toonGradient();
  // blue astroturf; the floor around the field matches the panorama's floor so they blend
  const turf = new THREE.Mesh(
    new THREE.PlaneGeometry(FIELD.halfWidth * 2 + 2, FIELD.halfLength * 2 + 2),
    new THREE.MeshToonMaterial({ color: A.turf, gradientMap: grad }),
  );
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(300, 300), new THREE.MeshLambertMaterial({ color: A.floor }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -0.01; scene.add(floor);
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

  // hung curtains / tarp walls around the field
  const wallMat = new THREE.MeshToonMaterial({ color: A.wall, gradientMap: grad });
  const WH = 2.6, gapX = W + 4, gapZ = L + 4;
  for (const [w, x, z, ry] of [[gapX * 2, 0, gapZ, 0], [gapX * 2, 0, -gapZ, 0], [gapZ * 2, gapX, 0, Math.PI / 2], [gapZ * 2, -gapX, 0, Math.PI / 2]] as const) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(w, WH, 0.3, Math.ceil(w / 3), 1, 1), wallMat);
    // gentle sag between panels so it reads as hung tarp, not concrete
    const pos = wall.geometry.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < pos.count; k++) { const px = pos.getX(k); pos.setZ(k, pos.getZ(k) + Math.sin((px / 3) * Math.PI) * 0.08); }
    wall.geometry.computeVertexNormals();
    wall.position.set(x, WH / 2, z); wall.rotation.y = ry; scene.add(wall);
  }

  const solids: THREE.Mesh[] = [];
  for (const b of BUNKERS) { const m = bunkerMesh(b); scene.add(m); solids.push(m); }

  // fast ray tests against the real inflatable shapes (paint, aim, viewmodel collision)
  for (const m of solids) if ((m as THREE.Mesh).isMesh) (m as THREE.Mesh).geometry.computeBoundsTree();
  return { scene, solids, ground: turf };
}
