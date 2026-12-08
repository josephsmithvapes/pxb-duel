// Procedural canvas textures: turf, concrete, netting and paint splats. Generated once at load.
import * as THREE from 'three';

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

function canvas(w: number, h: number) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  return [c, c.getContext('2d')!] as const;
}

function tex(c: HTMLCanvasElement, repeat: [number, number] | null, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); }
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Artificial turf: short blades in several greens, dark rubber infill, soft tonal patches. Tiles ~1.5 m. */
export function turfTextures(base: THREE.Color, repeat: [number, number]) {
  const S = 1024;
  const [c, x] = canvas(S, S);
  const hsl = { h: 0, s: 0, l: 0 }; base.getHSL(hsl);
  const col = (dl: number, ds = 0, dh = 0) => `hsl(${((hsl.h + dh) * 360).toFixed(1)},${Math.max(0, Math.min(100, (hsl.s + ds) * 100)).toFixed(1)}%,${Math.max(0, Math.min(100, (hsl.l + dl) * 100)).toFixed(1)}%)`;
  hsl.l = Math.min(0.62, hsl.l * 1.45 + 0.04); hsl.s = Math.min(1, hsl.s * 1.05); // lit by PBR now, not toon: lift it
  x.fillStyle = col(-0.04); x.fillRect(0, 0, S, S);
  // tile-safe drawing: repeat each mark across the edges
  const wrap = (fn: (ox: number, oy: number) => void) => { for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) fn(ox, oy); };
  // tonal patches
  for (let i = 0; i < 70; i++) {
    const px = rnd(0, S), py = rnd(0, S), r = rnd(40, 160), dl = rnd(-0.05, 0.05);
    wrap((ox, oy) => {
      const g = x.createRadialGradient(px + ox, py + oy, 0, px + ox, py + oy, r);
      g.addColorStop(0, col(dl, 0, rnd(-0.01, 0.01)).replace('hsl', 'hsla').replace(')', ',0.35)')); g.addColorStop(1, col(dl).replace('hsl', 'hsla').replace(')', ',0)'));
      x.fillStyle = g; x.fillRect(px + ox - r, py + oy - r, r * 2, r * 2);
    });
  }
  // rubber infill crumbs between blades
  for (let i = 0; i < 9000; i++) { x.fillStyle = `rgba(20,20,18,${rnd(0.25, 0.6)})`; const px = rnd(0, S), py = rnd(0, S), r = rnd(0.6, 1.6); x.fillRect(px, py, r, r); }
  // blades: short strokes, mostly leaning one way like brushed turf
  x.lineCap = 'round';
  for (let i = 0; i < 70000; i++) {
    const px = rnd(0, S), py = rnd(0, S), a = rnd(-0.9, 0.9) + Math.PI / 2 + (Math.random() < 0.2 ? Math.PI : 0), len = rnd(3, 9);
    x.strokeStyle = col(rnd(-0.08, 0.1), rnd(-0.08, 0.06), rnd(-0.015, 0.015));
    x.lineWidth = rnd(0.8, 1.8);
    const ex = px + Math.cos(a) * len, ey = py + Math.sin(a) * len;
    if (px < 10 || py < 10 || px > S - 10 || py > S - 10) wrap((ox, oy) => { x.beginPath(); x.moveTo(px + ox, py + oy); x.lineTo(ex + ox, ey + oy); x.stroke(); });
    else { x.beginPath(); x.moveTo(px, py); x.lineTo(ex, ey); x.stroke(); }
  }
  // a few bright blade tips catching the overhead lights
  for (let i = 0; i < 4000; i++) { x.fillStyle = col(rnd(0.12, 0.2), -0.05); x.fillRect(rnd(0, S), rnd(0, S), 1.2, 1.2); }
  return { map: tex(c, repeat), bump: tex(c, repeat, false) };
}

/** Polished warehouse concrete with stains and saw-cut joints. Tiles 6 m. */
export function concreteTexture(base: THREE.Color, repeat: [number, number]) {
  const S = 1024;
  const [c, x] = canvas(S, S);
  x.fillStyle = '#' + base.getHexString(); x.fillRect(0, 0, S, S);
  for (let i = 0; i < 60; i++) {
    const px = rnd(0, S), py = rnd(0, S), r = rnd(30, 220);
    const g = x.createRadialGradient(px, py, 0, px, py, r);
    const dark = Math.random() < 0.6;
    g.addColorStop(0, dark ? `rgba(0,0,0,${rnd(0.05, 0.16)})` : `rgba(255,255,255,${rnd(0.03, 0.07)})`); g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g; x.fillRect(px - r, py - r, r * 2, r * 2);
  }
  for (let i = 0; i < 25000; i++) { x.fillStyle = `rgba(${Math.random() < 0.5 ? '0,0,0' : '255,255,255'},${rnd(0.03, 0.1)})`; x.fillRect(rnd(0, S), rnd(0, S), 1.5, 1.5); }
  // tyre scuffs
  for (let i = 0; i < 10; i++) { x.strokeStyle = `rgba(0,0,0,${rnd(0.05, 0.12)})`; x.lineWidth = rnd(8, 18); x.beginPath(); const px = rnd(0, S), py = rnd(0, S); x.moveTo(px, py); x.bezierCurveTo(px + rnd(-200, 200), py + rnd(-200, 200), px + rnd(-300, 300), py + rnd(-300, 300), px + rnd(-400, 400), py + rnd(-400, 400)); x.stroke(); }
  // saw-cut control joints at the tile edges
  x.strokeStyle = 'rgba(0,0,0,0.45)'; x.lineWidth = 3; x.strokeRect(1, 1, S - 2, S - 2);
  return tex(c, repeat);
}

