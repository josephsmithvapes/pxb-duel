// Swaps the baked first-person arms for the newer, separately modelled arms (public/models/new_arms.glb).
// Both are Mixamo-style 65-bone skeletons, so the hand rig finds the same bone names on either one.
// The old rig is still in its hold pose when this runs: it supplies where the shoulders sit, how long
// the reach is and which way the elbows point; the new arms are scaled and turned to match.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { Side } from './handrig';
import { handScale } from './standard';

export const NEW_ARMS_URL = 'models/new_arms.glb';

/** set when the browser lost its graphics context with the new arms loaded: this device keeps the previous arms (add ?newarms to retry) */
export const LITE_KEY = 'pxb.lite';
export async function loadNewArms(url = NEW_ARMS_URL): Promise<THREE.Object3D | null> {
  try {
    if (!new URLSearchParams(location.search).has('newarms') && localStorage.getItem(LITE_KEY)) return null;
    const g = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url);
    g.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.frustumCulled = false; });
    return g.scene;
  } catch (e) { console.warn('new arms unavailable, keeping the old ones', e); return null; }
}

const bone = (root: THREE.Object3D, suffix: string) => {
  let hit: THREE.Object3D | undefined;
  root.traverse((o) => { if (!hit && (o as THREE.Bone).isBone && o.name.endsWith(suffix)) hit = o; });
  if (!hit) throw new Error('bone not found: ' + suffix);
  return hit;
};
const wp = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());

