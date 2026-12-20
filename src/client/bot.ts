// Practice opponent: tucks behind a bunker and pops out to either side.
// Greybox stand-in until the real bot (exposure-aware) and online play.
import * as THREE from 'three';
import { segmentCapsule, segmentVsCapsule, solveLaunch, gearTest, type GearPart, type HitTarget, type Paint } from './paint';
import { BUNKERS, FIELD, planPath, exitGate, bunkerSurfaceDist, type Bunker } from '../shared/field';
import { heights } from '../shared/cover';
import { applyKit, makeStainable, MODELS, loadBotModel, type ModelId, DESIGNS, PANTS_DESIGNS, type Kit, type DesignId, type PantsDesignId } from './kits';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const B = (root: THREE.Object3D, n: string) => root.getObjectByName('mixamorig' + n) as THREE.Bone;
/** The practice opponent's body: the player character, animated from the retargeted clips, marker in hand. */
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
/** Turn `bone` so the direction from it to `tip` points at `want` (world space). */
function aimBone(bone: THREE.Object3D, tip: THREE.Vector3, want: THREE.Vector3, w = 1) {
  const o = bone.getWorldPosition(new THREE.Vector3());
  _a.copy(tip).sub(o).normalize(); _b.copy(want).sub(o).normalize();
  _q.setFromUnitVectors(_a, _b); if (w < 1) _q.slerp(new THREE.Quaternion(), 1 - w);
  bone.getWorldQuaternion(_q2); _q2.premultiply(_q);
  const pq = bone.parent!.getWorldQuaternion(new THREE.Quaternion()).invert();
  bone.quaternion.copy(pq.multiply(_q2)); bone.updateMatrixWorld(true);
}
/** where soft reach starts, as a fraction of the limb's length (1 = off; the game's bots turn it on, the editors leave it off) */
let IK_SOFT = 1;
export function setSoftIk(on: boolean) { IK_SOFT = on ? 0.97 : 1; }
/** Two-bone IK: shoulder fixed, elbow toward the pole, wrist to the target; w blends with the animation. */
function reach(upper: THREE.Bone, fore: THREE.Bone, hand: THREE.Bone, target: THREE.Vector3, pole: THREE.Vector3, w = 1) {
  const S = upper.getWorldPosition(new THREE.Vector3()), E = fore.getWorldPosition(new THREE.Vector3()), W = hand.getWorldPosition(new THREE.Vector3());
  const L1 = S.distanceTo(E), L2 = E.distanceTo(W);
  const goal = W.clone().lerp(target, w);
  // soft reach: from 97% of full length the limb straightens on an easing curve instead of locking straight with a pop
  // (near full extension a millimetre at the hand is degrees at the elbow); it gets within ~1% of the target at most
  const toT = goal.clone().sub(S), L = L1 + L2, ds = L * IK_SOFT, raw = toT.length();
  const dSoft = raw > ds && L > ds ? ds + (L - ds) * (1 - Math.exp(-(raw - ds) / (L - ds))) : raw;
  const d = Math.max(Math.abs(L1 - L2) + 1e-3, Math.min(L - 1e-3, dSoft));
  const dir = toT.normalize();
  const pl = pole.clone().sub(S); pl.sub(dir.clone().multiplyScalar(pl.dot(dir))).normalize();
  const along = (L1 * L1 - L2 * L2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, L1 * L1 - along * along));
  aimBone(upper, E, S.clone().addScaledVector(dir, along).addScaledVector(pl, h));
  aimBone(fore, hand.getWorldPosition(new THREE.Vector3()), S.clone().addScaledVector(dir, d));
}

/** horizontal distance from a bunker's centre to the segment a-b */
function segDist2D(a: THREE.Vector3, b: THREE.Vector3, k: Bunker) {
  const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz, t = L2 > 0 ? Math.max(0, Math.min(1, ((k.x - a.x) * dx + (k.z - a.z) * dz) / L2)) : 0;
  return Math.hypot(a.x + dx * t - k.x, a.z + dz * t - k.z);
}
/** body parts checked against the bunker she's at, with how thick each is (m) */
const SINK_PARTS: [string, number][] = [['Head', 0.11], ['Spine2', 0.15], ['Hips', 0.14], ['LeftHand', 0.05], ['RightHand', 0.05], ['LeftForeArm', 0.05], ['RightForeArm', 0.05], ['LeftLeg', 0.07], ['RightLeg', 0.07], ['LeftFoot', 0.06], ['RightFoot', 0.06]];
/** halflife (s) -> damping for a critically damped spring */
const hlDamp = (hl: number) => (4 * Math.LN2) / Math.max(1e-4, hl) / 2;
/** one critically damped spring step of x (with velocity v) toward 0; writes back into x and v (arrays of n) */
function cdDecay(x: number[], v: number[], hl: number, dt: number) {
  const y = hlDamp(hl), e = Math.exp(-y * dt);
  for (let i = 0; i < x.length; i++) { const j1 = v[i] + x[i] * y; x[i] = e * (x[i] + j1 * dt); v[i] = e * (v[i] - j1 * y * dt); }
}
const _lq = new THREE.Quaternion(), _lq2 = new THREE.Quaternion();
/** rotation vector (axis * angle) of a unit quaternion, shortest way round */
function qLog(q: THREE.Quaternion, out: number[]) {
  let { x, y, z, w } = q; if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = Math.hypot(x, y, z); const k = s < 1e-8 ? 2 : (2 * Math.atan2(s, w)) / s;
  out[0] = x * k; out[1] = y * k; out[2] = z * k; return out;
}
function qExp(r: number[], out: THREE.Quaternion) {
  const a = Math.hypot(r[0], r[1], r[2]); if (a < 1e-8) return out.set(r[0] / 2, r[1] / 2, r[2] / 2, 1).normalize();
  const s = Math.sin(a / 2) / a; return out.set(r[0] * s, r[1] * s, r[2] * s, Math.cos(a / 2));
}
/**
 * Final-pose smoothing (inertialization, AAA style): runs on the finished pose after every clip, blend and IK layer.
 * Steady motion passes straight through, so there's no lag; a jump faster than a body part can really move (a clip
 * swap, a mirror flip, an IK target toggling on, a constraint popping) is taken out and fed back in with a critically
 * damped spring, so the bone glides there with continuous velocity instead of snapping in one frame.
 */
class PoseFilter {
  private st = new Map<THREE.Bone, { prev: THREE.Quaternion; off: number[]; vel: number[]; last: number[] }>();
  private hips: { prev: THREE.Vector3; off: number[]; vel: number[] } | null = null;
  private tmp = [0, 0, 0];
  /** fastest a bone can really turn (rad/s); anything over it in one frame is a pop */
  static maxW(name: string) { return /Hand[A-Z]|Thumb|Index|Middle|Ring|Pinky/.test(name) ? 30 : /Arm|Leg|Foot|Hand/.test(name) ? 16 : 9; }
  /** sharpest a bone can really change speed (rad/s²): mocap stays under it, a one-frame kick doesn't */
  static maxA(name: string) { return /Hand[A-Z]|Thumb|Index|Middle|Ring|Pinky/.test(name) ? 1200 : /Leg|Foot/.test(name) ? 520 : /Arm|Hand/.test(name) ? PoseFilter.armA : 260; }
  /** arms carry the marker: they can't whip about like legs (rad/s²) */
  static armA = 320;
  /** how long a pop takes to blend out (halflife, s) */
  halflife = 0.06;
  /** hips position: fastest real speed (m/s, in her space) */
  hipsMax = 3.2;
  reset() { this.st.clear(); this.hips = null; }
  /** set for one frame when the pose under it is known to jump */
  jump = false;
  apply(bones: THREE.Bone[], hipsBone: THREE.Bone | undefined, unitScale: number, dt: number, touch: (b: THREE.Object3D) => void) {
    if (dt <= 0 || dt > 0.1) { this.reset(); }
    const d = this.tmp;
    for (const b of bones) {
      const tgt = b.quaternion; let s = this.st.get(b);
      if (!s) { this.st.set(b, { prev: tgt.clone(), off: [0, 0, 0], vel: [0, 0, 0], last: [0, 0, 0] }); continue; }
      // how far the pose under us moved this frame
      qLog(_lq.copy(tgt).multiply(_lq2.copy(s.prev).invert()), d);
      // what a real body could do: carry on at last frame's speed, changed by no more than it can accelerate,
      // and no faster than it can turn. Anything past that is a pop: it goes into the offset and blends out.
      // a known jump (a looping clip wrapping round): all of it is absorbed, she carries on at the speed she had
      const aLim = this.jump ? 0 : PoseFilter.maxA(b.name) * dt * dt, vLim = PoseFilter.maxW(b.name) * dt, ok = [0, 0, 0];
      const dd = [d[0] - s.last[0], d[1] - s.last[1], d[2] - s.last[2]], dm = Math.hypot(dd[0], dd[1], dd[2]), ka = dm > aLim ? aLim / dm : 1;
      for (let i = 0; i < 3; i++) ok[i] = s.last[i] + dd[i] * ka;
      const om = Math.hypot(ok[0], ok[1], ok[2]); if (om > vLim) for (let i = 0; i < 3; i++) ok[i] *= vLim / om;
      for (let i = 0; i < 3; i++) { s.off[i] -= d[i] - ok[i]; s.last[i] = ok[i]; }
      s.prev.copy(tgt);
      cdDecay(s.off, s.vel, this.halflife, dt);
      if (Math.hypot(s.off[0], s.off[1], s.off[2]) < 1e-5 && Math.hypot(s.vel[0], s.vel[1], s.vel[2]) < 1e-4) continue;
      touch(b); b.quaternion.premultiply(qExp(s.off, _lq));
    }
    if (hipsBone) {
      const p = hipsBone.position;
      if (!this.hips) this.hips = { prev: p.clone(), off: [0, 0, 0], vel: [0, 0, 0] };
      else {
        const h = this.hips, dx = p.x - h.prev.x, dy = p.y - h.prev.y, dz = p.z - h.prev.z, m = Math.hypot(dx, dy, dz), lim = (this.hipsMax / unitScale) * dt;
        if (m > lim || this.jump) { const k = this.jump ? 1 : 1 - lim / m; h.off[0] -= dx * k; h.off[1] -= dy * k; h.off[2] -= dz * k; }
        h.prev.copy(p);
        cdDecay(h.off, h.vel, this.halflife, dt);
        if (Math.abs(h.off[0]) + Math.abs(h.off[1]) + Math.abs(h.off[2]) > 1e-6) { p.x += h.off[0]; p.y += h.off[1]; p.z += h.off[2]; this.jump = false; return true; }
      }
    }
    this.jump = false;
    return false;
  }
}

/** Damped spring on a loose-fabric bone: the tail lags, swings and settles; animations never key these bones. */
class Spring {
  private tail = new THREE.Vector3(); private prev = new THREE.Vector3(); private init = false;
  /** gear (pod pack, pods) is heavier than cloth: its own feel, and the pack also bounces up and down */
  private tune = { stiff: 1, damp: 1, max: 0.85, bounce: false };
  restPos = new THREE.Vector3(); private bo = 0; private bv = 0; private lastY = NaN; private lastVy = 0;
  constructor(public bone: THREE.Bone, private tip: THREE.Object3D, public rest: THREE.Quaternion) {
    this.restPos.copy(bone.position);
    if (/^spr_Pack/.test(bone.name)) this.tune = { stiff: 1.6, damp: 0.55, max: 0.4, bounce: true };
    else if (/^spr_Pod/.test(bone.name)) this.tune = { stiff: 1.3, damp: 0.45, max: 0.3, bounce: false };
  }
  step(dt: number, stiff: number, damp: number, grav: number) {
    const b = this.bone;
    stiff *= this.tune.stiff; damp *= this.tune.damp;
    b.quaternion.copy(this.rest); b.position.copy(this.restPos); b.updateMatrixWorld(true);
    if (this.tune.bounce && dt > 0) {
      // vertical bounce: the pack lags the hips' up-down motion on a stiff spring (a few cm at most)
      const y = b.getWorldPosition(new THREE.Vector3()).y;
      const vy = Number.isNaN(this.lastY) ? 0 : (y - this.lastY) / dt; this.lastY = y;
      const acc = (vy - this.lastVy) / dt; this.lastVy = vy;
      this.bv += (-380 * this.bo - 14 * this.bv - Math.max(-60, Math.min(60, acc))) * dt;
      this.bo = Math.max(-0.035, Math.min(0.035, this.bo + this.bv * dt));
      if (b.parent) {
        const w = b.getWorldPosition(new THREE.Vector3()); w.y += this.bo;
        b.position.copy(b.parent.worldToLocal(w)); b.updateMatrixWorld(true);
      }
    }
    const head = b.getWorldPosition(new THREE.Vector3()), restTail = this.tip.getWorldPosition(new THREE.Vector3());
    const L = head.distanceTo(restTail); if (L < 1e-5) return;
    if (!this.init || this.tail.distanceTo(restTail) > L * 6) { this.tail.copy(restTail); this.prev.copy(restTail); this.init = true; }
    const f = Math.min(2, dt * 60);
    const vel = this.tail.clone().sub(this.prev).multiplyScalar(1 - damp * f);
    this.prev.copy(this.tail);
    this.tail.add(vel).addScaledVector(restTail.clone().sub(this.tail), Math.min(1, stiff * f)).add(new THREE.Vector3(0, -grav * dt * dt, 0));
    // keep the length; don't let the cloth fold through the body
    const restDir = restTail.clone().sub(head).normalize();
    let cur = this.tail.clone().sub(head).normalize();
    const ang = restDir.angleTo(cur), MAX = this.tune.max;
    if (ang > MAX) cur = restDir.clone().lerp(cur, MAX / ang).normalize();
    this.tail.copy(head).addScaledVector(cur, L);
    aimBone(b, restTail, this.tail);
  }
}

/** Bot setup saved from the clip viewer (same origin, so the game picks it up). */
export const BOT_MOVES_KEY = 'pxb.botmoves.v1';
export type BotState = 'tucked' | 'aim' | 'strafeL' | 'strafeR' | 'run' | 'slide' | 'dive' | 'breakout' | 'breakRunL' | 'breakRunR' | 'out' | 'death';
export const BOT_STATES: Record<BotState, { label: string; clip: string; speed: number; then?: 'tucked' | 'aim' }> = {
  tucked: { label: 'TUCKED', clip: 'idle', speed: 1 },
  aim: { label: 'AIMING (PEEKED OUT)', clip: 'idle_aiming', speed: 1 },
  strafeL: { label: 'STEP OUT LEFT', clip: 'walk_left', speed: 1 },
  strafeR: { label: 'STEP OUT RIGHT', clip: 'walk_right', speed: 1 },
  run: { label: 'RUN TO NEXT BUNKER', clip: 'm_run_fast_2_inplace', speed: 1 },
  slide: { label: 'SLIDE INTO A CLOSE BUNKER', clip: 'm_slide_light', speed: 1 },
  dive: { label: 'DIVE INTO A FAR BUNKER', clip: 'm_breakout_to_snake', speed: 1 },
  breakout: { label: 'BREAKOUT (AT GO)', clip: 'm_back_breakout', speed: 1, then: 'aim' },
  breakRunL: { label: 'BREAKOUT RUN LEFT (CROUCHED, SHOOTING)', clip: 'walk_crouching_left', speed: 1 },
  breakRunR: { label: 'BREAKOUT RUN RIGHT (CROUCHED, SHOOTING)', clip: 'walk_crouching_right', speed: 1 },
  out: { label: 'HIT: HAND UP, WALK OFF', clip: 'walk_forward', speed: 1 },
  death: { label: 'DEATH (PRACTICE, NO ROUNDS)', clip: 'death_from_the_front', speed: 1 },
};
/**
 * Ground speed (m/s) each in-place locomotion clip's legs cover at normal playback, measured from the planted foot
 * (stance foot travels back at body speed). The game plays these at (real ground speed / this), so feet never skate.
 */
/** moves cut from the long mocap takes: name -> [take, start, end] (seconds, left-foot touchdown to touchdown) */
export const CUTS: Record<string, [string, number, number]> = {
  rg_fl: ['m_run_and_gun', 1.47, 2.67], // run and gun, diagonally forward to her left, gun up both hands
  rg_br: ['m_run_and_gun', 5.03, 6.27], // run and gun to her right, drifting back
  rg_fl2: ['m_run_and_gun', 8.07, 9.27],
  rg_br2: ['m_run_and_gun', 11.37, 12.57],
  sr_r: ['m_strafe_run', 3.23, 3.73],   // strafe run to her right
};
/** clips a shooting run can use (edge: preference in radians of facing; mirror: also try her other side) */
const RUN_CANDS: { clip: string; edge: number; mirror: boolean }[] = [
  // the run-and-gun cuts (rg_*) are registered but left out: their legs skate ~2.5 m/s in the mocap itself
  { clip: 'crab_L', edge: 0, mirror: false }, { clip: 'crab_R', edge: 0, mirror: false },
  { clip: 'crab_F', edge: 0, mirror: false }, { clip: 'walk_backward', edge: -0.2, mirror: false },
];
/** spine, neck, head, shoulders, arms, hands and fingers */
const UPPER_BONES = /(Spine|Neck|Head|Shoulder|Arm|Hand)/;
/** shooting runs: crouch-walk legs (clean footwork) under the run-and-gun upper body from the mocap */
export const COMBOS: Record<string, [string, string]> = {
  crab_L: ['walk_crouching_left', 'rg_fl'], crab_R: ['walk_crouching_right', 'rg_br'], crab_F: ['walk_crouching_forward', 'rg_fl'],
};
export const STRIDE: Record<string, number> = {
  walk_left: 3.36, walk_right: 3.37, walk_forward: 3.35, walk_backward: 3.38,
  walk_crouching_left: 3.61, walk_crouching_right: 3.92, walk_crouching_forward: 3.27,
  m_run_fast_2_inplace: 8.29, m_Running: 5.53, m_Walking: 1.51,
  crab_L: 3.61, crab_R: 3.92, crab_F: 3.27,
  rg_fl: 3.64, rg_br: 2.6, rg_fl2: 3.64, rg_br2: 2.5, sr_r: 2.67,
  run_forward: 9.36, run_left: 8.96, run_right: 9.2, run_backward: 8.7, sprint_forward: 11.8,
};
/** per-clip stride speed / direction measured in the editor (MEASURE), layered over the table above */
export const STRIDE_KEY = 'pxb.stride.v1';
export function loadStride() {
  try { const o = JSON.parse(localStorage.getItem(STRIDE_KEY) || '{}') as Record<string, { v: number; d: [number, number] }>; for (const [k, m] of Object.entries(o)) { STRIDE[k] = m.v; STRIDE_DIR[k] = m.d; } } catch { /* ignore */ }
}
export function saveStride(o: Record<string, { v: number; d: [number, number] }>) { try { localStorage.setItem(STRIDE_KEY, JSON.stringify(o)); } catch { /* ignore */ } }
/** which way each stride clip carries the body, in her own frame (x = her left, z = forward) */
export const STRIDE_DIR: Record<string, [number, number]> = {
  walk_left: [1, 0], walk_right: [-1, 0], walk_forward: [0, 1], walk_backward: [0, -1],
  walk_crouching_left: [1, 0], walk_crouching_right: [-1, 0], walk_crouching_forward: [0, 1],
  m_run_fast_2_inplace: [0, 1], m_Running: [0, 1], m_Walking: [0, 1],
  crab_L: [1, 0], crab_R: [-1, 0], crab_F: [0, 1],
  rg_fl: [0.65, 0.76], rg_br: [-0.96, -0.27], rg_fl2: [0.61, 0.79], rg_br2: [-0.97, -0.23], sr_r: [-0.92, -0.38],
  run_forward: [0, 1], run_left: [1, 0], run_right: [-1, 0], run_backward: [0, -1], sprint_forward: [0, 1],
};
/**
 * How a player peeks a bunker: standing, crouched, prone or on tip-toe, to either side (left = the right-hand version mirrored),
 * which is 8 ways. Feet go as wide as the bunker face allows. Tip-toe on a low bunker is just standing up over it.
 */
export type PeekStance = 'stand' | 'crouch' | 'prone' | 'tiptoe';
export const STANCES: PeekStance[] = ['stand', 'crouch', 'prone', 'tiptoe'];
export const STANCE_LABEL: Record<PeekStance, string> = { stand: 'STANDING', crouch: 'CROUCHED', prone: 'PRONE', tiptoe: 'TIP-TOE' };
/** the clip each stance poses (prone and tip-toe are their own copies of a base clip, so each gets its own saved pose) */
/** head height (m) in each tucked pose, measured in play */
const TUCK_HEAD: Record<string, number> = { idle: 1.66, stance_tiptoe_tucked: 1.57, idle_crouching: 1.16, stance_prone_tucked: 0.5 };
export const STANCE_CLIPS: Record<PeekStance, { tucked: string; peek: string; head: string }> = {
  stand: { tucked: 'idle', peek: 'idle_aiming', head: 'stance_stand_head' },
  crouch: { tucked: 'idle_crouching', peek: 'idle_crouching_aiming', head: 'stance_crouch_head' },
  prone: { tucked: 'stance_prone_tucked', peek: 'stance_prone_peek', head: 'stance_prone_head' },
  tiptoe: { tucked: 'stance_tiptoe_tucked', peek: 'stance_tiptoe_peek', head: 'stance_tiptoe_head' },
};
/** copies made at load: [new name, clip it starts from] */
export const STANCE_ALIASES: [string, string][] = [
  ['stance_prone_tucked', 'idle_crouching'], ['stance_prone_peek', 'idle_crouching_aiming'],
  ['stance_tiptoe_tucked', 'idle'], ['stance_tiptoe_peek', 'idle_aiming'],
  // head-only peeks (intel / bait): head and a shoulder out, nothing else
  ['stance_stand_head', 'idle_aiming'], ['stance_crouch_head', 'idle_crouching_aiming'], ['stance_prone_head', 'idle_crouching_aiming'], ['stance_tiptoe_head', 'idle_aiming'],
];
/**
 * Peeks are unique to each bunker: the editor can pose every stance x (tucked | peeking | head-only) for any one bunker.
 * Each is its own copy of the stance's clip, named by bunker, so it carries its own saved pose; the game uses it when it has one
 * and falls back to the stance's general pose when it doesn't. `pxb.bunkerpeek.v1` lists the copies (name -> clip it was copied from).
 */
