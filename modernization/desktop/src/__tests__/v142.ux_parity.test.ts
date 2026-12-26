/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import controllerSrc from "../canvas/TileCanvasController.ts?raw";
import appSrc from "./studioSource";
import workspacePopoverSrc from "../components/WorkspacePopover.tsx?raw";
import blendModePickerSrc from "../components/BlendModePicker.tsx?raw";
import textInspectorSrc from "../components/TextInspector.tsx?raw";
import {
  resolveCanvasCursor,
  resolveEffectiveSelectionOp,
  resolveEffectiveZoomMode,
} from "../canvas/cursors";
import { matchLetterShortcut } from "../canvas/shortcuts";
import { computeHarmonies } from "../utils/colorMath";
import { BLEND_MODES, SUPPORTED_FILTER_OP_SET } from "../protocol";

describe("v1.4.2 Photoshop/GIMP UX Parity & Windows GPU Blink Regressions", () => {
  it("resolveEffectiveSelectionOp preserves Shift/Option geometry when no selection exists", () => {
    expect(resolveEffectiveSelectionOp("replace", true, false, false)).toBe("replace");
    expect(resolveEffectiveSelectionOp("replace", false, true, false)).toBe("replace");
    expect(resolveEffectiveSelectionOp("replace", true, true, false)).toBe("replace");

    expect(resolveEffectiveSelectionOp("replace", true, false, true)).toBe("add");
    expect(resolveEffectiveSelectionOp("replace", false, true, true)).toBe("subtract");
    expect(resolveEffectiveSelectionOp("replace", true, true, true)).toBe("intersect");
    // Explicit base mode still works even with no selection
    expect(resolveEffectiveSelectionOp("add", false, false, false)).toBe("add");
  });

  it("resolveEffectiveZoomMode toggles cleanly on Alt", () => {
    expect(resolveEffectiveZoomMode("in", false)).toBe("in");
    expect(resolveEffectiveZoomMode("in", true)).toBe("out");
    expect(resolveEffectiveZoomMode("out", true)).toBe("in");
  });

  it("matchLetterShortcut respects AZERTY/QWERTZ layouts while falling back on Alt/Option dead keys", () => {
    // AZERTY: pressing physical KeyQ produces 'a' without Alt -> must match 'a', NOT 'q'
    expect(
      matchLetterShortcut({ key: "a", code: "KeyQ", altKey: false }, "a")
    ).toBe(true);
    expect(
      matchLetterShortcut({ key: "a", code: "KeyQ", altKey: false }, "q")
    ).toBe(false);

    // macOS Option+G produces © (non-ASCII) with KeyG -> must match 'g'
    expect(
      matchLetterShortcut({ key: "©", code: "KeyG", altKey: true }, "g")
    ).toBe(true);
    // Dead key on macOS Option+E
    expect(
      matchLetterShortcut({ key: "Dead", code: "KeyE", altKey: true }, "e")
    ).toBe(true);
  });

  it("resolveCanvasCursor covers rotated handles, blocked paint, CapsLock, Eyedropper tip, and loop close", () => {
    const base = {
      selectionMode: "replace" as const,
      zoomMode: "in" as const,
      shiftHeld: false,
      altHeld: false,
      spaceHeld: false,
      isPanning: false,
      isScrubbingZoom: false,
    };

    // Blocked layer paint returns not-allowed
    expect(
      resolveCanvasCursor({ ...base, tool: "brush", paintBlocked: true })
    ).toBe("not-allowed");

    // Caps Lock precision crosshair on brush
    expect(
      resolveCanvasCursor({ ...base, tool: "brush", capsLockPrecision: true })
    ).toContain("data:image/svg+xml");

    // Canvas brush reticle hides native cursor when overlay renders precision ring
    expect(
      resolveCanvasCursor({ ...base, tool: "brush", useCanvasBrushReticle: true })
    ).toBe("none");

    // Eyedropper hotspot is at tip (4, 20), not center
    const eyeCur = resolveCanvasCursor({ ...base, tool: "eyedropper" });
    expect(eyeCur).toContain("4 20");

    // Rotated 90deg East resize handle becomes ns-resize
    expect(
      resolveCanvasCursor({
        ...base,
        tool: "move",
        overTransformHandle: "e",
        viewRotationDeg: 90,
      })
    ).toBe("ns-resize");

    // Mirrored NW resize handle becomes nesw-resize
    expect(
      resolveCanvasCursor({
        ...base,
        tool: "move",
        overTransformHandle: "nw",
        viewMirroredX: true,
      })
    ).toBe("nesw-resize");

    // Pen & Poly-lasso close-loop indicators
    expect(
      resolveCanvasCursor({ ...base, tool: "pen", closeLoopReady: true })
    ).toContain("data:image/svg+xml");
    expect(
      resolveCanvasCursor({ ...base, tool: "poly-lasso", closeLoopReady: true })
    ).toContain("data:image/svg+xml");
  });

  it("computeHarmonies analogous puts primary hue at index 0 and keeps -30/+30 secondary angles", () => {
    const res = computeHarmonies(120, 0.8, 0.9, "analogous");
    expect(res.wheelAngles).toEqual([120, 90, 150]);
    expect(res.swatches).toHaveLength(3);
  });

  it("exposes full Photoshop/GIMP blend mode and live filter op parity", () => {
    const nicks = new Set(BLEND_MODES.map((b) => b.nick));
    expect(nicks.size).toBeGreaterThanOrEqual(27);
    for (const required of [
      "pass-through",
      "normal",
      "dissolve",
      "multiply",
      "linear-burn",
      "screen",
      "dodge",
      "overlay",
      "softlight",
      "hardlight",
      "vivid-light",
      "difference",
      "exclusion",
      "hsv-hue",
      "hsl-color",
      "luminance",
    ]) {
      expect(nicks.has(required)).toBe(true);
    }
    expect(SUPPORTED_FILTER_OP_SET.size).toBe(27);
    expect(SUPPORTED_FILTER_OP_SET.has("gimp:levels")).toBe(true);
    expect(SUPPORTED_FILTER_OP_SET.has("gegl:bloom")).toBe(true);
    expect(SUPPORTED_FILTER_OP_SET.has("gegl:focus-blur")).toBe(true);
    expect(SUPPORTED_FILTER_OP_SET.has("gimp:curves")).toBe(true);
  });

  it("prevents Windows 10 / RTX 5060 D3D11 WebGL2 viewport black-blinking regressions", () => {
    expect(controllerSrc).toContain("desynchronized: false");
    expect(controllerSrc).toContain("preserveDrawingBuffer: true");
    expect(controllerSrc).toContain("webglcontextlost");
    expect(controllerSrc).toContain("webglcontextrestored");

    expect(appSrc).toContain("dataset.reducedGlass");
    expect(workspacePopoverSrc).toContain("GPU Safe Mode");
    expect(workspacePopoverSrc).toContain("reducedGlass");
  });

  it("portals fixed dropdowns out of backdrop-filter inspector islands to prevent viewport offset bugs", () => {
    expect(blendModePickerSrc).toContain("createPortal");
    expect(blendModePickerSrc).toContain("document.body");
    expect(textInspectorSrc).toContain("createPortal");
    expect(textInspectorSrc).toContain("document.body");
  });
});
