// Practice opponent: tucks behind a bunker and pops out to either side.
// Greybox stand-in until the real bot (exposure-aware) and online play.
import * as THREE from 'three';
import { segmentCapsule, type HitTarget } from './paint';
import { BUNKERS } from '../shared/field';
import { applyKit, DESIGNS, PANTS_DESIGNS, type Kit, type DesignId, type PantsDesignId } from './kits';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const B = (root: THREE.Object3D, n: string) => root.getObjectByName('mixamorig' + n) as THREE.Bone;
/** The practice opponent's body: the player character, animated from the retargeted clips, marker in hand. */
/** Bot setup saved from the clip viewer (same origin, so the game picks it up). */
export const BOT_GRIP_KEY = 'pxb.botgrip.v1', BOT_MOVES_KEY = 'pxb.botmoves.v1';
export type BotState = 'tucked' | 'aim' | 'strafeL' | 'strafeR' | 'death';
export const BOT_STATES: Record<BotState, { label: string; clip: string; speed: number }> = {
  tucked: { label: 'TUCKED', clip: 'idle', speed: 1 },
  aim: { label: 'AIMING (PEEKED OUT)', clip: 'idle_aiming', speed: 1 },
  strafeL: { label: 'STEP OUT LEFT', clip: 'walk_left', speed: 1 },
  strafeR: { label: 'STEP OUT RIGHT', clip: 'walk_right', speed: 1 },
  death: { label: 'HIT / ELIMINATED', clip: 'death_from_the_front', speed: 1 },
};
export type BotMoves = Record<BotState, { clip: string; speed: number }>;
export function loadBotMoves(): BotMoves {
  const d = Object.fromEntries(Object.entries(BOT_STATES).map(([k, v]) => [k, { clip: v.clip, speed: v.speed }])) as BotMoves;
  try { const s = localStorage.getItem(BOT_MOVES_KEY); if (s) Object.assign(d, JSON.parse(s)); } catch { /* storage unavailable */ }
  return d;
}
export function loadBotGrip(): { pos: number[]; quat: number[] } | null {
  try { const s = localStorage.getItem(BOT_GRIP_KEY); return s ? JSON.parse(s) : null; } catch { return null; }
}

