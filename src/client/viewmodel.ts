// First-person arms + marker. Drawn in its own pass so it never clips into bunkers.
// The .glb's origin is the eye, facing -Z (see FP_Viewmodel_TwoHandHold export).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { HandRig, loadSavedAnchors, blendAnchor, type Anchors, type Anchor } from './handrig';
import { defaultPoses, loadSavedPoses, poseFor, blendPose, mirrorAction, faceShift, DEFAULT_FACE_DIST, HAND_ON_BUNKER, type GunPoses, type GunPose, type PoseAction } from './gunposes';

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
  private gripPivot = new THREE.Vector3();
  /** Pose to show; with `to` and `t`, blend between two poses (look start -> look out). */
  private poseOff = false;
  setPose(kind: string | null, action: PoseAction, to: PoseAction | null = null, t = 0, off = false) { this.poseKind = kind; this.poseAction = action; this.poseTo = to; this.poseT = t; this.poseOff = off; }
  /** which hand holds the marker; the switch is animated */
  gunHand: 'R' | 'L' = 'R';
  /** eye-to-bunker distance for the current bunker */
  faceDist = DEFAULT_FACE_DIST;
  private handT = 0; // 0 = right-handed, 1 = left-handed
  private gunLat = new THREE.Matrix4(); // reflection across the marker's own symmetry plane
  private cur: { gun: THREE.Matrix4; R: THREE.Matrix4; L: THREE.Matrix4; fR: Anchor; fL: Anchor } | null = null;

  private setupPoses() {
    const rig = this.rig!;
    this.gripPivot.copy(new THREE.Vector3(...rig.anchors.R.pos).applyMatrix4(rig.gun.matrix)); // right grip in root space
    const lq = rig.gun.quaternion.clone().multiply(new THREE.Quaternion(...rig.anchors.L.quat)); // left grip, root space
    const defs = defaultPoses(rig.gun, this.barrel as THREE.Mesh, this.gripPivot, lq);
    this.poses = { ...defs, ...(loadSavedPoses() ?? {}) };
    // the marker's lateral axis = its thinnest extent in its own space
    const bb = new THREE.Box3(); const inv = new THREE.Matrix4().copy(rig.gun.matrixWorld).invert();
    rig.gun.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) { m.geometry.computeBoundingBox(); bb.union(m.geometry.boundingBox!.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld))); } });
    const size = bb.getSize(new THREE.Vector3()), c = bb.getCenter(new THREE.Vector3());
    const ax = size.x <= size.y && size.x <= size.z ? 0 : size.y <= size.z ? 1 : 2;
    const sc = new THREE.Vector3(1, 1, 1).setComponent(ax, -1);
    this.gunLat = new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(new THREE.Matrix4().makeScale(sc.x, sc.y, sc.z)).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  }

  private posed(action: PoseAction, to: PoseAction | null): GunPose {
    const get = (a: PoseAction) => {
      const p = poseFor(this.poses!, this.poseKind, a, this.poseOff);
      if (this.poseOff || !HAND_ON_BUNKER.includes(a)) return p;
      // hands on the bunker: move with the bunker as the head leans in
      const dz = faceShift(this.faceDist);
      return { ...p, pos: [p.pos[0], p.pos[1], p.pos[2] + dz] as [number, number, number], hand: p.hand && { ...p.hand, pos: [p.hand.pos[0], p.hand.pos[1], p.hand.pos[2] + dz] as [number, number, number] } };
    };
    const p = get(action);
    return to ? blendPose(p, get(to), this.poseT, blendAnchor) : p;
  }

  /** World (root-space) targets for the marker and both hands, right-handed. */
  private targets(p: GunPose) {
    const rig = this.rig!, M = (pos: number[], quat: number[]) => new THREE.Matrix4().compose(new THREE.Vector3(...pos), new THREE.Quaternion(...quat), new THREE.Vector3(1, 1, 1));
    const gun = M(p.pos, p.quat);
    const R = gun.clone().multiply(M(rig.anchors.R.pos, rig.anchors.R.quat));
    const L = p.hand ? M(p.hand.pos, p.hand.quat) : gun.clone().multiply(M(rig.anchors.L.pos, rig.anchors.L.quat));
    return { gun, R, L, fR: rig.anchors.R, fL: p.hand ?? rig.anchors.L };
  }

  /** The same hold mirrored to the left hand: marker in the left hand, right hand on the front grip. */
  private mirrored(t: ReturnType<Viewmodel['targets']>) {
    const rig = this.rig!, Mx = new THREE.Matrix4().makeScale(-1, 1, 1);
    return {
      gun: Mx.clone().multiply(t.gun).multiply(this.gunLat),
      R: Mx.clone().multiply(t.L).multiply(rig.handMirrorInv),
      L: Mx.clone().multiply(t.R).multiply(rig.handMirror),
      fR: t.fL, fL: t.fR,
    };
  }

  private applyPose(dt: number) {
    const rig = this.rig!;
    // marker to the other hand over the switch time
    const target = this.gunHand === 'L' ? 1 : 0;
    this.handT += Math.sign(target - this.handT) * Math.min(Math.abs(target - this.handT), dt / 0.35);
    const right = this.targets(this.posed(this.poseAction, this.poseTo));
    let goal = right;
    if (this.handT > 0.001) {
      const left = this.mirrored(this.targets(this.posed(mirrorAction(this.poseAction), this.poseTo ? mirrorAction(this.poseTo) : null)));
      goal = this.handT >= 0.999 ? left : blendTargets(right, left, smooth(this.handT));
    }
    // ease toward the goal so pose changes glide
    const k = this.cur ? 1 - Math.exp(-16 * dt) : 1;
    this.cur = this.cur ? blendTargets(this.cur, goal, k) : goal;
    // extra barrel tilt from the settings panel, about the holding hand
    const holder = this.handT > 0.5 ? this.cur.L : this.cur.R;
    const pivot = new THREE.Vector3().setFromMatrixPosition(holder);
    const tilt = new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
      .multiply(new THREE.Matrix4().makeRotationX(THREE.MathUtils.degToRad(this.tune.tilt)))
      .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
    const gun = tilt.clone().multiply(this.cur.gun), R = tilt.clone().multiply(this.cur.R), L = tilt.clone().multiply(this.cur.L);
    gun.decompose(rig.gun.position, rig.gun.quaternion, new THREE.Vector3());
    // both hands are driven by world targets here (blending between grips needs it)
    const asAnchor = (m: THREE.Matrix4, f: Anchor): Anchor => {
      const p = new THREE.Vector3(), q = new THREE.Quaternion(); m.decompose(p, q, new THREE.Vector3());
      return { ...f, pos: [p.x, p.y, p.z], quat: [q.x, q.y, q.z, q.w], on: true };
    };
    // left-handed: each hand copies the other hand's finger shape, mirrored joint by joint
    const lefty = this.handT > 0.5;
    rig.setHanded(smooth(this.handT));
    rig.free.R = { anchor: asAnchor(R, this.cur.fR), w: 1, mirrorFrom: lefty ? 'L' : undefined };
    rig.free.L = { anchor: asAnchor(L, this.cur.fL), w: 1, mirrorFrom: lefty ? 'R' : undefined };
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

const smooth = (t: number) => t * t * (3 - 2 * t);
type Targets = { gun: THREE.Matrix4; R: THREE.Matrix4; L: THREE.Matrix4; fR: Anchor; fL: Anchor };
function blendM(a: THREE.Matrix4, b: THREE.Matrix4, t: number) {
  const pa = new THREE.Vector3(), qa = new THREE.Quaternion(), pb = new THREE.Vector3(), qb = new THREE.Quaternion(), s = new THREE.Vector3();
  a.decompose(pa, qa, s); b.decompose(pb, qb, s);
  return new THREE.Matrix4().compose(pa.lerp(pb, t), qa.slerp(qb, t), new THREE.Vector3(1, 1, 1));
}
function blendTargets(a: Targets, b: Targets, t: number): Targets {
  return { gun: blendM(a.gun, b.gun, t), R: blendM(a.R, b.R, t), L: blendM(a.L, b.L, t), fR: blendAnchor(a.fR, b.fR, t), fL: blendAnchor(a.fL, b.fL, t) };
}
