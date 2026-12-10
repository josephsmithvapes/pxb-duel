// Paintballs: slow, visible, drop and slow down, and sometimes bounce instead of breaking.
// One manager moves every ball and draws them with a single InstancedMesh.
import * as THREE from 'three';
import { splatTextures, dripTexture } from './textures';
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js';

export const BALL = {
  speed: 86, // m/s at the muzzle (~280 fps); set from the velocity setting (250-350 fps)
  // effective gravity: backspin from modern barrels gives a little lift, so the stream
  // stays flatter than a dead drop over typical 1v1 distances
  gravity: 6.5,
  drag: 0.014, // quadratic drag: dv/dt = -k |v| v
  radius: 0.0087, // .68 cal
  drawRadius: 0.013, // a touch bigger than a real ball (8.7 mm) so streams still read on a phone
  life: 2.2,
  rof: 10.2, // balls per second
};

interface Ball { p: THREE.Vector3; v: THREE.Vector3; t: number; alive: boolean; color: THREE.Color; owner: number; off: THREE.Vector3 }

export interface HitTarget {
  /** returns distance along the segment (0..1) if hit, else null */
  testSegment(a: THREE.Vector3, b: THREE.Vector3, r: number): number | null;
  onHit(point: THREE.Vector3, owner: number, dir?: THREE.Vector3, color?: THREE.Color): void;
  /** set in onHit: where the ball really met the body (its mesh), when known */
  impact?: THREE.Vector3 | null;
  /** balls fired by this owner pass through (no friendly fire on yourself) */
  team?: number;
}

const MAX_BALLS = 160, MAX_SPLATS = 420, MAX_DROPS = 320, MAX_MIST = 24;
const Z_AXIS = new THREE.Vector3(0, 0, 1);

export class Paint {
  private balls: Ball[] = [];
  private planeGeo!: THREE.PlaneGeometry;
  private fitRay = new THREE.Raycaster();
  /** things that watch every ball step (a -> b, velocity), e.g. the range chronograph */
  sensors: ((a: THREE.Vector3, b: THREE.Vector3, v: THREE.Vector3, speedA: number, speedB: number) => void)[] = [];
  /** balls in the air right now: x, y, z, r, g, b each (for the replay) */
  ballSnapshot() {
    const live = this.balls.filter((b) => b.alive), out = new Float32Array(live.length * 6);
    live.forEach((b, i) => { b.p.toArray(out, i * 6); out[i * 6 + 3] = b.color.r; out[i * 6 + 4] = b.color.g; out[i * 6 + 5] = b.color.b; });
    return out;
  }
  /** the last ball that hit a player: where it struck, its velocity and how long it flew (the replay finds it from this) */
  lastHit: { p: THREE.Vector3; v: THREE.Vector3; age: number } | null = null;
  private mesh: THREE.InstancedMesh;
  private splats: THREE.Mesh[] = [];
  private splatIdx = 0;
  private splatTex = splatTextures(6);
  private dripTex = [dripTexture(), dripTexture(), dripTexture()];
  /** drips still running down a face: grow to full length over a second or two */
  private running: { m: THREE.Mesh; len: number; grow: number; w: number }[] = [];
  /** spray droplets flung off an impact; they leave dots where they land */
  private drops: { p: THREE.Vector3; v: THREE.Vector3; c: THREE.Color; t: number; alive: boolean; big?: boolean }[] = [];
  private dropRay = new THREE.Raycaster();
  private dropMesh: THREE.InstancedMesh;
  private mist: { m: THREE.Mesh; t: number }[] = [];
  private up = new THREE.Vector3(0, 1, 0);
  private ray = new THREE.Raycaster();
  private tmp = new THREE.Object3D();
  private a = new THREE.Vector3(); private b = new THREE.Vector3(); private d = new THREE.Vector3();
  targets: HitTarget[] = [];
  onBreakNear?: (p: THREE.Vector3) => void;
  /** any ball landing on something solid (bunkers wobble): what, where, which way, speed 0..1 */
  onSolidHit?: (obj: THREE.Object3D, p: THREE.Vector3, dir: THREE.Vector3, speed: number) => void;

