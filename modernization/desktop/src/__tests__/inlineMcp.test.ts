import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { McpServerConfig } from "../protocol";
import { buildDirectInlineTargets, executeInlineAiTarget } from "../utils/inlineMcp";
import { classifyMcpField } from "../utils/mcpIntelligence";
import hedra from "./hedraSchema.json";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function targets(schemas: Record<string, Record<string, unknown>>) {
  const cachedTools = Object.entries(schemas).map(([name, inputSchema]) => ({
    name, inputSchema, description: "",
  }));
  return buildDirectInlineTargets([{ id: "test", name: "Test", cachedTools } as McpServerConfig]);
}

async function run(target: ReturnType<typeof targets>[number], scope: "canvas" | "selection" | "layer") {
  vi.mocked(invoke).mockClear();
  await executeInlineAiTarget({
    target, prompt: " edit ", scope, documentId: "doc", incarnation: 1,
    activeLayerId: "layer", hasSelection: scope === "selection", workerSession: "origin",
  });
  expect(invoke).toHaveBeenCalledExactlyOnceWith("mcp_run_tool", expect.any(Object));
  return vi.mocked(invoke).mock.calls[0][1];
}

describe("direct Inline AI tool discovery and submission", () => {
  it("uses only image tools and URL slots from the 23 cached Hedra tool schemas", async () => {
    // Fixture retains parameter shapes, defaults, required fields and array constraints.
    expect(Object.keys(hedra)).toHaveLength(23);
    const tools = targets(hedra);
    expect(tools.map(t => t.tool?.name)).toEqual(["generate_image", "upscale"]);
    const generation = await run(tools[0], "selection");
    expect(generation).toHaveProperty("arguments", { prompt: "edit", model: "gpt-image-2" });
    expect(generation).toHaveProperty("bindings", {
      reference_image_urls: { source: "selection-crop", format: "prepared-upload-url-array" },
    });
    expect(tools[1].modelInputKey).toBe("model");
    const upscale = await run({ ...tools[1], modelId: "chosen-upscaler" }, "layer");
    expect(upscale).toHaveProperty("arguments", { model: "chosen-upscaler" });
    expect(upscale).toHaveProperty("bindings", {
      input_image_url: { source: "active-layer", format: "prepared-upload-url" },
    });
  });

  it.each(["image_urls", "image_input"])("preserves fal/Replicate %s and mask arrays", async key => {
    const [tool] = targets({ edit: { properties: {
      asset_id: { type: "string" }, [key]: { type: "array", items: { type: "string" } },
      masks: { anyOf: [{ type: "array" }, { type: "null" }] },
    } } });
    expect(await run(tool, "selection")).toHaveProperty("bindings", {
      [key]: { source: "selection-crop", format: "data-uri-array" },
      masks: { source: "selection-mask", format: "data-uri-array" },
    });
  });

  it("keeps asset IDs as fallbacks below direct images regardless of field order", () => {
    for (const id of ["reference_image_ids", "input_image_id", "asset_id"]) {
      const fallback = classifyMcpField(id, { type: "string", kind: "image" });
      expect(fallback.role).toBe("image");
      for (const key of ["image_url", "image_urls", "reference_image_urls", "input_image_url", "source_image_url", "image_input"]) {
        expect(classifyMcpField(key, {}).priority).toBeGreaterThan(fallback.priority);
      }
    }
    expect(classifyMcpField("project_id", {}).role).toBe("other");
  });

  it("leaves custom image operations available while hiding utilities and media tools", () => {
    const keep = ["paint", "inpaint", "remove_background", "relight", "restyle", "custom_tool"];
    const hide = ["check_job", "poll_job", "cancel_task", "delete_image", "queue_status",
      "fetch_result", "predictions_get", "billing_info", "image_to_video", "generateSpeech"];
    expect(targets(Object.fromEntries([...keep, ...hide].map(n => [n, {}]))).map(t => t.tool?.name)).toEqual(keep);
  });
});
