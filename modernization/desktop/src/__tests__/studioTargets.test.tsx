// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RelightStudioDialog } from "../components/RelightStudioDialog";
import { CreativeFxPluginDialog } from "../components/CreativeFxPluginDialog";
import { ColorWheelsAndPresetsDialog } from "../components/ColorWheelsAndPresetsDialog";
import { DevelopStudioDialog } from "../components/DevelopStudioDialog";
import { loadStudioSourceBuffer, type StudioSourceBuffer } from "../utils/studioPixelPipeline";

vi.mock("../utils/studioPixelPipeline", async (load) => ({
  ...await load<typeof import("../utils/studioPixelPipeline")>(),
  loadStudioSourceBuffer: vi.fn(),
}));
vi.mock("../protocol", async (load) => ({
  ...await load<typeof import("../protocol")>(),
  pluginsList: async () => [],
}));

const layer = {
  id: "portrait", name: "Portrait", kind: "layer" as const, visible: true, opacity: 1, mode: "normal",
  hasMask: true, maskId: "mask-1", maskDisabled: false, maskLockContent: false, clipping: false,
  lockContent: false, lockAlpha: false, lockPosition: false, width: 2, height: 2,
  offsetX: 0, offsetY: 0, filters: [], children: [],
};
const props = { open: true, documentId: "doc", workerSession: "W1", incarnation: 1, layer, busy: false };
const load = vi.mocked(loadStudioSourceBuffer);
let root: Root;
let container: HTMLDivElement;
const button = (label: string) => Array.from(container.querySelectorAll("button"))
  .find((b) => b.textContent?.trim() === label);

