// Deterministic Magnetic Lasso snapping helper for a freehand trace.
//
// Pure TypeScript: no DOM, no allocations proportional to the image, and no
// randomness. Given straight RGBA8 pixels plus a run of pointer samples taken
// along a boundary, each sample is snapped along the local trace normal to the
// strongest nearby contrast edge (luminance/color and alpha alike), with a
// distance penalty so flat or weakly textured areas stay near the input, and a
// light corner-preserving relaxation pass for neighbor continuity.
//
// The trace is treated as an open polyline: even when the first and last
// samples coincide (a loop), no closing segment is appended. The caller renders
// live and closes the selection (e.g. via select.lasso) on release.
//
// Cost is O(radius) per point with only O(trace length) scratch buffers.

export interface MagneticLassoPoint {
  x: number;
  y: number;
}

const MIN_RADIUS = 1;
const MAX_RADIUS = 48;
// Minimum across-normal contrast (color 0..1 plus alpha 0..1) worth snapping
// to. Pure black/white or transparent/opaque steps score ~1.0; per-channel
// noise of a few levels scores < 0.03.
const EDGE_MIN = 0.1;
// Far candidates pay up to this penalty, so a distant edge must be clearly
// stronger than a near one to win.
const DISTANCE_PENALTY = 0.5;
// Points sitting on at least this much contrast are never relaxed.
const STRONG_EDGE = 0.55;
// Relaxation blend per pass, with the correction capped at 1px first.
const SMOOTH_BLEND = 0.25;
const SMOOTH_PASSES = 2;
// A turn sharper than this is a corner and is kept as-is.
const CORNER_COS = 0.788; // cos(38deg)
const COLOR_NORM = 441.6729559300637; // hypot(255, 255, 255)

