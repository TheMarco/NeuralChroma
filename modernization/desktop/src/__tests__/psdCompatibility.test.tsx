// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { EffectsInspector } from "../components/EffectsInspector";
import { LayerStylesDialog } from "../components/LayerStylesDialog";
import { SmartFilterControls } from "../components/SmartFilterControls";
import { PhotoshopHandoff } from "../components/DeliveryTools";
import { PsdCompatibility } from "../components/PsdCompatibility";
import { placePsdLayer, placementAttributes, stagedImportFiles } from "../utils/documentEdits";
import type { DocumentSnapshot, ImportedPsdLayer, LayerNode } from "../protocol";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function layer(partial: Partial<LayerNode>): LayerNode {
  return {
    id: partial.id ?? Math.random().toString(36).slice(2),
    name: partial.name ?? "Layer",
    kind: partial.kind ?? "layer",
    offsetX: 0,
    offsetY: 0,
    width: 10,
    height: 10,
    opacity: 100,
    visible: true,
    lockContent: false,
    hasMask: false,
    maskId: null,
    maskLockContent: false,
    filters: partial.filters ?? [],
    children: partial.children ?? [],
    ...partial,
  } as LayerNode;
}

function docWith(layers: LayerNode[], precision = "float-non-linear"): DocumentSnapshot {
  return {
    document: "doc",
    incarnation: 1,
    revision: 1,
    path: "/tmp/test.xcf",
    name: "test.xcf",
    width: 100,
    height: 100,
    precision,
    dirty: false,
    dirtyCount: 0,
    warnings: [],
    history: { canUndo: false, undoLabel: null, canRedo: false, redoLabel: null, undoDepth: 0, redoDepth: 0 },
    layers,
  } as DocumentSnapshot;
}

it("lists nested per-layer limits, keeps summary visible, and warns on 32-bit reduction", async () => {
  const shape = layer({
    name: "Badge",
    shape: { kind: "rect", x: 0, y: 0, width: 8, height: 8, x1: 0, y1: 0, x2: 8, y2: 8, cornerRadius: 0, fillEnabled: true, fillHex: "#fff", strokeEnabled: false, strokeHex: "#000", strokeWidth: 0 },
  });
  const group = layer({ name: "Header", kind: "group", children: [shape] });
  const doc = docWith([group, layer({name: "Logo", smartObject: {
    id: "object", version: "v1", format: "xcf", sourceWidth: 50, sourceHeight: 40,
  } })]);

  await act(async () => {
    root.render(<PsdCompatibility doc={doc} bitDepth={16} />);
  });

  expect(container.textContent).toMatch(/PSD\/PSB preflight/);
  expect(container.textContent).toMatch(/32-bit document reduced to 16-bit/);
  expect(container.textContent).toMatch(/Keep the \.xcf as the master/);
  const details = container.querySelector("details");
  expect(details).not.toBeNull();
  expect(details!.textContent).toContain("Header / Badge");
  expect(details!.textContent).toContain("Embedded Smart Object · 50 × 40 px");
  expect(details!.textContent).toMatch(/raster preview/);
  expect(container.textContent).not.toMatch(/pixel-perfect|Adobe Photoshop will/i);
});

const preview: ImportedPsdLayer = {
  id: "1", kind: "layer", name: "Artwork", pngPath: "/preview.png", x: 2, y: 4, width: 16, height: 12,
  opacity: 1, visible: true, mode: "normal", clipped: false, maskDisabled: false,
};

it("restores embedded contents on the preview in its original group and cleans up both files", async () => {
  const source = { objectId: "object", version: "initial", format: "psd" as const, path: "/embedded.psd", sourceWidth: 32, sourceHeight: 24 };
  const item = { ...preview, smartObject: source };
  const snapshot = docWith([]);
  const calls: unknown[] = [];
  const result = await placePsdLayer(async (cmd, args) => {
    calls.push([cmd, args]);
    return { ok: true, data: cmd === "layer.pastePng" ? { snapshot, layerId: "new" } : { snapshot } };
  }, item, [], "folder");
  expect(calls).toEqual([
    ["layer.pastePng", expect.objectContaining({ parentId: "folder", path: "/preview.png", x: 2, y: 4 })],
    ["smart.attach", { ...source, layerId: "new" }],
  ]);
  expect(result.data?.layerId).toBe("new");
  expect(stagedImportFiles({ kind: "psd-layers", name: "file", width: 16, height: 12,
    layers: [item], formatLabel: "PSD" }, "/file.psd")).toEqual(["/preview.png", "/embedded.psd"]);
});