export class BotBody {
  root = new THREE.Group();
  private mixer: THREE.AnimationMixer;
  private actions = new Map<string, THREE.AnimationAction>();
  private cur: THREE.AnimationAction | null = null;
  private spine: THREE.Bone | null;
  private spines: THREE.Bone[] = [];
  private mats: THREE.MeshStandardMaterial[] = [];
  constructor(gltf: { scene: THREE.Object3D; animations: THREE.AnimationClip[] }, marker: THREE.Object3D) {
    const char = gltf.scene;
    // real-world height
    const h = new THREE.Box3().setFromObject(char).getSize(new THREE.Vector3()).y || 1;
    char.scale.setScalar(1.72 / h);
    this.root.add(char);
    char.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.frustumCulled = false; m.castShadow = true; const mat = (m.material as THREE.MeshStandardMaterial).clone(); m.material = mat; this.mats.push(mat); }
    });
    this.mixer = new THREE.AnimationMixer(char);
    for (const c of gltf.animations) this.actions.set(c.name, this.mixer.clipAction(c));
    for (const n of ['death_from_the_front', 'death_from_front_headshot', 'death_from_the_back']) {
      const a = this.actions.get(n); if (a) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
    }
    this.spine = B(char, 'Spine1');
    this.spines = ['Spine', 'Spine1', 'Spine2', 'Neck'].map((n) => B(char, n)).filter(Boolean);

    // marker in the right hand: grip at the palm, barrel toward the left hand, measured in the aiming pose
    const rh = B(char, 'RightHand'), lh = B(char, 'LeftHand'), rf = B(char, 'RightHandMiddle1');
    this.play('idle_aiming', 0); this.mixer.update(0.01); this.root.updateMatrixWorld(true);
    const gun = new THREE.Group(); marker.rotation.y = -Math.PI / 2; gun.add(marker); // barrel along +Z
    marker.updateMatrixWorld(true);
    // grip just under the trigger, measured on the marker model (its marker node gets pruned by the optimizer)
    const g = marker.getObjectByName('Grip');
    const grip = (g ? g.position.clone() : new THREE.Vector3(-0.17, 0.08, 0.0)).applyMatrix4(marker.matrix);
    const R = rh.getWorldPosition(new THREE.Vector3()), L = lh.getWorldPosition(new THREE.Vector3()), F = rf.getWorldPosition(new THREE.Vector3());
    const palm = R.clone().lerp(F, 0.6);
    const fwd = L.clone().sub(palm).normalize();
    const up = new THREE.Vector3(0, 1, 0); const right = new THREE.Vector3().crossVectors(up, fwd).normalize(); up.crossVectors(fwd, right);
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, fwd));
    const world = new THREE.Matrix4().compose(palm.clone().sub(grip.clone().add(new THREE.Vector3(0, -0.05, 0)).applyQuaternion(q)), q, new THREE.Vector3(1, 1, 1));
    // into the hand bone's space (undo the character scale so the marker stays real size)
    const local = rh.matrixWorld.clone().invert().multiply(world);
    local.decompose(gun.position, gun.quaternion, gun.scale);
    rh.add(gun);
    this.gun = gun; this.autoGrip = { pos: gun.position.clone(), quat: gun.quaternion.clone() };
    const saved = loadBotGrip();
    if (saved) { gun.position.fromArray(saved.pos); gun.quaternion.fromArray(saved.quat); }
    this.play('idle', 0);
  }

  gun!: THREE.Object3D;
  /** the grip worked out from her hands, for resetting */
  autoGrip!: { pos: THREE.Vector3; quat: THREE.Quaternion };
  clipNames() { return [...this.actions.keys()]; }
  play(name: string, fade = 0.2, speed = 1, once = false) {
    const a = this.actions.get(name); if (!a) return;
    a.timeScale = speed;
    if (once) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
    if (a === this.cur) return;
    a.reset().setEffectiveWeight(1).play();
    if (this.cur) this.cur.crossFadeTo(a, fade, false);
    this.cur = a;
  }

  /** lean: -1..1 in world terms along `side` (unit, horizontal): tilt the upper body out past the edge */
  update(dt: number, flinch: number, flash: number, lean = 0, side?: THREE.Vector3) {
    this.mixer.update(dt);
    if (side && Math.abs(lean) > 0.001) {
      const up = new THREE.Vector3(0, 1, 0), axis = new THREE.Vector3().crossVectors(up, side).normalize();
      // spread the tilt over the spine; neck counters a little so the head stays level-ish
      const share = [0.35, 0.35, 0.3, -0.25];
      this.root.updateMatrixWorld(true);
      this.spines.forEach((b, i) => {
        const qw = new THREE.Quaternion().setFromAxisAngle(axis, lean * 0.8 * share[i]);
        const bw = b.getWorldQuaternion(new THREE.Quaternion());
        const pw = b.parent!.getWorldQuaternion(new THREE.Quaternion()).invert();
        b.quaternion.copy(pw.multiply(qw.multiply(bw)));
        b.updateMatrixWorld(true);
      });
    }
    // a quick flinch on top of whatever is playing
    if (this.spine && flinch > 0) this.spine.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-flinch * 0.35, 0, 0)));
    for (const m of this.mats) m.emissive.setRGB(flash, flash * 0.3, flash * 0.6);
  }
}

export class PeekBot implements HitTarget {
  group = new THREE.Group();
  private body: THREE.Mesh;
  private offset = 0; private target = 0; private timer = 1.5; private out = false;
  private flash = 0;
  hits = 0;
  onHitCb?: () => void;

