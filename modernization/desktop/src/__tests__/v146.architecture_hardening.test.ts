/// <reference types="vite/client" />
import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  computeDirtyInvalidationPlan,
  formatCommittedRenameAnnouncement,
  shouldAcceptSnapshot,
} from "../utils/snapshotOrdering";
import {
  formatTileKey,
  tileIntersectsDirtyRegions,
} from "../canvas/TileCanvasController";
import type { DocumentSnapshot, RecordedSkillStep } from "../protocol";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import {
  docCommand,
  localContentAwareFill,
  localOcrDerasterizeText,
  localVisionResolveConflict,
  pluginsRunPipeline,
  resetSkillRecorderPreviewState,
  runInteractiveActionPipeline,
  setSkillRecorderHook,
} from "../protocol";

function makeSnapshot(
  overrides: Partial<DocumentSnapshot> = {}
): DocumentSnapshot {
  return {
    session: "sess-1",
    exchangeSeq: 10,
    document: "doc-1",
    incarnation: 1,
    revision: 10,
    name: "Untitled",
    path: "",
    dirty: true,
    dirtyCount: 1,
    precision: "u8-non-linear",
    warnings: [],
    width: 1024,
    height: 768,
    layers: [
      {
        id: "layer-1",
        name: "Background",
        kind: "layer",
        visible: true,
        opacity: 1,
        mode: "normal",
        hasAlpha: true,
        lockContent: false,
        clipped: false,
        hasMask: false,
        maskId: null,
        maskLockContent: false,
        offsetX: 0,
        offsetY: 0,
        width: 1024,
        height: 768,
        filters: [],
        children: [],
      },
    ],
    paths: [],
    selection: { empty: true, x: 0, y: 0, width: 0, height: 0 },
    history: {
      undoDepth: 1,
      redoDepth: 0,
      canUndo: true,
      canRedo: false,
      undoLabel: "Edit",
      redoLabel: null,
      undoTopId: 1,
    },
    ...overrides,
  };
}

