// Team kits: pro-style sublimated designs painted onto the outfit meshes in the shader, from their
// rest-pose positions, so they hold on any UV layout and stay put while the character animates.
import * as THREE from 'three';

export type TeamId = 'red' | 'blue';
export type DesignId = 'stripe' | 'chevron' | 'split';
export interface Kit { team: TeamId; design: DesignId; number: number }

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
  try { const s = localStorage.getItem(KIT_KEY); if (s) return { team: 'red', design: 'stripe', number: 7, ...JSON.parse(s) }; } catch { /* storage unavailable */ }
  return { team: 'red', design: 'stripe', number: 7 };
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
  return 0;
}

const GLSL = /* glsl */ `
uniform vec3 uPrimary; uniform vec3 uSecondary; uniform vec3 uAccent;
uniform float uDesign; uniform float uPart; uniform sampler2D uNumber;
varying vec3 vRest;
vec3 kitColour() {
  vec3 p = vRest; float ax = abs(p.x);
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
  return u;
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
    } else if (m.name === 'Body' || /Body/.test(m.name)) hideCoveredSkin(m, true);
  });
}
