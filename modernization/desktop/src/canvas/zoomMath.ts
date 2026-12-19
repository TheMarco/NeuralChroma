export const MIN_CANVAS_ZOOM = 0.05;
export const MAX_CANVAS_ZOOM = 16.0;

/**
 * Canonical Photoshop / GIMP zoom stops for predictable Ctrl +/-, HUD +/-,
 * Zoom tool clicks, and notched mouse wheel detents (never 156% / 195% / 234%!).
 */
export const CANONICAL_ZOOM_STOPS: readonly number[] = [
  0.05,
  0.0625,
  1 / 12,
  0.125,
  1 / 6,
  0.25,
  1 / 3,
  0.5,
  2 / 3,
  0.75,
  1.0,
  1.25,
  1.5,
  2.0,
  3.0,
  4.0,
  6.0,
  8.0,
  12.0,
  16.0,
];

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1.0;
  return Math.max(MIN_CANVAS_ZOOM, Math.min(MAX_CANVAS_ZOOM, zoom));
}

/**
 * Steps cleanly to the next or previous canonical zoom stop with a 2%
 * tolerance so tiny floating-point drift (e.g. 99.8%) doesn't waste a click.
 */
export function stepCanonicalZoom(currentZoom: number, direction: 1 | -1): number {
  const z = clampZoom(currentZoom);
  if (direction > 0) {
    const threshold = z * 1.02;
    for (const stop of CANONICAL_ZOOM_STOPS) {
      if (stop > threshold) return stop;
    }
    return MAX_CANVAS_ZOOM;
  } else {
    const threshold = z / 1.02;
    for (let i = CANONICAL_ZOOM_STOPS.length - 1; i >= 0; i--) {
      if (CANONICAL_ZOOM_STOPS[i] < threshold) return CANONICAL_ZOOM_STOPS[i];
    }
    return MIN_CANVAS_ZOOM;
  }
}

export interface WheelZoomInput {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/**
 * Distinguishes discrete notched mouse wheels (Windows/Linux Chromium & WebView2
 * emit deltaMode=0, deltaY=±100 or ±120 on Ctrl+Wheel; Firefox/some drivers emit
 * deltaMode=1) from continuous trackpad pinch gestures (ctrlKey + small deltaY).
 */
export function isDiscreteMouseWheelDetent(ev: WheelZoomInput): boolean {
  if (ev.deltaMode !== 0) return true;
  const absY = Math.abs(ev.deltaY);
  const absX = Math.abs(ev.deltaX);
  // Continuous trackpad swipes (Cmd/Alt + two-finger scroll on macOS) emit rapid
  // arbitrary pixel deltas (e.g. 52, 63, 78, 114.5). Real notched mouse wheels on
  // Windows/Linux Chromium/WebView2 emit exact integer multiples of 100 or 120 with
  // zero horizontal delta.
  if (absX !== 0 || absY < 100 || !Number.isInteger(ev.deltaY)) return false;
  return absY % 100 === 0 || absY % 120 === 0;
}

/**
 * Computes the next zoom level for a wheel zoom gesture.
 * - Discrete mouse wheel notches (Ctrl/Alt/Meta + Wheel): steps cleanly across
 *   canonical zoom stops (100% -> 125% -> 150% -> 200% -> 300%, never 234% -> 547%).
 * - Smooth trackpad pinch (ctrlKey + small pixel delta): silky continuous scaling,
 *   bounded per event so it can never jump wildly.
 */
export function computeWheelZoomTarget(currentZoom: number, ev: WheelZoomInput): number {
  if (ev.deltaY === 0) return clampZoom(currentZoom);

  if (isDiscreteMouseWheelDetent(ev)) {
    const direction: 1 | -1 = ev.deltaY < 0 ? 1 : -1;
    // Allow at most 2 stops if the OS coalesced two fast detents into one event
    const approxNotches =
      ev.deltaMode === 1
        ? Math.max(1, Math.min(2, Math.round(Math.abs(ev.deltaY) / 3)))
        : ev.deltaMode === 2
          ? 2
          : Math.max(1, Math.min(2, Math.round(Math.abs(ev.deltaY) / 100)));
    let next = clampZoom(currentZoom);
    for (let i = 0; i < approxNotches; i++) {
      next = stepCanonicalZoom(next, direction);
    }
    return next;
  }

  // Smooth trackpad pinch or high-precision continuous wheel
  const clampedDy = Math.max(-36, Math.min(36, ev.deltaY));
  const gain = ev.ctrlKey ? 0.008 : 0.003;
  return clampZoom(currentZoom * Math.exp(-clampedDy * gain));
}