/** Replace the arms under `root` (hold pose already applied) with `arms`. Returns elbow hints (root space) and where each hand held the marker (marker space). */
/** Where the new arms' shoulders sit: pulled down and back from the old hold so the open sleeve ends stay off screen. */
export const ARMS_TUNE = { down: 0.28, back: 0.38, grow: 1, lift: 0.014, ...Object.fromEntries(new URLSearchParams(location.search).get('arms')?.split(',').map((v, i) => [['down', 'back', 'grow', 'lift'][i], parseFloat(v)]).filter(([k, v]) => k && Number.isFinite(v)) ?? []) } as { down: number; back: number; grow: number; lift: number };
/** How the new arms' bone axes differ from the old ones (bind pose), so a grip authored on one looks the same on the other. */
export interface Retarget { hand: Record<Side, THREE.Quaternion>; finger: Map<string, THREE.Quaternion> }
export interface SwapInfo { retarget?: Retarget; hints: Record<Side, THREE.Vector3>; holds: Record<Side, { pos: [number, number, number]; quat: [number, number, number, number] }> }
export function swapArms(root: THREE.Object3D, arms: THREE.Object3D): SwapInfo {
  root.updateMatrixWorld(true);
  const N = { R: 'Right', L: 'Left' } as const;
  const old = {} as Record<Side, { S: THREE.Vector3; E: THREE.Vector3; W: THREE.Vector3 }>;
  for (const s of ['R', 'L'] as Side[]) old[s] = { S: wp(bone(root, N[s] + 'Arm')), E: wp(bone(root, N[s] + 'ForeArm')), W: wp(bone(root, N[s] + 'Hand')) };
  // elbow hint: the elbow as it sits in the hold, pushed a little further out (same rule the hand rig uses)
  const hints = {} as Record<Side, THREE.Vector3>;
  for (const s of ['R', 'L'] as Side[]) {
    const { S, E, W } = old[s], mid = S.clone().add(W).multiplyScalar(0.5);
    hints[s] = root.worldToLocal(E.clone().add(E.clone().sub(mid).multiplyScalar(1.5)));
  }
  const reach = (o: { S: THREE.Vector3; E: THREE.Vector3; W: THREE.Vector3 }) => o.S.distanceTo(o.E) + o.E.distanceTo(o.W);
  const oldReach = (reach(old.R) + reach(old.L)) / 2;

  // how far each finger bone is bent from its bind pose in the hold (old rig), to give the new fingers the same grip
  const curl = new Map<string, THREE.Quaternion>();
  {
    let sk: THREE.SkinnedMesh | undefined;
    root.traverse((o) => { if (!sk && (o as THREE.SkinnedMesh).isSkinnedMesh) sk = o as THREE.SkinnedMesh; });
    if (sk) {
      const bones = sk.skeleton.bones, inv = sk.skeleton.boneInverses;
      const bindWorld = (b: THREE.Object3D) => new THREE.Matrix4().copy(inv[bones.indexOf(b as THREE.Bone)]).invert();
      for (const side of ['Right', 'Left']) for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) for (const n of [1, 2, 3]) {
        const b = bone(root, side + 'Hand' + f + n);
        if (!b.parent || bones.indexOf(b as THREE.Bone) < 0 || bones.indexOf(b.parent as THREE.Bone) < 0) continue;
        const local = new THREE.Matrix4().copy(bindWorld(b.parent)).invert().multiply(bindWorld(b));
        const bindQ = new THREE.Quaternion().setFromRotationMatrix(local);
        curl.set(side + 'Hand' + f + n, bindQ.invert().multiply(b.quaternion));
      }
    }
  }

  // the marker leaves the old hand but stays exactly where it is
  const marker = root.getObjectByName('Marker');
  if (!marker) throw new Error('Marker node not found');
  root.attach(marker);
  marker.updateMatrixWorld(true);
  const holds = {} as SwapInfo['holds'];
  for (const s of ['R', 'L'] as Side[]) {
    const rel = new THREE.Matrix4().copy(marker.matrixWorld).invert().multiply(bone(root, N[s] + 'Hand').matrixWorld);
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3(); rel.decompose(p, q, sc);
    holds[s] = { pos: [p.x, p.y, p.z], quat: [q.x, q.y, q.z, q.w] };
  }

  // bind-pose world rotation and position of the hand and finger bones (old skeleton now, new one once it is in)
  const bindInfo = (rootObj: THREE.Object3D, names: string[]) => {
    let sk: THREE.SkinnedMesh | undefined; rootObj.traverse((o) => { if (!sk && (o as THREE.SkinnedMesh).isSkinnedMesh) sk = o as THREE.SkinnedMesh; });
    const out = new Map<string, { q: THREE.Quaternion; p: THREE.Vector3 }>(); if (!sk) return out;
    for (const nm of names) {
      const b = bone(rootObj, nm), i = sk.skeleton.bones.indexOf(b as THREE.Bone); if (i < 0) continue;
      const q = new THREE.Quaternion(), p = new THREE.Vector3(); sk.skeleton.boneInverses[i].clone().invert().decompose(p, q, new THREE.Vector3()); out.set(nm, { q, p });
    }
    return out;
  };
  const FING = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];
  const RNAMES = ['Right', 'Left'].flatMap((pre) => [pre + 'Hand', ...FING.flatMap((f) => [1, 2, 3].map((n) => pre + 'Hand' + f + n))]);
  const oldBind = bindInfo(root, RNAMES);

  // drop the old skeleton and its skin
  const oldRig = bone(root, 'RightArm'); let top: THREE.Object3D = oldRig; while (top.parent && top.parent !== root) top = top.parent;
  const skins: THREE.Object3D[] = [];
  root.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) skins.push(o); });
  top.removeFromParent();
  for (const m of skins) {
    m.removeFromParent(); const sm = m as THREE.SkinnedMesh; sm.geometry.dispose();
    for (const mat of Array.isArray(sm.material) ? sm.material : [sm.material]) { for (const v of Object.values(mat)) if (v && (v as THREE.Texture).isTexture) (v as THREE.Texture).dispose(); mat.dispose(); }
  }

  for (const [name, d] of curl) { const nb = bone(arms, name); nb.quaternion.multiply(d); } // same grip on the new fingers

  // new arms: same reach, same shoulder line, same centre
  // black gloves vanish against the dark arena: a gentle self-lit lift (a flat dark-grey glow) keeps the shapes readable
  arms.traverse((o) => {
    const m = (o as THREE.Mesh).isMesh && ((o as THREE.Mesh).material as THREE.MeshStandardMaterial);
    if (m && m.map) { m.emissive = new THREE.Color(0.9, 0.92, 1).multiplyScalar(ARMS_TUNE.lift); m.emissiveIntensity = 1; m.needsUpdate = true; }
  });
  const holder = new THREE.Group(); holder.name = 'NewArms'; holder.add(arms); root.add(holder);
  holder.updateMatrixWorld(true);
  const nw = {} as Record<Side, { S: THREE.Vector3; E: THREE.Vector3; W: THREE.Vector3 }>;
  for (const s of ['R', 'L'] as Side[]) nw[s] = { S: wp(bone(arms, N[s] + 'Arm')), E: wp(bone(arms, N[s] + 'ForeArm')), W: wp(bone(arms, N[s] + 'Hand')) };
  // standard size: the new hands are scaled to the first model's hand (palm length), arms and all, not to its reach
  const palmNew = (['R', 'L'] as Side[]).reduce((t, sd) => t + wp(bone(arms, N[sd] + 'Hand')).distanceTo(wp(bone(arms, N[sd] + 'HandMiddle1'))), 0) / 2;
  const k = handScale(palmNew) * ARMS_TUNE.grow;
  const reachRatio = (k * (reach(nw.R) + reach(nw.L)) / 2) / oldReach; // the arm is shorter or longer than the old one: bring the shoulders in or out so it still reaches the marker
  const flat = (v: THREE.Vector3) => new THREE.Vector3(v.x, 0, v.z).normalize();
  const oldDir = flat(root.worldToLocal(old.R.S.clone()).sub(root.worldToLocal(old.L.S.clone())));
  const newDir = flat(nw.R.S.clone().sub(nw.L.S));
  const q = new THREE.Quaternion().setFromUnitVectors(newDir, oldDir);
  const oldS = root.worldToLocal(old.R.S.clone().add(old.L.S).multiplyScalar(0.5)), oldW = root.worldToLocal(old.R.W.clone().add(old.L.W).multiplyScalar(0.5));
  const oldMid = oldW.clone().add(oldS.sub(oldW).add(new THREE.Vector3(0, -ARMS_TUNE.down, ARMS_TUNE.back)).multiplyScalar(Math.min(1, reachRatio)));
  const newMid = nw.R.S.clone().add(nw.L.S).multiplyScalar(0.5);
  holder.quaternion.copy(q); holder.scale.setScalar(k);
  holder.position.copy(oldMid).sub(newMid.multiplyScalar(k).applyQuaternion(q));
  holder.updateMatrixWorld(true);
  // The two assets are modelled in different orientations. Line the hands up by anatomy (wrist to knuckles, thumb to pinky), then
  // express the grip's wrist turn and finger bends in the new bones' own axes so the same numbers make the same shape.
  const newBind = bindInfo(arms, RNAMES), retarget: Retarget = { hand: {} as Record<Side, THREE.Quaternion>, finger: new Map() };
  const frame = (m: Map<string, { q: THREE.Quaternion; p: THREE.Vector3 }>, pre: string, extra: THREE.Quaternion) => {
    const h = m.get(pre + 'Hand'), mid = m.get(pre + 'HandMiddle1'), th = m.get(pre + 'HandThumb1'), pk = m.get(pre + 'HandPinky1');
    if (!h || !mid || !th || !pk) return null;
    const z = mid.p.clone().sub(h.p).normalize(), side = th.p.clone().sub(pk.p); side.sub(z.clone().multiplyScalar(side.dot(z))).normalize();
    const y = z.clone().cross(side).normalize();
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, y, z)).premultiply(extra);
  };
  for (const sd of ['R', 'L'] as Side[]) {
    const pre = N[sd], Fo = frame(oldBind, pre, new THREE.Quaternion()), Fn = frame(newBind, pre, holder.quaternion);
    const bo = oldBind.get(pre + 'Hand')?.q, bn = newBind.get(pre + 'Hand')?.q;
    if (!Fo || !Fn || !bo || !bn) { retarget.hand[sd] = new THREE.Quaternion(); continue; }
    const G = Fn.clone().multiply(Fo.clone().invert()); // old anatomy -> new anatomy, in the scene
    const bnS = holder.quaternion.clone().multiply(bn); // the new bone's bind rotation as it sits in the scene
    retarget.hand[sd] = bo.clone().invert().multiply(G.clone().invert()).multiply(bnS);
    for (const f of FING) for (const n of [1, 2, 3]) {
      const o = oldBind.get(pre + 'Hand' + f + n)?.q, nn = newBind.get(pre + 'Hand' + f + n)?.q; if (!o || !nn) continue;
      retarget.finger.set(sd + ':' + f + n, holder.quaternion.clone().multiply(nn).invert().multiply(G).multiply(o));
    }
  }
  return { hints, holds, retarget };
}
