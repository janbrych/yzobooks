// Experiment: can sharpening rescue blurred barcodes? (blur_heavy / far_blur)
import sharp from 'sharp';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ean13Svg } from './barcode.mjs';
const here = import.meta.dirname;
const app = await import('../src/lib/barcodeDecode.ts');
const books = JSON.parse(readFileSync(path.join(here, 'data', `${process.env.DATASET || 'dataset2'}.json`), 'utf8')).slice(0, Number(process.env.N || 100));
const W = 1920, H = 1440;
async function frame(code, width, blur) {
  let buf = await sharp(Buffer.from(ean13Svg(code, 4, 230))).png().toBuffer();
  buf = await sharp(buf).resize({ width: Math.round(W * width) }).toBuffer();
  const fm = await sharp(buf).metadata();
  const bg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#f4efe6"/></svg>`);
  let out = await sharp(bg).composite([{ input: buf, left: Math.round((W - fm.width) / 2), top: Math.round(H * 0.55 - fm.height / 2) }]).png().toBuffer();
  if (blur) out = await sharp(out).blur(blur * 2).toBuffer();
  const { data, info } = await sharp(out).grayscale().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
}
const VARIANTS = { blur_heavy: [0.35, 3], far_blur: [0.2, 1.2], blur_mid: [0.35, 2], blur_light: [0.35, 1.5], sharp_far: [0.13, 0] };
const fns = {
  photo: (img) => app.decodePhoto(img),
  live3: (img) => { for (let f = 0; f < 3; f++) { const t = app.decodeLiveFrame(img, f); if (t) return t; } return null; },
};
const blurry = app;
fns.blurry = (img) => blurry.decodeBlurryEan13(img);
for (const [name, [w, b]] of Object.entries(VARIANTS)) {
  const counts = Object.fromEntries(Object.keys(fns).map((k) => [k, { ok: 0, wrong: 0, ms: 0 }]));
  for (const book of books) {
    const img = await frame(book.isbn, w, b);
    for (const [k, fn] of Object.entries(fns)) {
      const t = performance.now();
      const r = fn(img);
      counts[k].ms += performance.now() - t;
      if (r === book.isbn) counts[k].ok++; else if (r) counts[k].wrong++;
    }
  }
  console.log(name.padEnd(11), Object.entries(counts).map(([k, c]) => `${k} ${c.ok}/${books.length}${c.wrong ? ` (wrong ${c.wrong})` : ''} ${(c.ms / books.length).toFixed(0)}ms`).join(' | '));
}
// False positives: cover photos (no barcode) must not read as a code.
if (process.env.NEG) {
  let fp = 0, negMs = 0;
  const covers = books.slice(0, Number(process.env.NEG));
  for (const b of covers) {
    const { data, info } = await sharp(path.join(here, 'data', 'covers', `${b.isbn}.jpg`)).resize({ width: 1440, height: 1920, fit: 'inside' }).grayscale().raw().toBuffer({ resolveWithObject: true });
    const t = performance.now();
    const r = blurry.decodeBlurryEan13({ data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height });
    negMs += performance.now() - t;
    if (r) { fp++; console.log('false positive', b.isbn, r); }
  }
  console.log('covers', covers.length, 'false positives', fp, 'avg', (negMs / covers.length).toFixed(0), 'ms');
}
