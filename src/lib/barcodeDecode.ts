// Barcode decoding on plain grayscale buffers, shared by the camera (live
// frames and photos) and the benchmark in bench/. Working on our own buffers
// instead of ZXing's HTMLCanvasElementLuminanceSource fixes two problems the
// benchmark found:
//  - reader.decode(bitmap) without hints makes ZXing reset itself to "every
//    format, no TRY_HARDER" on each call, so the configured hints never
//    applied: decodeWithState keeps them (codes held sideways: 0 % → 100 %).
//  - the canvas source's rotation doesn't update its width/height, so even
//    with TRY_HARDER the 90° retry read a garbled image.

import {
  MultiFormatReader,
  BarcodeFormat,
  DecodeHintType,
  HybridBinarizer,
  BinaryBitmap,
  LuminanceSource,
} from '@zxing/library';

export interface GrayImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

class GrayLuminanceSource extends LuminanceSource {
  private readonly gray: Uint8ClampedArray;

  constructor(gray: Uint8ClampedArray, width: number, height: number) {
    super(width, height);
    this.gray = gray;
  }

  getRow(y: number, row?: Uint8ClampedArray): Uint8ClampedArray {
    const w = this.getWidth();
    const out = row && row.length >= w ? row : new Uint8ClampedArray(w);
    out.set(this.gray.subarray(y * w, y * w + w));
    return out;
  }

  getMatrix(): Uint8ClampedArray {
    return this.gray;
  }

  isRotateSupported(): boolean {
    return true;
  }

  rotateCounterClockwise(): LuminanceSource {
    const w = this.getWidth();
    const h = this.getHeight();
    const out = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) out[(w - 1 - x) * h + y] = this.gray[y * w + x];
    }
    return new GrayLuminanceSource(out, h, w);
  }

  invert(): LuminanceSource {
    const out = new Uint8ClampedArray(this.gray.length);
    for (let i = 0; i < out.length; i++) out[i] = 255 - this.gray[i];
    return new GrayLuminanceSource(out, this.getWidth(), this.getHeight());
  }
}

// EAN-13 only: an ISBN (or a publisher's EAN) is always EAN-13. Looking for
// EAN-8, UPC and CODE_128 too only found wrong codes — a tilted or blurred
// EAN-13 misread as a valid EAN-8/UPC-A (benchmark: 9 of 11 wrong reads on
// 700 books), and library inventory stickers in CODE_128 — and each such
// read cost a frame in which the real code wasn't looked for.
const hints = new Map<DecodeHintType, unknown>();
hints.set(DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13]);
// Also tries the image turned 90° (a book held sideways).
hints.set(DecodeHintType.TRY_HARDER, true);
const reader = new MultiFormatReader();
reader.setHints(hints);

export function decodeGray(img: GrayImage): string | null {
  try {
    const bitmap = new BinaryBitmap(new HybridBinarizer(new GrayLuminanceSource(img.data, img.width, img.height)));
    const text = reader.decodeWithState(bitmap).getText();
    // A leading 0 is the UPC (US product code) range, never a book's EAN:
    // in practice a blurred 978… code misread as 0700… (benchmark: 5 of 8
    // wrong reads on 640 Czech books). Drop it and read the next frame.
    return text.startsWith('0') ? null : text;
  } catch {
    return null;
  }
}

// RGBA pixels (canvas ImageData) → luminance.
export function rgbaToGray(rgba: Uint8ClampedArray, width: number, height: number): GrayImage {
  const data = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; p < data.length; i += 4, p++) {
    data[p] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  }
  return { data, width, height };
}

// Box-filter downscale so the long side is at most maxSide.
export function downscaleGray(img: GrayImage, maxSide: number): GrayImage {
  const factor = Math.max(img.width, img.height) / maxSide;
  if (factor <= 1) return img;
  const width = Math.round(img.width / factor);
  const height = Math.round(img.height / factor);
  const data = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * factor);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * factor));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * factor);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * factor));
      let sum = 0;
      for (let yy = y0; yy < y1; yy++) {
        const row = yy * img.width;
        for (let xx = x0; xx < x1; xx++) sum += img.data[row + xx];
      }
      data[y * width + x] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  return { data, width, height };
}

