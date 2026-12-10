import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/barlow-condensed/800.css';
import '@fontsource/barlow-condensed/900-italic.css';
import '@fontsource/barlow/400.css';
import { setVelocity, loadVelocity } from './paint';
import { startZoneCentre, START_ZONE } from './world';
import { VENUE, planPath, exitGate } from '../shared/field';
import { DepthOfField } from './dof';
import { Music } from './music';
import { WRAPS, MODELS, loadBotModel, BOT_MODEL_KEY, type WrapId, type ModelId } from './kits';
import { Replay } from './replay';
import { TuckAids, AIDS, saveAids, type AidId } from './tuckaids';
import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/barlow-condensed/800.css';
import '@fontsource/barlow/500.css';
import * as THREE from 'three';
import { loadKit, saveKit, otherTeam, TEAMS, DESIGNS, PANTS_DESIGNS, COMBOS, type TeamId, type DesignId, type PantsDesignId } from './kits';
import { buildWorld, bunkerImpact, ARENAS, type ArenaId } from './world';
import { Input } from './input';
import { Paint, BALL, MuzzlePuffs, solveLaunch, segmentVsCapsule, gearTest, type GearPart } from './paint';
import { PeekBot } from './bot';
import { Viewmodel, DEFAULT_TUNE, type VMTune } from './viewmodel';
import { LITE_KEY } from './armswap';
import { newPlayer, stepPlayer, eyePosition, type PlayerInput } from '../shared/player';
import { DIFFICULTY, ROLES, saveDifficulty, type Difficulty } from './bot';
import { FIELD } from '../shared/field';
import { BUNKERS } from '../shared/field';
import { mountSpot, FACE_GAP } from '../shared/cover';
import { loadCoverCfg, faceDist } from './gunposes';
import { Sfx } from './sfx';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
// the browser can drop the graphics context when memory runs short (iPhones): keep the previous, lighter arms on this device and start over once
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  try { if (!localStorage.getItem(LITE_KEY)) { localStorage.setItem(LITE_KEY, '1'); setTimeout(() => location.reload(), 500); } } catch { /* storage unavailable */ }
});
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; // hard flood-light shadows
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
renderer.autoClear = false;

const FOV = 62; // vertical; ~90° horizontal on a phone in landscape
const ARENA_KEY = 'pxb.arena';
let arena: ArenaId = 'warehouse';
try { const a = localStorage.getItem(ARENA_KEY); if (a && a in ARENAS) arena = a as ArenaId; } catch { /* storage unavailable */ }
const PARTY_KEY = 'pxb.party.v1';
let party = true; try { party = localStorage.getItem(PARTY_KEY) !== 'off'; } catch { /* storage unavailable */ }
const world = buildWorld(renderer, arena, party);
setVelocity(loadVelocity());
let kit = loadKit();
const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 200);
world.scene.add(camera);
const vm = new Viewmodel(FOV, 1);
vm.eye = camera; vm.solids = world.solids; // the bunkers are solid for the marker and hands too
vm.load('models/viewmodel.glb').catch((e) => console.error('viewmodel', e));

const input = new Input(canvas);
const paint = new Paint(world.scene, [...world.solids, world.ground]);
const dof = new DepthOfField(renderer);
const music = new Music();
/** focus effects: how strong, and when they come on (settings) */
const FOCUS_KEY = 'pxb.focus.v1';
type FocusSet = { dofAmt: number; dofBand: number; dofWhen: 'out' | 'peek' | 'cover' | 'off'; tunAmt: number; tunWhen: 'fight' | 'peek' | 'always-fight' | 'off'; fightWin: number };
const focusSet: FocusSet = { dofAmt: 1, dofBand: 0.22, dofWhen: 'out', tunAmt: 7, tunWhen: 'fight', fightWin: 1.2 };
try { Object.assign(focusSet, JSON.parse(localStorage.getItem(FOCUS_KEY) || '{}')); } catch { /* ignore */ }
const saveFocus = () => { try { localStorage.setItem(FOCUS_KEY, JSON.stringify(focusSet)); } catch { /* ignore */ } };
const aids = new TuckAids(world.scene, world.solids);
const threat: THREE.Vector3[] = [];
let settleU: number | undefined, sinceFire = 99;
const replay = new Replay(world.scene, kit);
let saveNext = false;
replay.onDone = () => {
  document.body.classList.remove('replaying', 'recording');
  if (saveNext) { saveNext = false; saveReplay(); return; } // SAVE pressed while watching: play it again, recording
  if (rec) { const r = rec; rec = null; r.stop(); setTag('REPLAY', 'TAP TO SKIP'); }
  showRoundOver();
};
const skipReplay = () => { if (replay.playing) { if (rec) recCancel = true; replay.stop(); } };
// ---- save a replay: play it again while recording the view (and the music), then download it ----
let rec: MediaRecorder | null = null, recChunks: Blob[] = [], recCancel = false;
const saveBtn = document.getElementById('roSave') as HTMLButtonElement;
const setTag = (a: string, b: string) => { const t = document.getElementById('replayTag'); if (t) t.innerHTML = a + '<small>' + b + '</small>'; };
function saveReplay() {
  if (typeof MediaRecorder === 'undefined' || !replay.canPlay) { saveBtn.textContent = 'CAN\'T SAVE HERE'; return; }
  if (replay.playing) { if (!rec) { saveNext = true; replay.stop(); } return; }
  const stream = canvas.captureStream(30);
  const track = music.captureTrack(); if (track) stream.addTrack(track);
  const types = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  const mime = types.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
  const r = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 8_000_000 } : undefined);
  recChunks = []; recCancel = false;
  r.ondataavailable = (e) => { if (e.data.size) recChunks.push(e.data); };
  r.onstop = () => {
    stream.getVideoTracks().forEach((t) => t.stop());
    if (recCancel) { saveBtn.textContent = '⬇ SAVE REPLAY'; return; }
    const type = r.mimeType || mime || 'video/webm', ext = /mp4/.test(type) ? 'mp4' : 'webm';
    const d = new Date(), pad = (n: number) => String(n).padStart(2, '0');
    const name = `PXB Duel replay ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.${ext}`;
    const file = new File(recChunks, name, { type });
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.append(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    saveBtn.textContent = 'SAVED ✓';
  };
  roEl.style.display = 'none';
  document.body.classList.add('replaying', 'recording'); setTag('SAVING REPLAY', 'TAP TO CANCEL');
  dof.amount = 0; dof.tunnel = 0; music.duck(false);
  rec = r; r.start(250); replay.start();
}
saveBtn.addEventListener('click', (e) => { e.stopPropagation(); saveReplay(); });
saveBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
{ const b = document.getElementById('rpSave')!; b.addEventListener('click', (e) => { e.stopPropagation(); saveReplay(); }); b.addEventListener('pointerdown', (e) => e.stopPropagation()); }
addEventListener('pointerdown', skipReplay); addEventListener('keydown', skipReplay);
/** balls in the hopper: a full 200 each round */
const HOPPER_CAP = 200;
let hopper = HOPPER_CAP;
const hopEl = document.getElementById('hopper')!, hopFill = document.getElementById('hopFill')!, hopN = document.getElementById('hopN')!;
function showHopper() {
  hopFill.style.height = (100 * hopper / HOPPER_CAP).toFixed(1) + '%';
  hopN.textContent = String(hopper);
  hopEl.classList.toggle('low', hopper > 0 && hopper <= HOPPER_CAP * 0.2); hopEl.classList.toggle('empty', hopper === 0);
}
let lastWon = false, heldLean = 0, heldPop = 0, heldMoveX = 0, heldMoveY = 0;
/** walking off after being hit: the way to the gate at your end, round bunkers and her */
let youOut: { x: number; z: number }[] | null = null;
/** which clip your stand-in body plays in the replay: matches what you're doing in first person */
let lastPos = { x: 0, z: 0 };
function yourClip(dt: number) {
  const m = bot.moves;
  const mir = (c: { clip: string; speed: number }) => (player.gunHand === 'L' ? { clip: c.clip.endsWith('~M') ? c.clip.slice(0, -2) : c.clip + '~M', speed: c.speed } : c);
  const vx = (player.x - lastPos.x) / Math.max(1e-3, dt), vz = (player.z - lastPos.z) / Math.max(1e-3, dt);
  lastPos = { x: player.x, z: player.z };
  if (youOut !== null) return m.out;
  const low = player.eyeH < 1.25; // kneeling / tucked behind something low
  if (player.slide > 0) return { clip: 'm_hip_slide', speed: 1 };
  if (player.mode === 'run' || player.sprinting) return m.run;
  if (player.mode === 'cover') {
    if (player.rise > 0.5) return mir({ clip: 'idle_aiming', speed: 1 }); // up over the top
    const out = player.peekSide !== 0 && !player.looking;
    if (low) return out ? mir({ clip: 'idle_crouching_aiming', speed: 1 }) : mir({ clip: 'idle_crouching', speed: 1 });
    return out ? mir(m.aim) : mir(m.tucked);
  }
  // free: moving or standing, kneeling or not, in the direction you're actually going
  const sp = Math.hypot(vx, vz);
  if (sp > 0.4) {
    const fx = -Math.sin(player.yaw), fz = -Math.cos(player.yaw), rx = Math.cos(player.yaw), rz = -Math.sin(player.yaw);
    const f = vx * fx + vz * fz, r = vx * rx + vz * rz;
    const dir = Math.abs(f) >= Math.abs(r) ? (f >= 0 ? 'forward' : 'backward') : r > 0 ? 'right' : 'left';
    if (low || player.stance === 'kneel') return { clip: 'walk_crouching_' + (dir === 'backward' ? 'forward' : dir), speed: 1 };
    return { clip: (sp > 2.5 ? 'run_' : 'walk_') + dir, speed: 1 };
  }
  return mir({ clip: low || player.stance === 'kneel' ? 'idle_crouching_aiming' : 'idle_aiming', speed: 1 });
}
paint.weather(world.solids, world.ground); // old dried paint so the field looks played on
// practice bot tucks behind the far temple nearest the middle
// both players start tucked behind the middle of their home brick, inside the field
const brickFor = (side: 1 | -1) => BUNKERS.filter((b) => b.kind === 'brick').reduce((a, b) => (Math.abs(b.z - FIELD.startZ * side) < Math.abs(a.z - FIELD.startZ * side) ? b : a));
const spawnZ = (side: 1 | -1) => { const b = brickFor(side); return b.z + side * (b.hz + 0.55); };
const bot = new PeekBot(world.scene, 0, spawnZ(-1));
const BOT_WRAP_KEY = 'pxb.botwrap.v1';
let botWrap: WrapId = 'splatter'; try { const w = localStorage.getItem(BOT_WRAP_KEY); if (w && w in WRAPS) botWrap = w as WrapId; } catch { /* ignore */ }
if (!kit.wrap) kit = { ...kit, wrap: 'blossom' };
bot.kit = { team: otherTeam(kit.team), design: 'chevron', number: (kit.number + 11) % 100, pants: 'bolt', combo: 0, wrap: botWrap };
paint.targets.push(bot);
bot.onGearBounce = hopperTock;
queueMicrotask(() => { bot.avoidWalk = () => [{ x: player.x, z: player.z, r: 0.9 }]; bot.paintClock = () => replay.clock; replay.botStains = (t) => bot.stainsUpTo(t); });
/** a ball skipping off a hopper (yours or hers): its own sound, louder the closer it is; nothing if a bunker was in the way */
const tockRay = new THREE.Raycaster(); let lastTock = 0;
function hopperTock(from: THREE.Vector3, at: THREE.Vector3) {
  const d = at.clone().sub(from), len = d.length(); if (len > 1e-4) { tockRay.set(from, d.normalize()); tockRay.far = len; if (tockRay.intersectObjects(world.solids, false).length) return; }
  const now = performance.now(); if (now - lastTock < 70) return; lastTock = now;
  sfx.hopper(1 - Math.min(1, at.distanceTo(camera.position) / 12));
}
/** what the last ball that hit you landed on */
let youPart: 'body' | GearPart = 'body';
// you: the bot's paint can hit you (legs at your feet, torso and head follow your eye when you lean)
let taken = 0;
paint.targets.push({
  team: 0,
  testSegment(a, b, r) {
    // your body as it actually is: legs where your feet are, torso tilting from your hips to your head when you
    // lean or peek (it doesn't all come out with your head), head round your eyes
    const [ex, ey, ez] = eyePosition(player);
    const hip = Math.min(0.9, Math.max(0.35, ey - 0.5));
    const caps: [THREE.Vector3, THREE.Vector3, number][] = [
      [new THREE.Vector3(player.x, 0.08, player.z), new THREE.Vector3(player.x, hip, player.z), 0.17],
      [new THREE.Vector3(player.x, hip, player.z), new THREE.Vector3(ex, ey - 0.22, ez), 0.18],
      // head: the top of it is about 10 cm above your eyes (it used to reach 23 cm up, so paint skimming over the top of your bunker hit you)
      [new THREE.Vector3(ex, ey - 0.1, ez), new THREE.Vector3(ex, ey - 0.01, ez), 0.1],
    ];
    let best: number | null = null;
    for (const [p0, p1, cr] of caps) { const t = segmentVsCapsule(a, b, r, p0, p1, cr); if (t !== null && (best === null || t < best)) best = t; }
    // your marker and hopper, held out in front of you where you're looking
    const fwd = new THREE.Vector3(-Math.sin(player.yaw) * Math.cos(player.pitch), Math.sin(player.pitch), -Math.cos(player.yaw) * Math.cos(player.pitch));
    const right = new THREE.Vector3(Math.cos(player.yaw), 0, -Math.sin(player.yaw)), up = new THREE.Vector3().crossVectors(right, fwd);
    const o = new THREE.Vector3(ex, ey, ez).addScaledVector(right, 0.1).addScaledVector(up, -0.52).addScaledVector(fwd, 0.4);
    const frame = new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(up, fwd), up, fwd).setPosition(o);
    let g = gearTest(a, b, r, frame);
    if (g && g.part === 'hopperBounce') { hopperTock(a, a.clone().lerp(b, g.t)); g = null; } // skipped off your hopper: a sound, not a hit
    youPart = g && (best === null || g.t < best) ? g.part : 'body';
    if (g && (best === null || g.t < best)) best = g.t;
    return best;
  },
  onHit(p, _owner, dir, color) {
    if (youPart === 'hopperBreak') { youPart = 'body'; if (round === 'live' || round === 'idle') goggleSpray(color); return; } // broke on your hopper's edge: not an out
    const onGear = youPart === 'marker'; youPart = 'body'; // on your marker: out, no stain on you
    // paint on you (shows on your stand-in in the replay), bonus balls included
    if (!onGear && p && dir && color && started) replay.youHit(p, new THREE.Vector3(player.x, 0, player.z), player.yaw, dir, color);
    if (round !== 'live' || pendingEnd) return; // bonus balls mark you, they don't count again
    taken++; $('taken').textContent = String(taken); sfx.hit(); endRound(false);
    // out: leave cover, hand up, walk to the nearest sideline
    { const g = exitGate(player.x, player.z), b = bot.group.position; youOut = planPath(player.x, player.z, g.x, g.z, [{ x: b.x, z: b.z, r: 0.9 }]); }
    player.mode = 'free'; player.spot = null; player.lateral = 0; player.head = 0; player.rise = 0; player.peekLock = 0; player.lean = 0;
    const h = $('hurt'); h.style.transition = 'none'; h.style.opacity = '1'; requestAnimationFrame(() => { h.style.transition = 'opacity .5s'; h.style.opacity = '0'; });
  },
});
// difficulty: start screen and settings
const setDiff = (d: Difficulty) => {
  bot.difficulty = d; saveDifficulty(d);
  $('diffLbl').textContent = `${DIFFICULTY[d].label} · ${ROLES[bot.role].label}`;
  document.querySelectorAll<HTMLButtonElement>('.diff').forEach((b) => b.classList.toggle('on', b.dataset.d === d));
};
document.querySelectorAll<HTMLButtonElement>('.diff').forEach((b) => b.addEventListener('click', () => setDiff(b.dataset.d as Difficulty)));
queueMicrotask(() => setDiff(bot.difficulty)); // after the HUD helpers below are defined
// her role is rolled when a round resets: refresh the label then, not in between
const roleLbl = () => { $('diffLbl').textContent = `${DIFFICULTY[bot.difficulty].label} · ${ROLES[bot.role].label}`; };
// Bot Setup saved something (in another tab): apply it to the bot now
addEventListener('storage', (e) => { if (e.key && e.key.startsWith('pxb.bot')) bot.reloadSetup(); });
const sfx = new Sfx();
const puffs = new MuzzlePuffs(world.scene);


