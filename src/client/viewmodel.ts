// First-person arms + marker. Drawn in its own pass so it never clips into bunkers.
// The .glb's origin is the eye, facing -Z (see FP_Viewmodel_TwoHandHold export).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { HandRig, loadSavedAnchors, blendAnchor, type Anchors, type Anchor } from './handrig';
import { defaultPoses, loadSavedPoses, poseFor, type GunPoses, type PoseAction } from './gunposes';

export interface VMTune { x: number; y: number; z: number; rx: number; ry: number; rz: number; scale: number; tilt: number }
export const DEFAULT_TUNE: VMTune = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, scale: 1, tilt: 0 };

export class Viewmodel {
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  private pivot = new THREE.Group(); // tuning offsets
  private motion = new THREE.Group(); // procedural sway / bob
  private cant = new THREE.Group(); // rolls the marker about its own barrel line
  private inner = new THREE.Group();
  private mixer?: THREE.AnimationMixer;
  tune: VMTune = { ...DEFAULT_TUNE };
  loaded = false;
  rig?: HandRig;
  private gltfRoot?: THREE.Object3D;
  /** anchors from the editor (or bundled file); null = defaults from the hold pose */
  pendingAnchors: Anchors | null = loadSavedAnchors();
  private swayX = 0; private swayY = 0; private bobT = 0;
  private sprintBlend = 0;
  private tuck = 0; private sw = 0; private peek = 0;
  private barrel?: THREE.Object3D; private tipLocal = new THREE.Vector3(); private measured = false;

  constructor(fov: number, aspect: number) {
    this.camera = new THREE.PerspectiveCamera(fov, aspect, 0.01, 10);
    this.scene.add(new THREE.HemisphereLight(0xeef6ff, 0x405040, 2.0));
    const key = new THREE.DirectionalLight(0xffffff, 1.8); key.position.set(-1, 2, 1); this.scene.add(key);
    this.scene.add(this.camera);
    this.camera.add(this.pivot); this.pivot.add(this.motion); this.motion.add(this.cant); this.cant.add(this.inner);
  }

