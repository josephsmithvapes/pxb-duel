// Hand anchor editor: drag the wrist anchors on the marker, the arms follow (same rig as the game).
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/barlow-condensed/800.css';
import '@fontsource/barlow/500.css';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { loadNewArms, swapArms } from '../client/armswap';
import { HandRig, ANCHOR_KEY, loadSavedAnchors, saveAnchors, FINGER_NAMES, JOINT_KEYS, type Side, type Anchor } from '../client/handrig';
import { defaultPoses, loadSavedPoses, savePoses, poseFor, blendPose, POSE_BUNKER_LABEL, HAND_ON_BUNKER, loadCoverCfg, saveCoverCfg, faceDist, faceShift, type GunPoses, type PoseAction } from '../client/gunposes';
import { bunkerGeometry } from '../client/bunkers';
import type { Bunker, BunkerKind } from '../shared/field';
import { COVER } from '../shared/cover';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $('c') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a2430);
const pm = new THREE.PMREMGenerator(renderer);
scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 1.4));
const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(1, 2, 1); scene.add(key);
const grid = new THREE.GridHelper(2, 20, 0x3a4a5a, 0x26323e); grid.position.y = -0.6; scene.add(grid);

const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 50);
camera.position.set(0.9, 0.25, 0.2);
const orbit = new OrbitControls(camera, canvas);
orbit.enableDamping = true;
const fpCam = new THREE.PerspectiveCamera(62, 1, 0.01, 50); // the game's eye: origin, looking -Z
let view: 'orbit' | 'fp' = 'orbit';

function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = fpCam.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix(); fpCam.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

let rig: HandRig | null = null;
let side: Side = 'R';
let editing: Side | 'G' = 'R';
let poses: GunPoses = {}; let defaults: GunPoses = {};
let poseBunker = 'any'; let poseAction: PoseAction = 'rest';
/** playing IN the bunker (tight, hands on it) or OFF it (a few steps back) */
let playOff = false;
const onBunker = () => !playOff && HAND_ON_BUNKER.includes(poseAction);
let barrelMesh: THREE.Mesh | null = null;
let coverCfg = loadCoverCfg();
const curDist = () => faceDist(coverCfg, poseBunker === 'any' ? null : poseBunker);
/** hand-on-bunker poses are stored for a bunker face 0.38 m away and shown at the set distance */
const dz = () => (onBunker() ? faceShift(curDist()) : 0);
let jointKey = 'Index1';
const jointDot = new THREE.Mesh(new THREE.SphereGeometry(0.004, 12, 10), new THREE.MeshBasicMaterial({ color: 0xffd23f, depthTest: false }));
jointDot.renderOrder = 11;
const handles: Record<Side, THREE.Object3D> = { R: new THREE.Object3D(), L: new THREE.Object3D() };
const freeHandle = new THREE.Object3D(); // left hand on the bunker (eye space) in look poses
const rightCarry = new THREE.Object3D(); // right hand in look poses: drag it, the marker stays in the hand
const gizmo = new TransformControls(camera, canvas);
gizmo.setSize(0.8);
const gizmo2 = new TransformControls(camera, canvas); // elbow / shoulder handles
gizmo2.setSize(0.6); scene.add(gizmo2.getHelper());
gizmo2.addEventListener('dragging-changed', (e) => { orbit.enabled = !(e as unknown as { value: boolean }).value; });
let armEdit = false;
/** the game-screen-shaped area the first-person view renders into (null = the whole window) */
let fpRect: { x: number; y: number; w: number; h: number } | null = null;
scene.add(gizmo.getHelper());
gizmo.addEventListener('dragging-changed', (e) => { orbit.enabled = !(e as unknown as { value: boolean }).value; });
gizmo.addEventListener('objectChange', () => {
  if (!rig) return;
  if (editing === 'R' && isLook()) {
    // marker = hand transform x inverse(right grip anchor): the marker never leaves the hand
    const ar = rig.anchors.R;
    const grip = new THREE.Matrix4().compose(new THREE.Vector3(...ar.pos), new THREE.Quaternion(...ar.quat), new THREE.Vector3(1, 1, 1));
    rightCarry.updateMatrix();
    const gm = rightCarry.matrix.clone().multiply(grip.invert());
    const gp = new THREE.Vector3(), gq = new THREE.Quaternion(), gs = new THREE.Vector3(); gm.decompose(gp, gq, gs);
    const key = poseKey(), cur = poseFor(poses, poseBunker === 'any' ? null : poseBunker, poseAction, playOff);
    poses[key] = { ...structuredClone(cur), pos: [gp.x, gp.y, gp.z - dz()], quat: [gq.x, gq.y, gq.z, gq.w] };
    rig.gun.position.copy(gp); rig.gun.quaternion.copy(gq); rig.gun.updateMatrixWorld(true);
    freeHandSync(); rig.solve(); syncPoseUI(); return;
  }
  if (editing === 'L' && isLook()) {
    const a = currentAnchor('L');
    a.pos = [freeHandle.position.x, freeHandle.position.y, freeHandle.position.z - dz()];
    a.quat = [freeHandle.quaternion.x, freeHandle.quaternion.y, freeHandle.quaternion.z, freeHandle.quaternion.w];
    freeHandSync(); rig.solve(); syncPoseUI(); return;
  }
  if (editing === 'G') { const cur = poseFor(poses, poseBunker === 'any' ? null : poseBunker, poseAction, playOff); poses[poseKey()] = { ...structuredClone(cur), pos: [rig.gun.position.x, rig.gun.position.y, rig.gun.position.z - dz()], quat: [rig.gun.quaternion.x, rig.gun.quaternion.y, rig.gun.quaternion.z, rig.gun.quaternion.w] }; syncPoseUI(); }
  else writeHandle(side);
  rig.solve();
});

function mark(color: number) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.SphereGeometry(0.012, 16, 12), new THREE.MeshBasicMaterial({ color, depthTest: false })));
  const ax = new THREE.AxesHelper(0.06); (ax.material as THREE.Material).depthTest = false; g.add(ax);
  g.renderOrder = 10; g.traverse((o) => (o.renderOrder = 10));
  return g;
}

const isLook = () => onBunker();
/** The anchor the hand controls edit: the left hand's bunker anchor in a look pose, else the marker anchor. */
function currentAnchor(s: Side = side): Anchor {
  if (s === 'L' && isLook()) {
    const key = poseKey();
    const cur = poseFor(poses, poseBunker === 'any' ? null : poseBunker, poseAction, playOff);
    if (!poses[key] || poses[key] === defaults[key] || !poses[key].hand) poses[key] = structuredClone(cur);
    return poses[key].hand!;
  }
  return rig!.anchors[s];
}
function freeHandSync() {
  if (!rig) return;
  const p = poses.rest ? poseFor(poses, poseBunker === 'any' ? null : poseBunker, poseAction, playOff) : null;
  const shifted = p?.hand ? { ...p.hand, pos: [p.hand.pos[0], p.hand.pos[1], p.hand.pos[2] + dz()] as [number, number, number] } : null;
  rig.free.L = shifted ? { anchor: shifted, w: 1 } : null;
  if (shifted) { freeHandle.position.set(...shifted.pos); freeHandle.quaternion.set(...shifted.quat); }
}
function readHandle(s: Side) {
  const a = rig!.anchors[s], h = handles[s];
  h.position.set(...a.pos); h.quaternion.set(...a.quat);
}
function writeHandle(s: Side) {
  const a = rig!.anchors[s], h = handles[s];
  a.pos = [h.position.x, h.position.y, h.position.z];
  a.quat = [h.quaternion.x, h.quaternion.y, h.quaternion.z, h.quaternion.w];
}

