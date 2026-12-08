// Greybox field: turf, lines, inflatable-style bunkers, lights.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { bunkerGeometry } from './bunkers';
import { turfTextures, concreteTexture, netTexture } from './textures';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;
import { BUNKERS, FIELD, type Bunker } from '../shared/field';

export interface World {
  scene: THREE.Scene;
  solids: THREE.Mesh[]; // things paint can hit
  ground: THREE.Mesh;
  /** per-frame ambience (dust drift) */
  tick(dt: number): void;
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
  // dark hall: the floods do the lighting
  scene.fog = new THREE.Fog(new THREE.Color(A.fog).multiplyScalar(0.35), 22, 85);
  scene.environmentIntensity = 0.28;
  new THREE.TextureLoader().load(A.pano, (tex) => {
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    scene.background = tex;
    scene.backgroundIntensity = 0.28;
    const pm2 = new THREE.PMREMGenerator(renderer);
    scene.environment = pm2.fromEquirectangular(tex).texture;
    pm2.dispose();
  });

  // cool fluorescent overheads
  const hemi = new THREE.HemisphereLight(A.sky, A.ground, 0.15);
  scene.add(hemi);
  const rave = addRaveLights(scene); void A.key;

  const grad = toonGradient();
  // blue astroturf; the floor around the field matches the panorama's floor so they blend
  const TW = FIELD.halfWidth * 2 + 2, TL = FIELD.halfLength * 2 + 2;
  const tt = turfTextures(new THREE.Color(A.turf), [TW / 1.5, TL / 1.5]);
  const turf = new THREE.Mesh(
    new THREE.PlaneGeometry(TW, TL),
    new THREE.MeshStandardMaterial({ map: tt.map, bumpMap: tt.bump, bumpScale: 1.4, roughness: 0.95, metalness: 0, envMapIntensity: 0.35 }),
  );
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(300, 300), new THREE.MeshStandardMaterial({ map: concreteTexture(new THREE.Color(A.floor), [50, 50]), roughness: 0.55, metalness: 0, envMapIntensity: 0.6 }));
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
  // mowed / brushed stripes down the field, 10 ft wide
  for (let f = 0; f < 120; f += 10) { cx.fillStyle = (f / 10) % 2 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.06)'; cx.fillRect(f * 8, 0, 80, 1200); }
  // worn, flattened turf where players dive and slide: around every bunker and the start boxes
  const toPx = (x: number, z: number) => [((x + W) / (W * 2)) * 960, ((z + L) / (L * 2)) * 1200] as const;
  const wear = (x: number, z: number, r: number, a: number) => {
    const [px, py] = toPx(x, z), R = r * 26.25;
    const g = cx.createRadialGradient(px, py, R * 0.3, px, py, R);
    g.addColorStop(0, `rgba(58,52,34,${a})`); g.addColorStop(1, 'rgba(58,52,34,0)');
    cx.fillStyle = g; cx.fillRect(px - R, py - R, R * 2, R * 2);
  };
  for (const b of BUNKERS) wear(b.x, b.z, Math.max(b.hx ?? 0.5, b.hz ?? 0.5) + 1.3, 0.32);
  for (const sgn of [1, -1]) { wear(0, FIELD.startZ * sgn, 2.2, 0.4); wear(0, FIELD.startZ * sgn * 0.8, 2.5, 0.18); }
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

  addSurroundings(scene, W, L, gapX, gapZ);

  const solids: THREE.Mesh[] = [];
  for (const b of BUNKERS) { const m = bunkerMesh(b); scene.add(m); solids.push(m); }

  // fast ray tests against the real inflatable shapes (paint, aim, viewmodel collision)
  for (const m of solids) if ((m as THREE.Mesh).isMesh) (m as THREE.Mesh).geometry.computeBoundsTree();
  for (const m of solids) { m.castShadow = true; m.receiveShadow = true; }
  turf.receiveShadow = true; floor.receiveShadow = true;
  const dust = addDust(scene);
  return { scene, solids, ground: turf, tick: (dt: number) => { if (!(dt > 0)) return; dust(dt); rave(dt); } };
}

