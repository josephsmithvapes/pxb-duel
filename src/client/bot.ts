// Practice opponent: tucks behind a bunker and pops out to either side.
// Greybox stand-in until the real bot (exposure-aware) and online play.
import * as THREE from 'three';
import { segmentCapsule, type HitTarget } from './paint';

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
  }

  update(dt: number, faceX: number, faceZ: number) {
    this.timer -= dt;
    if (this.timer <= 0) {
      if (this.out) { this.target = 0; this.out = false; this.timer = 0.9 + Math.random() * 1.8; }
      else { this.target = (Math.random() < 0.5 ? -1 : 1) * this.peekDist; this.out = true; this.timer = 0.5 + Math.random() * 0.8; }
    }
    const rate = this.out ? 1 / 0.15 : 1 / 0.1;
    const d = this.target - this.offset;
    this.offset += Math.sign(d) * Math.min(Math.abs(d), rate * this.peekDist * dt);
    this.group.position.x = this.homeX + this.offset;
    this.group.lookAt(faceX, 0, faceZ);
    this.flash = Math.max(0, this.flash - dt * 3);
    (this.body.material as THREE.MeshToonMaterial).emissive.setRGB(this.flash, this.flash * 0.3, this.flash * 0.6);
  }

  testSegment(a: THREE.Vector3, b: THREE.Vector3, r: number) {
    const p = this.group.position;
    return segmentCapsule(a, b, r, p.x, p.z, 0.3, 1.6, 0.27);
  }

  onHit() { this.hits++; this.flash = 1; this.onHitCb?.(); }
}
