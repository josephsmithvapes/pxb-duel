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
  /** off the field, in the practice area (the bot never plays these) */
  practice?: boolean;
}

// 2026 Field of Fire North 1v1 duel layout: 150 x 120 ft field.
export const FIELD = {
  halfWidth: 18.29, // X (120 ft wide)
  halfLength: 22.86, // Z (150 ft long)
  startZ: 21.6, // start box at the back line
};
/** the hall round the field: netting just outside the lines, a range on +X, practice bunkers on -X */
export const VENUE = {
  netX: FIELD.halfWidth + 1.5, netZ: FIELD.halfLength + 1.5,
  halfX: FIELD.halfWidth + 16, halfZ: FIELD.halfLength + 4,
  /** gaps in the side netting at your end of the field (z range), so you can walk out */
  door: [FIELD.halfLength - 4.2, FIELD.halfLength - 1.4] as [number, number],
  /** gates at both ends (z ranges), each side; players who are out leave through the one at their end */
  doors: [[FIELD.halfLength - 4.2, FIELD.halfLength - 1.4], [-(FIELD.halfLength - 1.4), -(FIELD.halfLength - 4.2)]] as [number, number][],
  /** shooting range: lane centre x, shooting line z (facing -Z), chronograph a metre downrange */
  range: { x: FIELD.halfWidth + 9, lineZ: FIELD.halfLength - 1, chronoZ: FIELD.halfLength - 2.1, chronoY: 1.32 },
  practiceX: -(FIELD.halfWidth + 9),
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

// practice area beside the field: one of each to try cover on (two bricks for brick-to-brick)
const PX = -(18.29 + 9);
const PRACTICE: Bunker[] = [
  box('brick', PX, 16, 2.6, 1.0, 1.0), box('brick', PX, 9, 2.6, 1.0, 1.0),
  box('temple', PX - 2.5, 2, 1.45, 1.45, 1.65), box('dorito', PX + 2.5, 2, 1.6, 1.6, 1.5),
  box('tube', PX, -5, 0.76, 2.4, 0.76), box('temple', PX + 2.5, -12, 1.45, 1.45, 1.65), box('dorito', PX - 2.5, -12, 1.6, 1.6, 1.5),
].map((b) => ({ ...b, practice: true }));

export const BUNKERS: Bunker[] = [
  ...HALF,
  ...HALF.map((b) => ({ ...b, z: -b.z })),
  ...CENTER,
  ...PRACTICE,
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
  // the netting round the field is a wall, except the doors in the side nets at your end
  const V = VENUE;
  const inX = Math.abs(x) < V.netX, inZ = Math.abs(z) < V.netZ;
  const atDoor = V.doors.some(([a, b]) => z > a + r * 0.5 && z < b - r * 0.5);
  if (Math.abs(Math.abs(x) - V.netX) < r && Math.abs(z) < V.netZ + r && !atDoor) x = Math.sign(x) * (inX ? V.netX - r : V.netX + r);
  if (Math.abs(Math.abs(z) - V.netZ) < r && Math.abs(x) < V.netX + r) z = Math.sign(z) * (inZ ? V.netZ - r : V.netZ + r);
  x = Math.max(-V.halfX + r, Math.min(V.halfX - r, x));
  z = Math.max(-V.halfZ + r, Math.min(V.halfZ - r, z));
  return [x, z];
}

/** how bunkers are drawn (tapered superellipsoids: exponents e1, e2 and taper toward the top), see client/bunkers.ts */
const SHAPE: Partial<Record<BunkerKind, [number, number, number]>> = { temple: [0.22, 0.28, 0.38], dorito: [0.3, 0.3, 0.96], brick: [0.22, 0.2, 0], cube: [0.2, 0.22, 0], maya: [0.2, 0.22, 0], log: [0.25, 0.2, 0], can: [0.3, 1, 0], tree: [0.3, 1, 0] };
const spow = (v: number, e: number) => Math.pow(Math.abs(v), e);
/**
 * Horizontal distance (m) from a point to a bunker's real, drawn surface at that height: negative = inside it.
 * The drawn shapes are smaller than the collision boxes (doritos are nearly pyramids), so this is what a body
 * part or a barrel can be seen to sink into. Above the top: the height above it.
 */
export function bunkerSurfaceDist(k: Bunker, x: number, y: number, z: number): number {
  if (y < 0) y = 0;
  if (k.kind === 'tube' || k.kind === 'snake') { const r = Math.min(k.hx, k.h / 2); return Math.max(Math.hypot(x - k.x, y - r) - r, Math.abs(z - k.z) - k.hz); }
  if (y > k.h) return y - k.h;
  const [e1, e2, taper] = SHAPE[k.kind] ?? [0.25, 0.25, 0], b = k.h / 2;
  const cv = Math.pow(Math.max(0, 1 - spow((y - b) / b, 2 / e1)), e1 / 2), tk = 1 - taper * (y / k.h);
  const ax = Math.max(1e-6, k.hx * tk * cv), cz = Math.max(1e-6, k.hz * tk * cv), dx = x - k.x, dz = z - k.z, rp = Math.hypot(dx, dz);
  if (rp < 1e-6) return -Math.min(ax, cz);
  const F = Math.pow(spow(dx / ax, 2 / e2) + spow(dz / cz, 2 / e2), e2 / 2); // 1 on the outline, scales with distance
  return rp - rp / Math.max(F, 1e-6);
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

let STATIC_GRID: Uint8Array | null = null;
function staticBlocked(x: number, z: number, PAD: number) {
  const V = VENUE;
  for (const k of BUNKERS) {
    if (k.shape === 'cyl') { if (Math.hypot(x - k.x, z - k.z) < k.hx + PAD) return true; }
    else if (Math.abs(x - k.x) < k.hx + PAD && Math.abs(z - k.z) < k.hz + PAD) return true;
  }
  if (Math.abs(Math.abs(x) - V.netX) < 0.35 && Math.abs(z) < V.netZ && !V.doors.some(([a, c]) => z > a + 0.2 && z < c - 0.2)) return true;
  if (Math.abs(Math.abs(z) - V.netZ) < 0.35 && Math.abs(x) < V.netX) return true;
  return false;
}
/**
 * Walking path from one point to another round the bunkers, the netting (through the gates) and anything
 * else to keep clear of (e.g. the other player): A* on a half-metre grid, then straightened.
 */
export function planPath(fx: number, fz: number, tx: number, tz: number, avoid: { x: number; z: number; r: number }[] = []): { x: number; z: number }[] {
  const V = VENUE, C = 0.5, W = Math.ceil(V.halfX * 2 / C), H = Math.ceil(V.halfZ * 2 / C);
  const cx = (x: number) => Math.max(0, Math.min(W - 1, Math.floor((x + V.halfX) / C))), cz = (z: number) => Math.max(0, Math.min(H - 1, Math.floor((z + V.halfZ) / C)));
  const wx = (i: number) => -V.halfX + (i + 0.5) * C, wz = (j: number) => -V.halfZ + (j + 0.5) * C;
  const PAD = PLAYER_RADIUS + 0.25;
  // bunkers and nets never move: their grid is worked out once; only what's in `avoid` is added per call
  if (!STATIC_GRID) {
    STATIC_GRID = new Uint8Array(W * H);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) STATIC_GRID[j * W + i] = staticBlocked(wx(i), wz(j), PAD) ? 1 : 0;
  }
  const blocked = STATIC_GRID.slice();
  if (avoid.length) for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    if (blocked[j * W + i]) continue;
    const x = wx(i), z = wz(j);
    for (const a of avoid) if (Math.hypot(x - a.x, z - a.z) < a.r) { blocked[j * W + i] = 1; break; }
  }
  const si = cx(fx), sj = cz(fz), gi = cx(tx), gj = cz(tz);
  // free the cells right round the start (she may be tucked in close, inside the padding) and the goal
  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    const i = si + di, j = sj + dj; if (i < 0 || j < 0 || i >= W || j >= H) continue;
    const x = wx(i), z = wz(j);
    if (!BUNKERS.some((k) => k.shape === 'cyl' ? Math.hypot(x - k.x, z - k.z) < k.hx + PLAYER_RADIUS : Math.abs(x - k.x) < k.hx + PLAYER_RADIUS && Math.abs(z - k.z) < k.hz + PLAYER_RADIUS)) blocked[j * W + i] = 0;
  }
  blocked[sj * W + si] = 0; blocked[gj * W + gi] = 0;
  // A*
  const N = W * H, g = new Float32Array(N).fill(Infinity), came = new Int32Array(N).fill(-1), open: number[] = [], inOpen = new Uint8Array(N);
  const hx = (n: number) => Math.hypot((n % W) - gi, Math.floor(n / W) - gj);
  const f = new Float32Array(N).fill(Infinity);
  const start = sj * W + si, goal = gj * W + gi;
  g[start] = 0; f[start] = hx(start); open.push(start); inOpen[start] = 1;
  let found = false, guard = 0;
  while (open.length && guard++ < N * 2) {
    let bi = 0; for (let k = 1; k < open.length; k++) if (f[open[k]] < f[open[bi]]) bi = k;
    const n = open[bi]; open[bi] = open[open.length - 1]; open.pop(); inOpen[n] = 0;
    if (n === goal) { found = true; break; }
    const i = n % W, j = Math.floor(n / W);
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue;
      const ni = i + di, nj = j + dj; if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
      const m = nj * W + ni; if (blocked[m]) continue;
      if (di && dj && (blocked[j * W + ni] || blocked[nj * W + i])) continue; // no cutting corners
      const ng = g[n] + (di && dj ? 1.4142 : 1);
      if (ng < g[m]) { g[m] = ng; f[m] = ng + hx(m); came[m] = n; if (!inOpen[m]) { open.push(m); inOpen[m] = 1; } }
    }
  }
  if (!found) return [{ x: tx, z: tz }];
  const cells: number[] = []; for (let n = goal; n !== -1; n = came[n]) cells.unshift(n);
  // straighten: keep a point only where the straight line to the next kept one would cross a blocked cell
  const clear = (a: number, b: number) => {
    const ax = a === start ? fx : wx(a % W), az = a === start ? fz : wz(Math.floor(a / W)), bx = wx(b % W), bz = wz(Math.floor(b / W)), L = Math.hypot(bx - ax, bz - az), steps = Math.ceil(L / (C * 0.5));
    for (let k = 1; k < steps; k++) {
      const x = ax + (bx - ax) * k / steps, z = az + (bz - az) * k / steps;
      if (blocked[cz(z) * W + cx(x)]) return false;
      // exact check too, so a freed cell by the start can't let the line clip a bunker
      if (Math.hypot(x - fx, z - fz) > 0.3 && BUNKERS.some((q) => q.shape === 'cyl' ? Math.hypot(x - q.x, z - q.z) < q.hx + PLAYER_RADIUS + 0.08 : Math.abs(x - q.x) < q.hx + PLAYER_RADIUS + 0.08 && Math.abs(z - q.z) < q.hz + PLAYER_RADIUS + 0.08)) return false;
    }
    return true;
  };
  const out: { x: number; z: number }[] = []; let k = 0;
  while (k < cells.length - 1) { let far = cells.length - 1; while (far > k + 1 && !clear(cells[k], cells[far])) far--; out.push({ x: wx(cells[far] % W), z: wz(Math.floor(cells[far] / W)) }); k = far; }
  if (out.length) out[out.length - 1] = { x: tx, z: tz };
  return out;
}
/** where someone who's out walks to: just outside the gate at their end, on the nearer side */
export function exitGate(x: number, z: number) {
  const V = VENUE, end = z >= 0 ? V.doors[0] : V.doors[1], gz = (end[0] + end[1]) / 2, side = x >= 0 ? 1 : -1;
  return { x: side * (V.netX + 1.6), z: gz };
}
