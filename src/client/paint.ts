// Paintballs: slow, visible, drop and slow down, and sometimes bounce instead of breaking.
// One manager moves every ball and draws them with a single InstancedMesh.
import * as THREE from 'three';

export const BALL = {
  speed: 86, // m/s at the muzzle (~280 fps)
  // effective gravity: backspin from modern barrels gives a little lift, so the stream
  // stays flatter than a dead drop over typical 1v1 distances
  gravity: 6.5,
  drag: 0.014, // quadratic drag: dv/dt = -k |v| v
  radius: 0.0087, // .68 cal
  drawRadius: 0.02, // drawn a little bigger so streams read on a phone
  life: 2.2,
  rof: 10.2, // balls per second
};

interface Ball { p: THREE.Vector3; v: THREE.Vector3; t: number; alive: boolean; color: THREE.Color; owner: number; off: THREE.Vector3 }

export interface HitTarget {
  /** returns distance along the segment (0..1) if hit, else null */
  testSegment(a: THREE.Vector3, b: THREE.Vector3, r: number): number | null;
  onHit(point: THREE.Vector3, owner: number): void;
}

const MAX_BALLS = 160, MAX_SPLATS = 260;
const Z_AXIS = new THREE.Vector3(0, 0, 1);

export class Paint {
  private balls: Ball[] = [];
  private mesh: THREE.InstancedMesh;
  private splats: THREE.Mesh[] = [];
  private splatIdx = 0;
  private ray = new THREE.Raycaster();
  private tmp = new THREE.Object3D();
  private a = new THREE.Vector3(); private b = new THREE.Vector3(); private d = new THREE.Vector3();
  targets: HitTarget[] = [];
  onBreakNear?: (p: THREE.Vector3) => void;

  constructor(scene: THREE.Scene, private solids: THREE.Object3D[]) {
    this.mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(BALL.drawRadius, 8, 6), new THREE.MeshBasicMaterial(), MAX_BALLS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
    for (let i = 0; i < MAX_BALLS; i++) this.balls.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), t: 0, alive: false, color: new THREE.Color(), owner: 0, off: new THREE.Vector3() });
    const splatGeo = new THREE.CircleGeometry(1, 10);
    for (let i = 0; i < MAX_SPLATS; i++) {
      const s = new THREE.Mesh(splatGeo, new THREE.MeshBasicMaterial({ color: 0xff4fa3, transparent: true, opacity: 0.92, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }));
      s.visible = false; scene.add(s); this.splats.push(s);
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
    ball.p.copy(origin); ball.v.copy(dir).normalize().multiplyScalar(BALL.speed);
    ball.color.set(color);
  }

  private splat(point: THREE.Vector3, normal: THREE.Vector3, color: THREE.Color, size: number) {
    const s = this.splats[this.splatIdx++ % MAX_SPLATS];
    s.visible = true;
    s.position.copy(point).addScaledVector(normal, 0.004);
    s.lookAt(this.d.copy(point).add(normal));
    s.rotateZ(Math.random() * Math.PI * 2);
    s.scale.set(size * (0.8 + Math.random() * 0.5), size * (0.6 + Math.random() * 0.5), 1);
    (s.material as THREE.MeshBasicMaterial).color.copy(color);
  }

  clearSplats() { for (const s of this.splats) s.visible = false; }

  update(dt: number) {
    let n = 0;
    for (const ball of this.balls) {
      if (!ball.alive) continue;
      ball.t += dt;
      this.a.copy(ball.p);
      const sp = ball.v.length();
      ball.v.multiplyScalar(Math.max(0, 1 - BALL.drag * sp * dt));
      ball.v.y -= BALL.gravity * dt;
      ball.p.addScaledVector(ball.v, dt);
      this.b.copy(ball.p);

      // players first
      let hitT: HitTarget | null = null, bestT = 2;
      for (const tg of this.targets) { const t = tg.testSegment(this.a, this.b, BALL.radius); if (t !== null && t < bestT) { bestT = t; hitT = tg; } }

      // world
      this.d.subVectors(this.b, this.a);
      const len = this.d.length();
      this.ray.set(this.a, this.d.normalize()); this.ray.far = len;
      const hits = this.ray.intersectObjects(this.solids, false);
      const wh = hits[0];
      if (wh && wh.distance / len < bestT) hitT = null;

      if (hitT) {
        const p = this.a.clone().lerp(this.b, bestT);
        hitT.onHit(p, ball.owner);
        ball.alive = false;
      } else if (wh) {
        const normal = wh.face ? wh.face.normal.clone().transformDirection(wh.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
        const cos = Math.abs(normal.dot(this.d));
        const breakChance = Math.min(1, Math.max(0.12, (sp / BALL.speed) * cos * 1.35));
        if (Math.random() < breakChance) {
          this.splat(wh.point, normal, ball.color, 0.07 + Math.random() * 0.06);
          this.onBreakNear?.(wh.point);
          ball.alive = false;
        } else {
          // bounce: reflect, lose most of the speed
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
        this.tmp.scale.set(1, 1, 1 + Math.min(9, sp2 * 0.09));
        this.tmp.updateMatrix();
        this.mesh.setMatrixAt(n, this.tmp.matrix); this.mesh.setColorAt(n, ball.color); n++;
      }
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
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