function syncUI() {
  if (!rig) return;
  const a = editing === 'G' ? rig.anchors[side] : currentAnchor();
  for (const k of ['curl', 'index', 'thumb'] as const) { ($(k) as HTMLInputElement).value = String(a[k]); $(k + 'V').textContent = String(a[k]); }
  ($('on') as HTMLInputElement).checked = a.on;
  document.querySelectorAll<HTMLButtonElement>('#sideSeg button').forEach((b) => b.classList.toggle('on', b.dataset.side === editing));
  $('poseBox').style.display = editing === 'G' ? 'block' : 'none';
  $('handBox').style.display = editing === 'G' ? 'none' : 'block';
  const look = isLook();
  if (look) {
    const ar = rig.anchors.R;
    new THREE.Matrix4().compose(new THREE.Vector3(...ar.pos), new THREE.Quaternion(...ar.quat), new THREE.Vector3(1, 1, 1))
      .premultiply(rig.gun.matrix).decompose(rightCarry.position, rightCarry.quaternion, rightCarry.scale);
  }
  rightCarry.visible = look && editing === 'R';
  for (const s2 of ['R', 'L'] as Side[]) handles[s2].visible = editing !== 'G' && !look;
  freeHandle.visible = look && editing === 'L';
  if (armEdit) gizmo.detach(); else gizmo.attach(editing === 'G' ? rig.gun : editing === 'L' && look ? freeHandle : editing === 'R' && look ? rightCarry : handles[side]);
  $('handCtx').textContent = editing === 'L' && look ? 'LEFT HAND ON THE BUNKER · ' + (poseBunker === 'any' ? 'ANY' : POSE_BUNKER_LABEL[poseBunker]) + ' · ' + (poseAction === 'tuck' ? 'TUCK' : poseAction.replace('look', 'LOOK ').replace('in', ' START').replace('out', ' OUT').toUpperCase()) : editing === 'L' ? 'LEFT HAND ON THE MARKER' : look ? 'RIGHT HAND, MARKER IN HAND · drag to press it into the bunker' : 'RIGHT HAND ON THE MARKER';
  $('lookHint').style.display = look ? 'block' : 'none';
  syncJoint(); syncPoseUI();
}
const status = (t: string) => { $('status').textContent = t; setTimeout(() => { if ($('status').textContent === t) $('status').textContent = ''; }, 2500); };

// the previous arms are the default (the new ones had problems); ?newarms tries them
(new URLSearchParams(location.search).has('newarms') ? loadNewArms() : Promise.resolve(null)).then((newArms) => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).load('models/viewmodel.glb', (gltf) => {
  const root = gltf.scene;
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.frustumCulled = false; });
  scene.add(root);
  // apply the hold pose once, then hand over to the rig
  const clip = gltf.animations.find((a) => a.name === 'hold_two_hand') ?? gltf.animations[0];
  if (clip) { const mx = new THREE.AnimationMixer(root); mx.clipAction(clip).play(); mx.update(0.01); } // left running-free: stop() would restore the T-pose
  let hints: ReturnType<typeof swapArms> | undefined;
  if (newArms) { try { hints = swapArms(root, newArms); } catch (e) { console.warn('arm swap failed', e); } }
  rig = new HandRig(root, hints);
  rig.setAnchors(loadSavedAnchors());
  for (const s of ['R', 'L'] as Side[]) {
    rig.gun.add(handles[s]); handles[s].add(mark(s === 'R' ? 0xff4655 : 0x3fe0c5)); readHandle(s);
  }
  root.traverse((o) => { if (o.name === 'barrel') barrelMesh = ((o as THREE.Mesh).isMesh ? o : o.getObjectByProperty('isMesh', true)) as THREE.Mesh; });
  if (barrelMesh) {
    const pivot = new THREE.Vector3(...rig.anchors.R.pos).applyMatrix4(rig.gun.matrix);
    const lq = rig.gun.quaternion.clone().multiply(new THREE.Quaternion(...rig.anchors.L.quat));
    defaults = defaultPoses(rig.gun, barrelMesh, pivot, lq);
    poses = { ...defaults, ...(loadSavedPoses() ?? {}) };
  }
  rig.root.add(freeHandle); freeHandle.add(mark(0x3fe0c5)); freeHandle.visible = false;
  rig.root.add(rightCarry); rightCarry.add(mark(0xff4655)); rightCarry.visible = false;
  applyPose();
  rig.solve();
  const gp = rig.gun.getWorldPosition(new THREE.Vector3());
  orbit.target.copy(gp); camera.position.copy(gp).add(new THREE.Vector3(0.75, 0.22, 0.55)); orbit.update();
  syncUI();
}));

