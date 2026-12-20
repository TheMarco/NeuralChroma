// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { classifySchemaProperties, McpStudioDialog } from "../components/McpStudioDialog";
import type { DocumentSnapshot, McpServerConfig } from "../protocol";
import { INLINE_ERROR_PLACEHOLDER, INLINE_ERROR_VISIBLE_MAX } from "../utils/inlineError";
import hedra from "./hedraSchema.json";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => "/canvas.png" }));
vi.mock("../components/McpWorkflowChainsTab", () => ({ McpWorkflowChainsTab: () => null }));

const job = { jobId: "job", serverId: "test", toolName: "generate_image", assets: [], state: "completed" };
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function renderStudio(
  schemas: Record<string, Record<string, unknown>> = hedra,
  selection = false,
  jobs: unknown[] = []
) {
  const cachedTools = Object.entries(schemas).map(([name, inputSchema]) => ({ name, description: "", inputSchema }));
  const server: McpServerConfig = {
    id: "test", name: "Test", enabled: true, providerHint: "custom", transport: "http", cachedTools,
    command: "", args: [], env: {}, url: "https://example.test/mcp", headers: {}, timeoutSeconds: 30,
  };
  const doc = {
    session: "session", document: "doc", incarnation: 1, width: 800, height: 600,
    selection: { empty: !selection, width: 600, height: 200, x: 0, y: 0 },
  } as DocumentSnapshot;
  vi.mocked(invoke).mockResolvedValueOnce(jobs).mockResolvedValue(job);
  await act(async () => {
    root.render(<McpStudioDialog open servers={[server]} doc={doc} activeLayer={null}
      initialServerId={server.id} initialToolName="generate_image" onClose={vi.fn()}
      onServersChanged={vi.fn()} onInsertAssetAsLayer={vi.fn()} onProtocolFailure={vi.fn()}
      onOpenAssetAsDocument={vi.fn()} />);
  });
}

const formatMenu = (name: string) =>
  container.querySelector<HTMLSelectElement>(`select[aria-label="Format for ${name}"]`)!;