// The middle `fraction` of the image at full resolution — a code held far
// from the camera is too small to read in a downscaled frame.
export function centerCrop(img: GrayImage, fraction: number): GrayImage {
  const width = Math.round(img.width * fraction);
  const height = Math.round(img.height * fraction);
  const left = Math.round((img.width - width) / 2);
  const top = Math.round((img.height - height) / 2);
  const data = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    data.set(img.data.subarray((top + y) * img.width + left, (top + y) * img.width + left + width), y * width);
  }
  return { data, width, height };
}

// Rotate by `degrees` around the centre (bilinear, white corners).
// ZXing reads rows, so a code tilted more than its bars allow is missed;
// reading a counter-rotated copy straightens it.
export function rotateGray(img: GrayImage, degrees: number): GrayImage {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const width = Math.ceil(Math.abs(img.width * cos) + Math.abs(img.height * sin));
  const height = Math.ceil(Math.abs(img.width * sin) + Math.abs(img.height * cos));
  const data = new Uint8ClampedArray(width * height).fill(255);
  const cx = img.width / 2;
  const cy = img.height / 2;
  const ncx = width / 2;
  const ncy = height / 2;
  for (let y = 0; y < height; y++) {
    const dy = y - ncy;
    for (let x = 0; x < width; x++) {
      const dx = x - ncx;
      const fx = dx * cos + dy * sin + cx - 0.5;
      const fy = -dx * sin + dy * cos + cy - 0.5;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      if (x0 < 0 || y0 < 0 || x0 + 1 >= img.width || y0 + 1 >= img.height) continue;
      // Bilinear: nearest-neighbour leaves jagged bar edges ZXing can't read.
      const ax = fx - x0;
      const ay = fy - y0;
      const i = y0 * img.width + x0;
      const top = img.data[i] + (img.data[i + 1] - img.data[i]) * ax;
      const bottom = img.data[i + img.width] + (img.data[i + img.width + 1] - img.data[i + img.width]) * ax;
      data[y * width + x] = top + (bottom - top) * ay;
    }
  }
  return { data, width, height };
}

// Long side of the frame ZXing reads in one pass: big enough for a code at a
// normal distance, small enough to decode several times a second.
export const SCAN_MAX_SIDE = 960;
// Extra attempts tried on top of the plain frame, one per live frame in turn
// (so each frame costs at most two decodes) and all of them for a photo.
const EXTRA_ATTEMPTS: Array<(img: GrayImage) => GrayImage> = [
  (img) => downscaleGray(centerCrop(img, 0.5), SCAN_MAX_SIDE),
  // Rotate only the middle of the frame, where the code is aimed: the whole
  // rotated frame comes out larger and the code too small to read.
  (img) => rotateGray(downscaleGray(centerCrop(img, 0.6), SCAN_MAX_SIDE), 30),
  (img) => rotateGray(downscaleGray(centerCrop(img, 0.6), SCAN_MAX_SIDE), -30),
];

// One live camera frame: the whole frame, then one extra attempt chosen by
// the frame number, so all of them are covered within a few frames. Every
// third frame also gets the out-of-focus reader (src/lib/blurryEan.ts): a
// phone held too close to the book doesn't focus, and ZXing reads nothing
// from a blurred code.
export function decodeLiveFrame(img: GrayImage, frameIndex: number): string | null {
  const full = decodeGray(downscaleGray(img, SCAN_MAX_SIDE));
  if (full) return full;
  const extra = decodeGray(EXTRA_ATTEMPTS[frameIndex % EXTRA_ATTEMPTS.length](img));
  if (extra || frameIndex % 3 !== 2) return extra;
  return decodeBlurryEan13(downscaleGray(img, BLURRY_MAX_SIDE));
}

// The blurred-code reader needs ~2 px per bar module; frames are read at up
// to this size.
const BLURRY_MAX_SIDE = 1920;

// A still photo: try everything.
export function decodePhoto(img: GrayImage): string | null {
  const full = decodeGray(downscaleGray(img, SCAN_MAX_SIDE * 2));
  if (full) return full;
  // Scaling down averages out sensor noise: dark, grainy photos read at 960
  // px but not at 1920 (benchmark: 81 % → 100 %).
  for (const attempt of [(i: GrayImage) => downscaleGray(i, SCAN_MAX_SIDE), ...EXTRA_ATTEMPTS]) {
    const text = decodeGray(attempt(img));
    if (text) return text;
  }
  return decodeBlurryEan13(downscaleGray(img, BLURRY_MAX_SIDE));
}

