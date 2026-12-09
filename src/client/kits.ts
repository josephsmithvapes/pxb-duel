// Team kits: pro-style sublimated designs painted onto the outfit meshes in the shader, from their
// rest-pose positions, so they hold on any UV layout and stay put while the character animates.
import * as THREE from 'three';

export type TeamId = 'red' | 'blue';
export type DesignId = 'stripe' | 'chevron' | 'split';
export type PantsDesignId = 'shards' | 'blocks' | 'bolt' | 'digital';
export interface Kit { team: TeamId; design: DesignId; number: number; pants: PantsDesignId; combo: number; wrap?: WrapId; model?: ModelId }
export const PANTS_DESIGNS: Record<PantsDesignId, { label: string; code: number }> = {
  shards: { label: 'SHARDS', code: 0 },
  blocks: { label: 'BLOCKS', code: 1 },
  bolt: { label: 'BOLT', code: 2 },
  digital: { label: 'DIGITAL', code: 3 },
};
/** Pants colour combos [base, second, third]; the first follows your team. */
export const COMBOS: { label: string; c: [number, number, number] | null }[] = [
  { label: 'TEAM', c: null },
  { label: 'NEON', c: [0x111214, 0x39ff14, 0xf2f2f2] },
  { label: 'BUBBLEGUM', c: [0xf2f2f2, 0xff2d95, 0x141414] },
  { label: 'EMBER', c: [0x3a3d42, 0xff6a13, 0x101010] },
  { label: 'VAPOR', c: [0x14a3a8, 0x7b2bff, 0xf5f5f5] },
  { label: 'PATRIOT', c: [0x0f1f4d, 0xd7263d, 0xf4f4f4] },
];

export const TEAMS: Record<TeamId, { label: string; primary: number; secondary: number; accent: number }> = {
  red: { label: 'RED', primary: 0xc8102e, secondary: 0xf2f2f2, accent: 0x121212 },
  blue: { label: 'BLUE', primary: 0x0b3d91, secondary: 0xf2f2f2, accent: 0xffc72c },
};
export const DESIGNS: Record<DesignId, { label: string; code: number }> = {
  stripe: { label: 'STRIPE', code: 0 },
  chevron: { label: 'CHEVRON', code: 1 },
  split: { label: 'SPLIT', code: 2 },
};

const KIT_KEY = 'pxb.kit.v1';
export function loadKit(): Kit {
  try { const s = localStorage.getItem(KIT_KEY); if (s) return { team: 'red', design: 'stripe', number: 7, pants: 'shards', combo: 0, ...JSON.parse(s) }; } catch { /* storage unavailable */ }
  return { team: 'red', design: 'stripe', number: 7, pants: 'shards', combo: 0 };
}
export function saveKit(k: Kit) { try { localStorage.setItem(KIT_KEY, JSON.stringify(k)); } catch { /* ignore */ } }
export const otherTeam = (t: TeamId): TeamId => (t === 'red' ? 'blue' : 'red');

/** Big block number, white on transparent, for the back of the jersey. */
function numberTexture(n: number) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  const x = c.getContext('2d')!;
  x.fillStyle = '#fff'; x.font = '900 190px "Barlow Condensed", Impact, Arial Black, sans-serif';
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(String(n), 128, 140);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; return t;
}

type KitUniforms = { uPrimary: { value: THREE.Color }; uSecondary: { value: THREE.Color }; uAccent: { value: THREE.Color }; uDesign: { value: number }; uPart: { value: number }; uNumber: { value: THREE.Texture } };

/** Which piece a mesh is, by name: 0 body of the jersey, 1 sleeve, 2 cuff, 3 lettering. */
function partOf(name: string) {
  if (/Jersey_Sleeve/.test(name)) return 1;
  if (/Jersey_Cuff/.test(name)) return 2;
  if (/Jersey_Text/.test(name)) return 3;
  if (/Pants/.test(name)) return 4;
  return 0;
}

