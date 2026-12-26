// Local (masked) adjustments for Develop Studio.
//
// Stack of up to 8 independent radial / graduated-linear masks applied in
// Float32 linear unclamped color arithmetic. Alpha is always preserved and the
// global develop path (processDevelopFloat32 + XMP semantics) is untouched:
// callers run the global grade first, then applyLocalMasksFloat32 on top with
// the same normalized parameters for preview and full-res commit.

import { extendedLinearToSrgb, extendedSrgbToLinear } from "./studioPixelPipeline";

export type LocalMaskKind = "radial" | "linear";

export interface LocalMask {
  id: string;
  kind: LocalMaskKind;
  enabled: boolean;
  /** Normalized center/anchor in 0..1 (x: left→right, y: top→bottom). */
  x: number;
  y: number;
  /**
   * Normalized size in 0..1. Radial: full ellipse width/height (radii = /2).
   * Linear: width is the feather-zone extent around the transition line
   * centered at (x, y); height is accepted and stored but not used.
   */
  width: number;
  height: number;
  /** Rotation in degrees. Radial: ellipse rotation. Linear: gradient direction. */
  rotation: number;
  /** Edge softness 0 (hard) .. 1 (fully soft). */
  feather: number;
  invert: boolean;
  /** Exposure shift in stops. */
  exposure: number;
  /** Saturation shift, -1 (gray) .. 1 (boosted). */
  saturation: number;
  /** Temperature shift, -1 (cool) .. +1 (warm). */
  temperature: number;
}

export interface LocalMaskPreset {
  name: string;
  masks: LocalMask[];
  updatedAt: number;
}

export const MAX_LOCAL_MASKS = 8;

export const LOCAL_MASK_LIMITS = {
  x: { min: 0, max: 1 },
  y: { min: 0, max: 1 },
  width: { min: 0.02, max: 2 },
  height: { min: 0.02, max: 2 },
  rotation: { min: -180, max: 180 },
  feather: { min: 0, max: 1 },
  exposure: { min: -5, max: 5 },
  saturation: { min: -1, max: 1 },
  temperature: { min: -1, max: 1 },
} as const;

export const LOCAL_MASK_PRESETS_KEY = "nc.develop.localMaskPresets.v1";
const PRESET_NAME_MAX = 64;

let maskSeq = 0;

export function createLocalMask(kind: LocalMaskKind, index = 0): LocalMask {
  maskSeq += 1;
  const n = index + 1;
  return {
    id: `${kind}-${Date.now().toString(36)}-${maskSeq}-${n}`,
    kind,
    enabled: true,
    x: 0.5,
    y: 0.5,
    width: kind === "radial" ? 0.6 : 0.5,
    height: kind === "radial" ? 0.45 : 0.5,
    rotation: 0,
    feather: 0.5,
    invert: false,
    exposure: kind === "radial" ? 0.5 : 0,
    saturation: 0,
    temperature: 0,
  };
}

