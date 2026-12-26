import { describe, expect, it } from "vitest";
import {
  FAVORITE_FONTS_STORAGE_KEY,
  MAX_FAVORITE_FONTS,
  TYPE_PRESETS,
  describeTypePresetChange,
  findMissingFonts,
  isFontListReliable,
  loadFavoriteFonts,
  persistFavoriteFonts,
  resolveTypePreset,
  substituteFontFace,
  summarizeTypePreset,
  toggleFavoriteFont,
} from "../utils/typePresets";

function fakeStorage(initial: Record<string, string> = {}) {
  const store: Record<string, string> = { ...initial };
  return {
    store,
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => {
      store[k] = v;
    },
  };
}

describe("typePresets favorites", () => {
  it("loads empty/corrupt/non-string entries and dedupes case-insensitively", () => {
    expect(loadFavoriteFonts(fakeStorage())).toEqual([]);
    expect(loadFavoriteFonts(null)).toEqual([]);
    expect(loadFavoriteFonts(fakeStorage({ [FAVORITE_FONTS_STORAGE_KEY]: "nope{" }))).toEqual(
      []
    );
    expect(
      loadFavoriteFonts(
        fakeStorage({
          [FAVORITE_FONTS_STORAGE_KEY]: JSON.stringify([
            "Inter",
            "  ",
            42,
            "inter",
            "Fraunces",
          ]),
        })
      )
    ).toEqual(["Inter", "Fraunces"]);
  });

  it("toggles add/remove, trims, ignores blanks, caps the list", () => {
    expect(toggleFavoriteFont([], "  Inter ")).toEqual(["Inter"]);
    expect(toggleFavoriteFont(["Inter"], "inter")).toEqual([]);
    expect(toggleFavoriteFont(["Inter"], "   ")).toEqual(["Inter"]);
    const full = Array.from({ length: MAX_FAVORITE_FONTS }, (_, i) => `F${i}`);
    expect(toggleFavoriteFont(full, "Extra")).toHaveLength(MAX_FAVORITE_FONTS);
  });

  it("persists a round-trip through storage", () => {
    const storage = fakeStorage();
    persistFavoriteFonts(["Inter", "Fraunces"], storage);
    expect(loadFavoriteFonts(storage)).toEqual(["Inter", "Fraunces"]);
  });
});

describe("typePresets missing fonts", () => {
  it("treats an empty font list as unreliable and reports nothing", () => {
    expect(isFontListReliable([])).toBe(false);
    expect(isFontListReliable(null)).toBe(false);
    expect(isFontListReliable(["Inter"])).toBe(true);
    expect(findMissingFonts("Missing", [], [])).toEqual({
      baseMissing: false,
      runFaces: [],
      faces: [],
    });
  });

  it("flags a missing base face and missing styled-range faces once each", () => {
    const summary = findMissingFonts(
      "Missing Base",
      [
        { start: 0, end: 3, font: "Inter", bold: true },
        { start: 3, end: 6, font: "Gone", italic: true },
        { start: 6, end: 9, font: "gone" },
        { start: 9, end: 12, font: "Missing Base" },
      ],
      ["Inter", "Fraunces"]
    );
    expect(summary.baseMissing).toBe(true);
    expect(summary.runFaces).toEqual(["Gone"]);
    expect(summary.faces).toEqual(["Missing Base", "Gone"]);
  });

  it("substitutes only the missing face and preserves offsets, attrs, Unicode", () => {
    const text = "hi 🌤 sea";
    const runs = [
      { start: 0, end: 5, font: "Gone", bold: true, colorHex: "#cc3300" },
      { start: 5, end: 8, font: "Inter", italic: true },
    ];
    const next = substituteFontFace("Gone", runs, "Gone", "Inter");
    expect(next.font).toBe("Inter");
    expect(next.styleRuns).toEqual([
      { start: 0, end: 5, font: "Inter", bold: true, colorHex: "#cc3300" },
      { start: 5, end: 8, font: "Inter", italic: true },
    ]);
    expect(Array.from(text).length).toBe(8);
    expect(next.styleRuns[1]).toEqual(runs[1]);
    expect(substituteFontFace("Inter", runs, "Gone", "")).toEqual({
      font: "Inter",
      styleRuns: runs,
    });
  });
});

describe("typePresets paragraph/headline presets", () => {
  it("resolves leading/tracking relative to font size", () => {
    const body = TYPE_PRESETS.find((p) => p.id === "paragraph-comfortable")!;
    const display = TYPE_PRESETS.find((p) => p.id === "headline-display")!;
    expect(resolveTypePreset(body, 100)).toEqual({
      lineSpacing: 35,
      letterSpacing: 0,
      justify: "left",
    });
    expect(resolveTypePreset(display, 100)).toEqual({
      lineSpacing: 2,
      letterSpacing: -1.5,
      justify: "center",
    });
    expect(TYPE_PRESETS.some((p) => p.kind === "paragraph")).toBe(true);
    expect(TYPE_PRESETS.some((p) => p.kind === "headline")).toBe(true);
  });

  it("summarizes resulting values and before→after changes", () => {
    const before = { lineSpacing: 0, letterSpacing: 0, justify: "left" as const };
    const after = resolveTypePreset(TYPE_PRESETS[0], 48);
    expect(summarizeTypePreset(after)).toBe("Leading +17px · Tracking +0px · Align left");
    expect(describeTypePresetChange(before, after)).toBe(
      "Leading +0px→+17px · Tracking +0px→+0px · Align left→left"
    );
  });
});