const GLSL = /* glsl */ `
uniform vec3 uPrimary; uniform vec3 uSecondary; uniform vec3 uAccent;
uniform float uDesign; uniform float uPart; uniform sampler2D uNumber;
varying vec3 vRest;
float h21(vec2 q) { return fract(sin(dot(q, vec2(127.1, 311.7))) * 43758.5453); }
vec3 pick3(float i, vec3 a, vec3 b, vec3 c) { return i < 0.5 ? a : (i < 1.5 ? b : c); }
vec3 pantsColour(vec3 p) {
  // large geometric designs; uDesign carries the pants design here
  float ax = abs(p.x);
  if (uDesign < 0.5) {
    // SHARDS: a lattice of big triangles in three colours
    vec2 q = vec2(p.x * 7.0 + (p.z > 0.0 ? 0.0 : 0.5), p.y * 5.0);
    vec2 cell = floor(q); vec2 f = fract(q);
    float up = step(1.0, f.x + f.y);
    float i = floor(h21(cell + up * 17.0) * 3.0);
    return pick3(i, uPrimary, uSecondary, uAccent);
  } else if (uDesign < 1.5) {
    // BLOCKS: each leg its own colour, a hip yoke and a knee band
    vec3 c = p.x > 0.0 ? uPrimary : uSecondary;
    c = mix(c, uAccent, step(0.27, p.y) * step(p.y, 0.33));
    c = mix(c, p.x > 0.0 ? uSecondary : uPrimary, step(0.53, p.y));
    return c;
  } else if (uDesign < 2.5) {
    // BOLT: a zigzag down the outside of each leg
    float zz = abs(fract(p.y * 7.0) - 0.5) * 2.0;
    float centre = 0.095 + 0.035 * zz;
    float d = abs(ax - centre);
    vec3 c = uPrimary;
    c = mix(c, uAccent, step(d, 0.026));
    c = mix(c, uSecondary, step(d, 0.016));
    return c;
  }
  // DIGITAL: big pixel camo, two scales layered
  vec2 a = floor(vec2(p.x, p.y) * vec2(16.0, 14.0)), b = floor(vec2(p.x, p.y) * vec2(6.0, 5.0));
  float k = h21(b) * 0.6 + h21(a) * 0.4;
  return k < 0.45 ? uPrimary : (k < 0.72 ? uSecondary : uAccent);
}
vec3 kitColour() {
  vec3 p = vRest; float ax = abs(p.x);
  if (uPart > 3.5) return pantsColour(p);
  if (uPart > 2.5) return uAccent;                // sleeve lettering
  if (uPart > 1.5) return uAccent;                // cuffs
  vec3 c = uPrimary;
  if (uDesign < 0.5) {
    // STRIPE: chest band with accent piping, two bands round each sleeve
    float band = step(0.695, p.y) * step(p.y, 0.745);
    float pipe = (step(0.689, p.y) * step(p.y, 0.695)) + (step(0.745, p.y) * step(p.y, 0.751));
    if (uPart < 0.5) { c = mix(c, uSecondary, band); c = mix(c, uAccent, pipe); }
    else { float s = step(0.135, ax) * step(ax, 0.150) + step(0.160, ax) * step(ax, 0.168); c = mix(c, uSecondary, s); }
  } else if (uDesign < 1.5) {
    // CHEVRON: a V across front and back, shoulders in the second colour
    float d = p.y - (0.805 - 0.6 * ax);
    float v = step(-0.05, d) * step(d, 0.0);
    float edge = step(0.0, d) * step(d, 0.008);
    if (uPart < 0.5) { c = mix(c, uSecondary, v); c = mix(c, uAccent, edge); c = mix(c, uSecondary, step(0.815, p.y)); }
    else { c = mix(c, uSecondary, step(0.79, p.y + 0.15 * (ax - 0.1))); }
  } else {
    // SPLIT: diagonal two-tone with an accent seam; the sleeves take opposite colours
    float s = p.x + (p.y - 0.70) * 0.9;
    if (uPart < 0.5) { c = mix(uPrimary, uSecondary, step(0.0, s)); c = mix(c, uAccent, step(abs(s), 0.007)); }
    else { c = p.x > 0.0 ? uSecondary : uPrimary; }
  }
  // number on the back
  if (uPart < 0.5 && p.z < 0.0) {
    vec2 uv = vec2((0.065 - p.x) / 0.13, (p.y - 0.578) / 0.115);
    if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
      float n = texture2D(uNumber, vec2(uv.x, uv.y)).a;
      c = mix(c, uDesign > 1.5 ? uAccent : (uDesign < 0.5 ? uSecondary : uAccent), n);
    }
  }
  return c;
}
`;