const options = (name: string) => Array.from(formatMenu(name).options, o => o.value);
async function click(button: HTMLButtonElement) {
  await act(async () => button.click());
}
async function chip(field: string, label: string) {
  const card = Array.from(container.querySelectorAll(".is-image-binder")).find(el =>
    el.querySelector(".mcp-field-label")?.textContent?.trim() === field);
  await click(Array.from(card!.querySelectorAll("button")).find(b => b.textContent?.trim() === label)!);
}
async function enterPrompt() {
  const prompt = container.querySelector<HTMLTextAreaElement>("#mcp-f-prompt")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(prompt, "retouch");
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function runStudio() {
  await click(container.querySelector<HTMLButtonElement>(".mcp-run-btn")!);
  const calls = vi.mocked(invoke).mock.calls.filter(([command]) => command === "mcp_run_tool");
  expect(calls).toHaveLength(1);
  return calls[0][1] as { arguments: Record<string, unknown>; bindings: Record<string, unknown> };
}

describe("MCP Studio schema and bindings", () => {
  it("reads nullable Hedra fields and preserves branch constraints and outer annotations", () => {
    const props = classifySchemaProperties(hedra.generate_video);
    expect(props.find(p => p.key === "duration_ms")).toMatchObject({ type: "integer", defaultValue: null });
    expect(props.find(p => p.key === "generate_audio")?.type).toBe("boolean");
    expect(props.find(p => p.key === "start_keyframe_url")?.format).toBe("uri");
    const [amount, style, image] = classifySchemaProperties({ properties: {
      amount: { title: "Amount", oneOf: [{ type: "null" }, { type: "number", minimum: 0, maximum: 1 }] },
      style: { anyOf: [{ type: "string", enum: ["line", "ink"], minLength: 3 }, { type: "null" }] },
      image: { oneOf: [{ type: "array", items: { type: "string", format: "uri" } }, { type: "null" }] },
    } });
    expect(amount).toMatchObject({ title: "Amount", type: "number", minimum: 0, maximum: 1 });
    expect(style).toMatchObject({ enumValues: ["line", "ink"], minLength: 3 });
    expect(image).toMatchObject({ isArray: true, type: "array", items: { format: "uri" } });
    expect(image.imagePriority).toBeGreaterThan(0);
  });

  it("submits just the prepared Hedra URL array and omits optional nulls and IDs", async () => {
    await renderStudio();
    expect(formatMenu("Reference Image Ids")).toBeNull();
    expect(formatMenu("Reference Image Urls").value).toBe("prepared-upload-url-array");
    expect(options("Reference Image Urls")).toEqual([
      "data-uri-array", "base64-array", "file-path-array", "prepared-upload-url-array",
    ]);
    await enterPrompt();
    const submitted = await runStudio();
    expect(submitted.bindings).toEqual({
      reference_image_urls: { source: "full-canvas", format: "prepared-upload-url-array" },
    });
    expect(submitted.arguments).toEqual({ model: "gpt-image-2", prompt: "retouch", model_specific_parameters: {} });
  });

  it("restores array defaults on source and file clicks and retains an explicit format", async () => {
    await renderStudio();
    const name = "Reference Image Urls";
    await chip(name, "URL / Manual");
    await chip(name, "File…");
    expect(formatMenu(name).value).toBe("prepared-upload-url-array");
    await act(async () => {
      formatMenu(name).value = "base64-array";
      formatMenu(name).dispatchEvent(new Event("change", { bubbles: true }));
    });
    await chip(name, "Full Canvas");
    expect(formatMenu(name).value).toBe("base64-array");
    await chip(name, "URL / Manual");
    await chip(name, "Full Canvas");
    expect(formatMenu(name).value).toBe("prepared-upload-url-array");
    await chip(name, "URL / Manual");
    await chip("Reference Image Ids", "Full Canvas");
    expect(formatMenu("Reference Image Ids").value).toBe("data-uri-array");
  });

  it("binds only the strongest mask, respects URI items, and omits null objects and arrays", async () => {
    await renderStudio({ prepare_upload: {}, generate_image: { properties: {
      image: { anyOf: [{ type: "array", items: { format: "uri" } }, { type: "null" }] },
      mask_ids: { type: "array" }, mask_url: { oneOf: [{ type: "null" }, { type: "string" }] },
      metadata: { type: "object", default: null }, tags: { type: "array", default: null },
    } } }, true);
    expect(options("Mask Url")).toEqual(["data-uri", "base64", "file-path", "prepared-upload-url"]);
    const submitted = await runStudio();
    expect(submitted.bindings).toEqual({
      image: { source: "selection-crop", format: "prepared-upload-url-array" },
      mask_url: { source: "selection-mask", format: "prepared-upload-url" },
    });
    expect(submitted.arguments).toEqual({});
  });

  it("offers data URI arrays for masks and scalar images without an upload tool", async () => {
    await renderStudio({ generate_image: { properties: {
      image_url: { type: "string" }, masks: { anyOf: [{ type: "null" }, { type: "array" }] },
    } } }, true);
    expect(options("Masks")).toEqual(["data-uri-array", "base64-array", "file-path-array"]);
    expect(options("Image Url")).toEqual(["data-uri", "base64", "file-path"]);
    expect((await runStudio()).bindings).toEqual({
      image_url: { source: "selection-crop", format: "data-uri" },
      masks: { source: "selection-mask", format: "data-uri-array" },
    });
  });

  it("keeps nullable inputs unset until edited and sends numeric enum choices as numbers", async () => {
    await renderStudio({ generate_image: { properties: {
      duration_ms: hedra.generate_video.properties.duration_ms,
      generate_audio: hedra.generate_video.properties.generate_audio,
      count: { oneOf: [{ type: "integer", enum: [1, 2, 3] }, { type: "null" }], default: null },
    } } });
    const duration = container.querySelector<HTMLInputElement>("#mcp-f-duration_ms")!;
    expect(duration.type).toBe("number");
    expect(duration.value).toBe("");
    await click(container.querySelector<HTMLButtonElement>(".mcp-form-fields .segmented-mini button:nth-child(2)")!);
    await act(async () => container.querySelector<HTMLInputElement>(".mcp-field-bool input")!.click());
    expect((await runStudio()).arguments).toEqual({ count: 2, generate_audio: true });
  });

  it("uses the target schema on a recommendation that changes tools", async () => {
    await renderStudio(hedra, true);
    const cards = Array.from(container.querySelectorAll<HTMLButtonElement>(".mcp-ctx-card"));
    await click(cards.find(card => card.textContent?.includes("Creative Upscale"))!);
    expect(formatMenu("Input Image Url").value).toBe("prepared-upload-url");
    expect(formatMenu("Input Image Id")).toBeNull();
    expect(formatMenu("Input Image Url").closest(".is-image-binder")?.querySelector(".is-active")?.textContent)
      .toBe("Full Canvas");
  });

  it("redacts job errors, warnings and run failures including their full tooltips", async () => {
    const payload = "Z".repeat(4096);
    const detail = "check the source file ".repeat(16) + "last detail";
    const error = `Rejected data:image/png;base64,${payload} ${detail}`;
    await renderStudio(hedra, false, [{ ...job, state: "failed", error, warnings: [error] }]);
    await enterPrompt();
    vi.mocked(invoke).mockRejectedValueOnce(error);
    await runStudio();
    const messages = container.querySelectorAll<HTMLElement>(".mcp-job-error [title], [role=status] [title]");
    expect(messages).toHaveLength(3);
    for (const message of messages) {
      expect(message.title).toBe(`Rejected ${INLINE_ERROR_PLACEHOLDER} ${detail}`.replace(/\s+/g, " "));
      expect(message.textContent).toContain(INLINE_ERROR_PLACEHOLDER);
      expect(message.textContent!.length).toBeLessThanOrEqual(INLINE_ERROR_VISIBLE_MAX);
    }
    expect(container.innerHTML).not.toContain(payload.slice(0, 64));
  });
});