// player starts on the far (downfield) side of the home brick, facing the opponent
const spawnPlayer = () => { const p = newPlayer(1); const b = brickFor(1); p.x = 0; p.z = b.z - (b.hz + 0.55); return p; };
let player = spawnPlayer();
let shots = 0, cooldown = 0, started = false;
const $ = (id: string) => document.getElementById(id)!;
const hitsEl = $('hits'), accEl = $('acc'), accBar = $('accBar'), fpsEl = $('fps'), stanceTxt = $('stanceTxt'), feedEl = $('feed'), hitmark = $('hitmark');
const stanceChips = Array.from(document.querySelectorAll<HTMLElement>('#stanceBar div'));
const mountBtn = $('mount'), mountTxt = $('mountTxt'), coverHint = $('coverHint');
const gauge = $('gauge') as HTMLCanvasElement, g2 = gauge.getContext('2d')!;
const expoEl = $('expo'), dialEl = $('dial') as HTMLCanvasElement, dialG = dialEl.getContext('2d')!;
/**
 * Cover zones: a small icon of the bunker you're on, split into four zones with gaps —
 * left edge, right edge, top, and bottom (step off). The zone you push toward lights up.
 */
function bunkerPath(kind: string, x: number, y: number, w: number, h: number) {
  g2.beginPath();
  if (kind === 'temple') { g2.moveTo(x + w * 0.18, y); g2.lineTo(x + w * 0.82, y); g2.lineTo(x + w, y + h); g2.lineTo(x, y + h); }
  else if (kind === 'dorito') { g2.moveTo(x + w / 2, y); g2.lineTo(x + w, y + h); g2.lineTo(x, y + h); }
  else if (kind === 'tube') { g2.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); }
  else { const r = Math.min(w, h) * 0.18; g2.roundRect(x, y, w, h, r); }
  g2.closePath();
}
function drawGauge() {
  const sp = player.spot;
  const on = player.mode === 'cover' && !!sp;
  gauge.classList.toggle('on', on);
  if (!on || !sp) return;
  const kind = BUNKERS[sp.bunker].kind;
  const W = gauge.width, H = gauge.height;
  g2.clearRect(0, 0, W, H);
  // icon size per bunker shape
  const iw = kind === 'brick' ? 92 : kind === 'tube' ? 40 : 54, ih = kind === 'brick' ? 34 : kind === 'tube' ? 40 : 48;
  const x0 = (W - iw) / 2, y0 = (H - ih) / 2;
  const gap = 3, topBand = ih * 0.3, botBand = ih * 0.22;
  const active = player.rise > 0.3 || player.peekLock === 2 ? 'top'
    : player.backHold > 0 ? 'bottom'
    : player.peekLock === 1 || player.peekLock === -1 || player.lookTimer > 0 ? (player.lookCam > 0 ? 'right' : 'left') : '';
  const zones: [string, number, number, number, number, number, number][] = [
    // name, clip x, y, w, h, explode dx, dy
    ['top', x0 - 4, y0 - 4, iw + 8, topBand + 4, 0, -gap],
    ['left', x0 - 4, y0 + topBand, iw / 2 + 4, ih - topBand - botBand, -gap, 0],
    ['right', x0 + iw / 2, y0 + topBand, iw / 2 + 4, ih - topBand - botBand, gap, 0],
    ['bottom', x0 - 4, y0 + ih - botBand, iw + 8, botBand + 4, 0, gap],
  ];
  for (const [name, cx, cy, cw, ch, dx, dy] of zones) {
    const avail = name !== 'top' || sp.topEye > 0;
    const lit = name === active;
    g2.save();
    g2.beginPath(); g2.rect(cx + dx + (name === 'left' ? -gap / 2 : name === 'right' ? gap / 2 : 0), cy + dy + (name === 'top' ? -gap / 2 : name === 'bottom' ? gap / 2 : 0), cw - (name === 'left' || name === 'right' ? gap / 2 : 0), ch - (name === 'top' || name === 'bottom' ? gap / 2 : 0)); g2.clip();
    bunkerPath(kind, x0 + dx, y0 + dy, iw, ih);
    g2.fillStyle = lit ? (player.looking ? 'rgba(236,232,225,0.75)' : '#ece8e1') : avail ? 'rgba(160,168,176,0.45)' : 'rgba(120,128,136,0.15)';
    g2.fill();
    if (lit && !player.looking && player.exposed > 0.05) { g2.strokeStyle = '#ff4655'; g2.lineWidth = 2; g2.stroke(); }
    g2.restore();
  }
}
const crossParts = { l: document.querySelector<HTMLElement>('#cross .l')!, r: document.querySelector<HTMLElement>('#cross .r')!, t: document.querySelector<HTMLElement>('#cross .t')!, b: document.querySelector<HTMLElement>('#cross .b')! };
const updateStats = () => {
  hitsEl.textContent = String(bot.hits);
  const acc = shots ? Math.round((bot.hits / shots) * 100) : 0;
  accEl.textContent = acc + '%'; accBar.style.width = acc + '%';
};
let lastFeed: HTMLElement | null = null, lastFeedT = 0, feedCount = 0, feedTimer = 0;
function pushFeed() {
  const now = performance.now();
  if (lastFeed && now - lastFeedT < 1200 && lastFeed.isConnected) {
    feedCount++; lastFeed.querySelector('.n')!.textContent = '×' + feedCount;
    // keep it visible: only restart the fade-out, never the fade-in
    lastFeed.style.animation = 'none'; void lastFeed.offsetWidth; lastFeed.style.animation = 'feedOut .4s ease-in 2.2s forwards';
    clearTimeout(feedTimer); const keep = lastFeed; feedTimer = window.setTimeout(() => keep.remove(), 2700);
  } else {
    feedCount = 1;
    const d = document.createElement('div'); d.className = 'feed clip';
    d.innerHTML = '<span class="you">YOU</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="6"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/></svg><span class="bot">BOT</span><span class="n"></span>';
    feedEl.prepend(d); lastFeed = d;
    feedTimer = window.setTimeout(() => d.remove(), 2700);
    while (feedEl.children.length > 4) feedEl.lastElementChild!.remove();
  }
  lastFeedT = now;
  hitmark.classList.add('on'); setTimeout(() => hitmark.classList.remove('on'), 90);
}
bot.onHitCb = () => { updateStats(); sfx.hit(); pushFeed(); endRound(true); };
/** her paint hitting bunkers near you sounds like the ball hitting foam, the same for every bot shot (suppressing or not), so it never gives away that she's moving */
let lastPing = 0;
paint.onSolidHit = (o, p, d, k) => {
  bunkerImpact(o, p, d, k);
  const to = camera.position.clone().sub(p), dist = to.length();
  if (dist > 8 || d.dot(to) <= 0) return; // only paint travelling toward you, and near
  const now = performance.now(); if (now - lastPing < 40) return; lastPing = now;
  sfx.splat(0.3 + 0.7 * (1 - dist / 8));
};
paint.onBreakNear = (p) => { const d = p.distanceTo(camera.position); if (d < 3 && performance.now() - lastPing > 30) sfx.breakNear(1 - d / 3); }; // skip the old click when the splat just played

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = vm.camera.aspect = w / h;
  camera.updateProjectionMatrix(); vm.camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

