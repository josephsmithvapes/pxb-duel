// Hands anchored to the marker.
//
// The marker is taken off the right-hand bone and becomes the thing that moves. Each hand
// has an anchor on the marker (position + rotation of the wrist, in marker space) and the
// arms reach it with two-bone IK every frame. Animations then only move the marker or the
// anchors, and the hands stay exactly on the grips.
import defaultGrip from './grip-default.json';
import * as THREE from 'three';

export type Side = 'R' | 'L';
export interface Anchor {
  pos: [number, number, number];
  quat: [number, number, number, number];
  curl: number; // degrees added to the three fingers that wrap the grip
  index: number; // degrees added to the index finger (trigger finger on the right)
  thumb: number; // degrees added to the thumb
  on: boolean; // false = hand lets go (e.g. left hand during a pod swap)
  sign?: number; // which way 'curl' bends the fingers on this rig (+1 / -1)
  /** per-knuckle extra rotation in degrees: [bend, spread, twist], keyed like 'Index1'..'Thumb3' */
  joints?: Record<string, [number, number, number]>;
  /** fingers start from the flat open bind pose instead of the hold pose */
  open?: boolean;
  /** elbow aim point in the rig root's space (the elbow swings toward it); default = the hold pose's elbow */
  elbow?: [number, number, number];
  /** shoulder offset from its hold position, in the rig root's space */
  shoulder?: [number, number, number];
  /** which grip this setup is for: one hand on the marker or two */
  grip?: '1h' | '2h';
  /** degrees the elbow is rolled round the shoulder-to-wrist line (swings it round the arm) */
  elbowRoll?: number;
  /** degrees the upper arm is twisted about its own length */
  upperTwist?: number;
}

export const FINGER_NAMES = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'] as const;
export const JOINT_KEYS = FINGER_NAMES.flatMap((f) => [1, 2, 3].map((n) => f + n));
export type Anchors = Record<Side, Anchor>;

export const ANCHOR_KEY = 'pxb.anchors.v1';

/** The committed default grip (grip-default.json, exported from the anchors editor): used on any device that has no grip saved of its own. */
const DEFAULT_GRIP = (defaultGrip as unknown as { anchors: Anchors }).anchors;
export function loadSavedAnchors(): Anchors | null {
  try { const s = localStorage.getItem(ANCHOR_KEY); if (s) return JSON.parse(s); } catch { /* storage unavailable */ }
  return structuredClone(DEFAULT_GRIP);
}
export function saveAnchors(a: Anchors) { try { localStorage.setItem(ANCHOR_KEY, JSON.stringify(a)); } catch { /* storage unavailable */ } }

const FINGERS = ['Index', 'Middle', 'Ring', 'Pinky', 'Thumb'] as const;

interface Arm {
  upper: THREE.Bone; fore: THREE.Bone; hand: THREE.Bone;
  pole: THREE.Vector3; // elbow hint in the rig root's space
  fingers: Record<string, THREE.Bone[]>;
  fingerRest: Map<THREE.Bone, THREE.Quaternion>;
  fingerBind: Map<THREE.Bone, THREE.Quaternion>; // flat open hand (the skin's bind pose)
  upperPos0: THREE.Vector3; shoulder0: THREE.Vector3; // shoulder rest, local and in the root's space
  restHand: THREE.Quaternion; restFore: THREE.Quaternion; restUpper: THREE.Quaternion;
}

