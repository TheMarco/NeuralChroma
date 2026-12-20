// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { InlineAiBar } from "../components/InlineAiBar";
import type { DocumentSnapshot, LayerNode, McpServerConfig } from "../protocol";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../components/BrandKitDialog", () => ({ getActiveBrandStylePrompt: () => null }));

const servers: McpServerConfig[] = [{
  id: "srv", name: "Test", enabled: true, providerHint: "custom", transport: "http",
  command: "", args: [], env: {}, url: "https://example.test/mcp", headers: {}, timeoutSeconds: 30,
  cachedTools: [{ name: "edit", description: "", inputSchema: { properties: { image: { type: "string" } } } }],
}];
// Leave a selection active even when the user explicitly targets Canvas, Layer or New.
const doc = {
  session: "sess", document: "doc1", incarnation: 1, width: 100, height: 100,
  selection: { empty: false, x: 0, y: 0, width: 10, height: 10 },
} as DocumentSnapshot;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function click(label: string) {
  const button = Array.from(container.querySelectorAll("button")).find((b) =>
    b.textContent?.trim() === label || b.getAttribute("aria-label") === label
  );
  if (!button) throw new Error(`Missing button ${label}`);
  await act(async () => button.click());
}

async function renderPreview(scope: "selection" | "canvas" | "layer" | "generate") {
  const masked = scope === "selection";
  const job = {
    jobId: "job", serverId: "srv", serverName: "Test", toolName: "edit",
    createdAtMs: Date.now(), stage: "Generating", stageStep: 1, stageTotal: 2,
    capturedRegion: masked ? { x: 0, y: 0, width: 10, height: 10, maskPath: "/mask.png" } : null,
  };
  vi.mocked(invoke)
    .mockResolvedValueOnce({ ...job, state: "running", assets: [] })
    .mockResolvedValueOnce([{ ...job, state: "completed", assets: [
      { index: 0, path: "data:image/png;base64,AAA", mimeType: "image/png", bytes: 3, sourceLabel: "edit" },
    ] }]);
  const onClearSelection = vi.fn(async () => {});
  const onDiscardLayer = vi.fn(async () => {});
  const onInsert = vi.fn(async () => "preview");
  const onTogglePreviewVisibility = vi.fn();
  const onToggleOpen = vi.fn();
  await act(async () => {
    root.render(
      <InlineAiBar open doc={doc} activeLayer={{ id: "layer" } as LayerNode} servers={servers}
        initialScope={scope} onToggleOpen={onToggleOpen} onOpenFullStudio={vi.fn()}
        onInsertAssetAsLayer={onInsert} onDiscardLayer={onDiscardLayer}
        onTogglePreviewVisibility={onTogglePreviewVisibility} onOpenAssetAsDocument={vi.fn()}
        onClearSelection={onClearSelection} />
    );
  });
  await act(async () => container.querySelector<HTMLButtonElement>(".inline-ai-go")!.click());
  expect(invoke).toHaveBeenCalledWith("mcp_run_tool", expect.objectContaining({ scope }));
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  expect(onInsert).toHaveBeenCalledWith(expect.anything(), expect.anything(), masked, expect.anything());
  expect(onClearSelection).not.toHaveBeenCalled();
  return { onClearSelection, onDiscardLayer, onTogglePreviewVisibility, onToggleOpen };
}

describe("InlineAiBar Keep selection clearing", () => {
  it("clears only on Keep after comparing a masked preview", async () => {
    const { onClearSelection, onTogglePreviewVisibility, onToggleOpen } = await renderPreview("selection");
    await click("Compare");
    expect(onTogglePreviewVisibility).toHaveBeenCalledWith("preview", false);
    expect(onClearSelection).not.toHaveBeenCalled();
    await click("Keep");
    expect(onTogglePreviewVisibility).toHaveBeenLastCalledWith("preview", true);
    expect(onClearSelection).toHaveBeenCalledTimes(1);
    expect(onToggleOpen).toHaveBeenCalledWith(false);
  });

  it("discards the preview without clearing the mask", async () => {
    const { onClearSelection, onDiscardLayer } = await renderPreview("selection");
    await click("Discard generated layer");
    expect(onDiscardLayer).toHaveBeenCalledWith("preview");
    expect(onClearSelection).not.toHaveBeenCalled();
  });

  it("leaves the mask in place while editing the prompt", async () => {
    const { onClearSelection } = await renderPreview("selection");
    await click("Edit");
    expect(container.querySelector(".inline-ai-input")).not.toBeNull();
    expect(onClearSelection).not.toHaveBeenCalled();
  });

  it.each(["canvas", "layer", "generate"] as const)("keeps %s without clearing an existing selection", async scope => {
    const { onClearSelection, onToggleOpen } = await renderPreview(scope);
    await click("Keep");
    expect(onToggleOpen).toHaveBeenCalledWith(false);
    expect(onClearSelection).not.toHaveBeenCalled();
  });
});
