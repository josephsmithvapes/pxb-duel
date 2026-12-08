import * as THREE from 'three';
import { buildWorld } from './world';
import { Input } from './input';
import { Paint, BALL } from './paint';
import { PeekBot } from './bot';
import { Viewmodel, DEFAULT_TUNE, type VMTune } from './viewmodel';
import { newPlayer, stepPlayer, eyePosition, type PlayerInput } from '../shared/player';
import { Sfx } from './sfx';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.autoClear = false;

const FOV = 62; // vertical; ~90° horizontal on a phone in landscape
const world = buildWorld();
const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 200);
world.scene.add(camera);
const vm = new Viewmodel(FOV, 1);
vm.load('models/viewmodel.glb').catch((e) => console.error('viewmodel', e));

const input = new Input(canvas);
const paint = new Paint(world.scene, [...world.solids, world.ground]);
const bot = new PeekBot(world.scene, -3.5, -13.7);
paint.targets.push(bot);
const sfx = new Sfx();

let player = newPlayer(1);
let shots = 0, cooldown = 0, started = false;
const statsEl = document.getElementById('stats')!;
const fpsEl = document.getElementById('fps')!;
const stanceEl = document.getElementById('stanceLbl')!;
const stanceBtn = document.getElementById('stance')!;
const updateStats = () => { statsEl.textContent = `Hits ${bot.hits} · Shots ${shots}`; };
bot.onHitCb = () => { updateStats(); sfx.hit(); };
paint.onBreakNear = (p) => { const d = p.distanceTo(camera.position); if (d < 3) sfx.breakNear(1 - d / 3); };

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = vm.camera.aspect = w / h;
  camera.updateProjectionMatrix(); vm.camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

document.getElementById('go')!.addEventListener('click', () => {
  document.getElementById('start')!.style.display = 'none';
  started = true; sfx.unlock();
  if (!input.touchActive) canvas.requestPointerLock?.();
});
addEventListener('keydown', (e) => { if (e.code === 'KeyR') reset(); });
function reset() { player = newPlayer(1); paint.clearSplats(); bot.hits = 0; shots = 0; updateStats(); }

// --- viewmodel tuning panel (values persist on this device) ---
const TUNE_KEY = 'pxb.vmtune';
try { const s = localStorage.getItem(TUNE_KEY); if (s) vm.tune = { ...DEFAULT_TUNE, ...JSON.parse(s) }; } catch { /* storage unavailable */ }
buildTunePanel();
function buildTunePanel() {
  const panel = document.getElementById('tune')!;
  const btn = document.getElementById('tuneBtn')!;
  btn.addEventListener('click', () => { panel.style.display = panel.style.display === 'block' ? 'none' : 'block'; });
  const rows: [keyof VMTune, string, number, number, number][] = [
    ['x', 'Right / left (m)', -0.3, 0.3, 0.005], ['y', 'Up / down (m)', -0.3, 0.3, 0.005], ['z', 'Closer / further (m)', -0.4, 0.3, 0.005],
    ['rx', 'Barrel up / down (°)', -20, 20, 0.5], ['ry', 'Angle in / out (°)', -25, 25, 0.5], ['rz', 'Cant (°)', -30, 30, 0.5],
    ['scale', 'Scale', 0.5, 1.5, 0.01],
  ];
  const code = document.createElement('code');
  const show = () => { code.textContent = JSON.stringify(vm.tune); try { localStorage.setItem(TUNE_KEY, code.textContent); } catch { /* ignore */ } };
  for (const [k, label, min, max, step] of rows) {
    const l = document.createElement('label');
    const r = document.createElement('input'); r.type = 'range'; r.min = String(min); r.max = String(max); r.step = String(step); r.value = String(vm.tune[k]);
    const v = document.createElement('span'); v.textContent = String(vm.tune[k]);
    r.addEventListener('input', () => { vm.tune[k] = parseFloat(r.value); v.textContent = r.value; show(); });
    l.append(label, r, v); panel.append(l);
  }
  const resetBtn = document.createElement('button'); resetBtn.textContent = 'Reset';
  resetBtn.addEventListener('click', () => { vm.tune = { ...DEFAULT_TUNE }; panel.innerHTML = ''; buildTunePanelRows(); });
  const copyBtn = document.createElement('button'); copyBtn.textContent = 'Copy values';
  copyBtn.addEventListener('click', () => { navigator.clipboard?.writeText(code.textContent ?? '').catch(() => {}); copyBtn.textContent = 'Copied'; });
  panel.append(code, copyBtn, resetBtn); show();
  function buildTunePanelRows() { try { localStorage.removeItem(TUNE_KEY); } catch { /* ignore */ } location.reload(); }
}

