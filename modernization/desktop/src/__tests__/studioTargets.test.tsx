// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChannelsStudioDialog } from "../components/ChannelsStudioDialog";
import { localDepthMapBytes } from "../protocol";
import { DepthStudioDialog } from "../components/DepthStudioDialog";
import { LiquifyStudioDialog } from "../components/LiquifyStudioDialog";
import { MeshWarpDialog } from "../components/MeshWarpDialog";
import { RelightStudioDialog } from "../components/RelightStudioDialog";
import { CreativeFxPluginDialog } from "../components/CreativeFxPluginDialog";
import { ColorWheelsAndPresetsDialog } from "../components/ColorWheelsAndPresetsDialog";
import { DevelopStudioDialog } from "../components/DevelopStudioDialog";
import { loadStudioSourceBuffer, type StudioSourceBuffer } from "../utils/studioPixelPipeline";

vi.mock("../utils/studioPixelPipeline", async (load) => ({
  ...await load<typeof import("../utils/studioPixelPipeline")>(),
  loadStudioSourceBuffer: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => "/reference.png" }));
vi.mock("../protocol", async (load) => ({
  ...await load<typeof import("../protocol")>(),
  pluginsList: async () => [],
  localDepthMapBytes: vi.fn(async () => ({ meta: {}, depthPng: new Uint8Array(), sourcePng: new Uint8Array() })),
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

for (const [name, Dialog] of [
  ["Channels", ChannelsStudioDialog],
  ["Depth", DepthStudioDialog],
  ["Liquify", LiquifyStudioDialog],
  ["Mesh Warp", MeshWarpDialog],
] as const) {
  it(name + " reloads the same layer only when the document revision changes", async () => {
    const webgl = name === "Liquify" || name === "Mesh Warp";
    const draw = vi.fn();
    if (webgl) {
      const gl = new Proxy({
        drawArrays: draw, NO_ERROR: 0, getError: () => 0, isContextLost: () => false,
        getExtension: () => ({ loseContext: vi.fn() }),
      }, { get: (obj, key) => Reflect.get(obj, key) ?? (() => ({})) });
      vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(gl as unknown as WebGL2RenderingContext);
    }
    const render = (revision: number) => root.render(<Dialog {...props} documentRevision={revision}
      onClose={vi.fn()} onCommit={vi.fn()} onApplyRgbaToLayer={vi.fn()} />);
    await act(async () => render(168));
    await act(async () => render(168));
    expect(load).toHaveBeenCalledTimes(1);
    const canvas = container.querySelector("canvas");
    draw.mockClear();
    load.mockResolvedValueOnce({ ...buffer("layer"), revision: 169 });
    await act(async () => render(169));
    expect(load).toHaveBeenCalledTimes(2);
    expect(load.mock.calls[1]).toEqual(load.mock.calls[0]);
    if (webgl) {
      if (name === "Liquify") {
        expect(container.querySelector("canvas")).toBe(canvas);
        expect(draw).toHaveBeenCalled();
        draw.mockClear();
        await act(async () => root.render(<Dialog {...props} layer={{ ...layer, id: "other" }}
          documentRevision={169} onClose={vi.fn()} onCommit={vi.fn()} />));
      }
      // Replacing the GL context must also replace the canvas.
      expect(container.querySelector("canvas")).not.toBe(canvas);
      expect(draw).toHaveBeenCalled();
    }
  });
}

function stubDepthImages() {
  vi.mocked(localDepthMapBytes).mockClear();
  vi.stubGlobal("Image", class {
    width = 2;
    height = 2;
    onload?: () => void;
    set src(_: string) { this.onload?.(); }
  });
  vi.stubGlobal("URL", { createObjectURL: () => "blob:image", revokeObjectURL: vi.fn() });
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(((kind: string) => kind === "2d" ? {
    drawImage: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray(16) }),
    createImageData: () => ({ data: new Uint8ClampedArray(16) }), putImageData: vi.fn(),
  } : null) as HTMLCanvasElement["getContext"]);
  return { meta: {}, sourcePng: new Uint8Array([1]), depthPng: new Uint8Array([2]) };
}

it("Depth reuses an estimate across unchanged revisions but sees full-resolution float edits", async () => {
  const result = stubDepthImages();
  const estimate = vi.mocked(localDepthMapBytes);
  estimate.mockResolvedValueOnce(result).mockResolvedValueOnce(result);
  const commit = vi.fn();
  const render = (rev: number) => root.render(<DepthStudioDialog {...props}
    documentRevision={rev} onClose={vi.fn()} onCommit={commit} />);
  await act(async () => render(168));
  load.mockResolvedValueOnce({ ...buffer("layer"), revision: 169 });
  await act(async () => render(169));
  expect(load).toHaveBeenCalledTimes(2);
  expect(estimate).toHaveBeenCalledTimes(1);
  await act(async () => button("Commit 3D Depth FX as New Layer")!.click());
  expect(commit).toHaveBeenCalledWith(expect.any(Float32Array), 2, 2, expect.any(String),
    { baseRevision: 169, expectedSession: "W1", component: "layer" });
  const changed = buffer("layer");
  changed.rgbaF32![0] += 0.0001;
  load.mockResolvedValueOnce({ ...changed, revision: 170 });
  await act(async () => render(170));
  expect(estimate).toHaveBeenCalledTimes(2);
});

it("Depth distinguishes the 16×16 #62110c and #baf3f8 FNV collision", async () => {
  const result = stubDepthImages();
  const estimate = vi.mocked(localDepthMapBytes).mockResolvedValueOnce(result).mockResolvedValueOnce(result);
  const renderColor = async (revision: number, rgb: number[]) => {
    const rgba8 = new Uint8ClampedArray(16 * 16 * 4);
    for (let i = 0; i < rgba8.length; i += 4) rgba8.set([...rgb, 255], i);
    load.mockResolvedValueOnce({ ...buffer("layer"), w: 16, h: 16, revision, bitDepth: 8, rgbaF32: null, rgba8 });
    await act(async () => root.render(<DepthStudioDialog {...props} documentRevision={revision}
      onClose={vi.fn()} onCommit={vi.fn()} />));
  };
  await renderColor(168, [0x62, 0x11, 0x0c]);
  await renderColor(169, [0xba, 0xf3, 0xf8]);
  expect(estimate).toHaveBeenCalledTimes(2);
});

it("Depth joins an identical pending estimate and commits against the latest revision", async () => {
  const result = stubDepthImages();
  const commit = vi.fn();
  let finish!: (result: Awaited<ReturnType<typeof localDepthMapBytes>>) => void;
  const estimate = vi.mocked(localDepthMapBytes).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const render = (rev: number) => root.render(<DepthStudioDialog {...props}
    documentRevision={rev} onClose={vi.fn()} onCommit={commit} />);
  await act(async () => render(168));
  load.mockResolvedValueOnce({ ...buffer("layer"), revision: 169 });
  await act(async () => render(169));
  expect(estimate).toHaveBeenCalledTimes(1);
  await act(async () => finish({ ...result, meta: { revision: 168, session: "W1" } }));
  await act(async () => button("Commit 3D Depth FX as New Layer")!.click());
  expect(commit).toHaveBeenCalledWith(expect.any(Float32Array), 2, 2, expect.any(String),
    { baseRevision: 169, expectedSession: "W1", component: "layer" });
});

function trackWebGL() {
  const calls = { bufferData: vi.fn(), texImage2D: vi.fn(), texSubImage2D: vi.fn(),
    uniform1i: vi.fn(), getUniformLocation: (_program: unknown, name: string) => name,
    NO_ERROR: 0, getError: () => 0, isContextLost: () => false,
    getExtension: () => ({ loseContext: vi.fn() }) };
  const gl = new Proxy(calls, { get: (obj, key) => Reflect.get(obj, key) ?? (() => ({})) });
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(gl as unknown as WebGL2RenderingContext);
  return calls;
}

it("Liquify keeps painting on the captured canvas and refreshes the texture only after pointerup", async () => {
  const gl = trackWebGL();
  const render = (revision: number) => root.render(<LiquifyStudioDialog {...props}
    documentRevision={revision} onClose={vi.fn()} onCommit={vi.fn()} />);
  await act(async () => render(168));
  const canvas = container.querySelector("canvas")!;
  Object.assign(canvas, { setPointerCapture: vi.fn(), hasPointerCapture: () => true,
    releasePointerCapture: vi.fn(), getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) });
  const pointer = (type: string, x: number) => act(async () => {
    canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: 50 }));
  });
  await pointer("pointerdown", 20);
  await pointer("pointermove", 25);
  await act(async () => render(169));
  await act(async () => render(170));
  expect(load).toHaveBeenCalledTimes(1);
  expect(container.querySelector("canvas")).toBe(canvas);
  gl.texSubImage2D.mockClear();
  gl.texImage2D.mockClear();
  await pointer("pointermove", 75);
  const field = gl.texSubImage2D.mock.lastCall!.at(-1) as Float32Array;
  expect(field.some((value) => value !== 0)).toBe(true);
  const before = field.slice();
  const refreshed = { ...buffer("layer"), revision: 170 };
  let finish!: (buf: StudioSourceBuffer) => void;
  load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await pointer("pointerup", 75);
  expect(load).toHaveBeenCalledTimes(2);
  const mesh = Array.from(container.querySelectorAll("label")).find(l => l.textContent?.includes("Show Displacement Mesh"))!;
  await act(async () => mesh.querySelector("input")!.click());
  gl.uniform1i.mockClear();
  await act(async () => finish(refreshed));
  expect(gl.uniform1i).toHaveBeenCalledWith("u_showMesh", 1);
  expect(gl.texImage2D).toHaveBeenCalledTimes(1);
  expect(gl.texImage2D.mock.lastCall!.at(-1)).toBe(refreshed.previewCanvas);
  expect(gl.texSubImage2D.mock.lastCall!.at(-1)).toEqual(before);
  expect(container.querySelector("canvas")).toBe(canvas);
});

