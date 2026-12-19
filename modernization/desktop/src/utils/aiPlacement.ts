import type { PaintCoord } from "../protocol";

/**
 * Computes aspect-preserving placement for an unmasked MCP / Inline AI image
 * inside a target region (either the full canvas or an offset active layer).
 * Never stretches the generated image to fit a mismatched aspect ratio.
 */
export function computeUnmaskedPlacement(params: {
  targetX: number;
  targetY: number;
  targetWidth: number;
  targetHeight: number;
  imageWidth: number;
  imageHeight: number;
}): { x: number; y: number; width: number; height: number } {
  const tw = Math.max(1, Math.round(params.targetWidth));
  const th = Math.max(1, Math.round(params.targetHeight));
  const iw = Math.max(1, Math.round(params.imageWidth));
  const ih = Math.max(1, Math.round(params.imageHeight));

  // Match Rust's 16,384 px fit ceiling BEFORE computing proportional contain scale so
  // oversized targets (e.g. 20480x3072) never clamp one axis independently or skew centering!
  // Cap automatic upscale at 4.0x (1536x1024 -> 6000x4000 is 3.91x so standard AI outputs
  // fill large canvases, while 256x256 outputs never blow up 15x into blurred smears).
  const MAX_AI_UPSCALE = 4.0;
  const fitW = Math.min(tw, 16384);
  const fitH = Math.min(th, 16384);
  const scale = Math.min(fitW / iw, fitH / ih, MAX_AI_UPSCALE);
  const outW = Math.max(1, Math.min(16384, Math.round(iw * scale)));
  const outH = Math.max(1, Math.min(16384, Math.round(ih * scale)));
  const x = Math.round(params.targetX + (tw - outW) / 2);
  const y = Math.round(params.targetY + (th - outH) / 2);
  return { x, y, width: outW, height: outH };
}

/**
 * Computes integer-aligned clone source coordinates matching GIMP's floored paint coordinates
 * (gimp_next_worker.c:3153 / gimpsourcecore.c:238) so fractional destinations never drift by 1px.
 */
export function computeAlignedCloneSource(params: {
  cloneSource: { x: number; y: number } | null;
  cloneAligned: boolean;
  existingOffset: { x: number; y: number } | null;
  strokeStart: { x: number; y: number };
}): {
  effectiveSource: { x: number; y: number } | null;
  nextOffset: { x: number; y: number } | null;
} {
  const { cloneSource, cloneAligned, existingOffset, strokeStart } = params;
  if (!cloneSource) {
    return { effectiveSource: null, nextOffset: existingOffset };
  }
  const destX = Math.floor(strokeStart.x);
  const destY = Math.floor(strokeStart.y);
  if (cloneAligned && existingOffset) {
    return {
      effectiveSource: {
        x: destX + existingOffset.x,
        y: destY + existingOffset.y,
      },
      nextOffset: existingOffset,
    };
  }
  const srcX = Math.floor(cloneSource.x);
  const srcY = Math.floor(cloneSource.y);
  const offset = { x: srcX - destX, y: srcY - destY };
  return {
    effectiveSource: { x: srcX, y: srcY },
    nextOffset: offset,
  };
}

export interface CompactWirePaintPoint {
  x: number;
  y: number;
  pressure: number;
  xtilt?: number;
  ytilt?: number;
  timeMs?: number;
}

/**
 * Serializes paint coordinates compactly (0.1 px precision, omitting zero tilts/timeMs)
 * so symmetry/wrap replicas stay 2.5x-3x smaller in JSON without losing smoothness.
 */
export function compactPaintPoint(p: PaintCoord): CompactWirePaintPoint {
  const pt: CompactWirePaintPoint = {
    x: Math.round(p.x * 10) / 10,
    y: Math.round(p.y * 10) / 10,
    pressure: Math.round(p.pressure * 1000) / 1000,
  };
  const xt = p.xtilt ?? 0;
  const yt = p.ytilt ?? 0;
  if (Math.abs(xt) > 0.001) pt.xtilt = Math.round(xt * 1000) / 1000;
  if (Math.abs(yt) > 0.001) pt.ytilt = Math.round(yt * 1000) / 1000;
  if (p.timeMs) pt.timeMs = Math.round(p.timeMs);
  return pt;
}

/**
 * Curvature-preserving Douglas-Peucker simplification (used ONLY when extreme
 * radial-12 + wrap-around strokes exceed the generous 36,000-point budget),
 * keeping sharp corners and curves smooth instead of coarse uniform striding.
 */
export function simplifyStrokeDouglasPeucker(
  pts: PaintCoord[],
  maxPoints: number
): PaintCoord[] {
  if (pts.length <= maxPoints || maxPoints < 2) return pts;
  const n = pts.length;

  const simplifyTol = (tol: number): PaintCoord[] => {
    const tolSq = tol * tol;
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;
    const stack: Array<[number, number]> = [[0, n - 1]];
    while (stack.length > 0) {
      const [a, b] = stack.pop()!;
      if (b <= a + 1) continue;
      const ax = pts[a].x;
      const ay = pts[a].y;
      const ap = pts[a].pressure;
      const bx = pts[b].x;
      const by = pts[b].y;
      const bp = pts[b].pressure;
      const dx = bx - ax;
      const dy = by - ay;
      const dpSpan = bp - ap;
      const lenSq = dx * dx + dy * dy;
      const PRESSURE_WEIGHT = 40;
      let maxDistSq = -1;
      let maxIdx = -1;
      for (let i = a + 1; i < b; i++) {
        let dSq: number;
        let t: number;
        if (lenSq < 1e-9) {
          t = (i - a) / (b - a);
          const ex = pts[i].x - ax;
          const ey = pts[i].y - ay;
          dSq = ex * ex + ey * ey;
        } else {
          t = Math.max(0, Math.min(1, ((pts[i].x - ax) * dx + (pts[i].y - ay) * dy) / lenSq));
          const px = ax + t * dx;
          const py = ay + t * dy;
          const ex = pts[i].x - px;
          const ey = pts[i].y - py;
          dSq = ex * ex + ey * ey;
        }
        const expectedP = ap + t * dpSpan;
        const ep = (pts[i].pressure - expectedP) * PRESSURE_WEIGHT;
        dSq += ep * ep;
        if (dSq > maxDistSq) {
          maxDistSq = dSq;
          maxIdx = i;
        }
      }
      if (maxIdx !== -1 && maxDistSq > tolSq) {
        keep[maxIdx] = 1;
        stack.push([a, maxIdx], [maxIdx, b]);
      }
    }
    const out: PaintCoord[] = [];
    for (let i = 0; i < n; i++) {
      if (keep[i]) out.push(pts[i]);
    }
    return out;
  };

  // Binary search for the smallest tolerance (highest fidelity!) that fits <= maxPoints
  let lo = 0.05;
  let hi = 0.25;
  let best = simplifyTol(hi);
  while (best.length > maxPoints && hi < 512) {
    lo = hi;
    hi *= 2;
    best = simplifyTol(hi);
  }
  for (let iter = 0; iter < 8; iter++) {
    const mid = (lo + hi) * 0.5;
    const cand = simplifyTol(mid);
    if (cand.length <= maxPoints) {
      best = cand;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  if (best.length <= maxPoints) return best;
  // Final exact cap only if degenerate coincident points remain
  const capped: PaintCoord[] = [];
  const last = best.length - 1;
  for (let i = 0; i < maxPoints; i++) {
    capped.push(best[Math.round((i * last) / (maxPoints - 1))]);
  }
  return capped;
}
