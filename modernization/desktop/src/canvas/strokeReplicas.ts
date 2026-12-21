import type { SymmetryMode } from "../components/RadialPaletteHud";
import type { PaintCoord } from "../protocol";
import {
  compactPaintPoint,
  simplifyStrokeDouglasPeucker,
  type CompactWirePaintPoint,
} from "../utils/aiPlacement";

type CanvasSize = { width: number; height: number };
type StrokeSettings = { symmetryMode: SymmetryMode; wrapAroundMode: boolean; brushSize: number };
// Same order as CanvasRenderingContext2D.transform, in document pixels.
type Transform = [number, number, number, number, number, number];

export function symmetryTransforms({ width: w, height: h }: CanvasSize, mode: SymmetryMode): Transform[] {
  const transforms: Transform[] = [[1, 0, 0, 1, 0, 0]];
  if (mode === "vertical" || mode === "quad") transforms.push([-1, 0, 0, 1, w, 0]);
  if (mode === "horizontal" || mode === "quad") transforms.push([1, 0, 0, -1, 0, h]);
  if (mode === "quad") transforms.push([-1, 0, 0, -1, w, h]);
  if (mode.startsWith("radial-")) {
    const n = Number(mode.slice(7));
    for (let k = 1; k < n; k++) {
      const angle = (k / n) * 2 * Math.PI;
      const c = Math.cos(angle), s = Math.sin(angle);
      transforms.push([c, s, -s, c, (w * (1 - c) + h * s) / 2, (h * (1 - c) - w * s) / 2]);
    }
  }
  return transforms;
}

/** The worker already has the original stroke. Only send additional copies. */
export function buildStrokeReplicas(
  points: PaintCoord[],
  doc: CanvasSize,
  settings: StrokeSettings,
): CompactWirePaintPoint[][] {
  const { symmetryMode, wrapAroundMode, brushSize } = settings;
  if (!points.length || (symmetryMode === "off" && !wrapAroundMode)) return [];
  const { width: w, height: h } = doc;
  const pad = Math.max(40, brushSize * 1.5);
  const transforms: Transform[] = [];
  const axes = symmetryTransforms(doc, symmetryMode);
  for (const axis of axes) {
    if (axis !== axes[0]) transforms.push(axis);
    if (!wrapAroundMode) continue;
    const [a, b, c, d, e, f] = axis;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of points) {
      const x = a * p.x + c * p.y + e, y = b * p.x + d * p.y + f;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    // Only integer shifts whose padded stroke intersects the central canvas.
    const firstX = Math.max(-2, Math.ceil((-maxX - pad) / w));
    const lastX = Math.min(2, Math.floor((w - minX + pad) / w));
    const firstY = Math.max(-2, Math.ceil((-maxY - pad) / h));
    const lastY = Math.min(2, Math.floor((h - minY + pad) / h));
    for (let x = firstX; x <= lastX; x++) {
      for (let y = firstY; y <= lastY; y++) {
        if (x || y) transforms.push([a, b, c, d, e + x * w, f + y * h]);
      }
    }
  }
  if (!transforms.length) return [];
  // Rigid transforms preserve distances, angles and tablet pressure. Decide
  // which samples to keep once, before duplicating a potentially long stroke.
  const MAX_TOTAL_REPLICA_POINTS = 36000;
  const samples = simplifyStrokeDouglasPeucker(points, Math.floor(MAX_TOTAL_REPLICA_POINTS / transforms.length));
  return transforms.map(([a, b, c, d, e, f]) => samples.map((p) => compactPaintPoint({
    ...p, x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f,
  })));
}
