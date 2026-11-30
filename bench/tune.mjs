// Confidence tuning data: resolve each book after 1, 2, … OCR passes (no
// early stop) and record score, margin and correctness of each step, so stop
// rules can be compared offline (see the summary at the end).
// Usage: node bench/tune.mjs [scan|photo] --passes=a,b,c [--limit=N]
import { installFetchCache, stats } from './cache.mjs';
import { sameBook } from './same-book.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

installFetchCache();
const here = import.meta.dirname;
const variant = process.argv[2] || 'scan';
const DATASET = process.env.DATASET || 'dataset';
const passes = (process.argv.find((a) => a.startsWith('--passes='))?.split('=')[1] || 'mid_inv,r600,adapt800_inv,sat600,min600').split(',');
const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] || 1e9);
const books = JSON.parse(readFileSync(path.join(here, 'data', `${DATASET}.json`), 'utf8'));
const ocr = JSON.parse(readFileSync(path.join(here, 'data', `ocrx-${variant}${DATASET !== 'dataset' ? '-' + DATASET : ''}.json`), 'utf8'));
const { resolveBookFromPasses } = await import('../src/lib/scanner.ts');
const outFile = path.join(here, 'data', `tune-${variant}${DATASET !== 'dataset' ? '-' + DATASET : ''}.json`);

const todo = books.filter((b) => passes.every((p) => ocr[b.isbn]?.[p])).slice(0, limit);
const rows = new Array(todo.length);
let next = 0;
async function worker() {
  while (next < todo.length) {
    const idx = next++;
    const b = todo[idx];
    const steps = [];
    for (let k = 1; k <= passes.length; k++) {
      // As the app: international catalogs only after the last pass.
      const r = await resolveBookFromPasses(passes.slice(0, k).map((p) => ocr[b.isbn][p]), undefined, { lastPass: k === passes.length });
      // The best hit whether or not the resolver's own rule accepted it, so
      // stop rules can be compared offline.
      const hit = r.confident ? r.result : r.candidate;
      steps.push({ k, confident: Boolean(hit), score: r.score ?? 0, margin: r.margin ?? 0, correct: Boolean(hit) && sameBook(hit, b), got: hit ? `${hit.title} — ${hit.author}` : null });
    }
    rows[idx] = { isbn: b.isbn, want: `${b.mainTitle} — ${b.author}`, steps };
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
writeFileSync(outFile, JSON.stringify({ passes, rows }, null, 1));
console.log('saved', outFile, rows.length, 'http', stats);