function buffer(component: "mask" | "layer"): StudioSourceBuffer {
  const value = component === "mask" ? 42 : 168;
  const bytes = new Uint8ClampedArray(16).fill(value);
  const floats = Float32Array.from(bytes, (v) => v / 255);
  return {
    w: 2, h: 2, pw: 2, ph: 2, offsetX: 0, offsetY: 0, bitDepth: 32,
    component, revision: value, session: "W1", rgba8: bytes, previewRgba: bytes,
    rgbaF32: floats, previewRgbaF32: floats, previewCanvas: document.createElement("canvas"),
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.stubGlobal("ImageData", class { constructor(public data: Uint8ClampedArray) {} });
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; },
  });
  const gl = new Proxy({}, { get: () => () => ({}) });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((kind: string) =>
    kind === "webgl2" ? gl : { putImageData: vi.fn() }) as HTMLCanvasElement["getContext"]);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,AAAA");
  load.mockReset().mockImplementation(async (...args) => buffer(args[5]!));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function selectTarget(value: string) {
  const select = container.querySelector<HTMLSelectElement>(".dialog-footer select")!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function rejectDoubleClick(action: HTMLButtonElement, commit: ReturnType<typeof vi.fn>) {
  let reject!: (reason: Error) => void;
  commit.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
  await act(async () => { action.click(); action.click(); });
  expect(commit).toHaveBeenCalledTimes(1);
  expect(action.disabled).toBe(true);
  await act(async () => reject(new Error("Revision changed")));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Revision changed");
  expect(action.disabled).toBe(false);
}

for (const [name, Dialog, label, size] of [
  ["Develop", DevelopStudioDialog, "Commit as New Layer", 520],
  ["Relight", RelightStudioDialog, "Commit as Relit Layer", 520],
  ["Creative FX", CreativeFxPluginDialog, "Commit as New Layer", 500],
] as const) {
  it(name + " switches mask/photo previews and commits only the loaded target once", async () => {
    const onCommit = vi.fn(async () => {});
    const onClose = vi.fn();
    await act(async () => root.render(<Dialog {...props} targetComponent="mask" onClose={onClose} onCommit={onCommit} />));
    expect(load).toHaveBeenCalledExactlyOnceWith("doc", 1, "W1", "portrait", size, "mask");
    expect(container.textContent).toContain("Editing Mask");
    expect(button(label)).toBeUndefined();
    await rejectDoubleClick(button("Apply to Mask")!, onCommit);
    expect(onCommit).toHaveBeenCalledWith(expect.any(Float32Array), 2, 2, undefined,
      { component: "mask", baseRevision: 42, expectedSession: "W1" });
    expect(onClose).not.toHaveBeenCalled();
    await selectTarget("layer");
    expect(load).toHaveBeenLastCalledWith("doc", 1, "W1", "portrait", size, "layer");
    expect(container.textContent).not.toContain("Editing Mask");
    expect(button("Apply to Mask")).toBeUndefined();
    expect(button("Apply to Layer")).toBeUndefined();
    await act(async () => button(label)!.click());
    expect(onCommit).toHaveBeenLastCalledWith(expect.any(Float32Array), 2, 2, expect.any(String),
      { component: "layer", baseRevision: 168, expectedSession: "W1" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it(name + " keeps both actions for a layer and ignores superseded preview loads", async () => {
    const onCommit = vi.fn(async () => {});
    const render = (targetComponent: "mask" | "layer") =>
      root.render(<Dialog {...props} targetComponent={targetComponent} onClose={vi.fn()} onCommit={onCommit} />);
    await act(async () => render("mask"));
    let finish!: (source: StudioSourceBuffer) => void;
    load.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await selectTarget("layer");
    expect(button(label)?.disabled).toBe(true);
    await selectTarget("mask");
    await act(async () => finish(buffer("layer")));
    expect(container.textContent).toContain("Editing Mask");
    await act(async () => button("Apply to Mask")!.click());
    expect(onCommit.mock.calls[0]).toContainEqual(expect.objectContaining({ component: "mask", baseRevision: 42 }));
    await act(async () => render("layer"));
    expect(container.querySelector(".dialog-footer select")).toBeNull();
    expect(button(label)?.disabled).toBe(false);
    await act(async () => button("Apply to Layer")!.click());
    await act(async () => button(label)!.click());
    expect(onCommit).toHaveBeenNthCalledWith(2, expect.any(Float32Array), 2, 2, undefined,
      expect.objectContaining({ component: "layer", baseRevision: 168 }));
    expect(onCommit).toHaveBeenNthCalledWith(3, expect.any(Float32Array), 2, 2, expect.any(String),
      expect.objectContaining({ component: "layer", baseRevision: 168 }));
    expect(load.mock.calls.map((args) => args[5])).toEqual(["mask", "layer", "mask", "layer"]);
  });
}

it("Color Wheels switches source and guards against duplicate and rejected mask commits", async () => {
  const onApply = vi.fn(async () => {});
  const noop = async () => {};
  const onClose = vi.fn();
  await act(async () => root.render(<ColorWheelsAndPresetsDialog {...props} initialTab="wheels"
    targetComponent="mask" onClose={onClose} onApplyPresetLut={noop} onAutoEnhance={noop}
    onSuperResolution={noop} onMatchColor={noop} onApplyColorWheels={onApply} />));
  expect(load).toHaveBeenCalledExactlyOnceWith("doc", 1, "W1", "portrait", 320, "layer");
  expect(container.textContent).not.toContain("Editing Mask");
  await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(load).toHaveBeenLastCalledWith("doc", 1, "W1", "portrait", 320, "mask");
  expect(container.textContent).toContain("Editing Mask");
  await rejectDoubleClick(button("Apply Color Wheels")!, onApply);
  expect(onClose).not.toHaveBeenCalled();
  expect(onApply).toHaveBeenCalledWith(expect.any(Float32Array), 2, 2, false,
    { component: "mask", baseRevision: 42, expectedSession: "W1" });
  await act(async () => button("Apply Color Wheels")!.click());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledTimes(2);
});

it("Develop blocks commits when a switched preview fails or returns the wrong component", async () => {
  const onCommit = vi.fn(async () => {});
  await act(async () => root.render(<DevelopStudioDialog {...props} targetComponent="mask"
    onClose={vi.fn()} onCommit={onCommit} />));
  load.mockRejectedValueOnce(new Error("Preview unavailable"));
  await selectTarget("layer");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Preview unavailable");
  expect(button("Commit as New Layer")?.disabled).toBe(true);
  load.mockResolvedValueOnce(buffer("layer"));
  await selectTarget("mask");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("preview source changed");
  expect(button("Apply to Mask")?.disabled).toBe(true);
  expect(onCommit).not.toHaveBeenCalled();
});

const noop = async () => {};
const colorProps = {
  ...props, onAutoEnhance: noop, onSuperResolution: noop, onMatchColor: noop,
  onApplyPresetLut: noop, onApplyColorWheels: noop, onClose: noop,
};

for (const [tab, label] of [["wheels", "Apply Color Wheels"], ["presets", "Teal & Orange"]] as const) {
  it(tab + " rejects a different layer's source even before passive effects run", async () => {
    const apply = vi.fn(async (..._args: unknown[]) => {});
    let disabled: boolean | undefined;
    function SwitchLayer({ id }: { id: string }) {
      // A layout effect runs after B's DOM commits but before its passive loader.
      useLayoutEffect(() => {
        if (id === "B") {
          disabled = button(label)?.disabled;
          button(label)?.click();
        }
      }, [id]);
      return <ColorWheelsAndPresetsDialog {...colorProps} initialTab={tab}
        layer={{ ...layer, id }} onApplyPresetLut={apply} onApplyColorWheels={apply} />;
    }
    await act(async () => root.render(<SwitchLayer id="A" />));
    expect(button(label)?.disabled).toBe(false);
    let finish!: (source: StudioSourceBuffer) => void;
    load.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await act(async () => root.render(<SwitchLayer id="B" />));
    expect(disabled).toBe(true);
    expect(apply).not.toHaveBeenCalled();
    const next = buffer("layer");
    next.rgbaF32!.fill(0.25);
    await act(async () => finish(next));
    await act(async () => button(label)!.click());
    expect(apply).toHaveBeenCalledTimes(1);
    if (tab === "wheels") expect(apply.mock.calls[0][0]).toEqual(next.rgbaF32);
    else expect(apply).toHaveBeenCalledWith("teal-orange",
      { expectedSession: "W1", component: "layer", baseRevision: 168 });
  });
}

it("presets require a ready preview and share the synchronous commit and error guard", async () => {
  const apply = vi.fn(noop);
  const render = (id: string) => root.render(<ColorWheelsAndPresetsDialog {...colorProps}
    layer={{ ...layer, id }} onApplyPresetLut={apply} onAutoEnhance={apply} />);
  load.mockRejectedValueOnce(new Error("Could not load preview"));
  await act(async () => render("A"));
  expect(button("Teal & Orange")?.disabled).toBe(true);
  expect(button("ML Auto-Enhance")?.disabled).toBe(true);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not load preview");
  await act(async () => render("B"));
  await rejectDoubleClick(button("Teal & Orange")!, apply);
});

for (const failure of [false, true]) {
  it("isolates a reopened studio from an old " + (failure ? "rejection" : "success"), async () => {
    let finish!: () => void;
    const onCommit = vi.fn(() => new Promise<void>((resolve, reject) => {
      finish = () => failure ? reject(new Error("old error")) : resolve();
    }));
    const onClose = vi.fn();
    const render = (open: boolean, id: string) => root.render(<DevelopStudioDialog {...props}
      layer={{ ...layer, id }} open={open} onClose={onClose} onCommit={onCommit} />);
    await act(async () => render(true, "A"));
    await act(async () => button("Apply to Layer")!.click());
    await act(async () => render(false, "A"));
    await act(async () => render(true, "C"));
    expect(button("Apply to Layer")!.disabled).toBe(false);
    await act(async () => finish());
    expect(onClose).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(button("Apply to Layer")!.disabled).toBe(false);
  });
}

it("Creative FX runs the kernel on HDR red before display clamping", async () => {
  const source = buffer("layer");
  source.rgbaF32![0] = 2;
  source.previewRgba[0] = 255;
  load.mockResolvedValueOnce(source);
  const draw = vi.fn();
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation((() =>
    ({ putImageData: draw })) as unknown as HTMLCanvasElement["getContext"]);
  const onCommit = vi.fn();
  await act(async () => root.render(<CreativeFxPluginDialog {...props} onClose={noop} onCommit={onCommit} />));
  await act(async () => button("Plugin SDK 2.0 (0)")!.click());
  const kernel = container.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(kernel, "return [r * 0.5, g, b, a];");
    kernel.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(draw.mock.calls.at(-1)![0].data[0]).toBe(255);
  await act(async () => button("Apply to Layer")!.click());
  expect(onCommit.mock.calls[0][0][0] * 255).toBe(255);
});

for (const cpu of [true, false]) {
  it("Relight without WebGL2 " + (cpu ? "renders on CPU" : "blocks a blank preview"), async () => {
    const draw = vi.fn();
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(((kind: string) =>
      cpu && kind === "2d" ? { putImageData: draw } : null) as HTMLCanvasElement["getContext"]);
    const onCommit = vi.fn();
    await act(async () => root.render(<RelightStudioDialog {...props} onClose={noop} onCommit={onCommit} />));
    expect(button("Apply to Layer")?.disabled).toBe(!cpu);
    await act(async () => button("Apply to Layer")!.click());
    if (cpu) {
      expect(draw).toHaveBeenCalled();
      expect(onCommit).toHaveBeenCalledTimes(1);
    } else {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("relight preview");
      expect(onCommit).not.toHaveBeenCalled();
    }
  });
}

for (const failure of [false, true]) {
  it("Creative FX keeps an in-flight mask pipeline guarded through preview changes and " +
    (failure ? "shows its error" : "closes on success"), async () => {
    let finish!: () => void;
    const run = vi.fn(() => new Promise<void>((resolve, reject) => {
      finish = () => failure ? reject(new Error("Pipeline rejected")) : resolve();
    }));
    const close = vi.fn();
    const render = (id: string) => root.render(<CreativeFxPluginDialog {...props}
      layer={{ ...layer, id }} targetComponent="mask" onClose={close} onCommit={noop} onRunPipelineSteps={run} />);
    await act(async () => render("A"));
    await act(async () => button("Plugin SDK 2.0 (0)")!.click());
    await act(async () => button("Editorial Glow Pipeline")!.click());
    const launch = () => button("Run Pipeline on Document")!;
    await act(async () => launch().click());
    expect(run).toHaveBeenCalledTimes(1);
    for (const label of ["10 Pro FX", "Plugin SDK 2.0 (0)", "Cinema Colorist"]) {
      expect(button(label)?.disabled).toBe(true);
      await act(async () => button(label)!.click());
    }
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Plugin type"]')!.disabled).toBe(true);
    // An external snapshot may refresh the preview even with the tabs locked.
    await act(async () => render("B"));
    expect(launch().disabled).toBe(true);
    await act(async () => launch().click());
    expect(run).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(close).toHaveBeenCalledTimes(failure ? 0 : 1);
    if (failure) {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("Pipeline rejected");
      expect(launch().disabled).toBe(false);
    }
  });
}

it("Relight uses unclipped HDR samples even when WebGL2 is available", async () => {
  const source = buffer("layer");
  for (let i = 0; i < 16; i += 4) {
    source.rgbaF32!.set([2, 0, 0, 1], i);
    source.previewRgba.set([255, 0, 0, 255], i);
  }
  load.mockResolvedValueOnce(source);
  const draw = vi.fn();
  const gl = new Proxy({}, { get: () => () => ({}) });
  const getContext = vi.mocked(HTMLCanvasElement.prototype.getContext);
  getContext.mockImplementation(((kind: string) =>
    kind === "webgl2" ? gl : { putImageData: draw }) as HTMLCanvasElement["getContext"]);
  const onCommit = vi.fn();
  await act(async () => root.render(<RelightStudioDialog {...props} onClose={noop} onCommit={onCommit} />));
  for (const label of ["KEY", "RIM", "FILL"]) {
    await act(async () => button(label)!.click());
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  }
  const ambient = Array.from(container.querySelectorAll("label"))
    .find((l) => l.textContent?.includes("Ambient Shadow Fill"))!.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(ambient, "0.25");
    ambient.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(getContext.mock.calls.some(([kind]) => kind === "webgl2")).toBe(false);
  expect(Array.from(draw.mock.calls.at(-1)![0].data.slice(0, 4))).toEqual([128, 0, 0, 255]);
  await act(async () => button("Apply to Layer")!.click());
  expect(Array.from(onCommit.mock.calls[0][0].slice(0, 4))).toEqual([0.5, 0, 0, 1]);
});

it("Relight CPU normal inspection preserves opaque black and partial source alpha", async () => {
  const source = buffer("layer");
  source.rgbaF32 = source.previewRgbaF32 = null;
  source.previewRgba.fill(0);
  source.previewRgba[3] = 255;
  source.previewRgba[7] = 67;
  load.mockResolvedValueOnce(source);
  const draw = vi.fn();
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(((kind: string) =>
    kind === "2d" ? { putImageData: draw } : null) as HTMLCanvasElement["getContext"]);
  await act(async () => root.render(<RelightStudioDialog {...props} onClose={noop} onCommit={noop} />));
  await act(async () => button("Inspect Normal Map")!.click());
  expect(Array.from(draw.mock.calls.at(-1)![0].data.slice(0, 12))).toEqual([
    128, 128, 255, 255, 128, 128, 255, 67, 128, 128, 255, 0,
  ]);
});

it("Creative FX exposes recovery inside a stalled modal without admitting another run", async () => {
  let finish!: () => void;
  const run = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const close = vi.fn();
  const recover = vi.fn();
  const render = (open: boolean, slow: boolean) => root.render(<CreativeFxPluginDialog {...props}
    open={open} busy={slow} onClose={close} onCommit={noop} onRunPipelineSteps={run}
    onRecover={slow ? recover : undefined} />);
  await act(async () => render(true, false));
  await act(async () => button("Plugin SDK 2.0 (0)")!.click());
  await act(async () => button("Editorial Glow Pipeline")!.click());
  const launch = button("Run Pipeline on Document")!;
  await act(async () => { launch.click(); launch.click(); });
  expect(run).toHaveBeenCalledTimes(1);
  const dialog = container.querySelector("dialog")!;
  await act(async () => { dialog.dispatchEvent(new Event("cancel", { cancelable: true })); });
  expect(close).not.toHaveBeenCalled();
  await act(async () => render(true, true));
  const recovery = button("Cancel & Recover")!;
  expect(dialog.contains(recovery)).toBe(true);
  expect(launch.disabled).toBe(true);
  await act(async () => recovery.click());
  expect(recover).toHaveBeenCalledTimes(1);
  await act(async () => render(false, false));
  expect(dialog.open).toBe(false);
  await act(async () => render(true, false));
  await act(async () => finish());
  expect(close).not.toHaveBeenCalled();
  expect(run).toHaveBeenCalledTimes(1);
});

it("Relight normal inspection retains gradients between clipped HDR whites", async () => {
  const source = buffer("layer");
  source.previewRgba.fill(255);
  source.previewRgbaF32 = new Float32Array([1,1,1,1, 2,2,2,1, 1,1,1,1, 2,2,2,1]);
  load.mockResolvedValueOnce(source);
  const draw = vi.fn();
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(((kind: string) =>
    kind === "2d" ? { putImageData: draw } : null) as HTMLCanvasElement["getContext"]);
  await act(async () => root.render(<RelightStudioDialog {...props} onClose={noop} onCommit={noop} />));
  await act(async () => button("Inspect Normal Map")!.click());
  const [x, y, z, alpha] = draw.mock.calls.at(-1)![0].data;
  expect(x).toBeLessThan(128);
  expect(y).toBe(128);
  expect(z).toBeLessThan(255);
  expect(alpha).toBe(255);
});
