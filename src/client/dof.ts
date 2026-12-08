import * as THREE from 'three';

/**
 * Depth of field for when you're fully peeked out: the distance band your opponent is in
 * stays sharp, your own bunker up close and the far end go soft.
 * Only costs anything while `amount` > 0; otherwise the game renders straight to the screen.
 */
export class DepthOfField {
  private rt: THREE.WebGLRenderTarget;
  private quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  amount = 0;
  /** tunnel focus for a peeking gunfight (0..1): sharp circle at the crosshair, blurred dark edges */
  tunnel = 0;
  /** settings: depth-of-field blur size (x the default) and in-focus band (share of the distance to her);
   *  tunnel strength on the 0-10 scale of the mock-up */
  dofStrength = 1; dofBand = 0.22; tunnelStrength = 7;
  focus = 20;

  constructor(private renderer: THREE.WebGLRenderer) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    this.rt = new THREE.WebGLRenderTarget(size.x, size.y, { depthTexture: new THREE.DepthTexture(size.x, size.y), type: THREE.HalfFloatType });
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: this.rt.texture }, tDepth: { value: this.rt.depthTexture },
        near: { value: 0.1 }, far: { value: 200 }, focus: { value: 20 }, amount: { value: 0 },
        texel: { value: new THREE.Vector2(1 / size.x, 1 / size.y) }, maxPx: { value: 7 }, tunnel: { value: 0 }, aspect: { value: 1 }, band: { value: 0.22 }, tIn: { value: 0.21 }, tOut: { value: 0.39 }, tBlur: { value: 0.017 }, tDark: { value: 0.35 },
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform sampler2D tColor, tDepth; uniform float near, far, focus, amount, maxPx, tunnel, aspect, band, tIn, tOut, tBlur, tDark; uniform vec2 texel; varying vec2 vUv;
        float lin(float z) { float n = z * 2.0 - 1.0; return 2.0 * near * far / (far + near - n * (far - near)); }
        float coc(float d) {
          float bw = focus * band, ramp = focus * 0.45;
          // up close (your own bunker) goes soft faster than the far end
          float k = d < focus ? (focus - d - bw) / (ramp * 0.6) : (d - focus - bw) / ramp;
          return clamp(k, 0.0, 1.0);
        }
        void main() {
          float d = lin(texture2D(tDepth, vUv).r);
          // tunnel: strength 7 of the mock-up (sharp inside ~21% of the half-diagonal, full blur by ~39%)
          vec2 c = (vUv - 0.5) * vec2(aspect, 1.0); float rr = length(c) / length(vec2(aspect, 1.0) * 0.5);
          float tun = smoothstep(tIn, tOut, rr) * tunnel;
          float r = max(coc(d) * amount * maxPx, tun * tBlur / texel.x);
          float dark = 1.0 - smoothstep(tOut * 0.7, 1.0, rr) * tDark * tunnel;
          vec4 base = texture2D(tColor, vUv);
          if (r < 0.5) { gl_FragColor = vec4(base.rgb * dark, 1.0); return; }
          vec3 acc = base.rgb; float w = 1.0;
          for (int i = 1; i < 20; i++) {
            float fi = float(i); float a = fi * 2.39996; float rr = sqrt(fi / 19.0) * r;
            vec2 o = vec2(cos(a), sin(a)) * rr * texel;
            float ds = lin(texture2D(tDepth, vUv + o).r);
            // don't pull sharp, in-focus things into the blur around them
            float ws = max(max(coc(ds) * amount, tun), 0.15);
            acc += texture2D(tColor, vUv + o).rgb * ws; w += ws;
          }
          gl_FragColor = vec4(acc / w * dark, 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  resize() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.rt.setSize(size.x, size.y);
    this.quad.material.uniforms.texel.value.set(1 / size.x, 1 / size.y);
    this.quad.material.uniforms.maxPx.value = 7 * this.renderer.getPixelRatio();
  }

  /** draws the scene with depth of field to the screen (call instead of renderer.render) */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const r = this.renderer, u = this.quad.material.uniforms;
    if (this.rt.width !== r.getDrawingBufferSize(new THREE.Vector2()).x) this.resize();
    u.near.value = camera.near; u.far.value = camera.far; u.focus.value = this.focus; u.amount.value = this.amount; u.tunnel.value = this.tunnel; u.aspect.value = camera.aspect;
    // same mapping as the mock-up's strength slider: the sharp circle tightens and the blur and darkening grow
    const a = this.tunnelStrength, out = Math.max(0.12, (60 - a * 3) / 100);
    u.tIn.value = out * 0.55; u.tOut.value = out; u.tBlur.value = a * 0.9 / 380; u.tDark.value = a * 0.05;
    u.band.value = this.dofBand; u.maxPx.value = 7 * this.dofStrength * this.renderer.getPixelRatio();
    r.setRenderTarget(this.rt); r.clear(); r.render(scene, camera);
    r.setRenderTarget(null); r.render(this.scene, this.cam);
  }
}
