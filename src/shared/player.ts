// Player movement simulation. Deterministic and render-free so the server can run
// the same code for prediction / reconciliation later.
//
// Three modes:
//  free  - walk / sprint / kneel / slide anywhere
//  run   - committed sprint (and slide) to a bunker you aimed at and pressed MOUNT on
//  cover - tucked behind that bunker; the move stick now peeks: sideways = out an edge
//          (how far you push = how much of you shows), up = over the top, let go = snap back
import { resolveCircle, rayToCover, PLAYER_RADIUS, FIELD, BUNKERS } from './field';
import { mountSpot, COVER, type MountSpot } from './cover';

export interface PlayerInput {
  moveX: number; moveY: number; yawDelta: number; pitchDelta: number;
  sprint: boolean; lean: number; popUp: number; stance: boolean; fire: boolean;
  mount: boolean; // pressed this step
  mountTarget: number; // bunker index the crosshair picked, -1 if none
  oppX: number; oppZ: number; // where the opponent is, so we tuck in on the safe side
  settleU?: number; // tuck help: when not peeking, slide here along the face (covered from her)
}

export type Stance = 'stand' | 'kneel';
export type Mode = 'free' | 'run' | 'cover';

export interface PlayerState {
  x: number; z: number; yaw: number; pitch: number;
  mode: Mode;
  stance: Stance;
  eyeH: number; // current eye height (smoothed)
  lean: number; // -1..1 visual lean (camera roll, viewmodel)
  leanOffset: number; // free-mode head offset sideways (after cover clamp)
  popUp: number;
  sprinting: boolean; sprintLock: number;
  slide: number; slideDirX: number; slideDirZ: number;
  speed: number;
  // cover
  spot: MountSpot | null;
  lateral: number; // metres along the cover face from the tucked spot
  rise: number; // 0..1 over the top
  peekSide: number; // -1 camera-left, 0 tucked, 1 camera-right
  offSideT: number; // time spent peeking out of the weak (left) side
  canFire: boolean;
  exposed: number; // 0..1 rough exposure, for HUD / audio
  backHold: number;
  peekLock: number; // committed peek: 0 none, ±1 tangent side, 2 over the top
  peekFlip: number; // camera-right vs tangent, frozen while a peek is held
  peekDepth: number; // 0 = edge (eye past), 1 = wide
  head: number; // head/marker lean out from the body along the cover face (m)
  looking: boolean; // quick look: head only, marker low, can't fire
  lookCam: number; // camera-relative side of the current look / peek (+1 right, -1 left)
  peekHeld: number; // how long the stick has been held on this peek
  lookTimer: number; // auto quick look after a tap
  gunHand: 'R' | 'L'; // which hand holds the marker
  playOff: boolean; // playing OFF the bunker (stepped back) instead of IN it
  off: number; // 0 = in, 1 = off (smoothed)
  switchT: number; // >0 while switching hands
  runStall: number; runLast: number;
  /** how you come into the bunker: run in and tuck standing, or C on the way for a slide (close) / dive (far) */
  entry: 'stand' | 'slide' | 'dive';
}

export const TUNING = {
  walk: 4.0, kneelWalk: 1.7, sprint: 6.8, slideStart: 8.2, slideTime: 0.65,
  sprintCommit: 0.45,
  eyeStand: 1.62, eyeKneel: 1.0, eyeSlide: 0.82,
  leanDist: 0.42, leanOutTime: 0.12, leanBackTime: 0.08,
  popUpTime: 0.12,
  runSpeed: 7.0, runSlideDist: 1.6,
};

export function newPlayer(side: 1 | -1): PlayerState {
  return {
    x: 0, z: FIELD.startZ * side, yaw: side === 1 ? 0 : Math.PI, pitch: 0, mode: 'free', stance: 'stand',
    eyeH: TUNING.eyeStand, lean: 0, leanOffset: 0, popUp: 0, sprinting: false, sprintLock: 0,
    slide: 0, slideDirX: 0, slideDirZ: 0, speed: 0,
    spot: null, lateral: 0, rise: 0, peekSide: 0, offSideT: 0, canFire: true, exposed: 1, backHold: 0, peekLock: 0, peekFlip: 1, peekDepth: 0, head: 0, looking: false, lookCam: 0, peekHeld: 0, lookTimer: 0, gunHand: 'R', switchT: 0, playOff: false, off: 0,
    runStall: 0, runLast: 0, entry: 'stand',
  };
}

