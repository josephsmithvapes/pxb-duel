import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { BotBody } from './bot';
import { applyKit, type Kit } from './kits';

/**
 * Kill replay: the round is recorded as it's played (her whole pose, a stand-in body for you,
 * every ball in the air), then the last few seconds play back slowly with a camera that
 * follows behind the winner and swings up overhead to look down on the kill.
 */
type Clip = { clip: string; speed: number };
interface Snap {
  t: number;
  bot: { p: THREE.Vector3; q: THREE.Quaternion; bones: Float32Array };
  you: { x: number; z: number; eyeY: number; yaw: number; lean: number; clip: Clip; raise?: boolean };
  balls: Float32Array; // x, y, z, r, g, b per ball
}

const KEEP = 9; // seconds of history
const SLOW = 0.4; // playback speed
const LEN = 3.6; // seconds of the round to show (before the hit + a beat after)
const AFTER = 2.4; // keep recording this long after the hit (hand up, walking off)

export class Replay {
  private snaps: Snap[] = [];
  private time = 0;
  private boneList: THREE.Object3D[] = [];
  private avatar: BotBody | null = null;
  private avatarClip = '';
  private ballMesh: THREE.InstancedMesh;
  private col = new THREE.Color();
  private m = new THREE.Matrix4();
  /** time the kill happened, and who won */
  private killT = 0; private winnerIsYou = true;
  playing = false; private hold = 0; private tPlay = 0; private t0 = 0; private t1 = 0;
  private recordUntil = Infinity;
  onDone?: () => void;