export type PeekStep = 'tucked' | 'peek' | 'head';
export const PEEK_ALIAS_KEY = 'pxb.bunkerpeek.v1';
export const bunkerKey = (b: Bunker) => `${b.kind}@${b.x.toFixed(1)},${b.z.toFixed(1)}`;
export const peekClipName = (b: Bunker, st: PeekStance, step: PeekStep) => `pk|${bunkerKey(b)}|${st}|${step}`;
export function loadPeekAliases(): Record<string, string> { try { return JSON.parse(localStorage.getItem(PEEK_ALIAS_KEY) || '{}'); } catch { return {}; } }
export function savePeekAliases(o: Record<string, string>) { try { localStorage.setItem(PEEK_ALIAS_KEY, JSON.stringify(o)); } catch { /* ignore */ } }
/** per stance: widest foot spread (m, between feet), hips dropped (m), eye height (m, 0 = from the bunker) */
export const STANCE_LEGS: Record<PeekStance, { w: number; drop: number; eye: number }> = {
  stand: { w: 0.85, drop: 0, eye: 0 }, crouch: { w: 0.75, drop: 0, eye: 1.0 }, prone: { w: 0.35, drop: 0.36, eye: 0.5 }, tiptoe: { w: 0.24, drop: 0, eye: 0 },
};
/** which stances a bunker allows, weighted: tall ones stand / crouch / rise on toes, low ones kneel / lie down / pop up */
export function stanceOptions(h: number): [PeekStance, number][] {
  if (h >= 1.3) return [['stand', 0.5], ['crouch', 0.3], ['tiptoe', 0.2]];
  if (h >= 0.75) return [['crouch', 0.45], ['tiptoe', 0.35], ['prone', 0.2]];
  if (h < 0.85) return [['prone', 1]]; // a lay-down: anything but prone is out in the open
  return [['prone', 0.45], ['crouch', 0.35], ['tiptoe', 0.2]];
}
/**
 * Slides and dives (Bot Setup > MOVES): she sprints up to a launch point, then the move carries her `travel` metres,
 * starting at `entry` m/s and slowing to a stop; the clip is stretched to last exactly that long.
 * She dives instead of sliding when the next bunker is further than `diveAt`.
 */
export const BOT_LEG_KEY = 'pxb.botleg.v1';
export interface LegCfg {
  slideTravel: number; slideEntry: number; diveTravel: number; diveEntry: number; diveAt: number;
  /** ground speeds (m/s): sprint between bunkers, the flank run, the crouched breakout run, the sideways peek step cap, and the walk-off after a hit (0 = at the clip's own pace) */
  sprint: number; flank: number; breakout: number; peek: number; walkoff: number;
}
export const LEG_DEFAULT: LegCfg = { slideTravel: 2.0, slideEntry: 6.5, diveTravel: 3.5, diveEntry: 6.5, diveAt: 6, sprint: 6.5, flank: 4.3, breakout: 3.8, peek: 4.2, walkoff: 0 };
export function loadLeg(): LegCfg { try { return { ...LEG_DEFAULT, ...JSON.parse(localStorage.getItem(BOT_LEG_KEY) || '{}') }; } catch { return { ...LEG_DEFAULT }; } }
export function saveLeg(c: LegCfg) { try { localStorage.setItem(BOT_LEG_KEY, JSON.stringify(c)); } catch { /* ignore */ } }
export interface SlidePlan { sd: number; V: number; ra: number; ts: number; T: number; v0: number; Ts: number; dur: number }
export function slidePlan(dist: number, kind: 'slide' | 'dive', c: LegCfg, sprint: number): SlidePlan {
  const T = Math.min(dist, kind === 'slide' ? c.slideTravel : c.diveTravel), v0 = Math.max(1, kind === 'slide' ? c.slideEntry : c.diveEntry);
  const sd = Math.max(0, dist - T), ra = Math.min(0.22, sd / sprint), ts = sd > 1e-3 ? sd / sprint + ra / 2 : 0, Ts = Math.max(0.2, 2 * T / v0);
  return { sd, V: sprint, ra, ts, T, v0, Ts, dur: ts + Ts };
}
/** distance covered t seconds into the leg */
export function slidePos(p: SlidePlan, t: number): number {
  t = Math.max(0, t);
  if (t < p.ts) return t < p.ra ? p.V * t * t / (2 * p.ra) : p.V * (t - p.ra / 2);
  const u = Math.min(p.Ts, t - p.ts), a = p.v0 / p.Ts;
  return p.sd + p.v0 * u - a * u * u / 2;
}
/** a move whose clip is missing in the model (old saves, renamed clips) falls back to the default so the bot never freezes into a slide */
export function sanitizeMoves(m: BotMoves, has: (clip: string) => boolean): BotMoves {
  for (const k of Object.keys(BOT_STATES) as BotState[]) {
    const c = m[k]?.clip?.replace(/~M$/, '');
    if (!c || !has(c)) m[k] = { ...m[k], clip: BOT_STATES[k].clip, speed: BOT_STATES[k].speed };
  }
  return m;
}
/** fade = seconds to blend into this move from whatever was playing */
export type BotMoves = Record<BotState, { clip: string; speed: number; fade?: number; then?: 'tucked' | 'aim' }>;
/** start and end point (seconds) of each clip, set in Bot Setup; the game plays only that stretch */
export const BOT_TRIM_KEY = 'pxb.bottrim.v1';
export type Trims = Record<string, [number, number]>;
/** the part of each long take that is the move itself (from the clips' hip height): used where Bot Setup hasn't set one */
export const DEFAULT_TRIMS: Trims = { m_slide_light: [0.12, 1.05], m_slide_right: [0.12, 1.15], m_hip_slide: [1.8, 3.1], m_breakout_to_snake: [3.1, 4.8], m_slide_fall: [1.4, 3.6] };
export function loadTrims(): Trims { try { return { ...DEFAULT_TRIMS, ...JSON.parse(localStorage.getItem(BOT_TRIM_KEY) || '{}') }; } catch { return { ...DEFAULT_TRIMS }; } }
export function saveTrims(t: Trims) { try { localStorage.setItem(BOT_TRIM_KEY, JSON.stringify(t)); } catch { /* ignore */ } }
/** peeks to her left play the right-side moves mirrored (marker switches hands, like first person) */
export const BOT_MIRROR_KEY = 'pxb.botmirror.v1';
/** where the pod pack sits on her (its bone's rest, in hips space) and its size; set in Bot Setup */
export const BOT_PACK_KEY = 'pxb.botpack.v1';
export type PackFit = { p: number[]; q: number[]; s: number };
export function loadPackFit(): PackFit | null { try { return JSON.parse(localStorage.getItem(BOT_PACK_KEY) || 'null'); } catch { return null; } }
export const BOT_LEVEL_KEY = 'pxb.botlevel.v1';
/**
 * Saved poses (Bot Setup): whole-body snapshots, and which one each clip starts from and ends in.
 * A clip with a start pose begins exactly in it and blends into the clip; one with an end pose blends into it by its end point.
 */
export type SavedPose = { name: string; bones: Record<string, number[]>; hips?: number[] };
export type PoseSlots = { start?: string; end?: string; blend?: number; hold?: string };
export type PoseBook = { lib: Record<string, SavedPose>; clips: Record<string, PoseSlots> };
export const BOT_POSES_KEY = 'pxb.botposes.v1';
export function loadPoses(): PoseBook {
  try { const b = JSON.parse(localStorage.getItem(BOT_POSES_KEY) || 'null'); if (b && b.lib && b.clips) return b; } catch { /* ignore */ }
  return { lib: {}, clips: {} };
}
export function savePoses(b: PoseBook) { try { localStorage.setItem(BOT_POSES_KEY, JSON.stringify(b)); } catch { /* ignore */ } }
/** how long (s) each move takes to blend into another, per pair 'from>to' (Bot Setup, TRANSITIONS); falls back to the move's own blend */
export const BOT_TRANS_KEY = 'pxb.bottrans.v1';
export type Trans = Record<string, { fade: number }>;
export function loadTrans(): Trans { try { return JSON.parse(localStorage.getItem(BOT_TRANS_KEY) || '{}'); } catch { return {}; } }
export function saveTrans(t: Trans) { try { localStorage.setItem(BOT_TRANS_KEY, JSON.stringify(t)); } catch { /* ignore */ } }
export function loadLevel(): boolean { try { return localStorage.getItem(BOT_LEVEL_KEY) !== 'off'; } catch { return true; } }
export function loadAutoMirror(): boolean { try { return localStorage.getItem(BOT_MIRROR_KEY) !== 'off'; } catch { return true; } }
export function saveAutoMirror(on: boolean) { try { localStorage.setItem(BOT_MIRROR_KEY, on ? 'on' : 'off'); } catch { /* ignore */ } }
export function loadBotMoves(): BotMoves {
  const d = Object.fromEntries(Object.entries(BOT_STATES).map(([k, v]) => [k, { clip: v.clip, speed: v.speed, then: v.then }])) as BotMoves;
  try { const s = localStorage.getItem(BOT_MOVES_KEY); if (s) Object.assign(d, JSON.parse(s)); } catch { /* storage unavailable */ }
  return d;
}
type PQ = { pos: number[]; quat: number[] };
const MIRROR_SUFFIX = '~M';
const counterpart = (n: string) => (/Left/.test(n) ? n.replace('Left', 'Right') : /Right/.test(n) ? n.replace('Right', 'Left') : n);
/** rotation matrix of a quaternion */
const RM = (q: THREE.Quaternion) => new THREE.Matrix4().makeRotationFromQuaternion(q);
const toQ = (m: THREE.Matrix4) => new THREE.Quaternion().setFromRotationMatrix(m);
/**
 * Full grip settings for a clip:
 * - anchor: which hand the marker rides in
 * - gun: the marker in the anchor hand's space
 * - delta: each hand moved off the clip's pose (chest space, model units)
 * - target: each hand's spot on the marker (marker space), used when that hand isn't the anchor
 * - other: the non-anchor hand on the marker (on/off, blend with the clip)
 */
export interface BotGrip { anchor: 'R' | 'L'; gun: PQ; delta: { R: PQ; L: PQ }; target: { R: PQ; L: PQ }; other: { on: boolean; w: number }; curlR: number; curlL: number;
  /** extra rotation per body bone on top of the clip (local quaternions), e.g. chin up toward the target */
  bones?: Record<string, number[]>;
  /** hips moved off the clip (her space, metres: x = her left, y = up, z = forward), e.g. lower = more knee bend */
  hips?: number[];
  /** each foot moved off the clip (her space, metres), e.g. wider stance; legs bend to reach */
  feet?: { R: number[]; L: number[] };
  /** per knuckle [bend, spread, twist] in degrees, on top of the curl, e.g. fingers.R['Index2'] */
  fingers?: { R: Record<string, number[]>; L: Record<string, number[]> } }
/** clips played with the marker in one hand (unless Bot Setup saved a grip for them) */
export const ONE_HAND_CLIPS = new Set(['m_slide_light', 'm_slide_right', 'm_hip_slide', 'm_breakout_to_snake', 'm_slide_fall']);
export const FINGER_JOINTS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].flatMap((f) => [1, 2, 3].map((n) => f + n));
/** body bones you can pose in Bot Setup */
export const POSE_BONES = ['Head', 'Neck', 'Spine2', 'Spine1', 'Spine', 'Hips', 'RightShoulder', 'LeftShoulder', 'RightUpLeg', 'LeftUpLeg', 'RightLeg', 'LeftLeg', 'RightFoot', 'LeftFoot'];
/** grips: one for all clips, plus per-clip overrides */
export interface GripSet { all: BotGrip | null; clips: Record<string, BotGrip> }
export const BOT_GRIP_KEY_V5 = 'pxb.botgrip.v5';
export function loadGripSet(): GripSet {
  try { const s = localStorage.getItem(BOT_GRIP_KEY_V5); if (s) return { all: null, clips: {}, ...JSON.parse(s) }; } catch { /* storage unavailable */ }
  return { all: null, clips: {} };
}
/** where the trigger hand and the support hand sit on the marker (marker space, right-handed form) */
export const BOT_HAND_ANCHORS_KEY = 'pxb.bothandanchors.v1';
export function saveGripSet(g: GripSet) { try { localStorage.setItem(BOT_GRIP_KEY_V5, JSON.stringify(g)); } catch { /* ignore */ } }
const I_PQ = (): PQ => ({ pos: [0, 0, 0], quat: [0, 0, 0, 1] });
const cloneGrip = (g: BotGrip): BotGrip => JSON.parse(JSON.stringify(g));