// ---------------------------------------------------------------------------
// Fallback EAN-13 reader for out-of-focus frames. ZXing binarizes the image
// first, and once blur has merged the one-module bars into gray it finds no
// code at all (benchmark: 0 % of blurred codes). This reader works on the
// gray levels instead: it averages a band of rows into one brightness
// profile, aligns the 95 modules of an EAN-13 on the fixed guard patterns,
// undoes the blur with a few deconvolution steps and matches every digit
// against its bar patterns. Only book codes are accepted (978/979 prefix and
// a valid checksum), and two bands of the frame must agree, so blurred text
// or pictures don't turn into a "code".

const L_CODES = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G_CODES = L_CODES.map((p) => [...p].reverse().map((b) => (b === '1' ? '0' : '1')).join(''));
const R_CODES = L_CODES.map((p) => [...p].map((b) => (b === '1' ? '0' : '1')).join(''));
const toBits = (p: string) => [...p].map(Number);
const L_BITS = L_CODES.map(toBits);
const G_BITS = G_CODES.map(toBits);
const R_BITS = R_CODES.map(toBits);
// First digit 9 (every ISBN-13) puts the left half in this L/G parity.
const ISBN_PARITY = 'LGGLGL';

// Module positions of the guard bars (start, centre, end) and their bits.
const GUARDS: Array<[number, number]> = [
  [0, 1], [1, 0], [2, 1],
  [45, 0], [46, 1], [47, 0], [48, 1], [49, 0],
  [92, 1], [93, 0], [94, 1],
];

const ALL_MODULES = Array.from({ length: 95 }, (_, i) => i);
const GUARD_MODULES = GUARDS.map(([i]) => i);

const SIGMAS = [0, 0.35, 0.55, 0.75, 0.95, 1.15, 1.35];
const MAX_COST = 0.055; // mean squared error per module of an accepted read

function erf(x: number): number {
  // Abramowitz–Stegun 7.1.26, plenty for a blur kernel.
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}

// Gaussian blur of `sigma` modules, integrated over each module's width.
function blurKernel(sigma: number): number[] {
  if (sigma <= 0) return [1];
  const radius = Math.ceil(sigma * 3);
  const cdf = (x: number) => 0.5 * (1 + erf(x / (sigma * Math.SQRT2)));
  const k = [];
  for (let j = -radius; j <= radius; j++) k.push(cdf(j + 0.5) - cdf(j - 0.5));
  const sum = k.reduce((a, b) => a + b, 0);
  return k.map((v) => v / sum);
}

function convolve(b: Float64Array, k: number[]): Float64Array {
  const r = (k.length - 1) / 2;
  const out = new Float64Array(b.length);
  for (let i = 0; i < b.length; i++) {
    let s = 0;
    for (let j = -r; j <= r; j++) {
      const idx = i + j;
      // Outside the code is the white quiet zone.
      s += (idx >= 0 && idx < b.length ? b[idx] : 0) * k[j + r];
    }
    out[i] = s;
  }
  return out;
}

// Projected Landweber deconvolution: bars that blur turned into a gray ramp
// get their contrast back. The kernel is symmetric, so it is its own adjoint.
function deconvolve(d: Float64Array, k: number[], iterations = 40): Float64Array {
  if (k.length === 1) return d;
  const b = Float64Array.from(d);
  for (let it = 0; it < iterations; it++) {
    const blurred = convolve(b, k);
    const residual = new Float64Array(d.length);
    for (let i = 0; i < d.length; i++) residual[i] = d[i] - blurred[i];
    const step = convolve(residual, k);
    for (let i = 0; i < b.length; i++) b[i] = Math.min(1, Math.max(0, b[i] + 1.6 * step[i]));
  }
  return b;
}

function slotCost(b: Float64Array, start: number, bits: number[]): number {
  let c = 0;
  for (let i = 0; i < 7; i++) c += (b[start + i] - bits[i]) ** 2;
  return c;
}

type SlotAlternatives = Array<Array<{ digit: number; cost: number }>>;