document.getElementById('go')!.addEventListener('click', () => {
  document.getElementById('start')!.style.display = 'none';
  closeMenuStage(); document.body.classList.remove('menu'); $('tune').style.display = 'none';
  started = true; sfx.unlock(); music.start();
  roam(true);
});
/** free roam: range, practice bunkers, walk into your start zone to play */
function roam(toRange: boolean) {
  round = 'idle'; roEl.style.display = 'none'; youOut = null; music.duck(false);
  if (toRange) { player = newPlayer(1); player.x = VENUE.range.x - 2.5; player.z = VENUE.range.lineZ + 1.4; }
  bot.resetRound(player.z); roleLbl(); bot.frozen = true;
  hopper = HOPPER_CAP; showHopper();
  wasInZone = inStartZone();
  if (!input.touchActive) canvas.requestPointerLock?.();
}
let wasInZone = false;
const zoneC = startZoneCentre(1);
const inStartZone = () => Math.abs(player.x - zoneC.x) < START_ZONE.w / 2 && Math.abs(player.z - zoneC.z) < START_ZONE.d / 2;
// range chronograph: a ball through its window gives a reading
paint.sensors.push((a, b, _v, sA, sB) => {
  const R = VENUE.range;
  if (!(a.z > R.chronoZ && b.z <= R.chronoZ) || sA < 45) return; // fast, going downrange (not a bounce)
  const k = (a.z - R.chronoZ) / (a.z - b.z || 1), x = a.x + (b.x - a.x) * k, y = a.y + (b.y - a.y) * k;
  if (Math.abs(x - R.x) > 0.5 || Math.abs(y - R.chronoY) > 0.5) return; // shooting through the station from the line
  // speed where it crossed the chronograph's window (s = s0 / (1 + k s0 d) along the path)
  const d = a.distanceTo(b) * k, fps = sA * Math.exp(-BALL.drag * d) / 0.3048; void sB; // quadratic drag: v = v0 e^(-k d)
  world.setChrono(fps);
  chronoEl.textContent = 'CHRONO ' + Math.round(fps) + ' FPS'; chronoEl.classList.add('on'); clearTimeout(chronoT); chronoT = window.setTimeout(() => chronoEl.classList.remove('on'), 2500);
});
const chronoEl = document.getElementById('chronoHud')!; let chronoT = 0;
// ---- rounds: 3-2-1-GO, one hit ends it, YES/NO to play again ----
type Round = 'idle' | 'countdown' | 'live' | 'over';
let round: Round = 'idle', countT = 0, wins = 0, losses = 0;
const countEl = $('count'), roEl = $('roundOver');
function startRound() {
  player = spawnPlayer(); bot.resetRound(player.z); roleLbl(); bot.frozen = true;
  roEl.style.display = 'none'; replay.reset(); replay.setKit(kit); youOut = null; pendingEnd = null; saveBtn.textContent = '⬇ SAVE REPLAY';
  hopper = HOPPER_CAP; showHopper();
  round = 'countdown'; countT = 3.0; countEl.style.display = 'flex'; music.duck(true);
  if (!input.touchActive) canvas.requestPointerLock?.();
}
/** the hit counts now; the round closes once the loser's hand is up, so bonus balls can still land */
let pendingEnd: { won: boolean; t: number } | null = null;
const HAND_UP = 1.2;
function endRound(won: boolean) {
  if (round !== 'live' || pendingEnd) return;
  if (won) wins++; else losses++;
  // top of the head of whoever was hit (for the kill cam's spray off high hits)
  let topY = eyePosition(player)[1] + 0.12;
  if (won && bot.charRoot) { let hy = 0; bot.charRoot.traverse((o) => { if (/HeadTop_End$|^Head$/.test(o.name)) hy = Math.max(hy, o.getWorldPosition(new THREE.Vector3()).y); }); if (hy > 0) topY = hy; }
  lastWon = won; replay.kill(won, paint.lastHit, topY);
  pendingEnd = { won, t: HAND_UP };
}
function closeRound() {
  pendingEnd = null;
  round = 'over'; bot.frozen = true;
}
function showRoundOver() {
  const won = lastWon;
  const t = $('roTitle'); t.textContent = won ? 'ELIMINATED HER' : "YOU'RE OUT"; t.className = won ? 'win' : 'lose';
  $('roScore').textContent = `${wins} — ${losses}`;
  roEl.style.display = 'flex'; document.exitPointerLock?.();
}
$('roYes').addEventListener('click', startRound);
$('roNo').addEventListener('click', () => {
  roam(false);
});
function tickRound(dt: number) {
  if (round !== 'countdown') {
    // GO stays up briefly after play goes live, then hides
    if (countT > -0.7) { countT -= dt; if (countT <= -0.7) countEl.style.display = 'none'; }
    return;
  }
  const before = Math.ceil(countT); countT -= dt; const now = Math.ceil(countT);
  if (countT > 0) { countEl.textContent = String(now); countEl.className = ''; if (now !== before) sfx.tick(); }
  else if (countT > -0.7) { if (countEl.textContent !== 'GO') { countEl.textContent = 'GO'; countEl.className = 'go'; round = 'live'; bot.frozen = false; sfx.go(); } }
  else countEl.style.display = 'none';
}
addEventListener('keydown', (e) => { if (e.code === 'KeyR') reset(); });
function reset() { paint.clearSplats(); bot.hits = 0; shots = 0; taken = 0; wins = 0; losses = 0; $('taken').textContent = '0'; updateStats(); startRound(); }

