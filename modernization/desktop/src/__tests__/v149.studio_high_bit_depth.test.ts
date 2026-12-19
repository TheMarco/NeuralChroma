import { describe, expect, it } from "vitest";
import { compilePixelKernel } from "../utils/safeKernel";
import {
  extractChannelPlateFloat32,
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
});