  constructor(scene: THREE.Scene, kit: Kit) {
    this.ballMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.013, 8, 6), new THREE.MeshBasicMaterial(), 256);
    this.ballMesh.count = 0; this.ballMesh.frustumCulled = false; this.ballMesh.visible = false;
    scene.add(this.ballMesh);
    // a stand-in body for you, only seen in the replay
    const ld = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    Promise.all([ld.loadAsync('models/player_f.glb'), ld.loadAsync('models/marker_tp.glb')]).then(([c, mk]) => {
      this.avatar = new BotBody(c, mk.scene);
      applyKit(c.scene, kit);
      this.avatar.root.visible = false;
      scene.add(this.avatar.root);
    }).catch((e) => console.warn('replay body failed to load', e));
  }

  setKit(k: Kit) { if (this.avatar) applyKit(this.avatar.root, k); }

  reset() { this.snaps.length = 0; this.time = 0; this.recordUntil = Infinity; this.playing = false; }

  /** her bones, found once */
  private bones(root: THREE.Object3D) {
    if (!this.boneList.length) root.traverse((o) => { if ((o as THREE.Bone).isBone) this.boneList.push(o); });
    return this.boneList;
  }

  record(dt: number, botGroup: THREE.Object3D, botChar: THREE.Object3D | null, you: Snap['you'], balls: Float32Array) {
    if (this.playing || this.time > this.recordUntil) return;
    this.time += dt;
    const bl = botChar ? this.bones(botChar) : [];
    const arr = new Float32Array(bl.length * 7);
    bl.forEach((b, i) => { b.quaternion.toArray(arr, i * 7); b.position.toArray(arr, i * 7 + 4); });
    this.snaps.push({ t: this.time, bot: { p: botGroup.position.clone(), q: botGroup.quaternion.clone(), bones: arr }, you: { ...you }, balls });
    while (this.snaps.length && this.snaps[0].t < this.time - KEEP) this.snaps.shift();
  }

  /** the round just ended: record a little longer, then the caller starts playback */
  kill(winnerIsYou: boolean) { this.killT = this.time; this.winnerIsYou = winnerIsYou; this.recordUntil = this.time + AFTER; }
  get readyToPlay() { return this.time >= this.recordUntil && this.snaps.length > 3; }

  start() {
    this.playing = true;
    this.t1 = this.snaps[this.snaps.length - 1].t;
    this.hold = 0;
    this.t0 = Math.max(this.snaps[0].t, this.killT - LEN);
    this.tPlay = this.t0;
    if (this.avatar) { this.avatar.root.visible = true; this.avatarClip = ''; }
    this.ballMesh.visible = true;
  }

  stop() {
    this.playing = false;
    if (this.avatar) this.avatar.root.visible = false;
    this.ballMesh.visible = false; this.ballMesh.count = 0;
    this.recordUntil = Infinity;
    this.onDone?.();
  }

  /** advance playback; poses her, you and the balls, and places the camera */
  update(dt: number, botGroup: THREE.Object3D, botChar: THREE.Object3D | null, camera: THREE.PerspectiveCamera) {
    if (!this.playing) return;
    // slow through the kill, quicker once they're walking off
    const rate = this.tPlay > this.killT + 0.6 ? SLOW * 2 : SLOW;
    this.tPlay += dt * rate;
    // hold on the overhead shot for a moment once the recording runs out
    if (this.tPlay >= this.t1) { this.hold += dt; this.tPlay = this.t1 - 1e-4; if (this.hold > 1.2) { this.stop(); return; } }
    // frames either side
    let i = 0; while (i < this.snaps.length - 2 && this.snaps[i + 1].t < this.tPlay) i++;
    const a = this.snaps[i], b = this.snaps[i + 1];
    const k = Math.min(1, Math.max(0, (this.tPlay - a.t) / Math.max(1e-4, b.t - a.t)));

    // her
    botGroup.position.lerpVectors(a.bot.p, b.bot.p, k);
    botGroup.quaternion.slerpQuaternions(a.bot.q, b.bot.q, k);
    if (botChar) {
      const bl = this.bones(botChar), qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
      bl.forEach((bn, j) => {
        if (a.bot.bones.length <= j * 7) return;
        qa.fromArray(a.bot.bones, j * 7); qb.fromArray(b.bot.bones, j * 7);
        bn.quaternion.slerpQuaternions(qa, qb, k);
        bn.position.set(
          a.bot.bones[j * 7 + 4] + (b.bot.bones[j * 7 + 4] - a.bot.bones[j * 7 + 4]) * k,
          a.bot.bones[j * 7 + 5] + (b.bot.bones[j * 7 + 5] - a.bot.bones[j * 7 + 5]) * k,
          a.bot.bones[j * 7 + 6] + (b.bot.bones[j * 7 + 6] - a.bot.bones[j * 7 + 6]) * k);
      });
    }

    // you
    const yx = a.you.x + (b.you.x - a.you.x) * k, yz = a.you.z + (b.you.z - a.you.z) * k;
    const yaw = a.you.yaw + Math.atan2(Math.sin(b.you.yaw - a.you.yaw), Math.cos(b.you.yaw - a.you.yaw)) * k;
    if (this.avatar) {
      const av = this.avatar;
      av.root.position.set(yx, 0, yz);
      av.root.rotation.set(0, yaw + Math.PI, 0);
      if (a.you.clip.clip !== this.avatarClip) { this.avatarClip = a.you.clip.clip; av.play(a.you.clip.clip, 0.15, a.you.clip.speed); }
      av.raise = !!a.you.raise;
      // your lean tilts the upper body the same way (toward camera-right when positive)
      const lean = a.you.lean + (b.you.lean - a.you.lean) * k;
      av.update(dt * rate, 0, 0, lean, new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)));
    }

    // balls in the air
    const bs = (k < 0.5 ? a : b).balls, n = Math.min(256, bs.length / 6);
    for (let j = 0; j < n; j++) {
      this.m.makeTranslation(bs[j * 6], bs[j * 6 + 1], bs[j * 6 + 2]);
      this.ballMesh.setMatrixAt(j, this.m); this.ballMesh.setColorAt(j, this.col.setRGB(bs[j * 6 + 3], bs[j * 6 + 4], bs[j * 6 + 5]));
    }
    this.ballMesh.count = n; this.ballMesh.instanceMatrix.needsUpdate = true; if (this.ballMesh.instanceColor) this.ballMesh.instanceColor.needsUpdate = true;

    // camera: behind the winner looking at the loser, then up and over to look down on the kill
    const you = new THREE.Vector3(yx, 0, yz), her = botGroup.position.clone();
    const W = this.winnerIsYou ? you : her, L = this.winnerIsYou ? her : you;
    const fwd = L.clone().sub(W).setY(0).normalize(), right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const follow = W.clone().addScaledVector(fwd, -2.4).addScaledVector(right, 0.7).setY(1.75);
    const followLook = W.clone().lerp(L, 0.45).setY(1.0);
    const dist = W.distanceTo(L);
    const over = L.clone().addScaledVector(fwd, -Math.min(6, dist * 0.3)).setY(Math.max(9, dist * 0.55));
    const overLook = L.clone().setY(0.6);
    // swing starts a little before the kill and is done shortly after it
    const sw0 = Math.max(this.t0 + 1.0, this.killT - 1.2), sw1 = Math.max(sw0 + 1.0, this.killT + 0.5);
    const s = THREE.MathUtils.smoothstep(this.tPlay, sw0, sw1);
    camera.position.lerpVectors(follow, over, s);
    camera.up.set(0, 1, 0);
    camera.lookAt(followLook.lerp(overLook, s));
    camera.updateMatrixWorld();
  }
}
