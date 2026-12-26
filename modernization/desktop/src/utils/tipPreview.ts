// Local-only scratchpad helpers for the Brush Library dialog.
// The pad previews the selected tip against paper before saving; it never
// touches the document and never runs the paint engine. Approximations are
// labeled in the dialog: no scatter, jitter, or texture, and the pressure
// curve below is a simplified piecewise-linear stand-in for the transfer
// response. Masks are raw grayscale bytes (width * height), base64-encoded.

export interface ScratchSettings {
  diameter: number; // brush diameter in editor px
  spacing: number; // spacing as a fraction of diameter (e.g. 0.25)
  opacity: number; // 0..1 master opacity
  angle: number; // degrees
  roundness: number; // 1..100 percent
  pressureSize: boolean;
  pressureOpacity: boolean;
  sizeMin: number; // 0..100 percent of full size at zero pressure
  sizeMid: number; // 0..100 response at half pressure
  opacityMin: number; // 0..100 percent of master opacity at zero pressure
  opacityMid: number; // 0..100 response at half pressure
}

export interface Dab {
  x: number;
  y: number;
  size: number;
  opacity: number;
}

/** Hard cap so the demo stroke stays fast even at tiny spacing. */
export const SCRATCH_MAX_DABS = 400;
/** Hard cap for pointer-move interpolation per event. */
export const SCRATCH_MAX_WALK = 200;

export function clamp01(v: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
}

/** Pixel distance between dab centers. Always >= 1 so spacing can't stall. */
export function spacingStepPx(diameterPx: number, spacing: number): number {
  const d = Number.isFinite(diameterPx) && diameterPx > 0 ? diameterPx : 1;
  const s = Number.isFinite(spacing) ? Math.min(4, Math.max(0.02, spacing)) : 0.25;
  return Math.max(1, d * s);
}

/** Fit the brush into the pad so huge diameters stay visible. Never below 2px. */
export function scaleDiameterToPad(diameterPx: number, padWidthPx: number): number {
  const d = Number.isFinite(diameterPx) && diameterPx > 0 ? diameterPx : 1;
  const cap = Math.max(4, (Number.isFinite(padWidthPx) ? padWidthPx : 320) * 0.5);
  return Math.max(2, Math.min(d, cap));
}

/**
 * Simulated pen pressure 0..1 across a demo stroke: press down, sustain,
 * lift off. Approximation, not a recorded tablet curve.
 */
export function demoPressure(t: number): number {
  const x = clamp01(t);
  return Math.pow(Math.sin(Math.PI * x), 1.5);
}

/** Piecewise-linear transfer response (approximation of the paint curve). */
export function pressureResponse(minPct: number, midPct: number, pressure: number): number {
  const p = clamp01(pressure);
  const lo = Math.min(100, Math.max(0, minPct)) / 100;
  const mid = Math.min(100, Math.max(0, midPct)) / 100;
  const half = lo + (1 - lo) * mid;
  if (p <= 0.5) return lo + (half - lo) * (p / 0.5);
  return half + (1 - half) * ((p - 0.5) / 0.5);
}

export function dabSize(diameterPx: number, s: ScratchSettings, pressure: number): number {
  const k = s.pressureSize ? pressureResponse(s.sizeMin, s.sizeMid, pressure) : 1;
  return Math.max(0.5, diameterPx * k);
}

export function dabOpacity(s: ScratchSettings, pressure: number): number {
  const k = s.pressureOpacity ? pressureResponse(s.opacityMin, s.opacityMid, pressure) : 1;
  return clamp01(s.opacity * k);
}

/** Lay dabs along a horizontal stroke of lenPx. Count is bounded. */
export function planStrokeDabs(
  lenPx: number,
  diameterPx: number,
  s: ScratchSettings,
  pressureAt: (t: number) => number,
): Dab[] {
  const len = Math.max(1, Number.isFinite(lenPx) ? lenPx : 1);
  const step = spacingStepPx(diameterPx, s.spacing);
  const count = Math.min(SCRATCH_MAX_DABS, Math.max(1, Math.floor(len / step)));
  const dabs: Dab[] = [];
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 1 : i / (count - 1);
    const p = clamp01(pressureAt(t));
    dabs.push({ x: (i + 0.5) * step, y: 0, size: dabSize(diameterPx, s, p), opacity: dabOpacity(s, p) });
  }
  return dabs;
}