/** Turn an outfit mesh's material into a kit material (once), returning its uniforms. */
function kitMaterial(mesh: THREE.Mesh): KitUniforms {
  const existing = mesh.userData.kit as KitUniforms | undefined;
  if (existing) return existing;
  const u: KitUniforms = {
    uPrimary: { value: new THREE.Color() }, uSecondary: { value: new THREE.Color() }, uAccent: { value: new THREE.Color() },
    uDesign: { value: 0 }, uPart: { value: partOf(mesh.name) }, uNumber: { value: numberTexture(7) },
  };
  // matte sublimated polyester
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + GLSL)
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse * kitColour(), opacity );');
  };
  m.customProgramCacheKey = () => 'kit';
  mesh.material = m; mesh.userData.kit = u;
  makeStainable(mesh);
  return u;
}

/**
 * Paint stains on a character: a per-vertex 'stain' attribute (rgb + amount) mixed into the surface colour,
 * so hits colour the clothes and body themselves. Chains onto any existing material patch.
 */
export function makeStainable(mesh: THREE.Mesh) {
  const g = mesh.geometry as THREE.BufferGeometry;
  if (!g.getAttribute('stain')) g.setAttribute('stain', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 4), 4));
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const m of mats as THREE.Material[]) {
    if (m.userData.stain) continue;
    m.userData.stain = true;
    const prev = m.onBeforeCompile.bind(m), prevKey = m.customProgramCacheKey.bind(m);
    m.onBeforeCompile = (sh, r) => {
      prev(sh, r);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 stain;\nvarying vec4 vStain;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvStain = stain;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vStain;')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, vStain.rgb, clamp(vStain.a, 0.0, 1.0));');
    };
    m.customProgramCacheKey = () => prevKey() + '|stain';
    m.needsUpdate = true;
  }
}

/** The body hides skin flagged as covered by the outfit (no poke-through under a loose jersey). */
function hideCoveredSkin(mesh: THREE.Mesh, hide: boolean) {
  const g = mesh.geometry;
  if (!g.getAttribute('cover')) {
    const a = g.getAttribute('_cover'); if (!a) return;
    g.setAttribute('cover', a);
  }
  const m = mesh.material as THREE.MeshStandardMaterial;
  if (!m.userData.coverU) {
    const u = { uHideCovered: { value: hide ? 1 : 0 } };
    m.userData.coverU = u;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float cover; varying float vCover;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCover = cover;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uHideCovered; varying float vCover;')
        .replace('void main() {', 'void main() {\n  if (uHideCovered > 0.5 && vCover > 0.5) discard;');
    };
    m.customProgramCacheKey = () => 'covered-skin';
    m.needsUpdate = true;
  }
  m.userData.coverU.uHideCovered.value = hide ? 1 : 0;
}

