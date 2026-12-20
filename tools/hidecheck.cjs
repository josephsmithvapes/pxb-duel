// Hiding audit: puts a bot tucked in behind every bunker on her half, with her opponent in each bunker on his,
// lets her settle, and checks whether he can see her head past the bunkers (their real drawn shapes).
// Deterministic, unlike a played match. usage: node tools/hidecheck.cjs [url]   (add &nosmooth to compare)
const { chromium } = require('playwright');
const url = process.argv[2] || 'http://localhost:5173/?botduel&diff=hard';
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 320, height: 200 } });
  await p.addInitScript((f) => { Object.assign(globalThis, f); let x = 7; Math.random = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }, JSON.parse(process.argv[3] || '{}'));
  await p.goto(url);
  await p.waitForFunction(() => window.__duel && window.__duel.bots.every((b) => b.char), null, { timeout: 120000 });
  const r = await p.evaluate(async () => {
    const F = await import('/src/shared/field.ts'); const T = window.__duel.bots[0].group.position.constructor;
    const D = window.__duel; D.held = true; D.simOnly = true; window.requestAnimationFrame = () => 0;
    const bot = D.bots[0], BK = F.BUNKERS.filter((k) => !k.practice);
    const blocked = (a, c) => { const L = a.distanceTo(c), n = Math.ceil(L / 0.04); for (let i = 1; i < n; i++) { const t = i / n, x = a.x + (c.x - a.x) * t, y = a.y + (c.y - a.y) * t, z = a.z + (c.z - a.z) * t; for (const k of BK) if (F.bunkerSurfaceDist(k, x, y, z) < 0) return true; } return false; };
    const mine = BK.filter((k) => k.z < 1 && k.kind !== 'tube'), theirs = BK.filter((k) => k.z > -1 && k.kind !== 'tube');
    let n = 0, seen = 0; const bad = {};
    for (const m of mine) for (const o of theirs) {
      if (m === o) continue;
      const opp = new T(o.x, 0, o.z + (o.z - m.z > 0 ? 1 : -1) * (o.hz + 0.45)), eye = opp.clone(); eye.y = 1.3;
      bot.dead = 0; bot.run = null; bot.startPos = null; bot.frozen = false; bot.sup = null; bot.supRun = false; bot.roundT = 99;
      bot.takeCover(m, -(Math.sign(opp.z - m.z) || 1)); bot.oppPrev = { x: opp.x, z: opp.z };
      for (const st of ['stand', 'crouch', 'tiptoe']) {
        bot.stance = st; bot.duck = 0; bot.out = false; bot.timer = 1e9; bot.target = bot.tuckAt ? bot.tuckAt() : 0;
        for (let i = 0; i < 90; i++) { bot.timer = 1e9; bot.update(1 / 60, opp.x, opp.z, { x: opp.x, z: opp.z, eye, paint: { fire() {} } }); }
        const head = bot.char.root.getObjectByName('mixamorigHead').getWorldPosition(new T());
        n++; if (!blocked(eye, head)) { seen++; const k = m.kind + '@' + m.x.toFixed(1) + ',' + m.z.toFixed(1); bad[k] = (bad[k] ?? 0) + 1; }
      }
    }
    return { cases: n, seen, pct: +(100 * seen / n).toFixed(1), worst: Object.entries(bad).sort((a, c) => c[1] - a[1]).slice(0, 8) };
  });
  console.log(JSON.stringify(r)); await b.close();
})();