/** Netting, posts, hanging lights, flag stations and pit gear around the field. */
function addSurroundings(scene: THREE.Scene, W: number, L: number, gapX: number, gapZ: number) {
  const metal = new THREE.MeshStandardMaterial({ color: 0x2a2b2f, roughness: 0.5, metalness: 0.6 });
  const NET_H = 5.5, nx = W + 1.5, nz = L + 1.5;
  // safety netting on posts all round the field
  for (const [len, x, z, ry] of [[nx * 2, 0, nz, 0], [nx * 2, 0, -nz, 0], [nz * 2, nx, 0, Math.PI / 2], [nz * 2, -nx, 0, Math.PI / 2]] as const) {
    const net = new THREE.Mesh(new THREE.PlaneGeometry(len, NET_H), new THREE.MeshBasicMaterial({ map: netTexture([len / 0.11, NET_H / 0.11]), transparent: true, alphaTest: 0.35, side: THREE.DoubleSide, color: 0x9a9aa0 }));
    net.position.set(x, NET_H / 2, z); net.rotation.y = ry; scene.add(net);
    // weighted skirt along the bottom
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(len, 0.35, 0.04), new THREE.MeshStandardMaterial({ color: 0x111114, roughness: 0.9 }));
    skirt.position.set(x, 0.175, z); skirt.rotation.y = ry; scene.add(skirt);
    const posts = Math.round(len / 6);
    for (let i = 0; i <= posts; i++) {
      const u = -len / 2 + (i / posts) * len;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, NET_H + 0.3, 8), metal);
      post.position.set(x + (ry ? 0 : u), (NET_H + 0.3) / 2, z + (ry ? u : 0)); scene.add(post);
    }
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, len, 4), metal);
    cable.rotation.z = Math.PI / 2; cable.position.set(x, NET_H, z); cable.rotation.y = ry; scene.add(cable);
  }

  // hanging high-bay lights over the field
  const housing = new THREE.MeshStandardMaterial({ color: 0x3a3b40, roughness: 0.4, metalness: 0.7 });
  const glow = new THREE.MeshBasicMaterial({ color: 0xfff3e0 });
  for (const lx of [-10, 0, 10]) for (const lz of [-18, -6, 6, 18]) {
    const fx = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.14, 0.45), housing);
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.36), glow); panel.rotation.x = Math.PI / 2; panel.position.y = -0.072;
    fx.add(box, panel);
    for (const sx of [-0.6, 0.6]) { const w = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 3, 3), metal); w.position.set(sx, 1.5, 0); fx.add(w); }
    fx.position.set(lx, 8.5, lz); scene.add(fx);
  }

  // flag stations behind each start box
  for (const [sgn, col] of [[1, 0xd7263d], [-1, 0x2a6fdb]] as const) {
    const z = sgn * (FIELD.startZ + 0.9);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 2.2, 8), metal); pole.position.set(0, 1.1, z); scene.add(pole);
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.4, 6, 2), new THREE.MeshStandardMaterial({ color: col, roughness: 0.7, side: THREE.DoubleSide }));
    const fp = flag.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < fp.count; i++) fp.setZ(i, Math.sin((fp.getX(i) + 0.3) * 7) * 0.04 * (fp.getX(i) + 0.3));
    flag.geometry.computeVertexNormals();
    flag.position.set(0.31, 1.95, z); scene.add(flag);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.3, 0.1, 16), metal); base.position.set(0, 0.05, z); scene.add(base);
  }

  // pit area behind each end: canopy, tables, gear bags, tank stands
  const fabric = (c: number) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.85, side: THREE.DoubleSide });
  const table = new THREE.MeshStandardMaterial({ color: 0xd8d6cf, roughness: 0.6 });
  for (const [sgn, col] of [[1, 0x8a1c27], [-1, 0x1d3f7a]] as const) {
    const z = sgn * (L + 2.75);
    for (const cxp of [-11, 9]) {
      // pop-up canopy
      const can = new THREE.Group();
      for (const [ax, az] of [[-1.5, -1.2], [1.5, -1.2], [-1.5, 1.2], [1.5, 1.2]]) { const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 2.4, 6), metal); leg.position.set(ax, 1.2, az); can.add(leg); }
      const roof = new THREE.Mesh(new THREE.ConeGeometry(2.2, 0.7, 4, 1, true), fabric(col)); roof.rotation.y = Math.PI / 4; roof.scale.set(1.0, 1, 0.8); roof.position.y = 2.75; can.add(roof);
      const val = new THREE.Mesh(new THREE.BoxGeometry(3.05, 0.25, 2.45), fabric(col)); val.position.y = 2.32; (val.material as THREE.MeshStandardMaterial).side = THREE.FrontSide; can.add(val);
      // table with gear
      const top = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.05, 0.75), table); top.position.set(0, 0.74, 0); can.add(top);
      for (const tx of [-0.8, 0.8]) for (const tz of [-0.3, 0.3]) { const l = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.72, 4), metal); l.position.set(tx, 0.36, tz); can.add(l); }
      for (let i = 0; i < 3; i++) { // pods, hoppers, masks as simple shapes
        const pod = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.22, 10), fabric([0xffffff, 0x111111, 0xff8a1f][i])); pod.position.set(-0.6 + i * 0.12, 0.88, -0.1); can.add(pod);
      }
      const hop = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 8), fabric(0xeeeeee)); hop.scale.set(1, 0.8, 1.3); hop.position.set(0.3, 0.85, 0.05); can.add(hop);
      // gear bags on the floor
      for (let i = 0; i < 2; i++) { const bag = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.35, 0.4), fabric(i ? 0x1a1a1d : col)); bag.position.set(-0.9 + i * 1.6, 0.175, 0.85); bag.rotation.y = (Math.random() - 0.5) * 0.6; can.add(bag); }
      // air tank stand
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.45, 10), new THREE.MeshStandardMaterial({ color: 0x9ea3a8, roughness: 0.3, metalness: 0.8 })); tank.position.set(1.2, 0.95, -0.15); tank.rotation.z = 1.2; can.add(tank);
      can.position.set(cxp, 0, z); can.rotation.y = sgn > 0 ? 0 : Math.PI; scene.add(can);
    }
  }
  void gapX; void gapZ;
}

