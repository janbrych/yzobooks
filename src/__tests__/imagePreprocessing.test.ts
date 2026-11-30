import { describe, it, expect } from 'vitest';
import { adaptiveThreshold, stretchGray, OCR_PASSES } from '@/lib/imagePreprocessing';

describe('OCR preprocessing', () => {
  it('stretches contrast between the 1st and 99th percentile', () => {
    // A dull gray picture (100..150) with a single pure-black speck.
    const gray = new Uint8ClampedArray(1000);
    for (let i = 0; i < gray.length; i++) gray[i] = 100 + (i % 51);
    gray[0] = 0;
    const out = stretchGray(gray);
    // The range starts at the dull gray (100), not at the speck: a min/max
    // stretch would have put 101 at ~170.
    expect(out[1]).toBeLessThan(10);
    expect(out[0]).toBe(0);
    expect(Math.max(...out)).toBe(255);
    expect(out[25]).toBeGreaterThan(100);
    expect(out[25]).toBeLessThan(155);
  });

  it('finds dark text on an unevenly lit page with the adaptive threshold', () => {
    // Left half bright, right half dim; one dark stroke in each half.
    const w = 80, h = 20;
    const gray = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const page = x < w / 2 ? 230 : 120;
        const stroke = x === 20 || x === 60;
        gray[y * w + x] = stroke ? page - 80 : page;
      }
    }
    const out = adaptiveThreshold(gray, w, h);
    const at = (x: number) => out[10 * w + x];
    expect(at(20)).toBe(0);
    expect(at(60)).toBe(0); // darker than its dim surroundings, though brighter than the bright page's ink would be
    expect(at(10)).toBe(255);
    expect(at(70)).toBe(255);
  });

  it('runs the negative first and keeps every pass at a moderate size', () => {
    expect(OCR_PASSES[0]).toMatchObject({ channel: 'luma', invert: true });
    expect(OCR_PASSES.every((p) => p.side >= 600 && p.side <= 900)).toBe(true);
  });
});
