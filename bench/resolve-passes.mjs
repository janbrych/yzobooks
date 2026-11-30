// Cover recognition the way the app runs it: OCR passes one after another,
// after each pass resolve the book from everything read so far, stop at the
// first confident match. Uses cached OCR from bench/ocr-passes.mjs.
// Usage: node bench/resolve-passes.mjs [scan|photo] --passes=mid,adapt800_inv,r600 [--limit=N] [TAG=name]
import { installFetchCache, stats } from './cache.mjs';
import { sameBook } from './same-book.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

installFetchCache();
const here = import.meta.dirname;
const variant = process.argv[2] || 'scan';
const DATASET = process.env.DATASET || 'dataset';
const passes = (process.argv.find((a) => a.startsWith('--passes='))?.split('=')[1] || 'small,small_inv,small_raw,full').split(',');
const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] || 1e9);
const books = JSON.parse(readFileSync(path.join(here, 'data', `${DATASET}.json`), 'utf8'));
const ocr = JSON.parse(readFileSync(path.join(here, 'data', `ocrx-${variant}${DATASET !== 'dataset' ? '-' + DATASET : ''}.json`), 'utf8'));
const { resolveBookFromPasses } = await import(process.env.SCANNER || '../src/lib/scanner.ts');

const todo = books.filter((b) => passes.every((p) => ocr[b.isbn]?.[p])).slice(0, limit);
const out = new Array(todo.length);
let next = 0;
const t0 = Date.now();
async function worker() {
  while (next < todo.length) {
    const idx = next++;
    const b = todo[idx];
    const read = [];
    let r, ocrMs = 0;
    for (const [i, p] of passes.entries()) {
      read.push(ocr[b.isbn][p]);
      ocrMs += ocr[b.isbn][p].ms || 0;
      r = await resolveBookFromPasses(read, undefined, { lastPass: i === passes.length - 1 });
      if (r.confident) break;
    }
    const ok = r.confident && sameBook(r.result, b);
    // Not confident, but good enough for the app to prefill the form with it
    // (CameraModal's LIKELY_SCORE) and ask the user to check.
    const likely = !r.confident && r.candidate && (r.score ?? 0) >= 20 ? (sameBook(r.candidate, b) ? 'right' : 'wrong') : null;
    out[idx] = {
      isbn: b.isbn,
      status: ok ? 'correct' : r.confident ? 'wrong' : 'none',
      likely,
      passesUsed: read.length,
      score: r.score ?? null,
      margin: r.margin ?? null,
      ocrMs,
      want: `${b.mainTitle} — ${b.author}`,
      got: r.confident ? `${r.result.title} — ${r.result.author}` : r.candidate ? `(${r.candidate.title} — ${r.candidate.author})` : '()',
      ocr: read.map((x) => x.text).join(' | ').replace(/\s+/g, ' ').slice(0, 220),
    };
  }
}
await Promise.all(Array.from({ length: 8 }, worker));
const n = out.length;
const count = (s) => out.filter((r) => r.status === s).length;
const pct = (x) => ((100 * x) / n).toFixed(1) + '%';
const summary = {
  variant, dataset: DATASET, passes: passes.join(','), n,
  correct: pct(count('correct')), wrong: pct(count('wrong')), none: pct(count('none')),
  // Of the "none": prefilled with the right / a wrong book for the user to check.
  likelyRight: pct(out.filter((r) => r.likely === 'right').length), likelyWrong: pct(out.filter((r) => r.likely === 'wrong').length),
  avgPasses: (out.reduce((s, r) => s + r.passesUsed, 0) / n).toFixed(2),
  avgOcrMs: Math.round(out.reduce((s, r) => s + r.ocrMs, 0) / n),
  seconds: Math.round((Date.now() - t0) / 1000),
};
console.log(summary, 'http', stats);
writeFileSync(path.join(here, 'data', `resolvex-${variant}${DATASET !== 'dataset' ? '-' + DATASET : ''}${process.env.TAG ? '-' + process.env.TAG : ''}.json`), JSON.stringify({ summary, rows: out }, null, 1));
