/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { computeWheelZoomTarget, isDiscreteMouseWheelDetent } from "../canvas/zoomMath";
import studioSliderSrc from "../components/StudioSlider.tsx?raw";
import meshWarpSrc from "../components/MeshWarpDialog.tsx?raw";
import nodeGraphSrc from "../components/NodeGraphDialog.tsx?raw";
import depthStudioSrc from "../components/DepthStudioDialog.tsx?raw";
import effectsInspectorSrc from "../components/EffectsInspector.tsx?raw";
import mcpStudioSrc from "../components/McpStudioDialog.tsx?raw";
import colorWheelsSrc from "../components/ColorWheelsAndPresetsDialog.tsx?raw";
import channelsStudioSrc from "../components/ChannelsStudioDialog.tsx?raw";
import exportRecipesSrc from "../components/ExportRecipesDialog.tsx?raw";
import exportDialogSrc from "../components/ExportDialog.tsx?raw";
import lutPopoverSrc from "../components/LutAndRangePopover.tsx?raw";
import aiCopilotSrc from "../components/AiCopilotDialog.tsx?raw";
import tccSrc from "../canvas/TileCanvasController.ts?raw";
import appSrc from "../App.tsx?raw";
import { openPsdLayers } from "../utils/documentEdits";
import type { DocumentSnapshot, ImportedPsdLayer } from "../protocol";

