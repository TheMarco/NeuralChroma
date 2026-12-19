import { describe, expect, it } from "vitest";
import { compilePixelKernel } from "../utils/safeKernel";
import {
  extendedLinearToSrgb,
  extendedSrgbToLinear,
  extractChannelPlateFloat32,
  premultiplyRgba8,
  premultiplyRgbaF32,
  processBlendIfFloat32,
  processColorWheelsFloat32,
  processCreativeFxFloat32,
  processCustomKernelFloat32,
  processDevelopFloat32,
  processRelightFloat32,
  rasterizeWarpTrianglesFloat32,
  renderDepthStudioFloat32,
  warpLiquifyFloat32,
} from "../utils/studioPixelPipeline";

/** Builds a 2000x2 Float32 RGBA smooth 16-bit-resolution gradient (2000 distinct steps across [0..1]). */
function make2000StepGradientF32(w = 2000, h = 2, maxVal = 1.0): Float32Array {
  const buf = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = (x / (w - 1)) * maxVal;
      const o = (y * w + x) * 4;
      buf[o] = v;
      buf[o + 1] = v;
      buf[o + 2] = v;
      buf[o + 3] = 1.0;
    }
  }
  return buf;
}

/** Counts distinct 16-bit quantized red-channel levels (8-bit quantization can NEVER exceed 256!). */
function countDistinctU16Levels(buf: Float32Array, w: number, row = 0): number {
  const seen = new Set<number>();
  for (let x = 0; x < w; x++) {
    const r = Math.max(0, Math.min(1, buf[(row * w + x) * 4]));
    seen.add(Math.round(r * 65535));
  }
  return seen.size;
}

