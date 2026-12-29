// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExportLayers, type ToolsProps } from "../components/EverydayDialogs";
import { SaveForWebDialog } from "../components/SaveForWebDialog";
import { ColorTableDialog } from "../components/ColorTableDialog";
import { SelectionOptionsDialog } from "../components/SelectionOptionsDialog";
import { CanvasSizeDialog } from "../components/CanvasSizeDialog";
import { ImageSizeDialog } from "../components/ImageSizeDialog";
import type { DocumentSnapshot } from "../protocol";
import { WorkflowDialog } from "../components/WorkflowDialog";
import { ArtboardsDialog } from "../components/ArtboardsDialog";
import { open } from "@tauri-apps/plugin-dialog";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

let root: Root;
let container: HTMLDivElement;
const apply = vi.fn(async (_options: unknown) => {});
const close = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function change(selector: string, value: string) {
  const el = container.querySelector(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

const click = (selector: string) => act(async () => container.querySelector<HTMLElement>(selector)!.click());
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });
const primary = () => container.querySelector<HTMLButtonElement>("button.btn-primary")!;

it("keeps separate print resolutions until explicitly edited and preserves rejected canvas drafts", async () => {
  const doc = { width: 1200, height: 900, resolutionX: 300, resolutionY: 150 } as DocumentSnapshot;
  const resize = vi.fn().mockResolvedValueOnce("Document changed").mockResolvedValue(undefined);
  await act(async () => root.render(<CanvasSizeDialog open doc={doc} onClose={close} onApply={resize} />));
  expect(container.textContent).toContain("4.00 × 6.00 inches");
  await change("#cs-w", "1300.5");
  expect(primary().disabled).toBe(true);
  await change("#cs-w", "1.3e3");
  await click("button.btn-primary");
  expect(resize).toHaveBeenCalledWith({
    canvas: { width: 1300, height: 900, offsetX: 50, offsetY: 0 }, ppi: undefined,
  });
  expect(close).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Document changed");
  await change("#cs-ppi", "150.25");
  await click("button.btn-primary");
  expect(resize).toHaveBeenLastCalledWith({
    canvas: { width: 1300, height: 900, offsetX: 50, offsetY: 0 }, ppi: 150.25,
  });
  expect(close).toHaveBeenCalledTimes(1);
});

it("uses vertical resolution for physical image height, even on a square canvas", async () => {
  const doc = { width: 1200, height: 1200, resolutionX: 300, resolutionY: 150 } as DocumentSnapshot;
  const scale = vi.fn().mockResolvedValue(undefined);
  await act(async () => root.render(<ImageSizeDialog open doc={doc} busy={false} onClose={close} onApply={scale} />));
  await change('[aria-label="Image size unit"]', "in");
  const sizes = container.querySelectorAll<HTMLInputElement>('input[type="number"]');
  expect([...sizes].map(el => Number(el.value))).toEqual([4, 8]);
  await click('[aria-label="Unlock aspect ratio"]');
  await change('button[aria-label="Lock aspect ratio"] + label input', "6");
  await click("button.btn-primary");
  expect(scale).toHaveBeenCalledWith(1200, 900, "nohalo", false);
});

it("never submits a stale size or silently breaks a locked aspect ratio", async () => {
  const doc = { width: 1000, height: 2000 } as DocumentSnapshot;
  await act(async () => root.render(<ImageSizeDialog open doc={doc} busy={false} onClose={close} onApply={apply} />));
  await change('input[type="number"]', "900");
  expect(primary().disabled).toBe(false);
  await change('input[type="number"]', "");
  expect(primary().disabled).toBe(true);
  await change('input[type="number"]', "20000");
  expect(primary().disabled).toBe(true);
  expect(container.textContent).toContain("32768");
  await change('input[type="number"]', "16000");
  expect(primary().disabled).toBe(false);
  await click("button.btn-primary");
  expect(apply).toHaveBeenCalledWith(16000, 32000, "nohalo", false);
});

it("keeps a rejected resize open and limits confirmation to the requested dimensions", async () => {
  const scale = vi.fn().mockResolvedValue({ message: "Resizing will remove layers.", confirm: true });
  const doc = { document: "img", revision: 5, width: 100, height: 60 } as DocumentSnapshot;
  await act(async () => root.render(<ImageSizeDialog open doc={doc} busy={false} onClose={close} onApply={scale} />));
  await change('input[type="number"]', "10");
  await click("button.btn-primary");
  expect(scale).toHaveBeenCalledWith(10, 6, "nohalo", false);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("remove layers");
  expect(close).not.toHaveBeenCalled();
  expect(primary().disabled).toBe(true);
  await click('input[type="checkbox"]');
  await change('input[type="number"]', "15");
  await click("button.btn-primary");
  expect(scale).toHaveBeenLastCalledWith(15, 9, "nohalo", false);
  await click('input[type="checkbox"]');
  scale.mockResolvedValueOnce(undefined);
  await click("button.btn-primary");
  expect(scale).toHaveBeenLastCalledWith(15, 9, "nohalo", true);
  expect(close).toHaveBeenCalledTimes(1);
});