export class BotBody {
  root = new THREE.Group();
  private mixer: THREE.AnimationMixer;
  private actions = new Map<string, THREE.AnimationAction>();
  private cur: THREE.AnimationAction | null = null;
  private spine: THREE.Bone | null;
  private spines: THREE.Bone[] = [];
  private mats: THREE.MeshStandardMaterial[] = [];
  constructor(gltf: { scene: THREE.Object3D; animations: THREE.AnimationClip[] }, marker: THREE.Object3D) {
    const char = gltf.scene;
    const h = new THREE.Box3().setFromObject(char).getSize(new THREE.Vector3()).y || 1;
    char.scale.setScalar(1.72 / h);
    this.root.add(char);
    char.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.frustumCulled = false; m.castShadow = true; const mat = (m.material as THREE.MeshStandardMaterial).clone(); m.material = mat; this.mats.push(mat); }
    });
    // mirror data from the rest pose: for every bone, the reflection that maps its counterpart's frame onto it
    {
      char.updateMatrixWorld(true);
      const ci = char.matrixWorld.clone().invert(), Mx = new THREE.Matrix4().makeScale(-1, 1, 1);
      const rot: Record<string, THREE.Matrix4> = {}; const pos: Record<string, THREE.Vector3> = {};
      char.traverse((o) => { if ((o as THREE.Bone).isBone) { this.restLocal[o.name] = o.quaternion.clone(); const m = ci.clone().multiply(o.matrixWorld); const p = new THREE.Vector3(), q = new THREE.Quaternion(); m.decompose(p, q, new THREE.Vector3()); rot[o.name] = RM(q); pos[o.name] = p; this.boneParent[o.name] = o.parent?.name ?? ''; } });
      for (const n of Object.keys(rot)) { const c = counterpart(n); if (rot[c]) this.S[n] = Mx.clone().multiply(rot[c]).invert().multiply(rot[n]); }
      // how symmetric the rig is: worst mismatch between a bone and its mirrored counterpart (metres)
      let err = 0; for (const n of Object.keys(pos)) { const c = counterpart(n); if (pos[c]) err = Math.max(err, pos[n].distanceTo(pos[c].clone().multiply(new THREE.Vector3(-1, 1, 1)))); }
      this.mirrorErr = err;
      const arm = char.getObjectByName('mixamorigHips')?.parent;
      if (arm) {
        arm.updateMatrixWorld(true); this.armSpace = ci.clone().multiply(arm.matrixWorld);
        // the hips' parent isn't a bone: its "mirror" is the reflection seen from the armature's frame
        const aq = new THREE.Quaternion(); this.armSpace.decompose(new THREE.Vector3(), aq, new THREE.Vector3()); const A = RM(aq);
        this.S[arm.name] = A.clone().invert().multiply(Mx).multiply(A);
      }
    }
    this.mixer = new THREE.AnimationMixer(char);
    for (const c of gltf.animations) { this.clips.set(c.name, c); this.actions.set(c.name, this.mixer.clipAction(c)); }
    for (const [n, f] of STANCE_ALIASES) this.aliasClip(n, f);
    for (const [n, [f, a, b]] of Object.entries(CUTS)) this.cutClip(n, f, a, b);
    for (const [n, [legs, upper]] of Object.entries(COMBOS)) this.comboClip(n, legs, upper);
    this.syncPeekAliases();
    for (const n of ['death_from_the_front', 'death_from_front_headshot', 'death_from_the_back']) {
      const a = this.actions.get(n); if (a) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
    }
    this.spine = B(char, 'Spine1');
    this.spines = ['Spine', 'Spine1', 'Spine2', 'Neck'].map((n) => B(char, n)).filter(Boolean);
    this.chest = B(char, 'Spine2');
    for (const s2 of ['Left', 'Right']) for (const n of ['Arm', 'ForeArm', 'Hand']) this.arm[s2 + n] = B(char, s2 + n);
    this.hand = { R: this.arm.RightHand, L: this.arm.LeftHand };
    for (const n of POSE_BONES) { const bn = B(char, n); if (bn) this.poseBones[n] = bn; }

    // automatic grip, set up in the aiming pose: pistol grip in the right palm, barrel ahead
    const rh = this.hand.R, rf = B(char, 'RightHandMiddle1');
    this.play('idle_aiming', 0); this.mixer.update(0.01); this.root.updateMatrixWorld(true);
    const gun = new THREE.Group(); marker.rotation.y = -Math.PI / 2; gun.add(marker); // barrel along +Z
    marker.updateMatrixWorld(true);
    // the marker's two grips, measured on the model (x along the barrel, y up)
    this.gripPts = { R: new THREE.Vector3(-0.225, 0.05, 0).applyMatrix4(marker.matrix), L: new THREE.Vector3(-0.07, 0.045, 0).applyMatrix4(marker.matrix) };
    const palm = rh.getWorldPosition(new THREE.Vector3()).lerp(rf.getWorldPosition(new THREE.Vector3()), 0.6);
    const fwd = new THREE.Vector3(0, 0, 1).transformDirection(this.root.matrixWorld).normalize();
    const up = new THREE.Vector3(0, 1, 0); const right = new THREE.Vector3().crossVectors(up, fwd).normalize(); up.crossVectors(fwd, right);
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, fwd));
    const world = new THREE.Matrix4().compose(palm.clone().sub(this.gripPts.R.clone().applyQuaternion(q)), q, new THREE.Vector3(1, 1, 1));
    rh.matrixWorld.clone().invert().multiply(world).decompose(gun.position, gun.quaternion, gun.scale);
    rh.add(gun); this.gun = gun; gun.updateMatrixWorld(true);
    // hand spots on the marker (marker space), angled like her hands in the aiming pose
    const gq = gun.getWorldQuaternion(new THREE.Quaternion()).invert();
    for (const sd of ['R', 'L'] as const) {
      const t = new THREE.Object3D(); t.name = sd + 'HandTarget';
      t.position.copy(this.gripPts[sd]); t.quaternion.copy(gq.clone().multiply(this.hand[sd].getWorldQuaternion(new THREE.Quaternion())));
      gun.add(t); this.targets[sd] = t;
    }
    // hand anchor points put the PALM on the grip: the hand bone sits at the wrist, so back off by the wrist->palm offset
    {
      const gw = gun.matrixWorld.clone().invert();
      for (const sd of ['R', 'L'] as const) {
        const hb = this.hand[sd], mid = B(char, (sd === 'R' ? 'Right' : 'Left') + 'HandMiddle1');
        const palmW = hb.getWorldPosition(new THREE.Vector3()).lerp(mid.getWorldPosition(new THREE.Vector3()), 0.6);
        const wristW = hb.getWorldPosition(new THREE.Vector3());
        const off = wristW.sub(palmW); // world vector palm -> wrist
        const grip = this.gripPts[sd].clone().applyMatrix4(gun.matrixWorld); // grip point in world
        this.targets[sd].position.copy(grip.add(off).applyMatrix4(gw));
      }
    }
    this.auto = {
      anchor: 'R', gun: { pos: gun.position.toArray(), quat: gun.quaternion.toArray() },
      delta: { R: I_PQ(), L: I_PQ() },
      target: { R: { pos: this.targets.R.position.toArray(), quat: this.targets.R.quaternion.toArray() }, L: { pos: this.targets.L.position.toArray(), quat: this.targets.L.quaternion.toArray() } },
      other: { on: true, w: 1 }, curlR: 0.55, curlL: 0.55,
    };
    char.traverse((o) => {
      const bn = o as THREE.Bone;
      if (bn.isBone && /^spr_/.test(bn.name) && !/_tip$/.test(bn.name)) {
        const tip = bn.children.find((c) => /_tip$/.test(c.name)); if (tip) this.springs.push(new Spring(bn, tip, bn.quaternion.clone()));
      }
      if (bn.isBone && /Hand(Thumb|Index|Middle|Ring|Pinky)[123]$/.test(bn.name)) (/LeftHand/.test(bn.name) ? this.fingersL : this.fingersR).push(bn);
    });
    this.applyPackFit(loadPackFit());
    char.traverse((o) => { const m = o as THREE.SkinnedMesh; if (m.isSkinnedMesh) makeStainable(m); });
    this.gripSet = loadGripSet();
    this.setGrip(this.gripFor('idle'), true);
    this.play('idle', 0);
  }

  gun!: THREE.Object3D;
  /** each hand's spot on the marker (marker space) */
  targets = {} as Record<'R' | 'L', THREE.Object3D>;
  gripPts!: Record<'R' | 'L', THREE.Vector3>;
  hand!: Record<'R' | 'L', THREE.Bone>;
  /** per bone: (Mx · counterpart frame)^-1 · own frame, from the rest pose */
  S: Record<string, THREE.Matrix4> = {};
  mirrorErr = 0;
  private boneParent: Record<string, string> = {};
  private restLocal: Record<string, THREE.Quaternion> = {};
  private armSpace = new THREE.Matrix4();
  private clips = new Map<string, THREE.AnimationClip>();
  poseBones: Record<string, THREE.Bone> = {};
  /** hit: front-grip hand up (eased) */
  raise = false; private raiseW = 0;
  /** slide / dive one-handed carry, eased */
  private oneW = 0;
  /** hit area thickness per body part (metres, kit included), checked against her real mesh */
  static HIT_R = { head: 0.1, torso: 0.15, chest: 0.1, arm: 0.06, fore: 0.05, thigh: 0.1, shin: 0.075 };
  /** her hit areas right now, from her bones (head, torso, arms, legs; sized for the baggy kit). The marker doesn't count. */
  hitCapsules(): { p0: THREE.Vector3; p1: THREE.Vector3; r: number }[] {
    const W = (n: string) => this.root.getObjectByName('mixamorig' + n)?.getWorldPosition(new THREE.Vector3());
    const out: { p0: THREE.Vector3; p1: THREE.Vector3; r: number }[] = [];
    const cap = (a: string, b: string, r: number) => { const p0 = W(a), p1 = W(b); if (p0 && p1) out.push({ p0, p1, r }); };
    const R = BotBody.HIT_R;
    cap('Head', 'HeadTop_End', R.head); cap('Hips', 'Spine2', R.torso); cap('LeftArm', 'RightArm', R.chest);
    for (const sd of ['Left', 'Right']) { cap(sd + 'Arm', sd + 'ForeArm', R.arm); cap(sd + 'ForeArm', sd + 'Hand', R.fore); cap(sd + 'UpLeg', sd + 'Leg', R.thigh); cap(sd + 'Leg', sd + 'Foot', R.shin); }
    return out;
  }
  /** how deep her body or marker sinks into a bunker's drawn shape right now (m; 0 = clear) */
  sinkInto(b: Bunker) {
    let worst = 0; const w = new THREE.Vector3();
    for (const [n, r] of SINK_PARTS) { const bn = this.poseBones[n] ?? (this.root.getObjectByName('mixamorig' + n) as THREE.Bone | undefined); if (!bn) continue; bn.getWorldPosition(w); worst = Math.max(worst, r - bunkerSurfaceDist(b, w.x, w.y, w.z)); }
    this.muzzle(w); worst = Math.max(worst, 0.03 - bunkerSurfaceDist(b, w.x, w.y, w.z));
    return worst;
  }
  /** when set, her trigger hand turns (up to 30°) so the barrel points here */
  aimAt: THREE.Vector3 | null = null;
  /** final-pose smoothing on (the game's bots); off in the editors so posing stays exact */
  smoothPose = false;
  private filter = new PoseFilter();
  /** snap the smoothing (a teleport, a new round) */
  snapPose() { this.filter.reset(); this.aimS = null; this.aimW = 0; }
  /** where the gun is really aiming (the aim point, spring-damped so the gun swings onto a target instead of snapping) */
  private aimS: THREE.Vector3 | null = null; private aimV = new THREE.Vector3(); private aimW = 0;
  /** halflife (s) of the aim swing */
  aimHalflife = 0.07;
  /** muzzle and barrel direction right now */
  muzzle(out = new THREE.Vector3()) { return this.gun.localToWorld(out.set(0, 0.1, 0.32)); }
  barrelDir(out = new THREE.Vector3()) { this.gun.updateMatrixWorld(true); return out.set(0, 0, 1).transformDirection(this.gun.matrixWorld); }
  /** angle (radians) between where the barrel points and a target */
  barrelError(target: THREE.Vector3) { const m = this.muzzle(); return this.barrelDir().angleTo(target.clone().sub(m)); }
  /**
   * Paint on her from hits, as stains coloured into her clothes and body (up to 5). Each stain is worked out once,
   * at the hit, on the pose she's in: the vertices it covers and how much, so it rides with her from then on.
   */
  private stains: { t: number; color: THREE.Color; hits: [number, number, number][] }[] = [];
  private stainMeshes: THREE.SkinnedMesh[] = [];
  /** for each mesh, vertices grouped by the bone that moves them most (to look only near the hit) */
  private byBone: Map<THREE.Object3D, [number, number][]> | null = null;
  private indexVerts() {
    this.stainMeshes = []; this.byBone = new Map();
    this.root.traverse((o) => { const m = o as THREE.SkinnedMesh; if (m.isSkinnedMesh) this.stainMeshes.push(m); });
    this.stainMeshes.forEach((m, mi) => {
      const si = m.geometry.attributes.skinIndex as THREE.BufferAttribute, sw = m.geometry.attributes.skinWeight as THREE.BufferAttribute;
      for (let v = 0; v < si.count; v++) {
        let best = 0, bw = -1; for (let k = 0; k < 4; k++) { const w = sw.getComponent(v, k); if (w > bw) { bw = w; best = si.getComponent(v, k); } }
        const bone = m.skeleton.bones[best]; if (!bone) continue;
        let list = this.byBone!.get(bone); if (!list) this.byBone!.set(bone, list = []); list.push([mi, v]);
      }
    });
  }
  /** returns where the ball really met her (on the mesh), or null */
  /** her posed surface round a point: the vertices near it (world), from the bones close by */
  private around(p: THREE.Vector3, reach = 0.3) {
    if (!this.byBone) this.indexVerts();
    this.root.updateMatrixWorld(true);
    const near: THREE.Object3D[] = [];
    for (const [bone] of this.byBone!) { const bp = bone.getWorldPosition(new THREE.Vector3()); if (bp.distanceTo(p) < reach + 0.12) near.push(bone); }
    const w = new THREE.Vector3(), verts: { mi: number; v: number; w: THREE.Vector3 }[] = [];
    for (const bone of near) for (const [mi, v] of this.byBone!.get(bone)!) {
      const m = this.stainMeshes[mi]; m.getVertexPosition(v, w); w.applyMatrix4(m.matrixWorld);
      if (w.distanceTo(p) < reach) verts.push({ mi, v, w: w.clone() });
    }
    return verts;
  }
  /** where a line (from a, along d, up to max) first crosses her surface, using the triangles of those vertices */
  private firstCross(verts: { mi: number; v: number; w: THREE.Vector3 }[], a: THREE.Vector3, d: THREE.Vector3, max: number): THREE.Vector3 | null {
    const ray = new THREE.Ray(a, d), key = new Map<number, THREE.Vector3>(), hitP = new THREE.Vector3(); let best = max, c: THREE.Vector3 | null = null;
    for (const x of verts) key.set(x.mi * 1e7 + x.v, x.w);
    this.stainMeshes.forEach((m, mi) => {
      const ix = m.geometry.index; if (!ix) return;
      const arr = ix.array;
      for (let k = 0; k < arr.length; k += 3) {
        const A = key.get(mi * 1e7 + arr[k]); if (!A) continue; const B = key.get(mi * 1e7 + arr[k + 1]); if (!B) continue; const Cc = key.get(mi * 1e7 + arr[k + 2]); if (!Cc) continue;
        if (ray.intersectTriangle(A, B, Cc, false, hitP)) { const dd = hitP.distanceTo(a); if (dd < best) { best = dd; c = hitP.clone(); } }
      }
    });
    return c;
  }
  /**
   * Does a ball's path this frame (a -> b) really reach her body? The hit capsules say roughly where she is;
   * this checks against her posed mesh round that spot. Returns the point on her surface, or null (it missed her).
   */
  surfaceHit(a: THREE.Vector3, b: THREE.Vector3, near: THREE.Vector3): THREE.Vector3 | null {
    const d = b.clone().sub(a), len = d.length(); if (len < 1e-6) return null; d.divideScalar(len);
    const verts = this.around(near, 0.32); if (!verts.length) return null;
    return this.firstCross(verts, a, d, len + 0.02);
  }
  addPaint(p: THREE.Vector3, dir: THREE.Vector3, color: THREE.Color, t = 0): THREE.Vector3 | null {
    const d = dir.clone().normalize(), a = p.clone().addScaledVector(d, -0.5);
    const verts = this.around(p, 0.22);
    if (!verts.length) return null;
    // exactly where the ball's line first crosses her surface
    let c = this.firstCross(verts, a, d, 0.8);
    if (!c) { let bd = Infinity; for (const x of verts) { const dd = x.w.distanceTo(p); if (dd < bd) { bd = dd; c = x.w; } } }
    const C = c!.clone();
    // the splat: round-ish, stretched along the way it was going across her, ragged edge, a few flecks, a short run
    const R = 0.04 + Math.random() * 0.02, side = new THREE.Vector3(0, 1, 0).cross(d).normalize(), up = d.clone().cross(side).normalize();
    const along = up.clone().multiplyScalar(Math.random() - 0.5).addScaledVector(side, Math.random() - 0.5).normalize();
    const across = d.clone().cross(along).normalize();
    const flecks = Array.from({ length: 4 }, () => ({ o: C.clone().addScaledVector(along, (0.06 + Math.random() * 0.07) * (Math.random() < 0.5 ? -1 : 1)).addScaledVector(across, (Math.random() - 0.5) * 0.05), r: 0.01 + Math.random() * 0.012 }));
    const hash = (n: number) => { const x = Math.sin(n * 12.9898) * 43758.5453; return x - Math.floor(x); };
    const hits: [number, number, number][] = [];
    for (const x of verts) {
      const rel = x.w.clone().sub(C), depth = rel.dot(d);
      if (depth > 0.06 || depth < -0.08) continue; // the side facing the ball only
      const lx = rel.dot(along), ly = rel.dot(across);
      let amt = 1 - Math.hypot(lx / (R * 1.5), ly / R) + (hash(x.v * 7.1 + x.mi) - 0.5) * 0.5;
      for (const f of flecks) amt = Math.max(amt, 1 - x.w.distanceTo(f.o) / f.r + (hash(x.v) - 0.5) * 0.3);
      // a little run down from the centre
      const below = C.y - x.w.y, lat = Math.hypot(x.w.x - C.x, x.w.z - C.z);
      if (below > 0 && below < 0.07 && lat < 0.012 + 0.01 * hash(x.v * 3.3)) amt = Math.max(amt, 0.9 - below / 0.08);
      if (amt > 0.02) hits.push([x.mi, x.v, Math.min(1, amt * 1.6)]);
    }
    this.stains.push({ t, color: color.clone(), hits });
    while (this.stains.length > 5) this.stains.shift();
    this.applyStains(Infinity);
    return C;
  }
  /** colour the stains in (the replay shows only those that had landed by then) */
  applyStains(upTo: number) {
    if (!this.byBone) return;
    for (const m of this.stainMeshes) { const at = m.geometry.getAttribute('stain') as THREE.BufferAttribute | undefined; if (at) { (at.array as Float32Array).fill(0); at.needsUpdate = true; } }
    for (const st of this.stains) {
      if (st.t > upTo) continue;
      for (const [mi, v, amt] of st.hits) {
        const at = this.stainMeshes[mi].geometry.getAttribute('stain') as THREE.BufferAttribute | undefined; if (!at) continue;
        if (amt > at.getW(v)) at.setXYZW(v, st.color.r, st.color.g, st.color.b, amt);
      }
    }
  }
  private stainUpTo = Infinity;
  stainsUpTo(t: number) { if (t !== this.stainUpTo) { this.stainUpTo = t; this.applyStains(t); } }
  get paintCount() { return this.stains.length; }
  clearPaint() { this.stains = []; this.applyStains(Infinity); }
  /** the clip's hips and feet this frame, before offsets (world) */
  animHips = new THREE.Vector3();
  private hipsPrev: THREE.Vector3 | null = null;
  animFoot = { R: { pos: new THREE.Vector3(), quat: new THREE.Quaternion() }, L: { pos: new THREE.Vector3(), quat: new THREE.Quaternion() } };
  /** each posable bone's local rotation from the clip this frame (before offsets) */
  private clipLocal: Record<string, THREE.Quaternion> = {};
  chest!: THREE.Bone;
  gripSet!: GripSet;
  /** the live grip (what the bot is doing now) */
  g!: BotGrip;
  private auto!: BotGrip;
  private goal: BotGrip | null = null;
  private gripClip = '\u0000';
  /** each hand where the clip put it this frame (before any offsets) */
  animHand = { R: { pos: new THREE.Vector3(), quat: new THREE.Quaternion() }, L: { pos: new THREE.Vector3(), quat: new THREE.Quaternion() } };
  fabric = { stiff: 0.07, damp: 0.12, grav: 3 };
  private arm: Record<string, THREE.Bone> = {};
  private springs: Spring[] = [];
  private fingersL: THREE.Bone[] = []; private fingersR: THREE.Bone[] = [];
  currentClip() { return this.cur?.getClip().name ?? ''; }
  /** start/end points per clip (mirrored clips share their original's) */
  trims: Trims = loadTrims();
  /** keep playback inside the start/end points (the editor turns this off while scrubbing) */
  trimHold = true;
  private base(n: string) { return n.endsWith(MIRROR_SUFFIX) ? n.slice(0, -MIRROR_SUFFIX.length) : n; }
  clipLength(n: string) { return this.clips.get(this.base(n))?.duration ?? 0; }
  trimOf(n: string): [number, number] { const t = this.trims[this.base(n)]; const L = this.clipLength(n); return t ? [Math.max(0, t[0]), Math.min(L, t[1])] : [0, L]; }
  /** playing time of the current clip, and scrubbing it */
  curTime() { return this.cur?.time ?? 0; }
  seek(t: number) { if (this.cur) { this.cur.time = t; this.cur.paused = false; } }
  clipNames() { return [...this.clips.keys()].filter((n) => !this.isMirror(n)); }
  /**
   * How fast and which way a walk/run clip's legs carry the body (m/s at normal playback, in her frame: x = left, z = forward),
   * from the planted foot: while a foot is on the ground it travels back at body speed.
   */
  measureStride(name: string): { v: number; d: [number, number]; contact: number } | null {
    if (!this.clips.has(this.base(name))) return null;
    const [t0, t1] = this.trimOf(name), L = t1 - t0, N = Math.max(30, Math.round(L * 60)), dt = L / N;
    if (L < 0.2) return null;
    const keep = { clip: this.currentClip() };
    this.play(name, 0, 1); this.update(0, 0, 0); this.root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(this.root.matrixWorld).invert();
    const R: THREE.Vector3[] = [], Lf: THREE.Vector3[] = [];
    for (let i = 0; i <= N; i++) { this.seek(t0 + L * i / N); this.update(0, 0, 0); R.push(this.animFoot.R.pos.clone().applyMatrix4(inv)); Lf.push(this.animFoot.L.pos.clone().applyMatrix4(inv)); }
    const minY = Math.min(...R.map((p) => p.y), ...Lf.map((p) => p.y)), vx: number[] = [], vz: number[] = [];
    for (const F of [R, Lf]) for (let i = 1; i <= N; i++) if (F[i].y < minY + 0.035 && F[i - 1].y < minY + 0.035) { vx.push(-(F[i].x - F[i - 1].x) / dt); vz.push(-(F[i].z - F[i - 1].z) / dt); }
    this.play(keep.clip, 0, 1);
    if (vx.length < 4) return null;
    const med = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };
    const x = med(vx), z = med(vz), v = Math.hypot(x, z);
    return v < 0.15 ? { v: 0, d: [0, 0], contact: vx.length } : { v: +v.toFixed(2), d: [+(x / v).toFixed(3), +(z / v).toFixed(3)], contact: vx.length };
  }
  /** one move cut out of a long take (from one left-foot touchdown to another, so it loops without a hitch) */
  cutClip(name: string, from: string, a: number, b: number) {
    const src = this.clips.get(from); if (!src || this.clips.has(name)) return;
    const c = src.clone(); c.name = name;
    for (const t of c.tracks) { t.trim(a, b); t.shift(-a); }
    c.duration = b - a; this.clips.set(name, c); this.actions.set(name, this.mixer.clipAction(c));
  }
  /** legs from one clip, upper body from another (stretched to the legs' cycle so the bounce lands on the steps) */
  comboClip(name: string, legs: string, upper: string) {
    const L = this.clips.get(legs), U = this.clips.get(upper); if (!L || !U || this.clips.has(name)) return;
    const isUpper = (t: THREE.KeyframeTrack) => UPPER_BONES.test(t.name.split('.')[0]);
    const tracks = [...L.tracks.filter((t) => !isUpper(t)).map((t) => t.clone()),
      ...U.tracks.filter(isUpper).map((t) => t.clone().scale(L.duration / U.duration))];
    const c = new THREE.AnimationClip(name, L.duration, tracks);
    this.clips.set(name, c); this.actions.set(name, this.mixer.clipAction(c));
  }
  /** a copy of a clip under a new name, so it can carry its own saved pose and grip */
  aliasClip(name: string, from: string) {
    const src = this.clips.get(from); if (!src || this.clips.has(name)) return;
    const c = src.clone(); c.name = name; this.clips.set(name, c); this.actions.set(name, this.mixer.clipAction(c));
  }
  /** the per-bunker peek copies listed in storage (see peekClipName) */
  syncPeekAliases() { for (const [n, f] of Object.entries(loadPeekAliases())) this.aliasClip(n, f); }
  /** this per-bunker clip exists and has a pose saved on it */
  hasPeekPose(n: string) { return this.clips.has(n) && !!this.poses.clips[n]?.hold; }
  /** editor: start one clip from another's saved pose and marker grip */
  copyPose(from: string, to: string) {
    const id = this.poses.clips[from]?.hold, P = id ? this.poses.lib[id] : undefined;
    if (P) { this.poses.lib['hold#' + to] = JSON.parse(JSON.stringify(P)); this.poses.clips[to] = { ...(this.poses.clips[to] ?? {}), hold: 'hold#' + to }; }
    if (this.gripSet.clips[from]) this.gripSet.clips[to] = cloneGrip(this.gripSet.clips[from]);
    this.easeQ.clear(); this.easeHips = null;
    return !!P;
  }
  /** feet pushed out sideways (m each, left foot / right foot) and hips lowered (m): wide stance, prone */
  footSpread = { L: 0, R: 0 }; hipDrop = 0;
  /** both feet moved sideways (her left +), so they stay planted while her hips shift out for a snap */
  footShift = 0;
  hasClip(n: string) { return this.clips.has(this.base(n)); }
  hasOwnGrip(clip: string) { return !!this.gripSet.clips[clip]; }
  /** level the marker on two-handed clips that have no grip of their own yet (Bot Setup toggle) */
  levelOn = loadLevel();
  private levelBaked = new Set<string>();
  levelingNow = false;
  private shouldLevel() {
    const c = this.currentClip(), base = this.base(c), g = this.g;
    return this.levelOn && !this.hasOwnGrip(c) && !this.hasOwnGrip(base) && !this.levelBaked.has(c)
      && g.other.on && g.other.w > 0.5 && this.raiseW < 0.5 && !/death/.test(c);
  }
  /** you're about to adjust this clip: keep the level pose as the starting point (stored as the hand's offset) */
  levelBake() {
    if (!this.levelingNow) return;
    const A = this.g.anchor, hand = this.hand[A];
    const pos = hand.getWorldPosition(new THREE.Vector3()), quat = hand.getWorldQuaternion(new THREE.Quaternion());
    const cq = this.chest.getWorldQuaternion(new THREE.Quaternion()), ci = cq.clone().invert();
    const scale = this.root.children[0].scale.x || 1, ah = this.animHand[A];
    this.g.delta[A] = { pos: pos.clone().sub(ah.pos).applyQuaternion(ci).divideScalar(scale).toArray(), quat: ci.clone().multiply(quat).multiply(ah.quat.clone().invert()).multiply(cq).toArray() };
    this.levelBaked.add(this.currentClip()); this.levelingNow = false; this.goal = null;
  }
  /** ready a mirrored clip so it can be played */
  ensureClip(name: string) { if (this.isMirror(name) && !this.actions.has(name)) this.mirrorClip(this.mirrorName(name)); }

  /** the grip in force for a clip: its own settings; a mirrored clip mirrors its source's grip; else the default, else automatic */
  gripFor(clip: string): BotGrip {
    const own = this.gripSet.clips[clip]; if (own) return cloneGrip(own);
    if (this.isMirror(clip)) return this.mirrorGrip(this.gripFor(this.mirrorName(clip)));
    const g = cloneGrip(this.gripSet.all ?? this.auto);
    // slides and dives: the marker rides in the trigger hand alone, the free hand goes where the mocap puts it
    // (down to the turf to take the landing) so the gun never gets slammed into the ground
    if (ONE_HAND_CLIPS.has(this.base(clip))) g.other = { on: false, w: 0 };
    return g;
  }
  /** the same grip on the other side of her body (works with mirrored clips) */
  mirrorGrip(g: BotGrip): BotGrip {
    const S = (n: string) => this.S['mixamorig' + n] ?? new THREE.Matrix4();
    const Mlat = new THREE.Matrix4().makeScale(-1, 1, 1); // the marker's own left/right
    const handS = { R: S('RightHand'), L: S('LeftHand') }, Sc = S('Spine2');
    const mat = (x: PQ) => new THREE.Matrix4().compose(new THREE.Vector3().fromArray(x.pos), new THREE.Quaternion().fromArray(x.quat), new THREE.Vector3(1, 1, 1));
    const pq = (m: THREE.Matrix4): PQ => { const p = new THREE.Vector3(), q = new THREE.Quaternion(); m.decompose(p, q, new THREE.Vector3()); return { pos: p.toArray(), quat: q.toArray() }; };
    const other = (sd: 'R' | 'L') => (sd === 'R' ? 'L' : 'R') as 'R' | 'L';
    const A2 = other(g.anchor);
    const out: BotGrip = cloneGrip(g);
    if (g.hips) out.hips = [-g.hips[0], g.hips[1], g.hips[2]];
    if (g.feet) out.feet = { R: [-g.feet.L[0], g.feet.L[1], g.feet.L[2]], L: [-g.feet.R[0], g.feet.R[1], g.feet.R[2]] };
    out.anchor = A2;
    // marker in the new anchor hand: S^-1 · T · Mlat
    out.gun = pq(handS[A2].clone().invert().multiply(mat(g.gun)).multiply(Mlat));
    for (const sd of ['R', 'L'] as const) {
      const o = other(sd);
      // hand spot on the marker: Mlat · t · S(hand)
      out.target[o] = pq(Mlat.clone().multiply(mat(g.target[sd])).multiply(handS[o]));
      // hand offset from the clip, in chest space: reflect with the chest's mirror
      const d = mat(g.delta[sd]);
      out.delta[o] = pq(Sc.clone().multiply(d).multiply(Sc));
    }
    out.curlR = g.curlL; out.curlL = g.curlR;
    if (g.fingers) out.fingers = { R: { ...g.fingers.L }, L: { ...g.fingers.R } };
    if (g.bones) {
      out.bones = {};
      for (const [n, q] of Object.entries(g.bones)) {
        const c = counterpart(n), Sb = S(c);
        out.bones[c] = toQ(Sb.clone().invert().multiply(RM(new THREE.Quaternion().fromArray(q))).multiply(Sb)).toArray();
      }
    }
    return out;
  }
  autoGrip(): BotGrip { return cloneGrip(this.auto); }
  /** switch to a grip: instant, or eased over a few frames (anchor changes are always instant) */
  setGrip(g: BotGrip, instant = false) {
    if (instant || !this.g || this.g.anchor !== g.anchor) {
      // the marker changes hands in one frame: the pose filter takes the jump and blends both arms across
      if (this.smoothPose && this.g && this.g.anchor !== g.anchor) this.filter.jump = true;
      this.g = cloneGrip(g); this.goal = null; this.syncObjects();
    }
    else this.goal = cloneGrip(g);
  }
  /** pick up saved grip settings (e.g. saved in Bot Setup in another tab) */
  reloadGrips() { this.gripSet = loadGripSet(); this.setGrip(this.gripFor(this.currentClip())); this.applyPackFit(loadPackFit()); }
  /** the pod pack's spring bone (the pods hang off it) */
  get pack() { return this.springs.find((sp) => sp.bone.name === 'spr_Pack') ?? null; }
  private packDefault: PackFit | null = null;
  /** place the pack: rest position/rotation in hips space and size. null = as built */
  applyPackFit(f: PackFit | null) {
    const sp = this.pack; if (!sp) return;
    if (!this.packDefault) this.packDefault = { p: sp.restPos.toArray(), q: sp.rest.toArray(), s: 1 };
    const g = f ?? this.packDefault;
    sp.restPos.fromArray(g.p); sp.rest.fromArray(g.q); sp.bone.scale.setScalar(g.s);
    sp.bone.position.copy(sp.restPos); sp.bone.quaternion.copy(sp.rest);
  }
  packFit(): PackFit { const sp = this.pack!; return { p: sp.restPos.toArray(), q: sp.rest.toArray(), s: sp.bone.scale.x }; }
  /** where the pack sits right now, as built (without its swing) */
  packRestWorld(pos: THREE.Vector3, quat: THREE.Quaternion) {
    const sp = this.pack; if (!sp || !sp.bone.parent) return false;
    const m = new THREE.Matrix4().compose(sp.restPos, sp.rest, new THREE.Vector3(1, 1, 1)).premultiply(sp.bone.parent.matrixWorld);
    m.decompose(pos, quat, new THREE.Vector3()); return true;
  }
  /** drag the pack: put its rest where this world transform is */
  packMoved(pos: THREE.Vector3, quat: THREE.Quaternion) {
    const sp = this.pack; if (!sp || !sp.bone.parent) return;
    sp.bone.parent.updateMatrixWorld(true);
    const inv = sp.bone.parent.matrixWorld.clone().invert();
    const m = new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(1, 1, 1)).premultiply(inv);
    const s = new THREE.Vector3(); m.decompose(sp.restPos, sp.rest, s);
  }
  /** editor: stop easing toward the saved grip so live edits stick */
  hold() { this.goal = null; }
  /** copy of the live grip, for saving */
  gripData(): BotGrip { this.levelBake(); return cloneGrip(this.g); }
  /** live grip -> scene objects (marker parent and placement, hand spots) */
  private syncObjects() {
    const g = this.g, hb = this.hand[g.anchor];
    if (this.gun.parent !== hb) hb.add(this.gun);
    this.gun.position.fromArray(g.gun.pos); this.gun.quaternion.fromArray(g.gun.quat);
    for (const sd of ['R', 'L'] as const) { this.targets[sd].position.fromArray(g.target[sd].pos); this.targets[sd].quaternion.fromArray(g.target[sd].quat); }
  }
  private easeGrip(k: number) {
    const a = this.g, b = this.goal; if (!b) return;
    const lerpPQ = (x: PQ, y: PQ) => {
      const p = new THREE.Vector3().fromArray(x.pos).lerp(new THREE.Vector3().fromArray(y.pos), k);
      const q = new THREE.Quaternion().fromArray(x.quat).slerp(new THREE.Quaternion().fromArray(y.quat), k);
      x.pos = p.toArray(); x.quat = q.toArray();
    };
    lerpPQ(a.gun, b.gun);
    for (const sd of ['R', 'L'] as const) { lerpPQ(a.delta[sd], b.delta[sd]); lerpPQ(a.target[sd], b.target[sd]); }
    a.other = { on: b.other.on, w: a.other.w + ((b.other.on ? b.other.w : 0) - a.other.w) * k };
    if (!b.other.on && a.other.w < 0.01) a.other.on = false;
    a.curlR += (b.curlR - a.curlR) * k; a.curlL += (b.curlL - a.curlL) * k;
    const lv = (x: number[] | undefined, y: number[] | undefined) => { const u = x ?? [0, 0, 0], v = y ?? [0, 0, 0]; return u.map((t, i) => t + (v[i] - t) * k); };
    if (a.hips || b.hips) a.hips = lv(a.hips, b.hips);
    if (a.feet || b.feet) a.feet = { R: lv(a.feet?.R, b.feet?.R), L: lv(a.feet?.L, b.feet?.L) };
    if (a.fingers || b.fingers) {
      a.fingers = a.fingers ?? { R: {}, L: {} };
      for (const sd of ['R', 'L'] as const) {
        const ks = new Set([...Object.keys(a.fingers[sd]), ...Object.keys(b.fingers?.[sd] ?? {})]);
        for (const kk of ks) { const x = a.fingers[sd][kk] ?? [0, 0, 0], y = b.fingers?.[sd]?.[kk] ?? [0, 0, 0]; a.fingers[sd][kk] = x.map((v, i) => v + (y[i] - v) * k); }
      }
    }
    const names = new Set([...Object.keys(a.bones ?? {}), ...Object.keys(b.bones ?? {})]);
    if (names.size) {
      a.bones = a.bones ?? {};
      for (const n of names) {
        const q = new THREE.Quaternion().fromArray(a.bones[n] ?? [0, 0, 0, 1]).slerp(new THREE.Quaternion().fromArray(b.bones?.[n] ?? [0, 0, 0, 1]), k);
        a.bones[n] = q.toArray();
      }
    }
    this.syncObjects();
  }

  // ---- editor helpers: every change keeps the other two things where they are ----
  /** a world matrix of an object */
  private W(o: THREE.Object3D) { o.updateWorldMatrix(true, false); return o.matrixWorld.clone(); }
  /** marker moved by the editor (gizmo already moved it): keep both hand spots where they were */
  markerMoved(spotsWorldBefore: Record<'R' | 'L', THREE.Matrix4>) {
    this.levelBake();
    this.g.gun = { pos: this.gun.position.toArray(), quat: this.gun.quaternion.toArray() };
    const inv = this.W(this.gun).invert();
    for (const sd of ['R', 'L'] as const) {
      const m = inv.clone().multiply(spotsWorldBefore[sd]); const p = new THREE.Vector3(), q = new THREE.Quaternion(); m.decompose(p, q, new THREE.Vector3());
      this.g.target[sd] = { pos: p.toArray(), quat: q.toArray() };
    }
    this.syncObjects(); this.goal = null;
  }
  spotsWorld(): Record<'R' | 'L', THREE.Matrix4> { return { R: this.W(this.targets.R), L: this.W(this.targets.L) }; }
  /** a hand moved by the editor to this world pose; the marker stays where it is */
  handMoved(sd: 'R' | 'L', pos: THREE.Vector3, quat: THREE.Quaternion) {
    this.levelBake();
    const gunWorld = this.W(this.gun);
    if (sd === this.g.anchor) {
      // anchor hand: store the move as an offset from the clip, then re-seat the marker so it doesn't move
      const cq = this.chest.getWorldQuaternion(new THREE.Quaternion()), ci = cq.clone().invert();
      const scale = this.root.children[0].scale.x || 1, ah = this.animHand[sd];
      this.g.delta[sd] = { pos: pos.clone().sub(ah.pos).applyQuaternion(ci).divideScalar(scale).toArray(), quat: ci.clone().multiply(quat).multiply(ah.quat.clone().invert()).multiply(cq).toArray() };
      const hs = new THREE.Vector3(); this.hand[sd].getWorldScale(hs);
      const handW = new THREE.Matrix4().compose(pos, quat, hs);
      const m = handW.invert().multiply(gunWorld); const p = new THREE.Vector3(), q = new THREE.Quaternion(); m.decompose(p, q, new THREE.Vector3());
      this.g.gun = { pos: p.toArray(), quat: q.toArray() };
    } else {
      // the other hand: its spot on the marker
      const m = gunWorld.invert().multiply(new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(1, 1, 1)));
      const p = new THREE.Vector3(), q = new THREE.Quaternion(); m.decompose(p, q, new THREE.Vector3());
      this.g.target[sd] = { pos: p.toArray(), quat: q.toArray() };
    }
    this.syncObjects(); this.goal = null;
  }
  /** hand the marker to the other hand: it seats in that palm (trigger grip), the first hand takes the front grip */
  swapAnchor(sd: 'R' | 'L') {
    this.levelBake();
    if (this.g.anchor === sd) return;
    const other = sd === 'R' ? 'L' : 'R';
    // the marker keeps pointing where it points now; it slides so its grip sits where the new trigger hand is,
    // and that hand turns to take the grip
    const gunW0 = this.W(this.gun), gp0 = new THREE.Vector3(), gq0 = new THREE.Quaternion(); gunW0.decompose(gp0, gq0, new THREE.Vector3());
    const hW0 = this.W(this.hand[sd]), hp = new THREE.Vector3(), hq0 = new THREE.Quaternion(), hs = new THREE.Vector3(); hW0.decompose(hp, hq0, hs);
    this.g.anchor = sd;
    const spot = this.spotFor(sd), sp = new THREE.Vector3(), sq = new THREE.Quaternion(); spot.decompose(sp, sq, new THREE.Vector3());
    const gunPos = hp.clone().sub(sp.clone().applyQuaternion(gq0));
    const handQ = gq0.clone().multiply(sq);
    // the hand's new pose as an offset from its clip pose (chest space)
    const cq = this.chest.getWorldQuaternion(new THREE.Quaternion()), ci = cq.clone().invert();
    const scale = this.root.children[0].scale.x || 1, ah = this.animHand[sd];
    this.g.delta[sd] = { pos: hp.clone().sub(ah.pos).applyQuaternion(ci).divideScalar(scale).toArray(), quat: ci.clone().multiply(handQ).multiply(ah.quat.clone().invert()).multiply(cq).toArray() };
    // marker in that hand's space
    const handW = new THREE.Matrix4().compose(hp, handQ, hs);
    const m = handW.invert().multiply(new THREE.Matrix4().compose(gunPos, gq0, new THREE.Vector3(1, 1, 1)));
    const p = new THREE.Vector3(), q = new THREE.Quaternion(); m.decompose(p, q, new THREE.Vector3());
    this.g.gun = { pos: p.toArray(), quat: q.toArray() };
    // the other hand moves onto the front grip
    const t = new THREE.Vector3(), tq = new THREE.Quaternion(); this.spotFor(other).decompose(t, tq, new THREE.Vector3());
    this.g.target[other] = { pos: t.toArray(), quat: tq.toArray() };
    this.g.delta[other] = I_PQ();
    this.g.other.on = true; if (this.g.other.w < 0.05) this.g.other.w = 1;
    // finger shapes and curls follow their roles
    if (this.g.fingers) this.g.fingers = { R: { ...this.g.fingers.L }, L: { ...this.g.fingers.R } };
    [this.g.curlR, this.g.curlL] = [this.g.curlL, this.g.curlR];
    this.syncObjects(); this.goal = null;
  }
  /** switch which hand holds the marker without anything jumping */
  setAnchor(sd: 'R' | 'L') {
    if (this.g.anchor === sd) return;
    const gunWorld = this.W(this.gun), other = sd === 'R' ? 'L' : 'R';
    const hW = this.W(this.hand[sd]), oW = this.W(this.hand[other]);
    const m = hW.clone().invert().multiply(gunWorld); const p = new THREE.Vector3(), q = new THREE.Quaternion(); m.decompose(p, q, new THREE.Vector3());
    this.g.anchor = sd; this.g.gun = { pos: p.toArray(), quat: q.toArray() };
    // the new anchor hand stays where it is now (as an offset from its clip pose), so nothing moves
    {
      const cq = this.chest.getWorldQuaternion(new THREE.Quaternion()), ci = cq.clone().invert();
      const scale = this.root.children[0].scale.x || 1, ah = this.animHand[sd];
      const hp = new THREE.Vector3(), hq = new THREE.Quaternion(); hW.decompose(hp, hq, new THREE.Vector3());
      this.g.delta[sd] = { pos: hp.clone().sub(ah.pos).applyQuaternion(ci).divideScalar(scale).toArray(), quat: ci.clone().multiply(hq).multiply(ah.quat.clone().invert()).multiply(cq).toArray() };
    }
    // the hand that was holding it now reaches for where it was
    const t = gunWorld.clone().invert().multiply(oW); const tp = new THREE.Vector3(), tq = new THREE.Quaternion(); t.decompose(tp, tq, new THREE.Vector3());
    this.g.target[other] = { pos: tp.toArray(), quat: tq.toArray() };
    this.g.delta[other] = I_PQ();
    this.syncObjects(); this.goal = null;
  }
  /** editor: rotate a body bone to this world rotation (stored as an offset from the clip) */
  boneRotated(name: string, worldQuat: THREE.Quaternion) {
    this.levelBake();
    const bn = this.poseBones[name]; let base = this.clipLocal[name]; if (!bn || !base) return;
    // a foot keeps the clip's world rotation when the leg bends to reach it, so its offset is measured from that, not from the clip's local rotation
    const fs = name === 'RightFoot' ? 'R' : name === 'LeftFoot' ? 'L' : null;
    if (fs) base = bn.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(this.animFoot[fs].quat);
    const local = bn.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(worldQuat);
    this.g.bones = this.g.bones ?? {};
    this.g.bones[name] = base.clone().invert().multiply(local).toArray();
    this.goal = null;
  }
  /** editor: hips dragged to this world position (stored as an offset from the clip, in her space) */
  hipsMoved(w: THREE.Vector3) {
    this.levelBake();
    const iq = this.root.getWorldQuaternion(new THREE.Quaternion()).invert();
    this.g.hips = w.clone().sub(this.animHips).applyQuaternion(iq).toArray(); this.goal = null;
  }
  footMoved(sd: 'R' | 'L', w: THREE.Vector3) {
    this.levelBake();
    const iq = this.root.getWorldQuaternion(new THREE.Quaternion()).invert();
    this.g.feet = this.g.feet ?? { R: [0, 0, 0], L: [0, 0, 0] };
    this.g.feet[sd] = w.clone().sub(this.animFoot[sd].pos).applyQuaternion(iq).toArray(); this.goal = null;
  }
  resetLegs() { delete this.g.hips; delete this.g.feet; this.goal = null; }
  /** where the hips / a foot are now (world) */
  hipsWorld(out: THREE.Vector3) { return this.poseBones['Hips']?.getWorldPosition(out) ?? out; }
  footWorld(sd: 'R' | 'L', out: THREE.Vector3) { return this.poseBones[(sd === 'R' ? 'Right' : 'Left') + 'Foot']?.getWorldPosition(out) ?? out; }
  /**
   * Drag the marker and the body follows: from the pose when the drag started (`start`), the marker
   * has moved to `target` (world). The hips take part of the move (down = knees bend, feet stay planted),
   * the torso bends toward it, and the arms do the rest so the marker lands exactly there.
   */
  dragPose(start: BotGrip, gunStart: THREE.Matrix4, target: THREE.Matrix4, share = { hips: 1, torso: 1 }) {
    const g = cloneGrip(start);
    const p0 = new THREE.Vector3(), p1 = new THREE.Vector3(), q1 = new THREE.Quaternion(), sc = new THREE.Vector3();
    gunStart.decompose(p0, new THREE.Quaternion(), sc); target.decompose(p1, q1, sc);
    const rq = this.root.getWorldQuaternion(new THREE.Quaternion());
    const D = p1.clone().sub(p0).applyQuaternion(rq.clone().invert()); // her space, metres
    const h = new THREE.Vector3().fromArray(start.hips ?? [0, 0, 0]);
    const dh = new THREE.Vector3(D.x * 0.35, D.y < 0 ? D.y * 0.8 : D.y * 0.3, D.z * 0.25).multiplyScalar(share.hips);
    h.add(dh); h.y = Math.max(-0.5, Math.min(0.12, h.y));
    g.hips = h.toArray();
    // torso: bend toward what the hips didn't cover (forward/back and side to side)
    const rest = D.clone().sub(dh), torso = 0.45;
    const fwdA = Math.atan2(rest.z, torso) * 0.7 * share.torso, sideA = Math.atan2(rest.x, torso) * 0.7 * share.torso;
    const qw = new THREE.Quaternion().setFromEuler(new THREE.Euler(fwdA, 0, -sideA, 'XYZ'));
    const qWorld = rq.clone().multiply(qw).multiply(rq.clone().invert());
    g.bones = { ...(start.bones ?? {}) };
    for (const [n, w] of [['Spine', 0.3], ['Spine1', 0.35], ['Spine2', 0.35]] as const) {
      const bn = this.poseBones[n]; if (!bn) continue;
      const part = new THREE.Quaternion().slerp(qWorld, w);
      const bw = bn.getWorldQuaternion(new THREE.Quaternion());
      const local = bw.clone().invert().multiply(part).multiply(bw);
      const o = new THREE.Quaternion().fromArray(start.bones?.[n] ?? [0, 0, 0, 1]).multiply(local);
      g.bones[n] = o.toArray();
    }
    this.g = g; this.goal = null;
    // settle the body, then put the anchor hand where the marker must be
    this.update(0, 0, 0);
    const A = g.anchor, gunLocal = this.W(this.gun).premultiply(this.W(this.hand[A]).invert());
    const handW = target.clone().multiply(gunLocal.invert());
    const hp = new THREE.Vector3(), hq = new THREE.Quaternion(); handW.decompose(hp, hq, new THREE.Vector3());
    const cq = this.chest.getWorldQuaternion(new THREE.Quaternion()), ci = cq.clone().invert();
    const scale = this.root.children[0].scale.x || 1, ah = this.animHand[A];
    this.g.delta[A] = { pos: hp.clone().sub(ah.pos).applyQuaternion(ci).divideScalar(scale).toArray(), quat: ci.clone().multiply(hq).multiply(ah.quat.clone().invert()).multiply(cq).toArray() };
    this.syncObjects(); this.goal = null;
    this.update(0, 0, 0);
  }
  resetBone(name: string | null) { if (!this.g.bones) return; if (name) delete this.g.bones[name]; else this.g.bones = {}; this.goal = null; }
  /** the hand anchor points: saved ones, else the automatic grip's */
  handAnchors(): { trigger: PQ; support: PQ; fingers?: { trigger: Record<string, number[]>; support: Record<string, number[]> }; curl?: { trigger: number; support: number } } {
    try { const s = localStorage.getItem(BOT_HAND_ANCHORS_KEY); if (s) return JSON.parse(s); } catch { /* storage unavailable */ }
    return { trigger: this.auto.target.R, support: this.auto.target.L };
  }
  /** a hand's anchor point on the marker for the current anchor (a left-hand anchor uses the mirrored points) */
  private spotFor(sd: 'R' | 'L'): THREE.Matrix4 {
    const ha = this.handAnchors(), role = sd === this.g.anchor ? ha.trigger : ha.support;
    const m = new THREE.Matrix4().compose(new THREE.Vector3().fromArray(role.pos), new THREE.Quaternion().fromArray(role.quat), new THREE.Vector3(1, 1, 1));
    if (sd === 'R') return m;
    // right-handed points -> left hand: Mlat · t · S(LeftHand)
    const Mlat = new THREE.Matrix4().makeScale(-1, 1, 1);
    return Mlat.clone().multiply(m).multiply(this.S['mixamorigLeftHand'] ?? new THREE.Matrix4());
  }
  /** snap both hands onto their anchor points on the marker; the marker stays where it is */
  formHands() {
    this.levelBake();
    const G = this.W(this.gun);
    const A = this.g.anchor, O = A === 'R' ? 'L' : 'R';
    const hw = G.clone().multiply(this.spotFor(A)), p = new THREE.Vector3(), q = new THREE.Quaternion(); hw.decompose(p, q, new THREE.Vector3());
    this.handMoved(A, p, q);
    const t = new THREE.Vector3(), tq = new THREE.Quaternion(); this.spotFor(O).decompose(t, tq, new THREE.Vector3());
    this.g.target[O] = { pos: t.toArray(), quat: tq.toArray() };
    this.g.other.on = true; if (this.g.other.w < 0.05) this.g.other.w = 1;
    // the default hand shape that goes with the anchor points
    const ha = this.handAnchors();
    if (ha.fingers) this.g.fingers = A === 'R' ? { R: { ...ha.fingers.trigger }, L: { ...ha.fingers.support } } : { L: { ...ha.fingers.trigger }, R: { ...ha.fingers.support } };
    if (ha.curl) { if (A === 'R') { this.g.curlR = ha.curl.trigger; this.g.curlL = ha.curl.support; } else { this.g.curlL = ha.curl.trigger; this.g.curlR = ha.curl.support; } }
    this.syncObjects(); this.goal = null;
  }
  /** save where the hands sit on the marker now as the anchor points FORM HANDS uses */
  saveHandAnchors() {
    const G = this.W(this.gun).invert();
    const A = this.g.anchor, O = A === 'R' ? 'L' : 'R';
    const rel = (sd: 'R' | 'L') => {
      const m = G.clone().multiply(this.W(this.hand[sd]));
      const p = new THREE.Vector3(), q = new THREE.Quaternion(); m.decompose(p, q, new THREE.Vector3());
      let r = new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1));
      // store in right-handed form: a left hand's point goes back through the mirror
      if (sd === 'L') r = new THREE.Matrix4().makeScale(-1, 1, 1).multiply(r).multiply((this.S['mixamorigLeftHand'] ?? new THREE.Matrix4()).clone().invert());
      r.decompose(p, q, new THREE.Vector3());
      return { pos: p.toArray(), quat: q.toArray() };
    };
    const f = this.g.fingers ?? { R: {}, L: {} };
    const curl = { trigger: A === 'R' ? this.g.curlR : this.g.curlL, support: A === 'R' ? this.g.curlL : this.g.curlR };
    try { localStorage.setItem(BOT_HAND_ANCHORS_KEY, JSON.stringify({ trigger: rel(A), support: rel(O), fingers: { trigger: { ...f[A] }, support: { ...f[O] } }, curl })); } catch { /* ignore */ }
  }
  /** put the non-anchor hand back on the marker's grip */
  snapOther() { this.levelBake(); const o = this.g.anchor === 'R' ? 'L' : 'R'; const t = new THREE.Vector3(), q = new THREE.Quaternion(); this.spotFor(o).decompose(t, q, new THREE.Vector3()); this.g.target[o] = { pos: t.toArray(), quat: q.toArray() }; this.syncObjects(); this.goal = null; }
  resetHand(sd: 'R' | 'L') {
    this.levelBake(); this.g.delta[sd] = I_PQ(); this.syncObjects(); this.goal = null; }

  /** A clip played on the other side: left and right bones swap and the body reflects across its middle. */
  private mirrorClip(name: string): THREE.AnimationClip | null {
    const src = this.clips.get(name); if (!src) return null;
    const tracks: THREE.KeyframeTrack[] = [];
    const I = new THREE.Matrix4();
    // bones the clip doesn't key hold their rest pose: give them a constant track so the mirror covers every bone
    const keyed = new Set(src.tracks.filter((t) => t.name.endsWith('.quaternion')).map((t) => t.name.slice(0, -'.quaternion'.length)));
    const all = [...src.tracks];
    for (const [n, q] of Object.entries(this.restLocal)) if (!keyed.has(n) && !/^spr_/.test(n)) all.push(new THREE.QuaternionKeyframeTrack(n + '.quaternion', [0], [q.x, q.y, q.z, q.w]));
    for (const t of all) {
      const dot = t.name.lastIndexOf('.'); const bone = t.name.slice(0, dot), prop = t.name.slice(dot + 1);
      const dst = counterpart(bone);
      if (prop === 'quaternion') {
        // destination local = S(parent of dst)^-1 · source local · S(dst)
        const Sc = this.S[dst] ?? I, Sp = this.S[this.boneParent[dst]] ?? I, Spi = Sp.clone().invert();
        const v = t.values.slice() as Float32Array, q = new THREE.Quaternion();
        for (let i = 0; i < v.length; i += 4) {
          q.set(v[i], v[i + 1], v[i + 2], v[i + 3]);
          const out = toQ(Spi.clone().multiply(RM(q)).multiply(Sc));
          v[i] = out.x; v[i + 1] = out.y; v[i + 2] = out.z; v[i + 3] = out.w;
        }
        tracks.push(new THREE.QuaternionKeyframeTrack(dst + '.quaternion', t.times, v));
      } else if (prop === 'position') {
        // offsets live in the parent's frame: reflect them with the parent's mirror (S^-1 of the parent)
        const Sp = this.S[this.boneParent[dst]] ?? I, Spi = Sp.clone().invert();
        const v = t.values.slice() as Float32Array, p = new THREE.Vector3();
        for (let i = 0; i < v.length; i += 3) { p.set(v[i], v[i + 1], v[i + 2]).applyMatrix4(Spi); v[i] = p.x; v[i + 1] = p.y; v[i + 2] = p.z; }
        tracks.push(new THREE.VectorKeyframeTrack(dst + '.position', t.times, v));
      } else if (prop === 'scale') {
        tracks.push(new THREE.VectorKeyframeTrack(dst + '.scale', t.times, t.values.slice()));
      }
    }
    const c = new THREE.AnimationClip(name + MIRROR_SUFFIX, src.duration, tracks);
    this.clips.set(c.name, c); this.actions.set(c.name, this.mixer.clipAction(c));
    return c;
  }
  isMirror(name: string) { return name.endsWith(MIRROR_SUFFIX); }
  mirrorName(name: string) { return this.isMirror(name) ? name.slice(0, -MIRROR_SUFFIX.length) : name + MIRROR_SUFFIX; }
  play(name: string, fade = 0.2, speed = 1, once = false) {
    if (this.isMirror(name) && !this.actions.has(name)) this.mirrorClip(this.mirrorName(name));
    const a = this.actions.get(name); if (!a) return;
    a.timeScale = speed;
    if (once) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
    if (a === this.cur) return;
    a.reset().setEffectiveWeight(1).play();
    a.time = this.trimOf(name)[0];
    if (this.cur) this.cur.crossFadeTo(a, fade, false);
    this.cur = a;
  }

  /** saved poses, and whether they show (the editor hides them while you edit, so you see your edits) */
  poses: PoseBook = loadPoses();
  posesLive = true;
  private allBones: THREE.Bone[] | null = null;
  private bonesList() {
    if (!this.allBones) { this.allBones = []; this.root.traverse((o) => { const b = o as THREE.Bone; if (b.isBone && !/^spr_/.test(b.name)) this.allBones!.push(b); }); }
    return this.allBones;
  }
  /** her whole body as it is on screen now (every edit included) */
  capturePose(name: string): SavedPose {
    const bones: Record<string, number[]> = {};
    for (const b of this.bonesList()) bones[b.name] = b.quaternion.toArray();
    const h = this.poseBones['Hips'];
    return { name, bones, hips: h ? h.position.toArray() : undefined };
  }
  /** how much of the start / end pose shows at a clip time */
  poseWeights(clip: string, t: number): [number, number] {
    const sl = this.poses.clips[this.base(clip)]; if (!sl || (!sl.start && !sl.end)) return [0, 0];
    const [a, b] = this.trimOf(clip), bl = Math.max(0.02, Math.min(sl.blend ?? 0.3, (b - a) / 2));
    const sm = (x: number) => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
    return [sl.start && this.poses.lib[sl.start] ? 1 - sm((t - a) / bl) : 0, sl.end && this.poses.lib[sl.end] ? sm((t - (b - bl)) / bl) : 0];
  }
  /** posture for the whole time a clip plays (Easy mode): bones are eased toward it, and eased back to the clip when she moves on */
  private easeQ = new Map<THREE.Bone, THREE.Quaternion>();
  private easeHips: THREE.Vector3 | null = null;
  private applyHold(dt: number) {
    if (!this.cur) return;
    const book = this.poses; let any = false; for (const sl of Object.values(book.clips)) if (sl.hold) { any = true; break; }
    if (!any && !this.easeQ.size) return;
    const c = this.currentClip(), sl = book.clips[this.base(c)], id = sl?.hold, P0 = id ? book.lib[id] : undefined;
    const P = P0 ? (this.isMirror(c) ? this.mirroredPose(id!, P0) : P0) : null;
    const blend = Math.max(0.05, sl?.blend ?? 0.3), a = dt > 0 ? 1 - Math.exp(-dt * (4 / blend)) : 1;
    let moving = false;
    for (const b of this.bonesList()) {
      const tv = P?.bones[b.name], tq = tv ? new THREE.Quaternion().fromArray(tv) : b.quaternion;
      let e = this.easeQ.get(b);
      if (!e) { e = tq.clone(); this.easeQ.set(b, e); } else e.slerp(tq, a);
      if (1 - Math.abs(e.dot(b.quaternion)) > 1e-6) { this.touch(b); b.quaternion.copy(e); moving = true; }
    }
    const hips = this.poseBones['Hips'];
    if (hips) {
      const tp = P?.hips ? new THREE.Vector3().fromArray(P.hips) : hips.position.clone();
      if (!this.easeHips) this.easeHips = tp.clone(); else this.easeHips.lerp(tp, a);
      if (this.easeHips.distanceToSquared(hips.position) > 1e-10) { if (!this.hipsPrev) this.hipsPrev = hips.position.clone(); hips.position.copy(this.easeHips); moving = true; }
    }
    if (moving) this.root.updateMatrixWorld(true);
  }
  /** Easy mode: store her current posture as the held pose of the clip she is playing (edits made on top are baked in) */
  holdCurrent(name: string) {
    const c = this.base(this.currentClip()), id = 'hold#' + c;
    this.poses.lib[id] = this.capturePose(name);
    this.poses.clips[c] = { ...(this.poses.clips[c] ?? {}), hold: id };
    this.g.bones = {}; delete this.g.hips; delete this.g.feet; this.goal = null;
    this.easeQ.clear(); this.easeHips = null;
    return c;
  }
  clearHold(clip: string) { const sl = this.poses.clips[this.base(clip)]; if (sl) delete sl.hold; delete this.poses.lib['hold#' + this.base(clip)]; this.easeQ.clear(); this.easeHips = null; }
  private mirPoses = new Map<string, { src: SavedPose; out: SavedPose }>();
  /** a saved pose reflected to the other side (for the mirrored clips she plays when peeking to her left) */
  private mirroredPose(id: string, P: SavedPose): SavedPose {
    const hit = this.mirPoses.get(id); if (hit && hit.src === P) return hit.out;
    const I = new THREE.Matrix4(), bones: Record<string, number[]> = {}, q = new THREE.Quaternion();
    for (const [n, v] of Object.entries(P.bones)) {
      const dst = counterpart(n), Sc = this.S[dst] ?? I, Spi = (this.S[this.boneParent[dst]] ?? I).clone().invert();
      q.fromArray(v); bones[dst] = toQ(Spi.clone().multiply(RM(q)).multiply(Sc)).toArray();
    }
    let hips = P.hips;
    if (hips) { const Spi = (this.S[this.boneParent[this.poseBones['Hips']?.name ?? ''] ?? ''] ?? I).clone().invert(); hips = new THREE.Vector3().fromArray(hips).applyMatrix4(Spi).toArray(); }
    const out = { name: P.name, bones, hips }; this.mirPoses.set(id, { src: P, out }); return out;
  }
  private applyPoses() {
    const c = this.currentClip(); if (!this.cur) return;
    const sl = this.poses.clips[this.base(c)]; if (!sl) return;
    const [ws, we] = this.poseWeights(c, this.cur.time);
    const mir = this.isMirror(c);
    const q = new THREE.Quaternion(), hips = this.poseBones['Hips'];
    for (const [id, w] of [[sl.start, ws], [sl.end, we]] as const) {
      if (!id || w < 1e-3) continue;
      const P0 = this.poses.lib[id]; if (!P0) continue;
      const P = mir ? this.mirroredPose(id, P0) : P0;
      for (const b of this.bonesList()) { const v = P.bones[b.name]; if (!v) continue; this.touch(b); b.quaternion.slerp(q.fromArray(v), w); }
      if (hips && P.hips) { if (!this.hipsPrev) this.hipsPrev = hips.position.clone(); hips.position.lerp(new THREE.Vector3().fromArray(P.hips), w); }
    }
    this.root.updateMatrixWorld(true);
  }

  /** lean: -1..1 in world terms along `side` (unit, horizontal): tilt the upper body out past the edge */
  /** bones changed after the mixer this frame, with their clip values, so the next frame starts clean
   *  (clips that don't key a bone leave our changes in place, and they would pile up) */
  private touched = new Map<THREE.Object3D, THREE.Quaternion>();
  private touch(b: THREE.Object3D) { if (!this.touched.has(b)) this.touched.set(b, b.quaternion.clone()); }
  update(dt: number, flinch: number, flash: number, lean = 0, side?: THREE.Vector3) {
    for (const [b, q] of this.touched) b.quaternion.copy(q);
    this.touched.clear();
    if (this.hipsPrev) { this.poseBones['Hips']?.position.copy(this.hipsPrev); this.hipsPrev = null; }
    const wasT = this.cur?.time ?? 0, wasA = this.cur;
    this.mixer.update(dt);
    if (this.cur && this.trimHold) {
      const [t0, t1] = this.trimOf(this.currentClip());
      if (t1 - t0 > 0.02 && this.cur.time > t1) {
        if (this.cur.loop === THREE.LoopOnce) { this.cur.time = t1; this.mixer.update(0); }
        else { this.cur.time = t0 + ((this.cur.time - t1) % (t1 - t0)); this.mixer.update(0); }
      } else if (this.cur.time < t0) { this.cur.time = t0; this.mixer.update(0); }
    }
    // a looping clip that just wrapped round: its last and first frames rarely match exactly; the pose filter takes the seam out
    if (this.smoothPose && dt > 0 && this.cur && this.cur === wasA && this.cur.time < wasT - 1e-4 && this.cur.loop !== THREE.LoopOnce) this.filter.jump = true;
    this.applyHold(dt);
    // where the clip puts the hips and feet, before any offsets
    this.root.updateMatrixWorld(true);
    const hipsB = this.poseBones['Hips'];
    if (hipsB) hipsB.getWorldPosition(this.animHips);
    for (const sd of ['R', 'L'] as const) { const f = this.poseBones[(sd === 'R' ? 'Right' : 'Left') + 'Foot']; if (f) { f.getWorldPosition(this.animFoot[sd].pos); f.getWorldQuaternion(this.animFoot[sd].quat); } }
    if (side && Math.abs(lean) > 0.001) {
      const up = new THREE.Vector3(0, 1, 0), axis = new THREE.Vector3().crossVectors(up, side).normalize();
      // spread the tilt over the spine; neck counters a little so the head stays level-ish
      const share = [0.35, 0.35, 0.3, -0.25];
      this.root.updateMatrixWorld(true);
      this.spines.forEach((b, i) => {
        this.touch(b);
        const qw = new THREE.Quaternion().setFromAxisAngle(axis, lean * 0.8 * share[i]);
        const bw = b.getWorldQuaternion(new THREE.Quaternion());
        const pw = b.parent!.getWorldQuaternion(new THREE.Quaternion()).invert();
        b.quaternion.copy(pw.multiply(qw.multiply(bw)));
        b.updateMatrixWorld(true);
      });
    }
    this.root.updateMatrixWorld(true);
    // grip for this clip (eased)
    if (this.currentClip() !== this.gripClip) { this.gripClip = this.currentClip(); this.setGrip(this.gripFor(this.gripClip)); }
    this.easeGrip(dt > 0 ? Math.min(1, dt * 10) : 1);
    const g = this.g, A = g.anchor, O = A === 'R' ? 'L' : 'R';
    // hips moved off the clip (lower = deeper knee bend); feet stay put, legs bend to reach
    const rootQ = this.root.getWorldQuaternion(new THREE.Quaternion());
    const hasLegs = !!(g.hips && g.hips.some((v) => Math.abs(v) > 1e-4)) || !!(g.feet && [...g.feet.R, ...g.feet.L].some((v) => Math.abs(v) > 1e-4)) || this.hipDrop > 1e-3 || this.footSpread.L > 1e-3 || this.footSpread.R > 1e-3 || Math.abs(this.footShift) > 1e-3;
    if (hasLegs && hipsB && hipsB.parent) {
      if (g.hips || this.hipDrop > 1e-3) {
        const hv = g.hips ? [...g.hips] : [0, 0, 0]; hv[1] -= this.hipDrop;
        const w = this.animHips.clone().add(new THREE.Vector3().fromArray(hv).applyQuaternion(rootQ));
        hipsB.parent.updateMatrixWorld(true);
        this.hipsPrev = hipsB.position.clone();
        hipsB.position.copy(hipsB.parent.worldToLocal(w)); hipsB.updateMatrixWorld(true);
      }
    }
    // body pose offsets on top of the clip (parents first, so the order in POSE_BONES is root-ward last: apply in reverse)
    for (const n of [...POSE_BONES].reverse()) {
      const bn = this.poseBones[n]; if (!bn) continue;
      this.clipLocal[n] = bn.quaternion.clone();
      const o = g.bones?.[n]; if (!o) continue;
      this.touch(bn); bn.quaternion.multiply(new THREE.Quaternion().fromArray(o));
    }
    this.root.updateMatrixWorld(true);
    if (hasLegs) {
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(rootQ);
      for (const sd of ['R', 'L'] as const) {
        const S = sd === 'R' ? 'Right' : 'Left';
        const u = this.poseBones[S + 'UpLeg'], k = this.poseBones[S + 'Leg'], f = this.poseBones[S + 'Foot'];
        if (!u || !k || !f) continue;
        const off = g.feet?.[sd]; const P = this.animFoot[sd].pos.clone();
        if (off) P.add(new THREE.Vector3().fromArray(off).applyQuaternion(rootQ));
        P.add(new THREE.Vector3((sd === 'L' ? this.footSpread.L : -this.footSpread.R) + this.footShift, 0, 0).applyQuaternion(rootQ));
        this.touch(u); this.touch(k); this.touch(f);
        // knee points the way it does in the clip (forward-ish)
        const knee = k.getWorldPosition(new THREE.Vector3()).addScaledVector(fwd, 0.4);
        reach(u, k, f, P, knee, 1);
        // the foot keeps the clip's world rotation (flat on the floor) however the leg bent to get there, plus any rotation you set on it
        f.quaternion.copy(f.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(this.animFoot[sd].quat));
        const fo = g.bones?.[S + 'Foot']; if (fo) f.quaternion.multiply(new THREE.Quaternion().fromArray(fo));
        f.updateMatrixWorld(true);
      }
    }
    const sideW = new THREE.Vector3(1, 0, 0).transformDirection(this.root.matrixWorld); // her left
    const cq = this.chest.getWorldQuaternion(new THREE.Quaternion());
    const scale = this.root.children[0].scale.x || 1;
    const arm = (sd: 'R' | 'L') => { const S = sd === 'R' ? 'Right' : 'Left'; return [this.arm[S + 'Arm'], this.arm[S + 'ForeArm'], this.arm[S + 'Hand']] as const; };
    const poleFor = (sd: 'R' | 'L') => arm(sd)[1].getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, -0.35, 0)).addScaledVector(sideW, sd === 'R' ? -0.25 : 0.25);
    const drive = (sd: 'R' | 'L', P: THREE.Vector3, Q: THREE.Quaternion, w: number) => {
      const [u, f, hnd] = arm(sd); this.touch(u); this.touch(f); this.touch(hnd);
      reach(u, f, hnd, P, poleFor(sd), w);
      const cur = hnd.getWorldQuaternion(new THREE.Quaternion()).slerp(Q, w);
      hnd.quaternion.copy(hnd.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(cur)); hnd.updateMatrixWorld(true);
    };
    for (const sd of ['R', 'L'] as const) { this.hand[sd].getWorldPosition(this.animHand[sd].pos); this.hand[sd].getWorldQuaternion(this.animHand[sd].quat); }
    // 1) the anchor hand: the clip's pose moved by its offset (the marker rides in it)
    {
      const d = g.delta[A], dp = new THREE.Vector3().fromArray(d.pos), dq = new THREE.Quaternion().fromArray(d.quat);
      if (dp.lengthSq() > 1e-10 || Math.abs(dq.w) < 0.99999) {
        const P = this.animHand[A].pos.clone().add(dp.multiplyScalar(scale).applyQuaternion(cq));
        const Q = cq.clone().multiply(dq).multiply(cq.clone().invert()).multiply(this.animHand[A].quat);
        drive(A, P, Q, 1);
      }
    }
    // 1b) two-handed clips you haven't set up yet: marker level, pointing out at the horizon ahead of her
    //     (her trigger hand turns to hold it there, grip where it is; the other hand follows the front grip)
    this.levelingNow = this.shouldLevel();
    if (this.levelingNow) {
      this.gun.updateMatrixWorld(true);
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(rootQ).setY(0).normalize();
      const up = new THREE.Vector3(0, 1, 0), right = new THREE.Vector3().crossVectors(up, fwd).normalize();
      const qDes = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, fwd));
      const gripW = this.gripPts[A].clone().applyMatrix4(this.gun.matrixWorld);
      const gunW = new THREE.Matrix4().compose(gripW.clone().sub(this.gripPts[A].clone().applyQuaternion(qDes)), qDes, new THREE.Vector3(1, 1, 1));
      const handW = gunW.multiply(this.gun.matrix.clone().invert());
      const hp = new THREE.Vector3(), hq = new THREE.Quaternion(); handW.decompose(hp, hq, new THREE.Vector3());
      drive(A, hp, hq, 1);
    }
    // 1b') slides and dives: the marker in one hand, muzzle to the sky and the hopper clear of the turf
    //      (eased in and out so the gun swings up off the run and back down onto the opponent after)
    const oneHand = ONE_HAND_CLIPS.has(this.base(this.currentClip())) && !this.gripSet.clips[this.base(this.currentClip())];
    this.oneW += ((oneHand ? 1 : 0) - this.oneW) * (dt > 0 ? Math.min(1, dt * 10) : 1);
    if (this.oneW > 0.01) {
      this.gun.updateMatrixWorld(true);
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(rootQ).setY(0).normalize();
      const up = new THREE.Vector3(0, 1, 0), right = new THREE.Vector3().crossVectors(up, fwd).normalize();
      const D = fwd.clone().multiplyScalar(0.35).addScaledVector(up, 0.94).normalize();
      const qDes = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, new THREE.Vector3().crossVectors(D, right), D));
      const gripW = this.gripPts[A].clone().applyMatrix4(this.gun.matrixWorld);
      const gunW = new THREE.Matrix4().compose(gripW.clone().sub(this.gripPts[A].clone().applyQuaternion(qDes)), qDes, new THREE.Vector3(1, 1, 1));
      const handW = gunW.multiply(this.gun.matrix.clone().invert());
      const hp = new THREE.Vector3(), hq = new THREE.Quaternion(); handW.decompose(hp, hq, new THREE.Vector3());
      drive(A, hp, hq, this.oneW);
    }
    // 1c) aiming: turn the trigger hand (about the grip) so the barrel points at the target, up to 30°
    //     the aim point swings onto the target (critically damped) and the aim fades in and out, so the gun never snaps
    if (this.aimAt) {
      // nothing to swing from (aim was off, or no time passed): start on the target
      if (!this.aimS || dt <= 0 || this.aimW < 0.01) { this.aimS = this.aimAt.clone(); this.aimV.set(0, 0, 0); }
      else {
        const y = hlDamp(this.aimHalflife), e = Math.exp(-y * dt);
        const x = this.aimS.clone().sub(this.aimAt), j1 = this.aimV.clone().addScaledVector(x, y);
        this.aimS.copy(this.aimAt).add(x.add(j1.clone().multiplyScalar(dt)).multiplyScalar(e));
        this.aimV.sub(j1.multiplyScalar(y * dt)).multiplyScalar(e);
      }
    }
    const aimWant = this.aimAt ? Math.max(0, Math.min(1, (0.6 - this.oneW) / 0.2)) : 0;
    this.aimW += (aimWant - this.aimW) * (dt > 0 ? 1 - Math.exp(-dt / (this.smoothPose ? 0.08 : 1e-4)) : 1);
    if (this.aimS && this.aimW > 0.01) {
      this.gun.updateMatrixWorld(true);
      const d = new THREE.Vector3(0, 0, 1).transformDirection(this.gun.matrixWorld), m = this.gun.localToWorld(new THREE.Vector3(0, 0.1, 0.32));
      const t = (this.smoothPose ? this.aimS : this.aimAt ?? this.aimS).clone().sub(m).normalize(), ang = d.angleTo(t) * this.aimW;
      if (ang > 0.002) {
        const q = new THREE.Quaternion().setFromUnitVectors(d, t); if (this.aimW < 1) q.slerp(new THREE.Quaternion(), 1 - this.aimW);
        // past 30° the hand stops turning, softly (no hard edge for the gun to bump into)
        if (ang > 0.4) q.slerp(new THREE.Quaternion(), 1 - (0.4 + 0.12 * Math.tanh((ang - 0.4) / 0.12)) / ang);
        const hand = this.hand[A], hp = hand.getWorldPosition(new THREE.Vector3()), hq = hand.getWorldQuaternion(new THREE.Quaternion());
        const gp = this.gripPts[A].clone().applyMatrix4(this.gun.matrixWorld);
        drive(A, gp.clone().add(hp.sub(gp).applyQuaternion(q)), q.multiply(hq), 1);
      }
    }
    // 2) the other hand onto its spot on the marker (or left to the clip)
    this.raiseW += ((this.raise ? 1 : 0) - this.raiseW) * (dt > 0 ? Math.min(1, dt * 6) : 1);
    if (g.other.on && g.other.w > 0.001 && this.raiseW < 0.99) {
      const t = this.targets[O];
      drive(O, t.getWorldPosition(new THREE.Vector3()), t.getWorldQuaternion(new THREE.Quaternion()), g.other.w * (1 - this.raiseW));
    }
    // hit: the front-grip hand goes up, open, above the head (the marker stays in the other hand)
    if (this.raiseW > 0.01) {
      const head = this.poseBones['Head'], hnd = this.hand[O];
      if (head) {
        const up = new THREE.Vector3(0, 1, 0), hp = head.getWorldPosition(new THREE.Vector3());
        const fwdW = new THREE.Vector3(0, 0, 1).transformDirection(this.root.matrixWorld);
        const P = hp.addScaledVector(up, 0.3).addScaledVector(sideW, O === 'L' ? 0.2 : -0.2).addScaledVector(fwdW, 0.04);
        const [u, f] = arm(O); this.touch(u); this.touch(f); this.touch(hnd);
        reach(u, f, hnd, P, f.getWorldPosition(new THREE.Vector3()).addScaledVector(sideW, O === 'L' ? 0.4 : -0.4), this.raiseW);
        const mid = (O === 'L' ? this.fingersL : this.fingersR).find((b) => /Middle1$/.test(b.name));
        if (mid) aimBone(hnd, mid.getWorldPosition(new THREE.Vector3()), hnd.getWorldPosition(new THREE.Vector3()).addScaledVector(up, 0.1), this.raiseW);
        // open hand: undo the curl on that side
        for (const fb of O === 'L' ? this.fingersL : this.fingersR) this.touch(fb);
      }
    }
    // wrap the fingers round the grips
    const curlE = new THREE.Euler();
    // finger offsets are defined the right-hand way; the left hand gets them through the bone mirror,
    // so a mirrored grip's fingers match the other side exactly
    const fingerOffset = (f: THREE.Bone, q: THREE.Quaternion) => {
      if (/LeftHand/.test(f.name)) { const Sm = this.S[f.name]; if (Sm) q = toQ(Sm.clone().invert().multiply(RM(q)).multiply(Sm)); }
      this.touch(f); f.quaternion.multiply(q);
    };
    const D = THREE.MathUtils.degToRad;
    for (const [sd, list] of [['R', this.fingersR], ['L', this.fingersL]] as const) {
      const fs = g.fingers?.[sd]; if (!fs) continue;
      for (const f of list) {
        const v = fs[f.name.replace(/^mixamorig(Left|Right)Hand/, '')]; if (!v) continue;
        fingerOffset(f, new THREE.Quaternion().setFromEuler(curlE.set(D(v[1]), D(v[2]), D(v[0]))));
      }
    }
    const openO = 1 - this.raiseW;
    for (const [list, amt0] of [[this.fingersR, g.curlR], [this.fingersL, g.curlL]] as const) {
      const amt = amt0 * ((list === this.fingersL ? 'L' : 'R') === O ? openO : 1);
      if (!amt) continue;
      for (const f of list) { const thumb = /Thumb/.test(f.name); fingerOffset(f, new THREE.Quaternion().setFromEuler(curlE.set(0, 0, amt * (thumb ? 0.5 : 1.3)))); }
    }
    // saved start / end poses for this clip (Bot Setup)
    if (this.posesLive) this.applyPoses();
    // a quick flinch on top of whatever is playing
    if (this.spine && flinch > 0) this.touch(this.spine);
    if (this.spine && flinch > 0) this.spine.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-flinch * 0.35, 0, 0)));
    for (const m of this.mats) m.emissive.setRGB(flash, flash * 0.3, flash * 0.6);
    // final-pose smoothing: pops from clip swaps, mirror flips and IK switching glide out instead of snapping
    if (this.smoothPose) {
      const hips = this.poseBones['Hips'], had = hips ? hips.position.clone() : null;
      this.root.updateMatrixWorld(true);
      const unit = hips?.parent ? hips.parent.getWorldScale(new THREE.Vector3()).x || 1 : 1;
      if (this.filter.apply(this.bonesList(), hips, unit, dt, (b) => this.touch(b)) && had && !this.hipsPrev) this.hipsPrev = had;
      // hands are constraints, not animation: the front hand goes back onto its grip on the (smoothed) marker
      this.root.updateMatrixWorld(true);
      if (g.other.on && g.other.w > 0.001 && this.raiseW < 0.99) {
        const t = this.targets[O];
        drive(O, t.getWorldPosition(new THREE.Vector3()), t.getWorldQuaternion(new THREE.Quaternion()), g.other.w * (1 - this.raiseW));
      }
    }
    // loose fabric last, after everything that moves the body
    if (dt > 0) { this.root.updateMatrixWorld(true); for (const sp of this.springs) sp.step(dt, this.fabric.stiff, this.fabric.damp, this.fabric.grav); }
  }
}