// --- viewmodel tuning panel (values persist on this device) ---
const TUNE_KEY = 'pxb.vmtune';
try { const s = localStorage.getItem(TUNE_KEY); if (s) vm.tune = { ...DEFAULT_TUNE, ...JSON.parse(s) }; } catch { /* storage unavailable */ }
buildTunePanel();
function buildTunePanel() {
  const panel = $('tune');
  $('tuneBtn').addEventListener('click', () => { panel.style.display = panel.style.display === 'block' ? 'none' : 'block'; });
  panel.innerHTML = '<button id="toMenu" class="diff" style="width:100%;margin-bottom:10px;padding:8px">◀ MAIN MENU</button><h2>VIEWMODEL</h2><div class="hint">Saved on this device. Copy the values and send them over to bake them in.</div>';
  panel.querySelector('#toMenu')!.addEventListener('click', () => location.reload());
  const rows: [keyof VMTune, string, number, number, number][] = [
    ['x', 'Left / right', -0.3, 0.3, 0.005], ['y', 'Down / up', -0.3, 0.3, 0.005], ['z', 'Further / closer', -0.4, 0.3, 0.005],
    ['rx', 'Barrel down / up', -20, 20, 0.5], ['ry', 'Angle out / in', -25, 25, 0.5], ['rz', 'Cant', -30, 30, 0.5],
    ['tilt', 'Barrel tilt', -10, 10, 0.25],
    ['scale', 'Scale', 0.5, 1.5, 0.01],
  ];
  const code = document.createElement('code');
  const show = () => { code.textContent = JSON.stringify(vm.tune); try { localStorage.setItem(TUNE_KEY, code.textContent); } catch { /* ignore */ } };
  for (const [k, label, min, max, step] of rows) {
    const l = document.createElement('label');
    const name = document.createElement('span'); name.textContent = label;
    const v = document.createElement('span'); v.className = 'val';
    const r = document.createElement('input'); r.type = 'range'; r.min = String(min); r.max = String(max); r.step = String(step); r.value = String(vm.tune[k]);
    const sync = () => { v.textContent = r.value; r.style.setProperty('--p', ((parseFloat(r.value) - min) / (max - min)) * 100 + '%'); };
    r.addEventListener('input', () => { vm.tune[k] = parseFloat(r.value); sync(); show(); });
    sync(); l.append(name, v, r); panel.append(l);
  }
  const row = document.createElement('div'); row.className = 'row';
  const copyBtn = document.createElement('button'); copyBtn.textContent = 'COPY'; copyBtn.className = 'primary';
  copyBtn.addEventListener('click', () => { navigator.clipboard?.writeText(code.textContent ?? '').catch(() => {}); copyBtn.textContent = 'COPIED'; setTimeout(() => (copyBtn.textContent = 'COPY'), 1200); });
  const resetBtn = document.createElement('button'); resetBtn.textContent = 'RESET';
  resetBtn.addEventListener('click', () => { try { localStorage.removeItem(TUNE_KEY); } catch { /* ignore */ } location.reload(); });
  row.append(copyBtn, resetBtn); panel.append(code, row); show();
  const h = document.createElement('h2'); h.textContent = 'ARENA'; h.style.marginTop = '14px';
  const arow = document.createElement('div'); arow.className = 'row';
  for (const id of Object.keys(ARENAS) as ArenaId[]) {
    const b = document.createElement('button'); b.textContent = ARENAS[id].label;
    if (id === arena) b.className = 'primary';
    b.addEventListener('click', () => { try { localStorage.setItem(ARENA_KEY, id); } catch { /* ignore */ } location.reload(); });
    arow.append(b);
  }
  panel.append(h, arow);
  // party lights on this map, or plain industrial lighting
  const lh = document.createElement('h2'); lh.textContent = 'LIGHTS'; lh.style.marginTop = '14px';
  const lrow = document.createElement('div'); lrow.className = 'row';
  for (const [on, label] of [[true, 'PARTY'], [false, 'INDUSTRIAL']] as const) {
    const b = document.createElement('button'); b.textContent = label; if (party === on) b.className = 'primary';
    b.addEventListener('click', () => { try { localStorage.setItem(PARTY_KEY, on ? 'on' : 'off'); } catch { /* ignore */ } location.reload(); });
    lrow.append(b);
  }
  panel.append(lh, lrow);
  // muzzle velocity: 250-350 fps, real flight (drop, drag, time to target) follows from it
  const vl = document.createElement('label'); const vn = document.createElement('span'); vn.textContent = 'VELOCITY';
  const vv = document.createElement('span'); vv.className = 'val';
  const vr = document.createElement('input'); vr.type = 'range'; vr.min = '250'; vr.max = '350'; vr.step = '1'; vr.value = String(loadVelocity());
  const showV = () => { vv.textContent = vr.value + ' fps'; vr.style.setProperty('--p', ((+vr.value - 250) / 100 * 100) + '%'); };
  vr.addEventListener('input', () => { setVelocity(+vr.value); showV(); }); showV();
  vl.append(vn, vv, vr); vl.style.marginTop = '14px'; panel.append(vl);
  // music: the track, how loud, how quiet it gets during a round
  {
    const mh = document.createElement('h2'); mh.textContent = 'MUSIC'; mh.style.marginTop = '14px'; panel.append(mh);
    const mi = document.createElement('div'); mi.className = 'hint';
    const showName = () => { mi.textContent = music.trackName ? 'Track: ' + music.trackName : 'No track yet: load one from your device (kept in this browser).'; };
    showName(); setTimeout(showName, 1500); panel.append(mi);
    const row = document.createElement('div'); row.className = 'row';
    const onB = document.createElement('button'); const showOn = () => { onB.textContent = music.set.on ? 'MUSIC ON' : 'MUSIC OFF'; onB.className = music.set.on ? 'primary' : ''; };
    onB.addEventListener('click', () => { music.set.on = !music.set.on; music.save(); showOn(); }); showOn();
    const fi = document.createElement('input'); fi.type = 'file'; fi.accept = 'audio/*'; fi.style.display = 'none';
    fi.addEventListener('change', async () => { const f = fi.files?.[0]; if (f) { await music.load(f); showName(); } });
    const ld = document.createElement('button'); ld.textContent = 'LOAD TRACK…'; ld.addEventListener('click', () => fi.click());
    row.append(onB, ld, fi); panel.append(row);
    for (const [label, key, max] of [['MUSIC VOLUME', 'vol', 1], ['IN-ROUND LEVEL', 'duck', 0.5]] as const) {
      const l = document.createElement('label'); const n = document.createElement('span'); n.textContent = label;
      const v = document.createElement('span'); v.className = 'val';
      const r = document.createElement('input'); r.type = 'range'; r.min = '0'; r.max = String(max); r.step = '0.01'; r.value = String(music.set[key]);
      const show = () => { v.textContent = Math.round(+r.value * 100) + '%'; r.style.setProperty('--p', (+r.value / max) * 100 + '%'); };
      r.addEventListener('input', () => { music.set[key] = +r.value; music.save(); show(); }); show();
      l.append(n, v, r); panel.append(l);
    }
  }
  // focus effects: strength sliders and when each one comes on
  const fh = document.createElement('h2'); fh.textContent = 'FOCUS'; fh.style.marginTop = '14px'; panel.append(fh);
  const fhint = document.createElement('div'); fhint.className = 'hint'; panel.append(fhint);
  const explain = () => {
    const d = { out: 'when you are fully peeked out (marker up, not a quick look) or up over the top', peek: 'whenever you look or peek out, quick looks included', cover: 'the whole time you are in cover', off: 'never' }[focusSet.dofWhen];
    const t = { fight: `when fully peeked out and either of you fired in the last ${focusSet.fightWin.toFixed(1)} s`, peek: 'whenever you are fully peeked out', 'always-fight': `in a round, any time either of you fired in the last ${focusSet.fightWin.toFixed(1)} s, peeked or not`, off: 'never' }[focusSet.tunWhen];
    fhint.textContent = `Depth of field comes on ${d}. Tunnel comes on ${t}. Focus sits at her distance.`;
  };
  const slider = (label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, fmt: (v: number) => string) => {
    const l = document.createElement('label'); const n = document.createElement('span'); n.textContent = label;
    const v = document.createElement('span'); v.className = 'val';
    const r = document.createElement('input'); r.type = 'range'; r.min = String(min); r.max = String(max); r.step = String(step); r.value = String(get());
    const show = () => { v.textContent = fmt(+r.value); r.style.setProperty('--p', ((+r.value - min) / (max - min)) * 100 + '%'); };
    r.addEventListener('input', () => { set(+r.value); show(); saveFocus(); }); show();
    l.append(n, v, r); panel.append(l);
  };
  const choice = <T extends string>(label: string, opts: [T, string][], get: () => T, set: (v: T) => void) => {
    const t = document.createElement('div'); t.className = 'hint'; t.textContent = label; panel.append(t);
    const row = document.createElement('div'); row.className = 'row';
    const btns = opts.map(([v, txt]) => { const b = document.createElement('button'); b.textContent = txt; b.addEventListener('click', () => { set(v); saveFocus(); btns.forEach((x, i) => x.classList.toggle('primary', opts[i][0] === v)); explain(); }); row.append(b); return b; });
    btns.forEach((x, i) => x.classList.toggle('primary', opts[i][0] === get())); panel.append(row);
  };
  slider('DEPTH OF FIELD', 0, 2, 0.05, () => focusSet.dofAmt, (v) => { focusSet.dofAmt = v; }, (v) => Math.round(v * 100) + '%');
  slider('IN-FOCUS BAND', 0.05, 0.6, 0.01, () => focusSet.dofBand, (v) => { focusSet.dofBand = v; }, (v) => '±' + Math.round(v * 100) + '%');
  choice('DEPTH OF FIELD ON:', [['out', 'PEEKED OUT'], ['peek', 'ANY PEEK'], ['cover', 'IN COVER'], ['off', 'OFF']], () => focusSet.dofWhen, (v) => { focusSet.dofWhen = v; });
  slider('TUNNEL', 0, 10, 0.5, () => focusSet.tunAmt, (v) => { focusSet.tunAmt = v; }, (v) => v.toFixed(1));
  choice('TUNNEL ON:', [['fight', 'PEEK FIGHT'], ['peek', 'PEEKED OUT'], ['always-fight', 'ANY FIGHT'], ['off', 'OFF']], () => focusSet.tunWhen, (v) => { focusSet.tunWhen = v; });
  slider('GUNFIGHT LASTS', 0.4, 4, 0.1, () => focusSet.fightWin, (v) => { focusSet.fightWin = v; explain(); }, (v) => v.toFixed(1) + ' s');
  explain();
  const bh = document.createElement('h2'); bh.textContent = 'BOT'; bh.style.marginTop = '14px';
  const brow = document.createElement('div'); brow.className = 'row';
  for (const d of Object.keys(DIFFICULTY) as Difficulty[]) { const b = document.createElement('button'); b.textContent = DIFFICULTY[d].label; b.className = 'diff'; b.dataset.d = d; b.addEventListener('click', () => setDiff(d)); brow.append(b); }
  panel.append(bh, brow); queueMicrotask(() => setDiff(bot.difficulty));
  // tuck help: try each and keep what works
  const th = document.createElement('h2'); th.textContent = 'TUCK HELP'; th.style.marginTop = '14px';
  const trowA = document.createElement('div'); trowA.className = 'row';
  for (const id of Object.keys(AIDS) as AidId[]) {
    const b = document.createElement('button'); b.textContent = AIDS[id]; b.classList.toggle('primary', aids.on[id]);
    b.addEventListener('click', () => { aids.on[id] = !aids.on[id]; b.classList.toggle('primary', aids.on[id]); saveAids(aids.on); });
    trowA.append(b);
  }
  panel.append(th, trowA);
  // team kit: you pick yours; the practice bot wears the other team
  const kh = document.createElement('h2'); kh.textContent = 'KIT'; kh.style.marginTop = '14px';
  const trow = document.createElement('div'); trow.className = 'row';
  const drow = document.createElement('div'); drow.className = 'row';
  const nl = document.createElement('label'); const nn = document.createElement('span'); nn.textContent = 'NUMBER';
  const ni = document.createElement('input'); ni.type = 'number'; ni.min = '0'; ni.max = '99'; ni.value = String(kit.number); ni.style.width = '64px';
  nl.append(nn, ni);
  const refresh = () => {
    saveKit(kit);
    bot.setKit({ ...bot.kit, team: otherTeam(kit.team), number: (kit.number + 11) % 100, wrap: botWrap });
    replay.setKit(kit);
    wrowY.querySelectorAll('button').forEach((b) => (b.className = b.dataset.v === (kit.wrap ?? 'none') ? 'primary' : ''));
    wrowB.querySelectorAll('button').forEach((b) => (b.className = b.dataset.v === botWrap ? 'primary' : ''));
    trow.querySelectorAll('button').forEach((b) => (b.className = b.dataset.v === kit.team ? 'primary' : ''));
    drow.querySelectorAll('button').forEach((b) => (b.className = b.dataset.v === kit.design ? 'primary' : ''));
    prow.querySelectorAll('button').forEach((b) => (b.className = b.dataset.v === kit.pants ? 'primary' : ''));
    crow.querySelectorAll('button').forEach((b) => (b.className = b.dataset.v === String(kit.combo) ? 'primary' : ''));
  };
  for (const id of Object.keys(TEAMS) as TeamId[]) {
    const b = document.createElement('button'); b.textContent = TEAMS[id].label; b.dataset.v = id;
    b.addEventListener('click', () => { kit = { ...kit, team: id }; refresh(); }); trow.append(b);
  }
  for (const id of Object.keys(DESIGNS) as DesignId[]) {
    const b = document.createElement('button'); b.textContent = DESIGNS[id].label; b.dataset.v = id;
    b.addEventListener('click', () => { kit = { ...kit, design: id }; refresh(); }); drow.append(b);
  }
  const prow = document.createElement('div'); prow.className = 'row';
  const crow = document.createElement('div'); crow.className = 'row'; crow.style.flexWrap = 'wrap';
  for (const id of Object.keys(PANTS_DESIGNS) as PantsDesignId[]) {
    const b = document.createElement('button'); b.textContent = PANTS_DESIGNS[id].label; b.dataset.v = id;
    b.addEventListener('click', () => { kit = { ...kit, pants: id }; refresh(); }); prow.append(b);
  }
  COMBOS.forEach((cb, i) => {
    const b = document.createElement('button'); b.textContent = cb.label; b.dataset.v = String(i);
    b.addEventListener('click', () => { kit = { ...kit, combo: i }; refresh(); }); crow.append(b);
  });
  ni.addEventListener('change', () => { kit = { ...kit, number: Math.max(0, Math.min(99, parseInt(ni.value) || 0)) }; refresh(); });
  const ph = document.createElement('h2'); ph.textContent = 'PANTS'; ph.style.marginTop = '10px';
  // headwraps: yours and hers
  const wh = document.createElement('h2'); wh.textContent = 'HEADWRAP'; wh.style.marginTop = '10px';
  const wrowY = document.createElement('div'); wrowY.className = 'row'; wrowY.style.flexWrap = 'wrap';
  const wrowB = document.createElement('div'); wrowB.className = 'row'; wrowB.style.flexWrap = 'wrap';
  const wl1 = document.createElement('div'); wl1.className = 'hint'; wl1.textContent = 'YOURS';
  const wl2 = document.createElement('div'); wl2.className = 'hint'; wl2.textContent = 'HERS';
  for (const w of Object.keys(WRAPS) as WrapId[]) {
    const b = document.createElement('button'); b.textContent = WRAPS[w].label; b.dataset.v = w;
    b.addEventListener('click', () => { kit = { ...kit, wrap: w }; refresh(); }); wrowY.append(b);
    const b2 = document.createElement('button'); b2.textContent = WRAPS[w].label; b2.dataset.v = w;
    b2.addEventListener('click', () => { botWrap = w; try { localStorage.setItem(BOT_WRAP_KEY, w); } catch { /* ignore */ } refresh(); }); wrowB.append(b2);
  }
  // character models (yours shows in the replay); changing one reloads
  const mh = document.createElement('h2'); mh.textContent = 'MODEL'; mh.style.marginTop = '10px';
  const mrowY = document.createElement('div'); mrowY.className = 'row';
  const mrowB = document.createElement('div'); mrowB.className = 'row';
  const ml1 = document.createElement('div'); ml1.className = 'hint'; ml1.textContent = 'YOURS (seen in the replay)';
  const ml2 = document.createElement('div'); ml2.className = 'hint'; ml2.textContent = 'HERS';
  for (const id of Object.keys(MODELS) as ModelId[]) {
    const b = document.createElement('button'); b.textContent = MODELS[id].label; if ((kit.model ?? 'f1') === id) b.className = 'primary';
    b.addEventListener('click', () => { kit = { ...kit, model: id }; saveKit(kit); location.reload(); }); mrowY.append(b);
    const b2 = document.createElement('button'); b2.textContent = MODELS[id].label; if (loadBotModel() === id) b2.className = 'primary';
    b2.addEventListener('click', () => { try { localStorage.setItem(BOT_MODEL_KEY, id); } catch { /* ignore */ } location.reload(); }); mrowB.append(b2);
  }
  panel.append(kh, trow, drow, nl, ph, prow, crow, wh, wl1, wrowY, wl2, wrowB, mh, ml1, mrowY, ml2, mrowB);
  refresh();
}