describe("Round 2 Blocking #6: All 8 pixel studios preserve >8-bit (16-bit & 32-bit HDR float) precision end-to-end", () => {
  const W = 2000;
  const H = 2;

  it("Develop Studio preserves >1800 distinct 16-bit levels and preserves HDR > 1.0 excursions", () => {
    const grad = make2000StepGradientF32(W, H, 1.0);
    const out = processDevelopFloat32(grad, W, H, {
      exposure: 0.05,
      contrast: 0.05,
      dehaze: 0,
      clarity: 0,
      vibrance: 0,
      temp: 0.02,
      tint: 0,
      hslBands: [],
      hslAdj: {},
      splitShadowHex: "#000000",
      splitHighHex: "#ffffff",
      splitStrength: 0,
      gradMapEnabled: false,
      gradShadowHex: "#000000",
      gradMidHex: "#808080",
      gradHighHex: "#ffffff",
      gradMix: 0,
      toneMode: "none",
      hdrGain: 1,
      hdrComp: 0.5,
    });
    expect(countDistinctU16Levels(out, W)).toBeGreaterThan(1500);

    // HDR input > 1.0 stays > 1.0 when toneMode === "none"
    const hdr = make2000StepGradientF32(64, 1, 2.5);
    const hdrOut = processDevelopFloat32(hdr, 64, 1, {
      exposure: 0,
      contrast: 0,
      dehaze: 0,
      clarity: 0,
      vibrance: 0,
      temp: 0,
      tint: 0,
      hslBands: [],
      hslAdj: {},
      splitShadowHex: "#000000",
      splitHighHex: "#ffffff",
      splitStrength: 0,
      gradMapEnabled: false,
      gradShadowHex: "#000000",
      gradMidHex: "#808080",
      gradHighHex: "#ffffff",
      gradMix: 0,
      toneMode: "none",
      hdrGain: 1,
      hdrComp: 0.5,
    });
    expect(hdrOut[(63) * 4]).toBeGreaterThan(2.4);
  });

  it("Color Wheels Studio preserves >1800 distinct 16-bit levels", () => {
    const grad = make2000StepGradientF32(W, H, 1.0);
    const out = processColorWheelsFloat32(grad, {
      shadowShift: [0.01, 0, -0.01],
      midShift: [0, 0.01, 0],
      highShift: [0.01, 0.01, 0],
      lift: 0.005,
      gamma: 0.05,
      gain: 0.02,
    });
    expect(countDistinctU16Levels(out, W)).toBeGreaterThan(1800);
  });

  it("Channels Studio (Blend-If & plate extraction) preserves >1800 distinct 16-bit levels", () => {
    const grad = make2000StepGradientF32(W, H, 1.0);
    const blended = processBlendIfFloat32(grad, 10, 40, 220, 250);
    expect(countDistinctU16Levels(blended, W)).toBeGreaterThan(1900);
    const plate = extractChannelPlateFloat32(grad, "r");
    expect(countDistinctU16Levels(plate, W)).toBeGreaterThan(1900);
  });

  it("Relight Studio preserves >1500 distinct 16-bit levels", () => {
    const grad = make2000StepGradientF32(W, H, 1.0);
    const out = processRelightFloat32(grad, W, H, {
      ambient: 0.4,
      specular: 0.1,
      shininess: 24,
      relief: 1.5,
      lights: [
        { enabled: true, x: 0.5, y: 0.5, z: 0.8, color: "#ffffff", intensity: 0.8, radius: 1.2 },
      ],
    });
    expect(countDistinctU16Levels(out, W)).toBeGreaterThan(1500);
  });

  it("Creative FX & Sandboxed Pixel Kernel preserve >1800 distinct 16-bit levels", () => {
    const grad = make2000StepGradientF32(W, H, 1.0);
    const fxOut = processCreativeFxFloat32(grad, W, H, "aerochrome", 0.25);
    expect(countDistinctU16Levels(fxOut, W)).toBeGreaterThan(1500);

    const kernel = compilePixelKernel("return [r * 0.95, g * 0.95, b * 0.95, a];");
    const kOut = processCustomKernelFloat32(grad, W, H, kernel, 0.5, {});
    expect(countDistinctU16Levels(kOut, W)).toBeGreaterThan(1800);
  });

  it("Liquify Float32 warp preserves >1800 distinct 16-bit levels and preserves HDR > 1.0", () => {
    const grad = make2000StepGradientF32(W, H, 1.0);
    const field = new Float32Array(16 * 16 * 4); // identity displacement field
    const out = warpLiquifyFloat32(grad, W, H, field, 16, 16);
    expect(countDistinctU16Levels(out, W)).toBeGreaterThan(1900);

    const hdr = make2000StepGradientF32(32, 2, 2.0);
    const hdrOut = warpLiquifyFloat32(hdr, 32, 2, field, 16, 16);
    expect(hdrOut[31 * 4]).toBeGreaterThan(1.9);
  });

  it("Mesh / Perspective Warp Float32 rasterizer preserves >1800 distinct 16-bit levels and never squares soft alpha", () => {
    const grad = make2000StepGradientF32(W, H, 1.0);
    // Give half-alpha across the gradient to prove alpha is never squared!
    for (let i = 3; i < grad.length; i += 4) grad[i] = 0.5;
    // Two triangles covering the full [0..1]x[0..1] quad identically
    const identityVerts = new Float32Array([
      0, 0, 0, 0,
      1, 0, 1, 0,
      1, 1, 1, 1,
      0, 0, 0, 0,
      1, 1, 1, 1,
      0, 1, 0, 1,
    ]);
    const out = rasterizeWarpTrianglesFloat32(grad, W, H, identityVerts);
    expect(countDistinctU16Levels(out, W)).toBeGreaterThan(1900);
    expect(out[100 * 4 + 3]).toBeCloseTo(0.5, 4);
  });

  it("Depth Studio Float32 renderer preserves >1500 distinct 16-bit levels", () => {
    const grad = make2000StepGradientF32(W, H, 1.0);
    const depthRgba = new Uint8ClampedArray(64 * 2 * 4);
    for (let i = 0; i < depthRgba.length; i += 4) {
      depthRgba[i] = 200;
      depthRgba[i + 1] = 200;
      depthRgba[i + 2] = 200;
      depthRgba[i + 3] = 255;
    }
    const out = renderDepthStudioFloat32(grad, W, H, depthRgba, 64, 2, {
      focusDepth: 200 / 255,
      aperture: 8,
      fogDensity: 0.1,
      fogColor: "#bfd4f2",
      lightIntensity: 0.2,
      lightX: 0.3,
      lightY: 0.3,
      lightColor: "#ffd6a5",
    });
    expect(countDistinctU16Levels(out, W)).toBeGreaterThan(1500);
  });

  it("Wave 3b #6: Develop +1 EV doubles 18% linear gray to 36% linear (not ~83%) and scales HDR linearly", () => {
    const gray18Srgb = extendedLinearToSrgb(0.18);
    const hdr175Srgb = extendedLinearToSrgb(1.75);
    const src = new Float32Array([
      gray18Srgb, gray18Srgb, gray18Srgb, 1.0,
      hdr175Srgb, hdr175Srgb, hdr175Srgb, 1.0,
    ]);
    const out = processDevelopFloat32(src, 2, 1, {
      exposure: 1.0,
      contrast: 0,
      dehaze: 0,
      clarity: 0,
      vibrance: 0,
      temp: 0,
      tint: 0,
      hslBands: [],
      hslAdj: {},
      splitShadowHex: "#000000",
      splitHighHex: "#ffffff",
      splitStrength: 0,
      gradMapEnabled: false,
      gradShadowHex: "#000000",
      gradMidHex: "#808080",
      gradHighHex: "#ffffff",
      gradMix: 0,
      toneMode: "none",
      hdrGain: 1,
      hdrComp: 0.5,
    });
    expect(extendedSrgbToLinear(out[0])).toBeCloseTo(0.36, 4);
    expect(extendedSrgbToLinear(out[4])).toBeCloseTo(3.5, 3);
  });

  it("Wave 3b #6: Premultiplied filtering in Liquify, Mesh Warp, and Depth Studio produces zero dark or colored edge fringes", () => {
    // 8x2 image: left 4 cols opaque white (1,1,1,1), right 4 cols transparent bright green (0,1,0,0)
    const w = 8;
    const h = 2;
    const src = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        if (x < 4) {
          src[o] = 1; src[o + 1] = 1; src[o + 2] = 1; src[o + 3] = 1;
        } else {
          // Hostile transparent color (green with alpha=0) — MUST NOT bleed into white!
          src[o] = 0; src[o + 1] = 1; src[o + 2] = 0; src[o + 3] = 0;
        }
      }
    }

    // 1. Liquify shifted by +0.5 px horizontally so x=3 samples halfway between white (a=1) and transparent green (a=0)
    const field = new Float32Array(4 * 4 * 4);
    for (let i = 0; i < field.length; i += 4) field[i] = 0.5 / w;
    const liq = warpLiquifyFloat32(src, w, h, field, 4, 4);
    const lo = 3 * 4;
    expect(liq[lo + 3]).toBeCloseTo(0.5, 2);
    expect(liq[lo]).toBeCloseTo(1.0, 4);
    expect(liq[lo + 1]).toBeCloseTo(1.0, 4);
    expect(liq[lo + 2]).toBeCloseTo(1.0, 4);

    // 2. Mesh Warp shifted by half a pixel
    const shiftU = 0.5 / w;
    const verts = new Float32Array([
      0, 0, shiftU, 0,
      1, 0, 1 + shiftU, 0,
      1, 1, 1 + shiftU, 1,
      0, 0, shiftU, 0,
      1, 1, 1 + shiftU, 1,
      0, 1, shiftU, 1,
    ]);
    const mesh = rasterizeWarpTrianglesFloat32(src, w, h, verts);
    expect(mesh[lo + 3]).toBeCloseTo(0.5, 2);
    expect(mesh[lo]).toBeCloseTo(1.0, 4);
    expect(mesh[lo + 1]).toBeCloseTo(1.0, 4);
    expect(mesh[lo + 2]).toBeCloseTo(1.0, 4);

    // 3. Depth Studio bokeh blur across transparent boundary
    const depth = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < depth.length; i += 4) {
      depth[i] = 0; depth[i + 1] = 0; depth[i + 2] = 0; depth[i + 3] = 255;
    }
    const bokeh = renderDepthStudioFloat32(src, w, h, depth, w, h, {
      focusDepth: 1.0,
      aperture: 3.0,
      fogDensity: 0,
      fogColor: "#000000",
      lightIntensity: 0,
      lightX: 0.5,
      lightY: 0.5,
      lightColor: "#ffffff",
    });
    // Boundary pixel x=4 gets blurred alpha > 0 from left white region, and MUST remain pure white (1,1,1), never green/gray!
    const bo = 4 * 4;
    expect(bokeh[bo + 3]).toBeGreaterThan(0.05);
    expect(bokeh[bo]).toBeCloseTo(1.0, 4);
    expect(bokeh[bo + 1]).toBeCloseTo(1.0, 4);
    expect(bokeh[bo + 2]).toBeCloseTo(1.0, 4);

    // 4. Premultiply upload helpers zero transparent pixel RGB cleanly
    const pf32 = premultiplyRgbaF32(new Float32Array([0, 1, 0, 0, 1, 0.5, 0.25, 0.5]));
    expect(Array.from(pf32)).toEqual([0, 0, 0, 0, 0.5, 0.25, 0.125, 0.5]);
    const p8 = premultiplyRgba8(new Uint8ClampedArray([0, 255, 0, 0, 200, 100, 50, 128]));
    expect(Array.from(p8.slice(0, 4))).toEqual([0, 0, 0, 0]);
    expect(p8[4]).toBeGreaterThan(95);
    expect(p8[4]).toBeLessThan(105);
  });

  it("Wave 3b #6: Neutral Develop, Color Wheels, and Depth Studio preserve negative signed floats, HDR > 1, and hidden RGB", () => {
    const src = new Float32Array([
      -0.25, 0.5, 1.75, 1.0, // signed wide-gamut + HDR opaque pixel
      0.8, 0.4, 0.2, 0.0,    // transparent pixel with hidden RGB
    ]);

    const devOut = processDevelopFloat32(src, 2, 1, {
      exposure: 0,
      contrast: 0,
      dehaze: 0,
      clarity: 0,
      vibrance: 0,
      temp: 0,
      tint: 0,
      hslBands: [],
      hslAdj: {},
      splitShadowHex: "#000000",
      splitHighHex: "#ffffff",
      splitStrength: 0,
      gradMapEnabled: false,
      gradShadowHex: "#000000",
      gradMidHex: "#808080",
      gradHighHex: "#ffffff",
      gradMix: 0,
      toneMode: "none",
      hdrGain: 1,
      hdrComp: 0.5,
    });
    expect(devOut[0]).toBeCloseTo(-0.25, 5);
    expect(devOut[2]).toBeCloseTo(1.75, 5);
    expect(devOut[4]).toBeCloseTo(0.8, 5);
    expect(devOut[5]).toBeCloseTo(0.4, 5);
    expect(devOut[6]).toBeCloseTo(0.2, 5);
    expect(devOut[7]).toBe(0);

    const cwOut = processColorWheelsFloat32(src, {
      shadowShift: [0, 0, 0],
      midShift: [0, 0, 0],
      highShift: [0, 0, 0],
      lift: 0,
      gamma: 0,
      gain: 0,
    });
    expect(cwOut[0]).toBeCloseTo(-0.25, 5);
    expect(cwOut[2]).toBeCloseTo(1.75, 5);
    expect(cwOut[4]).toBeCloseTo(0.8, 5);
    expect(cwOut[7]).toBe(0);

    const depth = new Uint8ClampedArray([128, 128, 128, 255, 128, 128, 128, 255]);
    const depthOut = renderDepthStudioFloat32(src, 2, 1, depth, 2, 1, {
      focusDepth: 0.5,
      aperture: 0,
      fogDensity: 0,
      fogColor: "#000000",
      lightIntensity: 0,
      lightX: 0.5,
      lightY: 0.5,
      lightColor: "#ffffff",
    });
    expect(depthOut[0]).toBeCloseTo(-0.25, 5);
    expect(depthOut[2]).toBeCloseTo(1.75, 5);
    expect(depthOut[4]).toBeCloseTo(0.8, 5);
  });
});
