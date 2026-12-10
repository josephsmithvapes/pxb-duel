// Marker poses: where the marker sits (and so where the hands go) at rest and for each kind of peek.
// Poses are absolute transforms of the marker in the viewmodel root's space (the eye, looking -Z).
// Lookup falls back: "<bunker>.<action>" -> "<action>" -> "rest".
import * as THREE from 'three';
import { solveLaunch } from './paint';
import bundled from './poses-default.json';
/** Poses and bunker distances committed in the repo (exported from the editor): used on a device that has none saved of its own. */
const BUNDLED = bundled as unknown as { poses?: GunPoses; cover?: Record<string, { dist: number }> };

export type PoseAction = 'rest' | 'tuck' | 'peekR' | 'peekL' | 'top' | 'lookRin' | 'lookRout' | 'lookLin' | 'lookLout';
export const LOOK_ACTIONS: PoseAction[] = ['lookRin', 'lookRout', 'lookLin', 'lookLout'];
/** poses where the left hand is off the marker, braced on the bunker */
/** poses with a hand off the marker, on the bunker. First person keeps both hands on the marker now, so none. */
export const HAND_ON_BUNKER: PoseAction[] = [];
/** the same moment seen from the other side (used for the left-handed mirror) */
export function mirrorAction(a: PoseAction): PoseAction {
  return ({ peekR: 'peekL', peekL: 'peekR', lookRin: 'lookLin', lookLin: 'lookRin', lookRout: 'lookLout', lookLout: 'lookRout' } as Partial<Record<PoseAction, PoseAction>>)[a] ?? a;
}
export interface GunPose {
  pos: [number, number, number]; quat: [number, number, number, number];
  /** left hand off the marker, in eye space (braced on the bunker) — used by the look poses */
  hand?: import('./handrig').Anchor;
}
export type GunPoses = Record<string, GunPose>;

export const POSE_KEY = 'pxb.gunposes.v1';
export const POSE_BUNKERS = ['temple', 'dorito', 'brick', 'tube'] as const;
export const POSE_BUNKER_LABEL: Record<string, string> = { temple: 'TEMPLE', dorito: 'DORITO', brick: 'HOME', tube: 'TUBE' };
/** how far down the crosshair line the barrel points at rest */
export const CONVERGE = 18;

export function loadSavedPoses(): GunPoses | null {
  try {
    const s = localStorage.getItem(POSE_KEY);
    const p = (s ? JSON.parse(s) : structuredClone(BUNDLED.poses ?? {})) as GunPoses;
    if (!s && !Object.keys(p).length) return null;
    // retired: palm-on-bunker tucks and the look start/out poses (looks blend toward the peeks now)
    for (const k of Object.keys(p)) if (p[k].hand || /look[RL](in|out)$/.test(k)) delete p[k];
    return p;
  } catch { return null; }
}
export function savePoses(p: GunPoses) { try { localStorage.setItem(POSE_KEY, JSON.stringify(p)); } catch { /* ignore */ } }

export function poseFor(poses: GunPoses, bunker: string | null, action: PoseAction, off = false): GunPose {
  if (off) { const o = (bunker && poses[bunker + '.off.' + action]) || poses['off.' + action]; if (o) return o; }
  return (bunker && poses[bunker + '.' + action]) || poses[action] || poses.rest;
}

/** Blend two poses (marker transform and the braced hand). */
export function blendPose(a: GunPose, b: GunPose, t: number, blendHand: (x: import('./handrig').Anchor, y: import('./handrig').Anchor, w: number) => import('./handrig').Anchor): GunPose {
  if (t <= 0) return a; if (t >= 1) return b;
  const p = new THREE.Vector3(...a.pos).lerp(new THREE.Vector3(...b.pos), t);
  const q = new THREE.Quaternion(...a.quat).slerp(new THREE.Quaternion(...b.quat), t);
  let hand: import('./handrig').Anchor | undefined;
  if (a.hand || b.hand) {
    const ha = a.hand ?? b.hand!, hb = b.hand ?? a.hand!;
    const hp = new THREE.Vector3(...ha.pos).lerp(new THREE.Vector3(...hb.pos), t);
    const hq = new THREE.Quaternion(...ha.quat).slerp(new THREE.Quaternion(...hb.quat), t);
    hand = { ...blendHand(ha, hb, t), pos: [hp.x, hp.y, hp.z], quat: [hq.x, hq.y, hq.z, hq.w] };
  }
  return { pos: [p.x, p.y, p.z], quat: [q.x, q.y, q.z, q.w], hand };
}

const toPose = (o: { position: THREE.Vector3; quaternion: THREE.Quaternion }): GunPose =>
  ({ pos: [o.position.x, o.position.y, o.position.z], quat: [o.quaternion.x, o.quaternion.y, o.quaternion.z, o.quaternion.w] });

/** Barrel tip and back end in the marker's parent space (root space). */
export function barrelLine(gun: THREE.Object3D, barrel: THREE.Mesh) {
  gun.updateMatrixWorld(true);
  const g = barrel.geometry; if (!g.boundingBox) g.computeBoundingBox();
  const bb = g.boundingBox!, size = bb.getSize(new THREE.Vector3()), c = bb.getCenter(new THREE.Vector3());
  const ax = size.x >= size.y && size.x >= size.z ? 'x' : size.y >= size.z ? 'y' : 'z';
  const a = c.clone(), b = c.clone(); a[ax] = bb.min[ax]; b[ax] = bb.max[ax];
  const toParent = new THREE.Matrix4().copy(gun.parent!.matrixWorld).invert().multiply(barrel.matrixWorld);
  a.applyMatrix4(toParent); b.applyMatrix4(toParent);
  return a.z < b.z ? { tip: a, back: b } : { tip: b, back: a };
}