// --- firing ---
// spread grows when moving; sprinting or sliding shots are wild
const spreadDeg = () => 0.35 + Math.min(1, player.speed / 4) * 1.2 + (player.sprinting ? 3.5 : 0) + (player.slide > 0 ? 2.5 : 0);
const aimRay = new THREE.Raycaster();
const tmpV = new THREE.Vector3(), origin = new THREE.Vector3(), aim = new THREE.Vector3();
const muzzle = new THREE.Vector3();
let maxMv = 0, lastMv = '0,0', fireSeen = 0, blockCan = 0, blockCool = 0, blockHop = 0, shotsFired = 0, walked = 0, lastPX = NaN, lastPZ = NaN;
function fireBall() {
  shotsFired++;
  camera.updateMatrixWorld();
  camera.getWorldDirection(tmpV);
  aimRay.set(camera.position, tmpV); aimRay.far = 70;
  const hit = aimRay.intersectObjects([...world.solids, world.ground, bot.group], true)[0];
  aim.copy(hit ? hit.point : camera.position.clone().addScaledVector(tmpV, 60));
  // the ball really leaves the barrel tip, and is launched (with its arc) to come down where the crosshair is
  // (the gun is drawn with its own camera: carry the tip through the screen so it sits exactly where you see the barrel)
  {
    const tip = vm.muzzleEye(muzzle), depth = Math.max(0.05, -tip.z);
    vm.camera.updateMatrixWorld(); vm.camera.updateProjectionMatrix();
    const ndc = tip.clone().project(vm.camera), th = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    muzzle.set(ndc.x * depth * th * camera.aspect, ndc.y * depth * th, -depth).applyMatrix4(camera.matrixWorld);
  }
  origin.copy(muzzle);
  // ...unless the barrel is pushed into cover (tucked tight): then from just in front of the eye
  const toM = muzzle.clone().sub(camera.position), lm = toM.length();
  aimRay.set(camera.position, toM.divideScalar(lm || 1)); aimRay.far = lm;
  if (aimRay.intersectObjects(world.solids, false).length) origin.copy(camera.position).addScaledVector(tmpV, 0.3);
  const dir = solveLaunch(origin, aim);
  const sp = THREE.MathUtils.degToRad(spreadDeg());
  const up = new THREE.Vector3(0, 1, 0), right = new THREE.Vector3().crossVectors(dir, up).normalize(), u2 = new THREE.Vector3().crossVectors(right, dir);
  const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * sp;
  dir.addScaledVector(right, Math.cos(a) * r).addScaledVector(u2, Math.sin(a) * r).normalize();
  paint.fire(origin, dir, 0xff4fa3, 0);
  puffs.emit(muzzle, dir);
  shots++; updateStats(); vm.fired(); sfx.shot();
}

// --- cover targeting: the bunker under (or near) the crosshair ---
const bunkerIndex = new Map<THREE.Object3D, number>();
world.solids.forEach((m) => { const b = m.userData.bunker; if (b) bunkerIndex.set(m, BUNKERS.indexOf(b)); });
const marker = new THREE.Group();
{
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.26, 0.34, 4), new THREE.MeshBasicMaterial({ color: 0x3fe0c5, transparent: true, opacity: 0.9, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.rotation.z = Math.PI / 4; ring.position.y = 0.02;
  const pin = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.22, 4), new THREE.MeshBasicMaterial({ color: 0x3fe0c5 }));
  pin.rotation.x = Math.PI; pin.position.y = 0.55;
  marker.add(ring, pin); marker.visible = false; world.scene.add(marker);
}
const targetRay = new THREE.Raycaster();
let target = -1, lastHighlighted: THREE.Mesh | null = null;
function pickTarget(): number {
  if (player.mode === 'run') return -1;
  camera.getWorldDirection(tmpV);
  targetRay.set(camera.position, tmpV); targetRay.far = 32;
  const cur = player.mode === 'cover' ? player.spot?.bunker ?? -1 : -1;
  const hit = targetRay.intersectObjects(world.solids, false).find((h) => bunkerIndex.has(h.object) && bunkerIndex.get(h.object) !== cur);
  if (hit) return bunkerIndex.get(hit.object)!;
  // forgiving cone so you don't need pixel aim to pick cover on a phone
  const fx = tmpV.x, fz = tmpV.z, fl = Math.hypot(fx, fz) || 1;
  let best = -1, bestA = THREE.MathUtils.degToRad(9);
  BUNKERS.forEach((b, i) => {
    if (i === cur) return;
    const dx = b.x - player.x, dz = b.z - player.z, d = Math.hypot(dx, dz);
    if (d > 32 || d < 0.5) return;
    const a = Math.acos(Math.max(-1, Math.min(1, (dx * fx + dz * fz) / (d * fl))));
    if (a < bestA) { bestA = a; best = i; }
  });
  return best;
}
function showTarget() {
  const mesh = target >= 0 ? world.solids.find((m) => bunkerIndex.get(m) === target) ?? null : null;
  if (mesh !== lastHighlighted) {
    if (lastHighlighted) (lastHighlighted.material as THREE.MeshStandardMaterial).emissive.setHex(0x000000);
    lastHighlighted = mesh;
  }
  if (mesh) (mesh.material as THREE.MeshStandardMaterial).emissive.setRGB(0.05, 0.22 + 0.08 * Math.sin(performance.now() / 160), 0.2);
  const spot = player.mode === 'run' ? player.spot : target >= 0 ? mountSpot(target, player.x, player.z, bot.group.position.x, bot.group.position.z) : null;
  marker.visible = false; // no pin: the bunker you're looking at lights up, double-tap Space to go
  if (spot) { marker.position.set(spot.x, 0, spot.z); marker.children[1].position.y = 0.55 + Math.sin(performance.now() / 200) * 0.06; }
  mountBtn.classList.toggle('ready', target >= 0);
  mountTxt.textContent = target >= 0 ? 'MOUNT' : player.mode === 'cover' ? 'LEAVE' : 'MOUNT';
}

// --- main loop: fixed 60 Hz simulation, render every frame ---
const coverCfg = loadCoverCfg();
let leanIn = 0;
const STEP = 1 / 60;
let acc = 0, last = performance.now(), fpsT = 0, frames = 0;
let lastLook = { x: 0, y: 0 };
let dbgFrames = 0;
function frame(now: number) {
  requestAnimationFrame(frame);
  dbgFrames++;
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (duel) { if (!duelHeld) duelFrame(dt); return; }
  if (menuStage) { menuFrame(dt); return; }
  const i = input.read(dt);
  lastLook = { x: i.lookX, y: i.lookY };
  tickRound(dt);
  if (pendingEnd && (pendingEnd.t -= dt) <= 0) closeRound();
  bot.hittable = round === 'live';
  if (started) {
    const live = round === 'live' || round === 'idle';
    if (youOut !== null) { i.moveX = 0; i.moveY = 0; i.sprint = false; i.fire = false; i.mount = false; i.stance = false; i.lean = 0; i.popUp = 0; }
    if (live && youOut === null) { heldLean = i.lean; heldPop = i.popUp; heldMoveX = i.moveX; heldMoveY = i.moveY; }
    if (!live) {
      // the winner holds the pose they got the kill in (peek, lean, over the top); otherwise hands off
      const hold = round === 'over' && lastWon && youOut === null;
      i.moveX = hold && player.mode === 'cover' ? heldMoveX : 0; i.moveY = hold && player.mode === 'cover' ? heldMoveY : 0;
      i.sprint = false; i.fire = false; i.mount = false; i.stance = false;
      i.lean = hold ? heldLean : 0; i.popUp = hold ? heldPop : 0;
    }
    let first = true;
    acc += dt;
    while (acc >= STEP) {
      const pi: PlayerInput = { moveX: i.moveX, moveY: i.moveY, yawDelta: first ? -i.lookX : 0, pitchDelta: first ? i.lookY : 0, sprint: i.sprint, lean: i.lean, popUp: i.popUp, stance: first && i.stance, fire: i.fire,
        mount: first && i.mount, mountTarget: target, oppX: bot.group.position.x, oppZ: bot.group.position.z, settleU: aids.on.settle ? settleU : undefined };
      stepPlayer(player, pi, STEP);
      first = false; acc -= STEP;
    }
    if (first) { player.yaw -= i.lookX; player.pitch = Math.max(-1.45, Math.min(1.45, player.pitch + i.lookY)); if (i.stance || i.mount) stepPlayer(player, { moveX: 0, moveY: 0, yawDelta: 0, pitchDelta: 0, sprint: false, lean: i.lean, popUp: i.popUp, stance: i.stance, fire: false, mount: i.mount, mountTarget: target, oppX: bot.group.position.x, oppZ: bot.group.position.z }, 0); }
    if (youOut !== null) {
      // walking off: turn toward the sideline and go
      const w = youOut[0];
      if (w) {
        const dx = w.x - player.x, dz = w.z - player.z, d = Math.hypot(dx, dz), step = Math.min(d, 1.25 * dt);
        const want = Math.atan2(-dx, -dz);
        player.yaw += Math.atan2(Math.sin(want - player.yaw), Math.cos(want - player.yaw)) * Math.min(1, dt * 3);
        if (d > 1e-3) { player.x += dx / d * step; player.z += dz / d * step; }
        if (d < 0.15) youOut.shift();
        player.speed = youOut.length ? 1.25 : 0;
      } else player.speed = 0;
    }
    if (!Number.isNaN(lastPX)) walked += Math.hypot(player.x - lastPX, player.z - lastPZ); lastPX = player.x; lastPZ = player.z;
    if (round === 'idle') { const z = inStartZone(); if (z && !wasInZone) startRound(); wasInZone = z; }
    cooldown -= dt;
    { const m = Math.hypot(i.moveX, i.moveY); if (m > maxMv) maxMv = m; if (m > 0) lastMv = i.moveX.toFixed(2) + ',' + i.moveY.toFixed(2); }
    if (i.fire) { fireSeen++; if (!player.canFire) blockCan++; else if (cooldown > 0) blockCool++; else if (hopper <= 0) blockHop++; }
    if (i.fire && cooldown <= 0 && player.canFire && hopper > 0) { fireBall(); sinceFire = 0; cooldown = 1 / BALL.rof; if (round === 'live') { hopper--; showHopper(); } }
  }

  const [ex, ey, ez] = eyePosition(player);
  // tucked: lean the head in toward the bunker face (distance set per bunker in the editor)
  const kindNow = player.mode === 'cover' && player.spot ? BUNKERS[player.spot.bunker].kind : null;
  // no lean-in now that both hands stay on the marker: the tucked marker needs the room
  const savedDist = kindNow ? (coverCfg[kindNow]?.dist || coverCfg.any?.dist || 0) : 0; // only when you set one in the pose editor
  const wantIn = savedDist ? Math.max(-0.7, FACE_GAP - savedDist) * (1 - Math.min(1, Math.abs(player.head) / 0.34)) * (player.rise > 0.5 ? 0 : 1) : 0;
  leanIn += (wantIn - leanIn) * Math.min(1, dt * 10);
  const nIn = player.spot ? [player.spot.nx, player.spot.nz] : [0, 0];
  camera.position.set(ex + nIn[0] * leanIn, ey, ez + nIn[1] * leanIn);
  camera.rotation.set(player.pitch, player.yaw, -player.lean * THREE.MathUtils.degToRad(9), 'YXZ');
  const ov = (window as unknown as { __ov?: { p: number[]; t: number[] } }).__ov;
  if (ov) { camera.position.fromArray(ov.p); camera.lookAt(ov.t[0], ov.t[1], ov.t[2]); }
  camera.updateMatrixWorld();
  vm.camera.quaternion.identity(); vm.camera.position.set(0, 0, 0);
  if (started) { target = pickTarget(); showTarget(); }

  paint.update(dt);
  world.tick(dt);
  // tuck help: what she could see of you from where her eyes can be
  {
    const inCover = started && player.mode === 'cover' && !!player.spot;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    settleU = aids.update(dt, bot.threatEyes(threat), inCover, player.spot, player.x, player.z, camera.position, right, camera.position.y, player.lateral, player.off);
    const peeking = player.peekLock !== 0;
    const e = aids.on.meter && inCover ? aids.exposure * (peeking ? 0.4 : 1) : 0;
    expoEl.style.opacity = String(Math.min(1, e * 1.4));
    const side = aids.exposureSide;
    expoEl.style.background = side > 0 ? 'linear-gradient(to left, rgba(255,70,85,.55), transparent 22%)' : side < 0 ? 'linear-gradient(to right, rgba(255,70,85,.55), transparent 22%)' : 'radial-gradient(ellipse at center, transparent 55%, rgba(255,70,85,.5) 100%)';
    dialEl.classList.toggle('on', aids.on.dial && inCover);
    if (aids.on.dial && inCover && player.spot) {
      const sp = player.spot; const flip = right.x * sp.tx + right.z * sp.tz >= 0 ? 1 : -1;
      aids.drawDial(dialG, dialEl.width, dialEl.height, sp, player.lateral + player.head, flip);
    }
  }
  // focus: depth of field when fully peeked out, tunnel focus on top once it's a gunfight
  {
    sinceFire += dt;
    const F = focusSet, cover = started && player.mode === 'cover';
    const fullOut = cover && !player.looking && (player.peekSide !== 0 || player.rise > 0.5) && player.exposed > 0.85;
    const anyPeek = cover && (player.peekLock !== 0 || player.lookTimer > 0 || player.rise > 0.3);
    const fight = sinceFire < F.fightWin || bot.sinceShot < F.fightWin;
    const dofOn = F.dofWhen === 'out' ? fullOut : F.dofWhen === 'peek' ? anyPeek : F.dofWhen === 'cover' ? cover : false;
    const tunOn = F.tunWhen === 'fight' ? fullOut && fight : F.tunWhen === 'peek' ? fullOut : F.tunWhen === 'always-fight' ? started && round === 'live' && fight : false;
    const ease = (v: number, t: number, r: number) => v + (t - v) * Math.min(1, dt * r);
    dof.amount = ease(dof.amount, dofOn ? 1 : 0, 6); dof.tunnel = ease(dof.tunnel, tunOn ? 1 : 0, 5);
    dof.dofStrength = F.dofAmt; dof.dofBand = F.dofBand; dof.tunnelStrength = F.tunAmt;
    dof.focus = Math.max(4, camera.position.distanceTo(bot.group.position) * 1.0);
  }
  puffs.update(dt);
  if (replay.playing) {
    replay.update(dt, bot.group, bot.charRoot, camera);
    renderer.clear(); renderer.render(world.scene, camera);
    return;
  }
  { const [ex, ey, ez] = eyePosition(player); bot.update(dt, player.x, player.z, { x: player.x, z: player.z, eye: new THREE.Vector3(ex, ey, ez), paint }); }
  if (started && (round === 'live' || round === 'over')) {
    replay.record(dt, bot.group, bot.charRoot, { x: player.x, z: player.z, eyeY: camera.position.y, yaw: player.yaw, lean: player.lean, clip: yourClip(dt), raise: youOut !== null }, paint.ballSnapshot());
    if (round === 'over' && replay.readyToPlay) {
      document.body.classList.add('replaying'); document.exitPointerLock?.();
      dof.amount = 0; dof.tunnel = 0;
      replay.start(); music.duck(false);
    }
  }
  vm.update(dt, lastLook.x, lastLook.y, player.speed, player.sprinting, player.lean, player.slide > 0, player.mode === 'cover' ? 1 - player.exposed : 0, !player.canFire, player.mode === 'cover' ? player.peekSide : 0);
  {
    const kind = player.mode === 'cover' && player.spot ? BUNKERS[player.spot.bunker].kind : null;
    if (player.mode === 'cover' && player.looking) {
      // quick look: blend look start -> look out as the head comes out
      // quick look: from the tucked low ready toward that side's peek as the head comes out
      const f = Math.min(1, Math.abs(player.head) / 0.34);
      vm.setPose(kind, 'tuck', player.lookCam > 0 ? 'peekR' : 'peekL', f, player.off > 0.5);
    } else {
      const action = player.mode !== 'cover' ? 'rest' : player.rise > 0.5 ? 'top' : player.peekSide > 0 ? 'peekR' : player.peekSide < 0 ? 'peekL' : 'tuck';
      vm.setPose(kind, action, null, 0, player.off > 0.5);
    }
    vm.faceDist = faceDist(coverCfg, kind);
  }
  vm.gunHand = player.gunHand;
  vm.solveHands();
  const state = player.mode === 'run' ? 'RUN' : player.mode === 'cover' ? (player.rise > 0.5 ? 'TOP' : player.looking ? 'LOOK' : player.peekSide !== 0 ? 'PEEK' : 'COVER') : 'MOVE';
  for (const c of stanceChips) { c.classList.toggle('on', c.dataset.s === state); c.classList.toggle('warn', (c.dataset.s === 'PEEK' || c.dataset.s === 'COVER') && c.dataset.s === state && player.switchT > 0); }
  const roamHint = started && round === 'idle' && player.mode !== 'cover' ? (Math.abs(player.x) > VENUE.netX ? 'THROUGH THE DOOR IN THE NET → WALK INTO THE GREEN START ZONE BY YOUR BRICK TO PLAY' : 'WALK INTO THE GREEN START ZONE BY YOUR BRICK TO PLAY') : '';
  const runHint = player.mode === 'run' && player.spot ? (player.entry === 'stand' ? (input.touchActive ? 'TAP ⬇ TO ' : 'C TO ') + (Math.hypot(player.spot.x - player.x, player.spot.z - player.z) > 4 ? 'DIVE IN' : 'SLIDE IN') : player.entry === 'dive' ? 'DIVING IN' : 'SLIDING IN')
    : target >= 0 && player.mode !== 'cover' ? (input.touchActive ? 'MOUNT TO RUN TO IT' : 'SPACE ×2 TO RUN TO IT') : '';
  const hint = runHint ? runHint : roamHint ? roamHint : player.mode === 'cover' ? (player.switchT > 0 ? 'SWITCHING HANDS' : player.peekSide === 0 ? (input.touchActive ? 'TAP ◀ ▶ LOOK · HOLD ◀ ▶ PEEK · ▲ TOP · HOLD ▼ LEAVE' : 'TAP A / D LOOK · HOLD A / D PEEK · W TOP · C ' + (player.playOff ? 'IN' : 'OFF') + ' · HOLD S LEAVE') : '') : '';
  coverHint.textContent = hint; coverHint.classList.toggle('on', !!hint);
  drawGauge();
  stanceTxt.textContent = player.mode === 'cover' ? (player.playOff ? 'PLAY IN' : 'PLAY OFF') : player.stance === 'kneel' ? 'STAND' : 'KNEEL';
  // crosshair opens up with spread
  const gap = 4 + spreadDeg() * 5;
  crossParts.l.style.left = -gap - 6 + 'px'; crossParts.r.style.left = gap + 'px';
  crossParts.t.style.top = -gap - 6 + 'px'; crossParts.b.style.top = gap + 'px';

  renderer.clear();
  if ((dof.amount > 0.01 || dof.tunnel > 0.01) && !ov) dof.render(world.scene, camera);
  else renderer.render(world.scene, camera);
  if (vm.loaded && !ov) { renderer.clearDepth(); renderer.render(vm.scene, vm.camera); }

  frames++; fpsT += dt;
  if (fpsT > 0.5) { fpsEl.textContent = `${Math.round(frames / fpsT)} fps`; frames = 0; fpsT = 0; }
}
requestAnimationFrame(frame);