  async load(url: string) {
    const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.loadAsync(url);
    gltf.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.frustumCulled = false; } });
    this.inner.add(gltf.scene); this.gltfRoot = gltf.scene;
    if (gltf.animations.length) {
      this.mixer = new THREE.AnimationMixer(gltf.scene);
      const clip = gltf.animations.find((a) => a.name === 'hold_two_hand') ?? gltf.animations[0];
      this.mixer.clipAction(clip).play();
    }
    const barrel = gltf.scene.getObjectByName('barrel');
    this.barrel = barrel && ((barrel as THREE.Mesh).isMesh ? barrel : barrel.getObjectByProperty('isMesh', true));
    this.loaded = true;
  }

  /** Find the barrel tip and the cant pivot once the hold pose has placed the marker. */
  private measure() {
    const mesh = this.barrel as THREE.Mesh;
    this.camera.updateMatrixWorld(true);
    const g = mesh.geometry; g.computeBoundingBox();
    const bb = g.boundingBox!, size = bb.getSize(new THREE.Vector3()), c = bb.getCenter(new THREE.Vector3());
    const ax = size.x >= size.y && size.x >= size.z ? 'x' : size.y >= size.z ? 'y' : 'z';
    const a = c.clone(), b = c.clone(); a[ax] = bb.min[ax]; b[ax] = bb.max[ax];
    const wa = a.clone().applyMatrix4(mesh.matrixWorld), wb = b.clone().applyMatrix4(mesh.matrixWorld);
    const tip = wa.z < wb.z ? wa : wb, back = wa.z < wb.z ? wb : wa; // more negative z = further forward
    this.tipLocal.copy(wa.z < wb.z ? a : b);
    // cant pivot: on the barrel line, back toward the body under the hopper
    const pivot = back.clone().lerp(tip, -0.35).add(new THREE.Vector3(0, -0.04, 0));
    this.cant.position.copy(pivot); this.inner.position.copy(pivot).multiplyScalar(-1);
    this.measured = true;
  }

  private afterPose = false;
  // marker poses (rest / peeks, per bunker), set in the anchor editor; the hands follow via IK
  poses: GunPoses | null = null;
  private poseKind: string | null = null; private poseAction: PoseAction = 'rest'; private poseTo: PoseAction | null = null; private poseT = 0;
  private freeW = 0; private freeHand: Anchor | null = null;
  private curPos = new THREE.Vector3(); private curQuat = new THREE.Quaternion(); private poseInit = false;
  private gripPivot = new THREE.Vector3();
  /** Pose to show; with `to` and `t`, blend between two poses (look start -> look out). */
  setPose(kind: string | null, action: PoseAction, to: PoseAction | null = null, t = 0) { this.poseKind = kind; this.poseAction = action; this.poseTo = to; this.poseT = t; }

  private setupPoses() {
    const rig = this.rig!;
    this.gripPivot.copy(new THREE.Vector3(...rig.anchors.R.pos).applyMatrix4(rig.gun.matrix)); // right grip in root space
    const lq = rig.gun.quaternion.clone().multiply(new THREE.Quaternion(...rig.anchors.L.quat)); // left grip, root space
    const defs = defaultPoses(rig.gun, this.barrel as THREE.Mesh, this.gripPivot, lq);
    this.poses = { ...defs, ...(loadSavedPoses() ?? {}) };
  }

  private applyPose(dt: number) {
    const rig = this.rig!, p = poseFor(this.poses!, this.poseKind, this.poseAction);
    const p2 = this.poseTo ? poseFor(this.poses!, this.poseKind, this.poseTo) : p;
    const tp = new THREE.Vector3(...p.pos).lerp(new THREE.Vector3(...p2.pos), this.poseT);
    const tq = new THREE.Quaternion(...p.quat).slerp(new THREE.Quaternion(...p2.quat), this.poseT);
    // free left hand (braced on the bunker) for the look poses
    const h1 = p.hand, h2 = p2.hand;
    if (h1 || h2) {
      const a = h1 ?? h2!, b = h2 ?? h1!;
      const hp = new THREE.Vector3(...a.pos).lerp(new THREE.Vector3(...b.pos), this.poseT);
      const hq = new THREE.Quaternion(...a.quat).slerp(new THREE.Quaternion(...b.quat), this.poseT);
      this.freeHand = { ...blendAnchor(a, b, this.poseT), pos: [hp.x, hp.y, hp.z], quat: [hq.x, hq.y, hq.z, hq.w] };
    }
    this.freeW += ((h1 || h2 ? 1 : 0) - this.freeW) * (1 - Math.exp(-14 * dt));
    rig.free.L = this.freeHand && this.freeW > 0.001 ? { anchor: this.freeHand, w: this.freeW } : null;
    if (!this.poseInit) { this.curPos.copy(tp); this.curQuat.copy(tq); this.poseInit = true; }
    const k = 1 - Math.exp(-16 * dt);
    this.curPos.lerp(tp, k); this.curQuat.slerp(tq, k);
    // extra barrel tilt from the settings panel, about the right grip
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(this.tune.tilt));
    rig.gun.position.copy(this.curPos).sub(this.gripPivot).applyQuaternion(q).add(this.gripPivot);
    rig.gun.quaternion.copy(q).multiply(this.curQuat);
  }

  private lastDt = 1 / 60;
  solveHands() {
    if (!this.rig || !this.afterPose) return;
    if (!this.poses) this.setupPoses();
    this.applyPose(this.lastDt);
    this.camera.updateMatrixWorld(true); this.rig.solve();
  }

  fired() { /* markers barely move when they fire: no recoil kick, the puff at the muzzle sells the shot */ }

  /** Barrel tip in eye space (camera-relative), from the actual marker model. */
  muzzleEye(out: THREE.Vector3): THREE.Vector3 {
    if (!this.barrel || !this.measured) return out.set(0.13, -0.16, -0.55);
    this.camera.updateMatrixWorld(true);
    return out.copy(this.tipLocal).applyMatrix4(this.barrel.matrixWorld);
  }

  update(dt: number, lookDX: number, lookDY: number, speed: number, sprinting: boolean, lean: number, sliding: boolean, tucked = 0, switching = false, peekSide = 0) {
    this.mixer?.update(dt);
    this.lastDt = dt;
    if (this.barrel && !this.measured && this.mixer) {
      this.measure();
      // hold pose applied: switch to hands-on-anchors and stop the baked clip
      try { this.rig = new HandRig(this.gltfRoot!); this.rig.setAnchors(this.pendingAnchors); this.mixer = undefined; } // drop the clip without stop(): stop() would snap bones back to the T-pose
      catch (e) { console.warn('hand rig unavailable, keeping baked pose', e); }
    }
    const t = this.tune;
    this.pivot.position.set(t.x, t.y, t.z);
    this.pivot.rotation.set(THREE.MathUtils.degToRad(t.rx), THREE.MathUtils.degToRad(t.ry), THREE.MathUtils.degToRad(t.rz));
    this.pivot.scale.setScalar(t.scale);

    // sway lags behind the look direction, then settles
    this.swayX += (-lookDX * 0.9 - this.swayX) * Math.min(1, dt * 9);
    this.swayY += (-lookDY * 0.9 - this.swayY) * Math.min(1, dt * 9);
    this.bobT += dt * (speed > 0.3 ? 2 + speed * 1.4 : 0);
    const bobAmt = Math.min(1, speed / 7) * (sliding ? 0 : 1);
    this.sprintBlend += ((sprinting ? 1 : 0) - this.sprintBlend) * Math.min(1, dt * 8);
    // tucked behind cover the marker is pulled in tight; hand switch dips it to the left
    this.tuck += (tucked - this.tuck) * Math.min(1, dt * 14);
    this.sw += ((switching ? 1 : 0) - this.sw) * Math.min(1, dt * 20);
    // peeking: show as little as possible. Pull the marker in to the centre line and cant the
    // hopper in toward the cover (out the right edge -> hopper tilts left, and the reverse).
    this.peek += (peekSide - this.peek) * Math.min(1, dt * 16);
    const pr = Math.max(0, this.peek), pl = Math.max(0, -this.peek);

    const m = this.motion;
    m.position.set(
      Math.sin(this.bobT) * 0.012 * bobAmt + this.swayX * 0.05 + this.sprintBlend * 0.04 - this.tuck * 0.03 - this.sw * 0.08,
      -Math.abs(Math.cos(this.bobT)) * 0.012 * bobAmt + this.swayY * 0.05 - this.sprintBlend * 0.07 - (sliding ? 0.05 : 0) - this.tuck * 0.06 - this.sw * 0.05,
      this.tuck * 0.05,
    );
    this.cant.rotation.z = 0; void pr; void pl; // peeks now come from the marker poses
    this.afterPose = true;
    m.rotation.set(
      -this.sprintBlend * 0.35 + this.tuck * 0.25,
      this.swayX * 0.6 + this.sprintBlend * 0.5,
      this.swayX * 0.4 + this.sw * 0.5,
    );
  }
}
