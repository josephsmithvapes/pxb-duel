// Bot setup: preview every clip, set which clip the bot uses for each move, adjust how she grips the marker,
// and try kits. Everything saves to this browser's storage, which the game reads (same site).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { applyKit, loadKit, TEAMS, DESIGNS, PANTS_DESIGNS, COMBOS, type Kit, type TeamId, type DesignId, type PantsDesignId } from '../client/kits';
import { BotBody, BOT_STATES, BOT_GRIP_KEY, BOT_MOVES_KEY, loadBotMoves, saveClipGrip, saveGripSet, type BotState } from '../client/bot';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio)); renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x151b22);
const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 1.2));
const sun = new THREE.DirectionalLight(0xffffff, 2); sun.position.set(2, 4, 3); scene.add(sun);
scene.add(new THREE.GridHelper(8, 16, 0x3a4a5a, 0x26323e));
const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.02, 50); camera.position.set(1.6, 1.4, 3.2);
const orbit = new OrbitControls(camera, renderer.domElement); orbit.target.set(0, 0.95, 0); orbit.update();
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });
const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.setSpace('local'); gizmo.setSize(0.7);
gizmo.addEventListener('dragging-changed', (e) => { orbit.enabled = !e.value; });
scene.add(gizmo.getHelper());

const info = document.getElementById('info')!, list = document.getElementById('list')!;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const el = (tag: string, props: Record<string, any> = {}, parent: HTMLElement = list): any => {
  const e = Object.assign(document.createElement(tag), props); parent.append(e); return e;
};
const heading = (t: string) => el('div', { className: 'grp', textContent: t });
let body: BotBody | null = null;
let paused = false;

