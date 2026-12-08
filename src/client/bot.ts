// Practice opponent: tucks behind a bunker and pops out to either side.
// Greybox stand-in until the real bot (exposure-aware) and online play.
import * as THREE from 'three';
import { segmentCapsule, type HitTarget } from './paint';
import { BUNKERS } from '../shared/field';
import { applyKit, DESIGNS, PANTS_DESIGNS, type Kit, type DesignId, type PantsDesignId } from './kits';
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
/** Two-bone IK: shoulder fixed, elbow toward the pole, wrist to the target; w blends with the animation. */
function reach(upper: THREE.Bone, fore: THREE.Bone, hand: THREE.Bone, target: THREE.Vector3, pole: THREE.Vector3, w = 1) {
  const S = upper.getWorldPosition(new THREE.Vector3()), E = fore.getWorldPosition(new THREE.Vector3()), W = hand.getWorldPosition(new THREE.Vector3());
  const L1 = S.distanceTo(E), L2 = E.distanceTo(W);
  const goal = W.clone().lerp(target, w);
  const toT = goal.clone().sub(S); const d = Math.max(Math.abs(L1 - L2) + 1e-3, Math.min(L1 + L2 - 1e-3, toT.length()));
  const dir = toT.normalize();
  const pl = pole.clone().sub(S); pl.sub(dir.clone().multiplyScalar(pl.dot(dir))).normalize();
  const along = (L1 * L1 - L2 * L2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, L1 * L1 - along * along));
  aimBone(upper, E, S.clone().addScaledVector(dir, along).addScaledVector(pl, h));
  aimBone(fore, hand.getWorldPosition(new THREE.Vector3()), S.clone().addScaledVector(dir, d));
}

/** Damped spring on a loose-fabric bone: the tail lags, swings and settles; animations never key these bones. */
class Spring {
  private tail = new THREE.Vector3(); private prev = new THREE.Vector3(); private init = false;
  constructor(public bone: THREE.Bone, private tip: THREE.Object3D, private rest: THREE.Quaternion) {}
  step(dt: number, stiff: number, damp: number, grav: number) {
    const b = this.bone;
    b.quaternion.copy(this.rest); b.updateMatrixWorld(true);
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
    const ang = restDir.angleTo(cur), MAX = 0.85;
    if (ang > MAX) cur = restDir.clone().lerp(cur, MAX / ang).normalize();
    this.tail.copy(head).addScaledVector(cur, L);
    aimBone(b, restTail, this.tail);
  }
}

/** Bot setup saved from the clip viewer (same origin, so the game picks it up). */
export const BOT_GRIP_KEY = 'pxb.botgrip.v4', BOT_MOVES_KEY = 'pxb.botmoves.v1';
export type BotState = 'tucked' | 'aim' | 'strafeL' | 'strafeR' | 'death';
export const BOT_STATES: Record<BotState, { label: string; clip: string; speed: number }> = {
  tucked: { label: 'TUCKED', clip: 'idle', speed: 1 },
  aim: { label: 'AIMING (PEEKED OUT)', clip: 'idle_aiming', speed: 1 },
  strafeL: { label: 'STEP OUT LEFT', clip: 'walk_left', speed: 1 },
  strafeR: { label: 'STEP OUT RIGHT', clip: 'walk_right', speed: 1 },
  death: { label: 'HIT / ELIMINATED', clip: 'death_from_the_front', speed: 1 },
};
export type BotMoves = Record<BotState, { clip: string; speed: number }>;
export function loadBotMoves(): BotMoves {
  const d = Object.fromEntries(Object.entries(BOT_STATES).map(([k, v]) => [k, { clip: v.clip, speed: v.speed }])) as BotMoves;
  try { const s = localStorage.getItem(BOT_MOVES_KEY); if (s) Object.assign(d, JSON.parse(s)); } catch { /* storage unavailable */ }
  return d;
}
/** One- or two-handed per clip: one-handed leaves the left arm to the animation. */
export const BOT_CLIP_GRIP_KEY = 'pxb.botclipgrip.v1';
export type ClipGrip = Record<string, '1H' | '2H'>;
export function loadClipGrip(): ClipGrip {
  try { const s = localStorage.getItem(BOT_CLIP_GRIP_KEY); return s ? JSON.parse(s) : {}; } catch { return {}; }
}
export function saveClipGrip(g: ClipGrip) { try { localStorage.setItem(BOT_CLIP_GRIP_KEY, JSON.stringify(g)); } catch { /* ignore */ } }