/** How the practice bot plays: how often and how long she peeks, how well she shoots, how hard she pushes up. */
export type Difficulty = 'easy' | 'medium' | 'hard';
export const DIFFICULTY: Record<Difficulty, { label: string; tucked: [number, number]; out: [number, number]; reaction: number; rof: number; spread: number; pushEvery: number; pushChance: number; runGun: boolean; flank: number; suppress: number }> = {
  easy: { label: 'EASY', tucked: [2.2, 3.8], out: [0.6, 1.0], reaction: 0.55, rof: 2.5, spread: 4.0, pushEvery: 6, pushChance: 0.25, runGun: false, flank: 0.1, suppress: 0 },
  medium: { label: 'MEDIUM', tucked: [1.3, 2.6], out: [0.6, 1.2], reaction: 0.35, rof: 5, spread: 2.2, pushEvery: 4, pushChance: 0.5, runGun: false, flank: 0.25, suppress: 0 },
  hard: { label: 'HARD', tucked: [0.6, 1.5], out: [0.5, 1.0], reaction: 0.25, rof: 9, spread: 1.1, pushEvery: 2, pushChance: 0.8, runGun: true, flank: 0.35, suppress: 0.45 },
};
/** Which player she plays like this round (random each round): the three jobs on a speedball team, squeezed into a 1v1 */
export type Role = 'front' | 'mid' | 'back';
export const ROLES: Record<Role, { label: string; blurb: string }> = {
  front: { label: 'FRONT', blurb: 'wide bunkers, low profile, quick snap shots, pushes and wraps often' },
  mid: { label: 'MID', blurb: 'centre bunkers, angles, baits and covers, connects the pushes' },
  back: { label: 'BACK', blurb: 'holds the back, long ropes of paint, slow start, closes late' },
};
export const ROLE_LIST = Object.keys(ROLES) as Role[];
export const BOT_DIFF_KEY = 'pxb.botdiff.v1';
export function loadDifficulty(): Difficulty { try { const d = localStorage.getItem(BOT_DIFF_KEY); if (d && d in DIFFICULTY) return d as Difficulty; } catch { /* storage unavailable */ } return 'medium'; }
export function saveDifficulty(d: Difficulty) { try { localStorage.setItem(BOT_DIFF_KEY, d); } catch { /* ignore */ } }
const rnd = (r: [number, number]) => r[0] + Math.random() * (r[1] - r[0]);