const ld = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
Promise.all([ld.loadAsync('models/player_f.glb'), ld.loadAsync('models/marker_tp.glb')]).then(([g, m]) => {
  body = new BotBody(g, m.scene);
  scene.add(body.root);
  let kit: Kit = loadKit(); applyKit(g.scene, kit);
  const clips = body.clipNames();
  info.textContent = `${clips.length} clips`;
  const nice = (c: string) => c.replace(/^m_/, '★ ').replace(/_/g, ' ').toUpperCase();

  // ---- MOVES: which clip the bot plays for each thing she does ----
  heading('BOT MOVES');
  el('div', { className: 'hint', textContent: 'Pick the clip for each move. ★ = your custom clips. Saved moves apply in the game after a refresh.' });
  const moves = loadBotMoves();
  for (const k of Object.keys(BOT_STATES) as BotState[]) {
    const box = el('div', { className: 'move' });
    el('div', { className: 'lbl', textContent: BOT_STATES[k].label }, box);
    const sel = el('select', {}, box);
    for (const c of clips) el('option', { value: c, textContent: nice(c), selected: c === moves[k].clip }, sel);
    const sp = el('input', { type: 'range', min: '0.3', max: '2', step: '0.05', value: String(moves[k].speed) }, box);
    const spv = el('span', { className: 'val', textContent: moves[k].speed.toFixed(2) + '×' }, box);
    const prev = () => { body!.play(moves[k].clip, 0.15, moves[k].speed, k === 'death'); };
    sel.onchange = () => { moves[k].clip = sel.value; prev(); };
    sp.oninput = () => { moves[k].speed = parseFloat(sp.value); spv.textContent = moves[k].speed.toFixed(2) + '×'; prev(); };
    el('button', { textContent: 'PREVIEW', onclick: prev }, box);
    const hint = el('div', { className: 'hint' }, box);
    const showGrip = () => { hint.textContent = 'Grip for this clip: ' + (body!.clipGrip[moves[k].clip] ?? '2H') + ' (toggle in ALL CLIPS)'; };
    showGrip(); sel.addEventListener('change', showGrip);
  }
  const mrow = el('div', { className: 'row2' });
  el('button', { textContent: 'SAVE MOVES', className: 'on', onclick: (e: MouseEvent) => { localStorage.setItem(BOT_MOVES_KEY, JSON.stringify(moves)); flash(e.target as HTMLButtonElement, 'SAVED'); } }, mrow);
  el('button', { textContent: 'RESET', onclick: () => { localStorage.removeItem(BOT_MOVES_KEY); location.reload(); } }, mrow);

  // ---- GRIP: marker in her right hand, right hand pose, left hand on the marker, finger wrap ----
  heading('BOT GRIP');
  el('div', { className: 'hint', textContent: 'The marker is held in her right hand. MARKER moves it in that hand. RIGHT HAND moves her hand off the clip\'s pose (the marker comes with it). LEFT HAND sets where her left hand grabs. PAUSE holds a pose. Save for every clip, or just the clip that\'s playing.' });
  const scopeInfo = el('div', { className: 'hint' });
  const showScope = () => { const c = body!.currentClip(); scopeInfo.textContent = 'Playing: ' + nice(c) + ' · ' + (body!.gripSet.clips[c] ? 'has its own grip' : 'uses the all-clips grip'); };
  const trow = el('div', { className: 'row2' });
  let editing: 'gun' | 'R' | 'L' | null = null;
  const order = ['gun', 'R', 'L'];
  const rProxy = new THREE.Object3D(); scene.add(rProxy);
  const tgtBtn = (label: string, k: 'gun' | 'R' | 'L') => el('button', { textContent: label, onclick: () => {
    editing = editing === k ? null : k;
    trow.querySelectorAll('button').forEach((x: HTMLButtonElement) => x.classList.remove('on'));
    if (!editing) { gizmo.detach(); return; }
    (trow.children[order.indexOf(k)] as HTMLElement).classList.add('on');
    const obj = k === 'gun' ? body!.gun : k === 'R' ? rProxy : body!.targets.L;
    gizmo.attach(obj); orbit.target.copy(obj.getWorldPosition(new THREE.Vector3())); orbit.update();
  } }, trow);
  tgtBtn('MARKER', 'gun'); tgtBtn('RIGHT HAND', 'R'); tgtBtn('LEFT HAND', 'L');
  // dragging: write straight into the live grip, and keep it (no easing back)
  let dragging = false;
  gizmo.addEventListener('dragging-changed', (e) => { dragging = !!e.value; });
  gizmo.addEventListener('objectChange', () => {
    if (editing === 'R') body!.setRightHandWorld(rProxy.position, rProxy.quaternion);
    body!.holdCurrent();
  });
  (window as unknown as { __afterUpdate: () => void }).__afterUpdate = () => {
    // the right-hand handle sits on her hand unless you're dragging it
    if (!dragging && body) { const rh = body.gun.parent!; rh.getWorldPosition(rProxy.position); rh.getWorldQuaternion(rProxy.quaternion); }
    showScope();
  };
  const grow = el('div', { className: 'row2' });
  const modeBtn = el('button', { textContent: 'MOVE' }, grow);
  const pauseBtn = el('button', { textContent: 'PAUSE' }, grow);
  el('button', { textContent: 'SNAP', onclick: () => { body!.snapToGrips(); body!.holdCurrent(); } }, grow);
  el('button', { textContent: 'RESET HAND', onclick: () => { body!.rightDelta.pos.set(0, 0, 0); body!.rightDelta.quat.identity(); body!.holdCurrent(); } }, grow);
  modeBtn.onclick = () => { const r = gizmo.getMode() === 'translate'; gizmo.setMode(r ? 'rotate' : 'translate'); modeBtn.textContent = r ? 'ROTATE' : 'MOVE'; };
  pauseBtn.onclick = () => { paused = !paused; pauseBtn.classList.toggle('on', paused); pauseBtn.textContent = paused ? 'PLAY' : 'PAUSE'; };
  const slider = (label: string, min: number, max: number, val: number, on: (v: number) => void) => {
    const box = el('div', { className: 'move' });
    el('div', { className: 'lbl', textContent: label }, box);
    const r = el('input', { type: 'range', min: String(min), max: String(max), step: '0.01', value: String(val) }, box);
    const v = el('span', { className: 'val', textContent: val.toFixed(2) }, box);
    r.oninput = () => { v.textContent = parseFloat(r.value).toFixed(2); on(parseFloat(r.value)); body!.holdCurrent(); };
  };
  const ikRow = el('div', { className: 'row2' });
  const ikBtn = el('button', { textContent: body.leftIK.on ? 'LEFT HAND ON MARKER: ON' : 'LEFT HAND ON MARKER: OFF', className: body.leftIK.on ? 'on' : '' }, ikRow);
  ikBtn.onclick = () => { body!.leftIK.on = !body!.leftIK.on; ikBtn.textContent = body!.leftIK.on ? 'LEFT HAND ON MARKER: ON' : 'LEFT HAND ON MARKER: OFF'; ikBtn.classList.toggle('on', body!.leftIK.on); body!.holdCurrent(); };
  slider('LEFT HAND BLEND (CLIP ↔ MARKER)', 0, 1, body.leftIK.w, (v) => (body!.leftIK.w = v));
  slider('RIGHT FINGER CURL', -0.5, 1, body.curl.R, (v) => (body!.curl.R = v));
  slider('LEFT FINGER CURL', -0.5, 1, body.curl.L, (v) => (body!.curl.L = v));
  const grow2 = el('div', { className: 'row2' });
  el('button', { textContent: 'SAVE FOR ALL CLIPS', className: 'on', onclick: (e: MouseEvent) => { body!.gripSet.all = body!.gripData(); saveGripSet(body!.gripSet); flash(e.target as HTMLButtonElement, 'SAVED'); } }, grow2);
  el('button', { textContent: 'SAVE FOR THIS CLIP', className: 'on', onclick: (e: MouseEvent) => { body!.gripSet.clips[body!.currentClip()] = body!.gripData(); saveGripSet(body!.gripSet); flash(e.target as HTMLButtonElement, 'SAVED'); } }, grow2);
  const grow3 = el('div', { className: 'row2' });
  el('button', { textContent: 'CLEAR THIS CLIP', onclick: () => { delete body!.gripSet.clips[body!.currentClip()]; saveGripSet(body!.gripSet); body!.applyGrip(body!.gripFor(body!.currentClip()), true); } }, grow3);
  el('button', { textContent: 'AUTO (CLEAR ALL)', onclick: () => { localStorage.removeItem(BOT_GRIP_KEY); location.reload(); } }, grow3);
  el('button', { textContent: 'COPY', onclick: (e: MouseEvent) => {
    navigator.clipboard?.writeText(JSON.stringify({ grips: body!.gripSet, moves, clipGrip: body!.clipGrip })).catch(() => {}); flash(e.target as HTMLButtonElement, 'COPIED');
  } }, grow3);

  // ---- KIT ----
  heading('KIT');
  const krow = el('div', { className: 'row2' });
  for (const t of Object.keys(TEAMS) as TeamId[]) el('button', { textContent: TEAMS[t].label, onclick: () => { kit = { ...kit, team: t }; applyKit(g.scene, kit); } }, krow);
  const drow = el('div', { className: 'row2' });
  for (const d of Object.keys(DESIGNS) as DesignId[]) el('button', { textContent: DESIGNS[d].label, onclick: () => { kit = { ...kit, design: d }; applyKit(g.scene, kit); } }, drow);
  const prow = el('div', { className: 'row2' });
  for (const d of Object.keys(PANTS_DESIGNS) as PantsDesignId[]) el('button', { textContent: PANTS_DESIGNS[d].label, onclick: () => { kit = { ...kit, pants: d }; applyKit(g.scene, kit); } }, prow);
  const crow = el('div', { className: 'row2' });
  COMBOS.forEach((c, i) => el('button', { textContent: c.label, onclick: () => { kit = { ...kit, combo: i }; applyKit(g.scene, kit); } }, crow));

  // ---- every clip ----
  heading('ALL CLIPS');
  el('div', { className: 'hint', textContent: '2H: left hand on the marker. 1H: her left arm keeps the animation. Saved as you toggle; applies in game after a refresh.' });
  const gripBtns = new Map<string, HTMLButtonElement>();
  const setGripBtn = (c: string) => { const b = gripBtns.get(c)!; const g = body!.clipGrip[c] ?? '2H'; b.textContent = g; b.classList.toggle('on', g === '2H'); };
  for (const c of clips) {
    const row = el('div', { className: 'row2' });
    el('button', { textContent: nice(c), style: 'flex: 1 1 70%; text-align: left', onclick: () => body!.play(c, 0.2, 1, /death/.test(c)) }, row);
    const gb = el('button', { style: 'flex: 0 0 48px', onclick: () => {
      body!.clipGrip[c] = (body!.clipGrip[c] ?? '2H') === '2H' ? '1H' : '2H'; saveClipGrip(body!.clipGrip); setGripBtn(c);
      body!.play(c, 0.2, 1, /death/.test(c));
    } }, row);
    gripBtns.set(c, gb); setGripBtn(c);
  }
  body.play(moves.aim.clip, 0, moves.aim.speed);

  (window as unknown as { __an: unknown }).__an = { play: (n: string) => body!.play(n), clips, camera, orbit, body, gizmo, kit: (k: Partial<Kit>) => { kit = { ...kit, ...k }; applyKit(g.scene, kit); } };
  (window as unknown as { __kit: unknown }).__kit = (k: Partial<Kit>) => { kit = { ...kit, ...k }; applyKit(g.scene, kit); };
});

function flash(b: HTMLButtonElement, t: string) { const o = b.textContent; b.textContent = t; setTimeout(() => (b.textContent = o), 1100); }
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => { const dt = clock.getDelta(); body?.update(paused ? 0 : dt, 0, 0); (window as unknown as { __afterUpdate?: () => void }).__afterUpdate?.(); renderer.render(scene, camera); });