// --- marker poses ---
const actKey = (a: string) => (playOff ? 'off.' : '') + a;
const poseKey = () => (poseBunker === 'any' ? actKey(poseAction) : poseBunker + '.' + actKey(poseAction));
const HAS_TOP: Record<string, boolean> = { any: true, temple: false, dorito: false, brick: true, tube: true };
const context = new THREE.Group(); scene.add(context);
const vinylMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4 });
// eye heights and sizes match the game's cover rules (shared/cover.ts, shared/field.ts)
const KINDS: Record<string, { b: Bunker; eye: number; top: number }> = {
  temple: { b: { kind: 'temple', x: 0, z: 0, shape: 'box', hx: 0.725, hz: 0.725, h: 1.65 }, eye: 1.5, top: 0 },
  dorito: { b: { kind: 'dorito', x: 0, z: 0, shape: 'box', hx: 0.8, hz: 0.8, h: 1.5 }, eye: 0.92, top: 0 },
  brick: { b: { kind: 'brick' as BunkerKind, x: 0, z: 0, shape: 'box', hx: 1.3, hz: 0.5, h: 1.0 }, eye: 0.86, top: 1.14 },
  tube: { b: { kind: 'tube' as BunkerKind, x: 0, z: 0, shape: 'box', hx: 0.38, hz: 1.2, h: 0.76 }, eye: 0.6, top: 0.88 },
};
function showContext() {
  context.clear();
  const kind = poseBunker === 'any' ? (poseAction === 'rest' ? null : poseAction === 'top' ? 'brick' : 'temple') : poseBunker;
  if (poseAction === 'rest' && poseBunker !== 'any') { /* rest is the open-field hold: no bunker */ }
  const LOOKX: Partial<Record<PoseAction, (hx: number) => number>> = { lookRin: (hx) => 0.3 - hx, lookRout: (hx) => -0.04 - hx, lookLin: (hx) => -0.3 + hx, lookLout: (hx) => 0.04 + hx };
  if (!kind || !rig) return;
  const k = KINDS[kind], b = k.b;
  const m = new THREE.Mesh(bunkerGeometry(b), vinylMat);
  // tucked IN: the head leans in to the set distance; OFF: stepped back from the face
  const face = playOff ? -(0.38 + COVER.offDist) : onBunker() || poseAction === 'tuck' ? -curDist() : -0.38;
  const eye = poseAction === 'top' ? k.top || k.eye : k.eye;
  const x = LOOKX[poseAction] ? LOOKX[poseAction]!(b.hx) : poseAction === 'peekR' ? -0.04 - b.hx : poseAction === 'peekL' ? 0.04 + b.hx : 0;
  m.position.set(x, -eye, face - b.hz);
  // the viewmodel root is the eye: put the bunker in the same space
  rig.root.add(context); context.add(m);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.MeshStandardMaterial({ color: 0x2f5a3e, roughness: 0.9 }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -eye; context.add(ground);
}
function applyPose() {
  if (!rig || !poses.rest) return;
  const p = poseFor(poses, poseBunker === 'any' ? null : poseBunker, poseAction, playOff);
  rig.gun.position.set(p.pos[0], p.pos[1], p.pos[2] + dz()); rig.gun.quaternion.set(...p.quat); rig.gun.updateMatrixWorld(true);
  freeHandSync();
  rig.solve();
}
function syncPoseUI() {
  ($('dist') as HTMLInputElement).value = String(Math.round(curDist() * 100)); $('distV').textContent = String(Math.round(curDist() * 100));
  document.querySelectorAll<HTMLButtonElement>('#bunkerSeg button').forEach((b) => {
    b.classList.toggle('on', b.dataset.b === poseBunker);
    b.classList.toggle('custom', Object.keys(poses).some((k) => k.startsWith(b.dataset.b + '.') && k.includes('.off.') === playOff) && !!defaults.rest);
  });
  document.querySelectorAll<HTMLButtonElement>('#actionSeg button, #lookSeg button').forEach((b) => {
    b.classList.toggle('on', b.dataset.a === poseAction);
    b.disabled = b.dataset.a === 'top' && !HAS_TOP[poseBunker];
    const key = poseBunker === 'any' ? actKey(b.dataset.a!) : poseBunker + '.' + actKey(b.dataset.a!);
    b.classList.toggle('custom', !!poses[key] && poses[key] !== defaults[key]);
  });
  const key = poseKey();
  const own = !!poses[key] && (poseBunker !== 'any' || poses[key] !== defaults[key]);
  document.querySelectorAll<HTMLButtonElement>('#playSeg button').forEach((b) => b.classList.toggle('on', (b.dataset.p === 'off') === playOff));
  ($('dist') as HTMLInputElement).disabled = playOff;
  $('poseInfo').textContent = (playOff ? 'OFF · ' : 'IN · ') + (poseBunker === 'any' ? 'ANY BUNKER' : POSE_BUNKER_LABEL[poseBunker]) + ' · ' + poseAction.toUpperCase() + (own ? ' — your pose' : poseBunker === 'any' ? ' — default' : ' — using the ANY pose');
}
($('dist') as HTMLInputElement).addEventListener('input', (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value) / 100;
  coverCfg = { ...coverCfg, [poseBunker]: { dist: v } }; $('distV').textContent = String(Math.round(v * 100));
  applyPose(); showContext(); syncUI();
});
document.querySelectorAll<HTMLButtonElement>('#bunkerSeg button').forEach((b) => b.addEventListener('click', () => {
  poseBunker = b.dataset.b!; if (poseAction === 'top' && !HAS_TOP[poseBunker]) poseAction = 'rest';
  applyPose(); showContext(); syncPoseUI();
}));
document.querySelectorAll<HTMLButtonElement>('#actionSeg button, #lookSeg button').forEach((b) => b.addEventListener('click', () => {
  poseAction = b.dataset.a as PoseAction; applyPose(); showContext(); syncPoseUI(); syncUI();
}));
document.querySelectorAll<HTMLButtonElement>('#playSeg button').forEach((b) => b.addEventListener('click', () => {
  playOff = b.dataset.p === 'off'; applyPose(); showContext(); syncPoseUI(); syncUI();
}));
$('resetPose').addEventListener('click', () => {
  const key = poseKey();
  if (defaults[key]) poses[key] = defaults[key]; else delete poses[key];
  applyPose(); syncPoseUI(); status('Pose reset');
});

// --- knuckle controls ---
const jgrid = $('jointGrid');
for (const f of FINGER_NAMES) {
  const lab = document.createElement('span'); lab.textContent = f.toUpperCase(); jgrid.append(lab);
  for (const n of [1, 2, 3]) {
    const b = document.createElement('button'); b.textContent = String(n); b.dataset.key = f + n;
    b.addEventListener('click', () => { jointKey = f + n; syncJoint(); });
    jgrid.append(b);
  }
}
function jointVals(): [number, number, number] {
  const a = currentAnchor();
  return a.joints?.[jointKey] ?? [0, 0, 0];
}
function setJoint(v: [number, number, number], key = jointKey) {
  const a = currentAnchor();
  a.joints = a.joints ?? {};
  if (v[0] === 0 && v[1] === 0 && v[2] === 0) delete a.joints[key]; else a.joints[key] = v;
}
function syncJoint() {
  if (!rig) return;
  const v = jointVals();
  ($('jb') as HTMLInputElement).value = String(v[0]); $('jbV').textContent = String(v[0]);
  ($('js') as HTMLInputElement).value = String(v[1]); $('jsV').textContent = String(v[1]);
  ($('jt') as HTMLInputElement).value = String(v[2]); $('jtV').textContent = String(v[2]);
  $('jointName').textContent = jointKey.slice(0, -1).toUpperCase() + ' ' + jointKey.slice(-1) + ' · BEND';
  const joints = currentAnchor().joints ?? {};
  jgrid.querySelectorAll<HTMLButtonElement>('button').forEach((b) => { b.classList.toggle('on', b.dataset.key === jointKey); b.classList.toggle('set', !!joints[b.dataset.key!]); });
  const bone = rig.joint(side, jointKey);
  if (bone) { bone.add(jointDot); jointDot.position.set(0, 0, 0); }
}
(['jb', 'js', 'jt'] as const).forEach((id, axis) => {
  ($(id) as HTMLInputElement).addEventListener('input', (e) => {
    if (!rig) return;
    const v = [...jointVals()] as [number, number, number];
    v[axis] = parseFloat((e.target as HTMLInputElement).value);
    setJoint(v); $(id + 'V').textContent = String(v[axis]); freeHandSync(); rig.solve(); syncJoint();
  });
});
$('jReset').addEventListener('click', () => { if (!rig) return; setJoint([0, 0, 0]); freeHandSync(); rig.solve(); syncJoint(); });
$('jFinger').addEventListener('click', () => {
  // copy this joint's bend to the finger's other two knuckles (handy for a quick wrap)
  if (!rig) return;
  const v = jointVals(), f = jointKey.slice(0, -1);
  for (const n of [1, 2, 3]) { const k = f + n; const cur = currentAnchor().joints?.[k] ?? [0, 0, 0]; setJoint([v[0], cur[1], cur[2]], k); }
  freeHandSync(); rig.solve(); syncJoint(); status('Bend copied across the ' + f.toLowerCase());
});

