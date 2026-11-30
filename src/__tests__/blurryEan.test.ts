import { describe, it, expect } from 'vitest';
import { decodeBlurryEan13, decodeGray, type GrayImage } from '@/lib/barcodeDecode';

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = L.map((p) => [...p].reverse().map((b) => (b === '1' ? '0' : '1')).join(''));
const R = L.map((p) => [...p].map((b) => (b === '1' ? '0' : '1')).join(''));
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

function modules(code: string): string {
  const d = [...code].map(Number);
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (PARITY[d[0]][i - 1] === 'L' ? L : G)[d[i]];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[d[i]];
  return bits + '101';
}

// A printed code in a 1200×600 frame, `px` pixels per module, blurred
// horizontally by a Gaussian of `sigma` pixels.
function frame(code: string, px: number, sigma: number): GrayImage {
  const width = 1200;
  const height = 600;
  const bits = modules(code);
  const left = Math.round((width - 95 * px) / 2);
  const row = new Float64Array(width).fill(235);
  for (let x = 0; x < width; x++) {
    const m = Math.floor((x - left) / px);
    if (m >= 0 && m < 95 && bits[m] === '1') row[x] = 25;
  }
  let blurred = row;
  if (sigma > 0) {
    const r = Math.ceil(sigma * 3);
    const k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
    const sum = k.reduce((a, b) => a + b, 0);
    blurred = row.map((_, x) => k.reduce((acc, w, i) => acc + w * row[Math.min(width - 1, Math.max(0, x + i - r))], 0) / sum);
  }
  const data = new Uint8ClampedArray(width * height).fill(235);
  for (let y = 200; y < 420; y++) data.set(blurred, y * width);
  return { data, width, height };
}

describe('blurred EAN-13 reader', () => {
  const isbn = '9788025713785';

  it('reads an out-of-focus code that the plain decoder gives up on', () => {
    const img = frame(isbn, 5, 3);
    expect(decodeGray(img)).toBeNull();
    expect(decodeBlurryEan13(img)).toBe(isbn);
  });

  it('reads a sharp code too, and a 979 ISBN', () => {
    expect(decodeBlurryEan13(frame(isbn, 4, 0))).toBe(isbn);
    expect(decodeBlurryEan13(frame('9791090636071', 5, 3))).toBe('9791090636071');
  });

  it('gives up rather than guess when the blur has erased the thin bars', () => {
    expect(decodeBlurryEan13(frame(isbn, 5, 9))).toBeNull();
  });

  it('never reads a code from noise or a plain page', () => {
    let seed = 1;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const noise = new Uint8ClampedArray(1200 * 600).map(() => 128 + (rand() - 0.5) * 200);
    expect(decodeBlurryEan13({ data: noise, width: 1200, height: 600 })).toBeNull();
    expect(decodeBlurryEan13({ data: new Uint8ClampedArray(1200 * 600).fill(240), width: 1200, height: 600 })).toBeNull();
  });
});