function clampNum(v: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

/** Clamp every field of one mask into its valid range (unknown kinds → radial). */
export function sanitizeLocalMask(mask: LocalMask): LocalMask {
  const L = LOCAL_MASK_LIMITS;
  return {
    id: typeof mask.id === "string" && mask.id.length > 0 ? mask.id : `mask-${maskSeq + 1}`,
    kind: mask.kind === "linear" ? "linear" : "radial",
    enabled: mask.enabled !== false,
    x: clampNum(mask.x, L.x.min, L.x.max, 0.5),
    y: clampNum(mask.y, L.y.min, L.y.max, 0.5),
    width: clampNum(mask.width, L.width.min, L.width.max, 0.5),
    height: clampNum(mask.height, L.height.min, L.height.max, 0.5),
    rotation: clampNum(mask.rotation, L.rotation.min, L.rotation.max, 0),
    feather: clampNum(mask.feather, L.feather.min, L.feather.max, 0.5),
    invert: mask.invert === true,
    exposure: clampNum(mask.exposure, L.exposure.min, L.exposure.max, 0),
    saturation: clampNum(mask.saturation, L.saturation.min, L.saturation.max, 0),
    temperature: clampNum(mask.temperature, L.temperature.min, L.temperature.max, 0),
  };
}

/**
 * Strict validation of a mask stack. Returns human-readable errors (empty =
 * valid). Does not mutate or clamp; use sanitizeLocalMask to normalize.
 */
export function validateLocalMasks(masks: unknown): string[] {
  const errors: string[] = [];
  if (!Array.isArray(masks)) return ["local masks must be an array"];
  if (masks.length > MAX_LOCAL_MASKS) {
    errors.push(`at most ${MAX_LOCAL_MASKS} local masks are supported (got ${masks.length})`);
  }
  const L = LOCAL_MASK_LIMITS;
  masks.forEach((m, i) => {
    const label = `mask[${i}]`;
    if (!m || typeof m !== "object") {
      errors.push(`${label} must be an object`);
      return;
    }
    const mask = m as Record<string, unknown>;
    if (mask.kind !== "radial" && mask.kind !== "linear") {
      errors.push(`${label}.kind must be "radial" or "linear"`);
    }
    if (typeof mask.id !== "string" || mask.id.length === 0) {
      errors.push(`${label}.id must be a non-empty string`);
    }
    const nums: Array<[string, number, number]> = [
      ["x", L.x.min, L.x.max],
      ["y", L.y.min, L.y.max],
      ["width", L.width.min, L.width.max],
      ["height", L.height.min, L.height.max],
      ["rotation", L.rotation.min, L.rotation.max],
      ["feather", L.feather.min, L.feather.max],
      ["exposure", L.exposure.min, L.exposure.max],
      ["saturation", L.saturation.min, L.saturation.max],
      ["temperature", L.temperature.min, L.temperature.max],
    ];
    for (const [key, min, max] of nums) {
      const v = mask[key];
      if (typeof v !== "number" || !Number.isFinite(v)) {
        errors.push(`${label}.${key} must be a finite number`);
      } else if (v < min || v > max) {
        errors.push(`${label}.${key} must be within ${min}..${max} (got ${v})`);
      }
    }
    if (mask.enabled !== undefined && typeof mask.enabled !== "boolean") {
      errors.push(`${label}.enabled must be a boolean`);
    }
    if (mask.invert !== undefined && typeof mask.invert !== "boolean") {
      errors.push(`${label}.invert must be a boolean`);
    }
  });
  return errors;
}

function smoothstep01(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
}

/**
 * Mask weight at normalized coords (nx, ny in 0..1). Returns 0..1 before the
 * caller's invert handling — invert is applied here so weight is final.
 */
export function localMaskWeight(mask: LocalMask, nx: number, ny: number): number {
  return weight(prepareMask(mask), nx, ny);
}

function prepareMask(mask: LocalMask) {
  const m = sanitizeLocalMask(mask);
  const rad = (m.rotation * Math.PI) / 180;
  return { ...m, cos: Math.cos(rad), sin: Math.sin(rad), gain: 2 ** m.exposure };
}

function weight(m: ReturnType<typeof prepareMask>, nx: number, ny: number) {
  let w = 0;
  if (m.kind === "radial") {
    const dx = nx - m.x;
    const dy = ny - m.y;
    const { cos, sin } = m;
    const rx = dx * cos + dy * sin;
    const ry = -dx * sin + dy * cos;
    const rw = Math.max(1e-6, m.width / 2);
    const rh = Math.max(1e-6, m.height / 2);
    const d = Math.sqrt((rx / rw) * (rx / rw) + (ry / rh) * (ry / rh));
    const inner = Math.max(0, 1 - m.feather);
    if (d <= inner) w = 1;
    else if (d < 1) w = 1 - smoothstep01((d - inner) / Math.max(1e-6, 1 - inner));
    else w = 0;
  } else {
    // Graduated linear: full effect behind the line (s < 0), feathered across
    // a zone of width `width` centered at (x, y) along `rotation` direction.
    const dx = nx - m.x;
    const dy = ny - m.y;
    const s = dx * m.cos + dy * m.sin;
    const half = Math.max(1e-6, m.width / 2);
    const f = m.feather;
    if (f <= 0) {
      w = s <= 0 ? 1 : 0;
    } else {
      const edge = half * f;
      if (s <= -edge) w = 1;
      else if (s >= edge) w = 0;
      else w = 1 - smoothstep01((s + edge) / Math.max(1e-6, 2 * edge));
    }
  }
  return m.invert ? 1 - w : w;
}

/**
 * Apply an enabled local-mask stack to Float32 RGBA (linear, unclamped).
 * Colors may exceed [0..1] (HDR preserved); alpha channel is never modified
 * and fully transparent pixels are passed through untouched.
 */
export function applyLocalMasksFloat32(
  src: Float32Array,
  w: number,
  h: number,
  masks: LocalMask[],
  inPlace = false,
  encoded = false
): Float32Array {
  const out = inPlace ? src : new Float32Array(src);
  if (!Array.isArray(masks) || masks.length === 0) return out;
  const active = masks.slice(0, MAX_LOCAL_MASKS).filter((m) => m && m.enabled !== false).map(prepareMask);
  if (active.length === 0) return out;

  for (let y = 0; y < h; y++) {
    const ny = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const a = src[o + 3];
      if (!(a > 0)) continue;
      const nx = (x + 0.5) / w;
      let r = src[o];
      let g = src[o + 1];
      let b = src[o + 2];
      let converted = false;
      for (const m of active) {
        const wt = weight(m, nx, ny);
        if (wt <= 0) continue;
        if (encoded && !converted) {
          r = extendedSrgbToLinear(r); g = extendedSrgbToLinear(g); b = extendedSrgbToLinear(b);
          converted = true;
        }
        // Per-mask grade in linear unclamped arithmetic.
        let gr = r;
        let gg = g;
        let gb = b;
        if (m.exposure !== 0) {
          const mult = m.gain;
          gr *= mult;
          gg *= mult;
          gb *= mult;
        }
        if (m.temperature !== 0) {
          gr *= 1 + m.temperature * 0.22;
          gb *= 1 - m.temperature * 0.22;
        }
        if (m.saturation !== 0) {
          const lum = 0.2126 * gr + 0.7152 * gg + 0.0722 * gb;
          const k = 1 + m.saturation;
          gr = lum + (gr - lum) * k;
          gg = lum + (gg - lum) * k;
          gb = lum + (gb - lum) * k;
        }
        r += (gr - r) * wt;
        g += (gg - g) * wt;
        b += (gb - b) * wt;
      }
      if (converted) {
        r = extendedLinearToSrgb(r); g = extendedLinearToSrgb(g); b = extendedLinearToSrgb(b);
      }
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = a;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Named presets (localStorage)
// ---------------------------------------------------------------------------

function storage(): globalThis.Storage | null {
  try {
    const g = globalThis as Record<string, unknown>;
    const ls = g.localStorage as globalThis.Storage | undefined;
    if (!ls || typeof ls.getItem !== "function") return null;
    return ls;
  } catch {
    return null;
  }
}

export function validatePresetName(name: unknown): string | null {
  if (typeof name !== "string") return "preset name must be a string";
  const t = name.trim();
  if (t.length === 0) return "preset name must not be empty";
  if (t.length > PRESET_NAME_MAX) return `preset name must be at most ${PRESET_NAME_MAX} characters`;
  return null;
}

/** Load named presets; corrupt storage or missing localStorage yields []. */
export function loadLocalMaskPresets(): LocalMaskPreset[] {
  const ls = storage();
  if (!ls) return [];
  let raw: string | null = null;
  try {
    raw = ls.getItem(LOCAL_MASK_PRESETS_KEY);
  } catch {
    return [];
  }
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: LocalMaskPreset[] = [];
    for (const p of parsed) {
      if (!p || typeof p !== "object") continue;
      const rec = p as Record<string, unknown>;
      if (typeof rec.name !== "string") continue;
      if (validatePresetName(rec.name) !== null) continue;
      if (!Array.isArray(rec.masks)) continue;
      if (validateLocalMasks(rec.masks).length > 0) continue;
      out.push({
        name: (rec.name as string).trim(),
        masks: (rec.masks as LocalMask[]).map(sanitizeLocalMask),
        updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : 0,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function persistPresets(presets: LocalMaskPreset[]): void {
  const ls = storage();
  if (!ls) return;
  try {
    ls.setItem(LOCAL_MASK_PRESETS_KEY, JSON.stringify(presets));
  } catch {
    // Quota or access errors: presets simply don't persist.
  }
}

export interface PresetSaveResult {
  ok: boolean;
  error?: string;
  presets: LocalMaskPreset[];
}

/** Validate and upsert a named preset; invalid input returns { ok: false }. */
export function saveLocalMaskPreset(name: string, masks: LocalMask[]): PresetSaveResult {
  const nameErr = validatePresetName(name);
  if (nameErr) return { ok: false, error: nameErr, presets: loadLocalMaskPresets() };
  const maskErrs = validateLocalMasks(masks);
  if (maskErrs.length > 0) {
    return { ok: false, error: maskErrs[0], presets: loadLocalMaskPresets() };
  }
  const clean: LocalMaskPreset = {
    name: (name as string).trim(),
    masks: (masks as LocalMask[]).map(sanitizeLocalMask),
    updatedAt: Date.now(),
  };
  const prev = loadLocalMaskPresets().filter(
    (p) => p.name.toLowerCase() !== clean.name.toLowerCase()
  );
  const next = [clean, ...prev];
  persistPresets(next);
  return { ok: true, presets: next };
}

/** Remove a preset by name (case-insensitive); always succeeds. */
export function deleteLocalMaskPreset(name: string): LocalMaskPreset[] {
  const prev = loadLocalMaskPresets();
  const next = prev.filter((p) => p.name.toLowerCase() !== String(name).toLowerCase());
  if (next.length !== prev.length) persistPresets(next);
  return next;
}
