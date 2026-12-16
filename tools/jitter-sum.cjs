const fs = require('fs'); const files = process.argv.slice(2); const all = files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
const keys = ['gapMeanMm', 'gapP99Mm', 'gapOver2cm', 'residMeanMm', 'residP99Mm', 'angAccMean', 'angAccP99', 'pops', 'popsLive', 'yawJerk'];
console.log('rounds', all.map((r) => r.rounds).join(' '));
for (const k of keys) console.log(k.padEnd(12), all.map((r) => r[k]).join('  '), ' avg', (all.reduce((a, r) => a + r[k], 0) / all.length).toFixed(2));
console.log('bone          residMm  angAcc  spikes');
for (const b of Object.keys(all[0].table)) console.log(b.padEnd(14), (all.reduce((a, r) => a + r.table[b].residMm, 0) / all.length).toFixed(2).padStart(6), String(Math.round(all.reduce((a, r) => a + r.table[b].angAcc, 0) / all.length)).padStart(7), String(Math.round(all.reduce((a, r) => a + r.table[b].pops, 0) / all.length)).padStart(7));
