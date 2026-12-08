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
import { HandRig, loadSavedAnchors, saveAnchors, type Side, type Anchor } from '../client/handrig';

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
(window as unknown as { __ed: unknown }).__ed = { get rig() { return rig; }, handles, gizmo };