export class HandRig {
  gun: THREE.Object3D; // the marker (with hopper); move this to animate
  root: THREE.Object3D;
  anchors!: Anchors;
  defaults!: Anchors;
  private arms = {} as Record<Side, Arm>;
  /** new-arm bone axes vs the old arms': grips authored on one look the same on the other */
  retarget: { hand: Record<Side, THREE.Quaternion>; finger: Map<string, THREE.Quaternion> } | null = null;
  curlSign: Record<Side, number> = { R: -1, L: -1 };
  /** a hand placed in eye space instead of on the marker (e.g. braced on the bunker), blended by w */
  /** mirrorW blends this hand's own finger shape (0) toward the other hand's shape mirrored (1), using mirrorAnchor's settings */
  free: Record<Side, { anchor: Anchor; w: number; mirrorFrom?: Side; mirrorW?: number; mirrorAnchor?: Anchor } | null> = { R: null, L: null };
  /** per finger bone: left frame = Mx * right frame * C (bind pose), keyed like 'Index2' */
  private fingerMirror = new Map<string, THREE.Matrix4>();
  private armNode: THREE.Object3D | null = null; private armRest = new THREE.Matrix4(); private armMirror = new THREE.Matrix4();
  /** 0 = arms as modelled (right-handed), 1 = arms mirrored across the screen (left-handed): shoulders swap sides */
  setHanded(t: number) {
    const a = this.armNode; if (!a) return;
    const p0 = new THREE.Vector3(), q0 = new THREE.Quaternion(), s0 = new THREE.Vector3(), p1 = new THREE.Vector3(), q1 = new THREE.Quaternion(), s1 = new THREE.Vector3();
    this.armRest.decompose(p0, q0, s0); this.armMirror.decompose(p1, q1, s1);
    a.position.copy(p0.lerp(p1, t)); a.quaternion.copy(q0.slerp(q1, t)); a.scale.copy(s0.lerp(s1, t));
    a.updateMatrixWorld(true);
  }
  /** left-hand frame = Mx * right-hand frame * handMirror (from the bind pose); used to mirror holds */
  handMirror = new THREE.Matrix4(); handMirrorInv = new THREE.Matrix4();