/** Dress a character: colours, design and number on every outfit piece; hide the skin underneath. */
export function applyKit(root: THREE.Object3D, kit: Kit) {
  const t = TEAMS[kit.team];
  root.traverse((o) => {
    const m = o as THREE.Mesh; if (!m.isMesh) return;
    if (/^Jersey/.test(m.name)) {
      const u = kitMaterial(m);
      u.uPrimary.value.set(t.primary); u.uSecondary.value.set(t.secondary); u.uAccent.value.set(t.accent);
      u.uDesign.value = DESIGNS[kit.design].code;
      if (u.uNumber.value.userData.n !== kit.number) { u.uNumber.value.dispose(); u.uNumber.value = numberTexture(kit.number); u.uNumber.value.userData.n = kit.number; }
      m.castShadow = true;
    } else if (/^Pants/.test(m.name)) {
      const u = kitMaterial(m);
      const c = COMBOS[kit.combo]?.c ?? [t.primary, t.secondary, t.accent];
      u.uPrimary.value.set(c[0]); u.uSecondary.value.set(c[1]); u.uAccent.value.set(c[2]);
      u.uDesign.value = PANTS_DESIGNS[kit.pants].code;
      m.castShadow = true;
    } else if (/^Headwrap/.test(m.name)) {
      const w = kit.wrap ?? 'none';
      m.visible = w !== 'none';
      if (m.visible && m.userData.wrap !== w + kit.team) {
        m.userData.wrap = w + kit.team;
        m.material = new THREE.MeshStandardMaterial({ map: wrapTexture(w, kit), roughness: 0.85, side: THREE.DoubleSide }); makeStainable(m);
      }
      m.castShadow = true;
    } else if (m.name === 'Body' || /Body/.test(m.name)) hideCoveredSkin(m, true);
  });
}

/** which character model (both share the skeleton, clips and grips) */
export type ModelId = 'f1' | 'f2';
export const MODELS: Record<ModelId, { label: string; file: string }> = { f1: { label: 'MODEL 1', file: 'models/player_f.glb' }, f2: { label: 'MODEL 2', file: 'models/player_f2.glb' } };
export const BOT_MODEL_KEY = 'pxb.botmodel.v1';
export function loadBotModel(): ModelId { try { const m = localStorage.getItem(BOT_MODEL_KEY); if (m === 'f1' || m === 'f2') return m; } catch { /* ignore */ } return 'f1'; }