  constructor(scene: THREE.Scene, private solids: THREE.Object3D[]) {
    this.mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(BALL.drawRadius, 8, 6), new THREE.MeshBasicMaterial(), MAX_BALLS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
    for (let i = 0; i < MAX_BALLS; i++) this.balls.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), t: 0, alive: false, color: new THREE.Color(), owner: 0, off: new THREE.Vector3() });
    const splatGeo = new THREE.PlaneGeometry(1, 1); this.planeGeo = splatGeo;
    for (let i = 0; i < MAX_SPLATS; i++) {
      // glossy wet paint, lit like the vinyl it sits on
      const s = new THREE.Mesh(splatGeo, new THREE.MeshStandardMaterial({ color: 0xff4fa3, roughness: 0.28, metalness: 0, transparent: true, alphaTest: 0.04, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
      s.visible = false; s.renderOrder = 1; scene.add(s); this.splats.push(s);
    }
    this.dropMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.007, 6, 4), new THREE.MeshBasicMaterial(), MAX_DROPS);
    this.dropMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.dropMesh.frustumCulled = false; scene.add(this.dropMesh);
    for (let i = 0; i < MAX_DROPS; i++) this.drops.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), c: new THREE.Color(), t: 0, alive: false });
    const mistGeo = new THREE.SphereGeometry(1, 10, 8);
    for (let i = 0; i < MAX_MIST; i++) {
      const m = new THREE.Mesh(mistGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
      m.visible = false; scene.add(m); this.mist.push({ m, t: 1 });
    }
  }

  /**
   * origin: where the ball really flies from (the eye line, so it lands on the crosshair).
   * drawFrom: where it should appear to come from (the barrel tip); the drawn ball blends
   * from there onto its true path within the first few metres.
   */
  fire(origin: THREE.Vector3, dir: THREE.Vector3, color: number, owner: number, drawFrom?: THREE.Vector3) {
    const ball = this.balls.find((b) => !b.alive);
    if (!ball) return;
    ball.alive = true; ball.t = 0; ball.owner = owner;
    if (drawFrom) ball.off.subVectors(drawFrom, origin); else ball.off.set(0, 0, 0);
    // shot-to-shot velocity spread off the chrono baseline: mostly 2-10 fps, now and then 20-30 fps
    const off = (Math.random() < 0.88 ? 2 + Math.random() * 8 : 20 + Math.random() * 10) * (Math.random() < 0.5 ? -1 : 1);
    ball.p.copy(origin); ball.v.copy(dir).normalize().multiplyScalar(Math.max(20, BALL.speed + off * 0.3048));
    ball.color.set(color);
  }

  /** Place a decal on a surface. Returns the mesh. opacity < 1 for old dried paint. */
  /** the bunker surface under a point (short ray back along the normal), for wrapping paint onto it */
  private surfaceAt(p: THREE.Vector3, n: THREE.Vector3, reach = 0.08) {
    this.fitRay.set(p.clone().addScaledVector(n, reach), n.clone().negate()); this.fitRay.far = reach * 2.2;
    (this.fitRay as THREE.Raycaster & { firstHitOnly?: boolean }).firstHitOnly = true;
    const h = this.fitRay.intersectObjects(this.solids, false)[0];
    return h && h.face ? { point: h.point, normal: h.face.normal.clone().transformDirection(h.object.matrixWorld), mesh: h.object as THREE.Mesh } : null;
  }
  private splat(point: THREE.Vector3, normal: THREE.Vector3, color: THREE.Color, size: number, opacity = 0.95, tex?: THREE.Texture, stretch = 1, along?: THREE.Vector3, decal = true): THREE.Mesh {
    const onFloor = normal.y > 0.95 && point.y < 0.02;
    const surf = onFloor ? null : this.surfaceAt(point, normal);
    // small dots on a bunker: only if they sit on the surface all round (no edges hanging in the air)
    if (!onFloor && size < 0.05) {
      if (!surf) return this.splats[0];
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2, t = new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal.clone().normalize());
        const e = point.clone().addScaledVector(t.applyQuaternion(q), size * 0.45);
        const hs = this.surfaceAt(e, normal, 0.03); if (!hs || hs.normal.dot(normal) < 0.8) return this.splats[0];
      }
    }
    const s = this.splats[this.splatIdx++ % MAX_SPLATS];
    this.running = this.running.filter((r) => r.m !== s);
    if (s.geometry !== this.planeGeo) { s.geometry.dispose(); s.geometry = this.planeGeo; }
    s.visible = true;
    s.position.copy(point).addScaledVector(normal, 0.004);
    if (along && along.lengthSq() > 1e-6) {
      // long axis (plane +Y) along the travel direction on the surface
      const z = normal.clone().normalize(), y = along.clone().addScaledVector(z, -along.dot(z)).normalize(), x = new THREE.Vector3().crossVectors(y, z);
      s.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
    } else {
      s.lookAt(this.d.copy(point).add(normal));
      s.rotateZ(Math.random() * Math.PI * 2);
    }
    s.scale.set(size * (0.85 + Math.random() * 0.3), size * (0.85 + Math.random() * 0.3) * stretch, 1);
    // bigger paint on a bunker: projected onto its real shape, so it wraps round curves and stops at edges
    if (decal && surf && size >= 0.05) {
      s.updateMatrix();
      const geo = new DecalGeometry(surf.mesh, point, new THREE.Euler().setFromQuaternion(s.quaternion), new THREE.Vector3(s.scale.x, s.scale.y, Math.max(0.12, s.scale.y * 0.8)));
      s.geometry = geo; s.position.set(0, 0, 0); s.quaternion.identity(); s.scale.set(1, 1, 1);
    }
    const m = s.material as THREE.MeshStandardMaterial;
    m.map = tex ?? this.splatTex[Math.floor(Math.random() * this.splatTex.length)]; m.needsUpdate = true;
    m.color.copy(color); m.opacity = opacity; m.roughness = opacity < 0.8 ? 0.8 : 0.28; // dried paint goes matte
    return s;
  }

  /** A run of paint down a steep face, starting at the impact. */
  private drip(point: THREE.Vector3, normal: THREE.Vector3, color: THREE.Color, w: number, len: number, instant = false) {
    // plane basis: +Z out of the surface, +Y up along the surface
    const z = normal.clone().normalize();
    const y = this.up.clone().addScaledVector(z, -this.up.dot(z));
    if (y.lengthSq() < 0.05) return; // floor or ceiling: no run
    y.normalize();
    const x = new THREE.Vector3().crossVectors(y, z);
    // only as far down as the face goes: stop where the surface below bends away or ends
    let ok = 0;
    for (let d = 0.03; d <= len; d += 0.03) {
      const q = point.clone().addScaledVector(y, -d), hs = this.surfaceAt(q, z, 0.03);
      if (!hs || hs.normal.dot(z) < 0.85) break; ok = d;
    }
    if (ok < 0.05) return;
    len = ok;
    const s = this.splat(point, normal, color, 1, instant ? 0.6 : 0.95, this.dripTex[Math.floor(Math.random() * 3)], 1, undefined, false);
    s.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
    s.userData.top = point.clone().addScaledVector(normal, 0.0045);
    s.userData.down = y.clone().negate();
    const r = { m: s, len, grow: instant ? len : 0.01, w };
    this.setDrip(r);
    if (!instant) this.running.push(r);
  }
  private setDrip(r: { m: THREE.Mesh; len: number; grow: number; w: number }) {
    // texture is 1:4 with the blob at the top; keep the top pinned at the impact as it lengthens
    const h = Math.max(r.w, r.grow);
    r.m.scale.set(r.w, h, 1);
    r.m.position.copy(r.m.userData.top).addScaledVector(r.m.userData.down, h / 2 - r.w * 0.2);
  }

  /** a ball breaking on a player: a puff and a few droplets off the impact (the stain is on the body itself) */
  private bodyBreak(point: THREE.Vector3, dir: THREE.Vector3, color: THREE.Color) {
    for (let i = 0; i < 8; i++) {
      const dr = this.drops.find((x) => !x.alive); if (!dr) break;
      dr.v.set(Math.random() - 0.5, Math.random() * 0.6, Math.random() - 0.5).multiplyScalar(2.4).addScaledVector(dir, -0.6 - Math.random() * 0.8);
      dr.p.copy(point).addScaledVector(dir, -0.01); dr.c.copy(color); dr.t = 0; dr.alive = true; dr.big = false;
    }
    const mi = this.mist.find((x) => x.t >= 1) ?? this.mist[0];
    mi.t = 0; mi.m.visible = true; mi.m.position.copy(point).addScaledVector(dir, -0.02);
    (mi.m.material as THREE.MeshBasicMaterial).color.copy(color);
  }
  /** The full break: splat, droplets thrown across the surface, a puff of mist and a run on steep faces. */
  /**
   * The full break, shaped by the angle of impact: head-on bursts out in a ring; a glancing hit smears along the
   * surface and most of the paint keeps going the way the ball was travelling (e.g. clipping the edge of your own
   * bunker while leaning out sprays forward, toward the opponent).
   */
  private breakAt(point: THREE.Vector3, normal: THREE.Vector3, inDirIn: THREE.Vector3, color: THREE.Color, speed: number) {
    const inDir = inDirIn.clone().normalize(); // copy first: splat() reuses scratch vectors
    const k = Math.min(1, speed / BALL.speed);
    const headOn = Math.min(1, Math.abs(inDir.dot(normal))); // 1 = square hit, 0 = grazing
    const glance = 1 - headOn;
    const along = inDir.clone().addScaledVector(normal, -inDir.dot(normal));
    const alongN = along.lengthSq() > 1e-6 ? along.clone().normalize() : new THREE.Vector3();
    // the splat: round when square, a long smear when glancing, with its fan of droplets thrown forward
    const size = 0.12 + Math.random() * 0.1 * (0.5 + k);
    this.splat(point, normal, color, size * (1 - 0.25 * glance), 0.95, undefined, 1 + 2.2 * glance, glance > 0.2 ? alongN : undefined);
    if (glance > 0.35) for (let i = 1; i <= 3; i++) {
      const hs = this.surfaceAt(point.clone().addScaledVector(alongN, size * (0.5 + i * 0.45) * (0.6 + glance)), normal, 0.06);
      if (!hs || hs.normal.dot(normal) < 0.7) break; // ran off the edge: the rest went into the air as spray
      this.splat(hs.point, hs.normal, color, size * (0.5 - i * 0.1), 0.9, undefined, 1.6, alongN, false);
    }
    // steep face: paint runs
    if (Math.abs(normal.y) < 0.7 && Math.random() < 0.75 * (0.3 + headOn)) this.drip(point, normal, color, 0.035 + Math.random() * 0.03, 0.12 + Math.random() * 0.28);
    // droplets: a ring off the surface on square hits, a forward stream off the surface on glancing ones
    const n = Math.floor((10 + Math.random() * 10) * (0.5 + k) * (1 + glance));
    for (let i = 0; i < n; i++) {
      const dr = this.drops.find((x) => !x.alive); if (!dr) break;
      const t = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
      t.addScaledVector(normal, -t.dot(normal)).normalize();
      const fwd = (4 + Math.random() * 12) * glance * k;          // keeps going with the ball
      const ring = (1.2 + Math.random() * 3.5) * (0.35 + headOn); // bursts out round the hit
      const lift = (0.3 + Math.random() * 1.8) * (0.3 + headOn);  // off the surface
      dr.v.copy(t).multiplyScalar(ring).addScaledVector(alongN, fwd).addScaledVector(normal, lift).addScaledVector(inDir, fwd * 0.25);
      dr.p.copy(point).addScaledVector(normal, 0.02); dr.c.copy(color); dr.t = 0; dr.alive = true;
      dr.big = Math.random() < 0.35;
    }
    const mi = this.mist.find((x) => x.t >= 1) ?? this.mist[0];
    mi.t = 0; mi.m.visible = true; mi.m.position.copy(point).addScaledVector(normal, 0.05).addScaledVector(alongN, 0.12 * glance);
    (mi.m.material as THREE.MeshBasicMaterial).color.copy(color);
  }

  /** Old dried paint on bunkers and turf from earlier games, so the field looks played on. */
  weather(bunkers: THREE.Object3D[], ground: THREE.Object3D) {
    const colors = [0xff4fa3, 0xff8a1f, 0xffe14a, 0x6fe06a, 0x4fd1ff, 0xf2f2f2].map((c) => new THREE.Color(c));
    const ray = new THREE.Raycaster();
    for (const b of bunkers) {
      const c = new THREE.Vector3(); new THREE.Box3().setFromObject(b).getCenter(c);
      const shots = 5 + Math.floor(Math.random() * 9);
      for (let i = 0; i < shots; i++) {
        const a = Math.random() * Math.PI * 2, from = new THREE.Vector3(c.x + Math.cos(a) * 6, 0.2 + Math.random() * 1.6, c.z + Math.sin(a) * 6);
        const to = new THREE.Vector3(c.x + (Math.random() - 0.5) * 0.8, from.y * (0.5 + Math.random() * 0.5), c.z + (Math.random() - 0.5) * 0.8);
        ray.set(from, to.sub(from).normalize()); ray.far = 8;
        const h = ray.intersectObject(b, false)[0]; if (!h || !h.face) continue;
        const nrm = h.face.normal.clone().transformDirection(b.matrixWorld);
        const col = colors[Math.floor(Math.random() * colors.length)].clone().lerp(new THREE.Color(0xd9d2c5), 0.35);
        this.splat(h.point, nrm, col, 0.1 + Math.random() * 0.12, 0.4 + Math.random() * 0.3);
        if (Math.abs(nrm.y) < 0.7 && Math.random() < 0.5) this.drip(h.point, nrm, col, 0.03, 0.1 + Math.random() * 0.25, true);
      }
      // stray balls on the turf around it
      for (let i = 0; i < 6; i++) {
        const a = Math.random() * Math.PI * 2, d = 0.9 + Math.random() * 2.2;
        const col = colors[Math.floor(Math.random() * colors.length)].clone().lerp(new THREE.Color(0x7a7a60), 0.4);
        this.splat(new THREE.Vector3(c.x + Math.cos(a) * d, 0.003, c.z + Math.sin(a) * d), this.up, col, 0.06 + Math.random() * 0.1, 0.35 + Math.random() * 0.25);
      }
    }
    void ground;
  }

  clearSplats() { for (const s of this.splats) s.visible = false; this.running = []; }

  update(dt: number) {
    let n = 0;
    for (const ball of this.balls) {
      if (!ball.alive) continue;
      ball.t += dt;
      this.a.copy(ball.p);
      // quadratic drag, solved exactly for the step (so flight doesn't depend on frame rate):
      // speed s(t) = s0 / (1 + k s0 t), distance = ln(1 + k s0 t) / k
      const sp = ball.v.length(), kd = BALL.drag;
      const f = 1 + kd * sp * dt, sp1 = sp / f, dist = sp > 1e-6 ? Math.log(f) / kd : 0;
      const dirx = sp > 1e-6 ? ball.v.x / sp : 0, diry = sp > 1e-6 ? ball.v.y / sp : 0, dirz = sp > 1e-6 ? ball.v.z / sp : 0;
      ball.p.x += dirx * dist; ball.p.y += diry * dist - 0.5 * BALL.gravity * dt * dt; ball.p.z += dirz * dist;
      ball.v.multiplyScalar(1 / f); ball.v.y -= BALL.gravity * dt;
      this.b.copy(ball.p);
      for (const sn of this.sensors) sn(this.a, this.b, ball.v, sp, sp1);

      // players first
      let hitT: HitTarget | null = null, bestT = 2;
      for (const tg of this.targets) { if (tg.team === ball.owner) continue; const t = tg.testSegment(this.a, this.b, BALL.radius); if (t !== null && t < bestT) { bestT = t; hitT = tg; } }

      // world
      this.d.subVectors(this.b, this.a);
      const len = this.d.length();
      this.ray.set(this.a, this.d.normalize()); this.ray.far = len;
      const hits = this.ray.intersectObjects(this.solids, false);
      const wh = hits[0];
      if (wh && wh.distance / len < bestT) hitT = null;

      if (hitT) {
        const p = this.a.clone().lerp(this.b, bestT);
        this.lastHit = { p: p.clone(), v: ball.v.clone(), age: ball.t };
        hitT.impact = null;
        hitT.onHit(p, ball.owner, ball.v.clone().normalize(), ball.color.clone());
        // the break shows where the ball met the body itself, not the edge of its hit area
        const q = hitT.impact ?? p; this.lastHit.p.copy(q);
        this.bodyBreak(q, ball.v.clone().normalize(), ball.color);
        ball.alive = false;
      } else if (wh) {
        const normal = wh.face ? wh.face.normal.clone().transformDirection(wh.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
        const cos = Math.abs(normal.dot(this.d));
        const breakChance = Math.min(1, Math.max(0.3, (sp / BALL.speed) * cos * 1.35));
        this.onSolidHit?.(wh.object, wh.point, this.d, (sp / BALL.speed) * (0.35 + 0.65 * cos));
        if (Math.random() < breakChance) {
          this.breakAt(wh.point, normal, this.d, ball.color, sp);
          this.onBreakNear?.(wh.point);
          ball.alive = false;
        } else {
          // bounce: a skid smear where it scraped, a little paint flung on ahead, then it skips off slower
          const dir = this.d.clone(), along = dir.clone().addScaledVector(normal, -dir.dot(normal));
          this.splat(wh.point, normal, ball.color, 0.07, 0.75, undefined, 2.6, along);
          for (let i = 0; i < 5; i++) {
            const dr = this.drops.find((x) => !x.alive); if (!dr) break;
            dr.v.copy(along).normalize().multiplyScalar((sp / BALL.speed) * (4 + Math.random() * 8)).addScaledVector(normal, 0.3 + Math.random()).add(new THREE.Vector3((Math.random() - 0.5) * 1.5, (Math.random() - 0.5) * 1.5, (Math.random() - 0.5) * 1.5));
            dr.p.copy(wh.point).addScaledVector(normal, 0.02); dr.c.copy(ball.color); dr.t = 0; dr.alive = true; dr.big = false;
          }
          ball.p.copy(wh.point).addScaledVector(normal, 0.01);
          ball.v.reflect(normal).multiplyScalar(0.3);
        }
      } else if (ball.t > BALL.life || ball.p.y < -1) ball.alive = false;

      if (ball.alive) {
        const blend = Math.max(0, 1 - ball.t / 0.07);
        this.tmp.position.copy(ball.p).addScaledVector(ball.off, blend * blend);
        // stretch along the flight direction: a short streak reads far better than a dot on a phone
        const sp2 = ball.v.length();
        this.tmp.quaternion.setFromUnitVectors(Z_AXIS, this.d.copy(ball.v).divideScalar(sp2 || 1));
        this.tmp.scale.set(1, 1, 1 + Math.min(6, sp2 * 0.07));
        this.tmp.updateMatrix();
        this.mesh.setMatrixAt(n, this.tmp.matrix); this.mesh.setColorAt(n, ball.color); n++;
      }
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;

    // drips lengthen as the paint runs, slowing as it thins
    for (const r of this.running) { r.grow += (r.len - r.grow) * Math.min(1, dt * 1.6) + dt * 0.01; this.setDrip(r); }
    this.running = this.running.filter((r) => r.grow < r.len - 0.003);
    // spray droplets: ballistic, leave a dot where they land on the turf
    let dn = 0;
    for (const dr of this.drops) {
      if (!dr.alive) continue;
      dr.t += dt; dr.v.y -= 9.8 * dt; dr.v.multiplyScalar(1 - 1.5 * dt);
      // fly into a bunker? leave a dot where it lands
      const stepLen = dr.v.length() * dt;
      if (stepLen > 1e-4 && this.solids.length) {
        this.dropRay.set(dr.p, dr.v.clone().normalize()); this.dropRay.far = stepLen;
        (this.dropRay as THREE.Raycaster & { firstHitOnly?: boolean }).firstHitOnly = true;
        const h = this.dropRay.intersectObjects(this.solids, false)[0];
        if (h && h.face) {
          dr.alive = false;
          const nrm = h.face.normal.clone().transformDirection(h.object.matrixWorld);
          this.splat(h.point, nrm, dr.c, (dr.big ? 0.035 : 0.014) + Math.random() * 0.025, 0.92, undefined, 1 + Math.random(), dr.v);
          continue;
        }
      }
      dr.p.addScaledVector(dr.v, dt);
      if (dr.p.y <= 0.003) {
        dr.alive = false;
        if (Math.random() < 0.8) this.splat(new THREE.Vector3(dr.p.x, 0.003, dr.p.z), this.up, dr.c, (dr.big ? 0.03 : 0.012) + Math.random() * 0.03, 0.92, undefined, 1 + Math.min(2, Math.hypot(dr.v.x, dr.v.z) * 0.15), new THREE.Vector3(dr.v.x, 0, dr.v.z));
        continue;
      }
      if (dr.t > 1.5) { dr.alive = false; continue; }
      this.tmp.position.copy(dr.p); this.tmp.quaternion.identity(); this.tmp.scale.setScalar(1); this.tmp.updateMatrix();
      this.dropMesh.setMatrixAt(dn, this.tmp.matrix); this.dropMesh.setColorAt(dn, dr.c); dn++;
    }
    this.dropMesh.count = dn; this.dropMesh.instanceMatrix.needsUpdate = true;
    if (this.dropMesh.instanceColor) this.dropMesh.instanceColor.needsUpdate = true;
    // mist puff: a quick, soft burst of colour at the break
    for (const mi of this.mist) {
      if (mi.t >= 1) continue;
      mi.t = Math.min(1, mi.t + dt / 0.22);
      mi.m.scale.setScalar(0.04 + mi.t * 0.2);
      (mi.m.material as THREE.MeshBasicMaterial).opacity = 0.45 * (1 - mi.t) * (1 - mi.t);
      if (mi.t >= 1) mi.m.visible = false;
    }
  }
}

/**
 * Exact closest approach between a ball's path this frame (a->b) and a vertical capsule
 * (axis from y0 to y1 at cx,cz, radius cr). Returns how far along the path (0..1) it touches.
 */
export function segmentCapsule(a: THREE.Vector3, b: THREE.Vector3, r: number, cx: number, cz: number, y0: number, y1: number, cr: number): number | null {
  // segment 1: a + s*d1 ; segment 2: (cx,y0,cz) + t*(0,y1-y0,0)
  const d1x = b.x - a.x, d1y = b.y - a.y, d1z = b.z - a.z;
  const d2y = y1 - y0;
  const rx = a.x - cx, ry = a.y - y0, rz = a.z - cz;
  const A = d1x * d1x + d1y * d1y + d1z * d1z, E = d2y * d2y, F = d2y * ry;
  const C = d1x * rx + d1y * ry + d1z * rz, B = d1y * d2y;
  const den = A * E - B * B;
  let sN = den > 1e-9 ? Math.max(0, Math.min(1, (B * F - C * E) / den)) : 0;
  let t = (B * sN + F) / E;
  if (t < 0) { t = 0; sN = Math.max(0, Math.min(1, -C / A)); }
  else if (t > 1) { t = 1; sN = Math.max(0, Math.min(1, (B - C) / A)); }
  const px = a.x + d1x * sN - cx, py = a.y + d1y * sN - (y0 + d2y * t), pz = a.z + d1z * sN - cz;
  if (px * px + py * py + pz * pz > (cr + r) * (cr + r)) return null;
  // step back to the first touch so the splat lands on the near side
  const steps = 6;
  for (let k = 0; k <= steps; k++) {
    const q = (sN * k) / steps;
    const x = a.x + d1x * q, y = a.y + d1y * q, z = a.z + d1z * q;
    const yy = Math.max(y0, Math.min(y1, y));
    if (Math.hypot(x - cx, y - yy, z - cz) < cr + r) return q;
  }
  return sN;
}

/**
 * Launch direction so a ball fired from `from` comes down on `to` (drag + drop included).
 * The crosshair is where the paint lands; you still see the stream arc on long shots.
 */
export function solveLaunch(from: THREE.Vector3, to: THREE.Vector3): THREE.Vector3 {
  const aim = to.clone();
  const dir = new THREE.Vector3();
  const p = new THREE.Vector3(), v = new THREE.Vector3();
  const horiz = Math.hypot(to.x - from.x, to.z - from.z);
  for (let it = 0; it < 4; it++) {
    dir.subVectors(aim, from).normalize();
    p.copy(from); v.copy(dir).multiplyScalar(BALL.speed);
    const dt = 1 / 240;
    let t = 0;
    while (Math.hypot(p.x - from.x, p.z - from.z) < horiz && t < BALL.life) {
      const sp = v.length();
      v.multiplyScalar(Math.max(0, 1 - BALL.drag * sp * dt)); v.y -= BALL.gravity * dt;
      p.addScaledVector(v, dt); t += dt;
    }
    if (t >= BALL.life) break; // out of range: just send it
    aim.y += to.y - p.y;
  }
  return dir;
}

/** Light puffs of air at the muzzle, left behind in the world as the ball leaves. */
export class MuzzlePuffs {
  private sprites: THREE.Sprite[] = [];
  private life: number[] = [];
  private vel: THREE.Vector3[] = [];
  private i = 0;
  constructor(scene: THREE.Scene) {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,0.9)'); grad.addColorStop(0.5, 'rgba(235,240,245,0.35)'); grad.addColorStop(1, 'rgba(235,240,245,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    for (let k = 0; k < 16; k++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0 }));
      sp.visible = false; scene.add(sp); this.sprites.push(sp); this.life.push(0); this.vel.push(new THREE.Vector3());
    }
  }
  emit(at: THREE.Vector3, dir: THREE.Vector3) {
    for (let n = 0; n < 2; n++) {
      const k = this.i++ % this.sprites.length;
      const sp = this.sprites[k];
      sp.visible = true; sp.position.copy(at).addScaledVector(dir, 0.03 + n * 0.05);
      this.life[k] = 0.32 + Math.random() * 0.12;
      this.vel[k].copy(dir).multiplyScalar(0.9 + n * 0.6).add(new THREE.Vector3((Math.random() - 0.5) * 0.15, 0.08, (Math.random() - 0.5) * 0.15));
      sp.userData.max = this.life[k];
    }
  }
  update(dt: number) {
    this.sprites.forEach((sp, k) => {
      if (!sp.visible) return;
      this.life[k] -= dt;
      if (this.life[k] <= 0) { sp.visible = false; return; }
      const t = 1 - this.life[k] / sp.userData.max; // 0 -> 1
      sp.position.addScaledVector(this.vel[k], dt); this.vel[k].multiplyScalar(Math.max(0, 1 - dt * 5));
      const sc = 0.035 + t * 0.16; sp.scale.set(sc, sc, sc);
      (sp.material as THREE.SpriteMaterial).opacity = 0.32 * (1 - t);
    });
  }
}