const slotStart = (s: number) => (s < 6 ? 3 + s * 7 : 50 + (s - 6) * 7);
const slotTable = (s: number) => (s < 6 ? (ISBN_PARITY[s] === 'L' ? L_BITS : G_BITS) : R_BITS);
// The first two encoded digits of an ISBN-13 are 7, then 8 or 9 (978/979).
const slotDigits = (s: number) => (s === 0 ? [7] : s === 1 ? [8, 9] : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

// The cheapest digit combinations with a valid checksum (up to `count`, best
// first): best-first search over each slot's alternatives, sorted by cost.
function validCodes(slots: SlotAlternatives, count = 2): Array<{ digits: number[]; cost: number }> {
  const found: Array<{ digits: number[]; cost: number }> = [];
  const base = slots.reduce((sum, alts) => sum + alts[0].cost, 0);
  type Node = { picks: number[]; cost: number };
  const heap: Node[] = [{ picks: new Array(12).fill(0), cost: base }];
  const seen = new Set<string>();
  for (let expanded = 0; heap.length && expanded < 4000 && found.length < count; expanded++) {
    heap.sort((x, y) => y.cost - x.cost);
    const node = heap.pop()!;
    const digits = node.picks.map((p, s) => slots[s][p].digit);
    const code = [9, ...digits];
    const check = code.slice(0, 12).reduce((sum, d, i) => sum + d * (i % 2 ? 3 : 1), 0);
    if ((10 - (check % 10)) % 10 === code[12]) found.push({ digits, cost: node.cost });
    for (let s = 0; s < 12; s++) {
      const p = node.picks[s] + 1;
      if (p >= slots[s].length) continue;
      const picks = node.picks.slice();
      picks[s] = p;
      const key = picks.join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      heap.push({ picks, cost: node.cost - slots[s][p - 1].cost + slots[s][p].cost });
    }
  }
  return found;
}

function moduleBits(digits: number[]): Float64Array {
  const bits = new Float64Array(95);
  for (const [i, bit] of GUARDS) bits[i] = bit;
  digits.forEach((digit, s) => slotTable(s)[digit].forEach((bit, i) => (bits[slotStart(s) + i] = bit)));
  return bits;
}

// The digits from 95 soft module values (1 = bar), restricted to ISBN codes.
// Matches each digit's bar pattern against deconvolved module values first;
// then, for heavy blur where thin bars can't be restored, against the
// observed darkness itself: each candidate digit is blurred together with
// its neighbours (from the previous round) and compared to what the camera
// saw. Returns the code and the mean squared error per module.
function fitCost(digits: number[], d: Float64Array, kernel: number[]): number {
  const predicted = convolve(moduleBits(digits), kernel);
  let sse = 0;
  for (let i = 0; i < 95; i++) sse += (predicted[i] - d[i]) ** 2;
  return sse / 95;
}

// Second-best valid code must fit this much worse, or the read is ambiguous.
const MIN_MARGIN = 1.35;

function decodeModules(d: Float64Array, kernel: number[]): { code: string; cost: number } | null {
  const b = deconvolve(d, kernel);
  let guardCost = 0;
  for (const [i, bit] of GUARDS) guardCost += (b[i] - bit) ** 2;
  // Sharp enough to restore every bar: the guards must be there. Heavier
  // blur is judged by how well the blurred prediction fits instead.
  if (kernel.length === 1 && guardCost / GUARDS.length > 0.15) return null;

  const slots: SlotAlternatives = [];
  for (let s = 0; s < 12; s++) {
    slots.push(
      slotDigits(s)
        .map((digit) => ({ digit, cost: slotCost(b, slotStart(s), slotTable(s)[digit]) }))
        .sort((x, y) => x.cost - y.cost)
    );
  }
  let candidates = validCodes(slots);
  if (!candidates.length) return null;

  if (kernel.length > 1) {
    const r = (kernel.length - 1) / 2;
    for (let round = 0; round < 3; round++) {
      const bits = moduleBits(candidates[0].digits);
      const forward: SlotAlternatives = [];
      for (let s = 0; s < 12; s++) {
        const start = slotStart(s);
        const lo = Math.max(0, start - r);
        const hi = Math.min(94, start + 6 + r);
        forward.push(
          slotDigits(s)
            .map((digit) => {
              const trial = Float64Array.from(bits);
              slotTable(s)[digit].forEach((bit, i) => (trial[start + i] = bit));
              let c = 0;
              for (let i = lo; i <= hi; i++) {
                let pred = 0;
                for (let j = -r; j <= r; j++) {
                  const idx = i + j;
                  if (idx >= 0 && idx < 95) pred += trial[idx] * kernel[j + r];
                }
                c += (pred - d[i]) ** 2;
              }
              return { digit, cost: c / (hi - lo + 1) };
            })
            .sort((x, y) => x.cost - y.cost)
        );
      }
      const next = validCodes(forward);
      if (!next.length) break;
      candidates = next;
    }
  }

  // Judge the top candidates by the whole-code fit (guards included).
  const judged = candidates
    .map((c) => ({ digits: c.digits, cost: kernel.length === 1 ? (c.cost + guardCost) / 95 : fitCost(c.digits, d, kernel) }))
    .sort((x, y) => x.cost - y.cost);
  const [best, second] = judged;
  if (second && second.cost < best.cost * MIN_MARGIN) return null;
  return { code: [9, ...best.digits].join(''), cost: best.cost };
}

// Modules just outside the code, in the quiet zones.
const QUIET_MODULES = [-4, -3, -2, -1, 95, 96, 97, 98];

function darknessAt(profile: Float32Array, x0: number, m: number, i: number, white: number, black: number): number {
  let s = 0;
  for (let k = 0; k < 5; k++) {
    const x = x0 + (i + 0.2 + (0.6 * k) / 4) * m;
    const xi = Math.floor(x);
    const f = x - xi;
    const a = profile[Math.min(profile.length - 1, Math.max(0, xi))];
    const c = profile[Math.min(profile.length - 1, Math.max(0, xi + 1))];
    s += a + (c - a) * f;
  }
  return Math.min(1, Math.max(0, (white - s / 5) / Math.max(1, white - black)));
}

// Darkness (0 white … 1 black) of the given modules, each averaged over its
// middle 60 % with linear interpolation.
function moduleDarkness(
  profile: Float32Array,
  x0: number,
  m: number,
  white: number,
  black: number,
  modules: Iterable<number> = ALL_MODULES
): Float64Array {
  const out = new Float64Array(95);
  const range = Math.max(1, white - black);
  for (const i of modules) {
    let s = 0;
    const samples = 5;
    for (let k = 0; k < samples; k++) {
      const x = x0 + (i + 0.2 + (0.6 * k) / (samples - 1)) * m;
      const xi = Math.floor(x);
      const f = x - xi;
      const a = profile[Math.min(profile.length - 1, Math.max(0, xi))];
      const c = profile[Math.min(profile.length - 1, Math.max(0, xi + 1))];
      s += a + (c - a) * f;
    }
    out[i] = Math.min(1, Math.max(0, (white - s / samples) / range));
  }
  return out;
}

function percentile(values: Float32Array | number[], p: number): number {
  const sorted = Array.from(values).sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))];
}