/**
 * Rave rig: a low directional key that throws long hard shadows, coloured side washes,
 * moving-head spots sweeping the field and laser fans scanning through the haze.
 */
function addRaveLights(scene: THREE.Scene) {
  const PAL = [0xff2bd6, 0x22e1ff, 0x7b2bff, 0x2bff88, 0xff3b3b, 0xffd12b].map((c) => new THREE.Color(c));
  // key: low and raking for long, sharp shadows
  const key = new THREE.DirectionalLight(0xd9c8ff, 1.5);
  key.position.set(-22, 9, -14); key.target.position.set(0, 0, 0);
  key.castShadow = true; key.shadow.mapSize.set(2048, 2048);
  const sc = key.shadow.camera; sc.left = -32; sc.right = 32; sc.top = 32; sc.bottom = -32; sc.near = 1; sc.far = 80;
  key.shadow.bias = -0.0005; key.shadow.normalBias = 0.03;
  scene.add(key, key.target);
  const washL = new THREE.DirectionalLight(0xff2bd6, 0.55); washL.position.set(25, 4, 6);
  const washR = new THREE.DirectionalLight(0x22e1ff, 0.55); washR.position.set(-25, 4, -6);
  scene.add(washL, washR);

  // beam texture: fades out along its length
  const cv = document.createElement('canvas'); cv.width = 4; cv.height = 128;
  const cx = cv.getContext('2d')!, g = cx.createLinearGradient(0, 0, 0, 128);
  g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.6, 'rgba(255,255,255,0.4)'); g.addColorStop(1, 'rgba(255,255,255,1)');
  cx.fillStyle = g; cx.fillRect(0, 0, 4, 128);
  const beamTex = new THREE.CanvasTexture(cv);
  const housing = new THREE.MeshStandardMaterial({ color: 0x15151a, roughness: 0.4, metalness: 0.8 });

  // moving heads on the rafters
  const heads: { spot: THREE.SpotLight; cone: THREE.Mesh; lens: THREE.MeshBasicMaterial; ph: number; base: THREE.Vector3 }[] = [];
  const H = 10.5;
  for (const [x, z] of [[-12, -16], [12, -16], [-12, 16], [12, 16], [0, -24], [0, 24]]) {
    const spot = new THREE.SpotLight(0xffffff, 380, 60, 0.18, 0.4, 1.5);
    spot.position.set(x, H, z); scene.add(spot, spot.target);
    const len = 16;
    const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.08, Math.tan(0.18) * len, len, 16, 1, true),
      new THREE.MeshBasicMaterial({ map: beamTex, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
    cone.geometry.translate(0, -len / 2, 0); // pivot at the lamp
    cone.position.copy(spot.position); scene.add(cone);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 0.45, 12), housing); body.position.set(x, H + 0.3, z); scene.add(body);
    const lens = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const l = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 8), lens); l.position.set(x, H, z); scene.add(l);
    heads.push({ spot, cone, lens, ph: Math.random() * 10, base: new THREE.Vector3(x * 0.3, 0, z * 0.3) });
  }

  // lasers: fans of thin bright lines from emitters at each end
  const lasers: { m: THREE.Mesh; from: THREE.Vector3; i: number; n: number; side: number }[] = [];
  const laserGeo = new THREE.CylinderGeometry(0.012, 0.012, 1, 4, 1, true); laserGeo.translate(0, 0.5, 0);
  for (const side of [1, -1]) {
    const from = new THREE.Vector3(side * 8, 7.5, side * (FIELD.halfLength + 3));
    const em = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.5), housing); em.position.copy(from); scene.add(em);
    const n = 9;
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(laserGeo, new THREE.MeshBasicMaterial({ color: 0x2bff88, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
      m.position.copy(from); m.scale.set(1, 70, 1); scene.add(m);
      lasers.push({ m, from, i, n, side });
    }
  }

  let t = 0;
  const up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3(), tmp = new THREE.Color();
  return (dt: number) => {
    t += dt;
    // key slowly drifts between violet and pink
    key.color.copy(PAL[2]).lerp(PAL[0], 0.5 + 0.5 * Math.sin(t * 0.15)).lerp(new THREE.Color(0xffffff), 0.55);
    heads.forEach((h, k) => {
      // figure-eight sweep across the field, colour steps every couple of seconds
      const a = t * 0.6 + h.ph;
      h.spot.target.position.set(h.base.x + Math.sin(a) * 9, 0, h.base.z + Math.sin(a * 2) * 6);
      h.spot.target.updateMatrixWorld();
      const c = PAL[(Math.floor(t / 2.2) + k) % PAL.length];
      tmp.copy(h.spot.color).lerp(c, Math.min(1, dt * 4)); h.spot.color.copy(tmp);
      (h.cone.material as THREE.MeshBasicMaterial).color.copy(tmp); h.lens.color.copy(tmp);
      dir.copy(h.spot.target.position).sub(h.spot.position).normalize();
      h.cone.quaternion.setFromUnitVectors(up.clone().negate(), dir);
    });
    // lasers fan and scan; colour per side, flips on the beat
    const beat = Math.floor(t / 1.6) % 2;
    for (const L of lasers) {
      const spread = 0.9, u = (L.i / (L.n - 1) - 0.5) * spread;
      const yaw = u + Math.sin(t * 0.8 + L.side) * 0.35;
      const pitch = -0.18 - 0.12 * Math.sin(t * 1.3 + L.i * 0.4 + L.side * 2);
      dir.set(Math.sin(yaw), Math.sin(pitch), -L.side * Math.cos(yaw)).normalize();
      L.m.quaternion.setFromUnitVectors(up, dir);
      (L.m.material as THREE.MeshBasicMaterial).color.copy(PAL[(L.side > 0 ? 3 : 0) + beat]);
      (L.m.material as THREE.MeshBasicMaterial).opacity = 0.55 + 0.3 * Math.sin(t * 9 + L.i);
    }
  };
}

