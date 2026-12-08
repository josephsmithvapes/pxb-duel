import * as THREE from 'three';
import type { MountSpot } from '../shared/cover';

/**
 * Helpers for finding where you're actually covered while playing a bunker. All of it is
 * worked out from where the opponent's eyes can be right now (out at either edge of her
 * bunker), not from the shape of your own bunker alone.
 *  - meter:  screen edges glow when she could see part of you
 *  - turf:   faint wedge on the ground where her view is blocked
 *  - settle: let go of the lean and you slide to the nearest covered spot
 *  - dial:   gauge of where your head is along the bunker, with the covered span marked
 */
export type AidId = 'meter' | 'turf' | 'settle' | 'dial';
export const AIDS: Record<AidId, string> = { meter: 'METER', turf: 'TURF', settle: 'SETTLE', dial: 'DIAL' };
export const AIDS_KEY = 'pxb.tuckaids.v1';
export function loadAids(): Record<AidId, boolean> {
  const d = { meter: true, turf: true, settle: true, dial: true };
  try { return { ...d, ...JSON.parse(localStorage.getItem(AIDS_KEY) || '{}') }; } catch { return d; }
}
export function saveAids(a: Record<AidId, boolean>) { try { localStorage.setItem(AIDS_KEY, JSON.stringify(a)); } catch { /* ignore */ } }

const ray = new THREE.Raycaster();
(ray as unknown as { firstHitOnly: boolean }).firstHitOnly = true;
const dir = new THREE.Vector3();

/** body sample points (head, both shoulders, hips, knee) for someone standing at x,z with eyes at eyeY */
function body(x: number, z: number, eyeY: number, tx: number, tz: number, headX = x, headZ = z, out: THREE.Vector3[] = []) {
  out.length = 0;
  const sh = eyeY - 0.22, hip = Math.min(0.9, eyeY - 0.42);
  out.push(new THREE.Vector3(headX, eyeY + 0.05, headZ));
  out.push(new THREE.Vector3(x + tx * 0.2, sh, z + tz * 0.2), new THREE.Vector3(x - tx * 0.2, sh, z - tz * 0.2));
  out.push(new THREE.Vector3(x + tx * 0.12, hip, z + tz * 0.12), new THREE.Vector3(x - tx * 0.12, hip, z - tz * 0.12));
  out.push(new THREE.Vector3(x, 0.4, z));
  return out;
}

export class TuckAids {
  on = loadAids();
  /** 0..1 share of your body she could see from any of her spots */
  exposure = 0;
  /** which way the seen part is, on screen: -1 left, 1 right, 0 centre */
  exposureSide = 0;
  /** along-the-face samples for the dial and settle: head position u -> exposure */
  private samples: { u: number; e: number }[] = [];
  private eyes: THREE.Vector3[] = [];
  private turf: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private sampleT = 0;
  private tex: THREE.DataTexture;
  private grid = { nu: 28, nd: 14, row: 0 };
  private turfFor = -1;
  private pts: THREE.Vector3[] = [];

  constructor(scene: THREE.Scene, private solids: THREE.Object3D[]) {
    const { nu, nd } = this.grid;
    this.tex = new THREE.DataTexture(new Uint8Array(nu * nd * 4), nu, nd);
    this.tex.magFilter = THREE.LinearFilter; this.tex.minFilter = THREE.LinearFilter;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    geo.setIndex([0, 2, 1, 0, 3, 2]);
    this.turf = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
    this.turf.frustumCulled = false; this.turf.renderOrder = 2;
    (this.turf.material as THREE.MeshBasicMaterial).side = THREE.DoubleSide; this.turf.visible = false;
    scene.add(this.turf);
  }

  /** 0..1 how much of these points any of her eyes can see */
  private seen(pts: THREE.Vector3[], weightHead = 2) {
    let vis = 0, tot = 0;
    for (let k = 0; k < pts.length; k++) {
      const w = k === 0 ? weightHead : 1; tot += w;
      for (const e of this.eyes) {
        dir.subVectors(pts[k], e); const d = dir.length(); dir.divideScalar(d);
        ray.set(e, dir); ray.far = d - 0.05;
        if (ray.intersectObjects(this.solids, false).length === 0) { vis += w; break; }
      }
    }
    return vis / tot;
  }

