import { describe, expect, it, vi } from "vitest";
import { computeTileCacheLimit } from "../canvas/TileCanvasController";
import { uploadRgba32FTexture } from "../utils/studioPixelPipeline";
import { planNaturalLanguageEdits } from "../components/AiCopilotDialog";

describe("v1.5.0 Wave 7 Polish Behavioral Tests", () => {
  it("computeTileCacheLimit scales above 4K/5K visible tile count and stays bounded", () => {
    const standard = computeTileCacheLimit(1280, 800, 1);
    expect(standard).toBeGreaterThanOrEqual(384);

    // 4K display @ 2x DPR (7680x4320 effective) -> >= 2.5x visible tiles, capped at 2048
    const uhd = computeTileCacheLimit(3840, 2160, 2);
    expect(uhd).toBeGreaterThan(standard);
    expect(uhd).toBeLessThanOrEqual(2048);

    // 1440p @ 2x (5120x2880 effective): cols=ceil(5120/256)+4=24, rows=ceil(2880/256)+4=16 -> 384 visible -> *2.5 = 960
    const retina5k = computeTileCacheLimit(2560, 1440, 2);
    expect(retina5k).toBeGreaterThanOrEqual(900);
    expect(retina5k).toBeLessThanOrEqual(2048);
  });

  it("uploadRgba32FTexture uploads premultiplied float data in bounded 256-row strips without full-image copy", () => {
    const w = 4;
    const h = 300; // > 256 so we exercise multiple strips including a partial final strip (44 rows)
    const src = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        src[o] = 2.0; // HDR > 1.0 must survive premultiplication intact!
        src[o + 1] = 0.5;
        src[o + 2] = 0.25;
        src[o + 3] = 0.5;
      }
    }

    const uploadedRows: Array<{ y: number; rows: number; sampleR: number; sampleA: number }> = [];
    const texImage2D = vi.fn();
    const texSubImage2D = vi.fn(
      (
        _target: number,
        _level: number,
        _x: number,
        y: number,
        _w: number,
        rows: number,
        _fmt: number,
        _type: number,
        data: Float32Array
      ) => {
        uploadedRows.push({ y, rows, sampleR: data[0], sampleA: data[3] });
      }
    );
    const fakeGl = {
      TEXTURE_2D: 0x0de1,
      RGBA32F: 0x8814,
      RGBA: 0x1908,
      FLOAT: 0x1406,
      texImage2D,
      texSubImage2D,
    } as unknown as WebGL2RenderingContext;

    uploadRgba32FTexture(fakeGl, src, w, h, true);

    expect(texImage2D).toHaveBeenCalledTimes(1);
    expect(texImage2D.mock.calls[0][8]).toBeNull();
    expect(uploadedRows).toHaveLength(2);
    expect(uploadedRows[0]).toEqual({ y: 0, rows: 256, sampleR: 1.0, sampleA: 0.5 });
    expect(uploadedRows[1]).toEqual({ y: 256, rows: 44, sampleR: 1.0, sampleA: 0.5 });

    // Straight (non-premultiplied) path uploads directly with zero strip allocations
    texImage2D.mockClear();
    texSubImage2D.mockClear();
    uploadRgba32FTexture(fakeGl, src, w, h, false);
    expect(texImage2D).toHaveBeenCalledTimes(1);
    expect(texImage2D.mock.calls[0][8]).toBe(src);
    expect(texSubImage2D).not.toHaveBeenCalled();
  });

  it("planNaturalLanguageEdits generates structured multi-step offline plans cleanly", () => {
    const steps = planNaturalLanguageEdits("moody teal and orange, subtle film grain, crop 4:5");
    expect(steps.length).toBeGreaterThanOrEqual(2);
    expect(steps.some((s) => s.action.kind === "crop-aspect")).toBe(true);
  });
});
