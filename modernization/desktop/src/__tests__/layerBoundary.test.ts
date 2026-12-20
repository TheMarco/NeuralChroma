import { afterEach, expect, it, vi } from "vitest";
import { TileCanvasController } from "../canvas/TileCanvasController";
import { DEFAULT_PREFS } from "../protocol";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("paints the optional boundary separately from the Move transform and handles", () => {
  // Exercise the real constructor and overlay without requiring WebGL or a DOM.
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  const proto = TileCanvasController.prototype as unknown as Record<string, () => unknown>;
  vi.spyOn(proto, "initWebGLResources").mockReturnValue({});
  for (const method of ["handleResize", "bindEvents", "scheduleDraw"]) {
    vi.spyOn(proto, method).mockImplementation(() => {});
  }
  const layerStyles: string[] = [];
  const ctx = {
    strokeStyle: "",
    save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), clearRect: vi.fn(),
    beginPath: vi.fn(), roundRect: vi.fn(), fill: vi.fn(), stroke: vi.fn(), setLineDash: vi.fn(),
    strokeRect(x: number, y: number, w: number, h: number) {
      if (x === 10.5 && y === 20.5 && w === 80 && h === 60) layerStyles.push(this.strokeStyle);
    },
  };
  const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
  const ctrl = new TileCanvasController(canvas, canvas, canvas, {} as ConstructorParameters<typeof TileCanvasController>[3]);
  Object.assign(ctrl, { doc: { width: 200, height: 150 }, tool: "brush" });
  ctrl.setActiveLayerMeta("patch", { x: 10, y: 20, width: 80, height: 60 }, true);
  const draw = () => ctrl["drawOverlay"]();
  expect(DEFAULT_PREFS.showLayerBoundary).toBe(false);
  expect(ctrl["showLayerBoundary"]).toBe(false);
  draw();
  expect(layerStyles).toEqual([]);
  ctrl.setShowLayerBoundary(true);
  draw();
  expect(layerStyles).toEqual(["rgba(245, 185, 72, 0.45)"]);
  expect(ctx.setLineDash).toHaveBeenCalledWith([6, 4]);
  expect(ctx.roundRect).not.toHaveBeenCalled();
  for (const enabled of [false, true]) {
    ctrl.setShowLayerBoundary(enabled);
    ctrl["tool"] = "move";
    ctx.roundRect.mockClear();
    ctx.setLineDash.mockClear();
    draw();
    expect(layerStyles.at(-1)).toBe("rgba(94, 163, 255, 0.88)");
    expect(ctx.roundRect).toHaveBeenCalledTimes(8);
    expect(ctx.setLineDash).not.toHaveBeenCalledWith([6, 4]);
  }
  ctrl["tool"] = "brush";
  ctrl.setShowLayerBoundary(false);
  ctrl["isResizingLayer"] = true;
  draw();
  expect(layerStyles.at(-1)).toBe("#5EA3FF");
});