it.each([true, false])("uses editable type when available and preserves pixels on rejection (%s)", async (ok) => {
  const warnings: string[] = [];
  const calls: string[] = [];
  const text = { font: "Helvetica", fontSize: 12, colorHex: "#ffffff", content: "Hi", boxMode: "fixed" as const };
  await placePsdLayer(async (cmd, args) => {
    calls.push(cmd);
    if (cmd === "text.create") {
      expect(args).toMatchObject({ ...text, parentId: "folder", x: 2, y: 4, boxWidth: 16, boxHeight: 12 });
      if (!ok) return { ok: false, error: { message: "type unavailable" } };
    }
    return { ok: true, data: { snapshot: docWith([]), layerId: "new" } };
  }, { ...preview, text }, warnings, "folder");
  expect(calls).toEqual(ok ? ["text.create"] : ["text.create", "layer.pastePng"]);
  expect(warnings).toHaveLength(ok ? 0 : 1);
});

it("restores PSD Smart Filters in stack order with their own mask and the owner's layer style", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const blur = {
    name: "Blur", operation: "gegl:gaussian-blur", visible: true,
    properties: { stdDevX: 7, stdDevY: 7 }, opacity: 0.45, blendMode: "multiply",
  };
  const item = {
    ...preview, filterMaskPath: "/coverage.gray", maskPngPath: "/mask.png",
    styles: { blendIf: { enabled: true, thisLayer: [0, 5, 255, 255], underlying: [0, 0, 200, 210] } },
    smartFilters: [blur, { name: "Invert", operation: "gegl:invert-gamma", visible: false, properties: {} }],
  };
  const warnings: string[] = [];
  const placed = await placePsdLayer(async (cmd, args) => {
    calls.push([cmd, args]);
    return { ok: true, data: { snapshot: { ...docWith([]), revision: calls.length },
      layerId: cmd === "layer.pastePng" ? "owner" : "other", previewId: "preview", filterId: "fx" } };
  }, item, warnings);
  expect(warnings).toEqual([]);
  expect(placed.data?.layerId).toBe("owner");
  expect(placed.data?.snapshot?.revision).toBe(calls.length);
  expect(calls.filter(([cmd]) => cmd === "filter.previewBegin").map(([, args]) => args.name)).toEqual(["Invert", "Blur"]);
  expect(calls).toContainEqual(["filter.setVisible", { layerId: "owner", filterId: "fx", visible: false }]);
  expect(calls).toContainEqual(["filter.revise", { layerId: "owner", filterId: "fx", blendMode: "multiply", opacity: 0.45 }]);
  expect(calls.slice(-2)).toEqual([
    ["filter.mask", { layerId: "owner", action: "import", path: "/coverage.gray" }],
    ["layer.applyStyle", { layerId: "owner", styles: item.styles }],
  ]);
  expect(stagedImportFiles({ kind: "psd-layers", name: "file", width: 16, height: 12,
    layers: [item], formatLabel: "PSD" }, "/file.psd")).toEqual(["/preview.png", "/mask.png", "/coverage.gray"]);
});

it("restores a PSD adjustment with no pixel preview and revises individual curve channels", async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const channels = { red: [[0, 0.1], [1, 1]], green: [[0, 0], [1, 0.9]] };
  await placePsdLayer(async (cmd, args) => {
    calls.push([cmd, args]);
    return { ok: true, data: { snapshot: docWith([]), layerId: "adj", filterId: "fx" } };
  }, { ...preview, pngPath: "", adjustment: { kind: "curves", properties: { channels } } }, [], "group");
  expect(calls).toEqual([
    ["layer.addAdjustment", expect.objectContaining({ kind: "curves", parentId: "group" })],
    ["filter.revise", { layerId: "adj", filterId: "fx", properties: { channel: "red", points: channels.red } }],
    ["filter.revise", { layerId: "adj", filterId: "fx", properties: { channel: "green", points: channels.green } }],
  ]);
});

