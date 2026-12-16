// Films the bot duel frame by frame (deterministic, any speed machine): node tools/film.cjs <url> <outdir> <startSec> <secs> [cam] [seed]
// then e.g. ffmpeg -framerate 30 -i outdir/f%04d.png clip.mp4
const { chromium } = require('playwright'); const fs = require('fs');
const [url, dir, t0, secs, cam, seed] = [process.argv[2], process.argv[3], +process.argv[4], +process.argv[5], process.argv[6] || 'chase', +(process.argv[7] || 1)];
(async () => {
  fs.mkdirSync(dir, { recursive: true });
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 640, height: 400 } });
  await p.addInitScript((s) => { let x = s >>> 0 || 1; Math.random = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }, seed);
  await p.goto(url);
  await p.waitForFunction(() => window.__duel && window.__duel.bots.every((b) => b.char), null, { timeout: 120000 });
  await p.evaluate((cam) => { const D = window.__duel; D.held = true; D.simOnly = true; D.cam = cam; window.requestAnimationFrame = () => 0; for (const id of ['obsHelp']) { const e = document.getElementById(id); if (e) e.style.display = 'none'; } }, cam);
  await p.evaluate((n) => { for (let i = 0; i < n; i++) window.__duel.step(1 / 60); }, Math.round(t0 * 60));
  const N = Math.round(secs * 30);
  for (let f = 0; f < N; f++) {
    await p.evaluate(() => { const D = window.__duel; D.step(1 / 60); D.simOnly = false; D.step(1 / 60); D.simOnly = true; });
    await p.screenshot({ path: `${dir}/f${String(f).padStart(4, '0')}.png` });
  }
  await b.close();
})();
