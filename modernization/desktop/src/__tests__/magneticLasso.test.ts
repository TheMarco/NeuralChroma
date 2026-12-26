import { describe, expect, it } from "vitest";
import { snapMagneticPath } from "../canvas/magneticLasso";

type RGBA = [number, number, number, number];

function makeImage(
  width: number,
  height: number,
  at: (x: number, y: number) => RGBA,
): Uint8Array {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = at(x, y);
      const o = (y * width + x) * 4;
      pixels[o] = r;
      pixels[o + 1] = g;
      pixels[o + 2] = b;
      pixels[o + 3] = a;
    }
  }
  return pixels;
}

const WHITE: RGBA = [255, 255, 255, 255];
const BLACK: RGBA = [0, 0, 0, 255];

function verticalSplit(width: number, height: number, edgeX: number): Uint8Array {
  return makeImage(width, height, (x) => (x < edgeX ? BLACK : WHITE));
}

function meanAbsErr(
  pts: { x: number; y: number }[],
  want: (p: { x: number; y: number }, i: number) => number,
): number {
  return pts.reduce((acc, p, i) => acc + Math.abs(want(p, i)), 0) / pts.length;
}

describe("snapMagneticPath high-contrast snapping", () => {
  it("pulls a trace onto a nearby vertical luminance edge", () => {
    const w = 24;
    const h = 16;
    const pixels = verticalSplit(w, h, 10);
    const trace = Array.from({ length: 12 }, (_, i) => ({ x: 12.5, y: 2 + i }));
    const out = snapMagneticPath(pixels, w, h, trace, 6);
    expect(out).toHaveLength(trace.length);
    // Every point moved toward the edge and the run sits on it on average.
    for (const p of out) expect(p.x).toBeLessThanOrEqual(11);
    expect(meanAbsErr(out, (p) => p.x - 10)).toBeLessThan(0.75);
  });

  it("snaps to an alpha-only edge with identical RGB", () => {
    const w = 24;
    const h = 16;
    const pixels = makeImage(w, h, (x) =>
      x < 8 ? [100, 150, 200, 0] : [100, 150, 200, 255],
    );
    const trace = Array.from({ length: 10 }, (_, i) => ({ x: 10.5, y: 3 + i }));
    const out = snapMagneticPath(pixels, w, h, trace, 6);
    expect(out).toHaveLength(trace.length);
    expect(meanAbsErr(out, (p) => p.x - 8)).toBeLessThan(1);
  });

  it("keeps a strong corner instead of cutting it", () => {
    const w = 20;
    const h = 20;
    // White square on black; corner of the square at (6, 6).
    const pixels = makeImage(w, h, (x, y) =>
      x >= 6 && x <= 14 && y >= 6 && y <= 14 ? WHITE : BLACK,
    );
    const trace = [
      { x: 2, y: 4 },
      { x: 4, y: 4.5 },
      { x: 4.5, y: 6.5 },
      { x: 4.6, y: 9 },
    ];
    const out = snapMagneticPath(pixels, w, h, trace, 5);
    expect(out).toHaveLength(trace.length);
    // The bend point must stay near the true corner column, not smoothed away.
    expect(Math.abs(out[2].x - 6)).toBeLessThan(1.75);
    for (const p of out) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(w - 1);
    }
  });

  it("ignores weak low-contrast noise and stays near the input", () => {
    const w = 24;
    const h = 16;
    // Step of only 8 gray levels: far below the snap threshold.
    const pixels = makeImage(w, h, (x) => (x < 12 ? [120, 120, 120, 255] : [128, 128, 128, 255]));
    const trace = Array.from({ length: 10 }, (_, i) => ({ x: 12.5, y: 2 + i }));
    const out = snapMagneticPath(pixels, w, h, trace, 6);
    expect(meanAbsErr(out, (p, i) => p.x - trace[i].x)).toBeLessThan(0.6);
    expect(meanAbsErr(out, (p, i) => p.y - trace[i].y)).toBeLessThan(0.6);
  });
});

describe("snapMagneticPath flat-image stability and robustness", () => {
  it("leaves a trace untouched on a perfectly flat image", () => {
    const w = 32;
    const h = 12; // non-square
    const pixels = makeImage(w, h, () => [90, 90, 90, 255]);
    const trace = Array.from({ length: 8 }, (_, i) => ({ x: 4 + i * 3, y: 6 }));
    const out = snapMagneticPath(pixels, w, h, trace, 8);
    expect(out).toEqual(trace);
  });

  it("returns bounded fresh points without mutating the input", () => {
    const w = 16;
    const h = 24; // non-square, tall
    const pixels = verticalSplit(w, h, 8);
    const trace = [
      { x: -5, y: -3 },
      { x: 7.5, y: 12 },
      { x: 600, y: 500 },
    ];
    const before = trace.map((p) => ({ ...p }));
    const out = snapMagneticPath(pixels, w, h, trace, 6);
    expect(out).toHaveLength(trace.length);
    expect(trace).toEqual(before);
    for (const p of out) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(w - 1);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(h - 1);
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
    expect(out[0]).not.toBe(trace[0]);
  });

  it("handles coincident points and open loops without extra segments", () => {
    const w = 20;
    const h = 20;
    const pixels = verticalSplit(w, h, 10);
    const same = { x: 12, y: 10 };
    const out = snapMagneticPath(pixels, w, h, [same, { ...same }, { ...same }], 5);
    expect(out).toHaveLength(3);
    for (const p of out) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
    // A loop trace keeps its length: no closing segment is appended.
    const loop = [
      { x: 12, y: 4 },
      { x: 12, y: 12 },
      { x: 12, y: 4 },
    ];
    expect(snapMagneticPath(pixels, w, h, loop, 5)).toHaveLength(loop.length);
  });

  it("is deterministic and clamps out-of-range radii", () => {
    const w = 24;
    const h = 16;
    const pixels = verticalSplit(w, h, 10);
    const trace = Array.from({ length: 8 }, (_, i) => ({ x: 12, y: 3 + i }));
    const a = snapMagneticPath(pixels, w, h, trace, 6);
    expect(snapMagneticPath(pixels, w, h, trace, 6)).toEqual(a);
    for (const radius of [0, -3, 1000]) {
      const out = snapMagneticPath(pixels, w, h, trace, radius);
      expect(out).toHaveLength(trace.length);
      for (const p of out) {
        expect(Number.isFinite(p.x)).toBe(true);
        expect(Number.isFinite(p.y)).toBe(true);
      }
    }
  });

  it("returns an empty array for an empty trace", () => {
    const pixels = makeImage(8, 8, () => WHITE);
    expect(snapMagneticPath(pixels, 8, 8, [], 6)).toEqual([]);
  });
});
