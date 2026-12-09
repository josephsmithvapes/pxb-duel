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
    this.scene.add(new THREE.HemisphereLight(0xeef6ff, 0x302a28, 1.1));
    const key = new THREE.DirectionalLight(0xffe4d0, 2.2); key.position.set(-1, 2, 1); this.scene.add(key);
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
    this.addUpperArms().catch((e) => console.warn('upper arms', e));
  }

  /**
   * Upper arms (cut from model 2's sleeves) so the forearms don't end in mid-air when an elbow comes into view.
   * Each runs from a shoulder just beside and behind the eye down to the first-person elbow, stretched to fit every frame
   * (the first-person rig's own shoulders sit out in front of the face, so they can't be used).
   */
  private async addUpperArms() {
    let arms: THREE.SkinnedMesh | null = null;
    this.gltfRoot!.traverse((o) => { const m = o as THREE.SkinnedMesh; if (m.isSkinnedMesh && !arms) arms = m; });
    const fp = arms as THREE.SkinnedMesh | null; if (!fp) return;
    const data: Record<'Left' | 'Right', { v: number[][]; f: number[][] }> = await (await fetch('models/fp_upperarms.json')).json();
    const tex = await new THREE.TextureLoader().loadAsync('models/fp_sleeve.webp'); tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 });
    for (const side of ['Left', 'Right'] as const) {
      const elbow = fp.skeleton.bones.find((b) => b.name.replace(/[^A-Za-z]/g, '') === 'mixamorig' + side + 'ForeArm'); if (!elbow) continue;
      const d = data[side], pos = new Float32Array(d.v.length * 3), uv = new Float32Array(d.v.length * 2);
      d.v.forEach((v, k) => { pos.set([v[0], v[1], v[2]], k * 3); uv.set([v[3], v[4]], k * 2); });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      // no flaps (bits of armpit / chest that came with the sleeve), nothing past the elbow
      g.setIndex(d.f.filter((t) => t.every((i) => d.v[i][1] < 1.06 && Math.hypot(d.v[i][0], d.v[i][2]) < 1.7 + Math.max(0, 0.25 - d.v[i][1]) * 3)).flat()); g.computeVertexNormals();
      const m = new THREE.Mesh(g, mat); m.matrixAutoUpdate = false; m.frustumCulled = false; m.name = 'FP_UpperArm_' + side;
      this.scene.add(m);
      this.upper.push({ m, elbow, sx: side === 'Left' ? -1 : 1 });
    }
    this.upperArms = fp;
  }
  upperArms: THREE.SkinnedMesh | null = null;
  private upper: { m: THREE.Mesh; elbow: THREE.Object3D; sx: number }[] = [];
  /** where the shoulders are, in eye space (x out to the side, y down, z back) and how thick the arm is at the elbow */
  shoulder = { x: 0.2, y: -0.24, z: 0.06, radius: 0.045 };
  private placeUpperArms() {
    if (!this.upper.length) return;
    this.camera.updateMatrixWorld(true);
    const S = new THREE.Vector3(), E = new THREE.Vector3(), x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3();
    const fwd = new THREE.Vector3(0, 0, -1).transformDirection(this.camera.matrixWorld);
    for (const u of this.upper) {
      S.set(this.shoulder.x * u.sx, this.shoulder.y, this.shoulder.z).applyMatrix4(this.camera.matrixWorld);
      u.elbow.getWorldPosition(E);
      const L = E.distanceTo(S); if (L < 1e-4) continue;
      y.copy(E).sub(S).divideScalar(L);
      // her arm's frame faces forward (as in the rig it came from): keep that facing the way you look
      z.copy(fwd).addScaledVector(y, -fwd.dot(y)).normalize(); x.crossVectors(y, z);
      const r = this.shoulder.radius;
      u.m.matrix.set(x.x * r, y.x * L, z.x * r, S.x, x.y * r, y.y * L, z.y * r, S.y, x.z * r, y.z * L, z.z * r, S.z, 0, 0, 0, 1);
      u.m.matrixWorldNeedsUpdate = true;
    }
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
  private cur: Goal | null = null;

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

  /** The hold moved to the centre line with the barrel up: the hand-off point of a switch. */
  private centred(t: Targets, holder: 'R' | 'L'): Targets {
    const g = new THREE.Vector3().setFromMatrixPosition(holder === 'R' ? t.R : t.L);
    const side = holder === 'R' ? 1 : -1;
    const G = new THREE.Matrix4().makeTranslation(side * 0.04, g.y - 0.02, g.z - 0.03) // grip to the middle, a little low and out
      .multiply(new THREE.Matrix4().makeRotationZ(side * 0.2)) // hopper leans over toward the receiving hand
      .multiply(new THREE.Matrix4().makeRotationX(0.4)) // barrel up
      .multiply(new THREE.Matrix4().makeTranslation(-g.x, -g.y, -g.z));
    return { ...t, gun: G.clone().multiply(t.gun), R: G.clone().multiply(t.R), L: G.clone().multiply(t.L) };
  }

  /**
   * Hand switch as a small blend tree driven by handT (0 = right hand, 1 = left):
   *   0 .. 0.3   right hold  -> centred (right hand on the grip)
   *   0.3 .. 0.7 hand-off: hands trade grips around each other, fingers cross-fade, shoulders swap
   *   0.7 .. 1   centred (left hand on the grip) -> left hold
   */
  private switchBlend(right: Targets, left: Targets, t: number): Goal {
    const own = (x: Targets, mw: number): Goal => ({ ...x, mR: x.fR, mL: x.fL, mw, mwR: mw, mwL: mw });
    if (t <= 0.001) return own(right, 0);
    if (t >= 0.999) return own(left, 1);
    const rc = this.centred(right, 'R'), lc = this.centred(left, 'L');
    if (t < 0.3) return own(blendTargets(right, rc, smooth(t / 0.3)), 0);
    if (t > 0.7) return own(blendTargets(lc, left, smooth((t - 0.7) / 0.3)), 1);
    const u = (t - 0.3) / 0.4, k = smooth(u);
    const gun = blendM(rc.gun, lc.gun, k);
    // staggered hand-off, so the marker is never left floating: going right -> left, the left hand
    // takes the grip first, then the right lets go and moves to the front (reversed going back)
    const toL = this.gunHand === 'L';
    const clamp = (x: number) => Math.min(1, Math.max(0, x));
    const first = smooth(clamp(u / 0.6)), second = smooth(clamp((u - 0.4) / 0.6));
    const kL = toL ? first : second, kR = toL ? second : first;
    // each hand swings out to its own side and toward you while it moves, so they pass, not collide
    const swing = (x: number, sgn: number) => new THREE.Matrix4().makeTranslation(sgn * 0.06 * Math.sin(Math.PI * x), -0.02 * Math.sin(Math.PI * x), 0.04 * Math.sin(Math.PI * x));
    const R = swing(kR, 1).multiply(blendM(rc.R, lc.R, kR));
    const L = swing(kL, -1).multiply(blendM(rc.L, lc.L, kL));
    return { gun, R, L, fR: rc.fR, fL: rc.fL, mR: lc.fR, mL: lc.fL, mw: k, mwR: kR, mwL: kL };
  }

  /** Bunkers and walls the marker and hands must stay in front of (world space). */
  solids: THREE.Object3D[] = [];
  /** the world camera (the viewmodel lives in its local space) */
  eye: THREE.Camera | null = null;
  private push = 0;
  private gunPts: THREE.Vector3[] | null = null;
  private ray = new THREE.Raycaster();

  /** How far (m) the marker / hands must come back toward the eye to stay out of the bunker. */
  private clearance(gun: THREE.Matrix4, hands: THREE.Matrix4[]): number {
    const rig = this.rig!, eye = this.eye;
    if (!eye || !this.solids.length) return 0;
    if (!this.gunPts) {
      // a spread of real marker vertices, in the marker's own space
      this.gunPts = [];
      rig.gun.updateMatrixWorld(true);
      const inv = rig.gun.matrixWorld.clone().invert(), v = new THREE.Vector3();
      rig.gun.traverse((o) => {
        const m = o as THREE.Mesh; if (!m.isMesh) return;
        const pos = m.geometry.attributes.position, step = Math.max(1, Math.floor(pos.count / 40));
        for (let i = 0; i < pos.count; i += step) this.gunPts!.push(v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld).applyMatrix4(inv).clone());
      });
    }
    this.camera.updateMatrixWorld(true);
    const toW = eye.matrixWorld.clone().multiply(rig.root.matrixWorld); // root space -> world
    const e = new THREE.Vector3().setFromMatrixPosition(eye.matrixWorld);
    const near = this.solids.filter((o) => o.position.distanceTo(e) < 4);
    if (!near.length) return 0;
    const fwd = new THREE.Vector3(0, 0, -1).transformDirection(eye.matrixWorld);
    this.ray.firstHitOnly = true;
    let need = 0;
    const test = (pRoot: THREE.Vector3) => {
      const w = pRoot.applyMatrix4(toW), d = w.clone().sub(e), len = d.length();
      if (len < 0.05) return;
      d.divideScalar(len);
      this.ray.set(e, d); this.ray.far = len;
      const hit = this.ray.intersectObjects(near, false)[0];
      // past the surface: bring it back along the view axis until it's in front again
      if (hit) need = Math.max(need, (len - hit.distance) * d.dot(fwd) + 0.015);
    };
    for (const p of this.gunPts) test(p.clone().applyMatrix4(gun));
    for (const h of hands) test(new THREE.Vector3().setFromMatrixPosition(h));
    return need;
  }

  private applyPose(dt: number) {
    const rig = this.rig!;
    // marker to the other hand over the switch time
    const target = this.gunHand === 'L' ? 1 : 0;
    this.handT += Math.sign(target - this.handT) * Math.min(Math.abs(target - this.handT), dt / 0.35);
    const right = this.targets(this.posed(this.poseAction, this.poseTo));
    const left = this.handT > 0.001 ? this.mirrored(this.targets(this.posed(mirrorAction(this.poseAction), this.poseTo ? mirrorAction(this.poseTo) : null))) : right;
    const goal = this.switchBlend(right, left, this.handT);
    // ease toward the goal so pose changes glide
    const k = this.cur ? 1 - Math.exp(-16 * dt) : 1;
    this.cur = this.cur ? blendGoal(this.cur, goal, k) : goal;
    // extra barrel tilt from the settings panel, about the holding hand
    const pivot = new THREE.Vector3().setFromMatrixPosition(this.cur.R).lerp(new THREE.Vector3().setFromMatrixPosition(this.cur.L), smooth(this.handT));
    const tilt = new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
      .multiply(new THREE.Matrix4().makeRotationX(THREE.MathUtils.degToRad(this.tune.tilt)))
      .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
    let gun = tilt.clone().multiply(this.cur.gun), R = tilt.clone().multiply(this.cur.R), L = tilt.clone().multiply(this.cur.L);

    // the bunker is solid: pull the marker and hands back toward you until nothing is inside it
    const palmOnBunker = !this.poseOff && HAND_ON_BUNKER.includes(this.poseAction);
    const pushDir = () => {
      // the view axis (toward you), expressed in the rig root's space; length = 1 m of world space
      const inv = new THREE.Matrix3().setFromMatrix4(rig.root.matrixWorld.clone().invert());
      return new THREE.Vector3(0, 0, 1).applyMatrix3(inv);
    };
    let need = 0;
    if (this.eye && this.solids.length) {
      const dir = pushDir();
      need = 0;
      for (let it = 0; it < 4; it++) {
        const T = new THREE.Matrix4().makeTranslation(dir.x * need, dir.y * need, dir.z * need);
        const more = this.clearance(T.clone().multiply(gun), palmOnBunker ? [T.clone().multiply(R)] : [T.clone().multiply(R), T.clone().multiply(L)]);
        if (more <= 0.002) break;
        need += more;
      }
      if (need < this.push) need = this.push + (need - this.push) * (1 - Math.exp(-10 * dt)); // ease back out; never lag going in
      this.push = Math.min(0.25, Math.max(0, need));
      const T = new THREE.Matrix4().makeTranslation(dir.x * this.push, dir.y * this.push, dir.z * this.push);
      gun = T.clone().multiply(gun); R = T.clone().multiply(R); L = T.clone().multiply(L);
    }

    gun.decompose(rig.gun.position, rig.gun.quaternion, new THREE.Vector3());
    // both hands are driven by world targets here (blending between grips needs it)
    const asAnchor = (m: THREE.Matrix4, f: Anchor): Anchor => {
      const p = new THREE.Vector3(), q = new THREE.Quaternion(); m.decompose(p, q, new THREE.Vector3());
      return { ...f, pos: [p.x, p.y, p.z], quat: [q.x, q.y, q.z, q.w], on: true };
    };
    // shoulders trade sides during the hand-off; fingers cross-fade to the mirrored shape
    const c = this.cur;
    rig.setHanded(c.mw);
    rig.free.R = { anchor: asAnchor(R, c.fR), w: 1, mirrorFrom: 'L', mirrorW: c.mwR, mirrorAnchor: c.mR };
    rig.free.L = { anchor: asAnchor(L, c.fL), w: 1, mirrorFrom: 'R', mirrorW: c.mwL, mirrorAnchor: c.mL };
  }

  private lastDt = 1 / 60;
  solveHands() {
    if (!this.rig || !this.afterPose) return;
    if (!this.poses) this.setupPoses();
    this.applyPose(this.lastDt);
    this.camera.updateMatrixWorld(true); this.rig.solve();
    this.gltfRoot?.updateMatrixWorld(true); this.placeUpperArms();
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
      Math.sin(this.bobT) * 0.012 * bobAmt + this.swayX * 0.05 + this.sprintBlend * 0.04 - this.tuck * 0.03 
      -Math.abs(Math.cos(this.bobT)) * 0.012 * bobAmt + this.swayY * 0.05 - this.sprintBlend * 0.07 - (sliding ? 0.05 : 0) - this.tuck * 0.06,
      this.tuck * 0.05,
    );
    this.cant.rotation.z = 0; void pr; void pl; // peeks now come from the marker poses
    this.afterPose = true;
    m.rotation.set(
      -this.sprintBlend * 0.35 + this.tuck * 0.25,
      this.swayX * 0.6 + this.sprintBlend * 0.5,
      this.swayX * 0.4,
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
type Goal = Targets & { mR: Anchor; mL: Anchor; mw: number; mwR: number; mwL: number };
function blendGoal(a: Goal, b: Goal, t: number): Goal {
  return { ...blendTargets(a, b, t), mR: blendAnchor(a.mR, b.mR, t), mL: blendAnchor(a.mL, b.mL, t), mw: a.mw + (b.mw - a.mw) * t, mwR: a.mwR + (b.mwR - a.mwR) * t, mwL: a.mwL + (b.mwL - a.mwL) * t };
}
function blendTargets(a: Targets, b: Targets, t: number): Targets {
  return { gun: blendM(a.gun, b.gun, t), R: blendM(a.R, b.R, t), L: blendM(a.L, b.L, t), fR: blendAnchor(a.fR, b.fR, t), fL: blendAnchor(a.fL, b.fL, t) };
}