  /** Call after the hold pose has been applied once, so defaults match the current look. */
  constructor(root: THREE.Object3D, swap?: { retarget?: { hand: Record<Side, THREE.Quaternion>; finger: Map<string, THREE.Quaternion> }; hints: Record<Side, THREE.Vector3>; holds: Record<Side, { pos: [number, number, number]; quat: [number, number, number, number] }> }) {
    const elbowHints = swap?.hints;
    this.retarget = swap?.retarget ?? null;
    this.root = root;
    const find = (suffix: string) => {
      let hit: THREE.Bone | undefined;
      root.traverse((o) => { if (!hit && (o as THREE.Bone).isBone && o.name.endsWith(suffix)) hit = o as THREE.Bone; });
      if (!hit) throw new Error('bone not found: ' + suffix);
      return hit;
    };
    const marker = root.getObjectByName('Marker');
    if (!marker) throw new Error('Marker node not found');
    root.updateMatrixWorld(true);
    // take the marker off the hand bone, keeping where it is
    this.gun = new THREE.Group(); this.gun.name = 'GunRoot';
    marker.parent!.updateMatrixWorld(true);
    const gunWorld = marker.matrixWorld.clone();
    root.add(this.gun);
    this.gun.matrix.copy(new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(gunWorld));
    this.gun.matrix.decompose(this.gun.position, this.gun.quaternion, this.gun.scale);
    this.gun.updateMatrixWorld(true);
    this.gun.attach(marker);

    const defaults = {} as Anchors;
    for (const side of ['R', 'L'] as Side[]) {
      const pre = side === 'R' ? 'Right' : 'Left';
      const hand = find(pre + 'Hand'), fore = find(pre + 'ForeArm'), upper = find(pre + 'Arm');
      const fingers: Record<string, THREE.Bone[]> = {};
      const fingerRest = new Map<THREE.Bone, THREE.Quaternion>();
      for (const f of FINGERS) {
        fingers[f] = [1, 2, 3].map((n) => find(pre + 'Hand' + f + n));
        for (const b of fingers[f]) fingerRest.set(b, b.quaternion.clone());
      }
      // elbow hint: where the elbow is in the hold pose, pushed a little further out
      const e = fore.getWorldPosition(new THREE.Vector3()), s = upper.getWorldPosition(new THREE.Vector3()), w = hand.getWorldPosition(new THREE.Vector3());
      const mid = s.clone().add(w).multiplyScalar(0.5);
      const pole = e.clone().add(e.clone().sub(mid).multiplyScalar(1.5));
      const hint = elbowHints?.[side];
      this.arms[side] = {
        upper, fore, hand, pole: hint ? hint.clone() : this.root.worldToLocal(pole), fingers, fingerRest, fingerBind: new Map(),
        upperPos0: upper.position.clone(), shoulder0: this.root.worldToLocal(s.clone()),
        restHand: hand.quaternion.clone(), restFore: fore.quaternion.clone(), restUpper: upper.quaternion.clone(),
      };
      // anchor = the hand's current transform in marker space
      const rel = new THREE.Matrix4().copy(this.gun.matrixWorld).invert().multiply(hand.matrixWorld);
      const p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
      rel.decompose(p, q, sc);
      const h = swap?.holds[side]; // swapped-in arms start in a T-pose: take the hold from the arms they replaced
      defaults[side] = { pos: h ? h.pos : [p.x, p.y, p.z], quat: h ? h.quat : [q.x, q.y, q.z, q.w], curl: 0, index: 0, thumb: 0, on: true };
    }
    this.defaults = defaults;
    this.anchors = structuredClone(defaults);

    // how the left hand bone's frame mirrors the right's, from the bind pose
    let skinned: THREE.SkinnedMesh | undefined;
    root.traverse((o) => { if (!skinned && (o as THREE.SkinnedMesh).isSkinnedMesh) skinned = o as THREE.SkinnedMesh; });
    if (skinned) {
      const sk = skinned.skeleton;
      const bind = (b: THREE.Bone) => new THREE.Matrix4().extractRotation(sk.boneInverses[sk.bones.indexOf(b)].clone().invert());
      // flat open hand: each finger bone's local rotation in the bind pose
      const bindQ = (b: THREE.Bone) => { const q = new THREE.Quaternion(); sk.boneInverses[sk.bones.indexOf(b)].clone().invert().decompose(new THREE.Vector3(), q, new THREE.Vector3()); return q; };
      for (const sd of ['R', 'L'] as Side[]) for (const f of FINGERS) {
        let par: THREE.Bone = this.arms[sd].hand;
        for (const b of this.arms[sd].fingers[f]) {
          if (sk.bones.includes(b) && sk.bones.includes(par)) this.arms[sd].fingerBind.set(b, bindQ(par).invert().multiply(bindQ(b)));
          par = b;
        }
      }
      const Rr = bind(this.arms.R.hand), Rl = bind(this.arms.L.hand);
      // the rig's own symmetry plane in bind space (it is not the x = 0 plane: the arms sit rotated)
      const bpos = (b: THREE.Bone) => new THREE.Vector3().setFromMatrixPosition(sk.boneInverses[sk.bones.indexOf(b)].clone().invert());
      const nrm = new THREE.Vector3();
      const pairs: [THREE.Bone, THREE.Bone][] = [[this.arms.R.hand, this.arms.L.hand]];
      for (const f of FINGERS) for (let n = 0; n < 3; n++) pairs.push([this.arms.R.fingers[f][n], this.arms.L.fingers[f][n]]);
      for (const [r, l] of pairs) nrm.add(bpos(r).sub(bpos(l)).normalize());
      nrm.normalize();
      const Mx = new THREE.Matrix4().set(
        1 - 2 * nrm.x * nrm.x, -2 * nrm.x * nrm.y, -2 * nrm.x * nrm.z, 0,
        -2 * nrm.y * nrm.x, 1 - 2 * nrm.y * nrm.y, -2 * nrm.y * nrm.z, 0,
        -2 * nrm.z * nrm.x, -2 * nrm.z * nrm.y, 1 - 2 * nrm.z * nrm.z, 0,
        0, 0, 0, 1);
      this.handMirror = Mx.clone().multiply(Rr).invert().multiply(Rl);
      this.handMirrorInv = this.handMirror.clone().invert();
      // the same plane in the rig root's space, to swap the shoulders when the marker switches hands
      {
        // swap plane: the perpendicular bisector of the two shoulders as they sit in the hold
        root.updateMatrixWorld(true);
        const inRoot = (o: THREE.Object3D) => root.worldToLocal(o.getWorldPosition(new THREE.Vector3()));
        const sr = inRoot(this.arms.R.upper), sl = inRoot(this.arms.L.upper);
        const n2 = sr.clone().sub(sl).normalize(), c = sr.clone().add(sl).multiplyScalar(0.5);
        const refl = new THREE.Matrix4().set(
          1 - 2 * n2.x * n2.x, -2 * n2.x * n2.y, -2 * n2.x * n2.z, 0,
          -2 * n2.y * n2.x, 1 - 2 * n2.y * n2.y, -2 * n2.y * n2.z, 0,
          -2 * n2.z * n2.x, -2 * n2.z * n2.y, 1 - 2 * n2.z * n2.z, 0, 0, 0, 0, 1);
        const S = new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(refl).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
        let arm: THREE.Object3D = this.arms.R.upper; while (arm.parent && arm.parent !== root) arm = arm.parent;
        this.armNode = arm; arm.updateMatrix();
        this.armRest = arm.matrix.clone();
        this.armMirror = new THREE.Matrix4().makeScale(-1, 1, 1).multiply(S).multiply(this.armRest);
      }
      for (const f of FINGERS) for (let n = 0; n < 3; n++) {
        const r = bind(this.arms.R.fingers[f][n]), l = bind(this.arms.L.fingers[f][n]);
        this.fingerMirror.set(f + (n + 1), Mx.clone().multiply(r).invert().multiply(l));
      }
    }
  }

