// Where does cover recognition lose books? For every book: was the title
// readable in the OCR, did a search return the right record, did the scoring
// accept it, and did it win? Uses explainCoverMatch from src/lib/scanner.ts.
// Usage: node bench/explain.mjs [scan|photo] --passes=a,b [--limit=N] [--show=retrieval|scoring|ranking]
import { installFetchCache } from './cache.mjs';
import { sameBook, fold } from './same-book.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

installFetchCache();
const here = import.meta.dirname;
const variant = process.argv[2] || 'scan';
const DATASET = process.env.DATASET || 'dataset';
const passes = (process.argv.find((a) => a.startsWith('--passes='))?.split('=')[1] || 'small,small_inv,small_raw,full').split(',');
const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] || 1e9);
const show = process.argv.find((a) => a.startsWith('--show='))?.split('=')[1];
const books = JSON.parse(readFileSync(path.join(here, 'data', `${DATASET}.json`), 'utf8'));
const ocr = JSON.parse(readFileSync(path.join(here, 'data', `ocrx-${variant}${DATASET !== 'dataset' ? '-' + DATASET : ''}.json`), 'utf8'));
const { explainCoverMatch } = await import('../src/lib/scanner.ts');

const STOP = new Set(['the', 'and', 'der', 'die', 'das', 'les', 'des', 'kniha', 'dil', 'svazek']);
const words = (t) => [...new Set(fold(t).split(' ').filter((w) => w.length >= 3 && !STOP.has(w)))];
function ed(a, b, max) { if (Math.abs(a.length - b.length) > max) return false; let prev = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { const row = [i]; for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); if (Math.min(...row) > max) return false; prev = row; } return prev[b.length] <= max; }

const todo = books.filter((b) => passes.every((p) => ocr[b.isbn]?.[p])).slice(0, limit);
const rows = new Array(todo.length);
let next = 0;
async function worker() {
  while (next < todo.length) {
    const idx = next++;
    const b = todo[idx];
    const read = passes.map((p) => ocr[b.isbn][p]);
    const pool = new Set(words(read.map((r) => r.text).join(' ')));
    const has = (w) => pool.has(w) || (w.length >= 5 && [...pool].some((x) => ed(x, w, w.length >= 8 ? 2 : 1)));
    const tw = words(String(b.mainTitle).split(/\s[:/=]\s?|[:/=.]/)[0]);
    const readable = tw.length > 0 && tw.filter(has).length / tw.length >= 0.5;
    const authorRead = words(b.author.split(',')[0]).some(has);
    const { evidence, candidates } = await explainCoverMatch(read);
    const right = candidates.filter((c) => sameBook(c.result, b));
    const top = candidates.reduce((best, c) => (c.score > (best?.score ?? 0) ? c : best), null);
    const bestRight = right.reduce((best, c) => (c.score > (best?.score ?? -1) ? c : best), null);
    let stage;
    if (!right.length) stage = 'retrieval';
    else if (!(bestRight.score > 0)) stage = 'scoring';
    else if (top && !sameBook(top.result, b)) stage = 'ranking';
    else stage = 'ok';
    rows[idx] = {
      isbn: b.isbn, stage, readable, authorRead,
      want: `${b.mainTitle} — ${b.author}`,
      top: top ? `${top.result.title} — ${top.result.author} [${top.score}] ← ${top.query}` : null,
      right: bestRight ? `${bestRight.result.title} — ${bestRight.result.author} [${bestRight.score}, relevant ${bestRight.relevant}] ← ${bestRight.query}` : null,
      guess: evidence.guess, names: evidence.names,
      queries: [...new Set(candidates.map((c) => c.query))],
      ocr: read.map((r) => r.text).join(' | ').replace(/\s+/g, ' ').slice(0, 300),
    };
  }
}
await Promise.all(Array.from({ length: 8 }, worker));
const n = rows.length;
const by = (f) => rows.filter(f).length;
const pct = (x, d = n) => `${x} (${((100 * x) / d).toFixed(1)}%)`;
const readable = rows.filter((r) => r.readable);
console.log({ n, ok: pct(by((r) => r.stage === 'ok')), lostAtRetrieval: pct(by((r) => r.stage === 'retrieval')), lostAtScoring: pct(by((r) => r.stage === 'scoring')), lostAtRanking: pct(by((r) => r.stage === 'ranking')) });
console.log('readable titles', readable.length, { ok: pct(readable.filter((r) => r.stage === 'ok').length, readable.length), retrieval: pct(readable.filter((r) => r.stage === 'retrieval').length, readable.length), scoring: pct(readable.filter((r) => r.stage === 'scoring').length, readable.length), ranking: pct(readable.filter((r) => r.stage === 'ranking').length, readable.length) });
writeFileSync(path.join(here, 'data', `explain-${variant}${process.env.TAG ? '-' + process.env.TAG : ''}.json`), JSON.stringify(rows, null, 1));
if (show) for (const r of rows.filter((x) => x.stage === show && x.readable).slice(0, 25)) console.log(JSON.stringify({ want: r.want, top: r.top, right: r.right, guess: r.guess, names: r.names, ocr: r.ocr.slice(0, 200) }));
