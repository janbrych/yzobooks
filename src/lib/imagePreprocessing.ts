// Canvas preprocessing of a cover photo for Tesseract OCR. Raw cover photos
// have decorative fonts over busy, colored backgrounds; each pass below turns
// the photo into a different black-on-white picture, and recognition pools
// what the passes read (src/lib/scanner.ts resolveBookFromPasses).
//
// This intentionally does NOT touch the canvas used for barcode decoding:
// ZXing already performs its own binarization and works better on the raw
// luminance source.

type Channel = 'luma' | 'red' | 'min' | 'saturation';

export interface OcrPassSpec {
  name: string;
  // Long side in pixels: Tesseract reads big cover type best at moderate size.
  side: number;
  channel: Channel;
  invert?: boolean;
  // Local (adaptive) threshold instead of a contrast stretch: handles uneven
  // light and text on colored panels.
  adaptive?: boolean;
}

// Picked from 20 variants on 484 real covers, as catalog images and as
// simulated phone photos (bench/ocr-passes.mjs): together these read at least
// half of the title on ~71 % of covers, against ~61 % for the four grayscale
// passes used before. The negative goes first because cover titles are so
// often light type on a dark picture; the red channel, the (inverted)
// saturation and the darkest channel lift colored type off colored
// backgrounds; the adaptive threshold copes with uneven light.
export const OCR_PASSES: OcrPassSpec[] = [
  { name: 'mid_inv', side: 900, channel: 'luma', invert: true },
  { name: 'red', side: 600, channel: 'red' },
  { name: 'adapt_inv', side: 800, channel: 'luma', invert: true, adaptive: true },
  { name: 'saturation', side: 600, channel: 'saturation', invert: true },
  { name: 'min', side: 600, channel: 'min' },
];

function readGray(source: HTMLCanvasElement, side: number, channel: Channel) {
  const scale = Math.min(1, side / Math.max(source.width, source.height));
  const canvas = source.ownerDocument.createElement('canvas');
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const { data } = imageData;
  const gray = new Uint8ClampedArray(canvas.width * canvas.height);
  for (let i = 0, p = 0; p < gray.length; i += 4, p++) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (channel === 'red') gray[p] = r;
    else if (channel === 'min') gray[p] = Math.min(r, g, b);
    else if (channel === 'saturation') {
      const max = Math.max(r, g, b);
      gray[p] = max === 0 ? 0 : ((max - Math.min(r, g, b)) / max) * 255;
    } else gray[p] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  return { canvas, ctx, imageData, gray };
}

// Contrast stretch between the 1st and 99th percentile, so a few specks of
// pure black or white don't decide the range.
export function stretchGray(gray: Uint8ClampedArray): Uint8ClampedArray {
  const hist = new Uint32Array(256);
  for (const v of gray) hist[v]++;
  const cut = gray.length * 0.01;
  let lo = 0;
  let hi = 255;
  for (let i = 0, acc = 0; i < 256; i++) {
    acc += hist[i];
    if (acc > cut) {
      lo = i;
      break;
    }
  }
  for (let i = 255, acc = 0; i >= 0; i--) {
    acc += hist[i];
    if (acc > cut) {
      hi = i;
      break;
    }
  }
  const range = Math.max(1, hi - lo);
  const out = new Uint8ClampedArray(gray.length);
  for (let p = 0; p < gray.length; p++) out[p] = ((gray[p] - lo) / range) * 255;
  return out;
}

// Bradley's adaptive threshold: a pixel is ink when it is clearly darker than
// the mean of its neighbourhood (a summed-area table keeps it linear time).
export function adaptiveThreshold(gray: Uint8ClampedArray, width: number, height: number, radiusShare = 0.06, darker = 0.12): Uint8ClampedArray {
  const r = Math.max(4, Math.round(Math.max(width, height) * radiusShare));
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += gray[y * width + x];
      integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + row;
    }
  }
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(height - 1, y + r);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width - 1, x + r);
      const count = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum = integral[(y1 + 1) * stride + x1 + 1] - integral[y0 * stride + x1 + 1] - integral[(y1 + 1) * stride + x0] + integral[y0 * stride + x0];
      out[y * width + x] = gray[y * width + x] * count < sum * (1 - darker) ? 0 : 255;
    }
  }
  return out;
}

export function renderOcrPass(source: HTMLCanvasElement, spec: OcrPassSpec): string {
  const read = readGray(source, spec.side, spec.channel);
  if (!read) return source.toDataURL('image/jpeg', 0.9);
  const { canvas, ctx, imageData } = read;
  let gray = stretchGray(read.gray);
  if (spec.invert) gray = gray.map((v) => 255 - v);
  if (spec.adaptive) gray = adaptiveThreshold(gray, canvas.width, canvas.height);
  const { data } = imageData;
  for (let i = 0, p = 0; p < gray.length; i += 4, p++) {
    data[i] = gray[p];
    data[i + 1] = gray[p];
    data[i + 2] = gray[p];
    data[i + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.92);
}

// The images to OCR, in order; recognition reads them one by one and stops as
// soon as everything read so far identifies the book. The source canvas is
// left untouched.
export function ocrPasses(canvas: HTMLCanvasElement, specs: OcrPassSpec[] = OCR_PASSES): string[] {
  return specs.map((spec) => renderOcrPass(canvas, spec));
}