/** Slow-drifting dust motes over the field, catching the light. */
function addDust(scene: THREE.Scene) {
  const N = 1800, W = FIELD.halfWidth + 2, L = FIELD.halfLength + 2;
  const pos = new Float32Array(N * 3), vel = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    pos[i * 3] = (Math.random() * 2 - 1) * W; pos[i * 3 + 1] = Math.random() * 7; pos[i * 3 + 2] = (Math.random() * 2 - 1) * L;
    vel[i * 3] = (Math.random() - 0.5) * 0.08; vel[i * 3 + 1] = (Math.random() - 0.5) * 0.03; vel[i * 3 + 2] = (Math.random() - 0.5) * 0.08;
  }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const cv = document.createElement('canvas'); cv.width = cv.height = 32;
  const cx = cv.getContext('2d')!, g = cx.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(1, 'rgba(255,255,255,0)'); cx.fillStyle = g; cx.fillRect(0, 0, 32, 32);
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.035, map: new THREE.CanvasTexture(cv), color: 0xffe9d0, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
  pts.frustumCulled = false; scene.add(pts);
  let t = 0;
  return (dt: number) => {
    t += dt;
    for (let i = 0; i < N; i++) {
      const k = i * 3;
      pos[k] += (vel[k] + Math.sin(t * 0.3 + i) * 0.02) * dt; pos[k + 1] += vel[k + 1] * dt; pos[k + 2] += (vel[k + 2] + Math.cos(t * 0.25 + i) * 0.02) * dt;
      if (pos[k + 1] < 0) pos[k + 1] = 7; else if (pos[k + 1] > 7) pos[k + 1] = 0;
      if (Math.abs(pos[k]) > W) pos[k] = -Math.sign(pos[k]) * W;
      if (Math.abs(pos[k + 2]) > L) pos[k + 2] = -Math.sign(pos[k + 2]) * L;
    }
    geo.attributes.position.needsUpdate = true;
  };
}
