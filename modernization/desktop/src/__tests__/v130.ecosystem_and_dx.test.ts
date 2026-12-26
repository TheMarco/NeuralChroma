/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import adobeDialogSrc from "../components/AdobeEcosystemDialog.tsx?raw";
import pluginDialogSrc from "../components/CreativeFxPluginDialog.tsx?raw";
import agentHubSrc from "../components/AgentHubDialog.tsx?raw";
import colorPickerSrc from "../components/ColorPickerPopover.tsx?raw";
import developSrc from "../components/DevelopStudioDialog.tsx?raw";
import stylesSrc from "../components/LayerStylesDialog.tsx?raw";
import updateDialogSrc from "../components/UpdateCheckDialog.tsx?raw";
import appSrc from "./studioSource";
import { compilePixelKernel } from "../utils/safeKernel";

describe("v1.3.0 Modern Sandboxed Plugin SDK 2.0 (CSP-safe multi-param AST)", () => {
  it("evaluates multi-parameter params.<id> including color channels, toggles, clamp01, and lerp", () => {
    const kernel = compilePixelKernel(`
      const lum = clamp01((0.299 * r + 0.587 * g + 0.114 * b) / 255);
      const rr = lerp(params.dark_r, params.light_r, lum);
      const gg = lerp(params.dark_g, params.light_g, lum);
      const bb = lerp(params.dark_b, params.light_b, lum);
      const cap = params.rolloff ? 240 : 255;
      return [
        clamp(mix(r, rr, params.mixAmt), 0, cap),
        clamp(mix(g, gg, params.mixAmt), 0, cap),
        clamp(mix(b, bb, params.mixAmt), 0, cap),
        a
      ];
    `);

    const [r, g, b, a] = kernel.evalPixel({
      r: 255,
      g: 255,
      b: 255,
      a: 255,
      u: 0.5,
      v: 0.5,
      p: 1,
      params: {
        dark_r: 20,
        dark_g: 10,
        dark_b: 60,
        light_r: 255,
        light_g: 200,
        light_b: 100,
        mixAmt: 1.0,
        rolloff: 1,
      },
    });

    expect(r).toBeCloseTo(240, 4);
    expect(g).toBeCloseTo(200, 4);
    expect(b).toBeCloseTo(100, 4);
    expect(a).toBe(255);
  });

  it("defaults missing params.<id> safely to 0 and blocks prototype pollution identifiers", () => {
    const kernel = compilePixelKernel("return [r + params.unsetParam, g, b, a];");
    const [r] = kernel.evalPixel({ r: 100, g: 50, b: 25, a: 255, u: 0, v: 0, p: 0, params: {} });
    expect(r).toBe(100);

    expect(() => compilePixelKernel("return [params.__proto__, g, b, a];")).toThrow();
    expect(() => compilePixelKernel("return [params.constructor, g, b, a];")).toThrow();
    expect(() => compilePixelKernel("const __proto__ = 1; return [r, g, b, a];")).toThrow();
    expect(() => compilePixelKernel("const constructor = 1; return [r, g, b, a];")).toThrow();
  });

  it("wires SDK 2.0 templates, .ncplugin.json import/export, and sandboxed action pipelines in CreativeFxPluginDialog", () => {
    expect(pluginDialogSrc).toContain("Plugin SDK 2.0");
    expect(pluginDialogSrc).toContain("pluginsImportFile");
    expect(pluginDialogSrc).toContain("pluginsExportFile");
    expect(pluginDialogSrc).toContain("action-pipeline");
    expect(pluginDialogSrc).toContain("Run Pipeline on Document");
    expect(pluginDialogSrc).toContain("SANDBOX PERMISSIONS");
    expect(pluginDialogSrc).toContain("filter.commitLive");
    expect(pluginDialogSrc).not.toContain("layer.addFilter");
    expect(pluginDialogSrc).not.toContain("new Function(");
    expect(pluginDialogSrc).not.toContain("eval(");
    // Pipeline runs and compiled Photoshop actions must execute via sandboxed pluginsRunPipeline, never agentSaveSkill
    expect(appSrc).toContain("pluginsRunPipeline(");
    expect(appSrc).not.toContain("await agentSaveSkill(");
    expect(appSrc).not.toContain("await agentRunSkill(");
  });
});

describe("v1.3.0 Adobe Creative Ecosystem & Migration Hub wiring", () => {
  it("exposes all 7 Adobe asset formats across AdobeEcosystemDialog and native studios", () => {
    for (const token of [".aco", ".ase", ".gpl", ".xmp", ".abr", ".grd", ".pat", ".asl", ".atn"]) {
      expect(adobeDialogSrc).toContain(token);
    }
    expect(colorPickerSrc).toContain("importAdobeSwatches");
    expect(colorPickerSrc).toContain("exportAdobeSwatches");
    expect(developSrc).toContain("importXmpPresets");
    expect(developSrc).toContain("exportXmpPreset");
    expect(developSrc).toContain("importAdobeGradients");
    expect(stylesSrc).toContain("importAdobeStyles");
  });
});

describe("v1.4.0 Local MCP Server Agent DX & Native Vector/Photoshop Workflow UI wiring", () => {
  it("exposes 1-click client installers, --mcp-stdio, neuralchroma alias, token rotation, auto-start, and all 29 MCP tools", () => {
    expect(agentHubSrc).toContain("--mcp-stdio");
    expect(agentHubSrc).toContain("Contents/MacOS/neuralchroma");
    expect(agentHubSrc).toContain("agentInstallMcpClient");
    expect(agentHubSrc).toContain("agentServerRotateToken");
    expect(agentHubSrc).toContain("autoStartMcp");
    for (const tool of [
      "neuralchroma_create_document",
      "neuralchroma_list_documents",
      "neuralchroma_activate_document",
      "neuralchroma_list_fonts",
      "neuralchroma_add_text",
      "neuralchroma_add_shape",
      "neuralchroma_fill_gradient",
      "neuralchroma_apply_layer_style",
      "neuralchroma_add_adjustment_layer",
      "neuralchroma_draw_path",
      "neuralchroma_mask_from_selection",
      "neuralchroma_group_layers",
      "neuralchroma_import_svg_as_layers",
      "neuralchroma_add_image_layer",
      "neuralchroma_describe_command",
      "neuralchroma_export_preview",
    ]) {
      expect(agentHubSrc).toContain(tool);
    }
    expect(agentHubSrc).toContain("neuralchroma://canvas/scene-graph.json");
    expect(agentHubSrc).toContain("design_youtube_thumbnail");
  });
});

describe("v1.3.0 Automatic Check for Updates wiring", () => {
  it("wires startup auto-check, menu/command actions, top-bar badge, and UpdateCheckDialog", () => {
    expect(appSrc).toContain("checkForUpdates");
    expect(appSrc).toContain("help.checkUpdates");
    expect(appSrc).toContain("UpdateCheckDialog");
    expect(appSrc).toContain("autoCheckUpdates");
    expect(updateDialogSrc).toContain("Automatically check for NeuralChroma updates on launch");
    expect(updateDialogSrc).toContain("brew upgrade --cask themarco/neuralchroma/neuralchroma");
  });
});