// Where on this profile is something barcode-like: a long stretch of strong
// brightness changes with quiet margins.
function findCodeSpan(profile: Float32Array): Array<[number, number]> {
  const n = profile.length;
  const activity = new Float32Array(n);
  for (let x = 1; x < n - 1; x++) activity[x] = Math.abs(profile[x + 1] - profile[x - 1]);
  const w = Math.max(3, Math.round(n / 120));
  const smooth = new Float32Array(n);
  let acc = 0;
  for (let x = 0; x < n; x++) {
    acc += activity[x] - (x >= w ? activity[x - w] : 0);
    smooth[x] = acc / w;
  }
  const max = Math.max(...smooth);
  if (max < 4) return [];
  const threshold = max * 0.3;
  const spans: Array<[number, number]> = [];
  let start = -1;
  let lastHigh = -1;
  for (let x = 0; x < n; x++) {
    if (smooth[x] > threshold) {
      if (start < 0) start = x;
      lastHigh = x;
    } else if (start >= 0 && x - lastHigh > 2 * w) {
      spans.push([start, lastHigh]);
      start = -1;
    }
  }
  if (start >= 0) spans.push([start, lastHigh]);
  // The smoothing window shifts the span right by about half a window.
  return spans
    .map(([a, b]): [number, number] => [Math.max(0, a - w), Math.min(n - 1, b)])
    .filter(([a, b]) => b - a >= n * 0.08)
    .sort((x, y) => y[1] - y[0] - (x[1] - x[0]))
    .slice(0, 2);
}