function changeField(label: string, value: string) {
  const field = container.querySelector<HTMLInputElement | HTMLSelectElement>('[aria-label="' + label + '"]')!;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!;
  setter.call(field, value);
  field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

function press(label: string) {
  const button = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
  expect(button?.disabled).toBe(false);
  button!.click();
}

it("edits Smart Filter blending independently of the PSD layer mask", async () => {
  const fx = { id: "fx", name: "Invert", operation: "gegl:invert-gamma", properties: {}, visible: true };
  const edit = vi.fn();
  const paint = vi.fn();
  await act(async () => root.render(<SmartFilterControls layer={layer({ id: "sky", filters: [fx], hasMask: true })}
    selected={fx} busy={false} hasSelection={true} onEdit={edit} onEditMask={paint} onSelect={vi.fn()} />));
  await act(async () => {
    changeField("Filter blend mode", "screen");
    changeField("Filter opacity", "45");
  });
  await act(async () => { press("Apply"); press("Paint Filter Mask"); press("From Selection"); });
  expect(edit.mock.calls).toEqual([
    ["filter.revise", { layerId: "sky", filterId: "fx", blendMode: "screen", opacity: 0.45 }],
    ["filter.mask", { layerId: "sky", action: "selection" }],
  ]);
  expect(paint).toHaveBeenCalledOnce();
});

it("saves and reapplies split Blend If endpoints for PSD styles", async () => {
  const apply = vi.fn().mockResolvedValue(undefined);
  const target = layer({ id: "type" });
  if (!HTMLDialogElement.prototype.showModal) {
    Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true; } });
    onTestFinished(() => { Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal"); });
  }
  const open = () => <LayerStylesDialog layer={target} open busy={false} onClose={vi.fn()} onApply={apply} />;
  localStorage.clear();
  await act(async () => root.render(open()));
  await act(async () => {
    changeField("This Layer Black start", "15");
    changeField("This Layer Black end", "50");
    changeField("Underlying Layer White end", "200");
    changeField("Preset name", "Soft fade");
  });
  await act(async () => press("Save Current as Preset"));
  await act(async () => root.render(null));
  await act(async () => root.render(open()));
  await act(async () => press("Soft fade"));
  await act(async () => press("Apply Layer Styles"));
  expect(apply).toHaveBeenCalledWith("type", expect.objectContaining({
    blendIf: { enabled: true, thisLayer: [15, 50, 255, 255], underlying: [0, 0, 200, 200] },
  }));
  localStorage.clear();
});

it("edits independent RGB Levels on a reopened PSD without replacing the other channels", async () => {
  const apply = vi.fn();
  const fx = { id: "levels", operation: "gimp:levels", name: "Levels", visible: true,
    properties: { gamma: 1.35, levelChannels: { red: { gamma: 0.8 }, blue: { outHigh: 0.6 } } } };
  await act(async () => root.render(<EffectsInspector layer={layer({ id: "sky", filters: [fx] })}
    selectedFilter={fx} busy={false} activePreviewId={null} previewLayerId={null} histogram={null}
    onRefreshHistogram={vi.fn()} onStartPreview={vi.fn()} onUpdatePreview={vi.fn()} onAbortPreview={vi.fn()}
    onCommitPreview={vi.fn()} onReviseFilter={apply} onClearSelectedFilter={vi.fn()} />));
  const gamma = () => container.querySelector<HTMLInputElement>("#lvl-gamma")!.value;
  expect(gamma()).toBe("1.35");
  await act(async () => changeField("Levels channel", "red"));
  expect(gamma()).toBe("0.8");
  await act(async () => changeField("Gamma", "1.7"));
  await act(async () => changeField("Levels channel", "blue"));
  expect(container.querySelector<HTMLInputElement>("#lvl-out-high")!.value).toBe("153");
  await act(async () => changeField("Levels channel", "value"));
  expect(gamma()).toBe("1.35");
  await act(async () => press("Update Levels"));
  expect(apply).toHaveBeenCalledWith("sky", "levels", expect.objectContaining({
    gamma: 1.35, levelChannels: { red: { gamma: 1.7 }, blue: { outHigh: 0.6 } },
  }));
});