// --- firing ---
const aimRay = new THREE.Raycaster();
const tmpV = new THREE.Vector3(), origin = new THREE.Vector3(), aim = new THREE.Vector3();
function fireBall() {
  camera.getWorldDirection(tmpV);
  aimRay.set(camera.position, tmpV); aimRay.far = 70;
  const hit = aimRay.intersectObjects([...world.solids, bot.group], true)[0];
  aim.copy(hit ? hit.point : camera.position.clone().addScaledVector(tmpV, 40));
  origin.set(0.13, -0.16, -0.55).applyMatrix4(camera.matrixWorld); // roughly the barrel tip
  const dir = aim.clone().sub(origin).normalize();
  // spread grows when moving; sprinting or sliding shots are wild
  const deg = 0.35 + Math.min(1, player.speed / 4) * 1.2 + (player.sprinting ? 3.5 : 0) + (player.slide > 0 ? 2.5 : 0);
  const sp = THREE.MathUtils.degToRad(deg);
  const up = new THREE.Vector3(0, 1, 0), right = new THREE.Vector3().crossVectors(dir, up).normalize(), u2 = new THREE.Vector3().crossVectors(right, dir);
  const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * sp;
  dir.addScaledVector(right, Math.cos(a) * r).addScaledVector(u2, Math.sin(a) * r).normalize();
  paint.fire(origin, dir, 0xff4fa3, 0);
  shots++; updateStats(); vm.fired(); sfx.shot();
}

// --- main loop: fixed 60 Hz simulation, render every frame ---
const STEP = 1 / 60;
let acc = 0, last = performance.now(), fpsT = 0, frames = 0;
let lastLook = { x: 0, y: 0 };
function frame(now: number) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  const i = input.read(dt);
  lastLook = { x: i.lookX, y: i.lookY };
  if (started) {
    let first = true;
    acc += dt;
    while (acc >= STEP) {
      const pi: PlayerInput = { moveX: i.moveX, moveY: i.moveY, yawDelta: first ? -i.lookX : 0, pitchDelta: first ? i.lookY : 0, sprint: i.sprint, lean: i.lean, popUp: i.popUp, stance: first && i.stance, fire: i.fire };
      stepPlayer(player, pi, STEP);
      first = false; acc -= STEP;
    }
    if (first) { player.yaw -= i.lookX; player.pitch = Math.max(-1.45, Math.min(1.45, player.pitch + i.lookY)); if (i.stance) stepPlayer(player, { moveX: 0, moveY: 0, yawDelta: 0, pitchDelta: 0, sprint: false, lean: i.lean, popUp: i.popUp, stance: true, fire: false }, 0); }
    cooldown -= dt;
    if (i.fire && cooldown <= 0) { fireBall(); cooldown = 1 / BALL.rof; }
  }

  const [ex, ey, ez] = eyePosition(player);
  camera.position.set(ex, ey, ez);
  camera.rotation.set(player.pitch, player.yaw, -player.lean * THREE.MathUtils.degToRad(9), 'YXZ');
  camera.updateMatrixWorld();
  vm.camera.quaternion.identity(); vm.camera.position.set(0, 0, 0);

  paint.update(dt);
  bot.update(dt, player.x, player.z);
  vm.update(dt, lastLook.x, lastLook.y, player.speed, player.sprinting, player.lean, player.slide > 0);
  const stanceText = player.slide > 0 ? 'SLIDE' : player.sprinting ? 'SPRINT' : player.stance === 'kneel' ? (player.popUp > 0.5 ? 'RISE' : 'KNEEL') : 'STAND';
  stanceEl.textContent = stanceText;
  stanceBtn.textContent = player.stance === 'kneel' ? 'STAND' : 'KNEEL';

  renderer.clear();
  renderer.render(world.scene, camera);
  if (vm.loaded) { renderer.clearDepth(); renderer.render(vm.scene, vm.camera); }

  frames++; fpsT += dt;
  if (fpsT > 0.5) { fpsEl.textContent = `${Math.round(frames / fpsT)} fps`; frames = 0; fpsT = 0; }
}
requestAnimationFrame(frame);

// expose for automated checks
(window as unknown as { __pxb: unknown }).__pxb = { camera, vm, bot, get state() { return player; } };