/** What the bot sees of you each frame. */
export interface BotView { x: number; z: number; eye: THREE.Vector3; paint: Paint }

export class PeekBot implements HitTarget {
  group = new THREE.Group();
  team = 1;
  /** paint colour of her balls */
  ballColor = 0xffd23a;
  private body: THREE.Mesh;
  private offset = 0; private target = 0; private timer = 1.5; private out = false;
  private flash = 0;
  hits = 0;
  onHitCb?: () => void;
  difficulty: Difficulty = loadDifficulty();
  /** the bunker she's playing and where she tucks behind it */
  private cover!: Bunker; private home!: Bunker; private coverZ = 0; private peekDist = 0.35;
  /** advancing to the next bunker */
  private run: { from: THREE.Vector3; to: THREE.Vector3; t: number; dur: number; next: Bunker; then?: THREE.Vector3; kind?: 'run' | 'slide' | 'dive' | 'breakout' | 'flank'; side?: 'L' | 'R'; path?: { to: THREE.Vector3; kind: 'flank' | 'dive' | 'slide' | 'run' }[]; sl?: SlidePlan; via?: THREE.Vector3[]; routed?: boolean; len?: number } | null = null;
  /** how long a move's clip lasts at its speed, start to end point */
  /** the swing off the start box at GO: torso round onto the opponent and gone (it takes almost no time) */
  /** the side she last shot from (+1 / -1): she sits tucked tight to that edge */
  private lastSide = 1;
  /** this snap is a deep squat */
  private squat = false;
  /** where her feet are planted (same units as offset): a short snap shifts the hips over them */
  private plantX = 0;
  private tuckAt() {
    // in the bunker's shadow: on the line from her opponent through the middle of the bunker (where she's hardest to see),
    // as far toward that as the bunker is wide; without that, toward the side she last peeked
    const lim = Math.max(0, this.peekDist - 0.38), o = this.oppPrev;
    if (this.smooth && o && this.cover && Math.abs(o.z - this.cover.z) > 0.5) {
      const zRow = this.coverZ - this.cover.z, sx = (this.cover.x - o.x) * zRow / (this.cover.z - o.z);
      return Math.max(-lim, Math.min(lim, sx));
    }
    return this.lastSide * lim;
  }
  private pickSide() { const s = Math.random() < 0.7 ? this.lastSide : -this.lastSide; this.lastSide = s; this.squat = Math.random() < 0.35; return s; }
  private breakLen() { return Math.min(0.3, this.moveLen('breakout')); }
  private moveLen(k: BotState) { if (!this.char) return 0.8; const m = this.moves[k], [a, b] = this.char.trimOf(m.clip); return (b - a) / Math.max(0.05, m.speed); }
  /** round start: out in the open on the side of her brick facing you, until GO */
  private startPos: THREE.Vector3 | null = null;
  private peeks = 0; private outFor = 0; private fireT = 0;
  /** before GO: stay tucked, no peeks or shots */
  frozen = false;
  /** round play: stay down after a hit until the round resets */
  roundMode = true;
  /** new round: alive, tucked behind her starting bunker */
  resetRound(oppZ: number) {
    this.walkOff = null; this.yawVel = 0; if (this.char) { this.char.raise = false; this.char.clearPaint(); this.char.snapPose(); }
    this.newRole(); this.dead = 0; this.run = null; this.peeks = 0; this.flash = 0; this.flinch = 0; this.lean = 0; this.timer = 0.6 + Math.random() * 0.6;
    const toward = Math.sign(oppZ - this.home.z) || 1;
    this.takeCover(this.home, -toward);
    this.stance = 'crouch'; // at the start box she's down behind the brick, marker low, head up (pro 1v1 starts)
    this.startPos = new THREE.Vector3(this.home.x, 0, this.home.z + toward * (this.home.hz + 0.55));
    if (this.char) this.char.play(this.moves.tucked.clip, 0, this.moves.tucked.speed);
  }
  isDown() { return this.dead > 0; }
  /** where her eyes can be in the next moment: out at either edge of her bunker, or wherever she is if she's moving */
  threatEyes(out: THREE.Vector3[] = []): THREE.Vector3[] {
    out.length = 0;
    const p = this.group.position;
    // eye height like a player playing that bunker (kneeling behind a brick, standing at a tall one)
    const H = !this.run && !this.startPos && this.cover ? (STANCE_LEGS[this.visStance].eye || heights(this.cover).eye) : 1.42;
    out.push(new THREE.Vector3(p.x, H, p.z));
    if (!this.run && !this.startPos && this.cover) {
      const w = this.peekDist + 0.32;
      out.push(new THREE.Vector3(this.cover.x - w, H, this.coverZ), new THREE.Vector3(this.cover.x + w, H, this.coverZ));
    }
    return out;
  }