// --- UI ---
document.querySelectorAll<HTMLButtonElement>('#sideSeg button').forEach((b) => b.addEventListener('click', () => {
  editing = b.dataset.side as Side | 'G';
  if (editing !== 'G') side = editing;
  syncUI();
}));
document.querySelectorAll<HTMLButtonElement>('#modeSeg button').forEach((b) => b.addEventListener('click', () => {
  gizmo.setMode(b.dataset.mode as 'translate' | 'rotate');
  document.querySelectorAll('#modeSeg button').forEach((x) => x.classList.toggle('on', x === b));
}));
document.querySelectorAll<HTMLButtonElement>('#viewSeg button').forEach((b) => b.addEventListener('click', () => {
  view = b.dataset.view as 'orbit' | 'fp';
  gizmo.camera = gizmo2.camera = view === 'fp' ? fpCam : camera;
  orbit.enabled = view === 'orbit';
  document.querySelectorAll('#viewSeg button').forEach((x) => x.classList.toggle('on', x === b));
}));
for (const k of ['curl', 'index', 'thumb'] as const) {
  ($(k) as HTMLInputElement).addEventListener('input', (e) => {
    if (!rig) return;
    const v = parseFloat((e.target as HTMLInputElement).value);
    currentAnchor()[k] = v; $(k + 'V').textContent = String(v); freeHandSync(); rig.solve();
  });
}
($('on') as HTMLInputElement).addEventListener('change', (e) => { if (!rig) return; currentAnchor().on = (e.target as HTMLInputElement).checked; freeHandSync(); rig.solve(); });
$('flip').addEventListener('click', () => { if (!rig) return; const a = rig.anchors[side]; a.sign = -(a.sign ?? rig.curlSign[side]); rig.solve(); status('Curl direction flipped'); });
$('resetHand').addEventListener('click', () => { if (!rig) return; rig.anchors[side] = structuredClone(rig.defaults[side]); readHandle(side); rig.solve(); syncUI(); });
$('resetAll').addEventListener('click', () => { if (!rig) return; rig.setAnchors(null); poses = { ...defaults }; readHandle('R'); readHandle('L'); applyPose(); syncUI(); status('Back to the default hold'); });
$('save').addEventListener('click', () => {
  if (!rig) return;
  saveAnchors(rig.anchors);
  const custom: GunPoses = {}; for (const [k, v] of Object.entries(poses)) if (v !== defaults[k]) custom[k] = v;
  savePoses(custom); saveCoverCfg(coverCfg);
  status('Saved. The game uses these on this device.');
});
const json = () => {
  const custom: GunPoses = {}; for (const [k, v] of Object.entries(poses)) if (v !== defaults[k]) custom[k] = v;
  return JSON.stringify({ anchors: rig?.anchors ?? {}, poses: custom, cover: coverCfg, view: (() => { try { return JSON.parse(localStorage.getItem('pxb.vmtune') ?? 'null'); } catch { return null; } })() }, (_k, v) => (typeof v === 'number' ? Math.round(v * 10000) / 10000 : v), 1);
};
$('copy').addEventListener('click', () => { navigator.clipboard?.writeText(json()).then(() => status('JSON copied')).catch(() => status('Copy blocked: use Download')); });
$('download').addEventListener('click', () => {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([json()], { type: 'application/json' })); a.download = 'anchors.json'; a.click();
});

