// Offline: which confidence rule (minimum score and lead over the runner-up)
// gives the most correct recognitions for how many wrong ones? Reads
// data/tune-*.json from bench/tune.mjs.
// Usage: node bench/stop-rules.mjs tune-scan.json [tune-photo.json …]
import { readFileSync } from 'node:fs';
import path from 'node:path';

const files = process.argv.slice(2);
const rows = files.flatMap((f) => JSON.parse(readFileSync(path.join(import.meta.dirname, 'data', f), 'utf8')).rows.filter(Boolean));
const n = rows.length;

// lastScore/lastMargin: a looser rule for the final pass (nothing left to try).
function simulate(minScore, minMargin, lastScore = minScore, lastMargin = minMargin) {
  let correct = 0, wrong = 0, passes = 0;
  for (const r of rows) {
    const last = r.steps.length;
    const hit = r.steps.find((s) =>
      s.confident && (s.k === last ? s.score >= lastScore && s.margin >= lastMargin : s.score >= minScore && s.margin >= minMargin)
    );
    passes += hit ? hit.k : r.steps.length;
    if (!hit) continue;
    if (hit.correct) correct++;
    else wrong++;
  }
  return { minScore, minMargin, lastScore, lastMargin, correct: correct / n, wrong: wrong / n, passes: passes / n };
}

const results = [];
for (const s of [1, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]) {
  for (const m of [0, 3, 5, 8, 10, 15, 20, 25]) {
    for (const ls of [s, 15, 20, 25]) for (const lm of [m, 0, 5, 10]) if (ls <= s) results.push(simulate(s, m, ls, lm));
  }
}
const fmt = (r) =>
  `score≥${String(r.minScore).padStart(2)} lead≥${String(r.minMargin).padStart(2)} (last pass: ${r.lastScore}/${r.lastMargin})  correct ${(100 * r.correct).toFixed(1)}%  wrong ${(100 * r.wrong).toFixed(1)}%  passes ${r.passes.toFixed(2)}`;
console.log(`n=${n} (${files.join(', ')})`);
console.log('accept anything:', fmt(simulate(1, 0)));
console.log('best correct − wrong:');
for (const r of [...results].sort((a, b) => b.correct - b.wrong - (a.correct - a.wrong)).slice(0, 5)) console.log('  ', fmt(r));
for (const cap of [0.05, 0.08, 0.1, 0.15]) {
  const best = results.filter((r) => r.wrong <= cap).sort((a, b) => b.correct - a.correct)[0];
  if (best) console.log(`best with wrong ≤ ${cap * 100}%:`, fmt(best));
}
// Ceiling: a confident correct answer at any step.
console.log('ceiling (correct at some step):', ((100 * rows.filter((r) => r.steps.some((s) => s.correct)).length) / n).toFixed(1) + '%');
