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
  drawRadius: 0.016, // drawn a little bigger so streams read on a phone
  life: 2.2,
  rof: 10.2, // balls per second
};

interface Ball { p: THREE.Vector3; v: THREE.Vector3; t: number; alive: boolean; color: THREE.Color; owner: number }

export interface HitTarget {
  /** returns distance along the segment (0..1) if hit, else null */
  testSegment(a: THREE.Vector3, b: THREE.Vector3, r: number): number | null;
  onHit(point: THREE.Vector3, owner: number): void;
}

const MAX_BALLS = 160, MAX_SPLATS = 260;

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
    for (let i = 0; i < MAX_BALLS; i++) this.balls.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), t: 0, alive: false, color: new THREE.Color(), owner: 0 });
    const splatGeo = new THREE.CircleGeometry(1, 10);
    for (let i = 0; i < MAX_SPLATS; i++) {
      const s = new THREE.Mesh(splatGeo, new THREE.MeshBasicMaterial({ color: 0xff4fa3, transparent: true, opacity: 0.92, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }));
      s.visible = false; scene.add(s); this.splats.push(s);
    }
  }

  fire(origin: THREE.Vector3, dir: THREE.Vector3, color: number, owner: number) {
    const ball = this.balls.find((b) => !b.alive);
    if (!ball) return;
    ball.alive = true; ball.t = 0; ball.owner = owner;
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
        this.tmp.position.copy(ball.p); this.tmp.updateMatrix();
        this.mesh.setMatrixAt(n, this.tmp.matrix); this.mesh.setColorAt(n, ball.color); n++;
      }
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

/** Closest-approach test between a ball's path segment (a->b) and a vertical capsule. */
export function segmentCapsule(a: THREE.Vector3, b: THREE.Vector3, r: number, cx: number, cz: number, y0: number, y1: number, cr: number): number | null {
  // sample along the segment (segments are short: <2 m per frame)
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t, z = a.z + (b.z - a.z) * t;
    const yy = Math.max(y0, Math.min(y1, y));
    const d = Math.hypot(x - cx, y - yy, z - cz);
    if (d < cr + r) return t;
  }
  return null;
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
