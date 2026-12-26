/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { placementAttributes } from "../utils/documentEdits";
import { matchLetterShortcut } from "../canvas/shortcuts";
import { buildStrokeReplicas } from "../canvas/strokeReplicas";
import protocolSrc from "../protocol.ts?raw";
import depthStudioSrc from "../components/DepthStudioDialog.tsx?raw";
import updateDialogSrc from "../components/UpdateCheckDialog.tsx?raw";
import textInspectorSrc from "../components/TextInspector.tsx?raw";
import inlineAiSrc from "../components/InlineAiBar.tsx?raw";
import newDocSrc from "../components/NewDocumentDialog.tsx?raw";
import aiCopilotSrc from "../components/AiCopilotDialog.tsx?raw";
import textWarpSrc from "../components/TextWarpDialog.tsx?raw";
import vectorPathfinderSrc from "../components/VectorPathfinderDialog.tsx?raw";
import smartMockupSrc from "../components/SmartMockupDialog.tsx?raw";
import welcomeStudioSrc from "../components/WelcomeStudio.tsx?raw";
import mcpStudioSrc from "../components/McpStudioDialog.tsx?raw";
import automationSrc from "../components/AutomationDialog.tsx?raw";
import studioSliderSrc from "../components/StudioSlider.tsx?raw";
import showcaseBridgeSrc from "../utils/showcaseBridge.ts?raw";
import tccSrc from "../canvas/TileCanvasController.ts?raw";
import appSrc from "./studioSource";