export interface BotGrip { pos: number[]; quat: number[]; rightDelta?: { pos: number[]; quat: number[] }; right?: { pos: number[]; quat: number[] }; left?: { pos: number[]; quat: number[] }; ik?: { on: boolean; w: number }; curlR?: number; curlL?: number }
/** grips: one for all clips, plus per-clip overrides */
export interface GripSet { all: BotGrip | null; clips: Record<string, BotGrip> }
export function loadGripSet(): GripSet {
  try {
    const s = localStorage.getItem(BOT_GRIP_KEY); if (s) return { all: null, clips: {}, ...JSON.parse(s) };
    const old = localStorage.getItem('pxb.botgrip.v3'); if (old) return { all: JSON.parse(old), clips: {} };
  } catch { /* storage unavailable */ }
  return { all: null, clips: {} };
}
export function saveGripSet(g: GripSet) { try { localStorage.setItem(BOT_GRIP_KEY, JSON.stringify(g)); } catch { /* ignore */ } }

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
    // real-world height
    const h = new THREE.Box3().setFromObject(char).getSize(new THREE.Vector3()).y || 1;
    char.scale.setScalar(1.72 / h);
    this.root.add(char);
    char.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.frustumCulled = false; m.castShadow = true; const mat = (m.material as THREE.MeshStandardMaterial).clone(); m.material = mat; this.mats.push(mat); }
    });
    this.mixer = new THREE.AnimationMixer(char);
    for (const c of gltf.animations) this.actions.set(c.name, this.mixer.clipAction(c));
    for (const n of ['death_from_the_front', 'death_from_front_headshot', 'death_from_the_back']) {
      const a = this.actions.get(n); if (a) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
    }
    this.spine = B(char, 'Spine1');
    this.spines = ['Spine', 'Spine1', 'Spine2', 'Neck'].map((n) => B(char, n)).filter(Boolean);

    // marker held in her right hand (pistol grip in the palm); left hand reaches the front grip (set up in the aiming pose)
    const rh = B(char, 'RightHand'), rf = B(char, 'RightHandMiddle1');
    this.play('idle_aiming', 0); this.mixer.update(0.01); this.root.updateMatrixWorld(true);
    const gun = new THREE.Group(); marker.rotation.y = -Math.PI / 2; gun.add(marker); // barrel along +Z
    marker.updateMatrixWorld(true);
    // the marker's two grips, measured on the model (x along the barrel, y up): pistol grip and front grip
    this.gripPts = { R: new THREE.Vector3(-0.225, 0.05, 0).applyMatrix4(marker.matrix), L: new THREE.Vector3(-0.07, 0.045, 0).applyMatrix4(marker.matrix) };
    const R = rh.getWorldPosition(new THREE.Vector3()), F = rf.getWorldPosition(new THREE.Vector3());
    const palm = R.clone().lerp(F, 0.6);
    const fwd = new THREE.Vector3(0, 0, 1).transformDirection(this.root.matrixWorld).normalize();
    const up = new THREE.Vector3(0, 1, 0); const right = new THREE.Vector3().crossVectors(up, fwd).normalize(); up.crossVectors(fwd, right);
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, fwd));
    const world = new THREE.Matrix4().compose(palm.clone().sub(this.gripPts.R.clone().applyQuaternion(q)), q, new THREE.Vector3(1, 1, 1));
    // into the right hand's space (undo the character scale so the marker stays real size)
    rh.matrixWorld.clone().invert().multiply(world).decompose(gun.position, gun.quaternion, gun.scale);
    rh.add(gun);
    this.gun = gun; this.autoGrip = { pos: gun.position.clone(), quat: gun.quaternion.clone() };
    for (const n of ['LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand']) this.arm[n] = B(char, n);
    // hand targets live on the marker
    this.gun.updateMatrixWorld(true);
    const gq = gun.getWorldQuaternion(new THREE.Quaternion()).invert();
    for (const sd of ['R', 'L'] as const) {
      const t = new THREE.Object3D(); t.name = sd === 'R' ? 'RightHandTarget' : 'LeftHandTarget';
      t.position.copy(this.gripPts[sd]);
      t.quaternion.copy(gq.clone().multiply(this.arm[sd === 'R' ? 'RightHand' : 'LeftHand'].getWorldQuaternion(new THREE.Quaternion())));
      gun.add(t); this.targets[sd] = t;
    }
    this.leftTarget = this.targets.L;
    this.autoTargets = { R: { pos: this.targets.R.position.clone(), quat: this.targets.R.quaternion.clone() }, L: { pos: this.targets.L.position.clone(), quat: this.targets.L.quaternion.clone() } };
    char.traverse((o) => {
      const bn = o as THREE.Bone;
      if (bn.isBone && /^spr_/.test(bn.name) && !/_tip$/.test(bn.name)) {
        const tip = bn.children.find((c) => /_tip$/.test(c.name)); if (tip) this.springs.push(new Spring(bn, tip, bn.quaternion.clone()));
      }
      if (bn.isBone && /Hand(Thumb|Index|Middle|Ring|Pinky)[123]$/.test(bn.name)) (/LeftHand/.test(bn.name) ? this.fingersL : this.fingersR).push(bn);
    });
    this.chest = B(char, 'Spine2');
    this.gripSet = loadGripSet();
    this.applyGrip(this.gripFor(''), true);
    this.play('idle', 0);
  }

  gun!: THREE.Object3D;
  leftTarget!: THREE.Object3D;
  /** hand targets on the marker (gun space) */
  targets = {} as Record<'R' | 'L', THREE.Object3D>;
  gripPts!: Record<'R' | 'L', THREE.Vector3>;
  autoTargets!: Record<'R' | 'L', { pos: THREE.Vector3; quat: THREE.Quaternion }>;
  /** both hands reach their targets; weight blends with the clip's own arms */
  leftIK = { on: true, w: 1 };
  curl = { R: 0.55, L: 0.55 };
  /** per-clip one/two-handed (default two) */
  clipGrip: ClipGrip = loadClipGrip();
  private twoHand = 1; // eased 0..1 so switching clips doesn't snap the arm
  currentClip() { return this.cur?.getClip().name ?? ''; }
  /** put both hand targets back on the marker's grips (keeps their angles) */
  snapToGrips() { this.targets.L.position.copy(this.gripPts.L); }
  /** fabric spring feel: baggy by default */
  fabric = { stiff: 0.07, damp: 0.12, grav: 3 };
  private arm: Record<string, THREE.Bone> = {};
  private springs: Spring[] = [];
  private fingersL: THREE.Bone[] = []; private fingersR: THREE.Bone[] = [];
  chest!: THREE.Bone;
  gripSet!: GripSet;
  /** right hand moved off the clip's pose: offset in chest space */
  rightDelta = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
  /** the right hand where the clip put it this frame (for the editor's handle) */
  animHand = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
  /** while editing, no easing toward the saved grip */
  editing = false;
  private goal: BotGrip | null = null;
  private gripClip = '\u0000';
  /** the grip in force for a clip: its own override, else the all-clips grip, else automatic */
  gripFor(clip: string): BotGrip {
    return this.gripSet.clips[clip] ?? this.gripSet.all ?? this.autoGripData();
  }
  autoGripData(): BotGrip {
    const L = this.autoTargets.L;
    return { pos: this.autoGrip.pos.toArray(), quat: this.autoGrip.quat.toArray(), rightDelta: { pos: [0, 0, 0], quat: [0, 0, 0, 1] }, left: { pos: L.pos.toArray(), quat: L.quat.toArray() }, ik: { on: true, w: 1 }, curlR: 0.55, curlL: 0.55 };
  }
  applyGrip(g: BotGrip, instant = false) {
    this.goal = g;
    if (!instant) return;
    this.gun.position.fromArray(g.pos); this.gun.quaternion.fromArray(g.quat);
    if (g.left) { this.targets.L.position.fromArray(g.left.pos); this.targets.L.quaternion.fromArray(g.left.quat); }
    this.rightDelta.pos.fromArray(g.rightDelta?.pos ?? [0, 0, 0]); this.rightDelta.quat.fromArray(g.rightDelta?.quat ?? [0, 0, 0, 1]);
    if (g.ik) this.leftIK = { ...g.ik };
    this.curl = { R: g.curlR ?? 0.55, L: g.curlL ?? 0.55 };
  }
  /** ease the live grip toward the goal (clip changes glide instead of snapping) */
  private easeGrip(k: number) {
    const g = this.goal; if (!g || this.editing) return;
    const v = new THREE.Vector3(), q = new THREE.Quaternion();
    this.gun.position.lerp(v.fromArray(g.pos), k); this.gun.quaternion.slerp(q.fromArray(g.quat), k);
    if (g.left) { this.targets.L.position.lerp(v.fromArray(g.left.pos), k); this.targets.L.quaternion.slerp(q.fromArray(g.left.quat), k); }
    this.rightDelta.pos.lerp(v.fromArray(g.rightDelta?.pos ?? [0, 0, 0]), k); this.rightDelta.quat.slerp(q.fromArray(g.rightDelta?.quat ?? [0, 0, 0, 1]), k);
    if (g.ik) this.leftIK = { on: g.ik.on, w: this.leftIK.w + (g.ik.w - this.leftIK.w) * k };
    this.curl.R += ((g.curlR ?? 0.55) - this.curl.R) * k; this.curl.L += ((g.curlL ?? 0.55) - this.curl.L) * k;
  }
  gripData(): BotGrip {
    const t = (o: THREE.Object3D) => ({ pos: o.position.toArray(), quat: o.quaternion.toArray() });
    return { pos: this.gun.position.toArray(), quat: this.gun.quaternion.toArray(), rightDelta: { pos: this.rightDelta.pos.toArray(), quat: this.rightDelta.quat.toArray() }, left: t(this.targets.L), ik: { ...this.leftIK }, curlR: this.curl.R, curlL: this.curl.L };
  }
  /** editor: keep the live (edited) grip instead of easing back to the saved one */
  holdCurrent() { this.goal = this.gripData(); }
  /** editor: put the right hand at this world pose (stored as an offset from the clip's pose) */
  setRightHandWorld(pos: THREE.Vector3, quat: THREE.Quaternion) {
    const cq = this.chest.getWorldQuaternion(new THREE.Quaternion()), ci = cq.clone().invert();
    this.rightDelta.pos.copy(pos).sub(this.animHand.pos).applyQuaternion(ci).divideScalar(this.root.children[0].scale.x || 1);
    this.rightDelta.quat.copy(ci.clone().multiply(quat).multiply(this.animHand.quat.clone().invert()).multiply(cq));
  }
  /** the grip worked out from her hands, for resetting */
  autoGrip!: { pos: THREE.Vector3; quat: THREE.Quaternion };
  clipNames() { return [...this.actions.keys()]; }
  play(name: string, fade = 0.2, speed = 1, once = false) {
    const a = this.actions.get(name); if (!a) return;
    a.timeScale = speed;
    if (once) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
    if (a === this.cur) return;
    a.reset().setEffectiveWeight(1).play();
    if (this.cur) this.cur.crossFadeTo(a, fade, false);
    this.cur = a;
  }

  /** lean: -1..1 in world terms along `side` (unit, horizontal): tilt the upper body out past the edge */
  /** bones changed after the mixer this frame, with their clip values, so the next frame starts clean
   *  (clips that don't key a bone leave our changes in place, and they would pile up) */
  private touched = new Map<THREE.Object3D, THREE.Quaternion>();
  private touch(b: THREE.Object3D) { if (!this.touched.has(b)) this.touched.set(b, b.quaternion.clone()); }
  update(dt: number, flinch: number, flash: number, lean = 0, side?: THREE.Vector3) {
    for (const [b, q] of this.touched) b.quaternion.copy(q);
    this.touched.clear();
    this.mixer.update(dt);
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
    // grip for this clip (eased), then the right hand off the clip's pose by its offset
    if (this.currentClip() !== this.gripClip) { this.gripClip = this.currentClip(); this.applyGrip(this.gripFor(this.gripClip)); }
    this.easeGrip(dt > 0 ? Math.min(1, dt * 10) : 1);
    {
      const a = this.arm, rh = a.RightHand;
      rh.getWorldPosition(this.animHand.pos); rh.getWorldQuaternion(this.animHand.quat);
      const d = this.rightDelta;
      if (d.pos.lengthSq() > 1e-10 || Math.abs(d.quat.w) < 0.99999) {
        this.touch(a.RightArm); this.touch(a.RightForeArm); this.touch(rh);
        const cq = this.chest.getWorldQuaternion(new THREE.Quaternion());
        const scale = this.root.children[0].scale.x || 1;
        const P = this.animHand.pos.clone().add(d.pos.clone().multiplyScalar(scale).applyQuaternion(cq));
        const Q = cq.clone().multiply(d.quat).multiply(cq.clone().invert()).multiply(this.animHand.quat);
        const side = new THREE.Vector3(1, 0, 0).transformDirection(this.root.matrixWorld);
        const pole = a.RightForeArm.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, -0.35, 0)).addScaledVector(side, -0.25);
        reach(a.RightArm, a.RightForeArm, rh, P, pole, 1);
        rh.quaternion.copy(rh.parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(Q));
        rh.updateMatrixWorld(true);
      }
    }
    // both hands onto the marker
    const want2 = (this.clipGrip[this.currentClip()] ?? '2H') === '2H' ? 1 : 0;
    this.twoHand += (want2 - this.twoHand) * Math.min(1, dt > 0 ? dt * 8 : 1);
    if (this.leftIK.on && this.leftIK.w * this.twoHand > 0.001) {
      const a = this.arm, w = this.leftIK.w * this.twoHand;
      const side = new THREE.Vector3(1, 0, 0).transformDirection(this.root.matrixWorld); // her left
      for (const sd of ['L'] as const) { // the right hand holds the marker; only the left reaches
        const S = 'Left', tgt = this.targets[sd];
        this.touch(this.arm.LeftArm); this.touch(this.arm.LeftForeArm); this.touch(this.arm.LeftHand);
        const pole = a[S + 'ForeArm'].getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, -0.35, 0)).addScaledVector(side, 0.25);
        reach(a[S + 'Arm'], a[S + 'ForeArm'], a[S + 'Hand'], tgt.getWorldPosition(new THREE.Vector3()), pole, w);
        const cur = a[S + 'Hand'].getWorldQuaternion(new THREE.Quaternion()).slerp(tgt.getWorldQuaternion(new THREE.Quaternion()), w);
        a[S + 'Hand'].quaternion.copy(a[S + 'Hand'].parent!.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(cur));
        a[S + 'Hand'].updateMatrixWorld(true);
      }
    }
    // wrap the fingers round the grips
    const curlE = new THREE.Euler();
    for (const [list, amt, sgn] of [[this.fingersR, this.curl.R, 1], [this.fingersL, this.curl.L, -1]] as const) {
      if (!amt) continue;
      for (const f of list) { this.touch(f); const thumb = /Thumb/.test(f.name); curlE.set(0, 0, sgn * amt * (thumb ? 0.5 : 1.3)); f.quaternion.multiply(new THREE.Quaternion().setFromEuler(curlE)); }
    }
    // a quick flinch on top of whatever is playing
    if (this.spine && flinch > 0) this.touch(this.spine);
    if (this.spine && flinch > 0) this.spine.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-flinch * 0.35, 0, 0)));
    for (const m of this.mats) m.emissive.setRGB(flash, flash * 0.3, flash * 0.6);
    // loose fabric last, after everything that moves the body
    if (dt > 0) { this.root.updateMatrixWorld(true); for (const sp of this.springs) sp.step(dt, this.fabric.stiff, this.fabric.damp, this.fabric.grav); }
  }
}