/** muzzle velocity setting, feet per second (250-350), saved */
export const VELOCITY_KEY = 'pxb.velocity.v1';
export function loadVelocity(): number { try { const v = parseFloat(localStorage.getItem(VELOCITY_KEY) || ''); if (v >= 250 && v <= 350) return v; } catch { /* ignore */ } return 285; }
/** the setting is what the range chronograph reads from the firing line (~1.5 m out), so the muzzle is a touch faster */
export function setVelocity(fps: number) { BALL.speed = fps * 0.3048 * Math.exp(BALL.drag * 1.5); try { localStorage.setItem(VELOCITY_KEY, String(fps)); } catch { /* ignore */ } }

/** a moving ball (a->b, radius r) against any capsule p0-p1 (radius cr): fraction along a->b where it first touches, or null */
export function segmentVsCapsule(a: THREE.Vector3, b: THREE.Vector3, r: number, p0: THREE.Vector3, p1: THREE.Vector3, cr: number): number | null {
  const d1 = _v1.subVectors(b, a), d2 = _v2.subVectors(p1, p0), w = _v3.subVectors(a, p0);
  const A = d1.dot(d1), B = d1.dot(d2), C = d2.dot(d2), D = d1.dot(w), E = d2.dot(w), den = A * C - B * B;
  let s = den > 1e-9 ? (B * E - C * D) / den : 0; s = Math.max(0, Math.min(1, s));
  let t = C > 1e-9 ? (B * s + E) / C : 0;
  if (t < 0) { t = 0; s = A > 1e-9 ? Math.max(0, Math.min(1, -D / A)) : 0; } else if (t > 1) { t = 1; s = A > 1e-9 ? Math.max(0, Math.min(1, (B - D) / A)) : 0; }
  const R = cr + r, dx = w.x + d1.x * s - d2.x * t, dy = w.y + d1.y * s - d2.y * t, dz = w.z + d1.z * s - d2.z * t;
  if (dx * dx + dy * dy + dz * dz > R * R) return null;
  // step back to the first touch so paint lands on the near side
  for (let k = 0; k <= 8; k++) {
    const q = (s * k) / 8, x = a.x + d1.x * q - p0.x, y = a.y + d1.y * q - p0.y, z = a.z + d1.z * q - p0.z;
    const u = C > 1e-9 ? Math.max(0, Math.min(1, (x * d2.x + y * d2.y + z * d2.z) / C)) : 0;
    const ex = x - d2.x * u, ey = y - d2.y * u, ez = z - d2.z * u;
    if (ex * ex + ey * ey + ez * ez < R * R) return q;
  }
  return s;
}
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();