// ---- HAND GRIP: reset, presets, trigger walk, save/load (marker-space, reused for every gun and character) ----
{
  const J = (a: Anchor, k: string, v: [number, number, number]) => { a.joints = a.joints ?? {}; a.joints[k] = v; };
  const clean = (a: Anchor) => { a.joints = {}; };
  const show = () => { freeHandSync(); rig?.solve(); syncUI(); };
  /** the carry hand: heel of the palm on the back strap; ring and pinky wrapped into the far slots; middle and index in the guard */
  const CARRY = { curl: 38, index: 14, thumb: 18 };
  /** flat open fingers: no hold-pose curl, no joint offsets */
  const openHand = (sd: Side) => { if (!rig) return; const a = rig.anchors[sd]; a.joints = {}; Object.assign(a, { curl: 0, index: 0, thumb: 0, open: true }); };
  const carry = () => {
    if (!rig) return; const a = rig.anchors.R; clean(a); Object.assign(a, CARRY, { on: true, open: false });
    for (const f of ['Ring', 'Pinky']) { J(a, f + '1', [8, 0, 0]); J(a, f + '2', [10, 0, 0]); J(a, f + '3', [10, 0, 0]); }
    for (const n of [1, 2, 3]) J(a, 'Middle' + n, [-14 + n * 2, 0, 0]); // looser: sits in the guard, off the trigger
    J(a, 'Index1', [4, 0, 0]);
    show();
  };
  /** the off hand: four fingers round the front of the foregrip, thumb round the back by the feedneck */
  const fore = () => {
    if (!rig) return; const a = rig.anchors.L; clean(a); Object.assign(a, { curl: 48, index: 46, thumb: 30, on: true, open: false });
    J(a, 'Thumb1', [10, 8, 0]); J(a, 'Thumb2', [12, 0, 0]); J(a, 'Thumb3', [10, 0, 0]);
    show();
  };
  $('gResetHands').addEventListener('click', () => {
    if (!rig) return; rig.setAnchors(null); for (const sd of ['R', 'L'] as Side[]) openHand(sd); readHandle('R'); readHandle('L');
    click2('#bunkerSeg [data-b="any"]'); click2('#actionSeg [data-a="rest"]'); click2('#viewSeg [data-view="orbit"]');
    const gp = rig.gun.getWorldPosition(new THREE.Vector3()); orbit.target.copy(gp); camera.position.copy(gp).add(new THREE.Vector3(0.45, 0.14, 0.34)); orbit.update();
    show(); status('Hands reset to the bare hold');
  });
  function click2(sel: string) { (document.querySelector(sel) as HTMLElement | null)?.click(); }
  $('gCarry').addEventListener('click', carry);
  $('gFore').addEventListener('click', fore);
  // walk the trigger: index on / middle off, then middle on / index off. Tiny travel, like a micro switch.
  let walking = 0;
  $('gWalk').addEventListener('click', () => {
    if (!rig) return;
    if (walking) { clearInterval(walking); walking = 0; $('gWalk').textContent = '▶ TRIGGER WALK'; carry(); return; }
    $('gWalk').textContent = '■ STOP'; let on = 0;
    walking = window.setInterval(() => {
      if (!rig) return; const a = rig.anchors.R; on ^= 1;
      a.index = CARRY.index + (on ? 5 : -2);
      for (const n of [1, 2, 3]) J(a, 'Middle' + n, [-14 + n * 2 + (on ? 0 : 5), 0, 0]);
      show();
    }, 110);
  });
  const gripJson = () => JSON.stringify({ version: 1, anchors: rig?.anchors ?? {} }, (_k, v) => (typeof v === 'number' ? Math.round(v * 10000) / 10000 : v), 1);
  $('gSave').addEventListener('click', () => {
    if (!rig) return; saveAnchors(rig.anchors);
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([gripJson()], { type: 'application/json' })); a.download = 'grip.json'; a.click();
    status('Grip saved for the game and downloaded as grip.json');
  });
  $('gLoad').addEventListener('click', () => $('gFile').click());
  $('gFile').addEventListener('change', async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0]; if (!f || !rig) return;
    try { const d = JSON.parse(await f.text()); rig.setAnchors(d.anchors); readHandle('R'); readHandle('L'); show(); status('Grip loaded'); } catch { status('That file is not a grip'); }
  });
  // ---- camera: free orbit anywhere, frame a hand, standard angles ----
  orbit.listenToKeyEvents(window); orbit.keyPanSpeed = 14; orbit.screenSpacePanning = true; orbit.minDistance = 0.05; orbit.maxDistance = 20;
  let camTarget: 'R' | 'L' | 'both' | 'gun' = 'both', camDir = new THREE.Vector3(1, 0.3, 1).normalize();
  const camFree = () => { click2('#viewSeg [data-view="orbit"]'); document.querySelectorAll<HTMLButtonElement>('#easyView button').forEach((x) => x.classList.toggle('on', x.dataset.v === 'orbit')); };
  const camGo = (dist?: number) => {
    if (!rig) return; camFree(); rig.root.updateMatrixWorld(true);
    const wp = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());
    const hand = (sd: Side) => wp(rig!.joint(sd, 'Middle1')!);
    const t = camTarget === 'gun' ? wp(rig.gun) : camTarget === 'both' ? hand('R').add(hand('L')).multiplyScalar(0.5) : hand(camTarget);
    const d = dist ?? (camTarget === 'gun' ? 1.1 : camTarget === 'both' ? 0.75 : 0.42);
    const gq = rig.gun.getWorldQuaternion(new THREE.Quaternion());
    orbit.target.copy(t); camera.position.copy(t).addScaledVector(camDir.clone().applyQuaternion(gq), d); orbit.update();
  };
  document.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((b) => b.addEventListener('click', () => { camTarget = b.dataset.cam as typeof camTarget; camGo(); }));
  // gun axes: x along the barrel, y up, z across ('top' looks up from underneath: the hopper hides the hands from above)
  const DIRS: Record<string, [number, number, number]> = { sideR: [0, 0.08, 1], sideL: [0, 0.08, -1], top: [0.001, -1, 0], front: [1, 0.05, 0], back: [-1, 0.05, 0] };
  document.querySelectorAll<HTMLButtonElement>('[data-cv]').forEach((b) => b.addEventListener('click', () => { camDir = new THREE.Vector3(...DIRS[b.dataset.cv!]).normalize(); camGo(); }));
  const zoom = (f: number) => { camFree(); camera.position.sub(orbit.target).multiplyScalar(f).add(orbit.target); orbit.update(); };
  $('camIn').addEventListener('click', () => zoom(0.75)); $('camOut').addEventListener('click', () => zoom(1.33));
  $('camFp').addEventListener('click', () => click2('#viewSeg [data-view="fp"]'));
  addEventListener('keydown', (ev) => {
    const t = ev.target as HTMLElement; if (ev.ctrlKey || ev.metaKey || ev.altKey || /INPUT|TEXTAREA|SELECT/.test(t.tagName)) return;
    const k = ev.key.toLowerCase();
    if (k === 'f') { camTarget = 'both'; camGo(); } else if (k === 'u') { camDir = new THREE.Vector3(...DIRS.top).normalize(); camGo(); } else if (k === 'v') { camDir = new THREE.Vector3(...DIRS.sideR).normalize(); camGo(); }
    else if (k === '=' || k === '+') zoom(0.8); else if (k === '-') zoom(1.25);
  });
  // ---- game view camera: the viewmodel tune (x y z rx ry rz scale + fov), shown through the first-person camera ----
  const TUNE_KEY = 'pxb.vmtune', BASE_FOV = 62;
  const TUNE0 = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, scale: 1, tilt: 0, fov: 0 };
  let tune: Record<string, number> = { ...TUNE0 };
  try { const s = localStorage.getItem(TUNE_KEY); if (s) tune = { ...TUNE0, ...JSON.parse(s) }; } catch { /* storage unavailable */ }
  const applyView = () => {
    // the game puts the arms and gun at pivot P in front of the camera; the editor keeps them still and moves the camera by P^-1
    const D = THREE.MathUtils.degToRad, P = new THREE.Matrix4().compose(new THREE.Vector3(tune.x, tune.y, tune.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(D(tune.rx), D(tune.ry), D(tune.rz))), new THREE.Vector3(1, 1, 1) .multiplyScalar(tune.scale || 1));
    P.invert().decompose(fpCam.position, fpCam.quaternion, fpCam.scale);
    fpCam.fov = tune.fov || BASE_FOV; fpCam.updateProjectionMatrix(); fpCam.updateMatrixWorld(true);
  };
  const VROWS: [string, string, number, number, number][] = [
    ['x', 'LEFT / RIGHT', -0.3, 0.3, 0.005], ['y', 'DOWN / UP', -0.3, 0.3, 0.005], ['z', 'FURTHER / CLOSER', -0.4, 0.3, 0.005],
    ['rx', 'BARREL DOWN / UP', -20, 20, 0.5], ['ry', 'ANGLE OUT / IN', -25, 25, 0.5], ['rz', 'CANT', -30, 30, 0.5], ['scale', 'SCALE', 0.5, 1.5, 0.01], ['fov', 'FOV (0 = GAME)', 0, 100, 1],
  ];
  const vsl: Record<string, HTMLInputElement> = {}, vval: Record<string, HTMLElement> = {};
  for (const [k, label, min, max, step] of VROWS) {
    const l = document.createElement('label'), nm = document.createElement('span'), v = document.createElement('span'); nm.textContent = label; v.className = 'v';
    const r = document.createElement('input'); r.type = 'range'; r.min = String(min); r.max = String(max); r.step = String(step);
    r.addEventListener('input', () => { tune[k] = parseFloat(r.value); v.textContent = r.value; applyView(); });
    r.addEventListener('dblclick', () => { r.value = String(TUNE0[k as keyof typeof TUNE0]); r.dispatchEvent(new Event('input')); });
    l.append(nm, v, r); $('vmBox').append(l); vsl[k] = r; vval[k] = v;
  }
  const vmSync = () => { for (const [k] of VROWS) { vsl[k].value = String(tune[k] ?? 0); vval[k].textContent = vsl[k].value; } applyView(); };
  vmSync();
  $('vmSave').addEventListener('click', () => { try { localStorage.setItem(TUNE_KEY, JSON.stringify(tune)); status('Saved: the game uses this view'); } catch { status('Could not save on this device'); } });
  $('vmReset').addEventListener('click', () => { tune = { ...TUNE0 }; vmSync(); });
  // guides: a crosshair and a screen-shaped frame, so the layout can be judged against the real game screen
  const xh = $('xh'), frame = $('frame');
  const guides = () => {
    const fp = view === 'fp', w = innerWidth;
    const f = parseFloat(document.querySelector<HTMLButtonElement>('#frameSeg button.on')?.dataset.f ?? '0');
    if (!fp || !f) { frame.style.display = 'none'; fpRect = null; xh.style.display = fp ? 'block' : 'none'; xh.style.left = '50%'; xh.style.top = '50%'; return; }
    let fw = w, fh = w / f; if (fh > innerHeight) { fh = innerHeight; fw = fh * f; }
    fpRect = { x: (w - fw) / 2, y: (innerHeight - fh) / 2, w: fw, h: fh };
    Object.assign(frame.style, { display: 'block', width: fw + 'px', height: fh + 'px', left: fpRect.x + 'px', top: fpRect.y + 'px' });
    xh.style.display = 'block'; xh.style.left = fpRect.x + fw / 2 + 'px'; xh.style.top = fpRect.y + fh / 2 + 'px';
  };
  document.querySelectorAll<HTMLButtonElement>('#frameSeg button').forEach((b) => b.addEventListener('click', () => { document.querySelectorAll('#frameSeg button').forEach((x) => x.classList.toggle('on', x === b)); guides(); }));
  setInterval(guides, 300);
  // ---- grip type, open hand, elbow / shoulder handles ----
  const GRIP_KEY = ANCHOR_KEY;
  const gripNow = (): '1h' | '2h' => (rig && !rig.anchors.L.on ? '1h' : '2h');
  const setGrip = (g: '1h' | '2h') => {
    if (!rig) return; rig.anchors.L.on = g === '2h'; rig.anchors.R.grip = rig.anchors.L.grip = g;
    freeHandSync(); rig.solve(); syncUI(); badge();
  };
  document.querySelectorAll<HTMLButtonElement>('#gType button').forEach((b) => b.addEventListener('click', () => setGrip(b.dataset.g as '1h' | '2h')));
  function badge() {
    if (!rig) return; const g = gripNow(), saved = localStorage.getItem(GRIP_KEY), same = saved === JSON.stringify(rig.anchors);
    document.querySelectorAll<HTMLButtonElement>('#gType button').forEach((b) => b.classList.toggle('on', b.dataset.g === g));
    const el = $('gBadge'); el.className = 'state ' + (same ? 'ok' : 'dirty');
    el.textContent = (g === '2h' ? '✋✋ 2-HAND GRIP' : '✋ 1-HAND GRIP') + (same ? ' · SAVED DEFAULT' : ' · NOT SAVED AS DEFAULT');
  }
  setInterval(badge, 500);
  $('gDefault').addEventListener('click', () => { if (!rig) return; rig.anchors.R.grip = rig.anchors.L.grip = gripNow(); saveAnchors(rig.anchors); badge(); status('Saved: the game opens with the ' + gripNow().toUpperCase() + ' grip'); });
  $('gOpen').addEventListener('click', () => { openHand(gs); rig?.solve(); jmark(); });
  const aim = new THREE.Object3D(), shoulderH = new THREE.Object3D();
  let armKind: 'elbow' | 'shoulder' | null = null;
  const placeArm = () => {
    if (!rig) return;
    if (!aim.parent) { rig.root.add(aim, shoulderH); aim.add(mark(0xffd23f)); shoulderH.add(mark(0xb084ff)); }
    aim.rotation.set(0, THREE.MathUtils.degToRad(rig.anchors[gs].elbowRoll ?? 0), 0); shoulderH.rotation.set(0, THREE.MathUtils.degToRad(rig.anchors[gs].upperTwist ?? 0), 0);
    aim.position.copy(rig.poleOf(gs)); shoulderH.position.copy(rig.shoulderRest(gs)).add(new THREE.Vector3(...(rig.anchors[gs].shoulder ?? [0, 0, 0])));
  };
  const pickArm = (k: 'elbow' | 'shoulder' | null) => {
    armKind = k; armEdit = !!k; placeArm();
    document.querySelectorAll<HTMLButtonElement>('#armSeg button[data-a]').forEach((b) => b.classList.toggle('on', b.dataset.a === k));
    aim.visible = k === 'elbow'; shoulderH.visible = k === 'shoulder';
    if (k) { gizmo.detach(); gizmo2.showX = gizmo2.showZ = gizmo2.mode === 'translate'; gizmo2.attach(k === 'elbow' ? aim : shoulderH); gizmo2.setMode('translate'); } else gizmo2.detach();
  };
  document.querySelectorAll<HTMLButtonElement>('#armSeg button[data-a]').forEach((b) => b.addEventListener('click', () => pickArm(armKind === b.dataset.a ? null : b.dataset.a as 'elbow' | 'shoulder')));
  gizmo2.addEventListener('objectChange', () => {
    if (!rig || !armKind) return; const a = rig.anchors[gs], rot = gizmo2.mode === 'rotate', deg = (h: THREE.Object3D) => Math.round(THREE.MathUtils.radToDeg(h.rotation.y) * 10) / 10;
    if (armKind === 'elbow') { if (rot) a.elbowRoll = deg(aim); else a.elbow = [aim.position.x, aim.position.y, aim.position.z]; }
    else if (rot) a.upperTwist = deg(shoulderH);
    else { const r = rig.shoulderRest(gs); a.shoulder = [shoulderH.position.x - r.x, shoulderH.position.y - r.y, shoulderH.position.z - r.z]; }
    rig.solve(); status(rot ? (armKind === 'elbow' ? 'Elbow roll ' + a.elbowRoll + '°' : 'Upper arm twist ' + a.upperTwist + '°') : '');
  });
  /** MOVE / ROTATE for whatever is selected: W or G = move, E or R = rotate (rotate on an elbow / shoulder handle = roll it / twist the arm) */
  const setMode = (m: 'translate' | 'rotate') => {
    click2('#modeSeg [data-mode="' + m + '"]'); gizmo2.setMode(m);
    gizmo2.showX = gizmo2.showZ = m === 'translate'; // arm handles roll about one axis only
    document.querySelectorAll<HTMLButtonElement>('#easyMode button').forEach((x) => x.classList.toggle('on', x.dataset.m === m));
    status(m === 'translate' ? 'MOVE (W)' : 'ROTATE (E)');
  };
  document.querySelectorAll<HTMLButtonElement>('#modeSeg button').forEach((b) => b.addEventListener('click', () => { const m = b.dataset.mode as 'translate' | 'rotate'; gizmo2.setMode(m); gizmo2.showX = gizmo2.showZ = m === 'translate'; }));
  addEventListener('keydown', (ev) => {
    const t = ev.target as HTMLElement; if (ev.ctrlKey || ev.metaKey || ev.altKey || /INPUT|TEXTAREA|SELECT/.test(t.tagName) && (t as HTMLInputElement).type !== 'range') return;
    const k = ev.key.toLowerCase();
    if (k === 'w' || k === 'g') setMode('translate'); else if (k === 'e' || k === 'r') setMode('rotate');
    else if (k === '1') pickArm(armKind === 'elbow' ? null : 'elbow'); else if (k === '2') pickArm(armKind === 'shoulder' ? null : 'shoulder');
  });
  $('armReset').addEventListener('click', () => { if (!rig) return; delete rig.anchors[gs].elbow; delete rig.anchors[gs].shoulder; delete rig.anchors[gs].elbowRoll; delete rig.anchors[gs].upperTwist; rig.solve(); placeArm(); });
  document.querySelectorAll<HTMLButtonElement>('#jSide button').forEach((b) => b.addEventListener('click', () => { gs = b.dataset.s as Side; placeArm(); }));
  for (const id of ['sideSeg', 'whatSeg']) $(id).addEventListener('click', () => { if (armKind) { armKind = null; armEdit = false; document.querySelectorAll('#armSeg button').forEach((x) => x.classList.remove('on')); aim.visible = shoulderH.visible = false; gizmo2.detach(); } }, true);
  // ---- every finger joint: bend / spread / twist, either hand ----
  let gs: Side = 'R', gj = 'Index1';
  const panel = $('jPanel'), sliders: Record<string, HTMLInputElement[]> = {}, names: Record<string, HTMLElement> = {};
  const RANGE = [[-120, 120], [-60, 60], [-90, 90]];
  for (const t of ['', 'BEND', 'SPREAD', 'TWIST']) { const d = document.createElement('span'); d.className = 'jh'; d.textContent = t; panel.append(d); }
  for (const k of JOINT_KEYS) {
    const n = document.createElement('span'); n.className = 'jn'; n.textContent = k.slice(0, -1).toUpperCase().slice(0, 3) + ' ' + k.slice(-1); names[k] = n; panel.append(n);
    n.addEventListener('click', () => { gj = k; jmark(); });
    sliders[k] = RANGE.map(([lo, hi], ax) => {
      const r = document.createElement('input'); r.type = 'range'; r.min = String(lo); r.max = String(hi); r.step = '1'; r.value = '0'; r.title = k;
      r.addEventListener('input', () => {
        if (!rig) return; gj = k; const a = rig.anchors[gs]; a.joints = a.joints ?? {};
        const v = [...(a.joints[k] ?? [0, 0, 0])] as [number, number, number]; v[ax] = +r.value;
        if (!v[0] && !v[1] && !v[2]) delete a.joints[k]; else a.joints[k] = v;
        rig.solve(); jmark();
      });
      r.addEventListener('dblclick', () => { r.value = '0'; r.dispatchEvent(new Event('input')); });
      panel.append(r); return r;
    });
  }
  function jmark() {
    if (!rig) return; const j = rig.anchors[gs].joints ?? {};
    for (const k of JOINT_KEYS) { const v = j[k] ?? [0, 0, 0]; sliders[k].forEach((r, i) => { if (document.activeElement !== r) r.value = String(v[i]); }); names[k].classList.toggle('set', !!j[k]); names[k].classList.toggle('on', k === gj); }
    const bone = rig.joint(gs, gj); if (bone) { bone.add(jointDot); jointDot.position.set(0, 0, 0); }
  }
  document.querySelectorAll<HTMLButtonElement>('#jSide button').forEach((b) => b.addEventListener('click', () => {
    gs = b.dataset.s as Side; document.querySelectorAll('#jSide button').forEach((x) => x.classList.toggle('on', x === b)); jmark();
  }));
  $('jZero').addEventListener('click', () => { if (!rig) return; rig.anchors[gs].joints = {}; rig.solve(); jmark(); });
  $('jMirror').addEventListener('click', () => { if (!rig) return; const o: Side = gs === 'R' ? 'L' : 'R'; rig.anchors[o].joints = structuredClone(rig.anchors[gs].joints ?? {}); rig.solve(); status('Joints copied to the ' + (o === 'R' ? 'right' : 'left') + ' hand'); });
  $('jWrist').addEventListener('click', () => { click2('#viewSeg [data-view="orbit"]'); click2('#sideSeg [data-side="' + gs + '"]'); click2('#whatSeg [data-w="' + gs + '"]'); status('Drag the ' + (gs === 'R' ? 'red' : 'teal') + ' wrist marker; ROTATE to turn it'); });
  setInterval(() => { if (document.activeElement && panel.contains(document.activeElement)) return; jmark(); }, 500);
  (window as unknown as { __grip: unknown }).__grip = { carry, fore };
}

