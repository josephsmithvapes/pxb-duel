// Practice opponent: tucks behind a bunker and pops out to either side.
// Greybox stand-in until the real bot (exposure-aware) and online play.
import * as THREE from 'three';
import { segmentCapsule, type HitTarget } from './paint';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const B = (root: THREE.Object3D, n: string) => root.getObjectByName('mixamorig' + n) as THREE.Bone;
/** The practice opponent's body: the player character, animated from the retargeted clips, marker in hand. */
class BotBody {
  root = new THREE.Group();
  private mixer: THREE.AnimationMixer;
  private actions = new Map<string, THREE.AnimationAction>();
  private cur: THREE.AnimationAction | null = null;
  private spine: THREE.Bone | null;
  private mats: THREE.MeshStandardMaterial[] = [];
  constructor(gltf: { scene: THREE.Object3D; animations: THREE.AnimationClip[] }, marker: THREE.Object3D) {
    const char = gltf.scene;
    // real-world height
    const h = new THREE.Box3().setFromObject(char).getSize(new THREE.Vector3()).y || 1;
    char.scale.setScalar(1.72 / h);
    this.root.add(char);
    char.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.frustumCulled = false; const mat = (m.material as THREE.MeshStandardMaterial).clone(); m.material = mat; this.mats.push(mat); }
    });
    this.mixer = new THREE.AnimationMixer(char);
    for (const c of gltf.animations) this.actions.set(c.name, this.mixer.clipAction(c));
    for (const n of ['death_from_the_front', 'death_from_front_headshot', 'death_from_the_back']) {
      const a = this.actions.get(n); if (a) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
    }
    this.spine = B(char, 'Spine1');

    // marker in the right hand: grip at the palm, barrel toward the left hand, measured in the aiming pose
    const rh = B(char, 'RightHand'), lh = B(char, 'LeftHand'), rf = B(char, 'RightHandMiddle1');
    this.play('idle_aiming', 0); this.mixer.update(0.01); this.root.updateMatrixWorld(true);
    const gun = new THREE.Group(); marker.rotation.y = -Math.PI / 2; gun.add(marker); // barrel along +Z
    marker.updateMatrixWorld(true);
    const g = marker.getObjectByName('Grip'); const grip = g ? g.position.clone().applyMatrix4(marker.matrix) : new THREE.Vector3();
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
    this.play('idle', 0);
  }

  play(name: string, fade = 0.2) {
    const a = this.actions.get(name); if (!a || a === this.cur) return;
    a.reset().setEffectiveWeight(1).play();
    if (this.cur) this.cur.crossFadeTo(a, fade, false);
    this.cur = a;
  }

  update(dt: number, flinch: number, flash: number) {
    this.mixer.update(dt);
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

  constructor(scene: THREE.Scene, private homeX: number, homeZ: number, private peekDist = 0.95) {
    const mat = new THREE.MeshToonMaterial({ color: 0x2c4f86 });
    this.body = new THREE.Mesh(new THREE.CapsuleGeometry(0.27, 1.15, 6, 12), mat);
    this.body.position.y = 0.85;
    const mask = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.16, 0.12), new THREE.MeshToonMaterial({ color: 0x111111 }));
    mask.position.set(0, 1.55, 0.2);
    const hopper = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 0.26), new THREE.MeshToonMaterial({ color: 0xeeeeee }));
    hopper.position.set(-0.12, 1.4, 0.38);
    this.group.add(this.body, mask, hopper);
    this.group.position.set(homeX, 0, homeZ);
    scene.add(this.group);
    // swap the greybox for the character once she loads
    const ld = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    Promise.all([ld.loadAsync('models/player_f.glb'), ld.loadAsync('models/marker_tp.glb')]).then(([c, m]) => {
      this.char = new BotBody(c, m.scene);
      for (const o of [this.body, mask, hopper]) o.visible = false;
      this.group.add(this.char.root);
    }).catch((e) => console.warn('bot character failed to load', e));
  }
  private char: BotBody | null = null;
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
        if (this.dead <= 0) { this.offset = 0; this.target = 0; this.out = false; this.timer = 1; }
      } else {
        // strafe out / back, aim while out, rifle idle while tucked
        const moving = Math.abs(this.target - this.offset) > 0.03;
        // her own left/right: she faces you, so moving +x on the field is her left when you're at +z
        const facingSign = Math.sign(faceZ - this.group.position.z) || 1;
        const dirX = Math.sign(this.target - this.offset) * facingSign;
        this.char.play(moving ? (dirX > 0 ? 'walk_left' : 'walk_right') : this.out ? 'idle_aiming' : 'idle', 0.15);
      }
      this.char.update(dt, this.flinch, this.flash);
    }
  }
  private dead = 0;

  testSegment(a: THREE.Vector3, b: THREE.Vector3, r: number) {
    if (this.dead > 0) return null; // already down
    const p = this.group.position;
    return segmentCapsule(a, b, r, p.x, p.z, 0.3, 1.6, 0.27);
  }

  onHit() {
    if (this.dead > 0) return;
    this.hits++; this.flash = 1; this.onHitCb?.();
    if (this.char) { this.dead = 3; this.target = this.offset; this.char.play(['death_from_the_front', 'death_from_front_headshot'][Math.floor(Math.random() * 2)], 0.1); }
    else this.flinch = 1;
  }
}
