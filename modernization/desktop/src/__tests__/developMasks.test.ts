import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_LOCAL_MASKS,
  applyLocalMasksFloat32,
  createLocalMask,
  deleteLocalMaskPreset,
  loadLocalMaskPresets,
  localMaskWeight,
  sanitizeLocalMask,
  saveLocalMaskPreset,
  validateLocalMasks,
  type LocalMask,
} from "../utils/developMasks";

function memStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
  };
}

function solidF32(w: number, h: number, r: number, g: number, b: number, a = 1): Float32Array {
  const buf = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = a;
  }
  return buf;
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memStorage());
});

describe("developMasks validation", () => {
  it("rejects stacks larger than the maximum", () => {
    const masks = Array.from({ length: MAX_LOCAL_MASKS + 1 }, (_, i) =>
      createLocalMask("radial", i)
    );
    expect(validateLocalMasks(masks).length).toBeGreaterThan(0);
  });

  it("rejects unknown kinds and out-of-range fields", () => {
    const bad = {
      ...createLocalMask("radial"),
      kind: "square",
      exposure: 99,
    } as unknown as LocalMask;
    const errs = validateLocalMasks([bad]);
    expect(errs.some((e) => e.includes("kind"))).toBe(true);
    expect(errs.some((e) => e.includes("exposure"))).toBe(true);
  });

  it("sanitize clamps instead of failing", () => {
    const s = sanitizeLocalMask({ ...createLocalMask("radial"), exposure: 99, feather: -3 });
    expect(s.exposure).toBe(5);
    expect(s.feather).toBe(0);
  });
});

describe("developMasks geometry", () => {
  it("radial mask is full at center and empty far outside", () => {
    const m = { ...createLocalMask("radial"), x: 0.5, y: 0.5, width: 0.5, height: 0.5, feather: 0, invert: false };
    expect(localMaskWeight(m, 0.5, 0.5)).toBe(1);
    expect(localMaskWeight(m, 0.01, 0.01)).toBe(0);
  });

  it("invert flips the weight", () => {
    const base = { ...createLocalMask("radial"), x: 0.5, y: 0.5, width: 0.5, height: 0.5, feather: 0, invert: false };
    const inv = { ...base, invert: true };
    expect(localMaskWeight(inv, 0.5, 0.5)).toBe(0);
    expect(localMaskWeight(inv, 0.01, 0.01)).toBe(1);
  });

  it("graduated mask covers one side only", () => {
    const m = { ...createLocalMask("linear"), x: 0.5, y: 0.5, width: 0.2, feather: 0, rotation: 0, invert: false };
    expect(localMaskWeight(m, 0.1, 0.5)).toBe(1);
    expect(localMaskWeight(m, 0.9, 0.5)).toBe(0);
  });
});

describe("applyLocalMasksFloat32", () => {
  it("is identity with no masks and skips disabled masks", () => {
    const src = solidF32(4, 4, 0.25, 0.5, 0.75);
    expect(Array.from(applyLocalMasksFloat32(src, 4, 4, []))).toEqual(Array.from(src));
    const off = { ...createLocalMask("radial"), enabled: false, exposure: 2 };
    expect(Array.from(applyLocalMasksFloat32(src, 4, 4, [off]))).toEqual(Array.from(src));
  });

  it("applies +1 EV as a 2x multiply inside the mask", () => {
    const src = solidF32(8, 8, 0.25, 0.25, 0.25);
    const m = { ...createLocalMask("radial"), x: 0.5, y: 0.5, width: 2, height: 2, feather: 0, exposure: 1, saturation: 0, temperature: 0 };
    const out = applyLocalMasksFloat32(src, 8, 8, [m]);
    // Center pixel fully covered: 0.25 * 2 = 0.5.
    const c = ((4 * 8 + 4) * 4);
    expect(out[c]).toBeCloseTo(0.5, 5);
    expect(out[c + 3]).toBe(1);
  });

  it("preserves alpha and passes through transparent pixels", () => {
    const src = solidF32(4, 4, 0.4, 0.4, 0.4, 0.5);
    src[3] = 0; // first pixel transparent
    src[0] = 0.9;
    const m = { ...createLocalMask("radial"), x: 0.5, y: 0.5, width: 2, height: 2, feather: 0, exposure: 1 };
    const out = applyLocalMasksFloat32(src, 4, 4, [m]);
    expect(out[3]).toBe(0);
    expect(out[0]).toBe(src[0]);
    expect(out[7]).toBe(0.5);
  });

  it("keeps HDR values unclamped above 1.0", () => {
    const src = solidF32(4, 4, 2.0, 2.0, 2.0);
    const m = { ...createLocalMask("radial"), x: 0.5, y: 0.5, width: 2, height: 2, feather: 0, exposure: 1 };
    const out = applyLocalMasksFloat32(src, 4, 4, [m]);
    expect(out[0]).toBeGreaterThan(3.9);
  });

  it("saturation -1 collapses to luma", () => {
    const src = solidF32(4, 4, 0.8, 0.2, 0.2);
    const m = { ...createLocalMask("radial"), x: 0.5, y: 0.5, width: 2, height: 2, feather: 0, exposure: 0, saturation: -1, temperature: 0 };
    const out = applyLocalMasksFloat32(src, 4, 4, [m]);
    const lum = 0.2126 * 0.8 + 0.7152 * 0.2 + 0.0722 * 0.2;
    expect(out[0]).toBeCloseTo(lum, 5);
    expect(out[1]).toBeCloseTo(lum, 5);
    expect(out[2]).toBeCloseTo(lum, 5);
  });
});

describe("developMasks presets", () => {
  it("round-trips a named preset and validates input", () => {
    expect(saveLocalMaskPreset("   ", [createLocalMask("radial")]).ok).toBe(false);
    const good = saveLocalMaskPreset("Face", [createLocalMask("radial")]);
    expect(good.ok).toBe(true);
    expect(loadLocalMaskPresets().map((p) => p.name)).toContain("Face");
    expect(deleteLocalMaskPreset("face")).toHaveLength(0);
    expect(loadLocalMaskPresets()).toHaveLength(0);
  });

  it("refuses oversized stacks", () => {
    const many = Array.from({ length: MAX_LOCAL_MASKS + 1 }, (_, i) => createLocalMask("radial", i));
    expect(saveLocalMaskPreset("Too many", many).ok).toBe(false);
  });
});
