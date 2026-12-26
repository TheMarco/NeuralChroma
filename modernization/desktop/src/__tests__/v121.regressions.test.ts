/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import appSrc from "./studioSource";
import protoSrc from "../protocol.ts?raw";
import fxSrc from "../components/EffectsInspector.tsx?raw";
import treeSrc from "../components/LayerTree.tsx?raw";
import bundleConfRaw from "../../src-tauri/tauri.bundle-worker.conf.json?raw";
import desktopTpl from "../../../packaging/linux/neuralchroma.desktop?raw";
import rootCask from "../../../../Casks/neuralchroma.rb?raw";
import {
  classifyMcpField,
  estimateToolCost,
  extractUnifiedParams,
} from "../utils/mcpIntelligence";
import { compilePixelKernel } from "../utils/safeKernel";
import type { McpServerConfig, McpToolSpec } from "../protocol";

describe("P2: Unified MCP schema parameter classification", () => {
  it("never maps negative_prompt as the primary prompt or image_size/format/count as an image input", () => {
    const schema = {
      type: "object",
      properties: {
        negative_prompt: { type: "string", description: "Things to avoid" },
        image_size: { type: "string", enum: ["square_hd", "landscape_4_3"], description: "Output image size" },
        image_format: { type: "string", enum: ["png", "jpeg"] },
        image_count: { type: "integer", minimum: 1, maximum: 4 },
        image_quality: { type: "number", minimum: 1, maximum: 100 },
        prompt: { type: "string", description: "Main generation prompt" },
        image_url: { type: "string", description: "Input image URL or data URI" },
        mask_url: { type: "string", description: "Inpaint mask image" },
        seed: { type: "integer" },
      },
    };

    const mapped = extractUnifiedParams(schema);
    expect(mapped.promptKey).toBe("prompt");
    expect(mapped.negativePromptKey).toBe("negative_prompt");
    expect(mapped.imageKey).toBe("image_url");
    expect(mapped.maskKey).toBe("mask_url");
    expect(mapped.seedKey).toBe("seed");
    expect(mapped.aspectKey).toBe("image_size");

    expect(classifyMcpField("negative_prompt", schema.properties.negative_prompt).role).toBe("negative-prompt");
    expect(classifyMcpField("image_size", schema.properties.image_size).role).toBe("other");
    expect(classifyMcpField("image_format", schema.properties.image_format).role).toBe("other");
    expect(classifyMcpField("image_count", schema.properties.image_count).role).toBe("other");
    expect(classifyMcpField("image_quality", schema.properties.image_quality).role).toBe("other");
  });

  it("excludes negative prompts even when prompt appears later or is absent", () => {
    const schema = {
      type: "object",
      properties: {
        neg_prompt: { type: "string" },
        edit_instruction: { type: "string" },
      },
    };
    const mapped = extractUnifiedParams(schema);
    expect(mapped.promptKey).toBe("edit_instruction");
    expect(mapped.negativePromptKey).toBe("neg_prompt");
  });
});

describe("P9: Honest MCP cost transparency", () => {
  const baseTool: McpToolSpec = {
    name: "generate_image",
    description: "Generate an image",
    inputSchema: {},
  };

  it("does not mislabel generic stdio MCP servers as Free · Local", () => {
    const stdioSrv: McpServerConfig = {
      id: "fal-cli",
      name: "FAL Stdio Wrapper",
      enabled: true,
      providerHint: "custom",
      transport: "stdio",
      command: "npx",
      args: ["-y", "fal-mcp"],
      env: {},
      url: "",
      headers: {},
      timeoutSeconds: 60,
      cachedTools: [baseTool],
    };
    const est = estimateToolCost(stdioSrv, baseTool);
    expect(est.source).toBe("unknown");
    expect(est.label).toBe("Local / Custom CLI");
  });

  it("marks local ComfyUI loopback servers as Free · Local", () => {
    const comfySrv: McpServerConfig = {
      id: "comfyui",
      name: "Local ComfyUI",
      enabled: true,
      providerHint: "comfyui",
      transport: "http",
      command: "",
      args: [],
      env: {},
      url: "http://127.0.0.1:8188",
      headers: {},
      timeoutSeconds: 60,
      cachedTools: [baseTool],
    };
    const est = estimateToolCost(comfySrv, baseTool);
    expect(est.source).toBe("free");
    expect(est.label).toBe("Free · Local");
  });
});

describe("F12: CSP-safe pixel kernel evaluator (zero eval / new Function)", () => {
  it("evaluates the default Dual-Tone Neon Prism kernel accurately", () => {
    const kernel = compilePixelKernel(`
      // Return [r, g, b, a] in 0..255
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const boost = 1 + p * 0.9;
      return [
        Math.min(255, r * boost + (1 - u) * p * 45),
        Math.min(255, g * (1 + p * 0.2)),
        Math.min(255, b * boost + u * p * 55),
        a
      ];
    `);
    const [r, g, b, a] = kernel.evalPixel({ r: 100, g: 120, b: 80, a: 255, u: 0.5, v: 0.25, p: 0.5 });
    expect(r).toBeCloseTo(100 * 1.45 + 0.5 * 0.5 * 45, 5);
    expect(g).toBeCloseTo(120 * 1.1, 5);
    expect(b).toBeCloseTo(80 * 1.45 + 0.5 * 0.5 * 55, 5);
    expect(a).toBe(255);
  });

  it("rejects arbitrary JS execution attempts cleanly", () => {
    expect(() => compilePixelKernel("fetch('https://evil.example'); return [r, g, b, a];")).toThrow();
    expect(() => compilePixelKernel("eval('1+1'); return [r, g, b, a];")).toThrow();
    expect(() => compilePixelKernel("return [window.location, g, b, a];")).toThrow();
  });
});

describe("v1.2.2 regressions: native dialogs, Color Balance, Linux packaging, Homebrew tap", () => {
  it("never calls window.confirm/alert/prompt in App.tsx and uses a native dialog for Restart Engine", () => {
    const codeOnly = appSrc.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(codeOnly).not.toMatch(/\bwindow\.confirm\s*\(/);
    expect(codeOnly).not.toMatch(/\bwindow\.alert\s*\(/);
    expect(codeOnly).not.toMatch(/\bwindow\.prompt\s*\(/);
    expect(appSrc).toContain("restartConfirmOpen");
    expect(appSrc).toContain("Restart Engine &amp; Recover Checkpoints");
  });

  it("wires gimp:color-balance live editing across protocol, EffectsInspector, and LayerTree", () => {
    expect(protoSrc).toContain('"gimp:color-balance"');
    expect(fxSrc).toContain('"gimp:color-balance"');
    expect(fxSrc).toContain("Cyan ↔ Red");
    expect(treeSrc).toContain('"gimp:color-balance"');
  });

  it("configures Linux .deb libappstream dependency, desktop %F file passing, and root Homebrew Cask", () => {
    const bundleConf = JSON.parse(bundleConfRaw);
    const deps: string[] = bundleConf.bundle.linux.deb.depends;
    expect(deps.some((d) => d.includes("libappstream"))).toBe(true);
    expect(bundleConf.bundle.linux.deb.desktopTemplate).toBe("../../packaging/linux/neuralchroma.desktop");
    expect(desktopTpl).toContain("Exec={{exec}} %F");
    expect(rootCask).toContain('cask "neuralchroma"');
    expect(rootCask).toContain("depends_on macos: :sequoia");
  });
});