// ---- EASY MODE: two poses (tucked, peeking), one save, one preview ----
{
  let playing = false;
  const stateEl = $('easyState');
  const setDirty = (d: boolean) => { stateEl.className = 'state ' + (d ? 'dirty' : 'ok'); stateEl.textContent = d ? '● UNSAVED CHANGES — press SAVE POSES' : '✓ SAVED (game uses it after a refresh)'; };
  const click = (sel: string) => (document.querySelector(sel) as HTMLElement | null)?.click();
  const hints = { tuck: 'TUCKED: you are behind the bunker, marker pulled in low so it stays hidden. Pose it where you want it.', peek: 'PEEKING: you are leaning out to shoot. Pose the marker as you want it when you fire.' };
  const go = (st: 'tuck' | 'peek') => {
    if (playing) return;
    click('#bunkerSeg [data-b="any"]'); click('#playSeg [data-p="in"]'); click(st === 'tuck' ? '#actionSeg [data-a="tuck"]' : '#actionSeg [data-a="peekR"]');
    document.querySelectorAll<HTMLButtonElement>('#stepSeg button').forEach((b) => b.classList.toggle('on', b.dataset.step === st));
    $('easyHint').textContent = hints[st];
    if (view === 'orbit' && rig) { const gp = rig.gun.getWorldPosition(new THREE.Vector3()); orbit.target.copy(gp); camera.position.copy(gp).add(new THREE.Vector3(1.5, 0.5, 1.2)); orbit.update(); }
    click('#sideSeg [data-side="G"]'); document.querySelectorAll<HTMLButtonElement>('#whatSeg button').forEach((b) => b.classList.toggle('on', b.dataset.w === 'G'));
  };
  document.querySelectorAll<HTMLButtonElement>('#stepSeg button').forEach((b) => b.addEventListener('click', () => go(b.dataset.step as 'tuck' | 'peek')));
  document.querySelectorAll<HTMLButtonElement>('#whatSeg button').forEach((b) => b.addEventListener('click', () => {
    click('#sideSeg [data-side="' + b.dataset.w + '"]'); document.querySelectorAll<HTMLButtonElement>('#whatSeg button').forEach((x) => x.classList.toggle('on', x === b));
  }));
  document.querySelectorAll<HTMLButtonElement>('#easyMode button').forEach((b) => b.addEventListener('click', () => {
    click('#modeSeg [data-mode="' + b.dataset.m + '"]'); document.querySelectorAll<HTMLButtonElement>('#easyMode button').forEach((x) => x.classList.toggle('on', x === b));
  }));
  gizmo.addEventListener('objectChange', () => setDirty(true));
  document.querySelectorAll<HTMLButtonElement>('#easyView button').forEach((b) => b.addEventListener('click', () => {
    click('#viewSeg [data-view="' + b.dataset.v + '"]'); document.querySelectorAll<HTMLButtonElement>('#easyView button').forEach((x) => x.classList.toggle('on', x === b));
    if (b.dataset.v === 'orbit') go(document.querySelector<HTMLButtonElement>('#stepSeg button.on')?.dataset.step === 'peek' ? 'peek' : 'tuck');
  }));
  $('easySave').addEventListener('click', () => { click('#save'); setDirty(false); });
  $('easyReset').addEventListener('click', () => { click('#resetPose'); setDirty(true); });
  // watch the blend between the two poses, the way the game moves the marker
  $('easyPlay').addEventListener('click', () => {
    if (!rig || playing) return; playing = true;
    const key = (a: string) => poses[a] ?? poseFor(poses, null, a as PoseAction), A = key('tuck'), B = key('peekR');
    const keep = rig.gun.position.clone(), keepQ = rig.gun.quaternion.clone();
    const SEQ: [number, number, number][] = [[0, 0, 0.6], [0, 1, 0.5], [1, 1, 0.9], [1, 0, 0.5], [0, 0, 0.4]]; // [from, to, seconds]
    let i = 0, t0 = performance.now();
    const ease = (x: number) => x * x * (3 - 2 * x);
    const tick = () => {
      if (!rig) { playing = false; return; }
      const [f, to, d] = SEQ[i], u = Math.min(1, (performance.now() - t0) / 1000 / d);
      const p = blendPose(f ? B : A, to ? B : A, f === to ? 0 : ease(u), (a) => a);
      rig.gun.position.set(p.pos[0], p.pos[1], p.pos[2]); rig.gun.quaternion.set(...p.quat); rig.gun.updateMatrixWorld(true); freeHandSync(); rig.solve();
      if (u >= 1) { i++; t0 = performance.now(); if (i >= SEQ.length) { playing = false; rig.gun.position.copy(keep); rig.gun.quaternion.copy(keepQ); rig.gun.updateMatrixWorld(true); freeHandSync(); rig.solve(); return; } }
      requestAnimationFrame(tick);
    };
    tick();
  });
  // start in first person, tucked, moving the marker
  setTimeout(() => { click('#viewSeg [data-view="fp"]'); go('tuck'); setDirty(false); }, 600);
}

