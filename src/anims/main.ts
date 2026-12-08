// Clip viewer: plays every animation baked onto the player character.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { applyKit, loadKit, TEAMS, DESIGNS, PANTS_DESIGNS, COMBOS, type Kit, type TeamId, type DesignId, type PantsDesignId } from '../client/kits';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio)); renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x151b22);
const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 1.2));
const sun = new THREE.DirectionalLight(0xffffff, 2); sun.position.set(2, 4, 3); scene.add(sun);
const grid = new THREE.GridHelper(8, 16, 0x3a4a5a, 0x26323e); scene.add(grid);
const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.05, 50); camera.position.set(1.6, 1.4, 3.2);
const orbit = new OrbitControls(camera, renderer.domElement); orbit.target.set(0, 0.95, 0); orbit.update();
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });

let mixer: THREE.AnimationMixer | null = null; let current: THREE.AnimationAction | null = null;
const info = document.getElementById('info')!, list = document.getElementById('list')!;
new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).load('models/player_f.glb', (g) => {
  // scale to real height and dress in your kit
  const h0 = new THREE.Box3().setFromObject(g.scene).getSize(new THREE.Vector3()).y || 1; g.scene.scale.setScalar(1.72 / h0);
  scene.add(g.scene);
  let kit: Kit = loadKit(); applyKit(g.scene, kit);
  const kh = document.createElement('div'); kh.className = 'grp'; kh.textContent = 'KIT'; list.append(kh);
  for (const t of Object.keys(TEAMS) as TeamId[]) { const b = document.createElement('button'); b.textContent = TEAMS[t].label; b.onclick = () => { kit = { ...kit, team: t }; applyKit(g.scene, kit); }; list.append(b); }
  for (const d of Object.keys(DESIGNS) as DesignId[]) { const b = document.createElement('button'); b.textContent = DESIGNS[d].label; b.onclick = () => { kit = { ...kit, design: d }; applyKit(g.scene, kit); }; list.append(b); }
  for (const d of Object.keys(PANTS_DESIGNS) as PantsDesignId[]) { const b = document.createElement('button'); b.textContent = 'PANTS ' + PANTS_DESIGNS[d].label; b.onclick = () => { kit = { ...kit, pants: d }; applyKit(g.scene, kit); }; list.append(b); }
  COMBOS.forEach((c, i) => { const b = document.createElement('button'); b.textContent = 'COLOURS ' + c.label; b.onclick = () => { kit = { ...kit, combo: i }; applyKit(g.scene, kit); }; list.append(b); });
  (window as unknown as { __kit: unknown }).__kit = (k: Partial<Kit>) => { kit = { ...kit, ...k }; applyKit(g.scene, kit); };
  const box = new THREE.Box3().setFromObject(g.scene); info.textContent = `height ${box.getSize(new THREE.Vector3()).y.toFixed(2)} m · ${g.animations.length} clips`;
  mixer = new THREE.AnimationMixer(g.scene);
  const groups: Record<string, THREE.AnimationClip[]> = { 'RIFLE PACK': [], 'CUSTOM (MESHY)': [] };
  for (const c of g.animations) (c.name.startsWith('m_') ? groups['CUSTOM (MESHY)'] : groups['RIFLE PACK']).push(c);
  for (const [gname, clips] of Object.entries(groups)) {
    const h = document.createElement('div'); h.className = 'grp'; h.textContent = gname; list.append(h);
    for (const c of clips) {
      const b = document.createElement('button'); b.textContent = c.name.replace(/^m_/, '').replace(/_/g, ' ').toUpperCase() + `  ${c.duration.toFixed(1)}s`;
      b.onclick = () => play(c, b); list.append(b);
      if (c.name === 'idle_aiming') play(c, b);
    }
  }
  (window as unknown as { __an: unknown }).__an = { play: (n: string) => { const c = g.animations.find((x) => x.name === n); if (c) play(c, null); }, clips: g.animations.map((c) => c.name), mixer, camera, orbit };
});
function play(c: THREE.AnimationClip, b: HTMLButtonElement | null) {
  if (!mixer) return;
  const a = mixer.clipAction(c); a.reset().play();
  if (current && current !== a) current.crossFadeTo(a, 0.2, false);
  current = a;
  document.querySelectorAll('#list button').forEach((x) => x.classList.toggle('on', x === b));
}
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => { mixer?.update(clock.getDelta()); renderer.render(scene, camera); });
