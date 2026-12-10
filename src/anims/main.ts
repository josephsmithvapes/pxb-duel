// Bot setup: preview every clip, set which clip the bot uses for each move, adjust how she grips the marker,
// and try kits. Everything saves to this browser's storage, which the game reads (same site).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { applyKit, loadKit, MODELS, loadBotModel, BOT_MODEL_KEY, WRAPS, type WrapId, type ModelId, TEAMS, DESIGNS, PANTS_DESIGNS, COMBOS, type Kit, type TeamId, type DesignId, type PantsDesignId } from '../client/kits';
import { bunkerGeometry } from '../client/bunkers';
import { BUNKERS, type Bunker } from '../shared/field';
import { BotBody, BOT_STATES, BOT_MOVES_KEY, POSE_BONES, FINGER_JOINTS, loadBotMoves, BOT_PACK_KEY, BOT_LEVEL_KEY, saveTrims, saveGripSet, loadAutoMirror, saveAutoMirror, savePoses, loadTrans, saveTrans, loadLeg, saveLeg, slidePlan, slidePos, type SlidePlan, STRIDE, STRIDE_DIR, STRIDE_KEY, loadStride, saveStride, STANCES, STANCE_LABEL, STANCE_CLIPS, stanceOptions, peekClipName, loadPeekAliases, savePeekAliases, type PeekStance, type BotState } from '../client/bot';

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
// frame her in the open space: right of the panel, above the timeline
const frameView = () => { camera.setViewOffset(innerWidth, innerHeight, -150, 75, innerWidth, innerHeight); camera.updateProjectionMatrix(); };
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; frameView(); });
frameView();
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
Promise.all([ld.loadAsync(MODELS[loadBotModel()].file), ld.loadAsync('models/marker_tp.glb')]).then(([g, m]) => {
  body = new BotBody(g, m.scene);
  scene.add(body.root);
  let kit: Kit = loadKit(); applyKit(g.scene, kit);
  const clips = body.clipNames();
  info.textContent = `${clips.length} clips`;
  const nice = (c: string) => (c.endsWith('~M') ? '⇋ ' : '') + c.replace(/~M$/, '').replace(/^m_/, '★ ').replace(/_/g, ' ').toUpperCase();

  // ---- travel preview: start and end points on the ground, the body moved between them the way the game does it ----
  const mk = (col: number) => { const m = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.3, 32), new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide })); m.rotation.x = -Math.PI / 2; m.position.y = 0.01; m.visible = false; scene.add(m); return m; };
  const startMk = mk(0x3cff96), endMk = mk(0xff4655);
  const lane = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, 1)]), new THREE.LineDashedMaterial({ color: 0xece8e1, dashSize: 0.2, gapSize: 0.12 }));
  lane.visible = false; scene.add(lane);
  let trav: { k: BotState; t: number; dur: number; L: number; len: number; hold: number; x: number; sl?: SlidePlan } | null = null;
  let travSide = 1;
  const moveLen = (k: BotState) => { const m = moves[k], [a, b] = body!.trimOf(m.clip); return (b - a) / Math.max(0.05, m.speed); };
  function travel(k: BotState) {
    // breakout: off the line and a crouched run out to one side (alternates right / left each press), facing ahead
    const L = k === 'dive' ? Math.max(9, legCfg.diveAt + 3) : k === 'slide' ? 6 : 5, x = k === 'breakout' ? (travSide = -travSide) * 4 : 0;
    const len = moveLen(k), dist = Math.hypot(x, L), dur = k === 'run' ? L / 5.5 : k === 'breakout' ? Math.max(dist / 4.2, len + 0.3) : Math.max(L / 5.5, len);
    const sl = k === 'slide' || k === 'dive' ? slidePlan(L, k, legCfg, 6.5) : undefined;
    trav = { k, t: 0, dur: sl ? sl.dur : dur, L, len, hold: 0, x, sl };
    startMk.position.set(0, 0.01, 0); endMk.position.set(x, 0.01, L);
    lane.geometry.setFromPoints([new THREE.Vector3(0, 0.02, 0), new THREE.Vector3(x, 0.02, L)]); lane.computeLineDistances();
    startMk.visible = endMk.visible = lane.visible = true;
    orbit.target.set(0, 0.9, L / 2); camera.position.set(L * 0.9 + 3, 2.4, L / 2); orbit.update();
  }
  function stepTravel(dt: number) {
    if (!trav || !body) return;
    const r = trav;
    if (r.t < r.dur) {
      r.t += dt;
      const k = r.sl ? Math.min(1, slidePos(r.sl, r.t) / r.L) : Math.min(1, r.t / r.dur);
      body.root.position.set(r.x * k, 0, r.L * k);
      // same rule as the game: breakout clip off the line, then the crouched run to that side (her left is +x here);
      // a dive runs, then blends into the dive to land on the end point
      const mv = r.k === 'breakout' ? (r.t < r.len ? moves.breakout : moves[r.x > 0 ? 'breakRunL' : 'breakRunR']) : r.sl && r.t >= r.sl.ts ? { ...moves[r.k], speed: r.len * moves[r.k].speed / r.sl.Ts } : moves.run;
      body.play(mv.clip, mv.fade ?? 0.12, mv.speed, mv === moves.breakout || !!(r.sl && r.t >= r.sl.ts));
    } else if (r.hold === 0 || r.hold < 1.2) {
      // arrived: into what the move ends in, held a moment on the end mark
      if (r.hold === 0) { const end = moves[(moves[r.k].then ?? 'tucked') === 'aim' ? 'aim' : 'tucked']; body.play(end.clip, end.fade ?? 0.2, end.speed); }
      r.hold += Math.max(dt, 1e-4);
    } else if ((r.hold += dt) > 1.2) {
      trav = null; body.root.position.set(0, 0, 0); startMk.visible = endMk.visible = lane.visible = false;
      { const end = moves[(moves[r.k].then ?? 'tucked') === 'aim' ? 'aim' : 'tucked']; body.play(end.clip, end.fade ?? 0.2, end.speed); } orbit.target.set(0, 0.9, 0); orbit.update();
    }
  }

  // ---- MOVES: which clip the bot plays for each thing she does ----
  heading('BOT MOVES');
  el('div', { className: 'hint', textContent: 'Pick the clip for each move. ★ = your custom clips. Saved moves apply in the game after a refresh.' });
  const moves = loadBotMoves();
  loadStride();
  const legCfg = loadLeg();
  let autoMirror = loadAutoMirror();
  const amBtn = el('button', {});
  const showAm = () => { amBtn.textContent = 'AUTO-MIRROR HER LEFT SIDE: ' + (autoMirror ? 'ON' : 'OFF'); amBtn.classList.toggle('on', autoMirror); };
  amBtn.onclick = () => { autoMirror = !autoMirror; saveAutoMirror(autoMirror); showAm(); }; showAm();
  el('div', { className: 'hint', textContent: 'ON: peeking out to her left plays the right-side moves mirrored, so the marker switches to her left hand. ⇋ = mirrored clip.' });
  for (const k of Object.keys(BOT_STATES) as BotState[]) {
    const box = el('div', { className: 'move' });
    el('div', { className: 'lbl', textContent: BOT_STATES[k].label }, box);
    const sel = el('select', {}, box);
    for (const c of [...clips, ...clips.map((x) => x + '~M')]) el('option', { value: c, textContent: nice(c), selected: c === moves[k].clip }, sel);
    const sp = el('input', { type: 'range', min: '0.3', max: '2', step: '0.05', value: String(moves[k].speed) }, box);
    const spv = el('span', { className: 'val', textContent: moves[k].speed.toFixed(2) + '×' }, box);
    const prev = () => { body!.raise = k === 'out'; body!.play(moves[k].clip, moves[k].fade ?? 0.15, moves[k].speed, k === 'death'); };
    sel.onchange = () => { moves[k].clip = sel.value; prev(); };
    sp.oninput = () => { moves[k].speed = parseFloat(sp.value); spv.textContent = moves[k].speed.toFixed(2) + '×'; prev(); };
    el('button', { textContent: 'PREVIEW', onclick: prev }, box);
    // blend: how long it takes to fade into this move from whatever was playing
    const fd = el('input', { type: 'range', min: '0', max: '0.8', step: '0.02', value: String(moves[k].fade ?? 0.12) }, box);
    const fdv = el('span', { className: 'val', textContent: 'blend in ' + (moves[k].fade ?? 0.12).toFixed(2) + 's' }, box);
    fd.oninput = () => { moves[k].fade = parseFloat(fd.value); fdv.textContent = 'blend in ' + moves[k].fade!.toFixed(2) + 's'; };
    if (k === 'run' || k === 'dive' || k === 'slide' || k === 'breakout') {
      // what this move ends in when she gets there
      const er = el('div', { className: 'row2' }, box);
      el('span', { className: 'val', textContent: 'ENDS IN:' }, er);
      const ends: ['tucked' | 'aim', string][] = [['tucked', 'TUCKED'], ['aim', 'AIMING']];
      const eb = ends.map(([v, t]) => el('button', { textContent: t, className: (moves[k].then ?? 'tucked') === v ? 'on' : '', onclick: () => { moves[k].then = v; eb.forEach((b: HTMLButtonElement, j: number) => b.classList.toggle('on', ends[j][0] === v)); } }, er));
    }
    if (k === 'slide' || k === 'dive') {
      // how far the move carries her and how fast she's going as it starts (she sprints up to the launch point first)
      const num = (label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, unit: string) => {
        el('div', { className: 'lbl', textContent: label }, box);
        const r = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(get()) }, box);
        const v = el('span', { className: 'val', textContent: get().toFixed(1) + unit }, box);
        r.oninput = () => { set(parseFloat(r.value)); v.textContent = get().toFixed(1) + unit; markDirty(); };
      };
      if (k === 'slide') {
        num('SLIDE CARRIES HER (m)', 0.5, 6, 0.1, () => legCfg.slideTravel, (v) => (legCfg.slideTravel = v), ' m');
        num('SLIDE ENTRY SPEED (slows to a stop)', 2, 10, 0.1, () => legCfg.slideEntry, (v) => (legCfg.slideEntry = v), ' m/s');
        num('DIVE INSTEAD OF SLIDE WHEN NEXT BUNKER IS OVER', 3, 14, 0.5, () => legCfg.diveAt, (v) => (legCfg.diveAt = v), ' m');
      } else {
        num('DIVE CARRIES HER (m)', 1, 8, 0.1, () => legCfg.diveTravel, (v) => (legCfg.diveTravel = v), ' m');
        num('DIVE ENTRY SPEED (slows to a stop)', 2, 10, 0.1, () => legCfg.diveEntry, (v) => (legCfg.diveEntry = v), ' m/s');
      }
    }
    if (k === 'run' || k === 'dive' || k === 'slide' || k === 'breakout') el('button', { textContent: k === 'breakout' ? 'PREVIEW BREAKOUT (ALTERNATES R / L)' : 'PREVIEW TRAVEL', onclick: () => travel(k) }, box);
    const hint = el('div', { className: 'hint' }, box);
    const showGrip = () => { hint.textContent = body!.hasOwnGrip(moves[k].clip) ? 'This clip has its own grip settings' : 'Uses the default grip'; };
    showGrip(); sel.addEventListener('change', showGrip);
  }
  const mrow = el('div', { className: 'row2' });
  el('button', { textContent: 'SAVE MOVES', className: 'on', onclick: (e: MouseEvent) => { localStorage.setItem(BOT_MOVES_KEY, JSON.stringify(moves)); flash(e.target as HTMLButtonElement, 'SAVED'); } }, mrow);
  el('button', { textContent: 'RESET', onclick: () => { localStorage.removeItem(BOT_MOVES_KEY); location.reload(); } }, mrow);

  // ---- GRIP: full settings per clip ----
  heading('GRIP SETTINGS');
  el('div', { className: 'hint', textContent: 'Settings for the clip that is playing. ANCHOR hands the marker to that hand (grip in its palm, the other hand on the front grip). MARKER, RIGHT HAND and LEFT HAND each move only themselves. Place the marker, then FORM HANDS snaps both hands onto the grip and front grip. PAUSE holds a pose. Save for this clip, or as the default.' });
  const scopeInfo = el('div', { className: 'hint' });
  // anchor
  const arow = el('div', { className: 'row2' });
  const anchorBtns = { R: el('button', { textContent: 'ANCHOR: RIGHT HAND' }, arow), L: el('button', { textContent: 'ANCHOR: LEFT HAND' }, arow) };
  anchorBtns.R.onclick = () => body!.swapAnchor('R'); anchorBtns.L.onclick = () => body!.swapAnchor('L');
  // handles
  const trow = el('div', { className: 'row2' });
  type Edit = 'gun' | 'R' | 'L' | 'bone' | 'pack' | 'hips' | 'footR' | 'footL' | 'follow' | 'prop' | 'multi';
  let editing: Edit | null = null;
  const proxy = { R: new THREE.Object3D(), L: new THREE.Object3D() }; scene.add(proxy.R, proxy.L);
  const editBtns = {} as Record<Edit, HTMLButtonElement>;
  const pick = (k: Edit) => {
    editing = editing === k ? null : k;
    for (const [kk, bt] of Object.entries(editBtns)) bt.classList.toggle('on', kk === editing);
    if (!editing) { gizmo.detach(); return; }
    const obj = k === 'gun' ? body!.gun : proxy[k as 'R' | 'L'];
    gizmo.attach(obj); orbit.target.copy(obj.getWorldPosition(new THREE.Vector3())); orbit.update();
  };
  editBtns.gun = el('button', { textContent: 'MARKER', onclick: () => pick('gun') }, trow);
  editBtns.R = el('button', { textContent: 'RIGHT HAND', onclick: () => pick('R') }, trow);
  editBtns.L = el('button', { textContent: 'LEFT HAND', onclick: () => pick('L') }, trow);
  // drag the marker and her body follows (hips, knees, torso), arms finish the move
  const gproxy = new THREE.Object3D(); scene.add(gproxy);
  editBtns.follow = el('button', { textContent: 'DRAG MARKER · BODY FOLLOWS', title: 'move the marker and her whole body adjusts: hips drop (knees bend, feet stay put), torso bends toward it, arms do the rest', onclick: () => {
    editing = editing === 'follow' ? null : 'follow';
    for (const [kk, bt] of Object.entries(editBtns)) bt.classList.toggle('on', kk === editing);
    if (!editing) { gizmo.detach(); return; }
    body!.gun.getWorldPosition(gproxy.position); body!.gun.getWorldQuaternion(gproxy.quaternion);
    gizmo.attach(gproxy); orbit.target.copy(gproxy.position); orbit.update();
  } }, el('div', { className: 'row2' }));
  let followStart: { g: ReturnType<BotBody['gripData']>; m: THREE.Matrix4 } | null = null;
  let dragging = false, spotsBefore = body.spotsWorld();
  gizmo.addEventListener('dragging-changed', (e) => {
    dragging = !!e.value; if (dragging) { body!.levelBake(); spotsBefore = body!.spotsWorld(); }
    if (dragging && editing === 'follow') { body!.gun.updateMatrixWorld(true); followStart = { g: body!.gripData(), m: body!.gun.matrixWorld.clone() }; }
  });
  gizmo.addEventListener('objectChange', () => {
    if (editing === 'gun') body!.markerMoved(spotsBefore);
    else if (editing === 'bone') body!.boneRotated(boneSel.value, bproxy.quaternion);
    else if (editing === 'pack') body!.packMoved(pproxy.position, pproxy.quaternion);
    else if (editing === 'prop') saveProps();
    else if (editing === 'hips') body!.hipsMoved(lproxy.position);
    else if (editing === 'footR' || editing === 'footL') body!.footMoved(editing === 'footR' ? 'R' : 'L', lproxy.position);
    else if (editing === 'follow' && followStart) {
      gproxy.updateMatrixWorld(true);
      const sc = new THREE.Vector3(); followStart.m.decompose(new THREE.Vector3(), new THREE.Quaternion(), sc);
      body!.dragPose(followStart.g, followStart.m, new THREE.Matrix4().compose(gproxy.position, gproxy.quaternion, sc));
    }
    else if (editing === 'R' || editing === 'L') body!.handMoved(editing, proxy[editing].position, proxy[editing].quaternion);
  });
  // body bones: pick one, then POSE BONE to rotate it (e.g. lift the chin toward where she's shooting)
  const brow = el('div', { className: 'move' });
  el('div', { className: 'lbl', textContent: 'BODY POSE' }, brow);
  const boneSel = el('select', {}, brow);
  const label = (n: string) => n.replace(/([a-z])([A-Z])/g, '$1 $2').replace('Up Leg', 'Thigh').replace(/^Leg$|( )Leg$/, '$1Knee').toUpperCase();
  for (const n of POSE_BONES) el('option', { value: n, textContent: label(n) }, boneSel);
  const bproxy = new THREE.Object3D(); scene.add(bproxy);
  const brow2 = el('div', { className: 'row2' }, brow);
  editBtns.bone = el('button', { textContent: 'POSE BONE', onclick: () => {
    editing = editing === 'bone' ? null : 'bone';
    for (const [kk, bt] of Object.entries(editBtns)) bt.classList.toggle('on', kk === editing);
    if (!editing) { gizmo.detach(); return; }
    gizmo.setMode('rotate'); modeBtn.textContent = 'ROTATE';
    gizmo.attach(bproxy); orbit.target.copy(bproxy.getWorldPosition(new THREE.Vector3())); orbit.update();
  } }, brow2);
  el('button', { textContent: 'RESET BONE', onclick: () => body!.resetBone(boneSel.value) }, brow2);
  el('button', { textContent: 'RESET ALL', onclick: () => body!.resetBone(null) }, brow2);
  // hips and feet: move them, legs bend to fit (stance width, knee bend)
  const lproxy = new THREE.Object3D(); scene.add(lproxy);
  const legRow = el('div', { className: 'row2' }, brow);
  const legBtn = (k: 'hips' | 'footL' | 'footR', t: string) => { editBtns[k] = el('button', { textContent: t, onclick: () => {
    editing = editing === k ? null : k;
    for (const [kk, bt] of Object.entries(editBtns)) bt.classList.toggle('on', kk === editing);
    if (!editing) { gizmo.detach(); return; }
    gizmo.setMode('translate'); modeBtn.textContent = 'MOVE';
    syncLeg(); gizmo.attach(lproxy); orbit.target.copy(lproxy.position); orbit.update();
  } }, legRow); };
  legBtn('hips', 'HIPS'); legBtn('footL', 'LEFT FOOT'); legBtn('footR', 'RIGHT FOOT');
  el('button', { textContent: 'RESET LEGS', onclick: () => body!.resetLegs() }, legRow);
  const syncLeg = () => { if (editing === 'hips') body!.hipsWorld(lproxy.position); else if (editing === 'footL') body!.footWorld('L', lproxy.position); else if (editing === 'footR') body!.footWorld('R', lproxy.position); };
  boneSel.onchange = () => { if (editing === 'bone') { const bn = body!.poseBones[boneSel.value]; orbit.target.copy(bn.getWorldPosition(new THREE.Vector3())); orbit.update(); } };
  // gear: where the pod pack sits on her
  const packRow = el('div', { className: 'move' });
  el('div', { className: 'lbl', textContent: 'POD PACK' }, packRow);
  const pproxy = new THREE.Object3D(); scene.add(pproxy);
  const packRow2 = el('div', { className: 'row2' }, packRow);
  editBtns.pack = el('button', { textContent: 'MOVE PACK', onclick: () => {
    editing = editing === 'pack' ? null : 'pack';
    for (const [kk, bt] of Object.entries(editBtns)) bt.classList.toggle('on', kk === editing);
    if (!editing) { gizmo.detach(); return; }
    body!.packRestWorld(pproxy.position, pproxy.quaternion);
    gizmo.attach(pproxy); orbit.target.copy(pproxy.position); orbit.update();
  } }, packRow2);
  const psize = el('input', { type: 'range', min: '0.5', max: '1.6', step: '0.02', value: String(body.pack ? body.pack.bone.scale.x : 1) }, packRow);
  psize.oninput = () => { const f = body!.packFit(); f.s = +psize.value; body!.applyPackFit(f); };
  el('button', { textContent: 'SAVE PACK', onclick: (e: MouseEvent) => { try { localStorage.setItem(BOT_PACK_KEY, JSON.stringify(body!.packFit())); } catch { /* ignore */ } flash(e.target as HTMLButtonElement, 'SAVED'); } }, packRow2);
  el('button', { textContent: 'RESET PACK', onclick: () => { try { localStorage.removeItem(BOT_PACK_KEY); } catch { /* ignore */ } body!.applyPackFit(null); psize.value = '1'; body!.packRestWorld(pproxy.position, pproxy.quaternion); } }, packRow2);
  // two-handed clips you haven't set up start with the marker level, pointing at the horizon ahead of her
  const lvBtn = el('button', {});
  const showLv = () => { lvBtn.textContent = 'LEVEL MARKER ON 2H CLIPS: ' + (body!.levelOn ? 'ON' : 'OFF'); lvBtn.classList.toggle('on', body!.levelOn); };
  lvBtn.onclick = () => { body!.levelOn = !body!.levelOn; try { localStorage.setItem(BOT_LEVEL_KEY, body!.levelOn ? 'on' : 'off'); } catch { /* ignore */ } showLv(); }; showLv();
  el('div', { className: 'hint', textContent: 'Two-handed clips without their own settings hold the marker level, out at the horizon. Start adjusting and that becomes your starting point.' });
  const grow = el('div', { className: 'row2' });
  const modeBtn = el('button', { textContent: 'MOVE' }, grow);
  const pauseBtn = el('button', { textContent: 'PAUSE' }, grow);
  modeBtn.onclick = () => { const r = gizmo.getMode() === 'translate'; gizmo.setMode(r ? 'rotate' : 'translate'); modeBtn.textContent = r ? 'ROTATE' : 'MOVE'; };
  pauseBtn.onclick = () => { paused = !paused; pauseBtn.classList.toggle('on', paused); pauseBtn.textContent = paused ? 'PLAY' : 'PAUSE'; };
  const frow = el('div', { className: 'row2' });
  el('button', { textContent: 'FORM HANDS', className: 'on', title: 'snap both hands onto the grip and front grip; the marker stays put', onclick: () => body!.formHands() }, frow);
  el('button', { textContent: 'SET HAND ANCHORS', title: 'save where the hands sit on the marker now, with their finger shapes and curls, as what FORM HANDS uses', onclick: (e: MouseEvent) => { body!.saveHandAnchors(); flash(e.target as HTMLButtonElement, 'SET'); } }, frow);
  el('button', { textContent: 'AUTO ANCHORS', title: 'go back to the built-in hand anchor points', onclick: (e: MouseEvent) => { localStorage.removeItem('pxb.bothandanchors.v1'); flash(e.target as HTMLButtonElement, 'RESET'); } }, frow);
  const grow1 = el('div', { className: 'row2' });
  el('button', { textContent: 'SNAP OTHER HAND', onclick: () => body!.snapOther() }, grow1);
  el('button', { textContent: 'RESET R', onclick: () => body!.resetHand('R') }, grow1);
  el('button', { textContent: 'RESET L', onclick: () => body!.resetHand('L') }, grow1);
  const orow = el('div', { className: 'row2' });
  const otherBtn = el('button', {}, orow);
  otherBtn.onclick = () => { body!.hold(); body!.g.other.on = !body!.g.other.on; if (body!.g.other.on && body!.g.other.w < 0.05) body!.g.other.w = 1; };
  const sliders: { r: HTMLInputElement; v: HTMLElement; get: () => number }[] = [];
  const slider = (label: string, min: number, max: number, get: () => number, set: (v: number) => void) => {
    const box = el('div', { className: 'move' });
    el('div', { className: 'lbl', textContent: label }, box);
    const r = el('input', { type: 'range', min: String(min), max: String(max), step: '0.01' }, box);
    const v = el('span', { className: 'val' }, box);
    r.oninput = () => { body!.hold(); set(parseFloat(r.value)); };
    sliders.push({ r, v, get });
  };
  slider('OTHER HAND BLEND (CLIP ↔ MARKER)', 0, 1, () => body!.g.other.w, (v) => (body!.g.other.w = v));
  slider('RIGHT FINGER CURL', -0.5, 1, () => body!.g.curlR, (v) => (body!.g.curlR = v));
  slider('LEFT FINGER CURL', -0.5, 1, () => body!.g.curlL, (v) => (body!.g.curlL = v));
  // ---- knuckles: every finger joint, per hand ----
  const fbox = el('div', { className: 'move' });
  el('div', { className: 'lbl', textContent: 'FINGERS (KNUCKLES)' }, fbox);
  let fHand: 'R' | 'L' = 'R', fFinger = 'Index', fJoint = 1;
  const segRow = (labels: string[], cur: () => string, set: (v: string) => void) => {
    const r = el('div', { className: 'row2' }, fbox);
    const bs = labels.map((l) => el('button', { textContent: l, onclick: () => { set(l); bs.forEach((b: HTMLButtonElement) => b.classList.toggle('on', b.textContent === cur())); syncF(); } }, r));
    bs.forEach((b: HTMLButtonElement) => b.classList.toggle('on', b.textContent === cur()));
  };
  segRow(['RIGHT', 'LEFT'], () => (fHand === 'R' ? 'RIGHT' : 'LEFT'), (v) => (fHand = v === 'RIGHT' ? 'R' : 'L'));
  segRow(['THUMB', 'INDEX', 'MIDDLE', 'RING', 'PINKY'], () => fFinger.toUpperCase(), (v) => (fFinger = v[0] + v.slice(1).toLowerCase()));
  segRow(['1', '2', '3'], () => String(fJoint), (v) => (fJoint = +v));
  const fKey = () => fFinger + fJoint;
  const fsl: HTMLInputElement[] = [], fv: HTMLElement[] = [];
  ['BEND', 'SPREAD', 'TWIST'].forEach((lab, i) => {
    el('div', { className: 'lbl', textContent: lab, style: 'margin-top:4px' }, fbox);
    const r = el('input', { type: 'range', min: '-90', max: '90', step: '1', value: '0' }, fbox);
    const v = el('span', { className: 'val', textContent: '0°' }, fbox);
    r.oninput = () => {
      body!.hold(); const g = body!.g; g.fingers = g.fingers ?? { R: {}, L: {} };
      const cur = g.fingers[fHand][fKey()] ?? [0, 0, 0]; cur[i] = parseFloat(r.value); g.fingers[fHand][fKey()] = cur;
      v.textContent = r.value + '°';
    };
    fsl.push(r); fv.push(v);
  });
  const syncF = () => { const cur = body!.g.fingers?.[fHand]?.[fKey()] ?? [0, 0, 0]; cur.forEach((x, i) => { fsl[i].value = String(Math.round(x)); fv[i].textContent = Math.round(x) + '°'; }); };
  const frow2 = el('div', { className: 'row2' }, fbox);
  el('button', { textContent: 'RESET KNUCKLE', onclick: () => { body!.hold(); delete body!.g.fingers?.[fHand]?.[fKey()]; syncF(); } }, frow2);
  el('button', { textContent: 'RESET FINGER', onclick: () => { body!.hold(); for (const n of [1, 2, 3]) delete body!.g.fingers?.[fHand]?.[fFinger + n]; syncF(); } }, frow2);
  el('button', { textContent: 'RESET HAND', onclick: () => { body!.hold(); if (body!.g.fingers) body!.g.fingers[fHand] = {}; syncF(); } }, frow2);
  void FINGER_JOINTS;
  setInterval(() => { if (!fsl.some((r) => r === document.activeElement)) syncF(); }, 500);

  const grow2 = el('div', { className: 'row2' });
  el('button', { textContent: 'SAVE FOR THIS CLIP', className: 'on', onclick: (e: MouseEvent) => { body!.gripSet.clips[body!.currentClip()] = body!.gripData(); saveGripSet(body!.gripSet); flash(e.target as HTMLButtonElement, 'SAVED'); } }, grow2);
  el('button', { textContent: 'SAVE AS DEFAULT', className: 'on', onclick: (e: MouseEvent) => { body!.gripSet.all = body!.gripData(); saveGripSet(body!.gripSet); flash(e.target as HTMLButtonElement, 'SAVED'); } }, grow2);
  const grow3 = el('div', { className: 'row2' });
  el('button', { textContent: 'CLEAR THIS CLIP', onclick: () => { delete body!.gripSet.clips[body!.currentClip()]; saveGripSet(body!.gripSet); body!.setGrip(body!.gripFor(body!.currentClip()), true); } }, grow3);
  el('button', { textContent: 'UNDO EDITS', onclick: () => body!.setGrip(body!.gripFor(body!.currentClip()), true) }, grow3);
  el('button', { textContent: 'COPY', onclick: (e: MouseEvent) => {
    navigator.clipboard?.writeText(JSON.stringify({ grips: body!.gripSet, moves })).catch(() => {}); flash(e.target as HTMLButtonElement, 'COPIED');
  } }, grow3);
  // ---- timeline: playhead, start and end points of the clip ----
  const hdrClip = document.getElementById('hdrClip')!, hdrUse = document.getElementById('hdrUse')!;
  const tlc = document.getElementById('tlc') as HTMLCanvasElement, tg = tlc.getContext('2d')!;
  const tlTime = document.getElementById('tlTime')!, tlTrim = document.getElementById('tlTrim')!, tlBtns = document.getElementById('tlBtns')!;
  const PAD = 20;
  const tx = (t: number, L: number) => PAD + (t / Math.max(1e-3, L)) * (tlc.width - PAD * 2);
  const ttime = (x: number, L: number) => Math.max(0, Math.min(L, ((x - PAD) / (tlc.width - PAD * 2)) * L));
  const curTrim = (): [number, number] => body!.trimOf(body!.currentClip());
  const setTrim = (a: number, b: number) => { const c = body!.currentClip().replace(/~M$/, ''); body!.trims[c] = [Math.min(a, b - 0.03), Math.max(b, a + 0.03)]; };
  function drawTimeline() {
    const c = body!.currentClip(), L = body!.clipLength(c), [a, b] = curTrim(), t = body!.curTime() % Math.max(L, 1e-3);
    const W = tlc.width, H = tlc.height; tg.clearRect(0, 0, W, H);
    tg.fillStyle = '#1c2530'; tg.fillRect(PAD, 40, W - PAD * 2, 28);
    tg.fillStyle = 'rgba(255,70,85,.35)'; tg.fillRect(tx(a, L), 40, tx(b, L) - tx(a, L), 28);
    tg.fillStyle = '#ece8e155'; tg.font = '20px system-ui';
    for (let s = 0; s <= L; s += 0.5) { const x = tx(s, L); tg.fillRect(x, 70, 2, s % 1 === 0 ? 12 : 6); if (s % 1 === 0) tg.fillText(s.toFixed(0) + 's', x + 4, 100); }
    for (const [v, col, lbl] of [[a, '#3cff96', 'START'], [b, '#ff4655', 'END']] as const) {
      const x = tx(v, L); tg.fillStyle = col; tg.fillRect(x - 3, 30, 6, 46);
      tg.beginPath(); tg.moveTo(x - 12, 6); tg.lineTo(x + 12, 6); tg.lineTo(x, 28); tg.fill();
      tg.font = 'bold 18px system-ui'; tg.fillText(lbl, lbl === 'END' ? x - 14 - tg.measureText(lbl).width : x + 14, 22);
    }
    { const sl = body!.poses.clips[c]; if (sl) { const bl = Math.max(0.02, Math.min(sl.blend ?? 0.3, (b - a) / 2));
      if (sl.start && body!.poses.lib[sl.start]) { tg.fillStyle = 'rgba(60,255,150,.45)'; tg.fillRect(tx(a, L), 40, tx(a + bl, L) - tx(a, L), 28); }
      if (sl.end && body!.poses.lib[sl.end]) { tg.fillStyle = 'rgba(255,210,58,.5)'; tg.fillRect(tx(b - bl, L), 40, tx(b, L) - tx(b - bl, L), 28); } } }
    const x = tx(t, L); tg.fillStyle = '#fff'; tg.fillRect(x - 1.5, 36, 3, 36);
    tlTime.textContent = t.toFixed(2) + ' s / ' + L.toFixed(2) + ' s';
    tlTrim.textContent = 'START ' + a.toFixed(2) + ' s · END ' + b.toFixed(2) + ' s';
  }
  let tlDrag: 'a' | 'b' | 'head' | null = null;
  const tlPos = (e: PointerEvent) => { const r = tlc.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * tlc.width; };
  tlc.addEventListener('pointerdown', (e) => {
    const L = body!.clipLength(body!.currentClip()), [a, b] = curTrim(), x = tlPos(e);
    tlDrag = Math.abs(x - tx(a, L)) < 18 ? 'a' : Math.abs(x - tx(b, L)) < 18 ? 'b' : 'head';
    tlc.setPointerCapture(e.pointerId); tlMove(e);
  });
  const tlMove = (e: PointerEvent) => {
    if (!tlDrag) return;
    const L = body!.clipLength(body!.currentClip()), v = ttime(tlPos(e), L), [a, b] = curTrim();
    if (tlDrag === 'a') setTrim(v, b); else if (tlDrag === 'b') setTrim(a, v);
    setPaused(true); body!.seek(tlDrag === 'head' ? v : tlDrag === 'a' ? curTrim()[0] : curTrim()[1]);
  };
  tlc.addEventListener('pointermove', tlMove);
  tlc.addEventListener('pointerup', () => { tlDrag = null; });
  const setPaused = (p: boolean) => { paused = p; pauseBtn.classList.toggle('on', paused); pauseBtn.textContent = paused ? 'PLAY' : 'PAUSE'; };
  el('button', { textContent: '|◀ START POSE', onclick: () => { setPaused(true); body!.seek(curTrim()[0]); } }, tlBtns);
  el('button', { textContent: 'PLAY / PAUSE', onclick: () => setPaused(!paused) }, tlBtns);
  el('button', { textContent: 'END POSE ▶|', onclick: () => { setPaused(true); body!.seek(curTrim()[1] - 1e-3); } }, tlBtns);
  el('button', { textContent: 'START HERE', onclick: () => setTrim(body!.curTime(), curTrim()[1]) }, tlBtns);
  el('button', { textContent: 'END HERE', onclick: () => setTrim(curTrim()[0], body!.curTime()) }, tlBtns);
  el('button', { textContent: 'SAVE POINTS', className: 'on', onclick: (e: MouseEvent) => { saveTrims(body!.trims); flash(e.target as HTMLButtonElement, 'SAVED'); } }, tlBtns);
  el('button', { textContent: 'CLEAR POINTS', onclick: () => { delete body!.trims[body!.currentClip().replace(/~M$/, '')]; saveTrims(body!.trims); } }, tlBtns);

  // ---- start and end poses: snapshot her as she is now into this clip's start or end, or pick any saved pose ----
  const tlPoses = document.getElementById('tlPoses')!;
  const book = body.poses;
  let showPoses = true;
  const slotsOf = (c: string) => (book.clips[c] = book.clips[c] ?? {});
  const poseSel = (which: 'start' | 'end') => {
    el('label', { textContent: which === 'start' ? 'START POSE' : 'END POSE' }, tlPoses);
    const s = el('select', { title: 'the pose this clip ' + (which === 'start' ? 'starts from' : 'ends in') + ' (any saved pose)' }, tlPoses);
    s.onchange = () => { const sl = slotsOf(body!.currentClip()); if (s.value) sl[which] = s.value; else delete sl[which]; savePoses(book); };
    return s;
  };
  const savePose = (which: 'start' | 'end') => (e: MouseEvent) => {
    const c = body!.currentClip(), id = c + '#' + which;
    book.lib[id] = body!.capturePose(nice(c) + (which === 'start' ? ' · START' : ' · END'));
    slotsOf(c)[which] = id; savePoses(book); fillPoseSels(); flash(e.target as HTMLButtonElement, 'SAVED'); letGo(); showPoses = true; showBtn.textContent = 'SHOW POSES: ON'; showBtn.classList.add('on'); markSaved();
  };
  el('button', { textContent: '⬤ SAVE AS START POSE', className: 'on', title: 'her pose on screen now (your edits included) becomes where this clip starts', onclick: savePose('start') }, tlPoses);
  const startSel = poseSel('start');
  el('button', { textContent: '⬤ SAVE AS END POSE', className: 'on', title: 'her pose on screen now (your edits included) becomes what this clip ends in', onclick: savePose('end') }, tlPoses);
  const endSel = poseSel('end');
  el('label', { textContent: 'BLEND' }, tlPoses);
  const blendR = el('input', { type: 'range', min: '0.05', max: '1.5', step: '0.05', value: '0.3', title: 'how long each pose takes to blend into / out of the clip' }, tlPoses);
  const blendV = el('label', { textContent: '0.30 s' }, tlPoses);
  blendR.oninput = () => { slotsOf(body!.currentClip()).blend = +blendR.value; blendV.textContent = (+blendR.value).toFixed(2) + ' s'; savePoses(book); };
  const showBtn = el('button', { textContent: 'SHOW POSES: ON', className: 'on', title: 'see the clip with its saved poses blended in (they hide while you hold a joint, so you see your edits)', onclick: () => { showPoses = !showPoses; showBtn.textContent = 'SHOW POSES: ' + (showPoses ? 'ON' : 'OFF'); showBtn.classList.toggle('on', showPoses); } }, tlPoses);
  el('button', { textContent: 'DELETE POSE', title: 'remove the pose picked as START (or END if no start) from the saved list', onclick: () => {
    const id = startSel.value || endSel.value; if (!id) return;
    delete book.lib[id]; for (const sl of Object.values(book.clips)) { if (sl.start === id) delete sl.start; if (sl.end === id) delete sl.end; }
    savePoses(book); fillPoseSels();
  } }, tlPoses);
  let poseClip = '';
  function fillPoseSels() {
    const c = body!.currentClip(), sl = book.clips[c] ?? {};
    for (const [s, v] of [[startSel, sl.start], [endSel, sl.end]] as const) {
      s.innerHTML = ''; el('option', { value: '', textContent: '— NONE (CLIP AS IS) —' }, s);
      for (const [id, P] of Object.entries(book.lib)) el('option', { value: id, textContent: P.name, selected: id === v }, s);
    }
    blendR.value = String(sl.blend ?? 0.3); blendV.textContent = (sl.blend ?? 0.3).toFixed(2) + ' s';
    poseClip = c;
  }
  fillPoseSels();

  // ---- pick what to work on: every move and clip in one list, ◀ ▶ (or [ ]) to step through ----
  const navSel = document.getElementById('navSel') as HTMLSelectElement;
  type NavItem = { label: string; play: () => void; clip: () => string };
  const navItems: NavItem[] = [];
  const g1 = el('optgroup', { label: 'MOVES' }, navSel), g2 = el('optgroup', { label: 'ALL CLIPS' }, navSel);
  for (const k of Object.keys(BOT_STATES) as BotState[]) {
    navItems.push({ label: BOT_STATES[k].label, clip: () => moves[k].clip, play: () => { body!.raise = k === 'out'; body!.play(moves[k].clip, moves[k].fade ?? 0.15, moves[k].speed, k === 'death'); } });
    el('option', { value: String(navItems.length - 1), textContent: BOT_STATES[k].label.toUpperCase() + '  ·  ' + nice(moves[k].clip) }, g1);
  }
  for (const c of clips) {
    navItems.push({ label: nice(c), clip: () => c, play: () => { body!.raise = false; body!.play(c, 0.2, 1, /death/.test(c)); } });
    el('option', { value: String(navItems.length - 1), textContent: nice(c) }, g2);
  }
  const navGo = (i: number) => { i = (i + navItems.length) % navItems.length; navSel.value = String(i); setPaused(false); navItems[i].play(); };
  navSel.onchange = () => navGo(+navSel.value);
  document.getElementById('navPrev')!.onclick = () => navGo(+navSel.value - 1);
  document.getElementById('navNext')!.onclick = () => navGo(+navSel.value + 1);
  addEventListener('keydown', (e) => { if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'SELECT') return; if (e.key === '[') navGo(+navSel.value - 1); if (e.key === ']') navGo(+navSel.value + 1); });
  const syncNav = (c: string) => { const cur = navItems[+navSel.value]; if (cur && cur.clip() === c) return; const i = navItems.findIndex((n) => n.clip() === c); if (i >= 0) navSel.value = String(i); };

  // keep the panel and handles in step with the live grip
  (window as unknown as { __afterUpdate: () => void }).__afterUpdate = () => {
    if (!body) return;
    const g = body.g, c = body.currentClip();
    scopeInfo.textContent = 'Clip: ' + nice(c) + ' · ' + (body.hasOwnGrip(c) ? 'its own settings' : body.gripSet.all ? 'default settings' : 'automatic');
    anchorBtns.R.classList.toggle('on', g.anchor === 'R'); anchorBtns.L.classList.toggle('on', g.anchor === 'L');
    otherBtn.textContent = (g.anchor === 'R' ? 'LEFT' : 'RIGHT') + ' HAND ON MARKER: ' + (g.other.on ? 'ON' : 'OFF'); otherBtn.classList.toggle('on', g.other.on);
    for (const sl of sliders) { const v = sl.get(); if (document.activeElement !== sl.r) sl.r.value = String(v); sl.v.textContent = v.toFixed(2); }
    for (const sd of ['R', 'L'] as const) if (!(dragging && editing === sd)) { body.hand[sd].getWorldPosition(proxy[sd].position); body.hand[sd].getWorldQuaternion(proxy[sd].quaternion); }
    if (!(dragging && editing === 'pack')) body.packRestWorld(pproxy.position, pproxy.quaternion);
    if (!dragging) syncLeg();
    if (!(dragging && editing === 'follow')) { body.gun.getWorldPosition(gproxy.position); body.gun.getWorldQuaternion(gproxy.quaternion); }
    // what's being edited, up top
    const used = (Object.keys(moves) as BotState[]).filter((k) => moves[k].clip === c || moves[k].clip + '~M' === c || moves[k].clip === c + '~M').map((k) => BOT_STATES[k].label);
    hdrClip.textContent = nice(c);
    hdrUse.textContent = used.length ? 'USED FOR: ' + used.join(' · ') : 'NOT USED BY ANY MOVE';
    drawTimeline();
    if (c !== poseClip) fillPoseSels();
    syncNav(c);
    body.posesLive = showPoses && !editing;
    if (!(dragging && editing === 'bone')) { const bn = body.poseBones[boneSel.value]; if (bn) { bn.getWorldPosition(bproxy.position); bn.getWorldQuaternion(bproxy.quaternion); } }
  };

  // ---- click a joint to grab it; click it again to switch move <-> rotate ----
  type Joint = { key: string; label: string; col: number; obj: () => THREE.Object3D | null; modes: ('translate' | 'rotate')[]; grab: (m: 'translate' | 'rotate') => void };
  const multiKeys = new Set<string>();
  const sel = { key: '', mode: 'translate' as 'translate' | 'rotate' };
  let multiInfo: (() => string) | null = null, multiClear: () => void = () => {}, onDotClick: (j: Joint, shift: boolean) => boolean = () => false;
  const hdrSel = document.getElementById('hdrSel')!;
  const highlight = () => { for (const [kk, bt] of Object.entries(editBtns)) bt.classList.toggle('on', kk === editing); };
  const setMode = (m: 'translate' | 'rotate') => { gizmo.setMode(m); modeBtn.textContent = m === 'rotate' ? 'ROTATE' : 'MOVE'; gizmo.showX = gizmo.showY = gizmo.showZ = true; };
  const attach = (o: THREE.Object3D) => { gizmo.attach(o); };
  const grabBone = (name: string) => (m: 'translate' | 'rotate') => {
    editing = 'bone'; boneSel.value = name; highlight(); setMode(m);
    const bn = body!.poseBones[name]; if (bn) { bn.getWorldPosition(bproxy.position); bn.getWorldQuaternion(bproxy.quaternion); }
    attach(bproxy);
  };
  const grabLeg = (k: 'hips' | 'footR' | 'footL', bone: string) => (m: 'translate' | 'rotate') => {
    if (m === 'rotate') return grabBone(bone)(m);
    editing = k; highlight(); setMode(m); syncLeg(); attach(lproxy);
  };
  const B = (n: string) => () => body!.poseBones[n] ?? null;
  const joints: Joint[] = [
    { key: 'gun', label: 'MARKER', col: 0xffd23a, obj: () => body!.gun, modes: ['translate', 'rotate'], grab: (m) => { editing = 'gun'; highlight(); setMode(m); attach(body!.gun); } },
    { key: 'R', label: 'RIGHT HAND', col: 0xff4655, obj: () => body!.hand.R, modes: ['translate', 'rotate'], grab: (m) => { editing = 'R'; highlight(); setMode(m); attach(proxy.R); } },
    { key: 'L', label: 'LEFT HAND', col: 0xff4655, obj: () => body!.hand.L, modes: ['translate', 'rotate'], grab: (m) => { editing = 'L'; highlight(); setMode(m); attach(proxy.L); } },
    { key: 'hips', label: 'HIPS', col: 0x3cff96, obj: B('Hips'), modes: ['translate', 'rotate'], grab: grabLeg('hips', 'Hips') },
    { key: 'footR', label: 'RIGHT FOOT', col: 0x3cff96, obj: B('RightFoot'), modes: ['translate', 'rotate'], grab: grabLeg('footR', 'RightFoot') },
    { key: 'footL', label: 'LEFT FOOT', col: 0x3cff96, obj: B('LeftFoot'), modes: ['translate', 'rotate'], grab: grabLeg('footL', 'LeftFoot') },
    { key: 'pack', label: 'POD PACK', col: 0xb14dff, obj: () => body!.pack?.bone ?? null, modes: ['translate', 'rotate'], grab: (m) => { editing = 'pack'; highlight(); setMode(m); body!.packRestWorld(pproxy.position, pproxy.quaternion); attach(pproxy); } },
    ...([['Head', 'HEAD'], ['Neck', 'NECK'], ['Spine2', 'CHEST'], ['Spine1', 'MID SPINE'], ['Spine', 'LOW SPINE'], ['RightShoulder', 'RIGHT SHOULDER'], ['LeftShoulder', 'LEFT SHOULDER'], ['RightLeg', 'RIGHT KNEE'], ['LeftLeg', 'LEFT KNEE']] as const)
      .map(([n, l]) => ({ key: n, label: l, col: 0x38d3ff, obj: B(n), modes: ['rotate'] as ('translate' | 'rotate')[], grab: grabBone(n) })),
  ];
  const dotGeo = new THREE.SphereGeometry(0.022, 12, 8);
  const dots = joints.map((j) => { const m = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: j.col, depthTest: false, transparent: true, opacity: 0.9 })); m.renderOrder = 999; m.userData.joint = j; scene.add(m); return m; });
  const showSel = () => {
    if (multiInfo) { hdrSel.textContent = multiInfo(); return; }
    const j = joints.find((x) => x.key === sel.key);
    hdrSel.textContent = j ? `HOLDING: ${j.label} · ${sel.mode === 'rotate' ? 'ROTATE' : 'MOVE'}` + (j.modes.length > 1 ? ' · CLICK AGAIN TO ' + (sel.mode === 'rotate' ? 'MOVE' : 'ROTATE') : ' · ROTATE ONLY') + ' · ESC LETS GO'
      : selProp ? `HOLDING: BUNKER · ${sel.mode === 'rotate' ? 'ROTATE' : 'MOVE'} · CLICK AGAIN TO ${sel.mode === 'rotate' ? 'MOVE' : 'ROTATE'} · ESC LETS GO`
      : 'CLICK A DOT ON HER TO GRAB A JOINT · CLICK AGAIN: MOVE ↔ ROTATE · ESC LETS GO';
  };
  const letGo = () => { multiClear(); sel.key = ''; selProp = null; editing = null; highlight(); gizmo.detach(); showSel(); };
  const grabJoint = (j: Joint) => {
    selProp = null;
    if (sel.key === j.key) { const i = j.modes.indexOf(sel.mode); sel.mode = j.modes[(i + 1) % j.modes.length]; }
    else { sel.key = j.key; sel.mode = j.modes[0]; }
    j.grab(sel.mode); showSel();
  };
  // ---- bunkers you can set her up against (saved, editor only) ----
  const PROPS_KEY = 'pxb.editorprops.v1';
  const SIZES: Record<string, Bunker> = {
    brick: { kind: 'brick', x: 0, z: 0, shape: 'box', hx: 1.3, hz: 0.5, h: 1.0 },
    temple: { kind: 'temple', x: 0, z: 0, shape: 'box', hx: 0.725, hz: 0.725, h: 1.65 },
    dorito: { kind: 'dorito', x: 0, z: 0, shape: 'box', hx: 0.8, hz: 0.8, h: 1.5 },
    tube: { kind: 'tube', x: 0, z: 0, shape: 'box', hx: 0.38, hz: 1.2, h: 0.76 },
  };
  const props = new THREE.Group(); scene.add(props);
  let seeThrough = false, selProp: THREE.Mesh | null = null;
  const propMat = () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, transparent: seeThrough, opacity: seeThrough ? 0.35 : 1, depthWrite: !seeThrough });
  const addProp = (kind: string, x: number, z: number, ry: number) => {
    const m = new THREE.Mesh(bunkerGeometry(SIZES[kind]), propMat()); m.position.set(x, 0, z); m.rotation.y = ry; m.userData.kind = kind; props.add(m); return m;
  };
  const saveProps = () => { try { localStorage.setItem(PROPS_KEY, JSON.stringify(props.children.map((m) => ({ k: m.userData.kind, x: m.position.x, z: m.position.z, ry: m.rotation.y })))); } catch { /* ignore */ } };
  try { for (const p of JSON.parse(localStorage.getItem(PROPS_KEY) || '[]')) addProp(p.k, p.x, p.z, p.ry); } catch { /* ignore */ }
  const grabProp = (m: THREE.Mesh) => {
    if (selProp === m) sel.mode = sel.mode === 'rotate' ? 'translate' : 'rotate'; else { sel.mode = 'translate'; }
    sel.key = ''; selProp = m; editing = 'prop'; highlight(); setMode(sel.mode);
    // bunkers stay on the floor and only turn about the vertical
    if (sel.mode === 'translate') gizmo.showY = false; else { gizmo.showX = false; gizmo.showZ = false; }
    attach(m); showSel();
  };
  heading('SCENE BUNKERS');
  el('div', { className: 'hint', textContent: 'Add bunkers to set her up against (editor only, saved). Click one to move it, click again to turn it.' });
  const prow3 = el('div', { className: 'row2' });
  for (const k of Object.keys(SIZES)) el('button', { textContent: '+ ' + k.toUpperCase(), onclick: () => { saveProps(); grabProp(addProp(k, 0, 0.95, 0)); saveProps(); } }, prow3);
  const prow4 = el('div', { className: 'row2' });
  el('button', { textContent: 'DELETE BUNKER', onclick: () => { if (selProp) { props.remove(selProp); letGo(); saveProps(); } } }, prow4);
  const stBtn = el('button', { textContent: 'SEE-THROUGH: OFF', onclick: () => { seeThrough = !seeThrough; stBtn.textContent = 'SEE-THROUGH: ' + (seeThrough ? 'ON' : 'OFF'); stBtn.classList.toggle('on', seeThrough); for (const m of props.children as THREE.Mesh[]) m.material = propMat(); } }, prow4);
  el('button', { textContent: 'CLEAR ALL', onclick: () => { props.clear(); letGo(); saveProps(); } }, prow4);
  // clicks on the 3D view: a dot first, then a bunker (a drag that orbits the camera isn't a click)
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(); let downAt: [number, number] | null = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if ((window as unknown as { __sbOn?: boolean }).__sbOn || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5 || gizmo.dragging) { downAt = null; return; }
    downAt = null;
    const r = renderer.domElement.getBoundingClientRect(); ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    // dots: pick the nearest to the ray in screen terms (they're small)
    let best: THREE.Mesh | null = null, bd = Infinity;
    for (const d of dots) { if (!d.visible) continue; const p = d.position.clone().project(camera); const dd = Math.hypot((p.x - ndc.x) * r.width / 2, (p.y - ndc.y) * r.height / 2); if (dd < 14 && dd < bd) { bd = dd; best = d; } }
    if (best) { if (!onDotClick(best.userData.joint as Joint, e.shiftKey)) { multiClear(); grabJoint(best.userData.joint as Joint); } return; }
    const hp = ray.intersectObjects(props.children, false)[0];
    if (hp) grabProp(hp.object as THREE.Mesh);
  });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') letGo(); });
  // keep the dots on her
  const prevAfter = (window as unknown as { __afterUpdate: () => void }).__afterUpdate;
  (window as unknown as { __afterUpdate: () => void }).__afterUpdate = () => {
    prevAfter();
    dots.forEach((d, i) => {
      const j = joints[i], o = j.obj();
      d.visible = !!o && !(window as unknown as { __sbOn?: boolean }).__sbOn; if (!o) return;
      if (j.key === 'pack') body!.packRestWorld(d.position, new THREE.Quaternion()); else o.getWorldPosition(d.position);
      if (j.key === 'gun') d.position.add(new THREE.Vector3(0, 0.07, 0).applyQuaternion(o.getWorldQuaternion(new THREE.Quaternion())));
      const on = sel.key === j.key || multiKeys.has(j.key); d.scale.setScalar(on ? 1.6 : 1); (d.material as THREE.MeshBasicMaterial).color.set(on ? 0xffffff : j.col);
    });
  };
  showSel();

  // ---- KIT ----
  heading('MODEL');
  el('div', { className: 'hint', textContent: 'Which character you are setting up (and the bot plays). Both share the clips and grips.' });
  const mrow2 = el('div', { className: 'row2' });
  for (const id of Object.keys(MODELS) as ModelId[]) el('button', { textContent: MODELS[id].label, className: loadBotModel() === id ? 'on' : '', onclick: () => { try { localStorage.setItem(BOT_MODEL_KEY, id); } catch { /* ignore */ } location.reload(); } }, mrow2);
  heading('KIT');
  const krow = el('div', { className: 'row2' });
  for (const t of Object.keys(TEAMS) as TeamId[]) el('button', { textContent: TEAMS[t].label, onclick: () => { kit = { ...kit, team: t }; applyKit(g.scene, kit); } }, krow);
  const drow = el('div', { className: 'row2' });
  for (const d of Object.keys(DESIGNS) as DesignId[]) el('button', { textContent: DESIGNS[d].label, onclick: () => { kit = { ...kit, design: d }; applyKit(g.scene, kit); } }, drow);
  const prow = el('div', { className: 'row2' });
  for (const d of Object.keys(PANTS_DESIGNS) as PantsDesignId[]) el('button', { textContent: PANTS_DESIGNS[d].label, onclick: () => { kit = { ...kit, pants: d }; applyKit(g.scene, kit); } }, prow);
  const wrow = el('div', { className: 'row2' });
  for (const w of Object.keys(WRAPS) as WrapId[]) el('button', { textContent: WRAPS[w].label, onclick: () => { kit = { ...kit, wrap: w }; applyKit(g.scene, kit); } }, wrow);
  const crow = el('div', { className: 'row2' });
  COMBOS.forEach((c, i) => el('button', { textContent: c.label, onclick: () => { kit = { ...kit, combo: i }; applyKit(g.scene, kit); } }, crow));

  // ---- every clip ----
  heading('ALL CLIPS');
  el('div', { className: 'hint', textContent: '● = has its own grip settings · ⇋ = play mirrored · 1H/2H = one- or two-handed (saves right away)' });
  const clipBtns = new Map<string, HTMLButtonElement>();
  const handBtns = new Map<string, HTMLButtonElement>();
  for (const c of clips) {
    const row = el('div', { className: 'row2' });
    clipBtns.set(c, el('button', { style: 'flex: 1 1 70%; text-align: left', onclick: () => body!.play(c, 0.2, 1, /death/.test(c)) }, row));
    clipBtns.set(c + '~M', el('button', { style: 'flex: 0 0 40px', title: 'play mirrored', onclick: () => body!.play(c + '~M', 0.2, 1, /death/.test(c)) }, row));
    // one- or two-handed for this clip: 2H = the other hand on the marker, 1H = that arm keeps the animation
    const hb = el('button', { style: 'flex: 0 0 44px', title: 'one- or two-handed', onclick: () => {
      const g = body!.gripFor(c); g.other.on = !g.other.on; if (g.other.on && g.other.w < 0.05) g.other.w = 1;
      body!.gripSet.clips[c] = g; saveGripSet(body!.gripSet);
      if (body!.currentClip() === c) body!.setGrip(g, true); else body!.play(c, 0.2, 1, /death/.test(c));
    } }, row);
    handBtns.set(c, hb);
  }
  setInterval(() => {
    for (const [c, b] of clipBtns) b.textContent = (body!.hasOwnGrip(c) ? '● ' : '') + (c.endsWith('~M') ? '⇋' : nice(c));
    for (const [c, b] of handBtns) { const two = body!.gripFor(c).other.on; b.textContent = two ? '2H' : '1H'; b.classList.toggle('on', two); }
  }, 400);

  // ================= WORKSPACE: tabs, saved / unsaved, transitions, free-walk sandbox =================
  const saveSt = document.getElementById('saveSt')!;
  const stamp = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  function markDirty() { saveSt.className = 'dirty'; saveSt.textContent = '● UNSAVED CHANGES (moves / transitions)'; }
  function markSaved() { saveSt.className = 'ok'; saveSt.textContent = '✓ SAVED ' + stamp() + ' · game picks it up on refresh'; }
  const trans = loadTrans();
  const saveEverything = () => {
    try { localStorage.setItem(BOT_MOVES_KEY, JSON.stringify(moves)); } catch { /* ignore */ }
    saveLeg(legCfg); saveTrans(trans); saveTrims(body!.trims); savePoses(body!.poses); saveGripSet(body!.gripSet); markSaved();
  };
  const fadeFor = (from: string, to: BotState) => trans[from + '>' + to]?.fade ?? moves[to].fade ?? 0.12;

  function setupWorkspace() {
    // ---- group the long panel into tabs by its headings ----
    const tabOf: Record<string, string> = { 'BOT MOVES': 'moves', 'GRIP SETTINGS': 'pose', 'SCENE BUNKERS': 'scene', MODEL: 'scene', KIT: 'scene', 'ALL CLIPS': 'clips' };
    let cur = 'moves';
    for (const c of Array.from(list.children) as HTMLElement[]) {
      if (c.classList.contains('grp') && tabOf[c.textContent ?? '']) cur = tabOf[c.textContent ?? ''];
      c.dataset.tab = cur;
    }
    const subTabs: [string, string][] = [['moves', 'MOVES'], ['trans', 'TRANSITIONS'], ['pose', 'POSE / GRIP'], ['speed', 'SPEEDS'], ['clips', 'ALL CLIPS'], ['scene', 'SCENE / KIT']];
    const tabBar = document.getElementById('tabs')!, tabBtns: Record<string, HTMLButtonElement> = {}, mainBtns: Record<string, HTMLButtonElement> = {};
    const subBar = el('div', { id: 'subtabs', className: 'chips' }, tabBar.parentElement!); tabBar.after(subBar);
    let showTab = 'easy', lastAdv = 'moves';
    const openTab = (t: string) => {
      showTab = t; if (t !== 'easy' && t !== 'sand') lastAdv = t;
      for (const c of Array.from(list.children) as HTMLElement[]) c.hidden = c.dataset.tab !== t;
      for (const [k, b] of Object.entries(tabBtns)) b.classList.toggle('on', k === t);
      const m = t === 'easy' || t === 'sand' ? t : 'adv'; for (const [k, b] of Object.entries(mainBtns)) b.classList.toggle('on', k === m); subBar.hidden = m !== 'adv'; document.getElementById('timeline')!.style.display = m === 'adv' ? '' : 'none';
    };
    for (const [k, t, go] of [['easy', 'EASY · POSE', 'easy'], ['sand', 'SANDBOX', 'sand'], ['adv', 'ADVANCED', ''] ] as const) mainBtns[k] = el('button', { textContent: t, onclick: () => openTab(go || lastAdv) }, tabBar);
    for (const [k, t] of subTabs) tabBtns[k] = el('button', { textContent: t, onclick: () => openTab(k) }, subBar);
    const tabs = [] as [string, string][]; void tabs;

    // ---- MOVES: quick jump chips ----
    const movesTop = el('div', { className: 'chips' }); movesTop.dataset.tab = 'moves'; list.prepend(movesTop);
    const hd = el('div', { className: 'hint', textContent: 'ONE ANIMATION PER MOVEMENT TYPE. Click a chip to jump to it and see it play. Change the clip, speed and blend-in, then SAVE ALL.' }); hd.dataset.tab = 'moves'; movesTop.after(hd);
    const boxes = Array.from(list.querySelectorAll<HTMLElement>('.move')).filter((b) => b.dataset.tab === 'moves');
    (Object.keys(BOT_STATES) as BotState[]).forEach((k) => {
      const box = boxes.find((b) => b.querySelector('.lbl')?.textContent === BOT_STATES[k].label);
      el('button', { textContent: BOT_STATES[k].label.replace(/ \(.*/, '').split(' ').slice(0, 3).join(' '), title: BOT_STATES[k].label, onclick: () => {
        box?.scrollIntoView({ block: 'start', behavior: 'smooth' }); box?.querySelector<HTMLButtonElement>('button')?.click();
        for (const b of boxes) b.style.borderColor = b === box ? '#ff4655' : '';
      } }, movesTop);
    });

    // ---- TRANSITIONS ----
    const T = (t: string, props: Record<string, unknown> = {}, parent?: HTMLElement) => { const e = el(t, props, parent); if (!parent) e.dataset.tab = 'trans'; return e; };
    const keys = Object.keys(BOT_STATES) as BotState[];
    T('div', { className: 'hint', textContent: 'HOW ONE MOVEMENT BLENDS INTO ANOTHER. Pick FROM and TO, set the blend time, press TEST to watch her go A → B. The clip each move uses is chosen in MOVES.' });
    const trBox = T('div', { className: 'move' });
    const mkSel = (label: string, def: BotState) => { el('div', { className: 'lbl', textContent: label }, trBox); const s = el('select', {}, trBox); for (const k of keys) el('option', { value: k, textContent: BOT_STATES[k].label, selected: k === def }, s); return s as HTMLSelectElement; };
    const fromS = mkSel('FROM', 'tucked'), toS = mkSel('INTO', 'aim');
    const fadeR = el('input', { type: 'range', min: '0', max: '1', step: '0.02', value: '0.12' }, trBox), fadeV = el('span', { className: 'val' }, trBox);
    const infoT = el('div', { className: 'hint' }, trBox);
    const clipLine = () => `${nice(moves[fromS.value as BotState].clip)}  →  ${nice(moves[toS.value as BotState].clip)}`;
    const refresh = () => {
      const f = fromS.value as BotState, t = toS.value as BotState, custom = !!trans[f + '>' + t];
      fadeR.value = String(fadeFor(f, t)); fadeV.textContent = (+fadeR.value).toFixed(2) + ' s blend';
      infoT.textContent = clipLine() + (custom ? '\nCUSTOM BLEND FOR THIS PAIR' : '\nusing ' + BOT_STATES[t].label + "'s default blend-in");
      const sl = (c: string) => body!.poses.clips[c.replace(/~M$/, '')] ?? {};
      infoT.textContent += '\nleaving: ' + (sl(moves[f].clip).end ? 'ends in a saved pose' : 'no end pose') + ' · arriving: ' + (sl(moves[t].clip).start ? 'starts from a saved pose' : 'no start pose');
      infoT.style.whiteSpace = 'pre-line'; drawList();
    };
    fadeR.oninput = () => { trans[fromS.value + '>' + toS.value] = { fade: +fadeR.value }; markDirty(); refresh(); };
    fromS.onchange = toS.onchange = refresh;
    let testTok = 0;
    const testRun = (loop: boolean) => {
      const tok = ++testTok, f = fromS.value as BotState, t = toS.value as BotState; setPaused(false);
      const go = (a: BotState, b: BotState) => {
        if (tok !== testTok) return;
        body!.raise = a === 'out'; body!.play(moves[a].clip, 0, moves[a].speed, false);
        setTimeout(() => { if (tok !== testTok) return; body!.raise = b === 'out'; body!.play(moves[b].clip, fadeFor(a, b), moves[b].speed, false); if (loop) setTimeout(() => go(b, a), 1500); }, 1300);
      };
      go(f, t);
    };
    const row = T('div', { className: 'row2' });
    el('button', { textContent: '▶ TEST A → B', className: 'on', onclick: () => testRun(false) }, row);
    el('button', { textContent: '⟲ LOOP A ⇄ B', onclick: () => testRun(true) }, row);
    el('button', { textContent: '■ STOP', onclick: () => { testTok++; } }, row);
    const row2 = T('div', { className: 'row2' });
    el('button', { textContent: '⇄ SWAP', onclick: () => { const a = fromS.value; fromS.value = toS.value; toS.value = a; refresh(); } }, row2);
    el('button', { textContent: 'ALL INTO THIS MOVE', title: 'give every move the blend shown, going into the INTO move', onclick: () => { for (const k of keys) if (k !== toS.value) trans[k + '>' + toS.value] = { fade: +fadeR.value }; markDirty(); refresh(); } }, row2);
    el('button', { textContent: 'USE DEFAULT', onclick: () => { delete trans[fromS.value + '>' + toS.value]; markDirty(); refresh(); } }, row2);
    // jump to the pose editor on the exact frame that matters for this pair
    const row3 = T('div', { className: 'row2' });
    const toPose = (k: BotState, end: boolean) => { body!.raise = k === 'out'; body!.play(moves[k].clip, 0.1, moves[k].speed); setPaused(true); letGo(); showPoses = true; setTimeout(() => body!.seek(end ? body!.trimOf(moves[k].clip)[1] - 1e-3 : body!.trimOf(moves[k].clip)[0]), 150); openTab('pose'); };
    el('button', { textContent: 'EDIT FROM-MOVE END POSE →', title: 'opens the pose editor on the last frame of the FROM clip', onclick: () => toPose(fromS.value as BotState, true) }, row3);
    el('button', { textContent: 'EDIT INTO-MOVE START POSE →', title: 'opens the pose editor on the first frame of the INTO clip', onclick: () => toPose(toS.value as BotState, false) }, row3);
    T('div', { className: 'grp', textContent: 'CUSTOM BLENDS YOU HAVE SET' });
    const listBox = T('div', {});
    function drawList() {
      listBox.innerHTML = '';
      const ks = Object.keys(trans);
      if (!ks.length) el('div', { className: 'hint', textContent: 'None yet — every move uses its own blend-in.' }, listBox);
      for (const k of ks) {
        const [a, b] = k.split('>') as [BotState, BotState]; if (!BOT_STATES[a] || !BOT_STATES[b]) continue;
        const r = el('div', { className: 'tr' }, listBox);
        el('b', { textContent: BOT_STATES[a].label.replace(/ \(.*/, '') + ' → ' + BOT_STATES[b].label.replace(/ \(.*/, '') + ' · ' + trans[k].fade.toFixed(2) + 's' }, r);
        el('button', { textContent: 'EDIT', onclick: () => { fromS.value = a; toS.value = b; refresh(); } }, r);
        el('button', { textContent: '✕', onclick: () => { delete trans[k]; markDirty(); refresh(); } }, r);
      }
    }
    refresh();

    // ---- SPEEDS: does each move's ground speed match what its legs do? ----
    const P = (t: string, props: Record<string, unknown> = {}, parent?: HTMLElement) => { const e = el(t, props, parent); if (!parent) e.dataset.tab = 'speed'; return e; };
    P('div', { className: 'hint', textContent: 'GAME SPEED vs LEG SPEED. Every walk / run clip has a speed its legs really cover. The game plays the clip at (game speed ÷ leg speed), so it reads GREEN when she is within about 20% of natural. Orange = stretched, red = the feet will look wrong: pick a different clip or change the speed. Edit a speed, then SAVE ALL.' });
    const spBox = P('div', { className: 'move' });
    const rowsEl = el('div', {}, spBox);
    const dirName = (d: [number, number] | undefined) => !d ? '' : Math.abs(d[1]) >= Math.abs(d[0]) ? (d[1] >= 0 ? 'forward' : 'backward') : (d[0] > 0 ? 'to her left' : 'to her right');
    type Row = { label: string; clip: () => string; key: 'sprint' | 'flank' | 'breakout' | 'peek' | 'walkoff'; min: number; max: number; auto?: boolean };
    const spRows: Row[] = [
      { label: 'SPRINT BETWEEN BUNKERS', clip: () => moves.run.clip, key: 'sprint', min: 3, max: 10 },
      { label: 'FLANK RUN (CROUCHED, SHOOTING)', clip: () => moves.breakRunL.clip, key: 'flank', min: 2, max: 9 },
      { label: 'BREAKOUT RUN (CROUCHED, SHOOTING)', clip: () => moves.breakRunL.clip, key: 'breakout', min: 2, max: 9 },
      { label: 'PEEK STEP, SIDEWAYS (TOP SPEED)', clip: () => moves.strafeL.clip, key: 'peek', min: 1, max: 8 },
      { label: 'WALK OFF AFTER A HIT (0 = CLIP PACE)', clip: () => moves.out.clip, key: 'walkoff', min: 0, max: 4, auto: true },
    ];
    const verdict = (r: number): [string, string] => (r >= 0.8 && r <= 1.25 ? ['OK', '#3cff96'] : r >= 0.65 && r <= 1.5 ? ['STRETCHED', '#ffb23c'] : ['WRONG', '#ff4655']);
    function paintSpeeds() {
      rowsEl.replaceChildren();
      for (const r of spRows) {
        const clip = r.clip(), base = clip.replace(/~M$/, ''), nat = STRIDE[base], d = STRIDE_DIR[base];
        const game = r.auto && legCfg[r.key] === 0 ? (nat ?? 0) * 0.9 : legCfg[r.key];
        const rate = nat ? game / nat : 0, [vt, col] = nat ? verdict(rate) : ['NO DATA', '#8b93a7'];
        const row = el('div', { className: 'spRow' }, rowsEl);
        el('div', { className: 'lbl', textContent: r.label }, row);
        el('div', { className: 'hint', textContent: nice(clip) + (nat ? `  ·  legs cover ${nat.toFixed(1)} m/s ${dirName(d)}` : '  ·  no leg data yet: press MEASURE') }, row);
        const sl = el('input', { type: 'range', min: String(r.min), max: String(r.max), step: '0.1', value: String(legCfg[r.key]) }, row);
        el('span', { className: 'val', textContent: legCfg[r.key] === 0 && r.auto ? 'AUTO ' + game.toFixed(1) + ' m/s' : game.toFixed(1) + ' m/s' }, row);
        const bad = el('span', { className: 'val', textContent: nat ? `  ×${rate.toFixed(2)}  ${vt}` : '  ' + vt }, row); bad.style.color = col; bad.style.fontWeight = '700';
        sl.onchange = () => { legCfg[r.key] = parseFloat(sl.value); markDirty(); paintSpeeds(); };
        sl.oninput = () => { legCfg[r.key] = parseFloat(sl.value); markDirty(); };
      }
      // slides and dives enter at their own speed and slow to a stop, so just show how they join the sprint
      const j = el('div', { className: 'hint', textContent: `SLIDE enters at ${legCfg.slideEntry.toFixed(1)} m/s and DIVE at ${legCfg.diveEntry.toFixed(1)} m/s (sprint is ${legCfg.sprint.toFixed(1)}). Close to the sprint speed = seamless; change them in MOVES.` }, rowsEl);
      j.style.marginTop = '8px';
    }
    const mBtns = el('div', { className: 'row2' }, spBox);
    const mInfo = el('div', { className: 'hint' }, spBox);
    el('button', { textContent: '⟲ MEASURE ALL LEG SPEEDS', className: 'on', title: 'reads every walk / run clip and works out how fast its legs really move the body', onclick: () => {
      const names = new Set<string>([...Object.keys(STRIDE), ...spRows.map((r) => r.clip().replace(/~M$/, '')), moves.strafeL.clip.replace(/~M$/, ''), moves.strafeR.clip.replace(/~M$/, '')]);
      const out: Record<string, { v: number; d: [number, number] }> = {}; let n = 0, skipped = 0;
      for (const c of names) { const m = body!.hasClip(c) ? body!.measureStride(c) : null; if (m && m.v > 0) { out[c] = { v: m.v, d: m.d }; STRIDE[c] = m.v; STRIDE_DIR[c] = m.d; n++; } else skipped++; }
      saveStride(out); paintSpeeds(); mInfo.textContent = `Measured ${n} clips${skipped ? ` (${skipped} skipped: no planted-foot steps)` : ''}. Saved: the game uses these now.`;
    } }, mBtns);
    el('button', { textContent: 'USE BUILT-IN VALUES', onclick: () => { try { localStorage.removeItem(STRIDE_KEY); } catch { /* ignore */ } mInfo.textContent = 'Cleared. Reload this page to restore the built-in leg speeds.'; } }, mBtns);
    el('button', { textContent: 'SAVE ALL', className: 'on', onclick: () => saveEverything() }, mBtns);
    paintSpeeds();
    // keep the table in step when a move's clip is changed in MOVES
    list.addEventListener('change', (e) => { if ((e.target as HTMLElement).tagName === 'SELECT') setTimeout(paintSpeeds, 0); });

    // ---- SANDBOX: walk her around with the real move table and blends ----
    const S = (t: string, props: Record<string, unknown> = {}) => { const e = el(t, props); e.dataset.tab = 'sand'; return e; };
    S('div', { className: 'hint', textContent: 'FREE WALK. She plays your moves and your transitions exactly as the game would. Click the 3D view first, then use the keys.' });
    const sbBtn = S('button', { textContent: 'START SANDBOX', className: '', onclick: () => sb(!sbOn) });
    const keysHelp = S('div', { className: 'hint', textContent: 'WASD: walk (camera-relative)\nQ: peek out / tuck back (aim ↔ tucked)\nWhile peeked, A/D step out left/right\nSPACE: slide · F: dive · G: breakout\nH: hit (hand up) · K: death · R: reset\nSHIFT: walk instead of run' });
    keysHelp.style.whiteSpace = 'pre-line';
    // stride match: legs play at (ground speed / the speed they cover), as in the game; OFF = clip at its plain speed, to feel the skating
    let stride = true, gSm = 0; const gv = new THREE.Vector2();
    const stBtn = S('button', { textContent: 'STRIDE MATCH: ON', className: 'on', title: 'the same rule the game uses so feet never skate', onclick: () => { stride = !stride; stBtn.textContent = 'STRIDE MATCH: ' + (stride ? 'ON' : 'OFF'); stBtn.classList.toggle('on', stride); } });
    let skateTxt = '';
    // legs vs ground: the planted foot should move back at exactly body speed
    const walkClip = (clip: string, speed: number, fade: number, dtv: number, dir: THREE.Vector3) => {
      const base = clip.replace(/~M$/, ''), nat = STRIDE[base], rate = stride && nat ? Math.min(2.4, speed / nat) : (moves.run.speed);
      body!.play(clip, fade, rate);
      if (nat) {
        const dd = STRIDE_DIR[base] ?? [0, 1], sx = clip.endsWith('~M') ? -1 : 1, c = Math.cos(yaw), sn = Math.sin(yaw), lx = dd[0] * sx * rate * nat, lz = dd[1] * rate * nat;
        const ix = lx * c + lz * sn, iz = -lx * sn + lz * c; void dir;
        const sk = Math.hypot(gv.x - ix, gv.y - iz); skateTxt = `\nGROUND ${gSm.toFixed(1)} m/s · LEGS ${(rate * nat).toFixed(1)} m/s · SKATE ${sk.toFixed(1)} ${sk < 0.5 ? '✓' : sk < 1.2 ? '~' : '✗'}`;
      } else skateTxt = '\n(no leg data for this clip: SPEEDS > MEASURE)';
      void dtv;
    };
    const hud = document.getElementById('sbHud')!;
    let sbOn = false, aimMode = false, lastKey = '', yaw = 0, act: { k: BotState; t: number; dur: number; dir: THREE.Vector3; v0?: number } | null = null, deadOrOut: BotState | null = null, bsd = 1;
    const kd = new Set<string>();
    const sb = (on: boolean) => {
      sbOn = on; (window as unknown as { __sbOn?: boolean }).__sbOn = on; if (on) letGo(); sbBtn.textContent = on ? 'STOP SANDBOX' : 'START SANDBOX'; sbBtn.classList.toggle('on', on); hud.style.display = on ? 'block' : 'none';
      trav = null; testTok++; setPaused(false);
      if (!on) { body!.root.position.set(0, 0, 0); body!.root.rotation.y = 0; body!.raise = false; body!.play(moves.aim.clip, 0.2, moves.aim.speed); orbit.target.set(0, 0.95, 0); camera.position.set(1.6, 1.4, 3.2); orbit.update(); }
      else { aimMode = false; act = null; deadOrOut = null; lastKey = ''; yaw = 0; body!.root.position.set(0, 0, 0); orbit.target.set(0, 0.95, 0); camera.position.set(0, 2.2, -4.5); orbit.update(); }
    };
    const playMove = (k: BotState, once = false) => {
      const f = lastKey ? fadeFor(lastKey, k) : (moves[k].fade ?? 0.12);
      body!.raise = k === 'out'; body!.play(moves[k].clip, f, moves[k].speed, once || k === 'death'); lastKey = k;
    };
    addEventListener('keydown', (e) => {
      if (!sbOn || (e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'SELECT') return;
      const k = e.key.toLowerCase(); kd.add(k);
      if (k === 'q') aimMode = !aimMode;
      if (k === 'r') { deadOrOut = null; act = null; body!.root.position.set(0, 0, 0); aimMode = false; lastKey = ''; }
      if (deadOrOut) return;
      if (k === 'h') { deadOrOut = 'out'; act = null; playMove('out'); }
      if (k === 'k') { deadOrOut = 'death'; act = null; playMove('death', true); }
      if (!act && (k === ' ' || k === 'f' || k === 'g')) {
        e.preventDefault();
        const st: BotState = k === ' ' ? 'slide' : k === 'f' ? 'dive' : 'breakout';
        const dir = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)); const [a, b] = body!.trimOf(moves[st].clip);
        if (st === 'breakout') { bsd = -bsd; dir.set(bsd * 0.8, 0, 0.6).normalize(); yaw = Math.atan2(dir.x, dir.z); }
        if (st === 'breakout') { act = { k: st, t: 0, dur: Math.max(0.3, (b - a) / Math.max(0.05, moves[st].speed)), dir }; playMove(st, true); }
        else {
          // same as the game: carried legCfg travel, slowing from the entry speed to a stop, clip stretched to fit
          const T = st === 'slide' ? legCfg.slideTravel : legCfg.diveTravel, v0 = st === 'slide' ? legCfg.slideEntry : legCfg.diveEntry, Ts = Math.max(0.2, 2 * T / v0);
          act = { k: st, t: 0, dur: Ts, dir, v0 }; playMove(st, true); body!.play(moves[st].clip, moves[st].fade ?? 0.12, (b - a) / Ts, true);
        }
      }
    });
    addEventListener('keyup', (e) => kd.delete(e.key.toLowerCase()));
    const camF = new THREE.Vector3(), camR = new THREE.Vector3();
    function stepSandbox(dt: number) {
      if (!sbOn || !body) return;
      const pos = body.root.position, before = pos.clone();
      camera.getWorldDirection(camF); camF.y = 0; camF.normalize(); camR.set(-camF.z, 0, camF.x).multiplyScalar(-1);
      const ix = (kd.has('d') ? 1 : 0) - (kd.has('a') ? 1 : 0), iz = (kd.has('w') ? 1 : 0) - (kd.has('s') ? 1 : 0);
      const want = new THREE.Vector3().addScaledVector(camF, iz).addScaledVector(camR, -ix); const moving = want.lengthSq() > 0.01; want.normalize();
      let label = '';
      if (deadOrOut) label = BOT_STATES[deadOrOut].label;
      else if (act) {
        act.t += dt; pos.addScaledVector(act.dir, (act.k === 'breakout' ? 4.2 : Math.max(0, act.v0 ?? 5.5) * Math.max(0, 1 - act.t / act.dur)) * dt);
        yaw = Math.atan2(act.dir.x, act.dir.z); label = BOT_STATES[act.k].label;
        if (act.t >= act.dur) { const then = moves[act.k].then ?? 'tucked'; aimMode = then === 'aim'; act = null; playMove(aimMode ? 'aim' : 'tucked'); }
      } else if (aimMode) {
        // peeked: faces her opponent (+z), steps out sideways
        yaw += (0 - yaw) * Math.min(1, dt * 10);
        if (moving) {
          const left = want.x >= 0 ? 'strafeL' : 'strafeR', sp = Math.min(legCfg.peek, 2.5); pos.addScaledVector(want, sp * dt); playMove(left); walkClip(moves[left].clip, sp, moves[left].fade ?? 0.12, dt, want);
        } else playMove('aim');
        label = moving ? 'STEP OUT' : 'PEEKED OUT (AIMING)';
      } else if (moving) {
        const tgt = Math.atan2(want.x, want.z); let d = tgt - yaw; d = Math.atan2(Math.sin(d), Math.cos(d)); yaw += d * Math.min(1, dt * 12);
        const sp = kd.has('shift') ? 2.2 : legCfg.sprint; pos.addScaledVector(want, sp * dt); playMove(kd.has('shift') ? 'tucked' : 'run'); walkClip(kd.has('shift') ? 'walk_forward' : moves.run.clip, sp, moves.run.fade ?? 0.12, dt, want); label = kd.has('shift') ? 'WALK' : 'RUN';
      } else { playMove('tucked'); label = 'TUCKED'; }
      body.root.rotation.y = yaw;
      const d = pos.clone().sub(before);
      if (dt > 1e-4) { gv.lerp(new THREE.Vector2(d.x / dt, d.z / dt), Math.min(1, dt * 20)); gSm = gv.length(); }
      if (!(moving && !act && !deadOrOut)) skateTxt = ''; camera.position.add(d); orbit.target.add(d);
      hud.textContent = 'NOW: ' + label + '\nCLIP: ' + nice(body.currentClip()) + (lastKey ? '\nLAST MOVE KEY: ' + lastKey : '') + skateTxt + '\nQ peek · SPACE slide · F dive · G breakout · H hit · K death · R reset';
    }
    const stepTrav = stepTravel;
    (window as unknown as { __trav: (d: number) => void }).__trav = (d: number) => { stepTrav(d); stepSandbox(sbOn ? Math.min(0.05, realDt) : 0); };

    // ---- mark edits ----
    list.addEventListener('input', (e) => { const t = (e.target as HTMLElement).closest<HTMLElement>('[data-tab]'); if (t && (t.dataset.tab === 'moves')) markDirty(); });
    list.addEventListener('change', (e) => { const t = (e.target as HTMLElement).closest<HTMLElement>('[data-tab]'); if (t && (t.dataset.tab === 'moves') && (e.target as HTMLElement).tagName === 'SELECT') markDirty(); });
    document.getElementById('saveAll')!.onclick = saveEverything;
    addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveEverything(); } });
    // existing explicit save buttons count as saved too
    list.addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest('button'); if (b && /^(SAVE MOVES|SAVED)$/.test(b.textContent ?? '')) markSaved(); });
    // the pose-editing state, visible beside the timeline
    const tp = document.getElementById('tlPoses')!; const ps = el('span', { style: 'font-size:12px;letter-spacing:.06em;margin-left:8px' }, tp);
    setInterval(() => { const live = body!.posesLive; ps.textContent = showPoses ? (live ? '✓ POSES ARE SHOWING' : '⚠ POSES HIDDEN: you are holding a joint (ESC)') : '⚠ POSES TURNED OFF'; ps.style.color = showPoses && live ? '#3cff96' : '#ffd23a'; }, 250);
    // ---- named poses, and a one-click athletic stance ----
    el('button', { textContent: '＋ NEW POSE…', className: 'on', title: 'name and save her pose exactly as it is on screen now; it appears in the START / END pose lists', onclick: (e: MouseEvent) => {
      const nm = (prompt('Name this pose:', '') ?? '').trim(); if (!nm) return;
      const id = 'pose#' + Date.now().toString(36); body!.poses.lib[id] = body!.capturePose(nm); savePoses(body!.poses); fillPoseSels(); markSaved();
      flash(e.target as HTMLButtonElement, 'SAVED “' + nm.slice(0, 14) + '”');
    } }, tp);
    const stance = () => {
      sb(false); trav = null; testTok++; letGo(); body!.root.position.set(0, 0, 0); body!.root.rotation.y = 0; body!.raise = false;
      body!.play('idle_aiming', 0, 1); setPaused(true); body!.seek(body!.trimOf('idle_aiming')[0]);
      showPoses = false; showBtn.textContent = 'SHOW POSES: OFF'; showBtn.classList.remove('on');
      orbit.target.set(0, 0.95, 0); camera.position.set(0, 1.35, 3.4); orbit.update();
    };
    el('button', { textContent: '🧍 ATHLETIC STANCE · FACE FRONT', title: 'resets her to the standing rifle pose, facing you, camera in front (saved poses are turned off so you see the plain stance)', onclick: stance }, tp);
    // ---- STANCE: feet, knees and spine in one go ----
    const stBox = el('div', { className: 'move' }); stBox.dataset.tab = 'pose';
    const gripHead = Array.from(list.children).find((c) => (c as HTMLElement).classList.contains('grp') && c.textContent === 'GRIP SETTINGS');
    if (gripHead) list.insertBefore(stBox, gripHead);
    el('div', { className: 'lbl', textContent: 'STANCE · FEET, KNEES, SPINE' }, stBox);
    el('div', { className: 'hint', textContent: 'Both feet at once, symmetric about her hips. Faces forward = the way her body points. For one-off joints use the dots on her (click, click again = move/rotate).' }, stBox);
    const ry = () => body!.root.rotation.y, fwdV = () => new THREE.Vector3(Math.sin(ry()), 0, Math.cos(ry())), leftV = () => new THREE.Vector3(Math.cos(ry()), 0, -Math.sin(ry()));
    const toeOf = (sd: 'L' | 'R') => { let t: THREE.Object3D | null = null; body!.root.traverse((o) => { if (o.name.endsWith((sd === 'L' ? 'Left' : 'Right') + 'ToeBase')) t = o; }); return t as THREE.Object3D | null; };
    const feetW = () => { const a = body!.footWorld('L', new THREE.Vector3()), b = body!.footWorld('R', new THREE.Vector3()); return { a, b }; };
    const setWidth = (w: number) => {
      const { a, b } = feetW(), c = body!.hipsWorld(new THREE.Vector3()); const L = leftV(), off = a.clone().add(b).multiplyScalar(0.5).sub(c).dot(fwdV());
      body!.footMoved('L', new THREE.Vector3(c.x, a.y, c.z).addScaledVector(L, w / 2).addScaledVector(fwdV(), off));
      body!.footMoved('R', new THREE.Vector3(c.x, b.y, c.z).addScaledVector(L, -w / 2).addScaledVector(fwdV(), off));
    };
    const setToe = (deg: number) => {
      for (const sd of ['L', 'R'] as const) {
        const foot = body!.poseBones[(sd === 'L' ? 'Left' : 'Right') + 'Foot'], toe = toeOf(sd); if (!foot || !toe) continue;
        const fp2 = foot.getWorldPosition(new THREE.Vector3()), tp2 = toe.getWorldPosition(new THREE.Vector3()), d = tp2.sub(fp2).setY(0).normalize();
        const t = THREE.MathUtils.degToRad(deg) * (sd === 'L' ? 1 : -1), want = fwdV().multiplyScalar(Math.cos(t)).addScaledVector(leftV(), Math.sin(t));
        const ang = Math.atan2(d.z * want.x - d.x * want.z, d.x * want.x + d.z * want.z);
        const q = foot.getWorldQuaternion(new THREE.Quaternion()); body!.boneRotated((sd === 'L' ? 'Left' : 'Right') + 'Foot', new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ang).multiply(q));
      }
    };
    const wr1 = el('div', {}, stBox), widthR = el('input', { type: 'range', min: '0.1', max: '0.9', step: '0.01', value: '0.32' }, wr1), widthV = el('span', { className: 'val', textContent: 'feet apart 0.32 m' }, wr1);
    const wr2 = el('div', {}, stBox), toeR = el('input', { type: 'range', min: '-20', max: '60', step: '1', value: '0' }, wr2), toeV = el('span', { className: 'val', textContent: 'toes out 0° (parallel)' }, wr2);
    wr1.style.cssText = wr2.style.cssText = 'display:flex;align-items:center;gap:6px;margin:4px 0;font-size:12px'; widthR.style.cssText = toeR.style.cssText = 'flex:1;width:auto'; widthV.style.minWidth = toeV.style.minWidth = '110px';
    const applyFeet = () => { setWidth(+widthR.value); setTimeout(() => setToe(+toeR.value), 70); widthV.textContent = 'feet apart ' + (+widthR.value).toFixed(2) + ' m'; toeV.textContent = 'toes out ' + toeR.value + '°' + (+toeR.value === 0 ? ' (parallel)' : ''); };
    widthR.oninput = toeR.oninput = applyFeet;
    const sr = el('div', { className: 'row2' }, stBox);
    for (const [t, w] of [['PARALLEL · SHOULDER WIDTH', 0.32], ['PARALLEL · WIDE', 0.6], ['PARALLEL · NARROW', 0.16]] as const) el('button', { textContent: t, onclick: () => { widthR.value = String(w); toeR.value = '0'; applyFeet(); } }, sr);
    const kr = el('div', { className: 'row2' }, stBox);
    const hipsDy = (dy: number) => { const h = body!.hipsWorld(new THREE.Vector3()); h.y += dy; body!.hipsMoved(h); };
    el('button', { textContent: 'KNEES BEND ▼', onclick: () => hipsDy(-0.05) }, kr);
    el('button', { textContent: 'STAND TALLER ▲', onclick: () => hipsDy(0.05) }, kr);
    el('button', { textContent: 'RESET LEGS', onclick: () => body!.resetLegs() }, kr);
    const spineLean = (rad: number) => { for (const [n, k] of [['Spine', 0.3], ['Spine1', 0.35], ['Spine2', 0.35]] as const) { const b = body!.poseBones[n]; if (!b) continue; const q = b.getWorldQuaternion(new THREE.Quaternion()); body!.boneRotated(n, new THREE.Quaternion().setFromAxisAngle(leftV(), rad * k).multiply(q)); } };
    const lr = el('div', { className: 'row2' }, stBox);
    el('button', { textContent: 'LEAN FORWARD', onclick: () => spineLean(0.08) }, lr);
    el('button', { textContent: 'LEAN BACK', onclick: () => spineLean(-0.08) }, lr);
    el('button', { textContent: 'RESET SPINE', onclick: () => { for (const n of ['Spine', 'Spine1', 'Spine2']) body!.resetBone(n); } }, lr);
    // ---- MULTI-SELECT and MIRROR ----
    type Tgt = { j: Joint; mir: boolean; p0: THREE.Vector3; q0: THREE.Quaternion };
    const PAIR: Record<string, string> = { R: 'L', L: 'R', footR: 'footL', footL: 'footR', RightShoulder: 'LeftShoulder', LeftShoulder: 'RightShoulder', RightLeg: 'LeftLeg', LeftLeg: 'RightLeg' };
    let mirrorOn = false, tg: { j: Joint; mir: boolean }[] = [], gm0 = new THREE.Matrix4(), starts: Tgt[] = [], pairKey = '';
    const mproxy = new THREE.Object3D(); scene.add(mproxy);
    const jointOf = (k: string) => joints.find((x) => x.key === k);
    const readJ = (j: Joint) => { const o = j.obj(); const p = new THREE.Vector3(), q = new THREE.Quaternion(); if (o) { o.getWorldPosition(p); o.getWorldQuaternion(q); } return { p, q }; };
    multiClear = () => { tg = []; multiKeys.clear(); multiInfo = null; pairKey = ''; if (editing === 'multi') { editing = null; gizmo.detach(); } };
    const refreshMulti = () => {
      multiKeys.clear(); for (const t of tg) multiKeys.add(t.j.key);
      if (!tg.length) { multiClear(); showSel(); return; }
      editing = 'multi'; sel.key = ''; selProp = null; highlight();
      const c = new THREE.Vector3(); const prim = tg.filter((t) => !t.mir); for (const t of prim) c.add(readJ(t.j).p); c.divideScalar(prim.length);
      mproxy.position.copy(c); mproxy.quaternion.identity(); mproxy.updateMatrixWorld(true);
      setMode(sel.mode); attach(mproxy);
      multiInfo = () => 'HOLDING: ' + prim.length + ' JOINT' + (prim.length > 1 ? 'S' : '') + (tg.some((t) => t.mir) ? ' + MIRROR' : '') + ' · ' + (sel.mode === 'rotate' ? 'ROTATE' : 'MOVE') + ' · SHIFT-CLICK ADDS · CLICK A HELD DOT: MOVE ↔ ROTATE · ESC LETS GO';
      showSel();
    };
    onDotClick = (j, shift) => {
      if (j.key === 'gun' || j.key === 'pack') return false;
      const held = editing === 'multi' && tg.some((t) => t.j.key === j.key && !t.mir);
      if (shift) {
        const cur = tg.filter((t) => !t.mir).map((t) => t.j.key); const i = cur.indexOf(j.key);
        if (i >= 0) cur.splice(i, 1); else cur.push(j.key);
        if (editing !== 'multi' && sel.key && !cur.includes(sel.key)) cur.unshift(sel.key);
        tg = []; for (const k of cur) { const jj = jointOf(k)!; tg.push({ j: jj, mir: false }); if (mirrorOn && PAIR[k] && !cur.includes(PAIR[k])) tg.push({ j: jointOf(PAIR[k])!, mir: true }); }
        refreshMulti(); return true;
      }
      if (held) { sel.mode = sel.mode === 'rotate' ? 'translate' : 'rotate'; refreshMulti(); return true; }
      if (mirrorOn && PAIR[j.key] && jointOf(PAIR[j.key])) {
        if (pairKey === j.key) sel.mode = sel.mode === 'rotate' ? 'translate' : 'rotate'; else { sel.mode = j.modes[0] === 'rotate' ? 'rotate' : 'translate'; }
        pairKey = j.key; tg = [{ j, mir: false }, { j: jointOf(PAIR[j.key])!, mir: true }]; refreshMulti(); return true;
      }
      return false;
    };
    gizmo.addEventListener('dragging-changed', (e) => {
      if (!e.value || editing !== 'multi') return;
      mproxy.updateMatrixWorld(true); gm0 = mproxy.matrixWorld.clone();
      starts = tg.map((t) => { const r = readJ(t.j); return { ...t, p0: r.p, q0: r.q }; });
    });
    const rootW = () => body!.root.updateMatrixWorld(true), mirrorM = () => { rootW(); const r = body!.root.matrixWorld; return r.clone().multiply(new THREE.Matrix4().makeScale(-1, 1, 1)).multiply(r.clone().invert()); };
    gizmo.addEventListener('objectChange', () => {
      if (editing !== 'multi' || !starts.length) return;
      mproxy.updateMatrixWorld(true);
      const D = mproxy.matrixWorld.clone().multiply(gm0.clone().invert()), M = mirrorM(), Dm = M.clone().multiply(D).multiply(M);
      for (const t of starts) {
        const X = t.mir ? Dm : D, p = t.p0.clone().applyMatrix4(X), dq = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(X)), q = dq.multiply(t.q0.clone());
        const k = t.j.key, rot = sel.mode === 'rotate';
        if (k === 'R' || k === 'L') body!.handMoved(k, p, q);
        else if (k === 'footR' || k === 'footL') { if (rot) body!.boneRotated(k === 'footR' ? 'RightFoot' : 'LeftFoot', q); else body!.footMoved(k === 'footR' ? 'R' : 'L', p); }
        else if (k === 'hips') { if (rot) body!.boneRotated('Hips', q); else body!.hipsMoved(p); }
        else if (rot) body!.boneRotated(k, q);
      }
    });
    const mrow = el('div', { className: 'row2' }, stBox);
    const mirBtn = el('button', { textContent: 'MIRROR L↔R: OFF', title: 'ON: click a hand, foot, shoulder or knee and its other side moves the opposite way', onclick: () => { mirrorOn = !mirrorOn; mirBtn.textContent = 'MIRROR L↔R: ' + (mirrorOn ? 'ON' : 'OFF'); mirBtn.classList.toggle('on', mirrorOn); if (editing === 'multi') letGo(); } }, mrow);
    el('button', { textContent: 'CLEAR SELECTION', onclick: () => letGo() }, mrow);
    el('div', { className: 'hint', textContent: 'MULTI: SHIFT-CLICK several dots on her, then drag the gizmo — they move or rotate together. Click one held dot again for MOVE ↔ ROTATE.' }, stBox);
    // ---- UPPER BODY presets (spine, neck, head, shoulders): each starts from the clip pose, then adds its own twist / lean ----
    const upBox = el('div', { className: 'move' }); upBox.dataset.tab = 'pose'; stBox.after(upBox);
    el('div', { className: 'lbl', textContent: 'UPPER BODY PRESETS' }, upBox);
    el('div', { className: 'hint', textContent: 'Each preset replaces your earlier upper-body edits (not hands or legs). Stack fine-tuning afterwards with the dots.' }, upBox);
    const UPPER = ['Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'RightShoulder', 'LeftShoulder'];
    type Spec = Record<string, [number, number, number]>; // per bone: pitch forward, turn left, lean right (radians)
    const resetUpper = () => { for (const n of UPPER) body!.resetBone(n); };
    const applyUpper = (spec: Spec) => {
      resetUpper();
      setTimeout(() => {
        const up = new THREE.Vector3(0, 1, 0);
        for (const [n, [pi, ya, ro]] of Object.entries(spec)) {
          const b = body!.poseBones[n]; if (!b) continue;
          const q = b.getWorldQuaternion(new THREE.Quaternion());
          const d = new THREE.Quaternion().setFromAxisAngle(fwdV(), ro).multiply(new THREE.Quaternion().setFromAxisAngle(up, ya)).multiply(new THREE.Quaternion().setFromAxisAngle(leftV(), pi));
          body!.boneRotated(n, d.multiply(q));
        }
      }, 90);
    };
    const R = (a: number) => (a * Math.PI) / 180;
    const PRESETS: [string, Spec][] = [
      ['CHEST UP · TALL', { Spine: [R(-3), 0, 0], Spine1: [R(-4), 0, 0], Spine2: [R(-4), 0, 0], Head: [R(2), 0, 0] }],
      ['AIM · LEAN IN', { Spine: [R(5), 0, 0], Spine1: [R(6), 0, 0], Spine2: [R(6), 0, 0], Neck: [R(-4), 0, 0], Head: [R(-6), 0, 0] }],
      ['TUCKED · HUNCHED', { Spine: [R(10), 0, 0], Spine1: [R(14), 0, 0], Spine2: [R(14), 0, 0], Neck: [R(6), 0, 0], Head: [R(4), 0, 0], RightShoulder: [0, 0, R(6)], LeftShoulder: [0, 0, R(-6)] }],
      ['TWIST OPEN · LEFT', { Spine: [0, R(10), 0], Spine1: [0, R(14), 0], Spine2: [0, R(14), 0], Neck: [0, R(-6), 0], Head: [0, R(-10), 0] }],
      ['TWIST OPEN · RIGHT', { Spine: [0, R(-10), 0], Spine1: [0, R(-14), 0], Spine2: [0, R(-14), 0], Neck: [0, R(6), 0], Head: [0, R(10), 0] }],
      ['PEEK · LEAN LEFT', { Spine: [0, 0, R(-8)], Spine1: [0, 0, R(-10)], Spine2: [0, 0, R(-10)], Neck: [0, 0, R(8)], Head: [0, 0, R(10)] }],
      ['PEEK · LEAN RIGHT', { Spine: [0, 0, R(8)], Spine1: [0, 0, R(10)], Spine2: [0, 0, R(10)], Neck: [0, 0, R(-8)], Head: [0, 0, R(-10)] }],
      ['LOOK LEFT', { Neck: [0, R(20), 0], Head: [0, R(25), 0] }],
      ['LOOK RIGHT', { Neck: [0, R(-20), 0], Head: [0, R(-25), 0] }],
      ['CHIN DOWN', { Neck: [R(10), 0, 0], Head: [R(14), 0, 0] }],
      ['CHIN UP', { Neck: [R(-8), 0, 0], Head: [R(-12), 0, 0] }],
      ['SHOULDERS BACK', { RightShoulder: [0, R(-8), 0], LeftShoulder: [0, R(8), 0] }],
    ];
    const ug = el('div', { className: 'row2' }, upBox);
    for (const [t, sp] of PRESETS) el('button', { textContent: t, onclick: () => applyUpper(sp) }, ug);
    const ur = el('div', { className: 'row2' }, upBox);
    el('button', { textContent: 'RESET UPPER BODY', className: 'on', title: 'spine, neck, head and shoulders back to the clip pose', onclick: resetUpper }, ur);
    el('button', { textContent: 'RESET EVERYTHING', title: 'every joint edit, legs and hands back to the clip', onclick: () => { body!.resetBone(null); body!.resetLegs(); } }, ur);
    // ================= EASY: two poses, one save, one watch =================
    const E = (t: string, props: Record<string, unknown> = {}, parent?: HTMLElement) => { const e = el(t, props, parent); if (!parent) e.dataset.tab = 'easy'; return e; };
    E('div', { className: 'hint', textContent: 'SET HER TWO POSES. Pick one, pose her, SAVE. The game blends between them for you.' });
    const bunkerBox = E('div', { className: 'bunkerBox' });
    const stepRow = E('div', { className: 'row2' });
    type Step = 'tucked' | 'aim' | 'head';
    let step: Step = 'tucked';
    let stn: PeekStance = 'stand';
    let bsel: Bunker | null = null; // a bunker picked: poses are for that bunker alone
    // the four ways to peek (standing, crouched, prone, tip-toe); left is these mirrored automatically
    const stnRow = E('div', { className: 'row2' });
    const stnBtn = {} as Record<PeekStance, HTMLButtonElement>;
    for (const k of STANCES) stnBtn[k] = el('button', { textContent: STANCE_LABEL[k], onclick: () => { stn = k; goStep(step); } }, stnRow);
    const stepBtn: Record<Step, HTMLButtonElement> = {
      tucked: el('button', { textContent: '① TUCKED IN BUNKER', onclick: () => goStep('tucked') }, stepRow),
      aim: el('button', { textContent: '② PEEKING OUT', onclick: () => goStep('aim') }, stepRow),
      head: el('button', { textContent: '③ HEAD ONLY PEEK (INTEL / BAIT)', onclick: () => goStep('head') }, stepRow),
    };
    const stepHint = E('div', { className: 'hint' });
    const genericClip = (st: Step) => (stn === 'stand' && st !== 'head' ? moves[st].clip : STANCE_CLIPS[stn][st === 'aim' ? 'peek' : st]);
    const slotClip = (st: Step) => (bsel ? peekClipName(bsel, stn, st === 'aim' ? 'peek' : st) : null);
    const stepClip = (st: Step) => slotClip(st) ?? genericClip(st);
    const stepSpeed = (st: Step) => (stn === 'stand' && st !== 'head' ? moves[st].speed : 1);
    function goStep(st: Step) {
      step = st; testTok++; sb(false); letGo(); body!.raise = false;
      ensureSlot(st); showBunker();
      body!.play(stepClip(st), 0, stepSpeed(st)); setPaused(true); body!.seek(body!.trimOf(stepClip(st))[0]);
      showPoses = false; showBtn.textContent = 'SHOW POSES: OFF'; showBtn.classList.remove('on');
      if (bsel) { const mid = bsel.hz + 0.65; orbit.target.set(0, 0.8, mid); camera.position.set(6.6, 2.1, mid + 2.1); } else { orbit.target.set(0, 0.95, 0); camera.position.set(0, 1.35, 3.4); }
      orbit.update();
      for (const k of ['tucked', 'aim', 'head'] as const) stepBtn[k].classList.toggle('on', k === st);
      for (const k of STANCES) stnBtn[k].classList.toggle('on', k === stn);
      refreshStep();
    }
    function refreshStep() {
      paintBunkers();
      const c = stepClip(step).replace(/~M$/, ''), has = !!body!.poses.clips[c]?.hold;
      stepHint.textContent = (bsel ? bName(bsel) + ' · ' : 'GENERAL POSES (every bunker without its own) · ') + STANCE_LABEL[stn] + ' · ' + (step === 'tucked' ? 'TUCKED: hunkered behind the bunker, marker in. ' : step === 'aim' ? 'PEEKING: leaned out, aiming. ' : 'HEAD ONLY: just the head (and a shoulder) out, body hidden, no shooting. ') + (stn === 'stand' ? '' : 'Feet go as wide as the bunker face allows in the game. ') + 'Clip: ' + nice(c) + (has ? ' · YOUR POSE IS SAVED' : ' · no pose saved yet (plain clip)') + '\nMove her with the dots (click a dot; click again = move/rotate). Shift-click picks several. The helpers below do whole-body things.';
      stepHint.style.whiteSpace = 'pre-line';
    }
    const saveRow = E('div', { className: 'row2' });
    const doSave = (btn?: HTMLButtonElement) => {
      const c = body!.holdCurrent((bsel ? bName(bsel).split(' · ')[0] + ' ' : '') + STANCE_LABEL[stn] + ' ' + (step === 'head' ? 'HEAD PEEK' : BOT_STATES[step].label.replace(/ \(.*/, '')) + ' pose'); body!.gripSet.clips[body!.currentClip()] = body!.gripData(); // arms: marker and hands for this clip
      savePoses(body!.poses); saveGripSet(body!.gripSet); saveEverything(); refreshStep(); if (btn) flash(btn, 'SAVED ' + nice(c).slice(0, 12));
    };
    const saveBtn = el('button', { textContent: 'SAVE THIS POSE', className: 'on', onclick: (e: MouseEvent) => doSave(e.target as HTMLButtonElement) }, saveRow);
    void saveBtn;
    el('button', { textContent: 'CLEAR THIS POSE', title: 'go back to the plain animation clip', onclick: () => { body!.clearHold(stepClip(step)); body!.resetBone(null); body!.resetLegs(); savePoses(body!.poses); refreshStep(); markSaved(); } }, saveRow);
    const watch = E('div', { className: 'row2' });
    el('button', { textContent: '▶ WATCH TUCKED ⇄ PEEKING', className: 'on', title: 'she goes tucked → peeking → tucked using your two poses and the blends from TRANSITIONS', onclick: () => {
      const tok = ++testTok; sb(false); letGo(); setPaused(false);
      const run = (a: Step, b: Step) => {
        if (tok !== testTok) return;
        body!.raise = false; body!.play(stepClip(a), 0.2, stepSpeed(a));
        setTimeout(() => { if (tok !== testTok) return; body!.play(stepClip(b), fadeFor(a === 'head' ? 'aim' : a, b === 'head' ? 'aim' : b), stepSpeed(b)); setTimeout(() => run(b, a), 1700); }, 1500);
      };
      run('tucked', step === 'head' ? 'head' : 'aim');
    } }, watch);
    el('button', { textContent: '■ STOP / EDIT', onclick: () => goStep(step) }, watch);
    el('button', { textContent: '🧍 ATHLETIC STANCE', title: 'standing rifle pose facing front, a clean start', onclick: stance }, watch);
    // the whole-body helpers live here too
    for (const b of [stBox, upBox]) { b.dataset.tab = 'easy'; list.append(b); }
    // edits mark the pose as unsaved
    gizmo.addEventListener('objectChange', () => { if (showTab === 'easy') { saveSt.className = 'dirty'; saveSt.textContent = '● UNSAVED POSE — press SAVE THIS POSE'; } });
    // ================= PER-BUNKER PEEKS: pose every stance x step for each bunker, and step through them =================
    const fieldBunkers = BUNKERS.filter((b) => !b.practice).sort((a, b) => b.z - a.z || a.x - b.x);
    const bName = (b: Bunker) => {
      const same = fieldBunkers.filter((o) => o.kind === b.kind && Math.sign(o.z) === Math.sign(b.z)), side = b.z > 0.5 ? 'A' : b.z < -0.5 ? 'B' : 'MID';
      return `${b.kind.toUpperCase()} ${side}${same.length > 1 ? same.indexOf(b) + 1 : ''} · x${b.x.toFixed(1)} z${b.z.toFixed(1)} · ${b.h.toFixed(2)}m`;
    };
    const STEPS: Step[] = ['tucked', 'aim', 'head'], STEP_LBL: Record<Step, string> = { tucked: 'TUCKED', aim: 'PEEK', head: 'HEAD' };
    type Slot = { b: Bunker; st: PeekStance; step: Step };
    /** the stances the bot can really show on a bunker (tip-toe on a low one is just standing, so it's a stand slot) */
    const slotsOf = (b: Bunker): Slot[] => {
      const seen = new Set<PeekStance>(); for (const [x] of stanceOptions(b.h)) seen.add(x === 'tiptoe' && b.h < 1.3 ? 'stand' : x);
      return STANCES.filter((x) => seen.has(x)).flatMap((st) => STEPS.map((step) => ({ b, st, step })));
    };
    const ALL = fieldBunkers.flatMap(slotsOf);
    const nameOf = (sl: Slot) => peekClipName(sl.b, sl.st, sl.step === 'aim' ? 'peek' : sl.step);
    const posed = (sl: Slot) => !!body!.poses.clips[nameOf(sl)]?.hold;
    const curIdx = () => ALL.findIndex((x) => x.b === bsel && x.st === stn && x.step === step);
    /** make this slot's own copy of the clip the first time it's opened */
    function makeAlias(nm: string, src: string) {
      if (body!.hasClip(nm)) return;
      body!.aliasClip(nm, src); const t = loadPeekAliases(); t[nm] = src; savePeekAliases(t);
    }
    function ensureSlot(st: Step) { const nm = slotClip(st); if (nm) makeAlias(nm, genericClip(st).replace(/~M$/, '')); }
    // a see-through stand-in for the bunker, where it is next to her in the game (she's behind it, at the edge she peeks from)
    const standIn = new THREE.Group(); scene.add(standIn);
    function showBunker() {
      standIn.clear(); standIn.visible = !!bsel; if (!bsel) return;
      const b = bsel, m = new THREE.Mesh(bunkerGeometry({ ...b, x: 0, z: 0 }), new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, opacity: 0.38, depthWrite: false, roughness: 0.6 }));
      const off = step === 'tucked' ? 0 : (b.hx - 0.05) * (step === 'head' ? 0.45 : 1);
      m.position.set(off, 0, b.hz + 0.45);
      standIn.add(m);
      // which way is which: she faces the enemy, the bunker is between them. A red arrow points out the enemy side, a green one the friendly side
      const label = (t: string, col: string) => { const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64; const c = cv.getContext('2d')!; c.font = 'bold 34px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineWidth = 6; c.strokeStyle = '#000'; c.strokeText(t, 128, 32); c.fillStyle = col; c.fillText(t, 128, 32); const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), depthTest: false, transparent: true })); sp.scale.set(0.9, 0.225, 1); sp.renderOrder = 10; return sp; };
      const farZ = b.hz * 2 + 0.45, h0 = Math.min(0.5, b.h * 0.5);
      const en = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(off, h0, farZ + 0.05), 0.9, 0xff4655, 0.28, 0.2); standIn.add(en);
      const enL = label('ENEMY SIDE', '#ff6b78'); enL.position.set(off, h0 + 0.22, farZ + 1.15); standIn.add(enL);
      const fr = new THREE.ArrowHelper(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, h0, -0.35), 0.8, 0x3cff96, 0.28, 0.2); standIn.add(fr);
      const frL = label('FRIENDLY SIDE', '#6dff9a'); frL.position.set(0, h0 + 0.22, -1.35); standIn.add(frL);
      const top = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.004), new THREE.MeshBasicMaterial({ color: 0xffd23a, side: THREE.DoubleSide })); // a gold line at the bunker's top height beside her
      top.position.set(0.5, b.h, 0); standIn.add(top);
    }
    const bsRow1 = el('div', { className: 'row2' }, bunkerBox);
    const bsSel = el('select', {}, bsRow1) as HTMLSelectElement; bsSel.style.cssText = 'flex:1;min-width:0';
    el('option', { value: '-1', textContent: '— GENERAL (any bunker without its own) —' }, bsSel);
    fieldBunkers.forEach((b, i) => el('option', { value: String(i), textContent: bName(b) }, bsSel));
    const bsProg = el('div', { className: 'hint' }, bunkerBox);
    const grid = el('div', {}, bunkerBox); grid.style.cssText = 'display:grid;grid-template-columns:70px repeat(3,1fr);gap:3px;margin:4px 0';
    function paintBunkers() {
      bsSel.value = bsel ? String(fieldBunkers.indexOf(bsel)) : '-1';
      const done = ALL.filter(posed).length, mine = bsel ? slotsOf(bsel) : [], mineDone = mine.filter(posed).length;
      bsProg.textContent = `EVERY BUNKER, ALL ITS PEEKS: ${done} of ${ALL.length} posed` + (bsel ? ` · this bunker ${mineDone} of ${mine.length}` : '') + '\nPick a bunker, then work through its stances. Left-side peeks are these mirrored. Slots without a pose use the general pose.';
      bsProg.style.whiteSpace = 'pre-line';
      grid.replaceChildren();
      if (!bsel) return;
      for (const st of STANCES) {
        const row = mine.filter((x) => x.st === st); if (!row.length) continue;
        el('div', { textContent: STANCE_LABEL[st] }, grid).style.cssText = 'font-size:10px;align-self:center;opacity:.8';
        for (const sl of row) { const bt = el('button', { textContent: STEP_LBL[sl.step] + (posed(sl) ? ' ●' : ' ○'), onclick: () => go(sl) }, grid); bt.style.cssText = 'padding:3px 2px;font-size:11px'; if (sl.st === stn && sl.step === step) bt.classList.add('on'); if (posed(sl)) bt.style.color = '#6dff9a'; }
      }
    }
    function go(sl: Slot) { bsel = sl.b; stn = sl.st; goStep(sl.step); }
    const nextSlot = (d: number) => { const i = curIdx(); go(ALL[(i < 0 ? (d > 0 ? 0 : ALL.length - 1) : (i + d + ALL.length) % ALL.length)]); };
    const nextBunker = (d: number) => { const i = bsel ? fieldBunkers.indexOf(bsel) : -1, b = fieldBunkers[(i < 0 ? (d > 0 ? 0 : fieldBunkers.length - 1) : (i + d + fieldBunkers.length) % fieldBunkers.length)]; go(slotsOf(b)[0]); };
    const nextUnposed = (btn?: HTMLButtonElement) => { const i = curIdx(); for (let k = 1; k <= ALL.length; k++) { const sl = ALL[((i < 0 ? -1 : i) + k) % ALL.length]; if (!posed(sl)) { go(sl); return; } } if (btn) flash(btn, 'ALL POSED ✓'); };
    bsSel.onchange = () => { const v = +bsSel.value; if (v < 0) { bsel = null; goStep(step); } else go(slotsOf(fieldBunkers[v])[0]); };
    const bsRow2 = el('div', { className: 'row2' }, bunkerBox);
    el('button', { textContent: '⏮ BUNKER', title: 'previous bunker', onclick: () => nextBunker(-1) }, bsRow2);
    el('button', { textContent: '◀ SLOT  ( , )', onclick: () => nextSlot(-1) }, bsRow2);
    el('button', { textContent: 'SLOT ▶  ( . )', onclick: () => nextSlot(1) }, bsRow2);
    el('button', { textContent: 'BUNKER ⏭', title: 'next bunker', onclick: () => nextBunker(1) }, bsRow2);
    const bsRow3 = el('div', { className: 'row2' }, bunkerBox);
    el('button', { textContent: 'SAVE & NEXT UNPOSED  ( N )', className: 'on', title: 'saves this pose, then jumps to the next peek (any bunker) that has none', onclick: (e: MouseEvent) => { doSave(); nextUnposed(e.target as HTMLButtonElement); } }, bsRow3);
    const bsRow4 = el('div', { className: 'row2' }, bunkerBox);
    el('button', { textContent: 'START FROM GENERAL POSE', title: 'copy the general pose for this stance into this slot, then adjust it', onclick: (e: MouseEvent) => {
      if (!bsel) return; const nm = slotClip(step)!, g0 = genericClip(step).replace(/~M$/, '');
      const ok = body!.copyPose(g0, nm); goStep(step); flash(e.target as HTMLButtonElement, ok ? 'COPIED' : 'NO GENERAL POSE');
    } }, bsRow4);
    el('button', { textContent: 'COPY BUNKER → OTHER SIDE', title: 'the same bunker on the opposite half of the field gets copies of all of this bunker\'s saved peeks', onclick: (e: MouseEvent) => {
      if (!bsel) return; const o = fieldBunkers.find((q) => q !== bsel && q.kind === bsel!.kind && Math.abs(q.x - bsel!.x) < 0.05 && Math.abs(q.z + bsel!.z) < 0.05);
      if (!o) { flash(e.target as HTMLButtonElement, 'NO TWIN BUNKER'); return; }
      let n = 0; for (const sl of slotsOf(bsel)) {
        if (!posed(sl)) continue; const from = nameOf(sl), to = nameOf({ ...sl, b: o }), src = (loadPeekAliases()[from] ?? genericClip(sl.step).replace(/~M$/, ''));
        makeAlias(to, src); if (body!.copyPose(from, to)) n++;
      }
      savePoses(body!.poses); saveGripSet(body!.gripSet); saveEverything(); paintBunkers(); flash(e.target as HTMLButtonElement, `COPIED ${n} TO ${bName(o).split(' · ')[0]}`);
    } }, bsRow4);
    addEventListener('keydown', (e) => {
      const t = (e.target as HTMLElement).tagName; if (t === 'INPUT' || t === 'SELECT' || e.ctrlKey || e.metaKey || e.altKey || showTab !== 'easy' || sbOn) return;
      if (e.key === ',') nextSlot(-1); else if (e.key === '.') nextSlot(1); else if (e.key.toLowerCase() === 'n') nextUnposed();
    });
    goStep('tucked');
    openTab(showTab);
  }
  body.play(moves.aim.clip, 0, moves.aim.speed);
  setupWorkspace();

  (window as unknown as { __an: unknown }).__an = { play: (n: string) => body!.play(n), clips, camera, orbit, body, gizmo, kit: (k: Partial<Kit>) => { kit = { ...kit, ...k }; applyKit(g.scene, kit); } };
  (window as unknown as { __kit: unknown }).__kit = (k: Partial<Kit>) => { kit = { ...kit, ...k }; applyKit(g.scene, kit); };
});

function flash(b: HTMLButtonElement, t: string) { const o = b.textContent; b.textContent = t; setTimeout(() => (b.textContent = o), 1100); }
const clock = new THREE.Clock(); let realDt = 0;
renderer.setAnimationLoop(() => { const dt = clock.getDelta(); realDt = dt; (window as unknown as { __trav?: (d: number) => void }).__trav?.(paused ? 0 : dt); if (body) body.trimHold = !paused; body?.update(paused ? 0 : dt, 0, 0); (window as unknown as { __afterUpdate?: () => void }).__afterUpdate?.(); renderer.render(scene, camera); });