it("adds unique artboard names after deletion and rejects invalid dimensions", async () => {
  const boards = [1, 3].map(n => ({ id: String(n), name: "Artboard " + n, x: 100 * n, y: 0, width: 80, height: 80 }));
  const update = vi.fn().mockResolvedValue(undefined);
  await act(async () => root.render(<ArtboardsDialog open artboards={boards} docWidth={512} docHeight={256}
    busy={false} onClose={close} onChangeArtboards={update} onBatchExportArtboards={apply} />));
  await click("button.btn-primary.btn-xs");
  const [next, size] = update.mock.calls[0];
  expect(new Set(next.map((b: { name: string }) => b.name)).size).toBe(3);
  expect(size).toEqual({ width: 1604, height: 1192 });
  for (const value of ["", "64.5", "8193"]) {
    await change('input[type="number"]', value);
    expect(primary().disabled).toBe(true);
  }
});

it("appends presets after groups and existing frames, even when the same preset is used twice", async () => {
  const boards = [
    { id: "group-1", name: "Intro", x: 32, y: 0, width: 256, height: 280 },
    { id: "ab2", name: "Slide 1 · Cover", x: 300, y: 0, width: 256, height: 280 },
  ];
  const update = vi.fn().mockResolvedValue(undefined);
  const render = async (frames: typeof boards) =>
    act(async () => root.render(<ArtboardsDialog open artboards={frames} docWidth={8000} docHeight={1440}
      busy={false} onClose={close} onChangeArtboards={update} onBatchExportArtboards={apply} />));
  await render(boards);
  await click("button.btn-secondary.btn-xs");
  const [first, resize] = update.mock.calls[0];
  expect(first.slice(0, 2)).toEqual(boards);
  expect(first[2].x).toBe(636);
  expect(resize).toBeUndefined();
  await render(first);
  await click("button.btn-secondary.btn-xs");
  const [again] = update.mock.calls[1];
  expect(again).toHaveLength(8);
  expect(new Set(again.map((f: { id: string }) => f.id)).size).toBe(8);
  expect(new Set(again.map((f: { name: string }) => f.name)).size).toBe(8);
});

it("allows the last frame to end at 32768 but refuses any actual overflow", async () => {
  const frames = [{ id: "ab2", name: "Strip", x: 32560, y: 0, width: 64, height: 64 }];
  const update = vi.fn().mockResolvedValue(undefined);
  await act(async () => root.render(<ArtboardsDialog open artboards={frames} docWidth={32624} docHeight={1440}
    busy={false} onClose={close} onChangeArtboards={update} onBatchExportArtboards={apply} />));
  await change('input[type="number"]', "64");
  await click("button.btn-primary.btn-xs");
  expect(update.mock.calls[0]?.[1]).toEqual({ width: 32768, height: 1440 });
  await change('input[type="number"]', "65");
  await click("button.btn-primary.btn-xs");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("32,768");
  expect(update).toHaveBeenCalledTimes(1);
});

it("keeps the artboard dialog open when a resize or export fails", async () => {
  const frame = { id: "ab1", name: "Cover", x: 0, y: 0, width: 192, height: 256 };
  const update = vi.fn().mockRejectedValue(new Error("Canvas resize failed"));
  const batch = vi.fn().mockRejectedValue(new Error("Disk full"));
  await act(async () => root.render(<ArtboardsDialog open artboards={[frame]} docWidth={256} docHeight={256}
    busy={false} onClose={close} onChangeArtboards={update} onBatchExportArtboards={batch} />));
  await click("button.btn-primary.btn-xs");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Canvas resize failed");
  vi.mocked(open).mockResolvedValueOnce("/output");
  await click("button.btn-primary:not(.btn-xs)");
  expect(batch).toHaveBeenCalledWith("/output", "png");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Disk full");
  expect(close).not.toHaveBeenCalled();
});

