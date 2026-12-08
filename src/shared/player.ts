// Player movement simulation. Deterministic and render-free so the server can run
// the same code for prediction / reconciliation later.
import { resolveCircle, rayToCover, PLAYER_RADIUS, FIELD } from './field';

export interface PlayerInput {
  moveX: number; moveY: number; yawDelta: number; pitchDelta: number;
  sprint: boolean; lean: number; popUp: number; stance: boolean; fire: boolean;
}

export type Stance = 'stand' | 'kneel';

export interface PlayerState {
  x: number; z: number; yaw: number; pitch: number;
  stance: Stance;
  eyeH: number; // current eye height (smoothed)
  lean: number; // current lean -1..1 (smoothed)
  leanOffset: number; // metres the head is shifted sideways (after cover clamp)
  popUp: number;
  sprinting: boolean; sprintLock: number;
  slide: number; // seconds of slide left
  slideDirX: number; slideDirZ: number;
  speed: number; // current horizontal speed (for bob / spread)
}

export const TUNING = {
  walk: 4.0, kneelWalk: 1.7, sprint: 6.8, slideStart: 8.2, slideTime: 0.65,
  sprintCommit: 0.45,
  eyeStand: 1.62, eyeKneel: 1.0, eyeSlide: 0.82,
  leanDist: 0.42, leanOutTime: 0.12, leanBackTime: 0.08, // snap back faster than pop out
  popUpTime: 0.12,
};

export function newPlayer(side: 1 | -1): PlayerState {
  return {
    x: 0, z: FIELD.startZ * side, yaw: side === 1 ? 0 : Math.PI, pitch: 0, stance: 'stand',
    eyeH: TUNING.eyeStand, lean: 0, leanOffset: 0, popUp: 0, sprinting: false, sprintLock: 0,
    slide: 0, slideDirX: 0, slideDirZ: 0, speed: 0,
  };
}

const approach = (v: number, target: number, rate: number, dt: number) =>
  v < target ? Math.min(target, v + rate * dt) : Math.max(target, v - rate * dt);

export function stepPlayer(s: PlayerState, i: PlayerInput, dt: number) {
  s.yaw += i.yawDelta;
  s.pitch = Math.max(-1.45, Math.min(1.45, s.pitch + i.pitchDelta));

  // forward is -Z at yaw 0
  const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw);
  const rx = Math.cos(s.yaw), rz = -Math.sin(s.yaw);
  const mag = Math.min(1, Math.hypot(i.moveX, i.moveY));

  // --- sprint: committed once started ---
  if (s.slide <= 0) {
    if (i.sprint && i.moveY > 0.3 && Math.abs(s.lean) < 0.2) { if (!s.sprinting) s.sprintLock = TUNING.sprintCommit; s.sprinting = true; s.stance = 'stand'; }
    else if (s.sprintLock <= 0 || mag < 0.1) s.sprinting = false;
    s.sprintLock -= dt;
  }

  // --- stance / slide ---
  if (i.stance) {
    if (s.sprinting && s.slide <= 0) {
      s.slide = TUNING.slideTime; s.sprinting = false;
      const d = Math.hypot(i.moveX, i.moveY) || 1;
      s.slideDirX = (fx * i.moveY + rx * i.moveX) / d; s.slideDirZ = (fz * i.moveY + rz * i.moveX) / d;
    } else if (s.slide <= 0) s.stance = s.stance === 'stand' ? 'kneel' : 'stand';
  }

  let vx: number, vz: number;
  if (s.slide > 0) {
    const t = s.slide / TUNING.slideTime; // 1 -> 0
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

  // --- lean: fast out, faster back ---
  const target = s.sprinting || s.slide > 0 ? 0 : Math.max(-1, Math.min(1, i.lean));
  const out = Math.abs(target) > Math.abs(s.lean) && Math.sign(target || s.lean) === Math.sign(s.lean || target);
  s.lean = approach(s.lean, target, (out ? 1 / TUNING.leanOutTime : 1 / TUNING.leanBackTime), dt);
  s.popUp = approach(s.popUp, s.stance === 'kneel' && s.slide <= 0 ? i.popUp : 0, 1 / TUNING.popUpTime, dt);

  const baseEye = s.slide > 0 ? TUNING.eyeSlide : s.stance === 'kneel' ? TUNING.eyeKneel + (TUNING.eyeStand - TUNING.eyeKneel) * s.popUp : TUNING.eyeStand;
  s.eyeH = approach(s.eyeH, baseEye, 6, dt);

  // head can't lean through cover: clamp by the nearest bunker taller than the head
  const want = s.lean * TUNING.leanDist;
  if (Math.abs(want) > 1e-4) {
    const dir = Math.sign(want);
    const free = rayToCover(s.x, s.z, s.eyeH - 0.25, rx * dir, rz * dir, Math.abs(want) + 0.14) - 0.14;
    s.leanOffset = dir * Math.max(0, Math.min(Math.abs(want), free));
  } else s.leanOffset = 0;
}

export function eyePosition(s: PlayerState): [number, number, number] {
  const rx = Math.cos(s.yaw), rz = -Math.sin(s.yaw);
  return [s.x + rx * s.leanOffset, s.eyeH, s.z + rz * s.leanOffset];
}