  setAnchors(a: Anchors | null) { this.anchors = a ? structuredClone(a) : structuredClone(this.defaults); }

  /** Marker-space anchor -> world matrix. */
  anchorWorld(side: Side, out = new THREE.Matrix4()) {
    const a = this.anchors[side];
    out.compose(new THREE.Vector3(...a.pos), new THREE.Quaternion(...a.quat), new THREE.Vector3(1, 1, 1));
    return out.premultiply(this.gun.matrixWorld);
  }

  private tmp = { s: new THREE.Vector3(), e: new THREE.Vector3(), w: new THREE.Vector3(), t: new THREE.Vector3(), p: new THREE.Vector3(), q: new THREE.Quaternion(), pq: new THREE.Quaternion(), m: new THREE.Matrix4() };

  private setWorldQuat(bone: THREE.Bone, wq: THREE.Quaternion) {
    bone.parent!.getWorldQuaternion(this.tmp.pq);
    bone.quaternion.copy(this.tmp.pq.invert().multiply(wq));
    bone.updateMatrixWorld(true);
  }

  /** Rotate `bone` so the direction from `from` to `to` (world) swings onto `target`. */
  private aim(bone: THREE.Bone, from: THREE.Vector3, to: THREE.Vector3, target: THREE.Vector3) {
    const u = to.clone().sub(from).normalize(), v = target.clone().sub(from).normalize();
    const dq = new THREE.Quaternion().setFromUnitVectors(u, v);
    const wq = bone.getWorldQuaternion(new THREE.Quaternion());
    this.setWorldQuat(bone, dq.multiply(wq));
  }