  constructor(scene: THREE.Scene, private homeX: number, homeZ: number, private peekDist = 0.35) {
    const mat = new THREE.MeshToonMaterial({ color: 0x2c4f86 });
    this.body = new THREE.Mesh(new THREE.CapsuleGeometry(0.27, 1.15, 6, 12), mat);
    this.body.position.y = 0.85;
    const mask = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.16, 0.12), new THREE.MeshToonMaterial({ color: 0x111111 }));
    mask.position.set(0, 1.55, 0.2);
    const hopper = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 0.26), new THREE.MeshToonMaterial({ color: 0xeeeeee }));
    hopper.position.set(-0.12, 1.4, 0.38);
    this.group.add(this.body, mask, hopper);
    // tuck in behind the middle of the nearest bunker; peeks step to just inside its edge
    const near = BUNKERS.reduce((a, b) => (Math.hypot(b.x - homeX, b.z - homeZ) < Math.hypot(a.x - homeX, a.z - homeZ) ? b : a));
    if (Math.hypot(near.x - homeX, near.z - homeZ) < 2.5) {
      this.homeX = near.x;
      this.peekDist = Math.max(0.2, near.hx - 0.05); // step to the edge; the lean puts head, shoulder and marker out
      homeZ = near.z + Math.sign(homeZ - near.z || -1) * (near.hz + 0.45);
    }
    this.group.position.set(this.homeX, 0, homeZ);
    scene.add(this.group);
    // swap the greybox for the character once she loads
    const ld = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    Promise.all([ld.loadAsync('models/player_f.glb'), ld.loadAsync('models/marker_tp.glb')]).then(([c, m]) => {
      this.char = new BotBody(c, m.scene);
      applyKit(c.scene, this.kit);
      for (const o of [this.body, mask, hopper]) o.visible = false;
      this.group.add(this.char.root);
    }).catch((e) => console.warn('bot character failed to load', e));
  }
  private char: BotBody | null = null;
  /** which clip plays for each thing she does (set in the clip viewer) */
  moves = loadBotMoves();
  /** what she wears: the other team's kit (set by the game) */
  kit: Kit = { team: 'blue', design: 'chevron', number: 23, pants: 'bolt', combo: 0 };
  setKit(k: Kit) { this.kit = k; if (this.char) applyKit(this.char.root, k); }
  private time = 0; private flinch = 0;

  update(dt: number, faceX: number, faceZ: number) {
    if (this.dead <= 0) this.timer -= dt;
    if (this.timer <= 0 && this.dead <= 0) {
      if (this.out) { this.target = 0; this.out = false; this.timer = 0.9 + Math.random() * 1.8; }
      else { this.target = (Math.random() < 0.5 ? -1 : 1) * this.peekDist; this.out = true; this.timer = 0.5 + Math.random() * 0.8; }
    }
    const rate = this.out ? 1 / 0.15 : 1 / 0.1;
    const d = this.target - this.offset;
    this.offset += Math.sign(d) * Math.min(Math.abs(d), rate * this.peekDist * dt);
    this.group.position.x = this.homeX + this.offset;
    this.group.lookAt(faceX, 0, faceZ);
    this.flash = Math.max(0, this.flash - dt * 3);
    this.time += dt; this.flinch = Math.max(0, this.flinch - dt * 4);
    if (this.char) {
      if (this.dead > 0) {
        this.dead -= dt;
        if (this.dead <= 0) {
          this.offset = 0; this.target = 0; this.out = false; this.timer = 1;
          // back in with the next design in her team's set
          const ds = Object.keys(DESIGNS) as DesignId[];
          const ps = Object.keys(PANTS_DESIGNS) as PantsDesignId[];
          this.setKit({ ...this.kit, design: ds[(ds.indexOf(this.kit.design) + 1) % ds.length], pants: ps[(ps.indexOf(this.kit.pants) + 1) % ps.length] });
        }
      } else {
        // strafe out / back, aim while out, rifle idle while tucked
        const moving = Math.abs(this.target - this.offset) > 0.03;
        // her own left/right: she faces you, so moving +x on the field is her left when you're at +z
        const facingSign = Math.sign(faceZ - this.group.position.z) || 1;
        const dirX = Math.sign(this.target - this.offset) * facingSign;
        // tucked: rifle idle. Peeking: aim, a quick side-step to the edge, then lean the upper body out
        const mv = this.moves[this.out ? 'aim' : moving ? (dirX > 0 ? 'strafeL' : 'strafeR') : 'tucked'];
        this.char.play(mv.clip, 0.12, mv.speed);
      }
      this.lean += ((this.out && this.dead <= 0 ? Math.sign(this.target) : 0) - this.lean) * Math.min(1, dt * 12);
      this.char.update(dt, this.flinch, this.flash, this.lean, new THREE.Vector3(1, 0, 0));
    }
  }
  private dead = 0;
  /** -1..1 upper-body lean toward world +x */
  lean = 0;

  testSegment(a: THREE.Vector3, b: THREE.Vector3, r: number) {
    if (this.dead > 0) return null; // already down
    const p = this.group.position;
    const legs = segmentCapsule(a, b, r, p.x, p.z, 0.05, 0.85, 0.2);
    const top = segmentCapsule(a, b, r, p.x + this.lean * 0.32, p.z, 0.85, 1.75, 0.24);
    return legs === null ? top : top === null ? legs : Math.min(legs, top);
  }

  onHit() {
    if (this.dead > 0) return;
    this.hits++; this.flash = 1; this.onHitCb?.();
    if (this.char) { this.dead = 3; this.target = this.offset; this.char.play(this.moves.death.clip, 0.1, this.moves.death.speed, true); }
    else this.flinch = 1;
  }
}