it("Mesh Warp uses the live mesh on the first draw after an asynchronous revision reload", async () => {
  const gl = trackWebGL();
  const render = (revision: number) => root.render(<MeshWarpDialog {...props}
    documentRevision={revision} onClose={vi.fn()} onCommit={vi.fn()} />);
  await act(async () => render(168));
  let finish!: (buf: StudioSourceBuffer) => void;
  load.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await act(async () => render(169));
  await act(async () => button("Arch")!.click());
  gl.bufferData.mockClear();
  await act(async () => finish({ ...buffer("layer"), revision: 169 }));
  const vertices = gl.bufferData.mock.calls[0][1] as Float32Array;
  expect(vertices[1]).toBeCloseTo(0.08);
});

for (const [name, Dialog, label, size] of [
  ["Develop", DevelopStudioDialog, "Commit as New Layer", 520],
  ["Relight", RelightStudioDialog, "Commit as Relit Layer", 520],
  ["Creative FX", CreativeFxPluginDialog, "Commit as New Layer", 500],
] as const) {
  it(name + " retires the old buffer and reloads the same layer on a document edit", async () => {
    const onCommit = vi.fn();
    const render = (revision: number) => root.render(<Dialog {...props} documentRevision={revision}
      onClose={vi.fn()} onCommit={onCommit} />);
    await act(async () => render(168));
    expect(button(label)?.disabled).toBe(false);
    let finish!: (source: StudioSourceBuffer) => void;
    load.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await act(async () => render(169));
    expect(load).toHaveBeenCalledTimes(2);
    expect(button(label)?.disabled).toBe(true);
    await act(async () => finish({ ...buffer("layer"), revision: 169 }));
    await act(async () => button(label)!.click());
    expect(onCommit.mock.calls[0]).toContainEqual(expect.objectContaining({ baseRevision: 169 }));
  });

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

it("presets remain available after preview failure and share the synchronous commit and error guard", async () => {
  const apply = vi.fn(noop);
  const render = (id: string) => root.render(<ColorWheelsAndPresetsDialog {...colorProps}
    layer={{ ...layer, id }} onApplyPresetLut={apply} onAutoEnhance={apply} />);
  load.mockRejectedValueOnce(new Error("Could not load preview"));
  await act(async () => render("A"));
  expect(button("Teal & Orange")?.disabled).toBe(false);
  expect(button("ML Auto-Enhance")?.disabled).toBe(false);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Could not load preview");
  await act(async () => render("B"));
  await rejectDoubleClick(button("Teal & Orange")!, apply);
});

it("Color Studio reloads on revision changes and only Wheels waits for pixels", async () => {
  const apply = vi.fn(noop);
  const render = (revision: number) => root.render(<ColorWheelsAndPresetsDialog {...colorProps}
    documentRevision={revision} onApplyPresetLut={apply} onSuperResolution={apply}
    onAutoEnhance={apply} onMatchColor={apply} onApplyColorWheels={apply} />);
  await act(async () => render(168));
  let finish!: (source: StudioSourceBuffer) => void;
  load.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await act(async () => render(169));
  expect(load).toHaveBeenCalledTimes(2);
  await rejectDoubleClick(button("Teal & Orange")!, apply);
  expect(apply).toHaveBeenCalledWith("teal-orange", { expectedSession: "W1", component: "layer", baseRevision: 169 });
  await act(async () => button("Super-Res, Auto-Enhance & Match Color")!.click());
  await act(async () => button("Choose Reference Photo…")!.click());
  for (const label of ["Upscale Layer 2× Now", "Apple ML Auto-Enhance", "Transfer Color Mood to Layer"]) {
    apply.mockClear();
    await rejectDoubleClick(button(label)!, apply);
  }
  await act(async () => button("3-Way Color Wheels")!.click());
  expect(button("Apply Color Wheels")?.disabled).toBe(true);
  await act(async () => finish({ ...buffer("layer"), revision: 169 }));
  expect(button("Apply Color Wheels")?.disabled).toBe(false);
});

it.each(["compile", "link"])("Relight falls back to a new CPU canvas after shader %s failure", async (failure) => {
  const source = buffer("layer");
  source.rgbaF32 = source.previewRgbaF32 = null;
  load.mockResolvedValueOnce(source);
  const draw = vi.fn();
  const shaderCanvas = new Set<HTMLCanvasElement>();
  const gl = {
    createShader: () => ({}), shaderSource: vi.fn(), compileShader: vi.fn(),
    getShaderParameter: () => failure !== "compile", deleteShader: vi.fn(),
    createProgram: () => ({}), attachShader: vi.fn(), linkProgram: vi.fn(),
    getProgramParameter: () => false, deleteProgram: vi.fn(),
  };
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation((function (this: HTMLCanvasElement, kind: string) {
    if (kind === "webgl2") { shaderCanvas.add(this); return gl; }
    return kind === "2d" && !shaderCanvas.has(this) ? { putImageData: draw } : null;
  }) as unknown as HTMLCanvasElement["getContext"]);
  const onCommit = vi.fn();
  await act(async () => root.render(<RelightStudioDialog {...props} onClose={noop} onCommit={onCommit} />));
  expect(gl.linkProgram).toHaveBeenCalledTimes(failure === "compile" ? 0 : 1);
  expect(gl.deleteProgram).toHaveBeenCalledTimes(1);
  expect(draw).toHaveBeenCalled();
  expect(button("Apply to Layer")?.disabled).toBe(false);
  await act(async () => button("Apply to Layer")!.click());
  expect(onCommit).toHaveBeenCalledWith(expect.any(Uint8Array), 2, 2, undefined,
    expect.objectContaining({ baseRevision: 168 }));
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