/**
 * Defaults from the current hold. Rest pitches the barrel onto the paint's launch line
 * (aimed at the crosshair CONVERGE m out, including the small lift for drop). Peeks start
 * from the old automatic cant: hopper tipped in toward the cover, marker pulled in.
 */
export function defaultPoses(gun: THREE.Object3D, barrel: THREE.Mesh, pivot: THREE.Vector3, leftGripQuat?: THREE.Quaternion): GunPoses {
  const base = { position: gun.position.clone(), quaternion: gun.quaternion.clone() };
  const { tip, back } = barrelLine(gun, barrel);
  const target = new THREE.Vector3(0, 0, -CONVERGE);
  const launch = solveLaunch(new THREE.Vector3(0, 0, -0.3), target); // includes the lift for drop
  const cur = Math.atan2(tip.y - back.y, -(tip.z - back.z));
  const want = Math.atan2(target.y - tip.y, -(target.z - tip.z)) + Math.atan2(launch.y, -launch.z);
  const rotAbout = (axis: THREE.Vector3, ang: number, at: THREE.Vector3, src = base) => {
    const q = new THREE.Quaternion().setFromAxisAngle(axis, ang);
    return { position: src.position.clone().sub(at).applyQuaternion(q).add(at), quaternion: q.multiply(src.quaternion.clone()) };
  };
  const rest = rotAbout(new THREE.Vector3(1, 0, 0), want - cur, pivot);
  const line = tip.clone().sub(back).normalize();
  const mid = back.clone().lerp(tip, -0.35); // under the hopper
  const peekR = rotAbout(line, -0.42, mid, rest); peekR.position.x -= 0.05; peekR.position.z += 0.04;
  const peekL = rotAbout(line, 0.42, mid, rest); peekL.position.x -= 0.09; peekL.position.z += 0.04;
  // quick look: marker held low in the right hand, left hand flat on the bunker face
  // quick look, tight tuck: marker stood up in the right hand (barrel to the sky), right hand
  // against the bunker, left palm open and flat on the bunker face. The head leans; the hands
  // stay on the bunker, so between START and OUT they slide across the view by the lean.
  const upright = rotAbout(new THREE.Vector3(1, 0, 0), 1.3, pivot, rest);
  const gripAt = (x: number) => {
    const p = { position: upright.position.clone(), quaternion: upright.quaternion.clone() };
    p.position.add(new THREE.Vector3(x, -0.36, -0.3).sub(pivot)); // right grip low against the face, hopper below eye level
    return p;
  };
  // palm turned from facing the front grip (+X) to facing the bunker face ahead (-Z), fingers up
  const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, -1, 0)));
  const hq = turn.multiply(leftGripQuat ? leftGripQuat.clone() : new THREE.Quaternion());
  const handOn = (x: number): import('./handrig').Anchor =>
    ({ pos: [x, -0.08, -0.35], quat: [hq.x, hq.y, hq.z, hq.w], curl: -25, index: -28, thumb: -12, on: true });
  const LEAN = 0.34; // head lean in a look (matches COVER.headEdge)
  const look = (gunX: number, handX: number) => ({ ...toPose(gripAt(gunX)), hand: handOn(handX) });
  // playing OFF the bunker: nothing to touch, so the marker stays in both hands at a low ready
  const low = toPose(rotAbout(new THREE.Vector3(1, 0, 0), -0.3, pivot, rest));
  const off = { 'off.rest': toPose(rest), 'off.tuck': low, 'off.peekR': toPose(peekR), 'off.peekL': toPose(peekL), 'off.top': toPose(rest),
    'off.lookRin': low, 'off.lookRout': low, 'off.lookLin': low, 'off.lookLout': low };
  return {
    ...off,
    rest: toPose(rest), peekR: toPose(peekR), peekL: toPose(peekL), top: toPose(rest),
    // tucked: both hands on the marker, stood up barrel-to-the-sky and pulled in low so it fits against the bunker
    // tucked: both hands on, low ready with the barrel down at the turf, so it stays under your view and off the bunker
    tuck: (() => { const t = toPose(rotAbout(new THREE.Vector3(1, 0, 0), -0.95, pivot, rest)); t.pos = [t.pos[0] - 0.03, t.pos[1] - 0.06, t.pos[2] + 0.12]; return t; })(),
    // the bunker edge sits 0.30 m to the side when tucked and just behind the eye when out
    lookRin: look(0.15, -0.1), lookRout: look(0.15 - LEAN, -0.1 - LEAN),
    lookLin: look(0.15, -0.1), lookLout: look(0.15 + LEAN, -0.1 + LEAN),
  };
}

// --- how close the eye sits to the bunker face when tucked, per bunker (editor-set) ---
export const COVER_KEY = 'pxb.cover.v1';
export const DEFAULT_FACE_DIST = 0.38;
/** poses are authored with the bunker face this far ahead of the eye */
export const REF_FACE_DIST = 0.38;
export type CoverCfg = Record<string, { dist: number }>;
export function loadCoverCfg(): CoverCfg {
  try { const s = localStorage.getItem(COVER_KEY); return s ? JSON.parse(s) : structuredClone(BUNDLED.cover ?? {}); } catch { return structuredClone(BUNDLED.cover ?? {}); }
}
export function saveCoverCfg(c: CoverCfg) { try { localStorage.setItem(COVER_KEY, JSON.stringify(c)); } catch { /* ignore */ } }
export function faceDist(cfg: CoverCfg, bunker: string | null): number {
  return (bunker && cfg[bunker]?.dist) || cfg.any?.dist || DEFAULT_FACE_DIST;
}
/** how far hand-on-bunker poses shift toward the camera so the hands stay on the bunker */
export const faceShift = (dist: number) => REF_FACE_DIST - dist;