const approach = (v: number, target: number, rate: number, dt: number) =>
  v < target ? Math.min(target, v + rate * dt) : Math.max(target, v - rate * dt);
const expo = (v: number, target: number, rate: number, dt: number) => target + (v - target) * Math.exp(-rate * dt);

function startRun(s: PlayerState, i: PlayerInput) {
  s.spot = mountSpot(i.mountTarget, s.x, s.z, i.oppX, i.oppZ);
  s.mode = 'run'; s.sprinting = true; s.slide = 0; s.lateral = 0; s.rise = 0; s.playOff = false; s.off = 0;
  s.runStall = 0; s.runLast = Math.hypot(s.spot.x - s.x, s.spot.z - s.z); s.entry = 'stand';
}

export function stepPlayer(s: PlayerState, i: PlayerInput, dt: number) {
  if (s.switchT > 0) s.switchT = Math.max(0, s.switchT - dt);
  s.yaw += i.yawDelta;
  s.pitch = Math.max(-1.45, Math.min(1.45, s.pitch + i.pitchDelta));

  // MOUNT: aimed at a (different) bunker -> run to it; in cover with nothing aimed -> step off
  if (i.mount) {
    if (i.mountTarget >= 0 && !(s.mode === 'cover' && s.spot?.bunker === i.mountTarget)) startRun(s, i);
    else if (s.mode === 'cover') leaveCover(s);
  }

  if (s.mode === 'run') stepRun(s, i, dt);
  else if (s.mode === 'cover') stepCover(s, i, dt);
  else stepFree(s, i, dt);
}

function leaveCover(s: PlayerState) {
  if (s.gunHand !== 'R') { s.gunHand = 'R'; s.switchT = COVER.switchTime; }
  s.peekLock = 0; s.peekDepth = 0; s.head = 0; s.looking = false; s.lookTimer = 0;
  s.mode = 'free'; s.stance = s.spot && s.spot.eye < 1.2 ? 'kneel' : 'stand';
  s.spot = null; s.lateral = 0; s.rise = 0; s.peekSide = 0; s.lean = 0; s.playOff = false; s.off = 0;
}

