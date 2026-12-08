// First-person arms + marker. Drawn in its own pass so it never clips into bunkers.
// The .glb's origin is the eye, facing -Z (see FP_Viewmodel_TwoHandHold export).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

export interface VMTune { x: number; y: number; z: number; rx: number; ry: number; rz: number; scale: number }
export const DEFAULT_TUNE: VMTune = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, scale: 1 };

export class Viewmodel {
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  private pivot = new THREE.Group(); // tuning offsets
  private motion = new THREE.Group(); // procedural sway / bob / recoil
  private mixer?: THREE.AnimationMixer;
  tune: VMTune = { ...DEFAULT_TUNE };
  loaded = false;
  private swayX = 0; private swayY = 0; private bobT = 0; private kick = 0;
  private sprintBlend = 0;
  private tuck = 0; private sw = 0;

  constructor(fov: number, aspect: number) {
    this.camera = new THREE.PerspectiveCamera(fov, aspect, 0.01, 10);
    this.scene.add(new THREE.HemisphereLight(0xeef6ff, 0x405040, 2.0));
    const key = new THREE.DirectionalLight(0xffffff, 1.8); key.position.set(-1, 2, 1); this.scene.add(key);
    this.scene.add(this.camera);
    this.camera.add(this.pivot); this.pivot.add(this.motion);
  }

  async load(url: string) {
    const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.loadAsync(url);
    gltf.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.frustumCulled = false; } });
    this.motion.add(gltf.scene);
    if (gltf.animations.length) {
      this.mixer = new THREE.AnimationMixer(gltf.scene);
      const clip = gltf.animations.find((a) => a.name === 'hold_two_hand') ?? gltf.animations[0];
      this.mixer.clipAction(clip).play();
    }
    this.loaded = true;
  }

  fired() { this.kick = Math.min(1, this.kick + 0.55); }

  update(dt: number, lookDX: number, lookDY: number, speed: number, sprinting: boolean, lean: number, sliding: boolean, tucked = 0, switching = false) {
    this.mixer?.update(dt);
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
    this.kick = Math.max(0, this.kick - dt * 9);
    // tucked behind cover the marker is pulled in tight; hand switch dips it to the left
    this.tuck += (tucked - this.tuck) * Math.min(1, dt * 14);
    this.sw += ((switching ? 1 : 0) - this.sw) * Math.min(1, dt * 20);

    const m = this.motion;
    m.position.set(
      Math.sin(this.bobT) * 0.012 * bobAmt + this.swayX * 0.05 + this.sprintBlend * 0.04 - this.tuck * 0.03 - this.sw * 0.08,
      -Math.abs(Math.cos(this.bobT)) * 0.012 * bobAmt + this.swayY * 0.05 - this.sprintBlend * 0.07 - (sliding ? 0.05 : 0) - this.tuck * 0.06 - this.sw * 0.05,
      this.kick * 0.02 + this.tuck * 0.05,
    );
    m.rotation.set(
      this.kick * 0.05 - this.sprintBlend * 0.35 + this.tuck * 0.25,
      this.swayX * 0.6 + this.sprintBlend * 0.5,
      lean * -0.12 + this.swayX * 0.4 + this.sw * 0.5,
    );
  }
}