// expose for automated checks
(window as unknown as { __pxb: unknown }).__pxb = { camera, vm, bot, aids, dof, replay, BALL, setVelocity, input, fire: () => fireBall(), paint, get state() { return player; }, get round() { return round; }, startRound: () => startRound(), get youOut() { return youOut; }, get youPart() { return youPart; }, spray: () => goggleSpray() };


// ---- bot vs bot (?botduel): two bots play rounds, a spectator camera films it ----
const duelParams = new URLSearchParams(location.search);
const duel = duelParams.has('botduel');
let duelFrame: (dt: number) => void = () => {};
/** filming: the page stops stepping the bot duel so a script can step it frame by frame */
let duelHeld = false;
if (duel) {
  started = true;
  document.getElementById('start')!.style.display = 'none';
  document.body.classList.add('duel');
  const st = document.createElement('style');
  st.textContent = 'body.duel #hud > *:not(#duelBar), body.duel #tuneBtn, body.duel #hopper, body.duel #expo, body.duel #chronoHud { display: none !important; } #duelBar { position: fixed; top: 14px; left: 50%; transform: translateX(-50%); display: flex; gap: 0; font: 800 20px/1 var(--font); letter-spacing: .12em; z-index: 6; } #duelBar span { padding: 9px 16px; } #duelBar .a { background: #ff4655; color: #fff; } #duelBar .b { background: #1f6fd0; color: #fff; } #duelBar .m { background: #ece8e1; color: #0f1923; font-size: 13px; padding: 12px 12px; } #duelMsg { position: fixed; left: 50%; top: 42%; transform: translate(-50%,-50%); font: 900 64px/1 var(--font); letter-spacing: .12em; color: #fff; text-shadow: 0 4px 20px #000a; z-index: 6; pointer-events: none; }';
  document.head.append(st);
  const bar = document.createElement('div'); bar.id = 'duelBar'; bar.innerHTML = '<span class="a" id="dA">RED 0</span><span class="m" id="dR">BOT 1v1 · ROUND 1</span><span class="b" id="dB">0 BLUE</span>';
  const msg = document.createElement('div'); msg.id = 'duelMsg';
  document.body.append(bar, msg);
  // the second bot plays your side: your kit, the other model, pink paint
  const diff = (duelParams.get('diff') as Difficulty) || 'hard';
  const botA = new PeekBot(world.scene, 0, spawnZ(1), loadBotModel() === 'f1' ? 'f2' : 'f1');
  botA.team = 0; botA.ballColor = 0xff4fa3; botA.kit = { ...kit, wrap: kit.wrap ?? 'blossom' };
  paint.targets.splice(0, paint.targets.length, bot, botA);
  for (const b of [bot, botA]) { b.difficulty = diff; b.roundMode = true; }
  let simOnly = false;
  (window as unknown as { __duel: unknown }).__duel = { bots: [bot, botA], step: (dt: number) => duelFrame(dt), set simOnly(v: boolean) { simOnly = v; }, set held(v: boolean) { duelHeld = v; }, set cam(m: CamMode) { camMode = m; cut = true; }, get round() { return roundN; }, get phase() { return phase; } };
  const eye = (b: PeekBot) => b.group.position.clone().add(new THREE.Vector3(0, 1.25, 0));
  let phase: 'count' | 'live' | 'over' = 'count', t = 0, roundN = 1, sA = 0, sB = 0, winner: PeekBot | null = null, loser: PeekBot | null = null;
  const reset = () => {
    paint.clearSplats();
    // switch ends every round: the field is a mirror image end to end, so for a right-handed player each end plays differently
    { const e: 1 | -1 = roundN % 2 ? 1 : -1; bot.resetRound(spawnZ(e)); botA.resetRound(spawnZ(e === 1 ? -1 : 1)); }
    bot.frozen = botA.frozen = true; bot.hittable = botA.hittable = false;
    phase = 'count'; t = 3; winner = loser = null;
    document.getElementById('dR')!.textContent = 'BOT 1v1 · ROUND ' + roundN;
  };
  bot.onHitCb = () => { if (phase === 'live') { winner = botA; loser = bot; } };
  botA.onHitCb = () => { if (phase === 'live') { winner = bot; loser = botA; } };
  reset();
  const camPos = new THREE.Vector3(18, 10, 0), camLook = new THREE.Vector3();
  let orbitA = 0, lastShot = -1, cut = true;
  // ---- observer tools: free camera, photo, record, slow-mo, hide the UI ----
  type CamMode = 'free' | 'cuts' | 'red' | 'blue' | 'side' | 'above' | 'director' | 'chase';
  // a soft key light that rides with the camera (broadcast style) so the players read in the arena lighting
  const camFill = new THREE.PointLight(0xfff4e8, 18, 9, 2); world.scene.add(camFill);
  let dirT = 0, dirShot = -1, dirSide = 1, dirWho = 0; const DIR_SHOTS = 6;
  let camMode: CamMode = duelParams.has('observe') ? 'free' : 'cuts', speedMul = 1, scaleIdx = 0, frozen = false, hideUi = false, photoReq = false, fov = camera.fov;
  const SCALES = [1, 0.5, 0.25, 0.1];
  const fp = { pos: new THREE.Vector3(12, 5, -8), yaw: 0, pitch: -0.2 }; // yaw: 0 looks down +z
  fp.yaw = Math.atan2(-fp.pos.x, -fp.pos.z);
  const ok = new Set<string>();
  const help = document.createElement('div'); help.id = 'obsHelp';
  help.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:7;font:600 12px/1.5 var(--font,system-ui);letter-spacing:.08em;color:#fff;background:#000a;padding:8px 10px;white-space:pre;pointer-events:none';
  const rec = document.createElement('div'); rec.style.cssText = 'position:fixed;right:14px;top:14px;z-index:8;font:800 14px var(--font,system-ui);letter-spacing:.12em;color:#ff4655;display:none'; rec.textContent = '● REC';
  const toast = document.createElement('div'); toast.style.cssText = 'position:fixed;left:50%;bottom:18%;transform:translateX(-50%);z-index:8;font:700 16px var(--font,system-ui);letter-spacing:.1em;color:#fff;background:#000b;padding:6px 14px;opacity:0;transition:opacity .3s;pointer-events:none';
  document.body.append(help, rec, toast);
  const say2 = (t: string) => { toast.textContent = t; toast.style.opacity = '1'; setTimeout(() => (toast.style.opacity = '0'), 1500); };
  const showHelp = () => { help.textContent = 'OBSERVER · click view to look around\nWASD fly · E / Q up / down · SHIFT fast · WHEEL speed\nC camera: ' + camMode.toUpperCase() + ' (free / auto cuts / follow red / follow blue / side close-up / above / director / chase)\nP photo · V record · T slow-mo ' + SCALES[scaleIdx] + '× · F freeze' + (frozen ? ' (ON)' : '') + '\nZ / X zoom (fov ' + Math.round(fov) + ') · H hide UI · ESC leave'; };
  showHelp();
  let mr: MediaRecorder | null = null; const chunks: Blob[] = [];
  const save = (blob: Blob, name: string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };
  const stamp2 = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  addEventListener('keydown', (e) => {
    if (e.repeat) return; const k = e.key.toLowerCase(); ok.add(k === ' ' ? 'space' : k);
    if (k === 'c') { const m: CamMode[] = ['free', 'cuts', 'red', 'blue', 'side', 'above', 'director', 'chase']; camMode = m[(m.indexOf(camMode) + 1) % m.length]; cut = true; if (camMode === 'free') { fp.pos.copy(camera.position); const d = new THREE.Vector3(); camera.getWorldDirection(d); fp.yaw = Math.atan2(d.x, d.z); fp.pitch = Math.asin(d.y); } say2('CAMERA: ' + camMode.toUpperCase()); }
    else if (k === 't') { scaleIdx = (scaleIdx + 1) % SCALES.length; say2('SPEED ' + SCALES[scaleIdx] + '×'); }
    else if (k === 'f') { frozen = !frozen; say2(frozen ? 'FROZEN' : 'RUNNING'); }
    else if (k === 'h') { hideUi = !hideUi; for (const n of [help, document.getElementById('duelBar')!, msg]) n.style.visibility = hideUi ? 'hidden' : 'visible'; }
    else if (k === 'p') photoReq = true;
    else if (k === 'z') fov = Math.max(10, fov - 5); else if (k === 'x') fov = Math.min(100, fov + 5);
    else if (k === 'v') {
      if (mr) { mr.stop(); mr = null; rec.style.display = 'none'; }
      else {
        const st2 = canvas.captureStream(60), mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
        mr = new MediaRecorder(st2, mime ? { mimeType: mime, videoBitsPerSecond: 16_000_000 } : undefined); chunks.length = 0;
        const r = mr; r.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };
        r.onstop = () => save(new Blob(chunks, { type: r.mimeType || 'video/webm' }), 'pxb-observer-' + stamp2() + (r.mimeType.includes('mp4') ? '.mp4' : '.webm'));
        r.start(250); rec.style.display = 'block';
      }
    }
    else if (k === 'escape' && document.pointerLockElement !== canvas) location.href = location.pathname;
    showHelp();
  });
  addEventListener('keyup', (e) => ok.delete(e.key.toLowerCase() === ' ' ? 'space' : e.key.toLowerCase()));
  addEventListener('mousemove', (e) => {
    const drag = (e.buttons & 1) && document.pointerLockElement !== canvas;
    if (document.pointerLockElement !== canvas && !drag) return;
    fp.yaw -= e.movementX * 0.0022; fp.pitch = Math.max(-1.5, Math.min(1.5, fp.pitch - e.movementY * 0.0022));
  });
  addEventListener('wheel', (e) => { speedMul = Math.max(0.1, Math.min(8, speedMul * (e.deltaY < 0 ? 1.15 : 1 / 1.15))); say2('FLY SPEED ' + speedMul.toFixed(1) + '×'); });
  duelFrame = (dt0: number) => {
    const dt = frozen ? 0 : dt0 * SCALES[scaleIdx];
    t -= dt;
    if (phase === 'count') {
      msg.textContent = t > 0 ? String(Math.ceil(t)) : 'GO';
      if (t <= 0) { phase = 'live'; bot.frozen = botA.frozen = false; bot.hittable = botA.hittable = true; t = 0.7; }
    } else if (phase === 'live') {
      if (t <= 0) msg.textContent = '';
      if (winner) {
        phase = 'over'; t = 4.2; bot.hittable = botA.hittable = false;
        if (winner === botA) sA++; else sB++;
        document.getElementById('dA')!.textContent = 'RED ' + sA; document.getElementById('dB')!.textContent = sB + ' BLUE';
        msg.textContent = (winner === botA ? 'RED' : 'BLUE') + ' WINS';
      }
    } else if (t <= 0) { roundN++; reset(); msg.textContent = ''; }
    else if (t < 3) msg.textContent = '';
    if (phase === 'over') winner!.frozen = true;
    // both play: each sees the other
    const pa = botA.group.position, pb = bot.group.position;
    bot.update(dt, pa.x, pa.z, { x: pa.x, z: pa.z, eye: eye(botA), paint });
    botA.update(dt, pb.x, pb.z, { x: pb.x, z: pb.z, eye: eye(bot), paint });
    paint.update(dt); world.tick(dt); puffs.update(dt);
    // camera: a slow orbit high over the field watching both; after a hit, in close on the one who's out
    let wantPos: THREE.Vector3, wantLook: THREE.Vector3;
    if (camMode === 'free') {
      const sp = (ok.has('shift') ? 9 : 3.2) * speedMul * dt0;
      const fwd = new THREE.Vector3(Math.sin(fp.yaw) * Math.cos(fp.pitch), Math.sin(fp.pitch), Math.cos(fp.yaw) * Math.cos(fp.pitch)), right = new THREE.Vector3(fwd.z, 0, -fwd.x).normalize().multiplyScalar(-1);
      right.set(-Math.cos(fp.yaw), 0, Math.sin(fp.yaw)).multiplyScalar(-1);
      if (ok.has('w')) fp.pos.addScaledVector(fwd, sp); if (ok.has('s')) fp.pos.addScaledVector(fwd, -sp);
      if (ok.has('d')) fp.pos.addScaledVector(right, sp); if (ok.has('a')) fp.pos.addScaledVector(right, -sp);
      if (ok.has('e') || ok.has('space')) fp.pos.y += sp; if (ok.has('q')) fp.pos.y -= sp;
      fp.pos.y = Math.max(0.15, fp.pos.y);
      wantPos = fp.pos.clone(); wantLook = fp.pos.clone().add(fwd);
      camPos.copy(wantPos); camLook.copy(wantLook);
    } else if (camMode === 'above') {
      // high above red, looking down at her and out toward blue, so you see her lane and where she's going
      const to = pb.clone().sub(pa).setY(0).normalize();
      wantPos = pa.clone().addScaledVector(to, -3.6).setY(7.2); wantLook = pa.clone().addScaledVector(to, 2.5).setY(0);
    } else if (camMode === 'director') {
      // a broadcast director: a new shot every few seconds, picked at random from a shot list
      dirT -= dt0;
      if (dirT <= 0 || dirShot < 0) { let n = dirShot; while (n === dirShot) n = Math.floor(Math.random() * DIR_SHOTS); dirShot = n; dirT = 2.6 + Math.random() * 2.4; dirSide = Math.random() < 0.5 ? 1 : -1; dirWho = Math.random() < 0.5 ? 0 : 1; cut = true; }
      const me = dirWho ? pb : pa, them = dirWho ? pa : pb, to = them.clone().sub(me).setY(0).normalize(), side = new THREE.Vector3(-to.z, 0, to.x).multiplyScalar(dirSide);
      const mid = pa.clone().add(pb).multiplyScalar(0.5);
      if (dirShot === 0) { wantPos = me.clone().addScaledVector(to, -2.4).addScaledVector(side, 0.8).setY(1.7); wantLook = me.clone().addScaledVector(to, 8).setY(1.0); } // over the shoulder
      else if (dirShot === 1) { wantPos = me.clone().addScaledVector(side, 2.6).addScaledVector(to, 0.6).setY(0.45); wantLook = me.clone().setY(0.8); } // low side, at turf level
      else if (dirShot === 2) { wantPos = mid.clone().addScaledVector(side, 16).setY(5); wantLook = mid.clone().setY(0.8); } // sideline wide
      else if (dirShot === 3) { wantPos = them.clone().addScaledVector(to, 2.2).addScaledVector(side, 1.4).setY(1.4); wantLook = me.clone().setY(1.0); } // from the other bunker, at her
      else if (dirShot === 4) { wantPos = mid.clone().setY(16).addScaledVector(side, 4); wantLook = mid.clone().setY(0); } // straight down on the field
      else { wantPos = me.clone().addScaledVector(side, 1.6).addScaledVector(to, 1.8).setY(1.2); wantLook = me.clone().setY(1.1); } // in her face, from in front
    } else if (camMode === 'chase') {
      // close behind her gun shoulder, a little out to the side: you see her legs, her gun and what she's running at.
      // Follows red one round, blue the next.
      const me = roundN % 2 ? pb : pa, them = roundN % 2 ? pa : pb;
      const to = them.clone().sub(me).setY(0).normalize(), side = new THREE.Vector3(-to.z, 0, to.x);
      // during the count she's down behind the start brick: look over it from a bit higher
      wantPos = me.clone().addScaledVector(to, -2.1).addScaledVector(side, 1.35).setY(phase === 'count' ? 2.1 : 1.35);
      wantLook = me.clone().addScaledVector(to, 2.5).setY(0.85);
    } else if (camMode === 'side') {
      // broadcast close-up: beside red, at chest height, so you can read her body
      const to = pb.clone().sub(pa).setY(0).normalize(), side = new THREE.Vector3(-to.z, 0, to.x);
      wantPos = pa.clone().addScaledVector(side, 3.2).addScaledVector(to, -1.2).setY(1.3); wantLook = pa.clone().setY(0.9);
    } else if (camMode === 'red' || camMode === 'blue') {
      const me = camMode === 'red' ? pa : pb, them = camMode === 'red' ? pb : pa, to = them.clone().sub(me).setY(0).normalize(), side = new THREE.Vector3(-to.z, 0, to.x);
      wantPos = me.clone().addScaledVector(to, -2.6).addScaledVector(side, 0.9).setY(2.0); wantLook = me.clone().addScaledVector(to, 9).setY(1.0);
    } else if (phase === 'over' && loser) {
      const L = loser.group.position, W = winner!.group.position, away = L.clone().sub(W).setY(0).normalize();
      wantLook = L.clone().setY(1.1);
      wantPos = L.clone().addScaledVector(away, -3.2).add(new THREE.Vector3(1.4, 1.6, 0));
    } else {
      // cut between shots every few seconds: over red's shoulder, a low side view, over blue's shoulder
      orbitA += dt;
      const shot = Math.floor(orbitA / 4.5) % 3;
      if (shot !== lastShot) { lastShot = shot; cut = true; }
      const mid = pa.clone().add(pb).multiplyScalar(0.5);
      if (shot === 1) {
        wantLook = mid.clone().setY(0.9);
        wantPos = new THREE.Vector3(14, 4.2, mid.z + 3);
      } else {
        const me = shot === 0 ? pa : pb, them = shot === 0 ? pb : pa;
        const to = them.clone().sub(me).setY(0).normalize(), side = new THREE.Vector3(-to.z, 0, to.x);
        wantPos = me.clone().addScaledVector(to, -2.6).addScaledVector(side, 0.9).setY(2.0);
        wantLook = me.clone().addScaledVector(to, 9).setY(1.0);
      }
    }
    const k = cut ? 1 : Math.min(1, dt0 * (camMode === 'chase' ? 7 : phase === 'over' ? 2.2 : 3));
    cut = false;
    if (camMode !== 'free') { camPos.lerp(wantPos, k); camLook.lerp(wantLook, k); }
    if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
    camera.position.copy(camPos); camera.up.set(0, 1, 0); camera.lookAt(camLook); camera.updateMatrixWorld();
    camFill.position.copy(camPos).add(new THREE.Vector3(0, 0.8, 0));
    if (!simOnly) { renderer.clear(); renderer.render(world.scene, camera); }
    if (photoReq) { photoReq = false; canvas.toBlob((b) => { if (b) save(b, 'pxb-photo-' + stamp2() + '.png'); }, 'image/png'); say2('PHOTO SAVED'); }
  };
}