function stepRun(s: PlayerState, i: PlayerInput, dt: number) {
  const sp = s.spot!;
  const b = BUNKERS[sp.bunker];
  // outward normal of the face we're tucking behind
  const ux = (sp.x - b.x) * sp.tx + (sp.z - b.z) * sp.tz;
  let nx = sp.x - b.x - sp.tx * ux, nz = sp.z - b.z - sp.tz * ux;
  const nd0 = Math.hypot(nx, nz) || 1; nx /= nd0; nz /= nd0;
  const faceDist = nd0; // centre -> spot along the normal
  const dist = Math.hypot(sp.x - s.x, sp.z - s.z);
  let tx = sp.x, tz = sp.z;
  // still on the wrong side of the bunker? go round the nearer edge first
  const side = (s.x - b.x) * nx + (s.z - b.z) * nz;
  if (side < faceDist - 0.35 && dist > 1.2) {
    const u = (s.x - b.x) * sp.tx + (s.z - b.z) * sp.tz;
    const half = Math.max(Math.abs(sp.uMin + ux), Math.abs(sp.uMax + ux));
    const edge = (u >= 0 ? 1 : -1) * (half + PLAYER_RADIUS + 0.55);
    tx = b.x + nx * faceDist + sp.tx * edge; tz = b.z + nz * faceDist + sp.tz * edge;
  }
  const dx = tx - s.x, dz = tz - s.z, d = Math.hypot(dx, dz) || 1;
  // C on the way in: slide if it's close, dive if it's a way off
  if (i.stance && s.entry === 'stand') s.entry = dist > 4 ? 'dive' : 'slide';
  const goLow = s.entry !== 'stand';
  const lowDist = s.entry === 'dive' ? 3.2 : 2.0;
  const sliding = goLow && dist < lowDist && tx === sp.x;
  // standing entry: ease off at the end and stop tucked in standing; slide/dive: carry speed in low
  const speed = sliding ? Math.max(3, TUNING.runSpeed * (0.45 + 0.55 * dist / lowDist))
    : !goLow && dist < 1.4 && tx === sp.x ? Math.max(1.6, TUNING.runSpeed * dist / 1.4) : TUNING.runSpeed;
  const step = Math.min(d, speed * dt);
  const ox = s.x, oz = s.z;
  [s.x, s.z] = resolveCircle(s.x + (dx / d) * step, s.z + (dz / d) * step, PLAYER_RADIUS);
  const moved = Math.hypot(s.x - ox, s.z - oz);
  s.speed = speed; s.sprinting = !sliding; s.slide = sliding ? 0.2 : 0;
  s.eyeH = approach(s.eyeH, sliding ? Math.min(sp.eye, (s.entry === 'dive' ? TUNING.eyeSlide - 0.12 : TUNING.eyeSlide) + 0.1) : TUNING.eyeStand, sliding ? 9 : 6, dt);
  s.lean = expo(s.lean, 0, 20, dt); s.leanOffset = 0; s.canFire = true; s.exposed = 1;

  // arrive, or give up if something is in the way
  const nd = Math.hypot(sp.x - s.x, sp.z - s.z);
  if (nd < 0.12) {
    // came in low (slide / dive): tucked in low; otherwise standing as tall as the bunker lets you
    if (s.entry !== 'stand') sp.eye = Math.min(sp.eye, TUNING.eyeKneel - 0.05);
    s.x = sp.x; s.z = sp.z; s.mode = 'cover'; s.peekLock = 0; s.peekDepth = 0; s.sprinting = false; s.slide = 0; s.speed = 0; s.lateral = 0; return;
  }
  if (moved < step * 0.35) s.runStall += dt; else s.runStall = 0; // blocked by something
  s.runLast = nd;
  if (s.runStall > 0.5) { s.mode = 'free'; s.spot = null; s.sprinting = false; s.slide = 0; }
}

