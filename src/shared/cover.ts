// Cover system: mount points, shooting slots and exposure.
// Shared with the server so "how much of you shows" is decided by the same code online.
import { BUNKERS, PLAYER_RADIUS, type Bunker } from './field';

export interface MountSpot {
  bunker: number;
  x: number; z: number; // where the body sits, tucked
  tx: number; tz: number; // unit tangent along the cover face
  nx: number; nz: number; // unit normal pointing from the body into the bunker
  uMin: number; uMax: number; // lateral range (along tangent) before the body clears each edge
  eye: number; // tucked eye height
  topEye: number; // eye height when rising over the top (0 = no top slot)
}

/** Eye height tucked behind each kind of bunker, and whether you can shoot over it. */
export function heights(b: Bunker): { eye: number; topEye: number } {
  switch (b.kind) {
    case 'temple': return { eye: Math.min(1.5, b.h - 0.12), topEye: 0 };
    case 'dorito': return { eye: 0.92, topEye: 0 }; // pyramid: kneel low, shoot round the sides
    case 'brick': return { eye: b.h - 0.14, topEye: b.h + 0.14 };
    case 'tube': case 'snake': return { eye: Math.max(0.55, b.h - 0.16), topEye: b.h + 0.12 };
    default: return { eye: Math.min(1.5, b.h - 0.14), topEye: b.h < 1.3 ? b.h + 0.14 : 0 };
  }
}

/**
 * Where to tuck in behind bunker `i`: on the face pointing away from the opponent,
 * as close as possible to where the player already is along that face.
 */
export function mountSpot(i: number, px: number, pz: number, oppX: number, oppZ: number): MountSpot {
  const b = BUNKERS[i];
  let ox = oppX - b.x, oz = oppZ - b.z;
  const ol = Math.hypot(ox, oz) || 1; ox /= ol; oz /= ol;
  const gap = PLAYER_RADIUS + 0.06;
  const { eye, topEye } = heights(b);
  if (b.shape === 'cyl') {
    const r = b.hx + gap;
    return { bunker: i, x: b.x - ox * r, z: b.z - oz * r, tx: -oz, tz: ox, nx: ox, nz: oz, uMin: -b.hx, uMax: b.hx, eye, topEye };
  }
  // box: pick the face whose outward normal points most away from the opponent
  const faces = [
    { nx: 1, nz: 0, d: b.hx, half: b.hz }, { nx: -1, nz: 0, d: b.hx, half: b.hz },
    { nx: 0, nz: 1, d: b.hz, half: b.hx }, { nx: 0, nz: -1, d: b.hz, half: b.hx },
  ];
  let f = faces[0], best = Infinity;
  for (const c of faces) { const dot = c.nx * ox + c.nz * oz; if (dot < best) { best = dot; f = c; } }
  const tx = -f.nz, tz = f.nx; // tangent along the face
  // stay near the player's current position along the face, but never past an edge
  const u = (px - b.x) * tx + (pz - b.z) * tz;
  const margin = Math.max(0, f.half - PLAYER_RADIUS);
  const uc = Math.max(-margin, Math.min(margin, u));
  return {
    bunker: i,
    x: b.x + f.nx * (f.d + gap) + tx * uc, z: b.z + f.nz * (f.d + gap) + tz * uc,
    tx, tz, nx: -f.nx, nz: -f.nz, uMin: -f.half - uc, uMax: f.half - uc, eye, topEye,
  };
}

/** body centre to cover face (collision); the camera can lean in closer, see eyeToFace */
export const FACE_GAP = PLAYER_RADIUS + 0.06;

export const COVER = {
  peekMin: -0.14,
  peekMax: 0.5,
  bodyInset: 0.3, // body centre stops this far inside the edge: the body stays covered
  headEdge: 0.34, // head lean from there at a normal push: eye ~4 cm past the edge
  headWide: 0.5, // at a full push: ~20 cm past, enough to clear the marker
  outRate: 20, // exponential snap speeds (per second); back is faster than out
  backRate: 30,
  maxSpeed: 9, // m/s cap, so long bunkers get you to the edge quickly instead of a slow glide
  riseRate: 9,
  offSideDelay: 0.22, // hand switch before you can shoot out of your weak side
  switchTime: 0.35, // swapping the marker to the other hand
  lookTap: 0.2, // release the stick within this long = quick look
  lookHold: 0.3,
  offDist: 1.5, // playing OFF the bunker: a few steps back from the face
  offRate: 5, // how quickly you step back / in
 // how long a tapped quick look stays out
};

/** Lateral target (m along the tangent) for a stick value -1..1, given the edges. */
export function peekTarget(stick: number, uMin: number, uMax: number): number {
  const a = Math.abs(stick);
  if (a < 0.18) return 0;
  const e = Math.min(1, (a - 0.18) / 0.72);
  const reach = COVER.peekMin + (COVER.peekMax - COVER.peekMin) * e * e * (3 - 2 * e); // smooth, not linear
  return stick > 0 ? uMax + reach : uMin - reach;
}