/** headwraps: tied round the upper forehead, knot at the back, two tails. Patterns drawn here (original designs). */
export type WrapId = 'none' | 'blossom' | 'splatter' | 'tiger' | 'stars' | 'camo' | 'flames' | 'team';
export const WRAPS: Record<WrapId, { label: string }> = {
  none: { label: 'NONE' }, blossom: { label: 'TEAL BLOSSOM' }, splatter: { label: 'SPLATTER' }, tiger: { label: 'TIGER' },
  stars: { label: 'STARS' }, camo: { label: 'CAMO' }, flames: { label: 'FLAMES' }, team: { label: 'TEAM' },
};
function rng(seed: number) { let x = seed; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; }; }
function wrapTexture(w: WrapId, kit: Kit): THREE.CanvasTexture {
  const W = 1024, H = 128, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!, r = rng(w.length * 977 + 13);
  const fill = (c: string) => { g.fillStyle = c; g.fillRect(0, 0, W, H); };
  if (w === 'blossom') {
    fill('#5fd3c6');
    g.lineCap = 'round';
    for (let b = 0; b < 7; b++) {
      // a gnarled branch wandering along the band, twigs off it
      let x = r() * W, y = r() * H, a = (r() - 0.5) * 0.8, wd = 9 + r() * 6;
      g.strokeStyle = '#2e3a40';
      for (let k = 0; k < 26 && wd > 1.2; k++) {
        const nx = x + Math.cos(a) * 14, ny = y + Math.sin(a) * 14;
        g.lineWidth = wd; g.beginPath(); g.moveTo(x, y); g.lineTo(nx, ny); g.stroke();
        if (r() < 0.25) { g.lineWidth = wd * 0.4; g.beginPath(); g.moveTo(nx, ny); g.lineTo(nx + (r() - 0.3) * 30, ny + (r() - 0.5) * 30); g.stroke(); }
        x = nx; y = ny; a += (r() - 0.5) * 0.7; wd *= 0.94;
      }
    }
    for (let f = 0; f < 46; f++) {
      const x = r() * W, y = r() * H, s = 6 + r() * 7;
      g.fillStyle = r() < 0.5 ? '#ff3d7f' : '#ff7aa8';
      for (let p = 0; p < 5; p++) { const a = p * 1.2566 + r() * 0.2; g.beginPath(); g.ellipse(x + Math.cos(a) * s * 0.6, y + Math.sin(a) * s * 0.6, s * 0.55, s * 0.4, a, 0, 7); g.fill(); }
      g.fillStyle = '#7a1030'; g.beginPath(); g.arc(x, y, s * 0.22, 0, 7); g.fill();
    }
  } else if (w === 'splatter') {
    fill('#c9cbcd');
    for (let i = 0; i < 900; i++) {
      const x = r() * W, y = r() * H, s = Math.pow(r(), 3) * 16 + 0.6;
      g.fillStyle = ['#ffffff', '#8b8f93', '#5d6166', '#e7e8e9', '#2b2e31'][Math.floor(r() * 5)]; g.globalAlpha = 0.55 + r() * 0.45;
      g.beginPath(); g.arc(x, y, s, 0, 7); g.fill();
      if (r() < 0.06) { g.fillRect(x - 0.8, y, 1.6, 10 + r() * 40); }
    }
    g.globalAlpha = 1;
  } else if (w === 'tiger') {
    fill('#ff8a1f');
    g.fillStyle = '#121212';
    for (let i = 0; i < 26; i++) {
      const x = i * (W / 26) + r() * 14, top = r() < 0.5;
      g.beginPath(); g.moveTo(x, top ? 0 : H); g.quadraticCurveTo(x + 18 + r() * 14, H / 2, x + 4 + r() * 10, top ? H * (0.55 + r() * 0.35) : H * (0.1 + r() * 0.35));
      g.quadraticCurveTo(x + 10, H / 2, x + 14, top ? 0 : H); g.fill();
    }
  } else if (w === 'stars') {
    fill('#14224d');
    g.fillStyle = '#d0213b'; g.fillRect(0, 0, W, 14); g.fillRect(0, H - 14, W, 14);
    g.fillStyle = '#ffffff';
    for (let i = 0; i < 30; i++) {
      const x = (i + 0.5) * (W / 30), y = H / 2 + (i % 2 ? 18 : -18), R = 13;
      g.beginPath(); for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? R * 0.42 : R; g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); } g.fill();
    }
  } else if (w === 'camo') {
    fill('#4f5a34');
    const cols = ['#2f3a22', '#6b6a3f', '#3c2e22', '#7f8459'], px = 8;
    for (let blob = 0; blob < 140; blob++) {
      const cx = r() * W, cy = r() * H, c = cols[Math.floor(r() * cols.length)];
      g.fillStyle = c;
      for (let k = 0; k < 18; k++) g.fillRect(Math.floor((cx + (r() - 0.5) * 50) / px) * px, Math.floor((cy + (r() - 0.5) * 30) / px) * px, px, px);
    }
  } else if (w === 'flames') {
    fill('#0d0d0f');
    for (const [col, k] of [['#d42a1a', 1], ['#ff7a1a', 0.7], ['#ffd23a', 0.42]] as const) {
      g.fillStyle = col;
      for (let i = 0; i < 18; i++) {
        const y = (i + 0.5) * (H / 18), len = (W * 0.55 + r() * W * 0.35) * k;
        g.beginPath(); g.moveTo(0, y - 7 * k); g.quadraticCurveTo(len * 0.6, y + (r() - 0.5) * 30, len, y + (r() - 0.5) * 10); g.quadraticCurveTo(len * 0.5, y + 8 * k, 0, y + 7 * k); g.fill();
      }
    }
  } else {
    const t = TEAMS[kit.team];
    fill('#' + new THREE.Color(t.primary).getHexString());
    g.fillStyle = '#' + new THREE.Color(t.secondary).getHexString(); g.fillRect(0, 10, W, 12); g.fillRect(0, H - 22, W, 12);
  }
  const tex = new THREE.CanvasTexture(cv); tex.wrapS = THREE.RepeatWrapping; tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  return tex;
}