/**
 * Hits on a marker and its hopper, in the marker's own frame (barrel along +z, hopper on top; see marker_tp.glb).
 * Straight onto the marker or hopper: an out. Glancing off the hopper's edge: usually it bounces (nothing), and a
 * small share break there, spraying the player's goggles (not an out).
 */
export type GearPart = 'marker' | 'hopperBreak' | 'hopperBounce';
const GEAR = {
  spine: [new THREE.Vector3(0, 0.17, -0.27), new THREE.Vector3(0, 0.17, 0.29), 0.03] as const,
  hopper: [new THREE.Vector3(0, 0.305, -0.21), new THREE.Vector3(0, 0.305, -0.09), 0.085] as const,
  breakShare: 0.22, graze: 0.42,
};
export function gearTest(a: THREE.Vector3, b: THREE.Vector3, r: number, frame: THREE.Matrix4): { t: number; part: GearPart } | null {
  const s0 = GEAR.spine[0].clone().applyMatrix4(frame), s1 = GEAR.spine[1].clone().applyMatrix4(frame);
  const h0 = GEAR.hopper[0].clone().applyMatrix4(frame), h1 = GEAR.hopper[1].clone().applyMatrix4(frame);
  const tm = segmentVsCapsule(a, b, r, s0, s1, GEAR.spine[2]);
  const th = segmentVsCapsule(a, b, r, h0, h1, GEAR.hopper[2]);
  if (th !== null && (tm === null || th < tm)) {
    // how square on: the ball's way against the hopper surface where it lands
    const p = a.clone().lerp(b, th), ax = h1.clone().sub(h0), k = Math.max(0, Math.min(1, p.clone().sub(h0).dot(ax) / ax.lengthSq()));
    const n = p.clone().sub(h0.clone().addScaledVector(ax, k)).normalize(), d = b.clone().sub(a).normalize();
    if (Math.abs(d.dot(n)) < GEAR.graze) return { t: th, part: Math.random() < GEAR.breakShare ? 'hopperBreak' : 'hopperBounce' }; // a bounce is not a hit: callers play its sound and let the ball carry on
    return { t: th, part: 'marker' };
  }
  return tm === null ? null : { t: tm, part: 'marker' };
}
