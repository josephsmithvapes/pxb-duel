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
import { HandRig, loadSavedAnchors, saveAnchors, FINGER_NAMES, type Side, type Anchor } from '../client/handrig';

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
let jointKey = 'Index1';
const jointDot = new THREE.Mesh(new THREE.SphereGeometry(0.004, 12, 10), new THREE.MeshBasicMaterial({ color: 0xffd23f, depthTest: false }));
jointDot.renderOrder = 11;
const handles: Record<Side, THREE.Object3D> = { R: new THREE.Object3D(), L: new THREE.Object3D() };
const gizmo = new TransformControls(camera, canvas);
gizmo.setSize(0.8);
scene.add(gizmo.getHelper());
gizmo.addEventListener('dragging-changed', (e) => { orbit.enabled = !(e as unknown as { value: boolean }).value; });
gizmo.addEventListener('objectChange', () => { if (!rig) return; writeHandle(side); rig.solve(); });

function mark(color: number) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.SphereGeometry(0.012, 16, 12), new THREE.MeshBasicMaterial({ color, depthTest: false })));
  const ax = new THREE.AxesHelper(0.06); (ax.material as THREE.Material).depthTest = false; g.add(ax);
  g.renderOrder = 10; g.traverse((o) => (o.renderOrder = 10));
  return g;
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
  const a = rig.anchors[side];
  for (const k of ['curl', 'index', 'thumb'] as const) { ($(k) as HTMLInputElement).value = String(a[k]); $(k + 'V').textContent = String(a[k]); }
  ($('on') as HTMLInputElement).checked = a.on;
  document.querySelectorAll<HTMLButtonElement>('#sideSeg button').forEach((b) => b.classList.toggle('on', b.dataset.side === side));
  gizmo.attach(handles[side]);
  syncJoint();
}
const status = (t: string) => { $('status').textContent = t; setTimeout(() => { if ($('status').textContent === t) $('status').textContent = ''; }, 2500); };

new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).load('models/viewmodel.glb', (gltf) => {
  const root = gltf.scene;
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.frustumCulled = false; });
  scene.add(root);
  // apply the hold pose once, then hand over to the rig
  const clip = gltf.animations.find((a) => a.name === 'hold_two_hand') ?? gltf.animations[0];
  if (clip) { const mx = new THREE.AnimationMixer(root); mx.clipAction(clip).play(); mx.update(0.01); } // left running-free: stop() would restore the T-pose
  rig = new HandRig(root);
  rig.setAnchors(loadSavedAnchors());
  for (const s of ['R', 'L'] as Side[]) {
    rig.gun.add(handles[s]); handles[s].add(mark(s === 'R' ? 0xff4655 : 0x3fe0c5)); readHandle(s);
  }
  rig.solve();
  const gp = rig.gun.getWorldPosition(new THREE.Vector3());
  orbit.target.copy(gp); camera.position.copy(gp).add(new THREE.Vector3(0.75, 0.22, 0.55)); orbit.update();
  syncUI();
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
  const a = rig!.anchors[side];
  return a.joints?.[jointKey] ?? [0, 0, 0];
}
function setJoint(v: [number, number, number], key = jointKey) {
  const a = rig!.anchors[side];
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
  const joints = rig.anchors[side].joints ?? {};
  jgrid.querySelectorAll<HTMLButtonElement>('button').forEach((b) => { b.classList.toggle('on', b.dataset.key === jointKey); b.classList.toggle('set', !!joints[b.dataset.key!]); });
  const bone = rig.joint(side, jointKey);
  if (bone) { bone.add(jointDot); jointDot.position.set(0, 0, 0); }
}
(['jb', 'js', 'jt'] as const).forEach((id, axis) => {
  ($(id) as HTMLInputElement).addEventListener('input', (e) => {
    if (!rig) return;
    const v = [...jointVals()] as [number, number, number];
    v[axis] = parseFloat((e.target as HTMLInputElement).value);
    setJoint(v); $(id + 'V').textContent = String(v[axis]); rig.solve(); syncJoint();
  });
});
$('jReset').addEventListener('click', () => { if (!rig) return; setJoint([0, 0, 0]); rig.solve(); syncJoint(); });
$('jFinger').addEventListener('click', () => {
  // copy this joint's bend to the finger's other two knuckles (handy for a quick wrap)
  if (!rig) return;
  const v = jointVals(), f = jointKey.slice(0, -1);
  for (const n of [1, 2, 3]) { const k = f + n; const cur = rig.anchors[side].joints?.[k] ?? [0, 0, 0]; setJoint([v[0], cur[1], cur[2]], k); }
  rig.solve(); syncJoint(); status('Bend copied across the ' + f.toLowerCase());
});

// --- UI ---
document.querySelectorAll<HTMLButtonElement>('#sideSeg button').forEach((b) => b.addEventListener('click', () => { side = b.dataset.side as Side; syncUI(); }));
document.querySelectorAll<HTMLButtonElement>('#modeSeg button').forEach((b) => b.addEventListener('click', () => {
  gizmo.setMode(b.dataset.mode as 'translate' | 'rotate');
  document.querySelectorAll('#modeSeg button').forEach((x) => x.classList.toggle('on', x === b));
}));
document.querySelectorAll<HTMLButtonElement>('#viewSeg button').forEach((b) => b.addEventListener('click', () => {
  view = b.dataset.view as 'orbit' | 'fp';
  gizmo.camera = view === 'fp' ? fpCam : camera;
  orbit.enabled = view === 'orbit';
  document.querySelectorAll('#viewSeg button').forEach((x) => x.classList.toggle('on', x === b));
}));
for (const k of ['curl', 'index', 'thumb'] as const) {
  ($(k) as HTMLInputElement).addEventListener('input', (e) => {
    if (!rig) return;
    const v = parseFloat((e.target as HTMLInputElement).value);
    (rig.anchors[side] as Anchor)[k] = v; $(k + 'V').textContent = String(v); rig.solve();
  });
}
($('on') as HTMLInputElement).addEventListener('change', (e) => { if (!rig) return; rig.anchors[side].on = (e.target as HTMLInputElement).checked; rig.solve(); });
$('flip').addEventListener('click', () => { if (!rig) return; const a = rig.anchors[side]; a.sign = -(a.sign ?? rig.curlSign[side]); rig.solve(); status('Curl direction flipped'); });
$('resetHand').addEventListener('click', () => { if (!rig) return; rig.anchors[side] = structuredClone(rig.defaults[side]); readHandle(side); rig.solve(); syncUI(); });
$('resetAll').addEventListener('click', () => { if (!rig) return; rig.setAnchors(null); readHandle('R'); readHandle('L'); rig.solve(); syncUI(); status('Back to the default hold'); });
$('save').addEventListener('click', () => { if (!rig) return; saveAnchors(rig.anchors); status('Saved. The game uses these on this device.'); });
const json = () => JSON.stringify(rig?.anchors ?? {}, (_k, v) => (typeof v === 'number' ? Math.round(v * 10000) / 10000 : v), 1);
$('copy').addEventListener('click', () => { navigator.clipboard?.writeText(json()).then(() => status('JSON copied')).catch(() => status('Copy blocked: use Download')); });
$('download').addEventListener('click', () => {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([json()], { type: 'application/json' })); a.download = 'anchors.json'; a.click();
});

function loop() {
  requestAnimationFrame(loop);
  orbit.update();
  renderer.render(scene, view === 'fp' ? fpCam : camera);
}
loop();
(window as unknown as { __ed: unknown }).__ed = { get rig() { return rig; }, handles, gizmo, orbit, camera };
