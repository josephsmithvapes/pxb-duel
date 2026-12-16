// Animation jitter benchmark for the bot duel (needs the dev server: npm run dev, and Playwright installed).
// Seeds Math.random so runs repeat, steps the duel headless without rendering, and reports how shaky the bots' bones are:
//   residMm   vibration: how far each joint sits off its own 5-frame average (mm)
//   angAcc    angular acceleration of each bone (mean / p99)
//   pops      one-frame spikes: a bone turning >4 rad/s and 2.5x faster than the frames around it
//   gap*      how far the front hand is off its grip on the marker
// usage: node tools/jitter.cjs <seconds> [seed] [url]    (add &nosmooth to the url to measure with the smoothing off)
//        node tools/jitter-sum.cjs out1.json out2.json ...  averages several runs
const { chromium } = require('playwright');
const secs = +process.argv[2] || 60, seed = +process.argv[3] || 1, url = process.argv[4] || 'http://localhost:5173/?botduel&diff=hard';
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 640, height: 360 } });
  p.on('pageerror', (e) => console.error('pageerror', e.message));
  if (seed > 0) await p.addInitScript((s) => { let x = s >>> 0 || 1; Math.random = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }, seed);

  await p.goto(url);
  await p.waitForFunction(() => window.__duel && window.__duel.bots.every((b) => b.char), null, { timeout: 120000 });
  await p.evaluate((secs) => {
    const D = window.__duel; D.held = true; D.simOnly = true; window.requestAnimationFrame = () => 0;
    const names = ['Hips', 'Spine1', 'Spine2', 'Neck', 'Head', 'RightArm', 'RightForeArm', 'RightHand', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightUpLeg', 'RightLeg', 'RightFoot', 'LeftUpLeg', 'LeftLeg', 'LeftFoot'];
    const dt = 1 / 60, N = Math.round(secs / dt);
    const out = [];
    for (const bot of D.bots) {
      const ch = bot.char; const bones = names.map((n) => ch.root.getObjectByName('mixamorig' + n)).filter(Boolean);
      out.push({ bot, ch, bones, pos: bones.map(() => []), q: bones.map(() => []), yaw: [], gun: [], live: [] });
    }
    window.__J = { out, N, names, dt, i: 0 };
  }, secs);
  const N = Math.round(secs * 60);
  for (let i = 0; i < N; i += 120) { await p.evaluate((k) => { const { out, N, dt } = window.__J; const D = window.__duel;
    for (let j = 0; j < k && window.__J.i < N; j++, window.__J.i++) {
      D.step(dt);
      for (const o of out) {
        const inv = o.bot.group.matrixWorld.clone().invert();
        o.live.push(D.phase === 'live' ? 1 : 0); (o.st = o.st || []).push(o.bot.isDown() ? 'down' : o.bot.run ? (o.bot.run.kind || 'run') : o.bot.out ? 'peek' : (Math.abs(o.bot.target - o.bot.offset) > 0.03 ? 'shuffle' : 'tucked')); (o.sk = o.sk || []).push(o.bot.skate || 0); { const c = o.bot.clipNow; (o.cs = o.cs || []).push(o.lastClip !== undefined && c !== o.lastClip ? 1 : 0); if (o.lastClip !== c) { const st = o.st[o.st.length - 1]; ((window.__sw ??= {})[st] ??= {})[o.lastClip + ' > ' + c] = ((window.__sw[st] ?? {})[o.lastClip + ' > ' + c] ?? 0) + 1; } o.lastClip = c; }
        { const ch = o.ch, g = ch.g; if (g && g.other && g.other.on && g.other.w > 0.9 && !ch.raise && ch.oneW < 0.01) { const O = g.anchor === 'R' ? 'L' : 'R'; const a = ch.hand[O].getWorldPosition(new ch.hand[O].position.constructor()), b2 = ch.targets[O].getWorldPosition(new ch.hand[O].position.constructor()); (o.gap = o.gap || []).push(a.distanceTo(b2) * 1000); } }
        o.yaw.push(o.bot.group.rotation.y);
        o.bones.forEach((bn, k) => {
          const m = bn.matrixWorld.clone().premultiply(inv); const e = m.elements;
          o.pos[k].push([e[12], e[13], e[14]]);
          // rotation as 3x3 columns (normalized by scale)
          const sx = Math.hypot(e[0], e[1], e[2]), sy = Math.hypot(e[4], e[5], e[6]), sz = Math.hypot(e[8], e[9], e[10]);
          o.q[k].push([e[0] / sx, e[1] / sx, e[2] / sx, e[4] / sy, e[5] / sy, e[6] / sy, e[8] / sz, e[9] / sz, e[10] / sz]);
        });
      }

    }

  }, 120); }

  const res = await p.evaluate(() => { const { out, N, dt } = window.__J; const D = window.__duel;
    // metrics
    const angBetween = (a, b) => { const tr = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] + a[4] * b[4] + a[5] * b[5] + a[6] * b[6] + a[7] * b[7] + a[8] * b[8]; return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))); };
    const per = {}; let pops = 0, popsLive = 0, acc = [], resid = [];
    for (const o of out) o.bones.forEach((bn, k) => {
      const nm = bn.name.replace('mixamorig', ''); const P = o.pos[k], Q = o.q[k];
      let r = 0, a = 0, n = 0, pp = 0;
      for (let t = 2; t < N - 2; t++) {
        const avg = [0, 1, 2].map((c) => (P[t - 2][c] + P[t - 1][c] + P[t][c] + P[t + 1][c] + P[t + 2][c]) / 5);
        const rr = Math.hypot(P[t][0] - avg[0], P[t][1] - avg[1], P[t][2] - avg[2]) * 1000; r += rr; resid.push(rr);
        // angular velocity magnitude change (approx accel) using angles
        const w1 = angBetween(Q[t], Q[t - 1]) / dt, w0 = angBetween(Q[t - 1], Q[t - 2]) / dt;
        const ac = Math.abs(w1 - w0) / dt; a += ac; acc.push(ac);
        if (t >= 4 && t < N - 3) { const wv = (u) => angBetween(Q[u], Q[u - 1]) / dt; const wc = wv(t), nb = Math.max(wv(t - 2), wv(t + 2)); if (wc > 4 && wc > 2.5 * nb) { pp++; pops++; if (o.live[t]) popsLive++; const k = o.st[t]; (window.__bySt ??= {})[k] = (window.__bySt[k] ?? 0) + 1; ((window.__byB ??= {})[k] ??= {})[nm] = ((window.__byB[k] ?? {})[nm] ?? 0) + 1; } }
        n++;
      }
      per[nm] = per[nm] || { resid: 0, acc: 0, pops: 0, n: 0 }; per[nm].resid += r; per[nm].acc += a; per[nm].pops += pp; per[nm].n += n;
    });
    const pct = (arr, q) => { const s = [...arr].sort((x, y) => x - y); return s[Math.floor(s.length * q)]; };
    let yawJ = 0, yn = 0; for (const o of out) for (let t = 2; t < N; t++) { const w = (x) => Math.atan2(Math.sin(x), Math.cos(x)); const d1 = w(o.yaw[t] - o.yaw[t - 1]), d0 = w(o.yaw[t - 1] - o.yaw[t - 2]); yawJ += Math.abs(d1 - d0) / dt / dt; yn++; }
    const table = Object.fromEntries(Object.entries(per).map(([k, v]) => [k, { residMm: +(v.resid / v.n).toFixed(2), angAcc: Math.round(v.acc / v.n), pops: v.pops }]));
    const gaps = out.flatMap((o) => o.gap || []);
    const frames = {}, skate = {}, sw = {}; for (const o of out) o.st.forEach((k, t) => { if (!o.live[t]) return; frames[k] = (frames[k] ?? 0) + 1; skate[k] = (skate[k] ?? 0) + o.sk[t]; sw[k] = (sw[k] ?? 0) + o.cs[t]; });
    const byState = Object.fromEntries(Object.keys(frames).map((k) => [k, { frames: frames[k], popsPerSec: +(((window.__bySt ?? {})[k] ?? 0) / frames[k] * 60).toFixed(1), skateMs: +(skate[k] / frames[k]).toFixed(2), clipSwapsPerSec: +(sw[k] / frames[k] * 60).toFixed(2), topSwaps: Object.entries((window.__sw ?? {})[k] ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 5) }]));
    return { byBone: window.__byB, byState, gapMeanMm: +(gaps.reduce((a, b) => a + b, 0) / gaps.length).toFixed(2), gapP99Mm: +pct(gaps, 0.99).toFixed(1), gapOver2cm: +(gaps.filter((g) => g > 20).length / gaps.length * 100).toFixed(2), rounds: D.round, frames: N, residMeanMm: +(resid.reduce((a, b) => a + b, 0) / resid.length).toFixed(3), residP99Mm: +pct(resid, 0.99).toFixed(2), angAccMean: Math.round(acc.reduce((a, b) => a + b, 0) / acc.length), angAccP99: Math.round(pct(acc, 0.99)), pops, popsLive, yawJerk: Math.round(yawJ / yn), table };
  });
  console.log(JSON.stringify(res, null, 1));
  await b.close();
})();
