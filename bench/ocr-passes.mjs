// Cover OCR experiment: runs Tesseract on many preprocessing variants
// ("passes") of every dataset cover and caches each pass separately, so new
// passes can be added and combinations compared without redoing the rest.
// Usage: node bench/ocr-passes.mjs [scan|photo] [--passes=a,b] [--workers=8]
//        DATASET=dataset2 node bench/ocr-passes.mjs scan
// Output: data/ocrx-<variant>[-<dataset>].json  { isbn: { pass: {text, layout, ms} } }
import sharp from 'sharp';
import { createWorker, PSM } from 'tesseract.js';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { shot as makeShot } from './shots.mjs';

const here = import.meta.dirname;
const variant = process.argv[2] || 'scan';
const DATASET = process.env.DATASET || 'dataset';
const nWorkers = Number(process.argv.find((a) => a.startsWith('--workers='))?.split('=')[1] || 8);
const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] || 1e9);
const books = JSON.parse(readFileSync(path.join(here, 'data', `${DATASET}.json`), 'utf8')).slice(0, limit);
const outFile = path.join(here, 'data', `ocrx-${variant}${DATASET !== 'dataset' ? '-' + DATASET : ''}.json`);
const done = existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : {};

// Gray (Uint8) helpers on raw sharp buffers.
async function rawGray(buf, maxSide, channel = 'luma') {
  let img = sharp(buf).removeAlpha().resize({ width: maxSide, height: maxSide, fit: 'inside' });
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  const g = new Uint8Array(n);
  for (let i = 0, p = 0; p < n; i += info.channels, p++) {
    const r = data[i], gg = data[i + 1], b = data[i + 2];
    if (channel === 'luma') g[p] = 0.299 * r + 0.587 * gg + 0.114 * b;
    else if (channel === 'r') g[p] = r;
    else if (channel === 'g') g[p] = gg;
    else if (channel === 'b') g[p] = b;
    else if (channel === 'sat') {
      const max = Math.max(r, gg, b), min = Math.min(r, gg, b);
      g[p] = max === 0 ? 0 : ((max - min) / max) * 255;
    } else if (channel === 'minrgb') g[p] = Math.min(r, gg, b);
    else if (channel === 'maxrgb') g[p] = Math.max(r, gg, b);
  }
  return { g, w: info.width, h: info.height };
}

function stretch({ g, w, h }) {
  // Percentile stretch (1%..99%) is more robust than min/max to a few specks.
  const hist = new Uint32Array(256);
  for (const v of g) hist[v]++;
  const n = g.length;
  let lo = 0, hi = 255, acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > n * 0.01) { lo = i; break; } }
  acc = 0;
  for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > n * 0.01) { hi = i; break; } }
  const range = Math.max(1, hi - lo);
  const out = new Uint8Array(n);
  for (let p = 0; p < n; p++) out[p] = Math.max(0, Math.min(255, ((g[p] - lo) / range) * 255));
  return { g: out, w, h };
}

function minmax({ g, w, h }) {
  let min = 255, max = 0;
  for (const v of g) { if (v < min) min = v; if (v > max) max = v; }
  const range = max - min || 1;
  const out = new Uint8Array(g.length);
  for (let p = 0; p < g.length; p++) out[p] = ((g[p] - min) / range) * 255;
  return { g: out, w, h };
}

function otsu({ g, w, h }) {
  const hist = new Float64Array(256);
  for (const v of g) hist[v]++;
  const n = g.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = n - wB; if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; t = i; }
  }
  const out = new Uint8Array(n);
  for (let p = 0; p < n; p++) out[p] = g[p] > t ? 255 : 0;
  return { g: out, w, h };
}

// Local mean threshold (Bradley): handles uneven light and colored panels.
function adaptive({ g, w, h }, radiusFrac = 0.06, k = 0.12) {
  const r = Math.max(4, Math.round(Math.max(w, h) * radiusFrac));
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += g[y * w + x];
      integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
      const count = (x1 - x0 + 1) * (y1 - y0 + 1);
      const s = integral[(y1 + 1) * (w + 1) + x1 + 1] - integral[y0 * (w + 1) + x1 + 1] - integral[(y1 + 1) * (w + 1) + x0] + integral[y0 * (w + 1) + x0];
      out[y * w + x] = g[y * w + x] * count < s * (1 - k) ? 0 : 255;
    }
  }
  return { g: out, w, h };
}

const invert = ({ g, w, h }) => ({ g: g.map((v) => 255 - v), w, h });
const toJpeg = ({ g, w, h }) => sharp(Buffer.from(g), { raw: { width: w, height: h, channels: 1 } }).jpeg({ quality: 92 }).toBuffer();