describe("v1.4.7 Fable Adversarial Review Wave 1 Regressions", () => {
  it("B1: StudioSlider unmount cleanup uses onEndRef with [] deps so dragging never commits early", () => {
    expect(studioSliderSrc).toContain("const onEndRef = useRef(onEnd);");
    expect(studioSliderSrc).toContain("onEndRef.current?.(latestValRef.current);");
    expect(studioSliderSrc).toMatch(/onEndRef\.current\?\.\(latestValRef\.current\);\s*\}\s*\};\s*\},\s*\[\]\);/);
  });

  it("zoomMath: macOS Cmd/Alt + trackpad swipes stay smooth instead of jumping to zoom limits", () => {
    const swipes = [
      { deltaX: 0, deltaY: -52, deltaMode: 0, ctrlKey: false, metaKey: true, altKey: false },
      { deltaX: 0, deltaY: -78, deltaMode: 0, ctrlKey: false, metaKey: false, altKey: true },
      { deltaX: 0, deltaY: -114.5, deltaMode: 0, ctrlKey: false, metaKey: true, altKey: false },
      { deltaX: 0.5, deltaY: -120, deltaMode: 0, ctrlKey: false, metaKey: true, altKey: false },
    ];
    for (const ev of swipes) {
      expect(isDiscreteMouseWheelDetent(ev)).toBe(false);
      const next = computeWheelZoomTarget(1.0, ev);
      expect(next).toBeGreaterThan(1.0);
      expect(next).toBeLessThan(1.15);
    }

    // Standard Windows/Linux notched mouse detents still snap cleanly to canonical stops
    expect(
      isDiscreteMouseWheelDetent({
        deltaX: 0,
        deltaY: -100,
        deltaMode: 0,
        ctrlKey: true,
        metaKey: false,
        altKey: false,
      })
    ).toBe(true);
    expect(
      isDiscreteMouseWheelDetent({
        deltaX: 0,
        deltaY: -120,
        deltaMode: 0,
        ctrlKey: true,
        metaKey: false,
        altKey: false,
      })
    ).toBe(true);
  });

  it("H12: MeshWarpDialog disables WebGL blending during commit bake so straight RGBA alpha is never squared", () => {
    expect(meshWarpSrc).toContain("gl.disable(gl.BLEND)");
    expect(meshWarpSrc).toContain("drawCachedWarp(ctx, src.w, src.h, mode, corners, mesh, false)");
  });

  it("H16: NodeGraphDialog uses filter.previewBegin + filter.commitLive(previewId) and checks failures", () => {
    expect(nodeGraphSrc).toContain('"filter.previewBegin"');
    expect(nodeGraphSrc).toContain("arguments: { previewId: beg.data.previewId }");
    expect(nodeGraphSrc).toContain("if (!env.ok)");
    expect(nodeGraphSrc).toContain("if (res.staleConflict)");
  });

  it("H20: DepthStudioDialog disposes GPU textures cleanly and aligns preview/commit texel scale", () => {
    expect(depthStudioSrc).toContain("gl.deleteTexture(");
    expect(depthStudioSrc).toContain("disposeDepthGl(");
    expect(depthStudioSrc).toContain("1 / Math.max(1, srcImg.width)");
  });

  it("H21 & H22: EffectsInspector breaks histogram loop and preserves tuned params across Hold Compare", () => {
    expect(effectsInspectorSrc).toContain("const onRefreshHistogramRef = useRef(onRefreshHistogram);");
    expect(effectsInspectorSrc).toContain("const savedComparePropsRef = useRef<FilterProperties | null>(null);");
    expect(effectsInspectorSrc).toContain("const comparingRef = useRef(false);");
  });

  it("H10, H24 & B2 UI guards: ExportDialog catches/gates platform formats, LutPopover locks groups to new layer", () => {
    expect(exportDialogSrc).toContain("const supportsSips = platformCaps ? platformCaps.hasSips : true;");
    expect(exportDialogSrc).toContain("Confirm Overwrite Source?");
    expect(exportDialogSrc).toContain("if (ok !== false) onClose();");
    expect(lutPopoverSrc).toContain("activeLayerIsGroup");
    expect(lutPopoverSrc).toContain("asNewLayer: activeLayerIsGroup ? true : asNewLayer");
  });

  it("Wave 1 dialog mediums: MCP Quick Connect no auto-exec, ColorWheels stale clear, Channels non-inverted, ExportRecipes ext sync, Copilot Cmd+Enter guard", () => {
    expect(mcpStudioSrc).toContain('if (newest.transport === "stdio")');
    expect(mcpStudioSrc).toContain("Review the command in Saved Servers and click Connect when ready.");
    expect(colorWheelsSrc).toContain("setRawImage(null);");
    expect(channelsStudioSrc).toContain("Math.round((1 - (1 - r - k) * inv) * 255)");
    expect(exportRecipesSrc).toContain('const nextExt = nextFmt === "jpeg" ? "jpg" : nextFmt === "tiff" ? "tif" : nextFmt;');
    expect(aiCopilotSrc).toContain("if (runningRef.current || running || e.repeat) return;");
  });

  it("H13, H14, H15 & canvas mediums in TileCanvasController", () => {
    expect(tccSrc).toContain("const MAX_CACHED_TILES = 384;");
    expect(tccSrc).toContain("private queuedStrokes:");
    expect(tccSrc).toContain("this.startQueuedStroke(queued);");
    expect(tccSrc).toContain("private movePickPromise:");
    expect(tccSrc).toContain("computeWrapStrokeOffset");
    expect(tccSrc).toContain("private zoomDownExplicitMode:");
    expect(tccSrc).toContain("function decimatePolygonPoints");
    expect(tccSrc).toContain("const withUprightAt =");
    expect(tccSrc).toContain("const c0 = this.docToCss(lb.x, lb.y);");
  });

  it("H4/H5/H6: Open applies pass-through and waits for children before masking the group", async () => {
    const group: ImportedPsdLayer = {
      kind: "group", id: "g", name: "Folder", pngPath: "", x: 0, y: 0, width: 4, height: 4,
      opacity: 1, visible: true, mode: "pass-through", clipped: false, maskPngPath: "/mask.png", maskDisabled: false,
    };
    const snapshot = { layers: [] } as unknown as DocumentSnapshot;
    const commands: string[] = [];
    const { banner } = await openPsdLayers(async (command, args) => {
      commands.push(command);
      if (command === "layer.setMode") expect(args.mode).toBe("pass-through");
      if (command === "mask.fromPng") {
        expect(args).toEqual({ layerId: "folder", path: "/mask.png", cropToLayer: true });
        return { ok: false, error: { message: "Group mask unavailable" } };
      }
      return { ok: true, data: { snapshot, layerId: command === "layer.create" ? "folder" : "pixel" } };
    }, snapshot, "/art.psd", {
      name: "Art", width: 4, height: 4, formatLabel: "PSD", kind: "psd-layers",
      layers: [group, { ...group, id: "p", parentId: "g", kind: "layer", mode: "normal",
        maskPngPath: undefined, pngPath: "/pixel.png" }],
    });
    expect(commands).toEqual(["layer.create", "layer.setMode", "layer.pastePng", "mask.fromPng", "document.finalizeImport"]);
    expect(banner).toMatchObject({ severity: "warning", message: expect.stringContaining("Group mask unavailable") });
  });

  it("H1, H10, H19, H23 & lifecycle mediums in App.tsx", () => {
    // Only switchActiveTab and handleRestartWorker should call setActiveDocId directly
    const rawSetActiveMatches = appSrc.match(/\bsetActiveDocId\(/g) ?? [];
    expect(rawSetActiveMatches.length).toBeLessThanOrEqual(2);

    expect(appSrc).toContain("await openPsdLayers(");

    // H19 Variant Promote adopts LUT layerId
    expect(appSrc).toContain("if (env.data.layerId) {\n                curLayerId = env.data.layerId;");

    // H23 serialized visibility queue
    expect(appSrc).toContain("visibilityQueueRef");

    // Autosave interaction guard, forceDiscard recovery cleanup, Escape editable guard, Inline AI single-layer delete
    expect(appSrc).toContain("hasActivePaintInteraction()");
    expect(appSrc).toContain("if (guard?.forceDiscard || guard?.reverting)");
    expect(appSrc).toContain("await discardTabCheckpoint(targetTab, true)");
    expect(appSrc).toContain("onDiscardLayer={(id) => handleDeleteLayer(id, true)}");
    expect(appSrc).toContain("exportRecordKey(");
    expect(appSrc).toContain("tempZoomUsedRef");
    expect(appSrc).toContain("drainBlendModeHoverQueue");
  });
});