  solve() {
    this.root.updateMatrixWorld(true);
    for (const side of ['R', 'L'] as Side[]) {
      const arm = this.arms[side], a = this.anchors[side];
      // start each frame from the hold pose so the solve never drifts
      arm.upper.quaternion.copy(arm.restUpper); arm.fore.quaternion.copy(arm.restFore); arm.hand.quaternion.copy(arm.restHand);
      arm.upper.position.copy(arm.upperPos0);
      if (a.shoulder && arm.upper.parent) {
        arm.upper.parent.updateMatrixWorld(true);
        arm.upper.position.copy(arm.upper.parent.worldToLocal(this.root.localToWorld(arm.shoulder0.clone().add(new THREE.Vector3(...a.shoulder)))));
      }
      arm.upper.updateMatrixWorld(true);
      const fr = this.free[side];
      const fw = fr ? Math.max(0, Math.min(1, fr.w)) : 0;
      if (!a.on && fw <= 0) { this.applyFingers(side); continue; }

      let target = this.anchorWorld(side, this.tmp.m);
      if (fw > 0) {
        const ft = new THREE.Matrix4().compose(new THREE.Vector3(...fr!.anchor.pos), new THREE.Quaternion(...fr!.anchor.quat), new THREE.Vector3(1, 1, 1)).premultiply(this.root.matrixWorld);
        if (fw >= 1 || !a.on) target = ft;
        else {
          const p0 = new THREE.Vector3(), q0 = new THREE.Quaternion(), p1 = new THREE.Vector3(), q1 = new THREE.Quaternion(), sc = new THREE.Vector3();
          target.decompose(p0, q0, sc); ft.decompose(p1, q1, sc);
          target = new THREE.Matrix4().compose(p0.lerp(p1, fw), q0.slerp(q1, fw), new THREE.Vector3(1, 1, 1));
        }
      }
      const T = new THREE.Vector3().setFromMatrixPosition(target);
      const S = arm.upper.getWorldPosition(new THREE.Vector3());
      const E = arm.fore.getWorldPosition(new THREE.Vector3());
      const W = arm.hand.getWorldPosition(new THREE.Vector3());
      const L1 = S.distanceTo(E), L2 = E.distanceTo(W);
      const toT = T.clone().sub(S);
      const d = Math.max(Math.abs(L1 - L2) + 1e-3, Math.min(L1 + L2 - 1e-3, toT.length()));
      const dir = toT.normalize();
      // left-handed hold: use the other arm's elbow hint, mirrored across the screen centre
      const src = fr?.mirrorFrom && fr.mirrorFrom !== side && (fr.mirrorW ?? 1) > 0.5 ? this.poleOf(fr.mirrorFrom).multiply(new THREE.Vector3(-1, 1, 1)) : this.poleOf(side);
      const pole = this.root.localToWorld(src).sub(S);
      pole.sub(dir.clone().multiplyScalar(pole.dot(dir))).normalize();
      if (a.elbowRoll) pole.applyAxisAngle(dir, THREE.MathUtils.degToRad(a.elbowRoll));
      const along = (L1 * L1 - L2 * L2 + d * d) / (2 * d);
      const h = Math.sqrt(Math.max(0, L1 * L1 - along * along));
      const Enew = S.clone().addScaledVector(dir, along).addScaledVector(pole, h);
      const Tc = S.clone().addScaledVector(dir, d);

      this.aim(arm.upper, S, E, Enew);
      if (a.upperTwist) { // twist the upper arm about its own length; the elbow sits on that line so it stays put
        const ax = Enew.clone().sub(S).normalize(), uq = arm.upper.getWorldQuaternion(new THREE.Quaternion());
        this.setWorldQuat(arm.upper, new THREE.Quaternion().setFromAxisAngle(ax, THREE.MathUtils.degToRad(a.upperTwist)).multiply(uq));
      }
      const E2 = arm.fore.getWorldPosition(new THREE.Vector3()), W2 = arm.hand.getWorldPosition(new THREE.Vector3());
      this.aim(arm.fore, E2, W2, Tc);
      // hand takes the anchor's rotation exactly
      const hq = new THREE.Quaternion().setFromRotationMatrix(target); if (this.retarget) hq.multiply(this.retarget.hand[side]);
      this.setWorldQuat(arm.hand, hq);
      this.applyFingers(side);
    }
  }