// ---- main menu: your character on a stage to the right of the menu ----
let menuStage: { scene: THREE.Scene; cam: THREE.PerspectiveCamera; t: number; idle: string } | null = null;
{
  const sc = new THREE.Scene(); sc.background = new THREE.Color(0x0e0f11);
  const cam = new THREE.PerspectiveCamera(26, innerWidth / innerHeight, 0.05, 40);
  // back wall: big dark shards
  const c = document.createElement('canvas'); c.width = c.height = 1024; const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(560, 420, 60, 560, 520, 760); gr.addColorStop(0, '#26282b'); gr.addColorStop(1, '#09090a'); g.fillStyle = gr; g.fillRect(0, 0, 1024, 1024);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 26; i++) {
    const x = rnd() * 1024, y = rnd() * 1024, r = 120 + rnd() * 360, a0 = rnd() * 6.3, sh = 0.025 + rnd() * 0.06;
    g.fillStyle = `rgba(${rnd() < 0.5 ? '255,255,255' : '0,0,0'},${sh})`; g.beginPath();
    for (let k = 0; k < 3; k++) { const a = a0 + k * (1.6 + rnd() * 0.9); g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); } g.fill();
    if (rnd() < 0.35) { g.strokeStyle = 'rgba(255,255,255,.12)'; g.lineWidth = 2; g.stroke(); }
  }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, color: 0x8a8a8a })); wall.position.set(0.3, 1.2, -2.6); sc.add(wall);
  sc.add(new THREE.HemisphereLight(0xdfe6ee, 0x1a1b1e, 1.1));
  const key = new THREE.DirectionalLight(0xffffff, 2.4); key.position.set(-1.6, 2.4, 2.2); sc.add(key);
  const rim = new THREE.DirectionalLight(0xffffff, 2.2); rim.position.set(1.8, 2.0, -2.2); sc.add(rim);
  sc.environment = world.scene.environment;
  menuStage = { scene: sc, cam, t: 0, idle: '' };
}
const menuDiag = () => (innerWidth < innerHeight ? 0 : Math.min(innerWidth * 0.56, 760) * 0.89 / innerWidth);
function menuFrame(dt: number) {
  const st = menuStage!; st.t += dt;
  const av = replay.avatarBody;
  if (av) {
    if (av.root.parent !== st.scene) { st.scene.add(av.root); av.root.position.set(0, 0, 0); av.root.visible = true; replay.setKit(kit); }
    const idle = av.clipNames().includes('idle') ? 'idle' : av.clipNames()[0]; if (st.idle !== idle) { st.idle = idle; av.play(idle, 0.2, 1); }
    av.root.rotation.y = 0.12 + Math.sin(st.t * 0.4) * 0.05;
    av.update(dt, 0, 0);
  }
  // frame her in the space right of the menu panel
  const w = innerWidth, h = innerHeight, cam = st.cam;
  cam.aspect = w / h; cam.position.set(0.15, 1.32, 3.2); cam.lookAt(0.15, 1.05, 0);
  const shift = (menuDiag() + (1 - menuDiag()) / 2 - 0.5) * w;
  cam.setViewOffset(w, h, -shift, 0, w, h); cam.updateProjectionMatrix();
  renderer.setScissorTest(false); renderer.setViewport(0, 0, w, h);
  renderer.render(st.scene, cam);
}
function closeMenuStage() {
  const av = replay.avatarBody;
  if (av) { world.scene.add(av.root); av.root.visible = false; }
  menuStage = null;
}
{
  const tune = $('tune'), msg = $('mnuMsg');
  const say = (t: string) => { msg.textContent = t; msg.style.opacity = '1'; setTimeout(() => (msg.style.opacity = '0'), 2200); };
  const openPanel = (to?: string) => {
    tune.style.display = 'block';
    if (to) { const h = [...tune.querySelectorAll('h2')].find((x) => x.textContent === to); if (h) tune.scrollTop = (h as HTMLElement).offsetTop - 8; } else tune.scrollTop = 0;
  };
  $('mnuGear').addEventListener('click', () => openPanel('MODEL'));
  $('mnuSet').addEventListener('click', () => openPanel());
  $('mnuObs').addEventListener('click', () => { location.href = location.pathname + '?botduel&diff=hard&observe'; });
  $('mnuExit').addEventListener('click', () => { window.close(); setTimeout(() => say('CLOSE THE TAB / APP TO EXIT'), 150); });
  $('mnuHow').addEventListener('click', () => $('howTo').classList.add('on'));
  $('howClose').addEventListener('click', () => $('howTo').classList.remove('on'));
  // key hints on the web version, and keyboard: ↑ ↓ to pick, Enter to go, G / S shortcuts
  const items = [...document.querySelectorAll<HTMLButtonElement>('.mnu')];
  for (const b of items) { const k = document.createElement('i'); k.className = 'kh'; k.textContent = b.dataset.key ?? ''; b.append(k); }
  let at = -1;
  const mark = () => items.forEach((b, i) => b.classList.toggle('sel', i === at));
  items.forEach((b, i) => b.addEventListener('mouseenter', () => { at = i; mark(); }));
  addEventListener('keydown', (e) => {
    if (!document.body.classList.contains('menu') || tune.style.display === 'block') return;
    if (e.key === 'ArrowDown') { at = (at + 1) % items.length; mark(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { at = (at - 1 + items.length) % items.length; mark(); e.preventDefault(); }
    else if (e.key === 'Enter') { (items[at] ?? items[0]).click(); e.preventDefault(); }
    else if (e.key === 'g' || e.key === 'G') items[1].click();
    else if (e.key === 's' || e.key === 'S') items[2].click();
    else if (e.key === 'o' || e.key === 'O') $('mnuObs').click();
  });
}

// ---- paint on your goggles: a ball breaking on your hopper's edge sprays the lens; it fades away ----
const flakeCv = document.createElement('canvas');
flakeCv.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:3;opacity:0;transition:opacity 4s ease-in 1.2s';
document.body.append(flakeCv);
let flakeClear = 0;
function goggleSpray(color?: THREE.Color) {
  const W = flakeCv.width = Math.round(innerWidth * Math.min(2, devicePixelRatio)), H = flakeCv.height = Math.round(innerHeight * Math.min(2, devicePixelRatio));
  const g = flakeCv.getContext('2d')!, c = (color ?? new THREE.Color(0xffd23a)).clone();
  const css = (a: number, k = 1) => `rgba(${Math.round(c.r * 255 * k)},${Math.round(c.g * 255 * k)},${Math.round(c.b * 255 * k)},${a})`;
  // from low on the side your hopper is, spraying up and across the lens
  const ox = W * (0.62 + Math.random() * 0.12), oy = H * (0.95 + Math.random() * 0.1), U = Math.min(W, H);
  for (let i = 0; i < 70; i++) {
    const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.2, dist = Math.pow(Math.random(), 0.7) * U * 0.9;
    const x = ox + Math.cos(ang) * dist * 1.2, y = oy + Math.sin(ang) * dist, rr = Math.max(1.5, (1 - dist / U) * U * 0.018 * (0.3 + Math.random()));
    g.fillStyle = css(0.55 + Math.random() * 0.4, 0.8 + Math.random() * 0.3);
    g.beginPath(); g.ellipse(x, y, rr * (1 + Math.random() * 0.8), rr, ang, 0, Math.PI * 2); g.fill();
    if (rr > U * 0.008 && Math.random() < 0.5) { g.fillStyle = css(0.5); g.fillRect(x - rr * 0.15, y, rr * 0.3, rr * (2 + Math.random() * 5)); } // a little run
  }
  // a few larger smears near the hopper
  for (let i = 0; i < 4; i++) { g.fillStyle = css(0.7, 0.9); g.beginPath(); g.ellipse(ox + (Math.random() - 0.5) * U * 0.25, oy - Math.random() * U * 0.25, U * (0.03 + Math.random() * 0.05), U * (0.02 + Math.random() * 0.03), Math.random() * 3, 0, Math.PI * 2); g.fill(); }
  flakeCv.style.transition = 'none'; flakeCv.style.opacity = '1';
  void flakeCv.offsetWidth; // apply that before fading out
  flakeCv.style.transition = 'opacity 4s ease-in 1.2s'; flakeCv.style.opacity = '0';
  clearTimeout(flakeClear); flakeClear = window.setTimeout(() => g.clearRect(0, 0, W, H), 5600);
  sfx.hit?.();
}

// ---- problems on a device: any script error shows in a small box; ?debug adds a live input readout ----
{
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:99;max-width:70vw;font:11px/1.35 ui-monospace,monospace;color:#fff;background:#000c;padding:6px 8px;white-space:pre-wrap;pointer-events:none;display:none';
  document.body.append(box);
  const errs: string[] = [];
  const show = (m: string) => { if (errs.length > 4 || errs.includes(m)) return; errs.push(m); box.style.display = 'block'; };
  addEventListener('error', (e) => show('ERR ' + (e.message || e.error) + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno));
  addEventListener('unhandledrejection', (e) => show('REJ ' + String((e as PromiseRejectionEvent).reason)));
  const dbg = new URLSearchParams(location.search).has('debug');
  if (dbg) box.style.display = 'block';
  setInterval(() => {
    if (!dbg && !errs.length) return;
    const d = input.dbg;
    box.textContent = errs.join('\n') + (dbg ? `${errs.length ? '\n' : ''}touch start ${d.starts} (ui ${d.ui}) move ${d.moves} end ${d.ends} last ${d.last}\nclaimed stick ${d.stick} look ${d.look} fire ${d.fire} stale ${d.stale} maxStick ${d.maxStick.toFixed(2)} cancels ${d.cancels} stickHeldFrames ${d.stickFrames} framesWithTouch ${d.touchFrames} stickId ${d.stickId} lastStickEnd ${d.stickLost} scrollY ${Math.round(scrollY)} docH ${document.documentElement.scrollHeight} readMax ${d.readMax.toFixed(2)} lookPx ${Math.round(d.maxLook)}\nBUILD b10 | frames ${dbgFrames} round ${round} mode ${player.mode} canFire ${player.canFire} vis ${document.visibilityState} inner ${innerWidth}x${innerHeight} dpr ${devicePixelRatio} vv ${(window.visualViewport?.scale ?? 1).toFixed(2)}\nBUILD b10 | gl lost ${renderer.getContext().isContextLost()} tex ${renderer.info.memory.textures} geo ${renderer.info.memory.geometries} progs ${renderer.info.programs?.length ?? '?'} lite ${(() => { try { return localStorage.getItem(LITE_KEY) ? 'on' : 'off'; } catch { return '?'; } })()}\nBUILD b10 | game sees move max ${maxMv.toFixed(2)} (last ${lastMv}) | fireFrames ${fireSeen} blocked: canFire ${blockCan} cooldown ${blockCool} hopper ${blockHop}\nSHOTS ${shotsFired} WALKED ${walked.toFixed(1)}m\n${input.dbgState} touchActive ${input.touchActive}\nstarted ${started} round ${round} mode ${player.mode} canFire ${player.canFire} hopper ${hopper}\n${innerWidth}x${innerHeight} ${navigator.userAgent.slice(0, 80)}` : '');
  }, 250);
}
(window as unknown as { __pxbBoot?: number }).__pxbBoot = 1;