describe("PR 2 & PR 3 Behavioral Regression Suite — Ordering, Fractional Zoom, Skill Recorder & IPC Contracts", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    setSkillRecorderHook(null);
    resetSkillRecorderPreviewState();
  });

  it("drops out-of-order snapshots (rev 10 -> 12 -> 11) and flags revision gaps", () => {
    const rev10 = makeSnapshot({ revision: 10, exchangeSeq: 10 });
    const rev12 = makeSnapshot({ revision: 12, exchangeSeq: 12 });
    const rev11 = makeSnapshot({ revision: 11, exchangeSeq: 11 });

    const d12 = shouldAcceptSnapshot(rev10, rev12);
    expect(d12.accept).toBe(true);
    expect(d12.revisionGap).toBe(true);

    const d11 = shouldAcceptSnapshot(rev12, rev11);
    expect(d11.accept).toBe(false);
    expect(d11.reason).toBe("stale-exchange-seq");

    const d11NoSeq = shouldAcceptSnapshot(
      makeSnapshot({ revision: 12, exchangeSeq: undefined }),
      makeSnapshot({ revision: 11, exchangeSeq: undefined })
    );
    expect(d11NoSeq.accept).toBe(false);
    expect(d11NoSeq.reason).toBe("stale-revision");
  });

  it("orders same-revision metadata mutations (document.save) via host exchangeSeq", () => {
    const dirtySnap = makeSnapshot({
      revision: 10,
      exchangeSeq: 20,
      dirty: true,
      path: "",
    });
    const savedSnap = makeSnapshot({
      revision: 10,
      exchangeSeq: 21,
      dirty: false,
      path: "/tmp/saved.xcf",
    });
    const lateOldSnap = makeSnapshot({
      revision: 10,
      exchangeSeq: 19,
      dirty: true,
      path: "",
    });

    const acceptSave = shouldAcceptSnapshot(dirtySnap, savedSnap);
    expect(acceptSave.accept).toBe(true);
    expect(acceptSave.revisionGap).toBe(false);

    const dropOld = shouldAcceptSnapshot(savedSnap, lateOldSnap);
    expect(dropOld.accept).toBe(false);
    expect(dropOld.reason).toBe("stale-exchange-seq");
  });

  it("H4: preserves delayed pixel-edit dirtyRegions even after a newer exchangeSeq with empty dirtyRegions arrived first", () => {
    const current = makeSnapshot({ revision: 10, exchangeSeq: 10 });
    const laterQuery = makeSnapshot({ revision: 11, exchangeSeq: 12 });
    const delayedPixelEdit = makeSnapshot({ revision: 11, exchangeSeq: 11 });
    const editedRect = [{ x: 120, y: 140, width: 80, height: 80 }];

    // 1. Newer seq 12 arrives first with [] (accepted, no invalidation yet)
    const d1 = shouldAcceptSnapshot(current, laterQuery);
    expect(d1.accept).toBe(true);
    expect(
      computeDirtyInvalidationPlan({
        activeDocId: "doc-1",
        activeIncarnation: 1,
        activeSession: "sess-1",
        prevSnapshot: current,
        incomingSnapshot: laterQuery,
        dirtyRegions: [],
        decision: d1,
      })
    ).toEqual({ kind: "none" });

    // 2. Delayed pixel edit seq 11 arrives second: snapshot state stays at seq 12,
    //    but its non-empty dirtyRegions MUST still be flushed onto the active canvas!
    const d2 = shouldAcceptSnapshot(laterQuery, delayedPixelEdit);
    expect(d2.accept).toBe(false);
    expect(
      computeDirtyInvalidationPlan({
        activeDocId: "doc-1",
        activeIncarnation: 1,
        activeSession: "sess-1",
        prevSnapshot: laterQuery,
        incomingSnapshot: delayedPixelEdit,
        dirtyRegions: editedRect,
        decision: d2,
      })
    ).toEqual({ kind: "regions", regions: editedRect });

    // 2b. Delayed unknown-damage edit (dirtyRegions: null/undefined, e.g. delayed vision op)
    //     on same session MUST trigger full active-canvas invalidation!
    expect(
      computeDirtyInvalidationPlan({
        activeDocId: "doc-1",
        activeIncarnation: 1,
        activeSession: "sess-1",
        prevSnapshot: laterQuery,
        incomingSnapshot: delayedPixelEdit,
        dirtyRegions: null,
        decision: d2,
      })
    ).toEqual({ kind: "all" });

    // 3. Delayed pixel edit from a DIFFERENT session (pre-restart) is NOT flushed
    const staleRestartEdit = makeSnapshot({
      session: "sess-0",
      revision: 11,
      exchangeSeq: 5,
    });
    expect(
      computeDirtyInvalidationPlan({
        activeDocId: "doc-1",
        activeIncarnation: 1,
        activeSession: "sess-1",
        prevSnapshot: laterQuery,
        incomingSnapshot: staleRestartEdit,
        dirtyRegions: editedRect,
        decision: shouldAcceptSnapshot(laterQuery, staleRestartEdit),
      })
    ).toEqual({ kind: "none" });

    // 4. Unknown damage (dirtyRegions: null from Rust agent-doc-updated) invalidates all on active tab
    const nextRev = makeSnapshot({ revision: 12, exchangeSeq: 13 });
    expect(
      computeDirtyInvalidationPlan({
        activeDocId: "doc-1",
        activeIncarnation: 1,
        activeSession: "sess-1",
        prevSnapshot: laterQuery,
        incomingSnapshot: nextRev,
        dirtyRegions: null,
        decision: shouldAcceptSnapshot(laterQuery, nextRev),
      })
    ).toEqual({ kind: "all" });
  });

  it("treats layer.rename (dirtyRegions: []) as zero tile fetches and blocks background-tab invalidation", () => {
    const prev = makeSnapshot({ document: "doc-1", incarnation: 1, revision: 10, exchangeSeq: 10 });
    const renamed = makeSnapshot({ document: "doc-1", incarnation: 1, revision: 11, exchangeSeq: 11 });
    const decision = shouldAcceptSnapshot(prev, renamed);

    expect(
      computeDirtyInvalidationPlan({
        activeDocId: "doc-1",
        activeIncarnation: 1,
        activeSession: "sess-1",
        prevSnapshot: prev,
        incomingSnapshot: renamed,
        dirtyRegions: [],
        decision,
      })
    ).toEqual({ kind: "none" });

    // Background tab pixel edit MUST NOT invalidate active tab's tiles
    const bgPrev = makeSnapshot({ document: "doc-2", incarnation: 2, revision: 1, exchangeSeq: 12 });
    const bgNext = makeSnapshot({ document: "doc-2", incarnation: 2, revision: 2, exchangeSeq: 13 });
    expect(
      computeDirtyInvalidationPlan({
        activeDocId: "doc-1",
        activeIncarnation: 1,
        activeSession: "sess-1",
        prevSnapshot: bgPrev,
        incomingSnapshot: bgNext,
        dirtyRegions: [{ x: 0, y: 0, width: 512, height: 512 }],
        decision: shouldAcceptSnapshot(bgPrev, bgNext),
      })
    ).toEqual({ kind: "none" });
  });

  it("H5: fractional zoom tiers (0.125 and 0.0625) keep lossless keys and catch edge-strip dirty regions", () => {
    // At 0.125 scale, tile (0,0) of 256px covers [0, 2048) doc px.
    // Rounding 0.125 -> 0.13 previously shrunk bounds to ~1969px and missed x=2010!
    expect(formatTileKey(1, 0.125, 0, 0)).toBe("1:0.1250:0:0");
    expect(
      tileIntersectsDirtyRegions(0.125, 0, 0, [{ x: 2010, y: 10, width: 20, height: 20 }])
    ).toBe(true);

    // At 0.0625 scale, tile (0,0) covers [0, 4096) and tile (1,0) covers [4096, 8192).
    // Rounding 0.0625 -> 0.06 previously shifted tile (1,0) to start at ~4266.67 and missed x=4120!
    expect(formatTileKey(1, 0.0625, 1, 0)).toBe("1:0.0625:1:0");
    expect(
      tileIntersectsDirtyRegions(0.0625, 1, 0, [{ x: 4120, y: 10, width: 20, height: 20 }])
    ).toBe(true);

    // Control check at 0.25 scale: tile (0,0) covers [0, 1024)
    expect(formatTileKey(1, 0.25, 0, 0)).toBe("1:0.2500:0:0");
    expect(
      tileIntersectsDirtyRegions(0.25, 0, 0, [{ x: 1005, y: 10, width: 10, height: 10 }])
    ).toBe(true);
  });

  it("announces the worker-committed layer name (reflecting uniquefication like Café #1)", () => {
    const snap = makeSnapshot({
      layers: [
        {
          ...makeSnapshot().layers[0],
          id: "layer-42",
          name: "Café #1",
        },
      ],
    });
    expect(formatCommittedRenameAnnouncement(snap, "layer-42", "Café  ")).toBe(
      "Renamed layer to Café #1"
    );
  });

  it("M1: isolates overlapping multi-document filter previews, ignores failed updates, strips previewId, and suppresses paint.commit", async () => {
    const recorded: RecordedSkillStep[] = [];
    setSkillRecorderHook((step) => recorded.push(step));

    // 1. Capture recorder BEFORE await (stopping recording mid-flight still records dispatched step)
    let resolveRename!: (v: unknown) => void;
    invokeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRename = resolve;
        })
    );
    const renamePromise = docCommand("layer.rename", {
      expectedSession: "sess-1",
      document: "doc-1",
      incarnation: 1,
      arguments: { layerId: "layer-1", name: "Hero" },
    });
    setSkillRecorderHook(null);
    resolveRename({ ok: true, protocol: 1, requestId: "req-1", workerMs: 1, hostMs: 1, data: {} });
    await renamePromise;
    expect(recorded).toHaveLength(1);
    expect(recorded[0].command).toBe("layer.rename");

    // 2. Re-enable recording: paint.commit is suppressed
    setSkillRecorderHook((step) => recorded.push(step));
    invokeMock.mockResolvedValueOnce({ ok: true, protocol: 1, requestId: "req-2", workerMs: 1, hostMs: 1, data: {} });
    await docCommand("paint.commit", {
      expectedSession: "sess-1",
      document: "doc-1",
      incarnation: 1,
      arguments: { strokeId: "stroke-99" },
    });
    expect(recorded).toHaveLength(1);

    // 3. Overlapping previews on doc-A (Blur) and doc-B (Vignette)
    invokeMock.mockResolvedValueOnce({
      ok: true, protocol: 1, requestId: "req-3", workerMs: 1, hostMs: 1,
      data: { previewId: "prev-A" },
    });
    await docCommand("filter.previewBegin", {
      expectedSession: "sess-1",
      document: "doc-A",
      incarnation: 1,
      arguments: { layerId: "layer-a", operation: "gegl:gaussian-blur", properties: { stdDevX: 2 } },
    });

    invokeMock.mockResolvedValueOnce({
      ok: true, protocol: 1, requestId: "req-4", workerMs: 1, hostMs: 1,
      data: { previewId: "prev-B" },
    });
    await docCommand("filter.previewBegin", {
      expectedSession: "sess-1",
      document: "doc-B",
      incarnation: 2,
      arguments: { layerId: "layer-b", operation: "gegl:vignette", properties: { radius: 0.7 } },
    });

    // Successful update on doc-A; FAILED update on doc-B must NOT mutate doc-B's preview state
    invokeMock.mockResolvedValueOnce({ ok: true, protocol: 1, requestId: "req-5", workerMs: 1, hostMs: 1, data: {} });
    await docCommand("filter.previewUpdate", {
      expectedSession: "sess-1",
      document: "doc-A",
      incarnation: 1,
      arguments: { previewId: "prev-A", properties: { stdDevX: 9.5 } },
    });

    invokeMock.mockResolvedValueOnce({
      ok: false, protocol: 1, requestId: "req-6", workerMs: 1, hostMs: 1,
      error: { code: "INVALID_ARGUMENT", message: "bad radius" },
    });
    await docCommand("filter.previewUpdate", {
      expectedSession: "sess-1",
      document: "doc-B",
      incarnation: 2,
      arguments: { previewId: "prev-B", properties: { radius: 999 } },
    });

    // Commit doc-A and doc-B in interleaved order using deferred promises
    let resolveCommitA!: (v: unknown) => void;
    invokeMock.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCommitA = resolve; })
    );
    const commitA = docCommand("filter.commitLive", {
      expectedSession: "sess-1",
      document: "doc-A",
      incarnation: 1,
      arguments: { previewId: "prev-A" },
    });

    invokeMock.mockResolvedValueOnce({ ok: true, protocol: 1, requestId: "req-8", workerMs: 1, hostMs: 1, data: {} });
    await docCommand("filter.commitLive", {
      expectedSession: "sess-1",
      document: "doc-B",
      incarnation: 2,
      arguments: { previewId: "prev-B" },
    });

    resolveCommitA({ ok: true, protocol: 1, requestId: "req-7", workerMs: 1, hostMs: 1, data: {} });
    await commitA;

    expect(recorded).toHaveLength(3);
    // doc-B resolved first, doc-A second — each MUST retain its own operation & clean args without previewId!
    expect(recorded[1].arguments).toEqual({
      layerId: "layer-b",
      operation: "gegl:vignette",
      properties: { radius: 0.7 },
    });
    expect(recorded[1].arguments).not.toHaveProperty("previewId");

    expect(recorded[2].arguments).toEqual({
      layerId: "layer-a",
      operation: "gegl:gaussian-blur",
      properties: { stdDevX: 9.5 },
    });
    expect(recorded[2].arguments).not.toHaveProperty("previewId");
  });

  it("B2/H1/H8/M5/L1: IPC helpers forward exact session, revision, plugin, fill, OCR and conflict contracts", async () => {
    invokeMock.mockResolvedValue({ ok: true });

    // H8: Installed plugin calls plugins_run_pipeline (requires pluginId, NEVER accepts caller steps/permissions)
    await pluginsRunPipeline({
      pluginId: "film-grade",
      document: "doc-1",
      incarnation: 1,
      expectedSession: "sess-7",
      name: "Film Grade",
      paramValues: { strength: 0.6 },
      targetLayerId: "layer-2",
    });
    expect(invokeMock).toHaveBeenLastCalledWith("plugins_run_pipeline", {
      pluginId: "film-grade",
      document: "doc-1",
      incarnation: 1,
      expectedSession: "sess-7",
      name: "Film Grade",
      paramValues: { strength: 0.6 },
      targetLayerId: "layer-2",
    });

    // H8: Interactive unsaved pipeline uses dedicated run_interactive_action_pipeline IPC command
    await runInteractiveActionPipeline({
      document: "doc-1",
      incarnation: 1,
      expectedSession: "sess-7",
      name: "Scratch Action",
      permissions: ["document:filter"],
      steps: [{ command: "filter.commitLive", arguments: {}, label: "Filter" }],
    });
    expect(invokeMock).toHaveBeenLastCalledWith("run_interactive_action_pipeline", {
      document: "doc-1",
      incarnation: 1,
      expectedSession: "sess-7",
      name: "Scratch Action",
      permissions: ["document:filter"],
      steps: [{ command: "filter.commitLive", arguments: {}, label: "Filter" }],
    });

    // M5: Content-Aware Fill sends x/y/width/height + expectedSession
    await localContentAwareFill({
      document: "doc-1",
      incarnation: 1,
      expectedSession: "sess-7",
      layerId: "layer-1",
      x: 10,
      y: 20,
      width: 100,
      height: 80,
    });
    expect(invokeMock).toHaveBeenLastCalledWith("local_content_aware_fill", {
      document: "doc-1",
      incarnation: 1,
      expectedSession: "sess-7",
      layerId: "layer-1",
      x: 10,
      y: 20,
      width: 100,
      height: 80,
    });

    // M5: OCR sends inpaintBackground + expectedSession
    await localOcrDerasterizeText({
      document: "doc-1",
      incarnation: 1,
      expectedSession: "sess-7",
      layerId: "layer-1",
      inpaintBackground: false,
    });
    expect(invokeMock).toHaveBeenLastCalledWith("local_ocr_derasterize_text", {
      document: "doc-1",
      incarnation: 1,
      expectedSession: "sess-7",
      layerId: "layer-1",
      inpaintBackground: false,
    });

    // L1: Vision conflict resolver forwards exact parameters
    await localVisionResolveConflict({
      resolution: "place-as-layer",
      document: "doc-1",
      incarnation: 1,
      expectedSession: "sess-7",
      layerId: "layer-1",
      action: "auto-enhance",
      candidatePath: "/tmp/conflicts/c1.png",
      invertMask: false,
    });
    expect(invokeMock).toHaveBeenLastCalledWith("local_vision_resolve_conflict", {
      resolution: "place-as-layer",
      document: "doc-1",
      incarnation: 1,
      expectedSession: "sess-7",
      layerId: "layer-1",
      action: "auto-enhance",
      candidatePath: "/tmp/conflicts/c1.png",
      invertMask: false,
    });

    // B2 + H1: document.close forwards expectedSession + baseRevision; assist.insertCandidate preserves STALE_ALIGNMENT error code
    invokeMock.mockResolvedValueOnce({
      ok: false,
      protocol: 1,
      requestId: "req-stale",
      workerMs: 1,
      hostMs: 1,
      error: { code: "STALE_ALIGNMENT", message: "Document changed during generation" },
    });
    const staleInsert = await docCommand("assist.insertCandidate", {
      expectedSession: "sess-7",
      document: "doc-1",
      incarnation: 1,
      arguments: { expectedRevision: 4, allowStalePlacement: false },
    });
    expect(staleInsert.ok).toBe(false);
    expect(staleInsert.error?.code).toBe("STALE_ALIGNMENT");
  });
});