function clampF(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function clampInt(value: number, lo: number, hi: number): number {
  const r = Math.round(value);
  return r < lo ? lo : r > hi ? hi : r;
}

// Contrast measured one pixel across the normal at (cx, cy). Reads are clamped
// to the image so border and out-of-bounds candidates stay valid.
function contrastAcross(
  pixels: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  nx: number,
  ny: number,
): number {
  const ax = clampInt(cx + nx, 0, width - 1);
  const ay = clampInt(cy + ny, 0, height - 1);
  const bx = clampInt(cx - nx, 0, width - 1);
  const by = clampInt(cy - ny, 0, height - 1);
  const ia = (ay * width + ax) * 4;
  const ib = (by * width + bx) * 4;
  const a = pixels[ia + 3] / 255, b = pixels[ib + 3] / 255;
  const dR = pixels[ia] * a - pixels[ib] * b;
  const dG = pixels[ia + 1] * a - pixels[ib + 1] * b;
  const dB = pixels[ia + 2] * a - pixels[ib + 2] * b;
  const dA = pixels[ia + 3] - pixels[ib + 3];
  return (
    Math.sqrt(dR * dR + dG * dG + dB * dB) / COLOR_NORM +
    Math.abs(dA) / 255
  );
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function copyTrace(
  trace: readonly { x: number; y: number }[],
  width: number,
  height: number,
): { x: number; y: number }[] {
  const validDims =
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width >= 1 &&
    height >= 1;
  return trace.map((p) => ({
    x: validDims ? clampF(finiteOr(p?.x, 0), 0, width - 1) : finiteOr(p?.x, 0),
    y: validDims ? clampF(finiteOr(p?.y, 0), 0, height - 1) : finiteOr(p?.y, 0),
  }));
}

export function snapMagneticPath(
  pixels: Uint8Array,
  width: number,
  height: number,
  trace: readonly { x: number; y: number }[],
  radius: number,
): { x: number; y: number }[] {
  const w = Math.floor(width);
  const h = Math.floor(height);
  let r = Number.isFinite(radius) ? Math.floor(radius) : MIN_RADIUS;
  if (r < MIN_RADIUS) r = MIN_RADIUS;
  if (r > MAX_RADIUS) r = MAX_RADIUS;

  const usable =
    Number.isInteger(w) &&
    Number.isInteger(h) &&
    w >= 1 &&
    h >= 1 &&
    pixels instanceof Uint8Array &&
    pixels.length >= w * h * 4;
  // Degenerate input: still return bounded fresh points, same length.
  if (!usable || trace.length === 0) return copyTrace(trace, w, h);

  const n = trace.length;
  const base = copyTrace(trace, w, h);

  // Find each run of coincident samples once, including clipped points
  // at the image edge. A reversal uses the incoming tangent.
  const tanX = new Array<number>(n);
  const tanY = new Array<number>(n);
  for (let i = 0; i < n;) {
    let end = i + 1;
    while (end < n && base[i].x === base[end].x && base[i].y === base[end].y) end++;
    const before = base[Math.max(0, i - 1)];
    const after = base[Math.min(n - 1, end)];
    let dx = after.x - before.x, dy = after.y - before.y;
    if (!dx && !dy) {
      dx = base[i].x - before.x;
      dy = base[i].y - before.y;
    }
    const len = Math.hypot(dx, dy);
    tanX.fill(len ? dx / len : 1, i, end);
    tanY.fill(len ? dy / len : 0, i, end);
    i = end;
  }

  // Independent per-point snap along the normal: 2r+1 candidates, ties keep
  // the candidate nearest the input by scanning |k| ascending.
  const sx = new Array<number>(n);
  const sy = new Array<number>(n);
  const edgeAt = new Array<number>(n);
  let peakEdge = 0;
  for (let i = 0; i < n; i++) {
    const nx = -tanY[i];
    const ny = tanX[i];
    const bx = base[i].x;
    const by = base[i].y;
    let bestK = 0;
    let bestScore = -Infinity;
    let bestEdge = 0;
    for (let d = 0; d <= r; d++) {
      const steps = d === 0 ? [0] : [1, -1];
      for (const s of steps) {
        const k = s * d;
        const edge = contrastAcross(pixels, w, h, bx + nx * k, by + ny * k, nx, ny);
        if (edge > peakEdge) peakEdge = edge;
        if (edge < EDGE_MIN) continue;
        const score = edge - DISTANCE_PENALTY * (Math.abs(k) / r);
        if (score > bestScore) {
          bestScore = score;
          bestK = k;
          bestEdge = edge;
        }
      }
    }
    sx[i] = bx + nx * bestK;
    sy[i] = by + ny * bestK;
    edgeAt[i] = bestEdge;
  }

  // Flat image (or pure noise): nothing worth snapping to, stay on the input.
  if (peakEdge < EDGE_MIN) return base;

  // Jacobi relaxation for continuity. Endpoints are pinned and strong/corner
  // points are never moved, so sharp turns survive while jitter settles.
  let curX = sx.slice();
  let curY = sy.slice();
  let nextX = sx.slice();
  let nextY = sy.slice();
  for (let pass = 0; pass < SMOOTH_PASSES; pass++) {
    for (let i = 1; i < n - 1; i++) {
      if (edgeAt[i] >= STRONG_EDGE) {
        nextX[i] = curX[i];
        nextY[i] = curY[i];
        continue;
      }
      const v1x = curX[i] - curX[i - 1];
      const v1y = curY[i] - curY[i - 1];
      const v2x = curX[i + 1] - curX[i];
      const v2y = curY[i + 1] - curY[i];
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 > 1e-9 && l2 > 1e-9 && (v1x * v2x + v1y * v2y) / (l1 * l2) < CORNER_COS) {
        nextX[i] = curX[i]; // corner: keep
        nextY[i] = curY[i];
        continue;
      }
      let lx = (curX[i - 1] + curX[i + 1]) / 2 - curX[i];
      let ly = (curY[i - 1] + curY[i + 1]) / 2 - curY[i];
      const llen = Math.hypot(lx, ly);
      if (llen > 1) {
        lx /= llen;
        ly /= llen;
      }
      nextX[i] = curX[i] + SMOOTH_BLEND * lx;
      nextY[i] = curY[i] + SMOOTH_BLEND * ly;
    }
    const tx = curX;
    curX = nextX;
    nextX = tx;
    const ty = curY;
    curY = nextY;
    nextY = ty;
  }

  return base.map((_, i) => ({
    x: clampF(curX[i], 0, w - 1),
    y: clampF(curY[i], 0, h - 1),
  }));
}