// ---- EASY MODE: drag straight on the picture, nudge pad, distance to bunker ----
{
  const cv = canvas; let drag: { x: number; y: number } | null = null;
  const target = () => gizmo.object as THREE.Object3D | undefined;
  const apply = () => { gizmo.dispatchEvent({ type: 'objectChange' } as never); };
  // a vector in the eye's space (x right, y up, z toward you) -> the dragged object's own parent space
  const move = (v: THREE.Vector3) => {
    const o = target(); if (!o || !rig) return;
    o.updateWorldMatrix(true, false);
    const inv = new THREE.Matrix4().copy(o.parent ? o.parent.matrixWorld : new THREE.Matrix4()).invert();
    const w = v.clone().applyMatrix4(rig.root.matrixWorld.clone().setPosition(0, 0, 0)); // direction only
    o.position.add(w.transformDirection(inv).multiplyScalar(v.length()));
    o.updateMatrixWorld(true); apply();
  };
  cv.addEventListener('pointerdown', (e) => {
    if (view !== 'fp' || e.button !== 0 || !target() || gizmo.axis || gizmo.dragging) return;
    drag = { x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const o = target(); if (!o) return;
    const wp = o.getWorldPosition(new THREE.Vector3()).applyMatrix4(fpCam.matrixWorldInverse.clone().identity()), depth = Math.max(0.1, Math.abs(wp.z) || 0.5);
    const k = (2 * Math.tan(THREE.MathUtils.degToRad(fpCam.fov / 2)) * depth) / innerHeight;
    move(new THREE.Vector3((e.clientX - drag.x) * k, -(e.clientY - drag.y) * k, 0)); drag = { x: e.clientX, y: e.clientY };
  });
  const end = () => { drag = null; }; cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  cv.addEventListener('wheel', (e) => { if (view !== 'fp' || !target()) return; e.preventDefault(); move(new THREE.Vector3(0, 0, (e.deltaY > 0 ? 1 : -1) * 0.01)); }, { passive: false });
  const nudge = (x: number, y: number, z: number) => () => move(new THREE.Vector3(x * 0.01, y * 0.01, z * 0.01));
  const pad = $('nudge'); const mk2 = (t: string, f: () => void) => { const b = document.createElement('button'); b.textContent = t; b.addEventListener('click', f); pad.append(b); };
  mk2('◀', nudge(-1, 0, 0)); mk2('▲', nudge(0, 1, 0)); mk2('▼', nudge(0, -1, 0)); mk2('▶', nudge(1, 0, 0)); mk2('NEARER', nudge(0, 0, 1)); mk2('FARTHER', nudge(0, 0, -1));
  // distance from the eye to the bunker face
  const ed = $('easyDist') as HTMLInputElement, dv = $('easyDistV');
  ed.addEventListener('input', () => { dv.textContent = ed.value; const d = $('dist') as HTMLInputElement; d.value = ed.value; d.dispatchEvent(new Event('input')); });
  const sync = () => { if (document.activeElement === ed) return; const v = String(Math.round(curDist() * 100)); ed.value = v; dv.textContent = v; };
  setInterval(sync, 700);
  document.querySelectorAll<HTMLButtonElement>('.bigsl .btns button').forEach((b) => b.addEventListener('click', () => {
    const d = b.dataset.d!; ed.value = String(d === 'reset' ? 38 : Math.max(6, Math.min(100, +ed.value + +d))); ed.dispatchEvent(new Event('input'));
  }));
  // side view: a little box for the camera (your eye), with lines showing what it sees
  let camBox: THREE.Group | null = null;
  setInterval(() => {
    if (!rig) return;
    if (!camBox) {
      camBox = new THREE.Group();
      const m = new THREE.MeshBasicMaterial({ color: 0xff9f1c, depthTest: false });
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.1), m), lens = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, 0.05, 16), m);
      lens.rotation.x = Math.PI / 2; lens.position.z = -0.075;
      const h = Math.tan(THREE.MathUtils.degToRad(fpCam.fov / 2)), w = h * fpCam.aspect, L = 0.9, pts: number[] = [];
      for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) pts.push(0, 0, 0, sx * w * L, sy * h * L, -L);
      const fr = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)), new THREE.LineBasicMaterial({ color: 0xff9f1c, transparent: true, opacity: 0.6, depthTest: false }));
      camBox.add(body, lens, fr); camBox.traverse((o) => (o.renderOrder = 12)); rig.root.add(camBox);
    }
    camBox.visible = view === 'orbit';
  }, 300);
}

function loop() {
  requestAnimationFrame(loop);
  orbit.update();
  if (view === 'fp') {
    const W = innerWidth, H = innerHeight;
    renderer.setScissorTest(false); renderer.setViewport(0, 0, W, H); renderer.clear();
    const r = fpRect ?? { x: 0, y: 0, w: W, h: H };
    const a = r.w / r.h; if (Math.abs(fpCam.aspect - a) > 1e-4) { fpCam.aspect = a; fpCam.updateProjectionMatrix(); }
    renderer.setScissorTest(true); renderer.setViewport(r.x, H - r.y - r.h, r.w, r.h); renderer.setScissor(r.x, H - r.y - r.h, r.w, r.h);
    renderer.render(scene, fpCam); renderer.setScissorTest(false); renderer.setViewport(0, 0, W, H);
  } else renderer.render(scene, camera);
}
loop();
(window as unknown as { __ed: unknown }).__ed = { get rig() { return rig; }, handles, gizmo, orbit, camera, get poses() { return poses; } };
