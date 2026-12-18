/// <reference types="vite/client" />
import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  computeDirtyInvalidationPlan,
  formatCommittedRenameAnnouncement,
  shouldAcceptSnapshot,
} from "../utils/snapshotOrdering";
import type { DocumentSnapshot, RecordedSkillStep } from "../protocol";
import appSrc from "../App.tsx?raw";
import tileCanvasSrc from "../canvas/TileCanvasController.ts?raw";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import {
  docCommand,
  resetSkillRecorderPreviewState,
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
    },
    ...overrides,
  };
}

describe("PR 2 Architecture Hardening — Snapshot Ordering, Tile Invalidation & Skill Recorder", () => {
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

    // Even if exchangeSeq were omitted, lower revision is still rejected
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

  it("rejects stale cross-session replies after worker restart while accepting newer session", () => {
    const sess2 = makeSnapshot({ session: "sess-2", revision: 1, exchangeSeq: 30 });
    const staleSess1 = makeSnapshot({ session: "sess-1", revision: 99, exchangeSeq: 25 });
    const sess3 = makeSnapshot({ session: "sess-3", revision: 1, exchangeSeq: 35 });

    expect(shouldAcceptSnapshot(sess2, staleSess1).accept).toBe(false);
    const newer = shouldAcceptSnapshot(sess2, sess3);
    expect(newer.accept).toBe(true);
    expect(newer.sessionChanged).toBe(true);
    expect(newer.revisionGap).toBe(true);
  });

  it("treats layer.rename (dirtyRegions: []) as zero tile fetches and blocks background-tab invalidation", () => {
    const prev = makeSnapshot({ document: "doc-1", incarnation: 1, revision: 10, exchangeSeq: 10 });
    const renamed = makeSnapshot({ document: "doc-1", incarnation: 1, revision: 11, exchangeSeq: 11 });
    const decision = shouldAcceptSnapshot(prev, renamed);

    // Active tab metadata rename: dirtyRegions: [] -> zero tile invalidation!
    expect(
      computeDirtyInvalidationPlan({
        activeDocId: "doc-1",
        activeIncarnation: 1,
        prevSnapshot: prev,
        incomingSnapshot: renamed,
        dirtyRegions: [],
        decision,
      })
    ).toEqual({ kind: "none" });

    // Background tab pixel edit MUST NOT invalidate the active tab's tiles!
    const bgPrev = makeSnapshot({ document: "doc-2", incarnation: 2, revision: 1, exchangeSeq: 12 });
    const bgNext = makeSnapshot({ document: "doc-2", incarnation: 2, revision: 2, exchangeSeq: 13 });
    expect(
      computeDirtyInvalidationPlan({
        activeDocId: "doc-1",
        activeIncarnation: 1,
        prevSnapshot: bgPrev,
        incomingSnapshot: bgNext,
        dirtyRegions: [{ x: 0, y: 0, width: 512, height: 512 }],
        decision: shouldAcceptSnapshot(bgPrev, bgNext),
      })
    ).toEqual({ kind: "none" });

    // Active tab revision jump (e.g. atomic rollback or skipped edits) -> full invalidation
    const jumped = makeSnapshot({ document: "doc-1", incarnation: 1, revision: 14, exchangeSeq: 15 });
    expect(
      computeDirtyInvalidationPlan({
        activeDocId: "doc-1",
        activeIncarnation: 1,
        prevSnapshot: prev,
        incomingSnapshot: jumped,
        dirtyRegions: [],
        decision: shouldAcceptSnapshot(prev, jumped),
      })
    ).toEqual({ kind: "all" });

    // Active tab contiguous pixel edit -> scoped dirty rects only
    const dirty = [{ x: 10, y: 20, width: 64, height: 64 }];
    expect(
      computeDirtyInvalidationPlan({
        activeDocId: "doc-1",
        activeIncarnation: 1,
        prevSnapshot: prev,
        incomingSnapshot: renamed,
        dirtyRegions: dirty,
        decision,
      })
    ).toEqual({ kind: "regions", regions: dirty });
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

  it("docCommand captures skill recorder at dispatch, suppresses paint.commit, merges filter.previewUpdate, and clears on previewAbort", async () => {
    const recorded: RecordedSkillStep[] = [];
    setSkillRecorderHook((step) => recorded.push(step));

    // 1. Capture recorder BEFORE await: turning off recording mid-flight still records the dispatched edit
    let resolveRename!: (v: unknown) => void;
    invokeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRename = resolve;
        })
    );
    const renamePromise = docCommand("layer.rename", {
      document: "doc-1",
      incarnation: 1,
      arguments: { layerId: "layer-1", name: "Hero" },
    });
    setSkillRecorderHook(null);
    resolveRename({ ok: true, protocol: 1, requestId: "req-1", workerMs: 1, hostMs: 1, data: {} });
    await renamePromise;
    expect(recorded).toHaveLength(1);
    expect(recorded[0].command).toBe("layer.rename");

    // 2. Re-enable recording: paint.commit MUST be suppressed as a quiet command
    setSkillRecorderHook((step) => recorded.push(step));
    invokeMock.mockResolvedValue({ ok: true, protocol: 1, requestId: "req-2", workerMs: 1, hostMs: 1, data: {} });
    await docCommand("paint.commit", {
      document: "doc-1",
      incarnation: 1,
      arguments: { strokeId: "stroke-99" },
    });
    expect(recorded).toHaveLength(1);

    // 3. filter.previewBegin -> filter.previewUpdate -> filter.commitLive records updated properties!
    await docCommand("filter.previewBegin", {
      document: "doc-1",
      incarnation: 1,
      arguments: { layerId: "layer-1", operation: "gegl:exposure", properties: { exposure: 0.2 } },
    });
    await docCommand("filter.previewUpdate", {
      document: "doc-1",
      incarnation: 1,
      arguments: { previewId: "prev-1", properties: { exposure: 1.5, blackLevel: 0.05 } },
    });
    await docCommand("filter.commitLive", {
      document: "doc-1",
      incarnation: 1,
      arguments: { previewId: "prev-1" },
    });
    expect(recorded).toHaveLength(2);
    expect(recorded[1].command).toBe("filter.commitLive");
    expect((recorded[1].arguments as { properties?: Record<string, unknown> }).properties).toEqual({
      exposure: 1.5,
      blackLevel: 0.05,
    });

    // 4. filter.previewBegin -> filter.previewAbort clears preview args so a later bare commit doesn't reuse stale args
    await docCommand("filter.previewBegin", {
      document: "doc-1",
      incarnation: 1,
      arguments: { layerId: "layer-1", operation: "gegl:gaussian-blur", properties: { stdDevX: 9 } },
    });
    await docCommand("filter.previewAbort", {
      document: "doc-1",
      incarnation: 1,
      arguments: { previewId: "prev-2" },
    });
    await docCommand("filter.commitLive", {
      document: "doc-1",
      incarnation: 1,
      arguments: { layerId: "layer-1", operation: "gegl:vignette" },
    });
    expect(recorded).toHaveLength(3);
    expect(recorded[2].arguments).toEqual({ layerId: "layer-1", operation: "gegl:vignette" });
  });

  it("TileCanvasController guards in-flight generation, clears staleInFlightKeys, and keeps empty dirtyRegions a no-op", () => {
    expect(tileCanvasSrc).toContain("private inFlightGenerations = new Map<string, number>();");
    expect(tileCanvasSrc).toContain("if (!regions || regions.length === 0) {");
    expect(tileCanvasSrc).toContain("this.inFlightGenerations.get(job.key) !== job.generation");
    expect(tileCanvasSrc).toContain("this.staleInFlightKeys.clear();");
    expect(tileCanvasSrc).toContain("public syncDocumentSnapshot(");
  });

  it("App wires STALE_REVISION auto-resync, conflict banners, non-disruptive agent-doc-opened, and safe MCP placement", () => {
    expect(appSrc).toContain('if (code === "STALE_REVISION")');
    expect(appSrc).toContain("Place as New Layer");
    expect(appSrc).toContain("Re-run on Latest");
    expect(appSrc).toContain("Place on Latest Anyway");
    expect(appSrc).toContain("allowStalePlacement: forceStalePlacement");
    expect(appSrc).not.toContain("allowStalePlacement: true");
    expect(appSrc).toContain("if (userInteracting)");
    expect(appSrc).toContain('role="region"');
    expect(appSrc).toContain('aria-label="Notifications"');
  });
});
