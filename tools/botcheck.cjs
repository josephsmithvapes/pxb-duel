// Bot behaviour checks for the bot duel (needs the dev server: npm run dev, and Playwright installed).
// Plays seeded rounds headless and counts what a player watching would call weird:
//   bodyIn       part of her body (or the marker) inside a bunker
//   exposed      tucked in and settled, but her head is in plain view of her opponent
//   runThrough   a run whose straight line goes through a bunker
//   sameBunker   running to the bunker her opponent is in
//   tooClose     the two players within 1.5 m of each other
//   outOfField   outside the field lines while still in the game
// usage: node tools/botcheck.cjs <seconds> [seed] [url]
const { chromium } = require('playwright');
const secs = +process.argv[2] || 120, seed = +process.argv[3] || 1, url = process.argv[4] || 'http://localhost:5173/?botduel&diff=hard';
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 640, height: 360 } });
  p.on('pageerror', (e) => console.error('pageerror', e.message));
  if (seed > 0) await p.addInitScript((s) => { let x = s >>> 0 || 1; Math.random = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }, seed);
  await p.goto(url);
  await p.waitForFunction(() => window.__duel && window.__duel.bots.every((b) => b.char), null, { timeout: 120000 });
  await p.evaluate(async () => {
    const F = await import('/src/shared/field.ts');
    const D = window.__duel; D.held = true; D.simOnly = true; window.requestAnimationFrame = () => 0;
    const BK = F.BUNKERS.filter((k) => !k.practice);
    // how far a point is outside a bunker's real (drawn) shape, horizontally (m; negative = inside).
    // Bunkers are drawn as tapered superellipsoids (src/client/bunkers.ts), smaller than their collision boxes.
    const SHAPE = { temple: [0.22, 0.28, 0.38], dorito: [0.3, 0.3, 0.96], brick: [0.22, 0.2, 0], cube: [0.2, 0.22, 0], maya: [0.2, 0.22, 0], log: [0.25, 0.2, 0], can: [0.3, 1, 0], tree: [0.3, 1, 0] };
    const spow = (v, e) => Math.pow(Math.abs(v), e);
    const sd = (k, x, y, z) => {
      if (y < 0) y = 0;
      if (k.kind === 'tube' || k.kind === 'snake') { // lying along z, round section
        const r = Math.min(k.hx, k.h / 2), dz = Math.abs(z - k.z) - k.hz; const dr = Math.hypot(x - k.x, y - r) - r; return Math.max(dr, dz); }
      const [e1, e2, taper] = SHAPE[k.kind] ?? [0.25, 0.25, 0], b = k.h / 2;
      if (y > k.h) return y - k.h;
      const yy = (y - b) / b, cv = Math.pow(Math.max(0, 1 - spow(yy, 2 / e1)), e1 / 2); // cos(v)^e1 at this height
      const tk = 1 - taper * (y / k.h), ax = k.hx * tk * cv, cz = k.hz * tk * cv;
      const dx = x - k.x, dz = z - k.z, ang = Math.atan2(dz / Math.max(cz, 1e-6), dx / Math.max(ax, 1e-6));
      // the drawn outline at this height, in the direction of the point
      const ex = ax * Math.sign(Math.cos(ang)) * spow(Math.cos(ang), e2), ez = cz * Math.sign(Math.sin(ang)) * spow(Math.sin(ang), e2);
      // radial: point radius vs outline radius along the same ray from the axis
      const rp = Math.hypot(dx, dz); if (rp < 1e-6) return -Math.hypot(ex, ez);
      const F = Math.pow(spow(dx / Math.max(ax, 1e-6), 2 / e2) + spow(dz / Math.max(cz, 1e-6), 2 / e2), e2 / 2); // 1 on the outline
      return rp - rp / Math.max(F, 1e-6);
    };
    // does the segment a->b pass through any bunker (3D, sampled)
    const blocked = (a, b2) => { const L = Math.hypot(b2.x - a.x, b2.y - a.y, b2.z - a.z), n = Math.ceil(L / 0.05);
      for (let i = 1; i < n; i++) { const t = i / n, x = a.x + (b2.x - a.x) * t, y = a.y + (b2.y - a.y) * t, z = a.z + (b2.z - a.z) * t; for (const k of BK) if (sd(k, x, y, z) < 0) return true; } return false; };
    const PARTS = [['Head', 0.1], ['Spine2', 0.14], ['Hips', 0.13], ['LeftHand', 0.05], ['RightHand', 0.05], ['LeftForeArm', 0.05], ['RightForeArm', 0.05], ['LeftLeg', 0.06], ['RightLeg', 0.06], ['LeftFoot', 0.05], ['RightFoot', 0.05]];
    const C = { frames: 0, live: 0, bodyIn: 0, exposed: 0, tuckedSettled: 0, runs: 0, runThrough: 0, sameBunker: 0, tooClose: 0, outOfField: 0 };
    const byState = {}, ex = { bodyIn: [], exposed: [], runThrough: [], sameBunker: [], tooClose: [] };
    const note = (k, o) => { if (ex[k].length < 12) ex[k].push(o); };
    const lastRun = new Map(), tuckT = new Map();
    window.__C = { C, byState, ex, step: (n) => {
      for (let f = 0; f < n; f++) {
        D.step(1 / 60); C.frames++;
        if (D.phase !== 'live') continue; C.live++;
        const t = +(C.live / 60).toFixed(2);
        D.bots.forEach((bot, i) => {
          const opp = D.bots[1 - i]; if (bot.isDown() || bot.frozen) return;
          const ch = bot.char, pos = bot.group.position, run = bot.run;
          const state = run ? run.kind ?? 'run' : bot.sup ? 'suppress' : bot.out ? (bot.headPeek ? 'headpeek' : 'peek') : 'tucked';
          const key = state + (run ? '' : ':' + bot.stance + '@' + bot.cover.kind);
          const S = (byState[key] ??= { frames: 0, bodyIn: 0, exposed: 0 }); S.frames++;
          // body in a bunker
          let worst = 0, part = '';
          for (const [n, r] of PARTS) { const bn = ch.root.getObjectByName('mixamorig' + n); if (!bn) continue; const w = bn.getWorldPosition(bn.position.clone()); for (const k of BK) { const pen = r - sd(k, w.x, w.y, w.z); if (pen > worst) { worst = pen; part = n + '>' + k.kind; } } }
          { const m = ch.muzzle(); for (const k of BK) { const pen = 0.02 - sd(k, m.x, m.y, m.z); if (pen > worst) { worst = pen; part = 'muzzle>' + k.kind; } } }
          if (worst > 0.04) { const pk = part.split('>')[0] + '>' + part.split('>')[1]; (C.parts ??= {})[pk] = (C.parts[pk] ?? 0) + 1; C.bodyIn++; S.bodyIn++; note('bodyIn', { round: D.round, t, bot: i, state: key, part, cm: Math.round(worst * 100) }); }
          // tucked and settled for a moment: is her head hidden from the opponent's eyes?
          const settled = !run && !bot.out && !bot.sup && Math.abs(bot.target - bot.offset) < 0.03;
          tuckT.set(bot, settled ? (tuckT.get(bot) ?? 0) + 1 / 60 : 0);
          if (settled && tuckT.get(bot) > 0.3) {
            C.tuckedSettled++;
            const head = ch.root.getObjectByName('mixamorigHead').getWorldPosition(pos.clone());
            const eye = opp.group.position.clone(); eye.y = 1.3;
            if (!blocked(eye, head)) { if (opp.run) C.exposedOppMoving = (C.exposedOppMoving ?? 0) + 1; C.exposed++; S.exposed++; note('exposed', { round: D.round, t, bot: i, state: key, bunker: [bot.cover.x.toFixed(1), bot.cover.z.toFixed(1)], me: [pos.x.toFixed(1), pos.z.toFixed(1)], opp: [opp.group.position.x.toFixed(1), opp.group.position.z.toFixed(1)] }); }
          }
          // a new run: does its line go through a bunker? is it to his bunker?
          if (run && run.t > 0 && lastRun.get(bot) !== run) {
            lastRun.set(bot, run); C.runs++;
            // the way she'll really go (routed runs follow their path)
            const pts = [run.from, ...(run.via ?? []), run.to];
            let hit = null;
            for (let q = 0; q < pts.length - 1 && !hit; q++) { const a = pts[q], c = pts[q + 1], L = Math.hypot(c.x - a.x, c.z - a.z), n = Math.max(1, Math.ceil(L / 0.1));
              for (let s = 0; s <= n && !hit; s++) { const x = a.x + (c.x - a.x) * s / n, z = a.z + (c.z - a.z) * s / n; if (Math.hypot(x - run.from.x, z - run.from.z) < 0.25 || Math.hypot(x - run.to.x, z - run.to.z) < 0.25) continue; for (const k of BK) if (sd(k, x, 0.5, z) < 0.22) { hit = k; break; } } }
            const a = run.from, c = run.to;
            if (hit) { C.runThrough++; note('runThrough', { round: D.round, t, bot: i, kind: run.kind ?? 'run', from: [a.x.toFixed(1), a.z.toFixed(1)], to: [c.x.toFixed(1), c.z.toFixed(1)], through: hit.kind + '@' + hit.x.toFixed(1) + ',' + hit.z.toFixed(1) }); }
            if (run.next && !opp.run && opp.cover === run.next) { C.sameBunker++; note('sameBunker', { round: D.round, t, bot: i, kind: run.kind ?? 'run', bunker: run.next.kind + '@' + run.next.x.toFixed(1) + ',' + run.next.z.toFixed(1) }); }
          } else if (!run) lastRun.set(bot, null);
          if (i === 0 && !opp.isDown() && Math.hypot(pos.x - opp.group.position.x, pos.z - opp.group.position.z) < 1.5) { C.tooClose++; note('tooClose', { round: D.round, t, state: key }); }
          if (Math.abs(pos.x) > F.FIELD.halfWidth || Math.abs(pos.z) > F.FIELD.halfLength) C.outOfField++;
        });
      }
    } };
  });
  for (let i = 0; i < secs * 60; i += 600) await p.evaluate((n) => window.__C.step(n), Math.min(600, secs * 60 - i));
  const r = await p.evaluate(() => { const { C, byState, ex } = window.__C; return { C, rounds: window.__duel.round, byState, ex }; });
  const { C } = r, pct = (a, b2) => (b2 ? (100 * a / b2).toFixed(1) + '%' : '-');
  console.log(JSON.stringify({ rounds: r.rounds, liveMin: +(C.live / 3600).toFixed(1),
    bodyIn: pct(C.bodyIn, C.live * 2) + ' of player-frames', exposed: pct(C.exposed, C.tuckedSettled) + ' of settled tucked frames', exposedOppSettled: pct(C.exposed - (C.exposedOppMoving ?? 0), C.tuckedSettled) + ' (opponent in cover, not on the move)',
    runThrough: C.runThrough + '/' + C.runs + ' runs', sameBunker: C.sameBunker + '/' + C.runs + ' runs', tooClose: C.tooClose + ' frames', outOfField: C.outOfField + ' frames', parts: Object.entries(C.parts ?? {}).sort((a, b2) => b2[1] - a[1]).slice(0, 12),
    worstStates: Object.entries(r.byState).filter(([, v]) => v.frames > 120).map(([k, v]) => [k, v.frames, pct(v.bodyIn, v.frames), pct(v.exposed, v.frames)]).sort((a, b2) => parseFloat(b2[2]) + parseFloat(b2[3]) - parseFloat(a[2]) - parseFloat(a[3])).slice(0, 14),
    examples: r.ex }, null, 1));
  await b.close();
})();
