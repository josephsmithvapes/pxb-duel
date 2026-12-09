import * as THREE from 'three';
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BUNKERS, type Bunker } from '../shared/field';
import { splatTextures } from './textures';

/**
 * Old paint from earlier games: spatter and broken shells all over the turf, heaviest at the foot of each
 * bunker's front (the side facing into the field), and dried splats on the bunkers' fronts.
 * Built once at load, drawn in two batches (ground, bunkers); nothing here is hit-tested or updated per frame.
 */
const PAINT = ['#ff4fa3', '#ffd23a', '#ff8a1f', '#3cff96', '#38d3ff', '#f2f2f2', '#b14dff', '#e8ff3a'];
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];

/** the way a bunker faces into the field: toward the 50 line, a little toward the middle */
function frontOf(b: Bunker) {
  const f = new THREE.Vector2(-b.x * 0.25, Math.abs(b.z) < 2 ? 0 : -Math.sign(b.z));
  return f.lengthSq() < 1e-6 ? new THREE.Vector2(0, 1) : f.normalize();
}

export function addFieldPaint(scene: THREE.Scene, bunkerMeshes: THREE.Mesh[]) {
  const field = BUNKERS.filter((b) => !b.practice);
  // ---- ground: one painted patch per bunker, all tiles of one atlas, one draw call ----
  const T = 256, cols = 6, rows = Math.ceil(field.length / cols);
  const atlas = document.createElement('canvas'); atlas.width = T * cols; atlas.height = T * rows;
  const g = atlas.getContext('2d')!;
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  field.forEach((b, i) => {
    const ext = Math.max(b.hx, b.hz) + 2.0, W = ext * 2, px = T / W; // metres -> tile pixels
    const ox = (i % cols) * T, oy = Math.floor(i / cols) * T;
    const toPx = (x: number, z: number) => [ox + (x - b.x + ext) * px, oy + (z - b.z + ext) * px] as const;
    const f = frontOf(b);
    const blob = (x: number, z: number, r: number, col: string, a: number) => {
      const [X, Y] = toPx(x, z), R = Math.max(0.8, r * px);
      g.globalAlpha = a; g.fillStyle = col; g.beginPath();
      for (let k = 0; k <= 10; k++) { const t = (k / 10) * Math.PI * 2, rr = R * (0.7 + Math.random() * 0.5); g.lineTo(X + Math.cos(t) * rr, Y + Math.sin(t) * rr); }
      g.fill();
    };
    const shell = (x: number, z: number, col: string) => {
      const [X, Y] = toPx(x, z), R = rnd(0.006, 0.01) * px * 1.6, a0 = rnd(0, 6);
      g.globalAlpha = 0.9; g.strokeStyle = col; g.lineWidth = Math.max(0.8, R * 0.45);
      g.beginPath(); g.arc(X, Y, Math.max(1, R), a0, a0 + rnd(1.2, 2.6)); g.stroke();
    };
    // points round the bunker's foot, weighted to the front, falling off with distance
    const N = 420;
    for (let k = 0; k < N; k++) {
      let ex: number, ez: number, nx: number, nz: number;
      if (b.shape === 'cyl') { const t = rnd(0, Math.PI * 2); nx = Math.cos(t); nz = Math.sin(t); ex = b.x + nx * b.hx; ez = b.z + nz * b.hx; }
      else {
        const side = Math.floor(Math.random() * 4), u = rnd(-1, 1);
        [nx, nz] = [[1, 0], [-1, 0], [0, 1], [0, -1]][side];
        ex = b.x + (nx ? nx * b.hx : u * b.hx); ez = b.z + (nz ? nz * b.hz : u * b.hz);
      }
      const front = Math.max(0, nx * f.x + nz * f.y);
      if (Math.random() > 0.12 + 0.88 * Math.pow(front, 1.4)) continue;
      const d = -Math.log(1 - Math.random() * 0.98) * 0.32 * (0.6 + front); // mostly right at the foot
      const x = ex + nx * d + rnd(-0.15, 0.15), z = ez + nz * d + rnd(-0.15, 0.15);
      if (Math.random() < 0.35) shell(x, z, Math.random() < 0.5 ? '#f3ead2' : pick(PAINT));
      else blob(x, z, rnd(0.015, 0.07) * (Math.random() < 0.08 ? 2.2 : 1), pick(PAINT), rnd(0.35, 0.8));
    }
    // a light scatter over the rest of the patch
    for (let k = 0; k < 60; k++) blob(b.x + rnd(-ext, ext), b.z + rnd(-ext, ext), rnd(0.01, 0.03), pick(PAINT), rnd(0.2, 0.45));
    // feather the tile's edge so patches blend into the turf
    const grad = g.createRadialGradient(ox + T / 2, oy + T / 2, T * 0.32, ox + T / 2, oy + T / 2, T * 0.5);
    grad.addColorStop(0, 'rgba(0,0,0,0)'); grad.addColorStop(1, 'rgba(0,0,0,1)');
    g.globalAlpha = 1; g.globalCompositeOperation = 'destination-out'; g.fillStyle = grad; g.fillRect(ox, oy, T, T); g.globalCompositeOperation = 'source-over';
    // the quad
    const base = pos.length / 3, y = 0.009;
    pos.push(b.x - ext, y, b.z - ext, b.x + ext, y, b.z - ext, b.x + ext, y, b.z + ext, b.x - ext, y, b.z + ext);
    const u0 = ox / atlas.width, u1 = (ox + T) / atlas.width, v0 = 1 - oy / atlas.height, v1 = 1 - (oy + T) / atlas.height;
    uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
    idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  });
  const gg = new THREE.BufferGeometry();
  gg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); gg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); gg.setIndex(idx);
  gg.computeVertexNormals();
  const gt = new THREE.CanvasTexture(atlas); gt.colorSpace = THREE.SRGBColorSpace; gt.anisotropy = 4;
  const ground = new THREE.Mesh(gg, new THREE.MeshStandardMaterial({ map: gt, transparent: true, depthWrite: false, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -1 }));
  ground.renderOrder = 1; ground.receiveShadow = true; scene.add(ground);

  // ---- bunkers: dried splats on the fronts, built a few bunkers per frame, then merged into one mesh ----
  const tex = splatTextures(4);
  const sAtlas = document.createElement('canvas'); sAtlas.width = sAtlas.height = 512;
  const sg = sAtlas.getContext('2d')!;
  tex.forEach((t, k) => sg.drawImage(t.image as CanvasImageSource, (k % 2) * 256, Math.floor(k / 2) * 256, 256, 256));
  const sTex = new THREE.CanvasTexture(sAtlas); sTex.colorSpace = THREE.SRGBColorSpace;
  const parts: THREE.BufferGeometry[] = [];
  const ray = new THREE.Raycaster();
  const byBunker = new Map<Bunker, THREE.Mesh>();
  for (const m of bunkerMeshes) if (m.userData.bunker) byBunker.set(m.userData.bunker, m);
  let i = 0;
  const step = () => {
    for (let n = 0; n < 4 && i < field.length; n++, i++) {
      const b = field[i], m = byBunker.get(b); if (!m) continue;
      const f = frontOf(b), front = new THREE.Vector3(f.x, 0, f.y);
      const side = new THREE.Vector3(-front.z, 0, front.x);
      const count = 8 + Math.floor(Math.random() * 3);
      for (let k = 0; k < count; k++) {
        // mostly low on the front; a few higher up and round the sides
        const h = Math.random() < 0.7 ? rnd(0.08, Math.min(0.8, b.h * 0.55)) : rnd(0.2, b.h * 0.9);
        const dir = front.clone().addScaledVector(side, rnd(-0.6, 0.6)).normalize();
        const o = new THREE.Vector3(b.x, h, b.z).addScaledVector(dir, 4).addScaledVector(side, rnd(-b.hx, b.hx) * 0.8);
        ray.set(o, dir.clone().negate()); ray.far = 6;
        const hit = ray.intersectObject(m, false)[0]; if (!hit || !hit.face) continue;
        const nrm = hit.face.normal.clone().transformDirection(m.matrixWorld);
        const size = rnd(0.1, 0.24), stretch = 1 + Math.random() * 0.8;
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), nrm).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), rnd(0, 6.28)));
        const dg = new DecalGeometry(m, hit.point, new THREE.Euler().setFromQuaternion(q), new THREE.Vector3(size, size * stretch, 0.15));
        if (!dg.attributes.position || dg.attributes.position.count === 0) continue;
        // which splat shape (atlas quarter) and its colour, faded like dried paint
        const kq = Math.floor(Math.random() * 4), uvA = dg.attributes.uv as THREE.BufferAttribute;
        for (let v = 0; v < uvA.count; v++) uvA.setXY(v, (kq % 2) * 0.5 + uvA.getX(v) * 0.5, 0.5 - Math.floor(kq / 2) * 0.5 + uvA.getY(v) * 0.5);
        const c = new THREE.Color(pick(PAINT)).lerp(new THREE.Color(0x777777), rnd(0.1, 0.35));
        const col = new Float32Array(dg.attributes.position.count * 4);
        const al = rnd(0.55, 0.85);
        for (let v = 0; v < dg.attributes.position.count; v++) col.set([c.r, c.g, c.b, al], v * 4);
        dg.setAttribute('color', new THREE.BufferAttribute(col, 4));
        parts.push(dg);
      }
    }
    if (i < field.length) { setTimeout(step, 0); return; }
    if (!parts.length) return;
    const merged = mergeGeometries(parts, false); parts.forEach((p) => p.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ map: sTex, vertexColors: true, transparent: true, alphaTest: 0.05, depthWrite: false, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
    mesh.renderOrder = 1; scene.add(mesh);
  };
  setTimeout(step, 0);

  return ground;
}