/** Decode a sampled tip mask to an offscreen canvas. Null when unavailable. */
export function decodeMaskToCanvas(
  mask: string | null | undefined,
  width: number,
  height: number,
): HTMLCanvasElement | null {
  try {
    if (!mask || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || width * height > 4096 * 4096) return null;
    if (typeof document === "undefined") return null;
    const bin = atob(mask);
    if (bin.length < width * height) return null;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const img = ctx.createImageData(width, height);
    for (let i = 0; i < width * height; i++) {
      const v = bin.charCodeAt(i) & 0xff;
      img.data[i * 4] = 28;
      img.data[i * 4 + 1] = 28;
      img.data[i * 4 + 2] = 30;
      img.data[i * 4 + 3] = v;
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  } catch {
    return null;
  }
}

/** Paper ground for the pad (light so dark paint reads). */
export function paintPaper(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.save();
  try {
    ctx.fillStyle = "#f4f0e4";
    ctx.fillRect(0, 0, w, h);
  } finally {
    ctx.restore();
  }
}

export interface StampOptions {
  angleDeg?: number;
  roundnessPct?: number;
  color?: string;
}

/** Stamp one dab with angle/roundness applied. No-op on bad input. */
export function stampDab(
  ctx: CanvasRenderingContext2D,
  tip: HTMLCanvasElement | null,
  x: number,
  y: number,
  sizePx: number,
  opacity: number,
  opts: StampOptions = {},
): void {
  if (!ctx || !Number.isFinite(x) || !Number.isFinite(y) || sizePx <= 0 || opacity <= 0) return;
  const angle = ((opts.angleDeg ?? 0) * Math.PI) / 180;
  const squash = Math.min(1, Math.max(0.05, (opts.roundnessPct ?? 100) / 100));
  ctx.save();
  try {
    ctx.globalAlpha = clamp01(opacity);
    ctx.translate(x, y);
    ctx.rotate(-angle);
    ctx.scale(1, squash);
    if (tip && tip.width > 0 && tip.height > 0) {
      const scale = sizePx / Math.max(tip.width, tip.height);
      ctx.drawImage(tip, (-tip.width * scale) / 2, (-tip.height * scale) / 2, tip.width * scale, tip.height * scale);
    } else {
      // Generated (maskless) tip: soft round dab approximation.
      ctx.fillStyle = opts.color ?? "#1c1c1e";
      ctx.beginPath();
      ctx.arc(0, 0, sizePx / 2, 0, Math.PI * 2);
      ctx.fill();
    }
  } finally {
    ctx.restore();
  }
}

/**
 * Paint the automatic demo stroke (simulated pressure ramp) onto the pad.
 * Returns the dab count, or 0 when the canvas is unavailable.
 */
export function drawDemoStroke(
  canvas: HTMLCanvasElement | null,
  tip: HTMLCanvasElement | null,
  s: ScratchSettings,
  displayDiameter: number,
): number {
  if (!canvas) return 0;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    return 0;
  }
  if (!ctx) return 0;
  const w = canvas.width;
  const h = canvas.height;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return 0;
  paintPaper(ctx, w, h);
  const midY = h / 2;
  const amp = Math.max(2, h * 0.18);
  const margin = Math.max(2, displayDiameter / 2 + 1);
  const len = Math.max(1, w - margin * 2);
  const dabs = planStrokeDabs(len, displayDiameter, s, demoPressure);
  for (const d of dabs) {
    const t = len <= 1 ? 0 : d.x / len;
    const y = midY + Math.sin(t * Math.PI * 2) * amp * Math.sin(Math.PI * t);
    stampDab(ctx, tip, margin + d.x, y, d.size, d.opacity, {
      angleDeg: s.angle,
      roundnessPct: s.roundness,
    });
  }
  return dabs.length;
}
