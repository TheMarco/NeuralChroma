import type { TypeRun } from "../protocol";

export type TypePresetJustify = "left" | "center" | "right" | "fill";

export interface TypePresetValues {
  lineSpacing: number;
  letterSpacing: number;
  justify: TypePresetJustify;
}

export interface TypePreset {
  id: string;
  label: string;
  kind: "paragraph" | "headline";
  blurb: string;
  /** Relative leading: resolved as round(fontSize * lineFactor). */
  lineFactor: number;
  /** Relative tracking: resolved as round(fontSize * letterFactor * 2) / 2. */
  letterFactor: number;
  justify: TypePresetJustify;
}

export const TYPE_PRESETS: TypePreset[] = [
  {
    id: "paragraph-comfortable",
    label: "Body · Comfortable",
    kind: "paragraph",
    blurb: "Roomy leading for paragraphs",
    lineFactor: 0.35,
    letterFactor: 0,
    justify: "left",
  },
  {
    id: "paragraph-compact",
    label: "Body · Compact",
    kind: "paragraph",
    blurb: "Tight leading for dense copy",
    lineFactor: 0.12,
    letterFactor: 0,
    justify: "left",
  },
  {
    id: "headline-display",
    label: "Headline · Display",
    kind: "headline",
    blurb: "Tight, slightly condensed display type",
    lineFactor: 0.02,
    letterFactor: -0.015,
    justify: "center",
  },
  {
    id: "headline-banner",
    label: "Headline · Banner",
    kind: "headline",
    blurb: "Spaced banner type for short headlines",
    lineFactor: 0.1,
    letterFactor: 0.04,
    justify: "center",
  },
];

export function resolveTypePreset(preset: TypePreset, fontSize: number): TypePresetValues {
  const size = Math.max(4, Math.min(1000, Math.round(fontSize) || 48));
  return {
    lineSpacing: Math.round(size * preset.lineFactor),
    letterSpacing: Math.round(size * preset.letterFactor * 2) / 2,
    justify: preset.justify,
  };
}

function formatPx(n: number): string {
  const v = Math.round(n * 10) / 10;
  return `${v >= 0 ? "+" : ""}${v}px`;
}

/** Resulting values of a preset, shown on the preset control. */
export function summarizeTypePreset(values: TypePresetValues): string {
  return `Leading ${formatPx(values.lineSpacing)} · Tracking ${formatPx(
    values.letterSpacing
  )} · Align ${values.justify}`;
}

/** Before → after change a preset applies, shown in titles/tooltips. */
export function describeTypePresetChange(
  before: TypePresetValues,
  after: TypePresetValues
): string {
  return `Leading ${formatPx(before.lineSpacing)}→${formatPx(
    after.lineSpacing
  )} · Tracking ${formatPx(before.letterSpacing)}→${formatPx(
    after.letterSpacing
  )} · Align ${before.justify}→${after.justify}`;
}

export const FAVORITE_FONTS_STORAGE_KEY = "studio.textInspector.favoriteFonts.v1";
export const MAX_FAVORITE_FONTS = 24;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    /* storage unavailable (private mode, SSR) */
  }
  return null;
}

export function loadFavoriteFonts(
  storage: StorageLike | null = defaultStorage()
): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(FAVORITE_FONTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const entry of parsed) {
      if (typeof entry !== "string") continue;
      const face = entry.trim();
      const key = face.toLowerCase();
      if (!face || seen.has(key)) continue;
      seen.add(key);
      out.push(face);
      if (out.length >= MAX_FAVORITE_FONTS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function persistFavoriteFonts(
  faces: readonly string[],
  storage: StorageLike | null = defaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(FAVORITE_FONTS_STORAGE_KEY, JSON.stringify(faces.slice(0, MAX_FAVORITE_FONTS)));
  } catch {
    /* quota or access denied: favorites stay in memory for this session */
  }
}

export function toggleFavoriteFont(favorites: readonly string[], face: string): string[] {
  const clean = face.trim();
  if (!clean) return [...favorites];
  const idx = favorites.findIndex((f) => f.toLowerCase() === clean.toLowerCase());
  if (idx >= 0) return favorites.filter((_, i) => i !== idx);
  return [...favorites, clean].slice(0, MAX_FAVORITE_FONTS);
}

export function isFontListReliable(
  availableFonts: readonly string[] | null | undefined
): boolean {
  return !!availableFonts && availableFonts.length > 0;
}

export interface MissingFontSummary {
  baseMissing: boolean;
  runFaces: string[];
  /** Ordered unique missing faces: base face first, then styled-range faces. */
  faces: string[];
}

const NO_MISSING: MissingFontSummary = { baseMissing: false, runFaces: [], faces: [] };

/**
 * Faces used by the layer that are absent from the host font list.
 * Returns empty when the list is unreliable (empty) so no warning is shown —
 * an empty list means "unknown", never "every font is missing".
 */
export function findMissingFonts(
  baseFont: string | null | undefined,
  styleRuns: readonly TypeRun[] | null | undefined,
  availableFonts: readonly string[] | null | undefined
): MissingFontSummary {
  if (!isFontListReliable(availableFonts)) {
    return { baseMissing: false, runFaces: [], faces: [] };
  }
  const pool = new Set((availableFonts ?? []).map((f) => f.toLowerCase()));
  const base = (baseFont ?? "").trim();
  const baseMissing = base !== "" && !pool.has(base.toLowerCase());
  const runFaces: string[] = [];
  for (const run of styleRuns ?? []) {
    const face = (run.font ?? "").trim();
    if (!face || pool.has(face.toLowerCase())) continue;
    if (face.toLowerCase() === base.toLowerCase()) continue;
    if (!runFaces.some((f) => f.toLowerCase() === face.toLowerCase())) runFaces.push(face);
  }
  if (!baseMissing && runFaces.length === 0) return NO_MISSING;
  return { baseMissing, runFaces, faces: [...(baseMissing ? [base] : []), ...runFaces] };
}

/**
 * Explicit face substitution: renames only the missing face in the base font
 * and styled ranges. Offsets and every other style attribute are preserved,
 * so mixed formats and Unicode text survive untouched. Never called
 * automatically — only from an explicit Substitute click.
 */
export function substituteFontFace(
  baseFont: string,
  styleRuns: readonly TypeRun[],
  missingFace: string,
  replacement: string
): { font: string; styleRuns: TypeRun[] } {
  const target = missingFace.trim().toLowerCase();
  const next = replacement.trim();
  if (!target || !next) return { font: baseFont, styleRuns: [...styleRuns] };
  return {
    font: baseFont.trim().toLowerCase() === target ? next : baseFont,
    styleRuns: styleRuns.map((run) =>
      run.font && run.font.trim().toLowerCase() === target ? { ...run, font: next } : run
    ),
  };
}
