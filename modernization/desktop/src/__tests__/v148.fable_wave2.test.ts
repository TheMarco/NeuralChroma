/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { matchLetterShortcut } from "../canvas/shortcuts";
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
import appSrc from "../App.tsx?raw";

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
    expect(smartMockupSrc).toContain('const gimpBlend = blend === "source-over" ? "normal" : blend;');
    expect(appSrc).toContain("if (!asNewLayerName && !activeLayer) return;");
    expect(appSrc).toContain("placeAtOrigin: true");
    expect(appSrc).toContain("const fittedUnmaskedPath = await fitMcpCandidate");
  });

  it("H2 & H6: .hdr imports natively via C worker at 32-bit float, 16-bit PSD uses u16-non-linear, and 8-bit GPU studios disclose conversion on >8-bit docs", () => {
    expect(appSrc).toContain('extRes.bitDepth === 16\n                    ? "u16-non-linear"');
    expect(appSrc).toContain('if (doc.precision !== "u8-non-linear")');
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
});
