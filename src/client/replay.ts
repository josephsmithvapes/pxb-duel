import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { BotBody } from './bot';
import { applyKit, MODELS, type Kit } from './kits';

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
  // ---- spray off a high hit (kill cam) ----
  private spray: THREE.InstancedMesh | null = null;
  private drops: { p: THREE.Vector3; v: THREE.Vector3; s: number; life: number; age: number }[] = [];
  private burst(at: THREE.Vector3, vel: THREE.Vector3) {
    if (!this.spray) {
      this.spray = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshStandardMaterial({ roughness: 0.3 }), 64);
      this.spray.frustumCulled = false; this.spray.count = 0; this.ballMesh.parent?.add(this.spray);
    }
    { const mt = this.spray.material as THREE.MeshStandardMaterial; mt.color.copy(this.kcol); mt.emissive.copy(this.kcol).multiplyScalar(0.35); }
    const d = vel.clone().normalize(), side = new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 1, 0)).normalize(), up = new THREE.Vector3(0, 1, 0);
    this.drops = [];
    for (let i = 0; i < 46; i++) {
      // mostly on past the impact, fanned out and lifted; a few back off the shell
      const fwd = Math.random() < 0.85 ? 1 : -0.4;
      const v = d.clone().multiplyScalar(fwd * (1.5 + Math.random() * 4.5)).addScaledVector(side, (Math.random() - 0.5) * 3).addScaledVector(up, 0.6 + Math.random() * 2.2);
      this.drops.push({ p: at.clone(), v, s: 0.004 + Math.random() * Math.random() * 0.016, life: 0.35 + Math.random() * 0.5, age: 0 });
    }
  }
  private stepSpray(dt: number) {
    if (!this.spray) return;
    const m = new THREE.Matrix4(); let n = 0;
    for (const dr of this.drops) {
      dr.age += dt; if (dr.age > dr.life || dr.p.y < 0) continue;
      dr.v.y -= 9.8 * dt; dr.v.multiplyScalar(1 - Math.min(0.5, dt * 1.2)); dr.p.addScaledVector(dr.v, dt);
      const k = 1 - dr.age / dr.life, sp = dr.v.length();
      // stretched a little along its way, shrinking as it goes
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dr.v.clone().divideScalar(sp || 1));
      m.compose(dr.p, q, new THREE.Vector3(dr.s * k, dr.s * k, dr.s * k * (1 + Math.min(3, sp * 0.4)))); this.spray.setMatrixAt(n++, m);
    }
    this.spray.count = n; this.spray.instanceMatrix.needsUpdate = true; this.spray.visible = n > 0;
  }

  /** the kill ball, close up: a detailed glossy shell with its seam, spinning as it flies */
  private hero: THREE.Mesh;
  private spin = 0;
  private kPrev = new THREE.Vector3();
  private col = new THREE.Color();
  private m = new THREE.Matrix4();
  /** time the kill happened, and who won */
  private killT = 0; private winnerIsYou = true;
  playing = false; private hold = 0; private tPlay = 0;
  private kp = new THREE.Vector3(); private kcol = new THREE.Color(0xffd23a);
  private prevBall = new THREE.Vector3(); private ballDir = new THREE.Vector3(0, 0, -1); private chase = 0; private t0 = 0; private t1 = 0;
  private recordUntil = Infinity;
  onDone?: () => void;

  constructor(scene: THREE.Scene, kit: Kit) {
    this.ballMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.013, 8, 6), new THREE.MeshBasicMaterial(), 256);
    this.ballMesh.count = 0; this.ballMesh.frustumCulled = false; this.ballMesh.visible = false;
    scene.add(this.ballMesh);
    this.hero = new THREE.Mesh(new THREE.SphereGeometry(0.0205, 48, 32), new THREE.MeshPhysicalMaterial({
      map: ballShellTexture(), roughness: 0.18, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06, sheen: 0.2,
    }));
    this.hero.visible = false; this.hero.frustumCulled = false; scene.add(this.hero);
    // a stand-in body for you, only seen in the replay
    const ld = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    Promise.all([ld.loadAsync(MODELS[kit.model ?? 'f1'].file), ld.loadAsync('models/marker_tp.glb')]).then(([c, mk]) => {
      this.avatar = new BotBody(c, mk.scene);
      applyKit(c.scene, kit);
      this.avatar.root.visible = false;
      scene.add(this.avatar.root);
    }).catch((e) => console.warn('replay body failed to load', e));
  }

  /** your stand-in character (the main menu borrows it) */
  get avatarBody() { return this.avatar; }
  setKit(k: Kit) { if (this.avatar) applyKit(this.avatar.root, k); }

  /** recording clock (paint marks are stamped with it) */
  get clock() { return this.time; }
  /** hits on you (in your own frame: offset from your feet turned by your facing), for the stand-in's paint */
  private youHits: { t: number; off: THREE.Vector3; dir: THREE.Vector3; color: THREE.Color; done: boolean }[] = [];
  youHit(p: THREE.Vector3, at: THREE.Vector3, yaw: number, dir: THREE.Vector3, color: THREE.Color) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yaw);
    this.youHits.push({ t: this.time, off: p.clone().sub(at).applyQuaternion(q), dir: dir.clone().applyQuaternion(q), color: color.clone(), done: false });
    if (this.youHits.length > 8) this.youHits.shift();
  }
  reset() {
    this.youHits = []; this.played = false; this.snaps.length = 0; this.time = 0; this.recordUntil = Infinity; this.playing = false; }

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
  /** the kill: where the ball struck, its velocity there and how long it flew */
  private hit: { p: THREE.Vector3; v: THREE.Vector3; age: number } | null = null;
  private hitP = new THREE.Vector3(); private tFire = Infinity;
  /** the kill ball's path, found after the fact (time, position), oldest first */
  private path: { t: number; p: THREE.Vector3 }[] = [];
  /** how high the one who was hit stood (top of the head) when it landed */
  private topY = 1.7;
  kill(winnerIsYou: boolean, hit: { p: THREE.Vector3; v: THREE.Vector3; age: number } | null = null, topY = 1.7) {
    this.topY = topY;
    this.killT = this.time; this.winnerIsYou = winnerIsYou; this.recordUntil = this.time + AFTER;
    this.hit = hit ? { p: hit.p.clone(), v: hit.v.clone(), age: hit.age } : null; if (hit) this.hitP.copy(hit.p);
  }
  /** walk back from the hit through the recorded frames, each time taking the ball that fits the path */
  private findPath() {
    this.path = []; this.tFire = Infinity;
    if (!this.hit) return;
    const hp = this.hit.p, v = this.hit.v, spd = v.length() || 1, back = v.clone().divideScalar(-spd);
    const tFire = this.killT - this.hit.age;
    let pos = hp.clone(), vel = v.clone(), tPrev = this.killT;
    this.path.push({ t: this.killT, p: pos.clone() });
    let first = true;
    for (let i = this.snaps.length - 1; i >= 0; i--) {
      const sn = this.snaps[i];
      if (sn.t > this.killT + 1e-4) continue;
      if (sn.t < tFire - 0.05) break;
      let best = -1, bd = Infinity;
      for (let j = 0; j < sn.balls.length / 6; j++) {
        const q = new THREE.Vector3().fromArray(sn.balls, j * 6);
        let d: number;
        if (first) {
          // first frame back: the ball sits somewhere on its line back from the hit (frame timing is fuzzy here)
          const along = q.clone().sub(hp).dot(back); if (along < -0.2 || along > spd * 0.25) continue;
          d = q.clone().sub(hp).addScaledVector(back, -along).lengthSq();
        } else d = q.distanceToSquared(pos.clone().addScaledVector(vel, -(tPrev - sn.t)));
        if (d < bd) { bd = d; best = j; }
      }
      const tol = first ? 0.6 : 0.4 + vel.length() * (tPrev - sn.t) * 0.25;
      if (best < 0 || bd > tol * tol) continue;
      const q = new THREE.Vector3().fromArray(sn.balls, best * 6);
      if (!first && tPrev - sn.t > 1e-4) vel.copy(pos).sub(q).divideScalar(tPrev - sn.t);
      pos = q; tPrev = sn.t; first = false;
      this.path.unshift({ t: sn.t, p: q.clone() });
    }
    // the hit point goes after the last frame it was seen in flight
    const last = this.path[this.path.length - 1];
    if (this.path.length > 1 && last.t <= this.path[this.path.length - 2].t) last.t = this.path[this.path.length - 2].t + 1 / 60;
    this.killT = Math.max(this.killT, last.t);
    this.tFire = this.path.length > 1 ? this.path[0].t : Infinity;
  }
  /** the kill ball at time t along its found path */
  private ballAt(t: number, out: THREE.Vector3): boolean {
    const P = this.path; if (P.length < 2 || t < P[0].t || t > P[P.length - 1].t) return false;
    let i = 0; while (i < P.length - 2 && P[i + 1].t < t) i++;
    const a = P[i], b = P[i + 1], k = Math.min(1, Math.max(0, (t - a.t) / Math.max(1e-4, b.t - a.t)));
    out.copy(a.p).lerp(b.p, k); return true;
  }
  /** a finished round that can be played again (e.g. to save it) */
  get canPlay() { return this.snaps.length > 3 && this.killT > 0 && this.time >= this.recordUntil; }
  private played = false;
  get readyToPlay() { return !this.played && this.time >= this.recordUntil && this.snaps.length > 3; }

  start() {
    this.playing = true;
    this.t1 = this.snaps[this.snaps.length - 1].t;
    this.hold = 0;
    this.t0 = Math.max(this.snaps[0].t, this.killT - LEN);
    this.tPlay = this.t0;
    // find the kill ball's path (and when it left the barrel)
    this.findPath();
    if (this.tFire < this.t0 + 0.6) this.t0 = Math.max(this.snaps[0].t, this.tFire - 0.8); // always see the shot leave
    this.tPlay = this.t0; this.prevBall.set(0, 0, 0); this.ballDir.set(0, 0, -1);
    if (this.avatar) { this.avatar.root.visible = true; this.avatarClip = ''; this.avatar.clearPaint(); }
    for (const h of this.youHits) h.done = false;
    this.ballMesh.visible = true;
  }

  stop() {
    this.playing = false;
    this.botStains?.(Infinity);
    if (this.avatar) this.avatar.root.visible = false;
    this.ballMesh.visible = false; this.ballMesh.count = 0; this.hero.visible = false;
    this.drops = []; if (this.spray) this.spray.visible = false;
    // keep this round as it is (so it can be played again / saved); the next round resets it
    this.recordUntil = this.time; this.played = true;
    this.onDone?.();
  }

  /** advance playback; poses her, you and the balls, and places the camera */
  /** shows her stains as of a replay time (Infinity = all) */
  botStains?: (t: number) => void;
  update(dt: number, botGroup: THREE.Object3D, botChar: THREE.Object3D | null, camera: THREE.PerspectiveCamera) {
    if (!this.playing) return;
    // slow through the kill, quicker once they're walking off
    const inFlight = this.tPlay >= this.tFire - 0.05 && this.tPlay <= this.killT;
    const rate = inFlight ? SLOW * 0.3 : this.tPlay > this.killT && this.tPlay < this.killT + 0.25 ? SLOW * 0.25 : this.tPlay > this.killT + 0.6 ? SLOW * 2 : SLOW;
    const before = this.tPlay;
    this.tPlay += dt * rate;
    // a hit up top (head, marker, shoulders): a little paint sprays on over and past it
    if (this.hit && before < this.killT && this.tPlay >= this.killT && this.hit.p.y > this.topY - 0.45) this.burst(this.hit.p, this.hit.v);
    this.stepSpray(Math.max(0, this.tPlay - before));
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
      // her paint shows from when each ball landed; yours lands on the stand-in at the same moments
      this.botStains?.(this.tPlay);
      av.root.updateMatrixWorld(true);
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      for (const h of this.youHits) if (!h.done && this.tPlay >= h.t) {
        h.done = true;
        const C = av.addPaint(av.root.position.clone().add(h.off.clone().applyQuaternion(q)), h.dir.clone().applyQuaternion(q), h.color);
        // the kill ball: end it where it really met your stand-in, and the spray from there
        if (C && this.hit && Math.abs(h.t - this.killT) < 0.05) {
          this.hit.p.copy(C); const last = this.path[this.path.length - 1]; if (last) last.p.copy(C);
          if (this.drops.length && C.y > this.topY - 0.45) this.burst(C, this.hit.v);
        }
      }
      // your lean tilts the upper body the same way (toward camera-right when positive)
      const lean = a.you.lean + (b.you.lean - a.you.lean) * k;
      av.update(dt * rate, 0, 0, lean, new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)));
    }

    // balls in the air
    const bs = (k < 0.5 ? a : b).balls; let n = Math.min(255, bs.length / 6);
    // the kill ball: on its smoothed path (in step with the chase camera) and a touch bigger; hide the raw copy near it
    const kOn = this.ballAt(this.tPlay, this.kp);
    let drawn = 0;
    for (let j = 0; j < n; j++) {
      if (kOn && (bs[j * 6] - this.kp.x) ** 2 + (bs[j * 6 + 1] - this.kp.y) ** 2 + (bs[j * 6 + 2] - this.kp.z) ** 2 < 0.6 * 0.6) { this.kcol.setRGB(bs[j * 6 + 3], bs[j * 6 + 4], bs[j * 6 + 5]); continue; }
      this.m.makeTranslation(bs[j * 6], bs[j * 6 + 1], bs[j * 6 + 2]);
      this.ballMesh.setMatrixAt(drawn, this.m); this.ballMesh.setColorAt(drawn++, this.col.setRGB(bs[j * 6 + 3], bs[j * 6 + 4], bs[j * 6 + 5]));
    }
    this.hero.visible = kOn;
    if (kOn) {
      // spins about the axis across its flight (wall-clock rate, so it reads in slow motion), with a slight wobble
      const v = this.ballAt(this.tPlay - 0.004, this.kPrev) ? this.kp.clone().sub(this.kPrev) : new THREE.Vector3(0, 0, 1);
      if (v.lengthSq() < 1e-12) v.set(0, 0, 1);
      v.normalize();
      const axis = new THREE.Vector3().crossVectors(v, new THREE.Vector3(0, 1, 0)); if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0); axis.normalize();
      this.spin += dt * Math.PI * 2 * 2.2;
      this.hero.quaternion.setFromAxisAngle(axis, this.spin).multiply(new THREE.Quaternion().setFromAxisAngle(v, Math.sin(this.spin * 0.37) * 0.35));
      this.hero.position.copy(this.kp);
      (this.hero.material as THREE.MeshPhysicalMaterial).color.copy(this.kcol);
    }
    n = drawn;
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
    let s = THREE.MathUtils.smoothstep(this.tPlay, sw0, sw1);
    camera.up.set(0, 1, 0);
    if (this.tFire < Infinity) {
      // chase the kill ball in: behind it and a touch above, looking where it's going; hold on the hit; then rise
      const bp = new THREE.Vector3();
      const flying = this.ballAt(this.tPlay, bp);
      if (flying) {
        if (this.prevBall.lengthSq() > 0 && bp.distanceToSquared(this.prevBall) > 1e-6) this.ballDir.lerp(bp.clone().sub(this.prevBall).normalize(), 0.5).normalize();
        this.prevBall.copy(bp);
      }
      const want = flying ? 1 : this.tPlay < this.tFire ? 0 : Math.min(1, Math.max(0, 1 - (this.tPlay - this.killT - 0.25) / 0.6));
      this.chase += (want - this.chase) * Math.min(1, dt * (want > this.chase ? 6 : 2.5));
      const dirB = this.ballDir, sideB = new THREE.Vector3(-dirB.z, 0, dirB.x).normalize();
      const at = flying ? bp : this.hitP;
      const chasePos = at.clone().addScaledVector(dirB, flying ? -0.9 : -1.5).addScaledVector(sideB, 0.18).add(new THREE.Vector3(0, flying ? 0.12 : 0.3, 0));
      const chaseLook = flying ? bp.clone().addScaledVector(dirB, 3) : this.hitP.clone();
      // the overhead swing waits until the hold on the hit is done
      s = THREE.MathUtils.smoothstep(this.tPlay, this.killT + 0.5, this.killT + 1.5);
      const basePos = follow.clone().lerp(over, s), baseLook = followLook.clone().lerp(overLook, s);
      const c = this.chase * (1 - s);
      camera.position.lerpVectors(basePos, chasePos, c);
      camera.lookAt(baseLook.lerp(chaseLook, c));
    } else {
      camera.position.lerpVectors(follow, over, s);
      camera.lookAt(followLook.lerp(overLook, s));
    }
    camera.updateMatrixWorld();
  }
}

/** a paintball's shell: gelatin with a faint marbled swirl and the seam round its middle (tinted by the ball colour) */
function ballShellTexture() {
  const W = 512, H = 256, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
  // marbling: soft lighter / darker streaks wrapping round
  for (let i = 0; i < 26; i++) {
    const y = Math.random() * H, amp = 8 + Math.random() * 26, ph = Math.random() * 6.3, f = 1 + Math.floor(Math.random() * 3);
    g.strokeStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.55)' : 'rgba(0,0,0,0.13)'; g.lineWidth = 3 + Math.random() * 10;
    g.beginPath(); for (let x = 0; x <= W; x += 8) { const yy = y + Math.sin(x / W * Math.PI * 2 * f + ph) * amp; if (x) g.lineTo(x, yy); else g.moveTo(x, yy); } g.stroke();
  }
  // the seam: a thin ridge round the equator with a shadow line either side
  g.fillStyle = 'rgba(0,0,0,0.38)'; g.fillRect(0, H / 2 - 4, W, 2); g.fillRect(0, H / 2 + 2, W, 2);
  g.fillStyle = 'rgba(255,255,255,0.75)'; g.fillRect(0, H / 2 - 2, W, 4);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}
