// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IndexedColorDialog } from "../components/IndexedColorDialog";
import type { DocumentSnapshot } from "../protocol";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

let root: Root;
let container: HTMLDivElement;
const apply = vi.fn();
const close = vi.fn();
const doc = {
  document: "D", incarnation: 3, session: "W", revision: 5, layers: [], precision: "u8-non-linear",
} as unknown as DocumentSnapshot;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; },
  });
  invoke.mockResolvedValue({ ok: true, data: { original: "before", indexed: "after", colors: ["#001122", "#ffeecc"] } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<IndexedColorDialog doc={doc} busy={false}
    onClose={close} onApply={apply} onOpenProfiles={vi.fn()} />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.resetAllMocks();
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
const convert = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;

it("previews only the latest settings and submits the same color count and dithering", async () => {
  await change("#indexed-count", "17");
  await change("#indexed-dither", "none");
  await click('input[type="checkbox"]');
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  const options = { palette: "adaptive", maxColors: 17, dither: "none",
    ditherAlpha: true, ditherText: false, removeUnused: false };
  expect(invoke).toHaveBeenCalledExactlyOnceWith("doc_command", expect.objectContaining({
    command: "image.previewIndexed", document: "D", baseRevision: 5, expectedSession: "W", arguments: options,
  }));
  expect(container.querySelector("img")?.src).toContain("after");
  await click(".segmented-mini button:first-child");
  expect(container.querySelector("img")?.src).toContain("before");
  expect(apply).not.toHaveBeenCalled();
  await act(async () => convert().click());
  expect(apply).toHaveBeenCalledExactlyOnceWith(options);
});

it("blocks invalid counts and custom colors, and cancels without committing", async () => {
  await change("#indexed-count", "257");
  expect(convert().disabled).toBe(true);
  await change("#indexed-palette", "custom");
  await change("#indexed-custom", "#000000 zzzzzz");
  expect(convert().disabled).toBe(true);
  await change("#indexed-custom", "#000000, 112233");
  expect(convert().disabled).toBe(false);
  await click(".dialog-footer .btn-ghost");
  expect(close).toHaveBeenCalledOnce();
  expect(apply).not.toHaveBeenCalled();
});

it("reuses the preview swatches as a fixed custom palette without an adaptive color limit", async () => {
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  await click(".indexed-preview .btn-xs");
  await act(async () => convert().click());
  expect(apply.mock.calls[0][0]).toMatchObject({ palette: "custom", colors: ["#001122", "#ffeecc"] });
  expect(apply.mock.calls[0][0]).not.toHaveProperty("maxColors");
});