function stepCover(s: PlayerState, i: PlayerInput, dt: number) {
  const sp = s.spot!;
  const sx = Math.max(-1, Math.min(1, i.moveX + i.lean)); // lean keys / bumpers also work
  const sy = Math.max(-1, Math.min(1, i.moveY + i.popUp));
  const mag = Math.hypot(sx, sy);
  // stance button in cover: play IN the bunker (tight) or OFF it (a few steps back)
  if (i.stance) s.playOff = !s.playOff;
  s.off = expo(s.off, s.playOff ? 1 : 0, COVER.offRate, dt);
  if (Math.abs(s.off - (s.playOff ? 1 : 0)) < 0.002) s.off = s.playOff ? 1 : 0;

  // --- read the stick as a few clear choices, not a free analog wander ---
  // Start a peek only once the stick is clearly pushed, pick ONE direction, and keep it
  // until the thumb comes back to centre. The side is frozen relative to the camera at
  // that moment, so turning to aim while peeking never flips you to the other edge.
  if (s.peekLock === 0 && s.lookTimer <= 0) {
    if (mag > 0.45) {
      if (sy > 0.5 && Math.abs(sy) > Math.abs(sx) * 1.3 && sp.topEye > 0) s.peekLock = 2;
      else if (Math.abs(sx) > Math.abs(sy) * 0.8) {
        const rx = Math.cos(s.yaw), rz = -Math.sin(s.yaw);
        s.peekFlip = rx * sp.tx + rz * sp.tz >= 0 ? 1 : -1;
        s.peekLock = Math.sign(sx) * s.peekFlip;
        // every side peek starts as a quick look (head only); holding brings the marker up
        s.looking = true; s.peekHeld = 0; s.lookCam = Math.sign(sx);
      }
      s.peekDepth = 0;
    }
  } else if (s.lookTimer > 0) {
    // tapped: stay out briefly, then come back on our own
    s.lookTimer -= dt;
    if (s.lookTimer <= 0) { s.peekLock = 0; s.looking = false; }
  } else if (mag < 0.25) {
    if (s.looking && Math.abs(s.peekLock) === 1 && s.peekHeld < COVER.lookTap) s.lookTimer = COVER.lookHold; // a tap: auto look
    else { s.peekLock = 0; s.looking = false; }
  }
  if (Math.abs(s.peekLock) === 1 && s.lookTimer <= 0 && mag >= 0.25) {
    s.peekHeld += dt;
    if (s.looking && s.peekHeld >= COVER.lookTap) s.looking = false; // held: marker comes up
  }
  // depth: two steps with hysteresis, so tiny thumb wobble doesn't move you
  const along = s.peekLock === 2 ? sy : Math.abs(sx);
  if (s.peekDepth === 0 && along > 0.88) s.peekDepth = 1;
  else if (s.peekDepth === 1 && along < 0.7) s.peekDepth = 0;

  // body slides up to the edge but stays covered; only the head and marker lean past it
  let target = s.peekLock === 0 && i.settleU !== undefined ? Math.max(sp.uMin + COVER.bodyInset, Math.min(sp.uMax - COVER.bodyInset, i.settleU)) : 0, headTarget = 0;
  if (s.peekLock === 1 || s.peekLock === -1) {
    const sgn = s.peekLock;
    target = sgn > 0 ? Math.max(0, sp.uMax - COVER.bodyInset) : Math.min(0, sp.uMin + COVER.bodyInset);
    headTarget = sgn * (s.peekDepth && !s.looking ? COVER.headWide : COVER.headEdge);
  }
  const out = Math.abs(target) > Math.abs(s.lateral);
  const next = expo(s.lateral, target, out ? COVER.outRate : COVER.backRate, dt);
  const maxStep = COVER.maxSpeed * dt;
  s.lateral += Math.max(-maxStep, Math.min(maxStep, next - s.lateral));
  const headOut = Math.abs(headTarget) > Math.abs(s.head);
  const lookBoost = s.looking ? 1.5 : 1; // looks are quicker: just the head
  s.head = expo(s.head, headTarget, (headOut ? COVER.outRate * 1.1 : COVER.backRate) * lookBoost, dt);

  // over the top (low bunkers only)
  const wantRise = s.peekLock === 2 ? (s.peekDepth ? 1 : 0.7) : 0;
  s.rise = expo(s.rise, wantRise, wantRise > s.rise ? 1 / TUNING.popUpTime : 1 / 0.07, dt);
  s.eyeH = expo(s.eyeH, sp.eye + (sp.topEye ? (sp.topEye - sp.eye) * s.rise : 0), 14, dt);

  // pull the stick straight back and hold to step off
  if (s.peekLock === 0 && sy < -0.75 && Math.abs(sx) < 0.5) { s.backHold += dt; if (s.backHold > 0.3) { leaveCover(s); s.backHold = 0; return; } } else s.backHold = 0;

  const back = -COVER.offDist * s.off; // spot normal points at the bunker: step away from it
  [s.x, s.z] = resolveCircle(sp.x + sp.tx * s.lateral + sp.nx * back, sp.z + sp.tz * s.lateral + sp.nz * back, PLAYER_RADIUS);

  // exposure = how far the head is past the edge
  const headU = s.lateral + s.head;
  const pastR = headU - sp.uMax, pastL = sp.uMin - headU;
  const tanSide = pastR > -0.06 && s.head > 0.02 ? 1 : pastL > -0.06 && s.head < -0.02 ? -1 : 0;
  const camSide = tanSide * s.peekFlip; // +1 = camera-right at the moment the peek started
  s.peekSide = camSide;
  const amount = Math.max(0, Math.max(pastR, pastL) + 0.06) / 0.3;
  s.exposed = Math.min(1, Math.max(amount, s.rise));
  s.lean = expo(s.lean, camSide * Math.min(1, amount), 18, dt);
  s.leanOffset = 0; s.speed = 0; s.sprinting = false; s.slide = 0;
  // hand switch: the marker goes to the hand on the side of the bunker you're on.
  // Crossing the bunker's middle (as you see it) swaps hands; you can't shoot mid-swap.
  const rxn = Math.cos(s.yaw), rzn = -Math.sin(s.yaw);
  const flipNow = rxn * sp.tx + rzn * sp.tz >= 0 ? 1 : -1;
  const fromMid = (s.lateral + s.head * 0.5) - (sp.uMin + sp.uMax) / 2;
  if (Math.abs(fromMid) > 0.06) {
    const want: 'R' | 'L' = fromMid * flipNow > 0 ? 'R' : 'L';
    if (want !== s.gunHand) { s.gunHand = want; s.switchT = COVER.switchTime; }
  }
  s.offSideT = 0;
  s.canFire = !s.looking && s.switchT <= 0;
}

