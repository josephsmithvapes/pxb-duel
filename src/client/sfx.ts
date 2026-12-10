// Tiny synthesized sounds so the greybox has feedback without any audio files.
export class Sfx {
  private ctx?: AudioContext;
  private noise?: AudioBuffer;

  unlock() {
    if (this.ctx) return;
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC();
      const len = this.ctx.sampleRate * 0.3;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    } catch { /* no audio */ }
  }

  private burst(freq: number, q: number, dur: number, gain: number, type: BiquadFilterType = 'bandpass') {
    const c = this.ctx; if (!c || !this.noise) return;
    const src = c.createBufferSource(); src.buffer = this.noise;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain(); g.gain.setValueAtTime(gain, c.currentTime); g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + dur);
    src.connect(f).connect(g).connect(c.destination); src.start(); src.stop(c.currentTime + dur);
  }

  shot() { this.burst(900 + Math.random() * 200, 1.2, 0.07, 0.35); this.burst(180, 0.8, 0.05, 0.3, 'lowpass'); }
  /** a paintball hitting a bunker: a short wet slap on foam plus a soft low thud; v 0..1 is how close/loud */
  splat(v: number) { const f = 0.8 + Math.random() * 0.4; this.burst(1100 * f, 0.9, 0.045, 0.3 * v); this.burst(2600 * f, 1.5, 0.02, 0.1 * v); this.burst(160 * f, 0.7, 0.07, 0.35 * v, 'lowpass'); }
  breakNear(amount: number) { this.burst(2400, 2, 0.06, 0.25 * amount + 0.05); }
  /** a ball skipping off a plastic hopper: a hollow, springy "tock" with a quick rattle after it. v 0..1 is how close */
  hopper(v: number) {
    const c = this.ctx; if (!c) return;
    const g0 = 0.05 + 0.16 * Math.max(0, Math.min(1, v));
    for (const [dt, f0, f1, gm] of [[0, 1500, 620, 1], [0.045, 1100, 520, 0.55]] as const) {
      const o = c.createOscillator(), g = c.createGain(); o.type = 'triangle';
      const t0 = c.currentTime + dt; o.frequency.setValueAtTime(f0, t0); o.frequency.exponentialRampToValueAtTime(f1, t0 + 0.09);
      g.gain.setValueAtTime(g0 * gm, t0); g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.11);
      o.connect(g).connect(c.destination); o.start(t0); o.stop(t0 + 0.12);
    }
    this.burst(4200, 4, 0.02, g0 * 1.2);
  }
  hit() { this.burst(600, 3, 0.18, 0.5); this.burst(3000, 4, 0.12, 0.2); }
  /** countdown beep and the GO horn */
  private tone(freq: number, dur: number, gain: number) {
    const c = this.ctx; if (!c) return;
    const o = c.createOscillator(), g = c.createGain(); o.type = 'square'; o.frequency.value = freq;
    g.gain.setValueAtTime(gain, c.currentTime); g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + dur);
    o.connect(g).connect(c.destination); o.start(); o.stop(c.currentTime + dur);
  }
  tick() { this.tone(880, 0.12, 0.08); }
  go() { this.tone(440, 0.45, 0.12); this.tone(660, 0.45, 0.08); }
}