// Every pass: name → (shot buffer) → image buffer, plus Tesseract page mode.
export const PASSES = {
  small: { make: async (b) => toJpeg(minmax(await rawGray(b, 600))) },
  small_inv: { make: async (b) => toJpeg(invert(minmax(await rawGray(b, 600)))) },
  small_raw: { make: (b) => sharp(b).resize({ width: 600, height: 600, fit: 'inside' }).jpeg({ quality: 92 }).toBuffer() },
  full: { make: async (b) => toJpeg(minmax(await rawGray(b, 1200))) },
  mid: { make: async (b) => toJpeg(stretch(await rawGray(b, 900))) },
  mid_inv: { make: async (b) => toJpeg(invert(stretch(await rawGray(b, 900)))) },
  r600: { make: async (b) => toJpeg(stretch(await rawGray(b, 600, 'r'))) },
  g600: { make: async (b) => toJpeg(stretch(await rawGray(b, 600, 'g'))) },
  b600: { make: async (b) => toJpeg(stretch(await rawGray(b, 600, 'b'))) },
  sat600: { make: async (b) => toJpeg(invert(stretch(await rawGray(b, 600, 'sat')))) },
  min600: { make: async (b) => toJpeg(stretch(await rawGray(b, 600, 'minrgb'))) },
  max600_inv: { make: async (b) => toJpeg(invert(stretch(await rawGray(b, 600, 'maxrgb')))) },
  otsu600: { make: async (b) => toJpeg(otsu(stretch(await rawGray(b, 600)))) },
  otsu600_inv: { make: async (b) => toJpeg(invert(otsu(stretch(await rawGray(b, 600))))) },
  adapt800: { make: async (b) => toJpeg(adaptive(stretch(await rawGray(b, 800)))) },
  adapt800_inv: { make: async (b) => toJpeg(adaptive(invert(stretch(await rawGray(b, 800))))) },
  small_auto: { make: async (b) => toJpeg(minmax(await rawGray(b, 600))), psm: PSM.AUTO },
  mid_auto: { make: async (b) => toJpeg(stretch(await rawGray(b, 900))), psm: PSM.AUTO },
  s400: { make: async (b) => toJpeg(stretch(await rawGray(b, 400))) },
  s400_inv: { make: async (b) => toJpeg(invert(stretch(await rawGray(b, 400)))) },
};

const wanted = (process.argv.find((a) => a.startsWith('--passes='))?.split('=')[1] || Object.keys(PASSES).join(',')).split(',');

function lines(blocks) {
  return (blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.map((l) => ({ text: l.text.trim(), height: l.bbox.y1 - l.bbox.y0, conf: Math.round(l.confidence) }))));
}

const jobs = [];
for (const b of books) for (const p of wanted) if (!done[b.isbn]?.[p]) jobs.push([b.isbn, p]);
console.log(`${jobs.length} OCR jobs (${books.length} books × ${wanted.length} passes, ${variant})`);

const shots = new Map();
async function shotFor(isbn) {
  if (!shots.has(isbn)) shots.set(isbn, makeShot(isbn, variant));
  return shots.get(isbn);
}

const workers = await Promise.all(Array.from({ length: nWorkers }, async () => {
  const w = await createWorker('ces+eng', 1, { cachePath: path.join(here, 'data') });
  await w.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  return { w, psm: PSM.SPARSE_TEXT };
}));

let next = 0, finished = 0;
const t0 = Date.now();
await Promise.all(workers.map(async (wk) => {
  while (next < jobs.length) {
    const [isbn, pass] = jobs[next++];
    const def = PASSES[pass];
    const psm = def.psm ?? PSM.SPARSE_TEXT;
    if (wk.psm !== psm) { await wk.w.setParameters({ tessedit_pageseg_mode: psm }); wk.psm = psm; }
    const img = await def.make(await shotFor(isbn));
    const t = performance.now();
    const r = await wk.w.recognize(img, {}, { text: true, blocks: true });
    (done[isbn] ??= {})[pass] = { text: r.data.text, layout: lines(r.data.blocks), ms: Math.round(performance.now() - t) };
    if (++finished % 200 === 0) {
      writeFileSync(outFile, JSON.stringify(done));
      console.log(`${finished}/${jobs.length}  ${((Date.now() - t0) / finished).toFixed(0)} ms/job`);
    }
  }
}));
writeFileSync(outFile, JSON.stringify(done));
await Promise.all(workers.map(({ w }) => w.terminate()));
console.log('done', Object.keys(done).length, 'books', ((Date.now() - t0) / 1000).toFixed(0), 's');