function stepFree(s: PlayerState, i: PlayerInput, dt: number) {
  const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw);
  const rx = Math.cos(s.yaw), rz = -Math.sin(s.yaw);
  const mag = Math.min(1, Math.hypot(i.moveX, i.moveY));
  s.canFire = s.switchT <= 0; s.exposed = 1; s.peekSide = 0;

  if (s.slide <= 0) {
    if (i.sprint && i.moveY > 0.3 && Math.abs(s.lean) < 0.2) { if (!s.sprinting) s.sprintLock = TUNING.sprintCommit; s.sprinting = true; s.stance = 'stand'; }
    else if (s.sprintLock <= 0 || mag < 0.1) s.sprinting = false;
    s.sprintLock -= dt;
  }
  if (i.stance) {
    if (s.sprinting && s.slide <= 0) {
      s.slide = TUNING.slideTime; s.sprinting = false;
      const d = Math.hypot(i.moveX, i.moveY) || 1;
      s.slideDirX = (fx * i.moveY + rx * i.moveX) / d; s.slideDirZ = (fz * i.moveY + rz * i.moveX) / d;
    } else if (s.slide <= 0) s.stance = s.stance === 'stand' ? 'kneel' : 'stand';
  }

  let vx: number, vz: number;
  if (s.slide > 0) {
    const t = s.slide / TUNING.slideTime;
    const sp = 1.5 + (TUNING.slideStart - 1.5) * t * t;
    vx = s.slideDirX * sp; vz = s.slideDirZ * sp;
    s.slide -= dt;
    if (s.slide <= 0) s.stance = 'kneel';
  } else {
    const speed = s.sprinting ? TUNING.sprint : s.stance === 'kneel' ? TUNING.kneelWalk : TUNING.walk;
    vx = (fx * i.moveY + rx * i.moveX) * speed;
    vz = (fz * i.moveY + rz * i.moveX) * speed;
    if (mag > 1) { vx /= mag; vz /= mag; }
  }
  s.speed = Math.hypot(vx, vz);
  [s.x, s.z] = resolveCircle(s.x + vx * dt, s.z + vz * dt, PLAYER_RADIUS);

  // free-mode lean (keys / bumpers) still works out in the open
  const target = s.sprinting || s.slide > 0 ? 0 : Math.max(-1, Math.min(1, i.lean));
  const out = Math.abs(target) > Math.abs(s.lean);
  s.lean = approach(s.lean, target, out ? 1 / TUNING.leanOutTime : 1 / TUNING.leanBackTime, dt);
  s.popUp = approach(s.popUp, s.stance === 'kneel' && s.slide <= 0 ? i.popUp : 0, 1 / TUNING.popUpTime, dt);
  const baseEye = s.slide > 0 ? TUNING.eyeSlide : s.stance === 'kneel' ? TUNING.eyeKneel + (TUNING.eyeStand - TUNING.eyeKneel) * s.popUp : TUNING.eyeStand;
  s.eyeH = approach(s.eyeH, baseEye, 6, dt);

  const want = s.lean * TUNING.leanDist;
  if (Math.abs(want) > 1e-4) {
    const dir = Math.sign(want);
    const free = rayToCover(s.x, s.z, s.eyeH - 0.25, rx * dir, rz * dir, Math.abs(want) + 0.14) - 0.14;
    s.leanOffset = dir * Math.max(0, Math.min(Math.abs(want), free));
  } else s.leanOffset = 0;
}

export function eyePosition(s: PlayerState): [number, number, number] {
  if (s.mode === 'cover' && s.spot) return [s.x + s.spot.tx * s.head, s.eyeH, s.z + s.spot.tz * s.head];
  const rx = Math.cos(s.yaw), rz = -Math.sin(s.yaw);
  return [s.x + rx * s.leanOffset, s.eyeH, s.z + rz * s.leanOffset];
}
