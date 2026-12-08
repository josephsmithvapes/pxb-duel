// Field layout and collision shapes. Pure data + math (no Three.js) so the
// game server can use the exact same field later.
//
// Coordinates: metres, Y up. The field runs along Z. Player A starts at +Z
// facing -Z, player B at -Z facing +Z. Snake side is -X for both.

export type BunkerKind = 'snake' | 'can' | 'brick' | 'temple' | 'tree' | 'dorito' | 'cake' | 'maya';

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

export const FIELD = {
  halfWidth: 12.5, // X
  halfLength: 20, // Z
  startZ: 18.5,
};

function box(kind: BunkerKind, x: number, z: number, w: number, d: number, h: number): Bunker {
  return { kind, x, z, shape: 'box', hx: w / 2, hz: d / 2, h };
}
function cyl(kind: BunkerKind, x: number, z: number, r: number, h: number): Bunker {
  return { kind, x, z, shape: 'cyl', hx: r, hz: r, h };
}

// One half (player A's side, +Z). Mirrored across the 50 line for player B.
const HALF: Bunker[] = [
  box('snake', -10.5, 9.5, 1.0, 5.0, 0.8),
  cyl('can', -8, 15, 0.55, 1.8),
  box('brick', 2.5, 16, 1.6, 0.8, 1.0),
  box('temple', -3.5, 12.5, 1.4, 1.0, 1.6),
  cyl('tree', 1.5, 9, 0.6, 2.0),
  box('dorito', 8.5, 12, 1.6, 1.2, 1.3),
  box('cake', -4, 5, 1.8, 1.6, 0.9),
];

const CENTER: Bunker[] = [
  box('maya', 0, 0, 2.0, 1.0, 1.8),
  box('dorito', 9, 0, 1.6, 1.2, 1.3),
];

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