it("switches a document palette to adaptive and only exports the current PNG-8 preview", async () => {
  const result = { original: "before", indexed: "after", bytes: 800, originalBytes: 5120, colors: 7 };
  const preview = vi.fn().mockResolvedValue(result);
  await act(async () => root.render(<SaveForWebDialog documentColors={16} busy={false} onClose={close} onPreview={preview} onExport={apply} />));
  await tick();
  expect(preview.mock.calls[0][0].palette).toBe("document");
  expect(container.querySelector<HTMLInputElement>("#sfw-colors")?.disabled).toBe(true);
  expect(container.querySelector<HTMLInputElement>("#sfw-colors")?.value).toBe("16");
  expect(container.querySelector<HTMLInputElement>('[type="number"]')?.value).toBe("16");
  expect(container.querySelectorAll("img")).toHaveLength(2);
  await change("#sfw-palette", "adaptive");
  await change('[type="number"]', "1");
  await tick();
  expect(primary().disabled).toBe(true);
  expect(preview).toHaveBeenCalledTimes(1);
  await change('[type="number"]', "7");
  await change("#sfw-dither", "pattern");
  expect(primary().disabled).toBe(true);
  await tick();
  expect(container.textContent).toContain("7 colors");
  await click(".btn-primary");
  expect(apply).toHaveBeenCalledWith({ palette: "adaptive", dither: "pattern", maxColors: 7,
    transparent: true, ditherAlpha: false, matteHex: "#ffffff" });
  expect(preview).toHaveBeenLastCalledWith(apply.mock.calls[0][0]);
  await change("#sfw-palette", "document");
  expect(container.querySelector<HTMLInputElement>('[type="number"]')?.value).toBe("16");
  expect(container.querySelector<HTMLSelectElement>("#sfw-dither")?.value).toBe("none");
  await change("#sfw-palette", "adaptive");
  expect(container.querySelector<HTMLInputElement>('[type="number"]')?.value).toBe("7");
  expect(container.querySelector<HTMLSelectElement>("#sfw-dither")?.value).toBe("pattern");
});

it("changes just the selected color table slot and keeps the original array intact", async () => {
  const colors = ["#000000", "#ffff00", "#dd4411"];
  await act(async () => root.render(<ColorTableDialog colors={colors} busy={false} onClose={close} onApply={apply} />));
  await click('[aria-label^="Index 1,"]');
  await change("#color-table-hex", "#123");
  expect(primary().disabled).toBe(true);
  await change("#color-table-hex", "#345678");
  await click(".btn-primary");
  expect(apply).toHaveBeenCalledWith(["#000000", "#345678", "#dd4411"]);
  expect(colors[1]).toBe("#ffff00");
});

it("validates selection radii and submits proportional transform settings without a radius", async () => {
  await act(async () => root.render(<SelectionOptionsDialog initial="smooth" busy={false}
    selection={{ x: 10, y: 20, width: 40, height: 20, empty: false }} onClose={close} onApply={apply} />));
  await change("#sel-radius", "201");
  expect(primary().disabled).toBe(true);
  await change("#sel-mode", "transform");
  await change("#sel-w", "80");
  await change("#sel-angle", "90");
  await click(".btn-primary");
  expect(apply).toHaveBeenCalledWith({ mode: "transform", width: 80, height: 40, angle: 90, offsetX: 0, offsetY: 0 });
});

it("keeps revert explicit and leaves the current document open on a read failure", async () => {
  apply.mockRejectedValueOnce(new Error("Could not reload the file."));
  await act(async () => root.render(<WorkflowDialog action="revert" busy={false} documentName="Art.xcf"
    destinations={[]} onClose={close} onApply={apply} />));
  expect(apply).not.toHaveBeenCalled();
  await click(".btn-primary");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not reload");
  expect(close).not.toHaveBeenCalled();
});

it("reports completed layer exports when the worker stops responding mid-batch", async () => {
  const layers = ["Art", "Caption", "Logo"].map(name => ({ name, id: name, kind: "layer" }));
  const setBusyCmd = vi.fn();
  const workspace = {
    selectedLayers: layers, setBusyCmd,
    doc: { document: "doc", incarnation: 1, session: "worker", revision: 7, layers },
  } as unknown as ToolsProps["w"];
  vi.mocked(open).mockResolvedValueOnce("/outputs");
  const invoke = vi.fn()
    .mockResolvedValueOnce("/outputs/Layers 2")
    .mockResolvedValueOnce({ ok: true, data: {} })
    .mockRejectedValueOnce(new Error("Worker disconnected"));
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  await act(async () => root.render(<ExportLayers w={workspace} b={{} as ToolsProps["b"]} close={close} />));
  await click("button.btn-primary");
  const report = container.querySelector('[role="status"]')!.textContent;
  expect(report).toContain("1 of 3");
  expect(report).toContain("/outputs/Layers 2");
  expect(report).toContain("Caption.png");
  expect(report).toContain("Worker disconnected");
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(setBusyCmd).toHaveBeenLastCalledWith(false);
});
