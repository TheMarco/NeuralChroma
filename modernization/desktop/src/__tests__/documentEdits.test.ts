import { afterEach, describe, expect, it, vi } from "vitest";
import { beginRangeDrag } from "../components/StudioSlider";
import { validRecipeFilename } from "../components/ExportRecipesDialog";
import { renderDepthU8 } from "../components/DepthStudioDialog";
import {
  docCommand, resetSkillRecorderPreviewState, setSkillRecorderHook, type RecordedSkillStep,
} from "../protocol";
import {
  BlendPreviewQueue, PendingTextUpdates, allowGroupModes, checkpointKey, latestDocument, needsSave, placementSummary,
  psdPasteArguments, restartDecision, restartSource, suggestedXcfPath,
} from "../utils/documentEdits";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const doc = { document: "doc-1", incarnation: 1, session: "worker-a", revision: 7 };

describe("engine restart and recovery", () => {
  it("asks before killing a worker if even one background tab needs protection", async () => {
    const cancel = vi.fn().mockResolvedValue(true);
    const clean = { snapshot: { dirty: false } };
    for (const tab of [
      { snapshot: { dirty: true } },
      { ...clean, uncertainDirty: true },
      { ...clean, recoveredFromCheckpoint: true },
    ]) {
      expect(await restartDecision([clean, tab].some(needsSave), false, cancel)).toBe("confirm");
    }
    expect(cancel).not.toHaveBeenCalled();
    expect(await restartDecision(true, true, cancel)).toBe("restart");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("does not restart automatically when cancellation fails", async () => {
    expect(await restartDecision(false, false, async () => false)).toBe("cancel-failed");
    expect(await restartDecision(true, true, async () => { throw Error("IPC"); })).toBe("cancel-failed");
  });

  it("ignores stale recovery after undo and distinguishes missing, current and outdated checkpoints", () => {
    const prev = { dirty: true, revision: 8, reopenPath: "/saved.xcf", checkpointRevision: 7 };
    const cp = { revision: 7, checkpointPath: "/recovery/copy.xcf" };
    expect(restartSource({ ...prev, dirty: false }, cp)).toMatchObject({ path: prev.reopenPath, lostEdits: false });
    const results = [
      restartSource(prev, cp),
      restartSource({ ...prev, reopenPath: "" }),
      restartSource({ ...prev, revision: 7 }, cp),
      restartSource({ ...prev, recoveredPath: cp.checkpointPath }, cp),
      restartSource({ ...prev, revision: 7, uncertainDirty: true }, cp),
    ];
    expect(results.map((s) => s.lostEdits)).toEqual([true, true, false, false, true]);
    expect(results[0].path).toBe(cp.checkpointPath);
    expect(results[1].path).toBe("");
    expect(checkpointKey(doc)).not.toBe(checkpointKey({ ...doc, session: "worker-b" }));
  });
});

describe("blend preview scheduling", () => {
  it.each([true, false])("restores slow A before hovering B (left picker first: %s)", async (leave) => {
    const queue = new BlendPreviewQueue();
    const other = { ...doc, document: "doc-2" };
    const layer = { id: "top", mode: "normal" };
    const sent: unknown[] = [];
    let release!: () => void;
    const slow = new Promise<void>((resolve) => { release = resolve; });
    queue.hover(doc, layer, "multiply");
    const drain = () => queue.drain(async ({ document, preview }) => {
      sent.push([document, preview]);
      if (sent.length === 1) await slow;
    });
    const done = drain();
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    if (leave) {
      queue.restore(doc);
      void drain();
      expect(queue.isHovering(doc)).toBe(false);
    }
    // Switching tabs must still see the in-flight hover or the queued leave.
    expect(queue.has(doc)).toBe(true);
    queue.restore(doc);
    queue.hover(other, layer, "screen");
    void drain();
    release();
    await done;
    expect(sent).toEqual([
      [doc.document, { layerId: "top", mode: "multiply", preview: true }],
      [doc.document, { restorePreview: true }],
      [other.document, { layerId: "top", mode: "screen", preview: true }],
    ]);
    expect(queue.has(doc)).toBe(false);
    expect(queue.isHovering(other)).toBe(true);
  });
});

describe("document edits", () => {
  it("reads successive placement revisions before React re-renders and ignores a reused id", () => {
    const latest = new Map<string, typeof doc>();
    const sent: number[] = [];
    for (let i = 0; i < 3; i++) {
      const current = latestDocument(doc, latest);
      sent.push(current.revision);
      latest.set(doc.document, { ...doc, revision: current.revision + 1 });
    }
    expect(sent).toEqual([7, 8, 9]);
    expect(latestDocument({ ...doc, incarnation: 2 }, latest).revision).toBe(7);
  });

  it("coalesces only edits to the same text layer, in first-pending order", () => {
    const queue = new PendingTextUpdates();
    queue.enqueue(doc, { layerId: "a", content: "before" });
    expect(queue.take()?.params.content).toBe("before");
    queue.enqueue(doc, { layerId: "a", content: "new", font: "Mono" });
    queue.enqueue(doc, { layerId: "b", fontSize: 16 });
    queue.enqueue({ ...doc, document: "doc-2" }, { layerId: "a", content: "other" });
    queue.enqueue(doc, { layerId: "a", content: "latest" });
    expect(queue.take()?.params).toEqual({ layerId: "a", content: "latest", font: "Mono" });
    expect(queue.take()?.params).toEqual({ layerId: "b", fontSize: 16 });
    expect(queue.take()).toMatchObject({ docId: "doc-2", params: { content: "other" } });
    expect(queue.take()).toBeUndefined();
  });

  it("offers pass-through only for all-group targets", () => {
    const group = { kind: "group" } as const;
    const layer = { kind: "layer" } as const;
    expect(allowGroupModes(group, [group, group])).toBe(true);
    expect(allowGroupModes(group, [group, layer])).toBe(false);
    expect(allowGroupModes(layer, [group])).toBe(false);
  });

  it("suggests only native uncompressed XCF names for recovered documents", () => {
    for (const path of ["art.xcf.gz", "art.xcfbz2", "art.xcf.xz", "art.png", "art", "art.xcf"]) {
      expect(suggestedXcfPath(path)).toBe("art.xcf");
    }
  });

  it("validates recipe filenames against the actual encoder including extension aliases", () => {
    for (const name of ["book.xcf", "book", "book.tif", "../book.png", "book.png "]) {
      expect(validRecipeFilename(name, "png")).toBe(false);
    }
    expect(validRecipeFilename("book.JPG", "jpeg")).toBe(true);
    expect(validRecipeFilename("book.tif", "tiff")).toBe(true);
    expect(validRecipeFilename("book.v2.png", "png")).toBe(true);
  });

  it("forwards the PSD profile only when present and reports partial placement", () => {
    const layer = { name: "Foreground", x: 1, y: 2, pngPath: "/layer.png" };
    expect(psdPasteArguments(layer, "g", "/p3.icc")).toMatchObject({ path: "/layer.png", iccPath: "/p3.icc" });
    expect(psdPasteArguments(layer, "g")).not.toHaveProperty("iccPath");
    const summary = placementSummary("Test", 3, ["Background: rejected"], []);
    expect(summary.warning).toBe(true);
    expect(summary.message).toContain("2 of 3");
    expect(summary.message).toContain("Background: rejected");
  });
});

describe("recorded gestures", () => {
  afterEach(() => {
    setSkillRecorderHook(null);
    resetSkillRecorderPreviewState();
    invoke.mockReset();
  });

  it("a stationary press and release dispatches no update or commit even over another track value", () => {
    const siblings = [0.3, 0.9];
    const update = vi.fn((value: number) => { siblings.fill(value); });
    const end = vi.fn();
    const drag = beginRangeDrag(50, 0.3, (x) => x / 100, { onChange: update, onEnd: end });
    drag.move(50);
    drag.finish(false);
    expect(update).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
    expect(siblings).toEqual([0.3, 0.9]);
    const moved = beginRangeDrag(50, 0.3, (x) => x / 100, { onChange: update, onEnd: end });
    moved.move(70);
    moved.finish(false);
    expect(siblings).toEqual([0.7, 0.7]);
    expect(end).toHaveBeenCalledWith(0.7);
  });

  it("keeps the final blend operation without hover state or dialog reads", async () => {
    const recorded: RecordedSkillStep[] = [];
    setSkillRecorderHook((step) => recorded.push(step));
    const opts = { document: doc.document, incarnation: 1, expectedSession: doc.session };
    const target = { layerId: "one", layerIds: ["two", "one"] };
    invoke.mockResolvedValue({ ok: true, data: {} });
    for (const command of ["layer.fillTile", "path.geometry", "paint.captureTip", "mask.setShow"]) {
      await docCommand(command, { ...opts, arguments: { layerId: "one" } });
    }
    await docCommand("layer.setMode", { ...opts, arguments: { ...target, mode: "screen", preview: true } });
    const args = { ...target, mode: "screen", baselineMode: "multiply" };
    await docCommand("layer.setMode", { ...opts, arguments: args });
    expect(args.baselineMode).toBe("multiply");
    expect(recorded.map(s => s.arguments)).toEqual([{ ...target, mode: "screen" }]);
    invoke.mockResolvedValueOnce({ ok: true, data: { committed: false } });
    await docCommand("layer.setMode", { ...opts, arguments: args });
    expect(recorded).toHaveLength(1);
  });

  it("does not replay a slider drag that finished at its starting opacity", async () => {
    const recorded: RecordedSkillStep[] = [];
    setSkillRecorderHook((step) => recorded.push(step));
    const opts = { document: doc.document, incarnation: 1, expectedSession: doc.session };
    invoke.mockResolvedValueOnce({ ok: true, data: { gestureId: "drag", baseline: 1 } })
      .mockResolvedValueOnce({ ok: true, data: { opacity: 0.2 } })
      .mockResolvedValueOnce({ ok: true, data: { opacity: 1 } })
      .mockResolvedValueOnce({ ok: true, data: { committed: false } });
    await docCommand("opacity.begin", { ...opts, arguments: { layerId: "one" } });
    for (const opacity of [0.2, 1]) {
      await docCommand("opacity.update", { ...opts, arguments: { gestureId: "drag", opacity } });
    }
    await docCommand("opacity.commit", { ...opts, arguments: { gestureId: "drag" } });
    expect(recorded).toEqual([]);
  });

  it("records the original target set and final opacity without a gesture id", async () => {
    const recorded: RecordedSkillStep[] = [];
    setSkillRecorderHook((step) => recorded.push(step));
    invoke.mockResolvedValue({ ok: true, data: { gestureId: "drag" } });
    const opts = { document: doc.document, incarnation: 1, expectedSession: doc.session };
    const layerIds = ["one", "two"];
    await docCommand("opacity.begin", { ...opts, arguments: { layerId: "one", layerIds } });
    layerIds.pop();
    for (const opacity of [0.2, 0.65]) {
      await docCommand("opacity.update", { ...opts, arguments: { gestureId: "drag", opacity } });
    }
    await docCommand("opacity.commit", { ...opts, arguments: { gestureId: "drag" } });
    expect(recorded).toHaveLength(1);
    expect(recorded[0].arguments).toEqual({ layerId: "one", layerIds: ["one", "two"], opacity: 0.65 });
  });
});

it("renders non-neutral U8 fog at full resolution on context loss, missing WebGL or failed readback", () => {
  const source = new Uint8ClampedArray([0, 0, 0, 255, 40, 80, 120, 128]);
  const depth = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);
  const params = {
    focusDepth: 0.5, aperture: 0, fogDensity: 0.5, fogColor: "#ffffff",
    lightIntensity: 0, lightX: 0, lightY: 0, lightColor: "#ffffff",
  };
  for (const gpu of [() => null, () => { throw Error("context lost"); }, () => new Uint8Array(0)]) {
    const out = renderDepthU8(gpu, () => source, 2, 1, () => depth, 2, 1, params);
    expect(Array.from(out)).toEqual([128, 128, 128, 255, 40, 80, 120, 128]);
  }
  const gpu = new Uint8Array(8);
  expect(renderDepthU8(() => gpu, () => { throw Error("unneeded CPU read"); }, 2, 1,
    () => depth, 2, 1, params)).toBe(gpu);
});
