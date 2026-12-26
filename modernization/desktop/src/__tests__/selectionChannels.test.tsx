// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SelectionChannelsDialog, type SelectionChannelsMode } from "../components/SelectionChannelsDialog";
import { finalizeExternalImport, stagedImportFiles } from "../utils/documentEdits";
import type { DocumentSnapshot, ExternalImportResult } from "../protocol";

let host: HTMLDivElement;
let root: Root;
const channels = [
  { id: "channel-4", name: "Alpha 1", visible: false, locked: true },
  { id: "channel-2", name: "Sky", visible: false, locked: false },
];
const run = vi.fn(async (_command: string, _args: Record<string, unknown>) => {});
const close = vi.fn();
const edit = vi.fn();
const render = async (mode: SelectionChannelsMode) => {
  await act(async () => root.render(<SelectionChannelsDialog mode={mode} channels={channels}
    hasSelection busy={false} onRun={run} onClose={close} onEdit={edit} />));
};
const click = async (selector: string) => {
  await act(async () => host.querySelector<HTMLElement>(selector)!.click());
};
const button = (name: string) => Array.from(host.querySelectorAll("button"))
  .find(b => b.textContent?.trim() === name)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("suggests the first free name and preserves the dialog after a failed save", async () => {
  run.mockRejectedValueOnce(new Error("Document changed"));
  await render("save");
  await click("form button[type=submit]");
  expect(run).toHaveBeenCalledWith("select.save", { name: "Alpha 2" });
  expect(close).not.toHaveBeenCalled();
  expect(host.querySelector("[role=alert]")?.textContent).toContain("Document changed");
  await click("form button[type=submit]");
  expect(close).toHaveBeenCalledOnce();
});

it("loads an inverted selection with an explicit combination mode", async () => {
  await render("load");
  await click("input[aria-label^=Sky]");
  await click("input[type=checkbox]");
  await act(async () => {
    const select = host.querySelector<HTMLSelectElement>("#load-op")!;
    select.value = "intersect";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click("form button[type=submit]");
  expect(run).toHaveBeenCalledWith("select.load", { channelId: "channel-2", operation: "intersect", invert: true });
  expect(close).toHaveBeenCalledOnce();
});

it("protects a locked channel, requires delete confirmation and paints the chosen channel", async () => {
  await render("manage");
  expect(button("Edit on Canvas").disabled).toBe(true);
  expect(button("Delete").disabled).toBe(true);
  await click("input[aria-label^=Sky]");
  await act(async () => button("Delete").click());
  expect(run).not.toHaveBeenCalled();
  await act(async () => button("Keep").click());
  await act(async () => button("Edit on Canvas").click());
  expect(edit).toHaveBeenCalledWith("channel-2");
});

it("restores staged channels in PSD order before finalizing the import and cleans up their files", async () => {
  const result: ExternalImportResult = { kind: "psd-layers", width: 32, height: 32, name: "test", formatLabel: "PSD",
    layers: [], alphaChannels: [{ name: "Sky", path: "sky.png" }, { name: "Tree", path: "tree.png" }] };
  const imported: string[] = [];
  await finalizeExternalImport(async (cmd, args) => {
    imported.push(cmd === "channel.fromPng" ? String(args.name) : cmd);
    return { ok: true, data: { snapshot: {} as DocumentSnapshot } };
  }, "test.psd", result, []);
  expect(imported).toEqual(["Tree", "Sky", "document.finalizeImport"]);
  expect(stagedImportFiles(result, "test.psd")).toEqual(["sky.png", "tree.png"]);
});