/** Black knotted netting (alpha). One cell ~5 cm. */
export function netTexture(repeat: [number, number]) {
  const S = 128, [c, x] = canvas(S, S);
  x.clearRect(0, 0, S, S);
  x.strokeStyle = 'rgba(12,12,14,0.95)'; x.lineWidth = 3;
  // diamond mesh
  for (let i = -1; i <= 1; i++) {
    x.beginPath(); x.moveTo(i * S, 0); x.lineTo(i * S + S, S); x.stroke();
    x.beginPath(); x.moveTo(i * S + S, 0); x.lineTo(i * S, S); x.stroke();
  }
  x.fillStyle = 'rgba(12,12,14,1)';
  for (const [px, py] of [[0, 0], [S, 0], [0, S], [S, S], [S / 2, S / 2]]) { x.beginPath(); x.arc(px, py, 4, 0, Math.PI * 2); x.fill(); }
  const t = tex(c, repeat); t.anisotropy = 4;
  return t;
}

/** Irregular paint splat masks (white on transparent; tinted per ball). */
export function splatTextures(n = 6): THREE.Texture[] {
  const out: THREE.Texture[] = [];
  for (let k = 0; k < n; k++) {
    const S = 256, [c, x] = canvas(S, S), cx = S / 2, cy = S / 2;
    x.fillStyle = '#fff';
    // wobbly core
    const R = S * 0.2, pts = 48, ph = [rnd(0, 6), rnd(0, 6), rnd(0, 6)];
    x.beginPath();
    for (let i = 0; i <= pts; i++) {
      const a = (i / pts) * Math.PI * 2;
      const r = R * (1 + 0.18 * Math.sin(a * 3 + ph[0]) + 0.1 * Math.sin(a * 7 + ph[1]) + 0.06 * Math.sin(a * 13 + ph[2]));
      if (i === 0) x.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); else x.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    x.fill();
    // fingers: tapered spikes flung out of the core
    const fingers = 7 + Math.floor(rnd(0, 7));
    for (let i = 0; i < fingers; i++) {
      const a = rnd(0, Math.PI * 2), l = R * rnd(0.6, 1.6), w = R * rnd(0.1, 0.24);
      const bx = cx + Math.cos(a) * R * 0.7, by = cy + Math.sin(a) * R * 0.7, tx = cx + Math.cos(a) * (R + l), ty = cy + Math.sin(a) * (R + l);
      x.beginPath(); x.moveTo(bx + Math.cos(a + 1.57) * w, by + Math.sin(a + 1.57) * w); x.lineTo(tx, ty); x.lineTo(bx + Math.cos(a - 1.57) * w, by + Math.sin(a - 1.57) * w); x.fill();
      x.beginPath(); x.arc(tx, ty, w * 0.7, 0, Math.PI * 2); x.fill();
    }
    // droplets ring
    for (let i = 0; i < 26; i++) {
      const a = rnd(0, Math.PI * 2), d = R * rnd(1.3, 2.9), r = rnd(1.5, 6) * (1.6 - d / (R * 3));
      x.beginPath(); x.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d, Math.max(1, r), 0, Math.PI * 2); x.fill();
    }
    const t = tex(c, null); t.anisotropy = 4; out.push(t);
  }
  return out;
}

/** A run of paint: blob at the top, a narrowing trail below. Plane space: top = +Y. */
export function dripTexture(): THREE.Texture {
  const W = 64, H = 256, [c, x] = canvas(W, H);
  x.fillStyle = '#fff';
  const lanes = 2 + Math.floor(rnd(0, 2));
  for (let i = 0; i < lanes; i++) {
    const lx = W / 2 + rnd(-14, 14), w = rnd(4, 8), len = rnd(H * 0.45, H * 0.92);
    x.beginPath(); x.moveTo(lx - w / 2, 10); x.lineTo(lx - w * 0.3, len); x.lineTo(lx + w * 0.3, len); x.lineTo(lx + w / 2, 10); x.fill();
    x.beginPath(); x.arc(lx, len, w * 0.55, 0, Math.PI * 2); x.fill();
  }
  x.beginPath(); x.ellipse(W / 2, 14, 22, 14, 0, 0, Math.PI * 2); x.fill();
  const t = tex(c, null); t.anisotropy = 4; return t;
}