  /** call each frame. Returns the lateral spot to settle into when not peeking (undefined: no change) */
  update(dt: number, eyes: THREE.Vector3[], inCover: boolean, sp: MountSpot | null, px: number, pz: number, camPos: THREE.Vector3, camRight: THREE.Vector3, eyeY: number, lateral: number, off: number): number | undefined {
    this.eyes = eyes;
    // where you are right now
    const tx = sp ? sp.tx : camRight.x, tz = sp ? sp.tz : camRight.z;
    body(px, pz, eyeY, tx, tz, camPos.x, camPos.z, this.pts);
    this.exposure = this.seen(this.pts);
    // which side on screen: compare head vs shoulders seen
    if (this.exposure > 0.01) {
      const sR = this.seen([this.pts[1]], 1), sL = this.seen([this.pts[2]], 1);
      const sgn = Math.sign((sR - sL) * (tx * camRight.x + tz * camRight.z));
      this.exposureSide = sgn;
    } else this.exposureSide = 0;

    this.turf.visible = false;
    if (!inCover || !sp) { this.turfFor = -1; this.samples.length = 0; return undefined; }
    this.sampleT -= dt;
    const resample = this.sampleT <= 0 || !this.samples.length;
    if (resample) { this.sampleT = 0.1; this.samples.length = 0; }

    // along the face: body slides with you up to the edges, the head leans past them
    const back = -0.55 * off, inset = 0.3;
    const bx0 = sp.x + sp.nx * back, bz0 = sp.z + sp.nz * back;
    const lo = sp.uMin + inset, hi = sp.uMax - inset;
    if (resample) for (let u = sp.uMin - 0.55; u <= sp.uMax + 0.55; u += 0.07) {
      const b = Math.max(Math.min(lo, 0), Math.min(Math.max(hi, 0), u));
      body(bx0 + sp.tx * b, bz0 + sp.tz * b, sp.eye, sp.tx, sp.tz, bx0 + sp.tx * u, bz0 + sp.tz * u, this.pts);
      this.samples.push({ u, e: this.seen(this.pts) });
    }

    // turf: a few rows a frame
    if (this.on.turf) {
      const { nu, nd } = this.grid, data = this.tex.image.data as Uint8Array;
      const w = sp.uMax - sp.uMin + 2.4, depth = 2.6;
      if (this.turfFor !== sp.bunker) { this.turfFor = sp.bunker; this.grid.row = 0; data.fill(0); }
      for (let n = 0; n < 2; n++) {
        const j = this.grid.row; this.grid.row = (j + 1) % nd;
        const dd = 0.1 + (j / (nd - 1)) * depth;
        for (let i = 0; i < nu; i++) {
          const u = sp.uMin - 1.2 + (i / (nu - 1)) * w;
          const x = sp.x + sp.tx * u - sp.nx * dd, z = sp.z + sp.tz * u - sp.nz * dd;
          this.pts.length = 0; this.pts.push(new THREE.Vector3(x, sp.eye + 0.05, z), new THREE.Vector3(x, Math.min(0.9, sp.eye - 0.42), z));
          const e = this.seen(this.pts, 1);
          const o = (j * nu + i) * 4;
          // safe = soft green; half seen = nothing; fully seen = faint red
          if (e < 0.01) { data[o] = 60; data[o + 1] = 255; data[o + 2] = 150; data[o + 3] = 70; }
          else if (e > 0.99) { data[o] = 255; data[o + 1] = 60; data[o + 2] = 80; data[o + 3] = 28; }
          else data[o + 3] = 0;
        }
      }
      this.tex.needsUpdate = true;
      // corners: v = 0 along the bunker face, v = 1 at the back (rows run the same way)
      const pos = this.turf.geometry.attributes.position as THREE.BufferAttribute;
      const ua = sp.uMin - 1.2, ub = ua + w, d0 = 0.1, d1 = 0.1 + depth;
      const P = (u: number, d: number, k: number) => pos.setXYZ(k, sp.x + sp.tx * u - sp.nx * d, 0.03, sp.z + sp.tz * u - sp.nz * d);
      P(ua, d0, 0); P(ub, d0, 1); P(ub, d1, 2); P(ua, d1, 3); pos.needsUpdate = true;
      this.tex.flipY = false;
      this.turf.visible = true;
    }

    if (!this.on.settle) return undefined;
    // nearest covered body spot (head straight up, not leaning) to where you are now
    let best: number | undefined, bestD = Infinity, leastE = Infinity, least = lateral;
    for (const s of this.samples) {
      if (s.u < lo - 1e-3 || s.u > hi + 1e-3) continue;
      if (s.e < 0.01 && Math.abs(s.u - lateral) < bestD) { bestD = Math.abs(s.u - lateral); best = s.u; }
      if (s.e < leastE) { leastE = s.e; least = s.u; }
    }
    return best ?? least;
  }

  /** draws the dial: the bunker's span, the covered stretch in green, and your head */
  drawDial(g: CanvasRenderingContext2D, W: number, H: number, sp: MountSpot, headU: number, flip: number) {
    g.clearRect(0, 0, W, H);
    if (!this.samples.length) return;
    const u0 = this.samples[0].u, u1 = this.samples[this.samples.length - 1].u;
    // draw from your point of view: flip so the bunker's left is screen left
    const X = (u: number) => { const t = (u - u0) / (u1 - u0); return 6 + (flip > 0 ? t : 1 - t) * (W - 12); };
    const y = H / 2;
    g.fillStyle = 'rgba(160,168,176,0.35)'; g.fillRect(X(sp.uMin), y - 5, X(sp.uMax) - X(sp.uMin), 10);
    if (flip < 0) { g.fillRect(X(sp.uMax), y - 5, X(sp.uMin) - X(sp.uMax), 10); }
    const sw = (W - 12) / this.samples.length + 1;
    for (const s of this.samples) {
      g.fillStyle = s.e < 0.01 ? '#3cff96' : s.e > 0.5 ? '#ff4655' : '#ffb03a';
      g.globalAlpha = s.e < 0.01 ? 0.85 : 0.55;
      g.fillRect(X(s.u) - sw / 2, y + 7, sw, 4);
    }
    g.globalAlpha = 1;
    g.fillStyle = '#ece8e1'; g.fillRect(X(headU) - 1.5, y - 10, 3, 24);
  }
}