function readProfile(profile: Float32Array): { code: string; cost: number } | null {
  let best: { code: string; cost: number } | null = null;
  for (const [roughStart, roughEnd] of findCodeSpan(profile)) {
    const roughM = (roughEnd - roughStart) / 95;
    if (roughM < 1.2) continue; // under ~1.2 px per module there's nothing to recover
    const quiet = Math.max(3, Math.round(roughM * 6));
    const margins = [
      ...profile.subarray(Math.max(0, roughStart - quiet), roughStart),
      ...profile.subarray(roughEnd + 1, Math.min(profile.length, roughEnd + 1 + quiet)),
    ];
    if (margins.length < 4) continue;
    const white = percentile(margins, 0.6);
    const black = percentile(profile.subarray(roughStart, roughEnd + 1), 0.03);
    if (white - black < 25) continue;

    // Align the 95 modules on the guard bars: try start/end offsets around
    // the rough span and keep the alignments whose guards look most right.
    const aligned: Array<{ x0: number; m: number; score: number }> = [];
    for (let ds = -4; ds <= 4; ds += 0.25) {
      for (let de = -4; de <= 4; de += 0.25) {
        const x0 = roughStart + ds * roughM;
        const x1 = roughEnd + 1 + de * roughM;
        const m = (x1 - x0) / 95;
        if (m <= 0) continue;
        const d = moduleDarkness(profile, x0, m, white, black, GUARD_MODULES);
        let score = 0;
        for (const [i, bit] of GUARDS) score += bit ? d[i] : -d[i];
        // The quiet zones on both sides must be white: blurred guards also
        // "fit" a span shifted a couple of modules into the code.
        for (const i of QUIET_MODULES) score -= darknessAt(profile, x0, m, i, white, black);
        aligned.push({ x0, m, score });
      }
    }
    aligned.sort((a, b) => b.score - a.score);
    // How blurred: a Gaussian-blurred edge of contrast C is at most
    // C / (σ·√(2π)) steep, so the steepest edge in the span gives σ.
    let steepest = 1;
    for (let x = roughStart; x < roughEnd; x++) steepest = Math.max(steepest, Math.abs(profile[x + 1] - profile[x]));
    const sigmaGuess = (white - black) / (steepest * Math.sqrt(2 * Math.PI)) / roughM;
    const sigmas = [...SIGMAS].sort((a, b) => Math.abs(a - sigmaGuess) - Math.abs(b - sigmaGuess)).slice(0, 3);
    for (const { x0, m } of aligned.slice(0, 4)) {
      const d = moduleDarkness(profile, x0, m, white, black);
      for (const sigma of sigmas) {
        const read = decodeModules(d, blurKernel(sigma));
        if (read && (!best || read.cost < best.cost)) best = read;
      }
    }
  }
  return best && best.cost <= MAX_COST ? best : null;
}

// Reads an ISBN barcode the plain decoder gave up on. Bands across the middle
// of the frame are read separately; a code counts once two bands agree.
export function decodeBlurryEan13(img: GrayImage): string | null {
  const { data, width, height } = img;
  const bands = 14;
  const half = Math.max(2, Math.round(height / 90));
  const votes = new Map<string, number>();
  for (let b = 0; b < bands; b++) {
    const y = Math.round(height * (0.2 + (0.65 * b) / (bands - 1)));
    const profile = new Float32Array(width);
    let rows = 0;
    for (let yy = Math.max(0, y - half); yy <= Math.min(height - 1, y + half); yy++, rows++) {
      const row = yy * width;
      for (let x = 0; x < width; x++) profile[x] += data[row + x];
    }
    for (let x = 0; x < width; x++) profile[x] /= rows;
    const read = readProfile(profile);
    if (!read) continue;
    const count = (votes.get(read.code) || 0) + 1;
    if (count >= 2) return read.code;
    votes.set(read.code, count);
  }
  return null;
}