export class PeekBot implements HitTarget {
  group = new THREE.Group();
  private body: THREE.Mesh;
  private offset = 0; private target = 0; private timer = 1.5; private out = false;
  private flash = 0;
  hits = 0;
  onHitCb?: () => void;

  constructor(scene: THREE.Scene, private homeX: number, homeZ: number, private peekDist = 0.35) {
    const mat = new THREE.MeshToonMaterial({ color: 0x2c4f86 });
    this.body = new THREE.Mesh(new THREE.CapsuleGeometry(0.27, 1.15, 6, 12), mat);
    this.body.position.y = 0.85;
    const mask = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.16, 0.12), new THREE.MeshToonMaterial({ color: 0x111111 }));
    mask.position.set(0, 1.55, 0.2);
    const hopper = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 0.26), new THREE.MeshToonMaterial({ color: 0xeeeeee }));
    hopper.position.set(-0.12, 1.4, 0.38);
    this.group.add(this.body, mask, hopper);
    // tuck in behind the middle of the nearest bunker; peeks step to just inside its edge
    const near = BUNKERS.reduce((a, b) => (Math.hypot(b.x - homeX, b.z - homeZ) < Math.hypot(a.x - homeX, a.z - homeZ) ? b : a));
    if (Math.hypot(near.x - homeX, near.z - homeZ) < 2.5) {
      this.homeX = near.x;
      this.peekDist = Math.max(0.2, near.hx - 0.05); // step to the edge; the lean puts head, shoulder and marker out
      homeZ = near.z + Math.sign(homeZ - near.z || -1) * (near.hz + 0.45);
    }
    this.group.position.set(this.homeX, 0, homeZ);
    scene.add(this.group);
    // swap the greybox for the character once she loads
    const ld = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    Promise.all([ld.loadAsync('models/player_f.glb'), ld.loadAsync('models/marker_tp.glb')]).then(([c, m]) => {
      this.char = new BotBody(c, m.scene);
      applyKit(c.scene, this.kit);
      for (const o of [this.body, mask, hopper]) o.visible = false;
      this.group.add(this.char.root);
    }).catch((e) => console.warn('bot character failed to load', e));
  }
  private char: BotBody | null = null;
  /** which clip plays for each thing she does (set in the clip viewer) */
  moves = loadBotMoves();
  /** what she wears: the other team's kit (set by the game) */
  kit: Kit = { team: 'blue', design: 'chevron', number: 23, pants: 'bolt', combo: 0 };
  setKit(k: Kit) { this.kit = k; if (this.char) applyKit(this.char.root, k); }
  private time = 0; private flinch = 0;

  update(dt: number, faceX: number, faceZ: number) {
    if (this.dead <= 0) this.timer -= dt;
    if (this.timer <= 0 && this.dead <= 0) {
      if (this.out) { this.target = 0; this.out = false; this.timer = 0.9 + Math.random() * 1.8; }
      else { this.target = (Math.random() < 0.5 ? -1 : 1) * this.peekDist; this.out = true; this.timer = 0.5 + Math.random() * 0.8; }
    }
    const rate = this.out ? 1 / 0.15 : 1 / 0.1;
    const d = this.target - this.offset;
    this.offset += Math.sign(d) * Math.min(Math.abs(d), rate * this.peekDist * dt);
    this.group.position.x = this.homeX + this.offset;
    this.group.lookAt(faceX, 0, faceZ);
    this.flash = Math.max(0, this.flash - dt * 3);
    this.time += dt; this.flinch = Math.max(0, this.flinch - dt * 4);
    if (this.char) {
      if (this.dead > 0) {
        this.dead -= dt;
        if (this.dead <= 0) {
          this.offset = 0; this.target = 0; this.out = false; this.timer = 1;
          // back in with the next design in her team's set
          const ds = Object.keys(DESIGNS) as DesignId[];
          const ps = Object.keys(PANTS_DESIGNS) as PantsDesignId[];
          this.setKit({ ...this.kit, design: ds[(ds.indexOf(this.kit.design) + 1) % ds.length], pants: ps[(ps.indexOf(this.kit.pants) + 1) % ps.length] });
        }
      } else {
        // strafe out / back, aim while out, rifle idle while tucked
        const moving = Math.abs(this.target - this.offset) > 0.03;
        // her own left/right: she faces you, so moving +x on the field is her left when you're at +z
        const facingSign = Math.sign(faceZ - this.group.position.z) || 1;
        const dirX = Math.sign(this.target - this.offset) * facingSign;
        // tucked: rifle idle. Peeking: aim, a quick side-step to the edge, then lean the upper body out
        const mv = this.moves[this.out ? 'aim' : moving ? (dirX > 0 ? 'strafeL' : 'strafeR') : 'tucked'];
        this.char.play(mv.clip, 0.12, mv.speed);
      }
      this.lean += ((this.out && this.dead <= 0 ? Math.sign(this.target) : 0) - this.lean) * Math.min(1, dt * 12);
      this.char.update(dt, this.flinch, this.flash, this.lean, new THREE.Vector3(1, 0, 0));
    }
  }
  private dead = 0;
  /** -1..1 upper-body lean toward world +x */
  lean = 0;

  testSegment(a: THREE.Vector3, b: THREE.Vector3, r: number) {
    if (this.dead > 0) return null; // already down
    const p = this.group.position;
    const legs = segmentCapsule(a, b, r, p.x, p.z, 0.05, 0.85, 0.2);
    const top = segmentCapsule(a, b, r, p.x + this.lean * 0.32, p.z, 0.85, 1.75, 0.24);
    return legs === null ? top : top === null ? legs : Math.min(legs, top);
  }

  onHit() {
    if (this.dead > 0) return;
    this.hits++; this.flash = 1; this.onHitCb?.();
    if (this.char) { this.dead = 3; this.target = this.offset; this.char.play(this.moves.death.clip, 0.1, this.moves.death.speed, true); }
    else this.flinch = 1;
  }
}
