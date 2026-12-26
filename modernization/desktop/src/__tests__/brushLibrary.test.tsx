// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BrushLibraryDialog } from "../components/BrushLibraryDialog";
import { makeBrushPack, paintPreset, type LibraryBrush } from "../utils/brushLibrary";
import {
  demoPressure,
  planStrokeDabs,
  pressureResponse,
  scaleDiameterToPad,
  spacingStepPx,
  type ScratchSettings,
} from "../utils/tipPreview";

const tip = {
  name: "Nib", width: 2, height: 2, spacing: 0.1, sampled: true,
  mask: "/wAA/w==", dataUrl: "data:image/png;base64,AA==",
};

it("preserves real tip coverage and dynamics when browsing and editing a second-page preset", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const show = vi.fn();
  Object.assign(HTMLDialogElement.prototype, { showModal: show });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const pack = makeBrushPack("/tmp/Inks.abr", Array.from({ length: 53 }, (_, index) => ({ ...tip, name: "Nib " + index })));
  const select = vi.fn(async (_brush: LibraryBrush) => {});
  const click = (selector: string) => act(async () => container.querySelector<HTMLElement>(selector)!.click());
  async function change(selector: string, value: string) {
    const el = container.querySelector<HTMLInputElement>(selector)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  try {
    await act(async () => root.render(<BrushLibraryDialog brushes={pack} activeId={null} busy={false}
      onClose={vi.fn()} onImport={vi.fn()} onRound={vi.fn()} onSelect={select} onRemove={vi.fn()} />));
    expect(show).toHaveBeenCalled();
    expect(container.querySelectorAll("[data-brush-id]")).toHaveLength(48);
    await change("input[type=search]", "Nib 49");
    expect(container.querySelectorAll("[data-brush-id]")).toHaveLength(1);
    await change("input[type=search]", "");
    await click(".brush-lib-pager button:last-child");
    await click('[aria-label="Nib 49"]');
    await change("#brush-lib-name", "Fine dry nib");
    await change("#bl-spacing", "72");
    await change("#bl-scatter", "165");
    await change("#bl-sj", "40");
    await change("#bl-oj", "20");
    await click(".brush-lib-checks input");
    await click("details .brush-lib-checks input");
    await change("#bl-sizeMid", "64");
    await click(".brush-lib-footer .btn-primary");
    const saved = select.mock.calls[0][0];
    expect(saved).toMatchObject({ id: pack[49].id, name: "Fine dry nib", pack: "Inks" });
    expect(paintPreset(saved)).toEqual({
      sampled: true, width: 2, height: 2, mask: tip.mask, angle: 0, roundness: 100,
      spacing: 0.72, scatter: 165, sizeJitter: 40, opacityJitter: 20, pressureSize: true,
      transfer: { sizeMin: 0, sizeMid: 64, opacityMin: 0, opacityMid: 50, tiltAngle: true, tiltSize: false },
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    vi.unstubAllGlobals();
  }
});

it("only allows maskless presets when the importer explicitly identifies a generated tip", () => {
  expect(() => makeBrushPack("bad.abr", [{ ...tip, mask: null }])).toThrow(/mask/);
  const [round] = makeBrushPack("soft.abr", [{ ...tip, sampled: false, mask: null }]);
  expect(paintPreset(round)).not.toHaveProperty("mask");
});

const scratchSettings: ScratchSettings = {
  diameter: 40, spacing: 0.25, opacity: 0.8, angle: 15, roundness: 60,
  pressureSize: true, pressureOpacity: true,
  sizeMin: 0, sizeMid: 50, opacityMin: 0, opacityMid: 50,
};

it("bounds scratchpad dab planning and applies the simulated pressure curve", () => {
  expect(spacingStepPx(100, 0.25)).toBe(25);
  expect(spacingStepPx(0.5, 0.01)).toBe(1);
  expect(demoPressure(0)).toBe(0);
  expect(demoPressure(0.5)).toBeCloseTo(1);
  expect(demoPressure(1)).toBeCloseTo(0);
  expect(pressureResponse(0, 50, 0)).toBe(0);
  expect(pressureResponse(0, 50, 1)).toBe(1);
  expect(scaleDiameterToPad(1000, 320)).toBeLessThanOrEqual(160);
  const dabs = planStrokeDabs(100000, 1, scratchSettings, demoPressure);
  expect(dabs.length).toBeLessThanOrEqual(400);
  expect(dabs[Math.floor(dabs.length / 2)].size).toBeGreaterThan(dabs[0].size);
});

it("stars persist favorites and the scratchpad demos without touching the document", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  const show = vi.fn();
  Object.assign(HTMLDialogElement.prototype, { showModal: show });
  const calls: string[] = [];
  const fakeCtx = {
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
    fillStyle: "#000", globalAlpha: 1,
    fillRect() { calls.push("fillRect"); },
    drawImage() { calls.push("drawImage"); },
    beginPath() {}, arc() {}, fill() { calls.push("fill"); },
    createImageData(w: number, h: number) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
    putImageData() {},
    createRadialGradient() { return { addColorStop() {} }; },
  };
  const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
  const origGetContext = proto.getContext;
  proto.getContext = () => fakeCtx;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const pack = makeBrushPack("/tmp/Inks.abr", [0, 1, 2].map((i) => ({ ...tip, name: "Nib " + i })));
  const select = vi.fn(async (_brush: LibraryBrush) => {});
  const click = (selector: string) => act(async () => container.querySelector<HTMLElement>(selector)!.click());
  try {
    await act(async () => root.render(<BrushLibraryDialog brushes={pack} activeId={null} busy={false}
      onClose={vi.fn()} onImport={vi.fn()} onRound={vi.fn()} onSelect={select} onRemove={vi.fn()} />));
    await click('[aria-label="Star Nib 0"]');
    expect(JSON.parse(localStorage.getItem("nc-brush-favorites-v1")!)).toHaveLength(1);
    await click('input[aria-label="Show favorites only"]');
    expect(container.querySelectorAll("[data-brush-id]")).toHaveLength(1);
    await click('input[aria-label="Show favorites only"]');
    expect(container.querySelectorAll("[data-brush-id]")).toHaveLength(3);
    expect(container.querySelector(".brush-lib-pad")?.getAttribute("aria-label")).toMatch(/Nib 0/);
    await click(".brush-lib-demo");
    expect(calls).toContain("fillRect");
    expect(calls).toContain("drawImage");
    expect(container.querySelector(".brush-lib-pad-status")?.textContent).toMatch(/dabs/);
    await click(".brush-lib-clear");
    expect(container.querySelector(".brush-lib-pad-status")?.textContent).toMatch(/cleared/);
    await click('[aria-label="Nib 1"]');
    expect(container.querySelector(".brush-lib-pad-status")?.textContent).toBe("");
    expect(select).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    if (origGetContext) proto.getContext = origGetContext;
    else delete proto.getContext;
    localStorage.clear();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    vi.unstubAllGlobals();
  }
});