describe("v1.4.8 Fable Adversarial Review Wave 2 Frontend Regressions", () => {
  it("H11: layerExportPngBytes, layerCommitRgbaBytes, and localDepthMapBytes use raw packed binary IPC (no JSON number[])", () => {
    expect(protocolSrc).toContain("function encodePackedBinary(");
    expect(protocolSrc).toContain('invoke("layer_commit_rgba_bytes", packed)');
    expect(protocolSrc).not.toContain("Array.from(params.rgba)");
    expect(protocolSrc).toContain('invoke<ArrayBuffer | Uint8Array>("layer_export_png_bytes"');
    expect(protocolSrc).toContain('invoke<ArrayBuffer | Uint8Array>("local_depth_map_bytes"');
    expect(depthStudioSrc).toContain("localDepthMapBytes(");
  });

  it("H17: Generator studios render up to 8192px, place at origin without activeLayer, apply SmartMockup blend mode, and fit MCP/Inline AI outputs", () => {
    expect(textWarpSrc).toContain("8192 / Math.max(rawW, rawH)");
    expect(vectorPathfinderSrc).toContain("8192 / Math.max(rawW, rawH)");
    expect(smartMockupSrc).toContain("8192 / Math.max(rawW, rawH)");
    expect(smartMockupSrc).toContain('blend === "hard-light"');
    expect(smartMockupSrc).toContain('"hardlight"');
    expect(appSrc).toContain("if (!asNewLayerName && !activeLayer) return;");
    expect(appSrc).toContain("placeAtOrigin: true");
    expect(appSrc).toContain("const fittedInfo = await fitMcpCandidateInfo({");
  });

  it("H2 & H6: .hdr imports natively via C worker at 32-bit float, 16-bit PSD uses u16-non-linear, and 8-bit GPU studios disclose conversion on >8-bit docs", () => {
    expect(appSrc).toMatch(/extRes\.bitDepth === 16\s+\?\s+"u16-non-linear"/);
    expect(appSrc).toContain('if (!isFloat32 && doc.precision !== "u8-non-linear")');
    // .hdr must NOT be routed through 8-bit external importer
    const isExternalStart = appSrc.indexOf("const isExternal =");
    const isRasterStart = appSrc.indexOf("const isRaster =", isExternalStart);
    expect(appSrc.slice(isExternalStart, isRasterStart)).not.toContain('".hdr"');
  });

  it("Wave 2 UX & security mediums: honest update text, RAM budget guard, Vision-LLM doc binding + clear key + seeCanvas selfVerify gate, Inline AI prepare cancel, Text Escape cleanup, coalesced nudges, and non-Latin shortcuts", () => {
    expect(updateDialogSrc).not.toContain("Signed &amp; verified");
    expect(newDocSrc).toContain("MAX_NEW_DOC_LAYER_BYTES");
    expect(newDocSrc).toContain("withinMemoryBudget");
    expect(textInspectorSrc).toContain("scheduleColorHex");
    expect(inlineAiSrc).toContain("activeJobIdRef");
    expect(aiCopilotSrc).toContain("visionPlanOriginRef");
    expect(aiCopilotSrc).toContain("Remove Stored Key");
    expect(aiCopilotSrc).toContain("seeCanvas && selfVerify");
    expect(aiCopilotSrc).not.toContain("Apple Vision foreground matting");
    expect(appSrc).toContain("freshTextLayerIdRef");
    expect(appSrc).toContain("nudgeQueueRef");
    expect(appSrc).toContain("isInternalRecoveryPath(targetDoc.path)");
    expect(appSrc).not.toContain('targetDoc.path.includes("/recovery/")');
    expect(appSrc).toContain('e.code === "BracketLeft"');
    expect(appSrc).toContain('e.code === "BracketRight"');

    // Non-Latin keyboard layouts (Cyrillic/Greek/Arabic) still trigger shortcuts via physical e.code
    expect(matchLetterShortcut({ key: "я", code: "KeyZ" }, "z")).toBe(true);
    expect(matchLetterShortcut({ key: "в", code: "KeyD" }, "d")).toBe(true);
    expect(matchLetterShortcut({ key: "ش", code: "KeyA" }, "a")).toBe(true);

    // Additional Wave 2 frontend polish regressions
    expect(appSrc).toContain("function pruneSelectedDescendants(");
    expect(appSrc).toContain("preMaskColorsRef");
    expect(protocolSrc).toContain("activeOpacityGestureArgs");
    expect(protocolSrc).toContain("function stripGestureId(");
    expect(welcomeStudioSrc).toContain("Confirm Discard?");
    expect(mcpStudioSrc).toContain("function parseShellArgs(");
    expect(automationSrc).toContain('busyMode === "run"');
  });

  it("only wraps strokes near an edge and keeps paths continuous across corners", () => {
    const doc = { width: 1024, height: 768 };
    const settings = { symmetryMode: "off" as const, wrapAroundMode: true, brushSize: 8 };
    const p = { x: 512, y: 300, pressure: 0.5 };
    expect(buildStrokeReplicas([p], doc, settings)).toEqual([]);
    expect(buildStrokeReplicas([p], doc, { ...settings, symmetryMode: "quad" })).toHaveLength(3);
    const edge = [{ ...p, x: 1020, y: 5 }, { ...p, x: 1028, y: -3 }];
    expect(buildStrokeReplicas(edge, doc, settings)).toEqual([
      [{ ...p, x: -4, y: 5 }, { ...p, x: 4, y: -3 }],
      [{ ...p, x: -4, y: 773 }, { ...p, x: 4, y: 765 }],
      [{ ...p, x: 1020, y: 773 }, { ...p, x: 1028, y: 765 }],
    ]);
  });

  it("keeps all radial copies within the worker frame budget and preserves the same samples", () => {
    const points = Array.from({ length: 4800 }, (_, i) => ({
      x: 512 + Math.sin(i * 0.06) * 530, y: 384 + Math.cos(i * 0.04) * 400,
      pressure: i === 310 ? 1 : 0.5, timeMs: i * 8, xtilt: 0.75, ytilt: -0.25,
    }));
    const replicas = buildStrokeReplicas(points, { width: 1024, height: 768 },
      { symmetryMode: "radial-12", wrapAroundMode: true, brushSize: 20 });
    expect(replicas.length).toBeGreaterThan(11);
    expect(replicas.flat().length).toBeLessThanOrEqual(36000);
    expect(JSON.stringify({ replicas }).length).toBeLessThan(4 * 1024 * 1024);
    const times = replicas[0].map((p) => p.timeMs);
    expect(times).toContain(310 * 8);
    for (const replica of replicas) expect(replica.map((p) => p.timeMs)).toEqual(times);
  });

  it("preserves pixel mask bounds and crops deferred masks to the completed group", async () => {
    const masks: Record<string, unknown>[] = [];
    const attributes = placementAttributes(async (command, args) => {
      if (command === "mask.fromPng") masks.push(args);
      return { ok: true };
    }, () => {}, []);
    for (const kind of ["group", "layer"] as const) {
      await attributes.apply({
        kind, id: kind, name: kind, pngPath: "", x: 0, y: 0, width: 8, height: 8,
        opacity: 1, visible: true, mode: "normal", clipped: false, maskPngPath: "/mask.png", maskDisabled: false,
      }, kind);
    }
    expect(masks).toEqual([{ layerId: "layer", path: "/mask.png", cropToLayer: false }]);
    await attributes.finish();
    expect(masks[1]).toEqual({ layerId: "group", path: "/mask.png", cropToLayer: true });
  });

  it("Wave 2b cross-audit polish: opacity cancel loop fix, late-begin tab-switch guards, recovery regex, Command Palette gestureId, DepthStudio loadedKey, showcaseBridge binary frame, and TCC paintCommitting queue", () => {
    // BLOCKER fix: switchActiveTab marks prevOp.canceling = true & commitOpacityGesture checks opacityGestureRef.current === g && !g.canceling
    expect(appSrc).toContain("prevOp.canceling = true;");
    expect(appSrc).toContain("opacityGestureRef.current === g &&\n      !g.canceling &&\n      (g.flushPromise || g.pendingValue !== null)");

    // Late paint.begin / opacity.begin / filter.previewBegin tab-switch epoch guards
    expect(appSrc).toContain("const tabSwitchGenRef = useRef<number>(0);");
    expect(appSrc).toContain("tabSwitchGenRef.current += 1;");
    expect(appSrc).toContain("activeStrokeOriginRef");

    // Recovery PID/seq checkpoint regex matches -gen1.xcf, -gen1-1234.xcf, and -gen1-1234-2.xcf
    expect(appSrc).toContain("/-gen\\d+(?:-\\d+)*\\.xcf$/");
    const recRegex = /-gen\d+(?:-\d+)*\.xcf$/;
    expect(recRegex.test("/users/me/recovery/rec-1-gen1.xcf")).toBe(true);
    expect(recRegex.test("/users/me/recovery/rec-1-gen1-99421.xcf")).toBe(true);
    expect(recRegex.test("/users/me/recovery/rec-1-gen2-99421-3.xcf")).toBe(true);
    expect(recRegex.test("/users/me/recovery/project.xcf")).toBe(false);

    // Both entry points use the same gesture lifecycle, exercised in auditRegressions.
    expect(appSrc).toContain("await runOpacity(curSnap, curLayerId, [curLayerId], opVal)");
    expect(appSrc).toContain("await runOpacity(doc, layer.id, targetIds, clamped)");

    // H14 multi-layer drag includes explicitLayerId when it is part of selectedIds
    expect(appSrc).toContain("st.selectedIds.length > 1 && (!explicitLayerId || st.selectedIds.includes(explicitLayerId))");

    expect(appSrc).toContain("buildStrokeReplicas(recordedPoints, originDoc, st)");

    // H1 close checks active tab AFTER await; raster external warnings surfaced
    expect(appSrc).toContain("const closingActiveNow = activeDocIdRef.current === targetDocId;");
    expect(appSrc).toContain("externalWarnings = extRes.warnings ?? []");

    // Component-level Wave 2b fixes
    expect(studioSliderSrc).toContain("rangeDragCanceledRef");
    expect(studioSliderSrc).not.toContain("onBlur={() => {\n          rangeDragCanceledRef.current = false;");
    expect(depthStudioSrc).toContain("loadedKey !== targetKey");
    expect(protocolSrc).toContain("function findRecorderEntry<T>(");
    expect(showcaseBridgeSrc).toContain("packBinaryFrame");
    expect(tccSrc).toContain("preserveMultiIfSelected: true");
    expect(tccSrc).toContain("queuedStrokes.push(");
    expect(appSrc).toContain("modifiers?.preserveMultiIfSelected");
    expect(appSrc).toContain("q.items.push({");
    // FIFO stroke queueing check must precede isPainting/paintStarting early return in paint pointerdown
    const ptrDownStart = tccSrc.indexOf("if (this.isPaintTool() && ev.button === 0)");
    const ptrDownSlice = tccSrc.slice(ptrDownStart);
    const commitIdx = ptrDownSlice.indexOf("if (canQueueNow) {");
    const paintingIdx = ptrDownSlice.indexOf("if (this.isPainting || this.paintStarting) return;");
    expect(ptrDownStart).toBeGreaterThan(-1);
    expect(commitIdx).toBeGreaterThan(-1);
    expect(paintingIdx).toBeGreaterThan(commitIdx);
  });
});
