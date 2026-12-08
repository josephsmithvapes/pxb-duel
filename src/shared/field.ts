// Field layout and collision shapes. Pure data + math (no Three.js) so the
// game server can use the exact same field later.
//
// Coordinates: metres, Y up. The field runs along Z. Player A starts at +Z
// facing -Z, player B at -Z facing +Z. Snake side is -X for both.

export type BunkerKind = 'snake' | 'can' | 'cube' | 'temple' | 'tree' | 'dorito' | 'log' | 'maya' | 'brick' | 'tube';

export interface Bunker {
  kind: BunkerKind;
  x: number;
  z: number;
  // box: half sizes; cylinder: radius in hx, hz unused
  shape: 'box' | 'cyl';
  hx: number;
  hz: number;
  h: number; // height
}

// 2026 Field of Fire North 1v1 duel layout: 150 x 120 ft field.
export const FIELD = {
  halfWidth: 18.29, // X (120 ft wide)
  halfLength: 22.86, // Z (150 ft long)
  startZ: 21.6, // start box at the back line
};
const FT = 0.3048;

function box(kind: BunkerKind, x: number, z: number, w: number, d: number, h: number): Bunker {
  return { kind, x, z, shape: 'box', hx: w / 2, hz: d / 2, h };
}
export function cyl(kind: BunkerKind, x: number, z: number, r: number, h: number): Bunker {
  return { kind, x, z, shape: 'cyl', hx: r, hz: r, h };
}

// One half (player A's side, +Z), measured from the layout in feet: x across, z from the 50.
// Temples run down the -X side, doritos down the +X side; mirrored across the 50 for player B.
const T = (xf: number, zf: number) => box('temple', xf * FT, zf * FT, 1.45, 1.45, 1.65);
const D = (xf: number, zf: number) => box('dorito', xf * FT, zf * FT, 1.6, 1.6, 1.5);
const HALF: Bunker[] = [
  box('brick', 0, 40 * FT, 2.6, 1.0, 1.0), // home bunker
  box('tube', -21 * FT, 33.6 * FT, 0.76, 2.4, 0.76),
  box('tube', 21 * FT, 33.6 * FT, 0.76, 2.4, 0.76),
  T(-8.4, 29.5), T(-13.0, 19.2), T(-5.4, 14.5), T(-15.5, 6.2),
  D(9.8, 30), D(6.5, 21), D(13.4, 10.5),
];

const CENTER: Bunker[] = [T(-5.4, 0), D(7, 0)];

export const BUNKERS: Bunker[] = [
  ...HALF,
  ...HALF.map((b) => ({ ...b, z: -b.z })),
  ...CENTER,
];

export const PLAYER_RADIUS = 0.32;

/** Push a circle (x,z,r) out of all bunkers and keep it inside the field. Returns corrected position. */
export function resolveCircle(x: number, z: number, r: number): [number, number] {
  for (let pass = 0; pass < 2; pass++) {
    for (const b of BUNKERS) {
      if (b.shape === 'cyl') {
        const dx = x - b.x, dz = z - b.z;
        const d = Math.hypot(dx, dz), min = b.hx + r;
        if (d < min && d > 1e-6) { x = b.x + (dx / d) * min; z = b.z + (dz / d) * min; }
      } else {
        const cx = Math.max(b.x - b.hx, Math.min(x, b.x + b.hx));
        const cz = Math.max(b.z - b.hz, Math.min(z, b.z + b.hz));
        const dx = x - cx, dz = z - cz;
        const d = Math.hypot(dx, dz);
        if (d < r) {
          if (d > 1e-6) { x = cx + (dx / d) * r; z = cz + (dz / d) * r; }
          else {
            // centre inside the box: push out along the shallowest axis
            const px = b.hx + r - Math.abs(x - b.x), pz = b.hz + r - Math.abs(z - b.z);
            if (px < pz) x += Math.sign(x - b.x || 1) * px; else z += Math.sign(z - b.z || 1) * pz;
          }
        }
      }
    }
  }
  x = Math.max(-FIELD.halfWidth + r, Math.min(FIELD.halfWidth - r, x));
  z = Math.max(-FIELD.halfLength + r, Math.min(FIELD.halfLength - r, z));
  return [x, z];
}

/** Distance along a horizontal ray (from x,z in dir dx,dz) to the first bunker taller than y, up to maxD. */
export function rayToCover(x: number, z: number, y: number, dx: number, dz: number, maxD: number): number {
  let best = maxD;
  for (const b of BUNKERS) {
    if (b.h < y) continue;
    let t: number | null = null;
    if (b.shape === 'cyl') {
      const ox = x - b.x, oz = z - b.z;
      const bq = ox * dx + oz * dz, c = ox * ox + oz * oz - b.hx * b.hx;
      const disc = bq * bq - c;
      if (disc >= 0) { const tt = -bq - Math.sqrt(disc); if (tt >= 0) t = tt; }
    } else {
      let tmin = -Infinity, tmax = Infinity;
      for (const [o, d, lo, hi] of [[x, dx, b.x - b.hx, b.x + b.hx], [z, dz, b.z - b.hz, b.z + b.hz]] as const) {
        if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) { tmin = Infinity; break; } }
        else { let t1 = (lo - o) / d, t2 = (hi - o) / d; if (t1 > t2) [t1, t2] = [t2, t1]; tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2); }
      }
      if (tmin <= tmax && tmin >= 0) t = tmin;
    }
    if (t !== null && t < best) best = t;
  }
  return best;
}