  constructor(scene: THREE.Scene, homeX: number, homeZ: number, model: ModelId = loadBotModel()) {
    const mat = new THREE.MeshToonMaterial({ color: 0x2c4f86 });
    this.body = new THREE.Mesh(new THREE.CapsuleGeometry(0.27, 1.15, 6, 12), mat);
    this.body.position.y = 0.85;
    const mask = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.16, 0.12), new THREE.MeshToonMaterial({ color: 0x111111 }));
    mask.position.set(0, 1.55, 0.2);
    const hopper = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 0.26), new THREE.MeshToonMaterial({ color: 0xeeeeee }));
    hopper.position.set(-0.12, 1.4, 0.38);
    this.group.add(this.body, mask, hopper);
    const near = BUNKERS.reduce((a, b) => (Math.hypot(b.x - homeX, b.z - homeZ) < Math.hypot(a.x - homeX, a.z - homeZ) ? b : a));
    this.home = near; this.takeCover(near, homeZ > near.z ? 1 : -1);
    scene.add(this.group);
    const ld = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    Promise.all([ld.loadAsync(MODELS[model].file), ld.loadAsync('models/marker_tp.glb')]).then(([c, m]) => {
      this.char = new BotBody(c, m.scene);
      // ?nosmooth turns the AAA smoothing off, to compare
      this.char.smoothPose = this.smooth = !new URLSearchParams(location.search).has('nosmooth'); setSoftIk(this.smooth);
      sanitizeMoves(this.moves, (n) => this.char!.hasClip(n));
      applyKit(c.scene, this.kit);
      for (const o of [this.body, mask, hopper]) o.visible = false;
      this.group.add(this.char.root);
    }).catch((e) => console.warn('bot character failed to load', e));
  }
  /** tuck in behind a bunker on the side away from the opponent; peeks step to just inside its edges */
  private takeCover(b: Bunker, awaySign: number) {
    this.cover = b;
    this.peekDist = Math.max(0.2, b.hx - 0.05);
    this.coverZ = b.z + awaySign * (b.hz + 0.45);
    this.offset = 0; this.target = 0; this.plantX = 0; this.out = false; this.headPeek = false; this.stance = this.pickStance(b); this.standoff = 0; this.duck = 0;
    this.group.position.set(b.x, 0, this.coverZ);
  }
  private char: BotBody | null = null;
  /** her character model (for the replay recorder) */
  get charRoot() { return this.char?.root ?? null; }
  /** clip playing now (for checks) */
  get clipNow() { return this.char?.currentClip() ?? ''; }
  /** paint marks on her body */
  stainsUpTo(t: number) { this.char?.stainsUpTo(t); }
  get paintCount() { return this.char?.paintCount ?? 0; }
  /** what she's doing (for checks) */
  get runKind() { return this.run?.kind ?? (this.out ? 'peek' : 'tucked'); }
  /** which clip plays for each thing she does (set in Bot Setup) */
  moves = loadBotMoves();
  trans = loadTrans();
  private mvKey = '';
  /** her real ground velocity (world, smoothed) and how far her feet disagree with it (m/s): 0 = planted, no skating */
  private prevPos = new THREE.Vector3(); private havePrev = false; private gv = new THREE.Vector2();
  skate = 0; groundSpeed = 0;
  /** how she peeks this bunker now (changes each time she tucks back in) */
  stance: PeekStance = 'stand';
  /** a head-only peek: scouting or baiting a shot, no shooting back */
  headPeek = false;
  private legs = { L: 0, R: 0, drop: 0 };
  private pickStance(b: Bunker): PeekStance {
    const k: Record<PeekStance, number> = this.role === 'front' ? { stand: 0.6, crouch: 1.8, prone: 1.8, tiptoe: 0.8 } : this.role === 'back' ? { stand: 1.4, crouch: 0.7, prone: 0.6, tiptoe: 1.3 } : { stand: 1, crouch: 1, prone: 1, tiptoe: 1 };
    const o = stanceOptions(b.h).map(([st, w]) => [st, w * k[st]] as [PeekStance, number]); let r = Math.random() * o.reduce((a, x) => a + x[1], 0);
    for (const [st, w] of o) { r -= w; if (r <= 0) return st; }
    return o[0][0];
  }
  /** what she looks like: tip-toe on a low bunker is just standing up over it */
  private get visStance(): PeekStance { return this.stance === 'tiptoe' && this.cover && this.cover.h < 1.3 ? 'stand' : this.stance; }
  private stanceMoves() {
    const v = this.visStance;
    type M = { clip: string; speed: number; fade?: number; key?: string };
    let o: { tucked: M; peek: M; head: M; L: M; R: M };
    if (v === 'stand') o = { tucked: this.moves.tucked, peek: this.moves.aim, head: { clip: STANCE_CLIPS.stand.head, speed: 1 }, L: this.moves.strafeL, R: this.moves.strafeR };
    else {
      const c = STANCE_CLIPS[v], mk = (clip: string) => ({ clip, speed: 1 }), low = v === 'crouch' || v === 'prone';
      o = { tucked: mk(c.tucked), peek: mk(c.peek), head: mk(c.head), L: low ? mk('walk_crouching_left') : this.moves.strafeL, R: low ? mk('walk_crouching_right') : this.moves.strafeR };
    }
    // this bunker's own pose for this stance, where one has been made in the editor
    if (this.char && this.cover) for (const k of ['tucked', 'peek', 'head'] as const) {
      const n = peekClipName(this.cover, v, k);
      if (this.char.hasPeekPose(n)) o[k] = { ...o[k], clip: n };
    }
    // tucked has to mean hidden: if this stance's tuck would show her head over the bunker she ducks down between
    // snaps and rises into the stance to shoot (unless the editor gave this bunker its own tuck)
    const own = this.char && this.cover && this.char.hasPeekPose(peekClipName(this.cover, v, 'tucked'));
    if (this.cover && !own && (TUCK_HEAD[o.tucked.clip] ?? 0) > this.cover.h - 0.1 && v !== 'prone')
      o.tucked = { clip: STANCE_CLIPS.crouch.tucked, speed: 1 };
    // and if her opponent can still see her head from where he is (an angle, a narrow-topped bunker), she gets lower
    if (this.duck >= 1 && (TUCK_HEAD[o.tucked.clip] ?? 2) > TUCK_HEAD.idle_crouching) o.tucked = { clip: STANCE_CLIPS.crouch.tucked, speed: 1 };
    if (this.duck >= 2) o.tucked = { clip: STANCE_CLIPS.prone.tucked, speed: 1 };
    return o;
  }
  /** feet as wide as the stance wants, but never past the edge of the bunker face she's using */
  private applyLegs(dt: number, facingSign: number) {
    if (!this.char) return;
    let tl = 0, tr = 0, td = 0;
    if (!this.run && !this.startPos && this.dead <= 0 && this.cover) {
      const P = STANCE_LEGS[this.visStance], hx = this.cover.hx, half = 0.11;
      const face = this.cover.shape === 'cyl' ? hx * 1.6 : hx * 2;
      const want = Math.max(0, (Math.min(P.w, face - 0.12) - half * 2) / 2);
      // her left foot is toward world +x when she faces +z
      const room = (dir: number) => Math.max(0, hx - 0.04 - half - this.offset * dir);
      tl = Math.min(want, room(facingSign)); tr = Math.min(want, room(-facingSign)); td = P.drop;
      // a squat snap (pro footage, 10:57): out of a crouch she drops deep, feet wider, gun up
      if (this.squat && this.out && this.visStance === 'crouch') { td += 0.14; tl += 0.08; tr += 0.08; }
      // tucked behind something lower than a crouch (the 1 m start brick): sink the hips until the head is under the top
      if (!this.out && this.visStance !== 'prone') td = Math.max(td, Math.min(0.3, TUCK_HEAD.idle_crouching - (this.cover.h - 0.1)));
    }
    const k = Math.min(1, dt * 9);
    this.legs.L += (tl - this.legs.L) * k; this.legs.R += (tr - this.legs.R) * k; this.legs.drop += (td - this.legs.drop) * k;
    this.char.footSpread.L = this.legs.L; this.char.footSpread.R = this.legs.R; this.char.hipDrop = this.legs.drop;
  }
  /** her heading from where she faces (Euler y alone is wrong past 90 degrees after lookAt) */
  private yaw() { const f = new THREE.Vector3(0, 0, 1).applyQuaternion(this.group.quaternion); return Math.atan2(f.x, f.z); }
  /** turn to a heading at a human rate */
  private turnYaw(want: number, dt: number, rate = 11) {
    const cur = this.yaw(), err = Math.atan2(Math.sin(want - cur), Math.cos(want - cur));
    if (!this.smooth || dt <= 0) { this.group.rotation.set(0, cur + err * Math.min(1, dt * rate), 0); return; }
    // a body has mass: the turn speeds up and settles (critically damped, same settle time as before) instead of
    // starting at full speed, and keeps its speed from one frame to the next. No faster than a person can spin.
    if (this.time - this.yawT > dt * 1.5) this.yawVel = 0;
    this.yawT = this.time;
    const w = rate * 1.6, x = -err, j1 = this.yawVel + w * x, e = Math.exp(-w * dt);
    const nx = e * (x + j1 * dt); this.yawVel = Math.max(-12, Math.min(12, e * (this.yawVel - j1 * w * dt)));
    this.group.rotation.set(0, cur + Math.max(-12 * dt, Math.min(12 * dt, nx - x)), 0);
  }
  private yawVel = 0; private yawT = -1;
  /** how far she sits back from her spot behind the bunker, so no part of her or her marker sinks into it (m) */
  private standoff = 0;
  /** a walking step across behind the bunker, held to the end (which way, mirrored or not) */
  private stepLock: { mirrored: boolean; dir: number } | null = null;
  /** tucked but seen: 0 = her stance's tuck, 1 = crouched, 2 = down low; time she's been seen at this level */
  private duck = 0; private seenT = 0;
  /** can someone at `eye` see this point past the bunkers? */
  private static clearLine(eye: THREE.Vector3, p: THREE.Vector3) {
    const L = eye.distanceTo(p), n = Math.ceil(L / 0.06);
    const near = BUNKERS.filter((b) => !b.practice && segDist2D(eye, p, b) < Math.max(b.hx, b.hz) + 0.1);
    for (let i = 1; i < n; i++) { const t = i / n, x = eye.x + (p.x - eye.x) * t, y = eye.y + (p.y - eye.y) * t, z = eye.z + (p.z - eye.z) * t; for (const b of near) if (bunkerSurfaceDist(b, x, y, z) < 0) return false; }
    return true;
  }
  /** AAA smoothing on (pose filter, aim swing, turn inertia); ?nosmooth turns it off */
  private smooth = true;
  /**
   * Running while facing her opponent: which clip really carries her along this leg (forward / sideways / backward, by the angle
   * between where she's going and where she's looking) and which way to face. Mostly-forward runs turn the body toward the run,
   * like a player's, so the legs never have to do a diagonal they have no clip for.
   */
  private plan: { mv: { clip: string; speed: number; fade?: number; key?: string }; yaw: number } | null = null;
  private lastRunClip = '';
  private runPlan(r: { from: THREE.Vector3; to: THREE.Vector3 }, faceX: number, faceZ: number) {
    const p = this.group.position, wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    const ao = Math.atan2(faceX - p.x, faceZ - p.z), ar = Math.atan2(r.to.x - r.from.x, r.to.z - r.from.z), d = wrap(ar - ao);
    // a shooting run (breakout, flank, moving with covering fire) is a low run, both hands on, gun on the opponent.
    // Every candidate clip travels a known way relative to her hips; the body turns so the clip's travel is the run,
    // and the one that leaves her facing the opponent best wins (the spine turns the gun the rest of the way).
    // The run-and-gun cuts from the mocap get a small edge: they're the real thing.
    let best: { mv: { clip: string; speed: number; key?: string }; yaw: number } | null = null, bestCost = Infinity;
    for (const c of RUN_CANDS) {
      for (const mir of c.mirror ? [false, true] : [false]) {
        const dir = STRIDE_DIR[c.clip]; if (!dir || !this.char?.hasClip(c.clip)) continue;
        const ang = Math.atan2(mir ? -dir[0] : dir[0], dir[1]), yaw = wrap(ar - ang);
        const name = mir ? c.clip + '~M' : c.clip;
        const cost = Math.abs(wrap(yaw - ao)) - c.edge - (name === this.lastRunClip ? 0.3 : 0); // don't flip clips over a hair
        if (cost < bestCost) { bestCost = cost; best = { mv: { clip: mir ? c.clip + '~M' : c.clip, speed: 1, key: d > 0 ? 'breakRunL' : 'breakRunR' }, yaw }; }
      }
    }
    if (best) this.lastRunClip = best.mv.clip;
    return best ?? { mv: { clip: 'walk_crouching_forward', speed: 1, key: 'breakRunF' }, yaw: ar };
  }
  /** turn her body toward a point at a human rate instead of snapping */
  private turnTo(x: number, z: number, dt: number, rate = 11) {
    const dx = x - this.group.position.x, dz = z - this.group.position.z; if (Math.hypot(dx, dz) < 1e-3) return;
    this.turnYaw(Math.atan2(dx, dz), dt, rate);
  }
  /** how far along her current run she is (0..1 of its length) */
  private runFrac = 0;
  /**
   * Route a run round the bunkers (and her opponent) instead of straight through them: the A* path from the field,
   * run as one smooth leg along the polyline. A longer way round takes proportionally longer.
   */
  private routeRun(r: NonNullable<PeekBot['run']>, view?: BotView) {
    r.routed = true;
    const avoid = view ? [{ x: view.x, z: view.z, r: 1.1 }] : [];
    const pts = planPath(r.from.x, r.from.z, r.to.x, r.to.z, avoid);
    if (pts.length < 2) return;
    const via = pts.slice(0, -1).map((q) => new THREE.Vector3(q.x, 0, q.z));
    let len = 0, a = r.from; for (const q of [...via, r.to]) { len += a.distanceTo(q); a = q; }
    const straight = r.from.distanceTo(r.to);
    if (len < straight + 0.05) return;
    r.via = via; r.len = len;
    if (r.sl) { const lt = this.legTime(len, r.kind); r.dur = lt.dur; r.sl = lt.sl; }
    else { const bt = r.kind === 'breakout' ? this.breakLen() : 0; r.dur = bt + (r.dur - bt) * (len / Math.max(0.3, straight)); }
  }
  /** put `out` at fraction f of the run's length; returns the straight piece she's on (for facing and clip choice) */
  private static along(r: NonNullable<PeekBot['run']>, f: number, out: THREE.Vector3) {
    if (!r.via?.length) { out.lerpVectors(r.from, r.to, f); return { from: r.from, to: r.to }; }
    const pts = [r.from, ...r.via, r.to]; let want = f * (r.len ?? 0);
    for (let i = 0; i < pts.length - 1; i++) {
      const L = pts[i].distanceTo(pts[i + 1]);
      if (want <= L || i === pts.length - 2) { out.lerpVectors(pts[i], pts[i + 1], L > 1e-6 ? Math.min(1, want / L) : 1); return { from: pts[i], to: pts[i + 1] }; }
      want -= L;
    }
    out.copy(r.to); return { from: r.from, to: r.to };
  }
  /** fraction of a leg covered after t of dur: eases up to speed and back down (nobody starts at a sprint) */
  private static prof(t: number, dur: number) {
    if (dur <= 0) return 1; t = Math.max(0, Math.min(dur, t));
    const ra = Math.min(0.22, dur / 3), V = 1 / (dur - ra);
    if (t < ra) return V * t * t / (2 * ra);
    if (t > dur - ra) return 1 - V * (dur - t) * (dur - t) / (2 * ra);
    return V * (ra / 2 + t - ra);
  }
  autoMirror = loadAutoMirror();
  /** Bot Setup saved something (maybe in another tab): pick it up now */
  reloadSetup() { loadStride(); this.leg = loadLeg(); this.moves = loadBotMoves(); if (this.char) sanitizeMoves(this.moves, (n) => this.char!.hasClip(n)); this.trans = loadTrans(); this.autoMirror = loadAutoMirror(); if (this.char) this.char.levelOn = loadLevel(); this.char?.reloadGrips(); }
  kit: Kit = { team: 'blue', design: 'chevron', number: 23, pants: 'bolt', combo: 0 };
  setKit(k: Kit) { this.kit = k; if (this.char) applyKit(this.char.root, k); }
  private time = 0; private flinch = 0;

  /** the next bunker toward you, on her side of the field (or the centre) */
  private leg = ((): LegCfg => { loadStride(); return loadLeg(); })();
  /** timing for a slide / dive leg, or just a plain run when it's neither */
  private legTime(dist: number, kind: string | undefined) {
    if (kind === 'slide' || kind === 'dive') { const sl = slidePlan(dist, kind, this.leg, this.leg.sprint); return { dur: sl.dur, sl }; }
    return { dur: Math.max(dist / (kind === 'flank' ? this.leg.flank : this.leg.sprint), 0.05), sl: undefined };
  }
  /** a sprint from `from` into cover at `nb`: slides in if it's close, dives in if it's far */
  private legTo(from: THREE.Vector3, nb: Bunker, oppZ: number) {
    const away = -(Math.sign(oppZ - nb.z) || 1);
    const to = new THREE.Vector3(nb.x, 0, nb.z + away * (nb.hz + 0.45));
    const dist = from.distanceTo(to), kind = dist > this.leg.diveAt ? 'dive' as const : 'slide' as const;
    return { from, to, t: 0, ...this.legTime(dist, kind), next: nb, kind };
  }
  /** flank: leave the bunkers, sprint down the nearer sideline shooting, then dive into a bunker level with her opponent */
  private startFlank(faceX: number, faceZ: number, opp?: { x: number; z: number }): boolean {
    const p = this.group.position, fwd = Math.sign(faceZ - p.z) || 1;
    const side = Math.sign(p.x || (Math.random() - 0.5)) || 1, lane = side * (FIELD.halfWidth - 2.2);
    const w1 = new THREE.Vector3(lane, 0, p.z + fwd * 2), w2 = new THREE.Vector3(lane, 0, faceZ - fwd * 6);
    if ((w2.z - p.z) * fwd < 4) return false; // already up the field
    // finish in the bunker nearest the end of the run on that side, if there is one
    let best: Bunker | null = null, bd = 7;
    for (const b of BUNKERS) {
      if (b.practice || b.kind === 'tube' || (opp && Math.hypot(b.x - opp.x, b.z - opp.z) < Math.max(b.hx, b.hz) + 2.2)) continue;
      const d = Math.hypot(b.x - w2.x, b.z - w2.z); if (d < bd && Math.sign(b.x) === side) { bd = d; best = b; }
    }
    const fin = best ?? this.cover;
    const end = this.legTo(w2, fin, faceZ);
    this.run = { from: p.clone(), to: w1, t: 0, dur: p.distanceTo(w1) / 5, next: fin, kind: 'flank', path: [{ to: w2, kind: 'flank' }, { to: end.to, kind: end.kind }] };
    void faceX;
    return true;
  }
  /** where she breaks to at GO: a bunker on her own half, not the start brick, a few to ~14 m off the line */
  private breakoutBunker(from: THREE.Vector3, oppZ: number): Bunker {
    const fwd = Math.sign(oppZ - from.z) || 1;
    const opts = BUNKERS.filter((b) => !b.practice && b.kind !== 'tube' && b !== this.home && b.z * fwd < -1 && (b.z - from.z) * fwd > -1.5)
      .map((b) => ({ b, d: Math.hypot(b.x - from.x, b.z - from.z) })).filter((o) => o.d > 3 && o.d < 14);
    if (!opts.length || (this.role === 'back' && Math.random() < 0.4)) return this.home; // back players mostly hold the back
    // closer bunkers a bit more likely, but mix it up; front players want the wide, forward ones, mid the centre, back the rear
    const back = (b: Bunker) => -b.z * fwd, role = this.role;
    const w = opts.map((o) => (1 / (1 + o.d * 0.15)) * (role === 'front' ? Math.pow(0.3 + Math.abs(o.b.x) / 4, 1.5) / (1 + 0.08 * back(o.b)) : role === 'mid' ? 1 / (0.4 + Math.abs(o.b.x) / 3) : 0.3 + back(o.b) / 6)), tot = w.reduce((a, b) => a + b, 0);
    let r = Math.random() * tot; for (let i = 0; i < opts.length; i++) { r -= w[i]; if (r <= 0) return opts[i].b; }
    return opts[0].b;
  }
  private nextBunker(oppZ: number, opp?: { x: number; z: number }): Bunker | null {
    const fwd = Math.sign(oppZ - this.cover.z) || 1;
    let best: Bunker | null = null, bd = 1e9;
    for (const b of BUNKERS) {
      const dz = (b.z - this.cover.z) * fwd;
      if (b.practice || b.kind === 'tube' || dz < 1.5 || dz > 11 || b.z * fwd > 1.0) continue;
      // never into the bunker he's playing (or right beside it)
      if (opp && Math.hypot(b.x - opp.x, b.z - opp.z) < Math.max(b.hx, b.hz) + 2.2) continue;
      const d = Math.hypot(b.x - this.cover.x, dz) + (this.role === 'front' ? -0.15 * Math.abs(b.x) : this.role === 'mid' ? 0.2 * Math.abs(b.x) : 0);
      if (d < bd) { bd = d; best = b; }
    }
    return best;
  }

  /** her job this round, and seconds since GO (back players start slow and close late) */
  role: Role = ROLE_LIST[Math.floor(Math.random() * 3)]; private roundT = 0;
  newRole() { this.role = ROLE_LIST[Math.floor(Math.random() * 3)]; this.roundT = 0; }
  /** the difficulty's numbers bent by her role */
  private eff() {
    const b = DIFFICULTY[this.difficulty], sc = (r: [number, number], lo: number, hi = lo): [number, number] => [r[0] * lo, r[1] * hi];
    const push = (n: number) => Math.max(1, Math.round(n));
    if (this.role === 'front') return { ...b, tucked: sc(b.tucked, 0.6, 1.5), out: sc(b.out, 0.5, 0.55), reaction: b.reaction * 0.6, pushEvery: push(b.pushEvery * 0.6), pushChance: Math.min(1, b.pushChance + 0.15), flank: Math.min(0.6, b.flank * 1.5 + 0.1), suppress: b.suppress * 0.3 };
    if (this.role === 'mid') return { ...b, flank: b.flank * 0.6, suppress: Math.min(1, b.suppress * 1.4) };
    if (this.roundT < 30) return { ...b, tucked: sc(b.tucked, 0.9), out: sc(b.out, 1.0), rof: b.rof * 1.15, spread: b.spread, pushEvery: push(b.pushEvery * 3), pushChance: b.pushChance * 0.35, flank: b.flank * 0.3 };
    return { ...b, out: sc(b.out, 0.9), rof: b.rof * 1.1, pushEvery: 2, pushChance: Math.min(1, b.pushChance + 0.15), flank: b.flank * 0.5, suppress: Math.min(1, b.suppress * 1.2) };
  }
  /** hard only: shoot-and-move. She steps out and hoses your bunker (`sup`), then sprints to the next one still firing at it (`supRun`), to keep you pinned */
  private sup: { t: number; nb: Bunker | null; side: number } | null = null; private supRun = false; private supAim: THREE.Vector3 | null = null;
  get suppressing() { return !!(this.sup || this.supRun); }
  /** a point on the face of the bunker you're behind (the side toward her), swept across it so the paint walks along it */
  private suppressAim(v: BotView): THREE.Vector3 {
    let hit: Bunker | null = null, bd = 1.8;
    for (const b of BUNKERS) {
      if (b.practice) continue;
      const d = Math.hypot(Math.max(0, Math.abs(v.x - b.x) - b.hx), Math.max(0, Math.abs(v.z - b.z) - b.hz));
      if (d < bd) { bd = d; hit = b; }
    }
    const sgn = Math.sign(this.group.position.z - (hit ? hit.z : v.z)) || 1;
    if (!hit) return new THREE.Vector3(v.x, 0.5, v.z + sgn * 0.6);
    const sweep = Math.sin(this.time * 4.2) * hit.hx * 0.85;
    return new THREE.Vector3(hit.x + THREE.MathUtils.clamp(v.x - hit.x + sweep, -hit.hx, hit.hx), Math.min(hit.h * 0.75, 1.1), hit.z + sgn * (hit.hz + 0.02));
  }

  /** seconds since she last fired (for the gunfight tunnel focus) */
  sinceShot = 99;
  /** fires only if she's facing the target and her barrel is on it (no shots over her shoulder) */
  private shoot(v: BotView, at?: THREE.Vector3 | null): boolean {
    if (!this.char) return false;
    // off the box, the first half-second is the swing round: the gun isn't on anyone yet
    if (this.roundMode && this.roundT < 0.45 + this.eff().reaction * 2) return false;
    const D = this.eff();
    const aim = at ? at.clone() : v.eye.clone().add(new THREE.Vector3(0, -0.15, 0));
    this.char.aimAt = aim;
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.group.quaternion).setY(0).normalize();
    const to = aim.clone().sub(this.group.position).setY(0).normalize();
    if (fwd.angleTo(to) > THREE.MathUtils.degToRad(45) || this.char.barrelError(aim) > THREE.MathUtils.degToRad(8)) return false;
    this.sinceShot = 0;
    const muzzle = this.char.muzzle();
    const dir = solveLaunch(muzzle, aim);
    // spread: a random tilt within the cone
    // shooting on the run is far looser than from a planted stance (crab-running, the gun bounces with every step)
    // and a target running across her lane is hard to track: the faster she moves, the wider the group
    const runMul = (this.run ? 3.2 : 1) * (1 + Math.min(2, this.oppSpeed / 2));
    const sp = THREE.MathUtils.degToRad(D.spread * runMul) * Math.sqrt(Math.random()), a = Math.random() * Math.PI * 2;
    const ortho = new THREE.Vector3(0, 1, 0).cross(dir).normalize(), up = dir.clone().cross(ortho).normalize();
    dir.addScaledVector(ortho, Math.cos(a) * Math.tan(sp)).addScaledVector(up, Math.sin(a) * Math.tan(sp)).normalize();
    v.paint.fire(muzzle, dir, this.ballColor, this.team, muzzle);
    return true;
  }

  /** how fast the opponent is moving across the ground (m/s, smoothed) */
  private oppSpeed = 0; private oppPrev: { x: number; z: number } | null = null;
  update(dt: number, faceX: number, faceZ: number, view?: BotView) {
    const D = this.eff();
    if (view && dt > 0) {
      if (this.oppPrev) { const sp = Math.hypot(view.x - this.oppPrev.x, view.z - this.oppPrev.z) / dt; this.oppSpeed += (Math.min(sp, 9) - this.oppSpeed) * Math.min(1, dt * 6); }
      this.oppPrev = { x: view.x, z: view.z };
    }
    if (!this.frozen && !this.startPos && this.dead <= 0) this.roundT += dt;
    this.flash = Math.max(0, this.flash - dt * 3);
    this.sinceShot += dt;
    this.time += dt; this.flinch = Math.max(0, this.flinch - dt * 4);
    const facingSign = Math.sign(faceZ - this.group.position.z) || 1;
    if (this.dead > 0 || this.frozen || !view || this.difficulty !== 'hard') { this.sup = null; this.supRun = false; this.supAim = null; }
    else if (this.sup || this.supRun) this.supAim = this.suppressAim(view); else this.supAim = null;

    if (this.dead > 0) {
      this.dead -= dt;
      if (this.walkOff) {
        // walking off with a hand up, until the next round
        this.dead = 1;
        const p = this.group.position, w = this.walkOff[0];
        if (w) {
          const dx = w.x - p.x, dz = w.z - p.z, d = Math.hypot(dx, dz), step = Math.min(d, Math.min(this.leg.walkoff > 0 ? this.leg.walkoff : (STRIDE[this.moves.out.clip.replace(/~M$/, '')] ?? 1.4) * 0.9, this.groundSpeed + 4 * dt + 0.3) * dt);
          if (d > 1e-3) {
            p.x += dx / d * step; p.z += dz / d * step;
            // turn toward where she's walking, not snap
            this.turnYaw(Math.atan2(dx, dz), dt, 9);
          }
          if (d < 0.15) this.walkOff.shift();
        }
      } else if (this.dead <= 0 && this.roundMode) { this.dead = 1e-3; }
      else if (this.dead <= 0) {
        // back in at her starting bunker, in the next design
        this.newRole(); this.run = null; this.peeks = 0; this.takeCover(this.home, -(Math.sign(faceZ - this.home.z) || 1)); this.timer = 1;
        const ds = Object.keys(DESIGNS) as DesignId[], ps = Object.keys(PANTS_DESIGNS) as PantsDesignId[];
        this.setKit({ ...this.kit, design: ds[(ds.indexOf(this.kit.design) + 1) % ds.length], pants: ps[(ps.indexOf(this.kit.pants) + 1) % ps.length] });
      }
    } else if (this.frozen) {
      this.target = 0; this.out = false; this.offset = 0;
      const sp = this.startPos, bz = sp ? this.home.z : this.cover.z, z0 = sp ? sp.z : this.coverZ;
      this.group.position.set(sp ? sp.x : this.cover.x, 0, z0 + Math.sign(z0 - bz) * this.standoff); this.group.lookAt(faceX, 0, faceZ);
    } else if (this.startPos) {
      // GO: break out from the inside of the start brick to a first bunker on her half (never the start brick):
      // breakout clip off the line, sprint, and a dive into it if it's a long way
      const sp = this.startPos; this.startPos = null;
      const nb = this.breakoutBunker(sp, faceZ);
      const away = -(Math.sign(faceZ - nb.z) || 1);
      const to = new THREE.Vector3(nb.x, 0, nb.z + away * (nb.hz + 0.45));
      const dist = sp.distanceTo(to);
      // which way she runs, as she faces her opponent: to her left or her right
      const f = new THREE.Vector3(faceX - sp.x, 0, faceZ - sp.z).normalize(), left = new THREE.Vector3(0, 1, 0).cross(f);
      const lat = to.clone().sub(sp).dot(left);
      this.run = { from: sp.clone(), to, t: 0, dur: this.breakLen() + Math.max(0.3, dist / this.leg.breakout), next: nb, kind: 'breakout', side: lat >= 0 ? 'L' : 'R' };
    } else if (this.run) {
      // pushing up: sprint to the next bunker (hard bots shoot on the move)
      const r = this.run;
      if (!r.routed) this.routeRun(r, view);
      r.t += dt;
      const k = Math.min(1, r.t / r.dur);
      // the breakout clip is a standing getaway (no steps): she holds her spot through it, then accelerates into the run
      const bt = r.kind === 'breakout' ? this.breakLen() : 0;
      const total = r.len ?? r.from.distanceTo(r.to);
      this.runFrac = r.sl && total > 1e-3 ? Math.min(1, slidePos(r.sl, r.t) / total) : PeekBot.prof(Math.max(0, r.t - bt), r.dur - bt);
      const seg = PeekBot.along(r, this.runFrac, this.group.position);
      const shootingRun = r.kind === 'breakout' && r.t >= this.breakLen();
      const supFire = this.supRun && !!view && r.kind !== 'flank' && !shootingRun && !(r.sl && r.t >= r.sl.ts);
      if (shootingRun) {
        // crouched run to the side, square to her opponent, shooting as she goes
        this.plan = this.runPlan(seg, faceX, faceZ); this.turnYaw(this.plan.yaw, dt);
        if (view) { this.fireT -= dt; if (this.fireT <= 0) this.fireT = this.shoot(view) ? 1 / (D.rof * 0.55) : 0.05; }
      } else if (supFire && view) {
        // shoot and move: square to her opponent, moving to the next bunker, paint on his bunker the whole way
        this.plan = this.runPlan(seg, faceX, faceZ); this.turnYaw(this.plan.yaw, dt);
        this.fireT -= dt; if (this.fireT <= 0) this.fireT = this.shoot(view, this.supAim) ? 1 / (D.rof * 0.9) : 0.05;
      } else if (!(r.kind === 'flank' && view)) { this.plan = null; this.turnTo(seg.to.x, seg.to.z, dt, 9); }
      if (r.kind === 'flank' && view) {
        // flanking: sprinting down the side, snapping shots across at her opponent
        // flanking: down the side facing her opponent, shooting
        this.plan = this.runPlan(seg, faceX, faceZ); this.turnYaw(this.plan.yaw, dt);
        this.fireT -= dt; if (this.fireT <= 0) this.fireT = this.shoot(view) ? 1 / (D.rof * 0.5) : 0.05;
      } else if (!shootingRun && !supFire && D.runGun && view && k > 0.15 && k < 0.85) {
        // run and gun: only when her opponent is ahead of her (she doesn't turn round to shoot)
        this.fireT -= dt; if (this.fireT <= 0) this.fireT = this.shoot(view) ? 1 / (D.rof * 0.6) : 0.05;
      }
      if (k >= 1 && r.path && r.path.length) {
        const nx = r.path.shift()!;
        this.run = { from: r.to.clone(), to: nx.to, t: 0, ...this.legTime(r.to.distanceTo(nx.to), nx.kind), next: r.next, kind: nx.kind, path: r.path };
      } else if (k >= 1 && r.then) { this.run = { from: r.to.clone(), to: r.then, t: 0, dur: r.to.distanceTo(r.then) / (this.leg.sprint * 0.85), next: r.next }; }
      else if (k >= 1) {
        this.takeCover(r.next, -(Math.sign(faceZ - r.next.z) || 1)); this.run = null; this.supRun = false; this.timer = rnd(D.tucked) * 0.6;
        // what the move ends in (Bot Setup): straight out aiming, or tucked in
        const endMove = this.moves[(r.kind === 'flank' ? 'dive' : r.kind ?? 'run') as BotState];
        if (endMove?.then === 'aim') { this.target = this.pickSide() * this.peekDist; this.out = true; this.timer = rnd(D.out); this.outFor = 0; this.fireT = D.reaction; }
      }
    } else {
      if (this.sup) {
        const sp = this.sup; sp.t -= dt;
        this.lastSide = sp.side; this.target = sp.side * this.peekDist; this.out = true; this.headPeek = false; this.timer = 1;
        if (sp.t <= 0) {
          this.sup = null;
          if (sp.nb) { this.run = this.legTo(this.group.position.clone(), sp.nb, faceZ); this.supRun = true; this.fireT = 0; }
          else { this.target = this.tuckAt(); this.out = false; this.timer = rnd(D.tucked); this.peeks++; this.stance = this.pickStance(this.cover); }
        }
      } else this.timer -= dt;
      if (!this.sup && this.timer <= 0) {
        if (this.out) {
          this.target = this.tuckAt(); this.out = false; this.headPeek = false; this.timer = rnd(D.tucked); this.peeks++; this.stance = this.pickStance(this.cover);
          // after a few peeks, maybe push up to a closer bunker
          if (this.peeks >= D.pushEvery && Math.random() < D.pushChance) {
            const nb = Math.random() < D.flank ? null : this.nextBunker(faceZ, view);
            if (nb) {
              // speed matters: sprint and slide into a close bunker, dive into a far one
              if (view && Math.random() < D.suppress) {
                // shoot and move: first step out toward the next bunker and hose his, then go
                this.sup = { t: 0.9 + Math.random() * 0.7, nb, side: Math.sign(nb.x - this.cover.x) || (Math.random() < 0.5 ? -1 : 1) }; this.peeks = 0;
              } else { this.run = this.legTo(this.group.position.clone(), nb, faceZ); this.peeks = 0; }
            } else if (this.startFlank(faceX, faceZ, view)) this.peeks = 0;
          }
        } else {
          // sometimes just the head: stays inside the bunker's footprint, leans out, doesn't shoot (scouting / baiting a shot)
          // back players hold a lane with a long rope of paint at his bunker (hard)
          if (this.role === 'back' && view && Math.random() < D.suppress * 0.6) this.sup = { t: 1.8 + Math.random() * 1.2, nb: null, side: Math.random() < 0.5 ? -1 : 1 };
          else {
          this.headPeek = Math.random() < (this.difficulty === 'hard' ? 0.22 : 0.1) * (this.role === 'front' ? 0.6 : this.role === 'mid' ? 1.6 : 0.8);
          { const sd = this.pickSide(); this.target = sd * (this.headPeek ? Math.max(this.peekDist * 0.45, this.peekDist - 0.22) : this.peekDist); } this.out = true;
          this.timer = this.headPeek ? 0.5 + Math.random() * 0.5 : rnd(D.out); this.outFor = 0; this.fireT = D.reaction;
          }
        }
      }
      if (this.smooth && !this.out && !this.sup) { const t2 = this.tuckAt(); if (Math.abs(t2 - this.target) > 0.3) this.target = t2; }
      const rate = this.out ? 1 / 0.15 : 1 / 0.1;
      const d = this.target - this.offset;
      // a snap (short push-off over planted feet) is quick; crossing behind the bunker to the other side is a
      // shuffle at walking pace, so the walk clip actually plays instead of a blur of crossfades
      const cross = Math.abs(this.target - this.plantX) > 0.48;
      const vmax = cross ? Math.min(this.leg.peek, 2.2) : this.leg.peek;
      this.offset += Math.sign(d) * Math.min(Math.abs(d), Math.min(rate * this.peekDist, vmax) * dt); // her legs can't step faster than this sideways
      this.group.position.set(this.cover.x + this.offset, 0, this.coverZ + Math.sign(this.coverZ - this.cover.z) * this.standoff);
      // shuffling across behind the bunker she squares up to it (a true side-step, so the legs match the travel);
      // otherwise she faces the opponent
      if (cross && Math.abs(d) > 0.05) this.turnYaw(Math.atan2(0, Math.sign(faceZ - this.coverZ) || 1), dt, 14);
      else this.turnYaw(Math.atan2(faceX - this.group.position.x, faceZ - this.coverZ), dt, 14);
      if (this.sup && view) {
        // covering fire at his bunker while she's stepped out (not at him: he's tucked)
        if (Math.abs(this.target - this.offset) < this.peekDist * 0.5) { this.fireT -= dt; if (this.fireT <= 0) this.fireT = this.shoot(view, this.supAim) ? 1 / (D.rof * 1.1) : 0.05; }
      }
      // out and settled: shoot at you after her reaction time
      else if (this.out && view && !this.headPeek && Math.abs(this.target - this.offset) < 0.03) {
        this.outFor += dt; this.fireT -= dt;
        if (this.fireT <= 0) this.fireT = this.shoot(view) ? 1 / D.rof : 0.05;
      }
    }

    // her real ground velocity this frame (a teleport, like a new round, isn't movement)
    {
      const gp = this.group.position;
      if (this.havePrev && dt > 1e-4) {
        const vx = (gp.x - this.prevPos.x) / dt, vz = (gp.z - this.prevPos.z) / dt;
        if (Math.hypot(vx, vz) > 14) this.gv.set(0, 0); else this.gv.lerp(new THREE.Vector2(vx, vz), Math.min(1, dt * 20));
      }
      this.prevPos.copy(gp); this.havePrev = true; this.groundSpeed = this.gv.length();
    }
    if (this.char) {
      const r0 = this.run;
      const aiming = this.dead <= 0 && !this.frozen && view && ((this.out && !r0) || (r0 && (r0.kind === 'flank' || (r0.kind === 'breakout' && r0.t >= this.breakLen()))));
      this.char.aimAt = (this.supAim && view && this.dead <= 0 && (this.sup || (this.run && !(this.run.sl && this.run.t >= this.run.sl.ts)))) ? this.supAim.clone() : aiming && view ? view.eye.clone().add(new THREE.Vector3(0, -0.15, 0)) : null;
      if (this.dead <= 0) {
        let mv: { clip: string; speed: number; fade?: number; key?: string }, once = false;
        if (this.run) {
          // breakout at GO plays its clip over the whole leg; a dive into a far bunker runs first and
          // blends into the dive so it lands as she arrives
          const r = this.run;
          if (r.kind === 'breakout' && r.t < this.breakLen()) { mv = this.moves.breakout; once = true; }
          else if (r.kind === 'breakout') mv = this.plan?.mv ?? this.moves[r.side === 'L' ? 'breakRunL' : 'breakRunR'];
          else if (r.kind === 'flank') mv = this.plan?.mv ?? this.moves.breakRunL;
          else if (r.sl && r.t >= r.sl.ts) {
            // the slide / dive itself: the clip is stretched to last exactly as long as she's carried
            const m = this.moves[r.kind as 'slide' | 'dive'], [ta, tb] = this.char.trimOf(m.clip);
            mv = { ...m, speed: (tb - ta) / r.sl.Ts }; once = true;
          }
          else if (this.supRun && this.plan) mv = this.plan.mv;
          else mv = this.moves.run;
        }
        else {
          const moving = Math.abs(this.target - this.offset) > 0.03;
          const dirX = Math.sign(this.target - this.offset) * facingSign;
          // her left side: with auto-mirror the marker is in the other hand, so the clips play mirrored.
          // A step plays the clip that really carries her that way (mirrored: the opposite one flipped), never an idle while she travels.
          const herLeft = Math.sign(this.target || this.offset) * facingSign > 0;
          let mirrored = this.autoMirror && (this.out || moving) && herLeft;
          const flip = (c: string) => (c.endsWith('~M') ? c.slice(0, -2) : c + '~M');
          const sm = this.stanceMoves();
          // a walk across behind the bunker is one step from start to finish: it doesn't drop into the snap pose for
          // the last half metre, or flip to the mirrored clip as she passes the middle (both read as a hitch mid-stride)
          if (!moving || (this.stepLock && this.stepLock.dir !== dirX)) this.stepLock = null;
          if (this.smooth && this.stepLock) mirrored = this.stepLock.mirrored;
          const snap = moving && !(this.smooth && this.stepLock) && Math.abs(this.target - this.plantX) <= 0.48;
          if (snap) {
            // a snap: hips push out over planted feet, upper body already in the pose she's going to
            const pk = this.out ? (this.headPeek ? sm.head : sm.peek) : sm.tucked, key = this.out ? 'aim' : 'tucked';
            mv = mirrored ? { clip: flip(pk.clip), speed: pk.speed, key } : { ...pk, key };
          } else if (moving) {
            this.plantX = this.offset;
            if (!this.stepLock) this.stepLock = { mirrored, dir: dirX };
            const L = dirX > 0, nat = L ? sm.L : sm.R, opp = L ? sm.R : sm.L, k = L ? 'strafeL' : 'strafeR';
            mv = mirrored ? { clip: flip(opp.clip), speed: opp.speed, key: k } : { ...nat, key: k };
          } else if (this.out) { const pk = this.headPeek ? sm.head : sm.peek; mv = mirrored ? { clip: flip(pk.clip), speed: pk.speed, key: 'aim' } : { ...pk, key: 'aim' }; }
          else mv = { ...sm.tucked, key: 'tucked' };
        }
        const key = mv.key ?? ((Object.keys(this.moves) as BotState[]).find((k) => this.moves[k] === mv) ?? '');
        const tf = this.trans[this.mvKey + '>' + key]?.fade;
        this.mvKey = key;
        // stride matching: an in-place walk/run clip plays at (ground speed / the speed its legs cover), so the planted foot stays planted
        const baseClip = mv.clip.replace(/~M$/, ''), nat = STRIDE[baseClip];
        const rate = nat ? Math.min(2.4, this.groundSpeed / nat) : mv.speed;
        this.char.play(mv.clip, tf ?? mv.fade ?? 0.12, rate, once);
        // what her feet say she's doing vs what she's really doing
        let ix = 0, iz = 0;
        if (nat && STRIDE_DIR[baseClip]) {
          const d = STRIDE_DIR[baseClip], sx = mv.clip.endsWith('~M') ? -1 : 1, yaw = this.yaw(), c = Math.cos(yaw), sn = Math.sin(yaw);
          const lx = d[0] * sx * rate * nat, lz = d[1] * rate * nat; // her frame: x = her left, z = forward
          ix = lx * c + lz * sn; iz = -lx * sn + lz * c;       // to world
        }
        this.skate = Math.hypot(this.gv.x - ix, this.gv.y - iz);
      }
      if (this.dead > 0 && this.walkOff) {
        // walking off with a hand up: legs at the pace she's really moving
        const bc = this.moves.out.clip.replace(/~M$/, ''), nat = STRIDE[bc];
        if (nat) {
          const rate = Math.min(2.4, this.groundSpeed / nat), d = STRIDE_DIR[bc] ?? [0, 1], yaw = this.yaw();
          this.char.play(this.moves.out.clip, this.moves.out.fade ?? 0.25, rate);
          const lx = d[0] * rate * nat, lz = d[1] * rate * nat;
          this.skate = Math.hypot(this.gv.x - (lx * Math.cos(yaw) + lz * Math.sin(yaw)), this.gv.y - (-lx * Math.sin(yaw) + lz * Math.cos(yaw)));
        }
      }
      this.applyLegs(dt, facingSign);
      // planted feet: held where they were through a snap, then they shuffle back under her
      if (!this.run && this.dead <= 0 && this.cover) {
        if (Math.abs(this.target - this.offset) <= 0.03) this.plantX += (this.offset - this.plantX) * Math.min(1, dt * 4);
        const sh = Math.max(-0.45, Math.min(0.45, (this.plantX - this.offset) * facingSign));
        this.char.footShift = sh;
      } else { this.plantX = this.offset; this.char.footShift = 0; }
      this.lean += ((this.out && this.dead <= 0 && !this.run ? Math.sign(this.target) * (this.headPeek ? 1.6 : 1) : 0) - this.lean) * Math.min(1, dt * 12);
      this.char.update(dt, this.flinch, this.flash, this.lean, new THREE.Vector3(1, 0, 0));
      // in cover (or on the start line) she keeps her body and barrel out of the bunker: if anything sinks into it
      // she sits back by that much (quickly), and eases back in once she's clear (slowly)
      if (this.smooth && !this.run && this.dead <= 0 && dt > 0) {
        const at = this.startPos ? this.home : this.cover, sink = this.char.sinkInto(at);
        const need = Math.max(0, Math.min(0.6, this.standoff + sink + (sink > 0 ? 0.02 : -0.03)));
        this.standoff += (need - this.standoff) * (1 - Math.exp(-dt / (need > this.standoff ? 0.04 : 0.6)));
        // tucked, settled and still seen: get lower (a moment's grace so a passing angle doesn't flick her up and down)
        const settled = !this.out && !this.sup && !this.startPos && Math.abs(this.target - this.offset) < 0.03 && view;
        if (settled && view) {
          const head = this.char.root.getObjectByName('mixamorigHead')?.getWorldPosition(new THREE.Vector3());
          const seen = !!head && PeekBot.clearLine(view.eye, head);
          this.seenT = seen ? this.seenT + dt : 0;
          if (this.seenT > 0.2 && this.duck < 2) { this.duck++; this.seenT = 0; }
        } else if (this.out) { this.duck = 0; this.seenT = 0; }
      }
      this.caps = this.char.hitCapsules();
    }
  }
  private dead = 0;
  /** her hit areas this frame (from her bones) */
  private caps: { p0: THREE.Vector3; p1: THREE.Vector3; r: number }[] = [];
  /** eliminated in a round: walking off this way */
  /** where she walks when out: the way to the gate at her end, round bunkers and players */
  private walkOff: { x: number; z: number }[] | null = null;
  /** others on the field to walk round (set by the game) */
  avoidWalk: () => { x: number; z: number; r: number }[] = () => [];
  /** -1..1 upper-body lean toward world +x */
  lean = 0;

  /** a ball skipped off her hopper (from where it was fired, where it touched) */
  onGearBounce?: (from: THREE.Vector3, at: THREE.Vector3) => void;
  testSegment(a: THREE.Vector3, b: THREE.Vector3, r: number) {
    if (this.dead > 0 && !this.walkOff) return null; // already down (bonus balls still land while she walks off)
    if (this.char && this.caps.length) {
      let best: number | null = null;
      for (const c of this.caps) { const t = segmentVsCapsule(a, b, r, c.p0, c.p1, c.r); if (t !== null && (best === null || t < best)) best = t; }
      // her marker and hopper
      this.char.gun.updateMatrixWorld(true);
      let g = gearTest(a, b, r, this.char.gun.matrixWorld);
      if (g && g.part === 'hopperBounce') { this.onGearBounce?.(a, a.clone().lerp(b, g.t)); g = null; } // skipped off her hopper: a sound, no hit
      if (best !== null && !(g && g.t < best)) {
        // the capsules are only roughly her: confirm against her real surface (a ball through a gap misses)
        const len = a.distanceTo(b), S = this.char.surfaceHit(a, b, a.clone().lerp(b, best));
        if (!S) best = null; else best = Math.min(1, S.distanceTo(a) / len);
      }
      this.lastPart = g && (best === null || g.t < best) ? g.part : 'body';
      if (g && (best === null || g.t < best)) best = g.t;
      return best;
    }
    const p = this.group.position;
    const legs = segmentCapsule(a, b, r, p.x, p.z, 0.05, 0.85, 0.2);
    const top = segmentCapsule(a, b, r, p.x + this.lean * 0.32, p.z, 0.85, 1.75, 0.24);
    return legs === null ? top : top === null ? legs : Math.min(legs, top);
  }

  /** off between rounds (range / practice time) */
  hittable = true;
  /** time stamp for paint marks (the replay shows each one from when it landed) */
  paintClock = () => 0;
  /** where the last ball really met her (on her mesh, not her hit capsule) */
  impact: THREE.Vector3 | null = null;
  /** what the last ball that hit her landed on */
  lastPart: 'body' | GearPart = 'body';
  onHit(p?: THREE.Vector3, _owner?: number, dir?: THREE.Vector3, color?: THREE.Color) {
    if (this.lastPart === 'hopperBreak') { this.lastPart = 'body'; return; } // broke on the hopper's edge: sprays her goggles, not an out
    const onGear = this.lastPart === 'marker'; this.lastPart = 'body';
    if (onGear) { if (this.dead > 0 || !this.hittable) return; p = undefined; } // a break on the marker: out, no stain on her
    this.impact = p ? p.clone() : null;
    if (p && dir && color && this.char) this.impact = this.char.addPaint(p, dir, color, this.paintClock()) ?? this.impact;
    if (this.dead > 0 || !this.hittable) return;
    this.hits++; this.flash = 1; this.onHitCb?.();
    if (this.char && this.roundMode) {
      // eliminated: front-grip hand up, walk off to the nearest sideline
      this.dead = 1; this.run = null; this.startPos = null; this.target = this.offset; this.out = false;
      const p = this.group.position, g = exitGate(p.x, p.z); this.walkOff = planPath(p.x, p.z, g.x, g.z, this.avoidWalk());
      this.char.raise = true; this.char.play(this.moves.out.clip, this.moves.out.fade ?? 0.25, this.moves.out.speed);
    } else if (this.char) { this.dead = 3; this.run = null; this.target = this.offset; this.char.play(this.moves.death.clip, 0.1, this.moves.death.speed, true); }
    else this.flinch = 1;
  }
}
