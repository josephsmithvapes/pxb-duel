// Inflatable bunker meshes, built procedurally so they stay light on phones.
// Base shape is a superellipsoid (a box or cylinder with soft, air-filled edges),
// then tapered, wrinkled at the seams and vertex-coloured for panels and caps.
import * as THREE from 'three';
import type { Bunker } from '../shared/field';

const sgnPow = (v: number, e: number) => Math.sign(v) * Math.pow(Math.abs(v), e);

interface Opts {
  a: number; b: number; c: number; // half sizes x, y (height), z
  e1: number; // vertical squareness (small = flat top/bottom)
  e2: number; // horizontal squareness (1 = round, small = square)
  taper?: number; // 0 = straight sides, ~0.95 = pyramid
  seams?: number[]; // seam heights (0..1) pressed into the vinyl
  pucker?: number; // radial wrinkles near the top and bottom (cans)
  noise?: number;
  segU?: number; segV?: number;
}

function inflatable(o: Opts): THREE.BufferGeometry {
  const U = o.segU ?? 40, V = o.segV ?? 28;
  const pos: number[] = [], idx: number[] = [];
  for (let j = 0; j <= V; j++) {
    const v = -Math.PI / 2 + (j / V) * Math.PI;
    for (let i = 0; i <= U; i++) {
      const u = -Math.PI + (i / U) * Math.PI * 2;
      const cv = sgnPow(Math.cos(v), o.e1);
      let x = o.a * cv * sgnPow(Math.cos(u), o.e2);
      let y = o.b * sgnPow(Math.sin(v), o.e1);
      let z = o.c * cv * sgnPow(Math.sin(u), o.e2);
      const t = (y + o.b) / (2 * o.b); // 0 bottom .. 1 top
      if (o.taper) { const k = 1 - o.taper * t; x *= k; z *= k; }
      pos.push(x, y + o.b, z);
    }
  }
  for (let j = 0; j < V; j++) for (let i = 0; i < U; i++) {
    const a = j * (U + 1) + i, b = a + U + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();

  // surface detail along the normal: seams, pucker, gentle unevenness of the vinyl
  const p = g.attributes.position as THREE.BufferAttribute, n = g.attributes.normal as THREE.BufferAttribute;
  const H = o.b * 2;
  for (let k = 0; k < p.count; k++) {
    const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
    const t = y / H;
    let d = 0;
    for (const s of o.seams ?? []) d -= 0.012 * Math.exp(-((((t - s) * H) / 0.025) ** 2));
    if (o.pucker) {
      const ang = Math.atan2(z, x);
      const edge = Math.max(0, Math.abs(t - 0.5) * 2 - 0.82) / 0.18; // 0 in the middle, 1 at the rims
      d -= o.pucker * edge * (0.5 + 0.5 * Math.sin(ang * 14));
    }
    if (o.noise) d += o.noise * (Math.sin(x * 9.1 + y * 4.3) * Math.sin(z * 7.7 - y * 6.1));
    p.setXYZ(k, x + n.getX(k) * d, y + n.getY(k) * d, z + n.getZ(k) * d);
  }
  g.computeVertexNormals();
  return g;
}

function paint(g: THREE.BufferGeometry, fn: (x: number, y: number, z: number, ny: number) => THREE.Color) {
  const p = g.attributes.position as THREE.BufferAttribute, n = g.attributes.normal as THREE.BufferAttribute;
  const col = new Float32Array(p.count * 3);
  for (let k = 0; k < p.count; k++) { const c = fn(p.getX(k), p.getY(k), p.getZ(k), n.getY(k)); col.set([c.r, c.g, c.b], k * 3); }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
}

export const PALETTE = {
  // black & white field: white bunkers trimmed black, black bunkers trimmed white
  white: new THREE.Color(0xe9e9ea),
  black: new THREE.Color(0x141517),
  // old names, kept for the shapes below
  get blue() { return this.white; },
  get red() { return this.black; },
};

export function bunkerGeometry(b: Bunker): THREE.BufferGeometry {
  let g: THREE.BufferGeometry;
  const blue = () => PALETTE.blue, red = () => PALETTE.red;
  switch (b.kind) {
    case 'temple':
      g = inflatable({ a: b.hx, b: b.h / 2, c: b.hz, e1: 0.22, e2: 0.28, taper: 0.38, seams: [0.3, 0.62, 0.9], noise: 0.004 });
      paint(g, blue); break;
    case 'dorito':
      g = inflatable({ a: b.hx, b: b.h / 2, c: b.hz, e1: 0.3, e2: 0.3, taper: 0.96, noise: 0.006 });
      g.rotateY(Math.PI / 4 * 0); paint(g, blue); break;
    case 'can': case 'tree':
      g = inflatable({ a: b.hx, b: b.h / 2, c: b.hx, e1: 0.3, e2: 1, pucker: 0.02, noise: 0.003 });
      paint(g, blue); break;
    case 'cube': case 'maya': {
      g = inflatable({ a: b.hx, b: b.h / 2, c: b.hz, e1: 0.2, e2: 0.22, noise: 0.006 });
      const top = b.h - 0.12;
      paint(g, (_x, y, _z, ny) => (y > top && ny > 0.5 ? (b.kind === 'maya' ? PALETTE.white : PALETTE.black) : b.kind === 'maya' ? PALETTE.black : PALETTE.white));
      break;
    }
    case 'brick': {
      g = inflatable({ a: b.hx, b: b.h / 2, c: b.hz, e1: 0.22, e2: 0.2, seams: [0.5], noise: 0.006 });
      const top = b.h - 0.1;
      paint(g, (_x, y, _z, ny) => (y > top && ny > 0.5 ? PALETTE.white : PALETTE.black));
      break;
    }
    case 'log':
      g = inflatable({ a: b.hx, b: b.h / 2, c: b.hz, e1: 0.25, e2: 0.2, noise: 0.005 });
      paint(g, blue); break;
    case 'snake': case 'tube': {
      // tube lying along Z: build upright, then lay it down
      const r = Math.min(b.hx, b.h / 2), half = b.hz;
      g = inflatable({ a: r, b: half, c: r, e1: 0.14, e2: 1, noise: 0.003, segU: 32, segV: 40 });
      g.translate(0, -half, 0); // centre on origin
      paint(g, (_x, y) => (Math.abs(y) > half - 0.12 ? PALETTE.blue : PALETTE.red));
      g.rotateX(Math.PI / 2); g.translate(0, r, 0);
      g.computeVertexNormals();
      break;
    }
    default:
      g = inflatable({ a: b.hx, b: b.h / 2, c: b.hz, e1: 0.25, e2: 0.25 }); paint(g, red);
  }
  return g;
}
