// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SaveForWebDialog } from "../components/SaveForWebDialog";
import { ColorTableDialog } from "../components/ColorTableDialog";
import { SelectionOptionsDialog } from "../components/SelectionOptionsDialog";
import { WorkflowDialog } from "../components/WorkflowDialog";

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

it("switches a document palette to adaptive and only exports the current PNG-8 preview", async () => {
  const result = { original: "before", indexed: "after", bytes: 800, originalBytes: 5120, colors: 7 };
  const preview = vi.fn().mockResolvedValue(result);
  await act(async () => root.render(<SaveForWebDialog indexed busy={false} onClose={close} onPreview={preview} onExport={apply} />));
  await tick();
  expect(preview.mock.calls[0][0].palette).toBe("document");
  expect(container.querySelector<HTMLInputElement>("#sfw-colors")?.disabled).toBe(true);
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