  /** Finger local rotations a hand would have for these settings (without touching the bones). */
  private fingerQuats(side: Side, a: Anchor): Map<string, THREE.Quaternion> {
    const arm = this.arms[side], sgn = this.anchors[side].sign ?? this.curlSign[side];
    const e = new THREE.Euler(), D = THREE.MathUtils.degToRad, out = new Map<string, THREE.Quaternion>();
    // bend (local X, same axis as curl), twist (along the bone, local Y), spread (local Z)
    const rot = (key: string, b: THREE.Bone, curlDeg: number) => {
      const j = a.joints?.[key] ?? [0, 0, 0];
      e.set(D((curlDeg + j[0]) * sgn), D(j[2]), D(j[1] * sgn), 'XYZ');
      const base = (a.open && arm.fingerBind.get(b)) || arm.fingerRest.get(b)!;
      let eq = new THREE.Quaternion().setFromEuler(e);
      const C = this.retarget?.finger.get(side + ':' + key); if (C) eq = C.clone().multiply(eq).multiply(C.clone().invert()); // same bend in the new bone's own axes
      out.set(key, base.clone().multiply(eq));
    };
    for (const f of ['Middle', 'Ring', 'Pinky']) arm.fingers[f].forEach((b, k) => rot(f + (k + 1), b, a.curl * [1, 1.1, 0.8][k]));
    arm.fingers.Index.forEach((b, k) => rot('Index' + (k + 1), b, a.index * [1, 1.1, 0.8][k]));
    arm.fingers.Thumb.forEach((b, k) => rot('Thumb' + (k + 1), b, a.thumb * [0.6, 1, 1][k]));
    return out;
  }

  private applyFingers(side: Side) {
    const arm = this.arms[side], fr = this.free[side];
    const own = fr && fr.w > 0 ? blendAnchor(this.anchors[side], fr.anchor, Math.min(1, fr.w)) : this.anchors[side];
    const q = this.fingerQuats(side, own);
    const mw = fr && fr.mirrorFrom && fr.mirrorFrom !== side && this.fingerMirror.size ? (fr.mirrorW ?? 1) : 0;
    if (mw > 0) {
      // the other hand's finger shape, mirrored joint by joint onto this hand
      const src = this.fingerQuats(fr!.mirrorFrom!, fr!.mirrorAnchor ?? fr!.anchor);
      const toLeft = side === 'L', mq = new THREE.Quaternion();
      for (const f of FINGERS) for (let n = 0; n < 3; n++) {
        const key = f + (n + 1);
        const Cc = this.fingerMirror.get(key)!, Cp = n === 0 ? this.handMirror : this.fingerMirror.get(f + n)!;
        const m = new THREE.Matrix4().makeRotationFromQuaternion(src.get(key)!);
        // left local = Cp^-1 * right local * Cc ; right local = Cp * left local * Cc^-1
        const out = toLeft ? Cp.clone().invert().multiply(m).multiply(Cc) : Cp.clone().multiply(m).multiply(Cc.clone().invert());
        mq.setFromRotationMatrix(out);
        q.get(key)!.slerp(mq, mw);
      }
    }
    for (const f of FINGERS) arm.fingers[f].forEach((b, k) => b.quaternion.copy(q.get(f + (k + 1))!));
    arm.hand.updateMatrixWorld(true);
  }

  /** Elbow aim point (root space): the anchor's own, else the one from the hold pose. */
  poleOf(side: Side): THREE.Vector3 { const e = this.anchors[side].elbow; return e ? new THREE.Vector3(...e) : this.arms[side].pole.clone(); }
  /** Shoulder position in the hold pose (root space); anchors store an offset from it. */
  shoulderRest(side: Side): THREE.Vector3 { return this.arms[side].shoulder0.clone(); }

  /** The bone for a knuckle key like 'Index2' (for highlighting in the editor). */
  joint(side: Side, key: string): THREE.Bone | undefined {
    const f = key.slice(0, -1), n = parseInt(key.slice(-1), 10) - 1;
    return this.arms[side].fingers[f]?.[n];
  }
}

/** Blend the finger settings of two anchors (positions are blended separately). */
export function blendAnchor(a: Anchor, b: Anchor, w: number): Anchor {
  const L = (x: number, y: number) => x + (y - x) * w;
  const joints: Record<string, [number, number, number]> = {};
  for (const k of new Set([...Object.keys(a.joints ?? {}), ...Object.keys(b.joints ?? {})])) {
    const ja = a.joints?.[k] ?? [0, 0, 0], jb = b.joints?.[k] ?? [0, 0, 0];
    joints[k] = [L(ja[0], jb[0]), L(ja[1], jb[1]), L(ja[2], jb[2])];
  }
  return { ...a, curl: L(a.curl, b.curl), index: L(a.index, b.index), thumb: L(a.thumb, b.thumb), joints };
}