it("keeps PSD RGB Blend If split handles separate when resetting one channel", async () => {
  const apply = vi.fn().mockResolvedValue(undefined);
  if (!HTMLDialogElement.prototype.showModal) {
    Object.assign(HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.open = true; } });
    onTestFinished(() => { Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal"); });
  }
  const neutral = [0, 0, 255, 255];
  const target = layer({ id: "print", styles: { blendIf: { enabled: true,
    thisLayer: neutral, underlying: neutral, channels: { green: { thisLayer: [0, 31, 255, 255], underlying: neutral } } } } });
  await act(async () => root.render(<LayerStylesDialog layer={target} open busy={false} onClose={vi.fn()} onApply={apply} />));
  await act(async () => changeField("Blend If channel", "red"));
  await act(async () => changeField("This Layer Black end", "47"));
  const handle = container.querySelector('[aria-label="This Layer Red Black end handle"]')!;
  await act(async () => { handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
  await act(async () => changeField("Blend If channel", "green"));
  await act(async () => press("Reset"));
  await act(async () => press("Apply Layer Styles"));
  expect(apply).toHaveBeenCalledWith("print", expect.objectContaining({
    blendIf: { enabled: true, thisLayer: neutral, underlying: neutral,
      channels: { red: { thisLayer: [0, 48, 255, 255], underlying: neutral } } },
  }));
});

it("places the linear float layer instead of its SDR preview and cleans up both", async () => {
  const item = { ...preview, floatPath: "/pixels.rgba" };
  const run = vi.fn(async () => ({ ok: true, data: { layerId: "hdr" } }));
  await placePsdLayer(run, item, [], "folder", "/profile.icc");
  expect(run).toHaveBeenCalledWith("layer.pastePng", expect.objectContaining({
    parentId: "folder", path: "/pixels.rgba", width: 16, height: 12, raw: true, linear: true, bitDepth: 32,
  }));
  expect(stagedImportFiles({ kind: "psd-layers", name: "file", width: 16, height: 12,
    layers: [item], formatLabel: "PSD" }, "/file.psd")).toEqual(["/preview.png", "/pixels.rgba"]);
});

it("links the imported contour to the new fill inside its artboard", async () => {
  const fillSource = { kind: "solid", color: "#225577" };
  const points = [[2, 2], [10, 2], [6, 10]].map(([x, y]) => ({
    x, y, handleInX: x, handleInY: y, handleOutX: x, handleOutY: y,
  }));
  const item = { ...preview, fillSource, vectorPath: { points, disabled: false } };
  const calls: unknown[] = [];
  const warnings: string[] = [];
  const run = async (cmd: string, args: Record<string, unknown>) => {
    calls.push([cmd, args]);
    return { ok: true, data: cmd === "path.create" ? { pathId: "outline" } : { layerId: "fill" } };
  };
  const created = await placePsdLayer(run, item, warnings, "card");
  await placementAttributes(run, () => {}, warnings).apply(item, created.data!.layerId!);
  expect(calls).toEqual([
    ["layer.fillSource", expect.objectContaining({ action: "create", parentId: "card", config: fillSource })],
    ["path.create", { name: "Artwork mask", closed: true, points }],
    ["path.vectorMask", { action: "link", layerId: "fill", pathId: "outline" }],
  ]);
  expect(warnings).toEqual([]);
});

it("defaults Photoshop Handoff to HDR and warns before reducing its depth", async () => {
  const modal = vi.fn();
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = modal;
  onTestFinished(() => { HTMLDialogElement.prototype.showModal = original; });
  await act(async () => root.render(<PhotoshopHandoff doc={docWith([], "float-linear")}
    busy={false} edit={vi.fn()} openPaths={vi.fn()} close={vi.fn()} />));
  const select = container.querySelector("select")!;
  expect(select.value).toBe("32");
  expect(container.textContent).not.toContain("reduced to");
  await act(async () => {
    select.value = "16";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(container.textContent).toContain("32-bit document reduced to 16-bit");
});
