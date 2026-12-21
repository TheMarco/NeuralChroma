import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { computeDirtyInvalidationPlan, shouldAcceptSnapshot } from "../utils/snapshotOrdering";
import { ExportDialog } from "../components/ExportDialog";
import { ColorProfileDialog } from "../components/ColorProfileDialog";
import { ColorWheelsAndPresetsDialog } from "../components/ColorWheelsAndPresetsDialog";
import { DevelopStudioDialog } from "../components/DevelopStudioDialog";
import { ChannelsStudioDialog } from "../components/ChannelsStudioDialog";
import { LiquifyStudioDialog } from "../components/LiquifyStudioDialog";
import { MeshWarpDialog } from "../components/MeshWarpDialog";
import { RelightStudioDialog } from "../components/RelightStudioDialog";
import { CreativeFxPluginDialog } from "../components/CreativeFxPluginDialog";
import { LutAndRangeDialog } from "../components/LutAndRangePopover";
import { beginRangeDrag, trackRangePointer } from "../components/StudioSlider";
import { renderDepthStudioFloat32 } from "../utils/studioPixelPipeline";
import {
  agentRunSkill,
  layerCommitRgbaBytes,
  layerExportStudioBuffer,
  type DocumentSnapshot,
  type ImportedPsdLayer,
  type RecoveryEntry,
} from "../protocol";
import {
  BlendPreviewQueue, SessionCheckpoints, checkpointKey, isInternalStagingPath, placementAttributes, restartSource,
  placementSummary, rasterPlacementSummary, makeRecoveryKey, openMultiplePaths, openPsdLayers, stagedImportFiles,
  finishRasterImport, rasterImportWarning, nextBannerOnTabSwitch, runHistoryCommand, runOpacityCommand, runLiveFilterCommand, textHistoryAction, voiceResultHandler,
} from "../utils/documentEdits";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const snapshot = {
  session: "worker", document: "doc-1", incarnation: 1, revision: 7,
  path: "/work/project.xcf", name: "Project", width: 64, height: 32,
  dirty: false, precision: "u8-non-linear",
} as DocumentSnapshot;

it("shows proofing and available color conversions for the active document", () => {
  const render = (changes: Partial<DocumentSnapshot>) => renderToStaticMarkup(
    <ColorProfileDialog open busy={false} doc={{ ...snapshot, layers: [], ...changes }} onClose={vi.fn()}
      onConvertMode={vi.fn()} onConvertPrecision={vi.fn()} onColorProfileAction={vi.fn()} />
  );
  const profile = { name: "sRGB", isRgb: true, isLinear: false, isBuiltin: true };
  expect(render({ colorProfile: { ...profile, simulationName: "Proof CMYK" } })).toContain("Proof CMYK");
  expect(render({})).toMatch(/<button[^>]*>(Indexed)<\/button>/);
  const deep = render({ precision: "u32-linear" });
  expect(deep).not.toContain("Proof CMYK");
  expect(deep).toMatch(/<button[^>]*disabled[^>]*>Indexed<\/button>/);
  expect(deep).not.toMatch(/<button[^>]*is-active[^>]*>8-bit<\/button>/);
  const grouped = render({ layers: [{ kind: "group" } as DocumentSnapshot["layers"][number]] });
  expect(grouped).toContain("Ungroup layers");
  const indexed = render({ colorProfile: { ...profile, baseType: "indexed", isRgb: false } });
  expect(indexed).toMatch(/<button[^>]*disabled[^>]*>16-bit<\/button>/);
  expect(indexed).toMatch(/<button[^>]*disabled[^>]*>32-bit Float HDR<\/button>/);
});

function entry(docKey: string): RecoveryEntry {
  return {
    docKey, revision: 6, generation: 2, savedAtMs: 42, sha256: "digest",
    checkpointPath: "/recovery/copy-gen2.xcf", sourcePath: snapshot.path,
    width: 64, height: 32, displayName: "Project",
  };
}

it("passes the originating worker to Agent Hub skill execution", async () => {
  invoke.mockReset().mockResolvedValue({ executed: 1 });
  await agentRunSkill("W1", "doc-1", 1, "retouch");
  expect(invoke).toHaveBeenCalledExactlyOnceWith("agent_run_skill", {
    workerSession: "W1", document: "doc-1", incarnation: 1, id: "retouch",
  });
});

it("dispatches continuous speech and hover cancellation to B after starting on A", async () => {
  const a = snapshot;
  const b = { ...snapshot, document: "doc-2", incarnation: 2 };
  const queue = new BlendPreviewQueue();
  queue.hover(a, { id: "a", mode: "normal" }, "multiply");
  queue.hover(b, { id: "b", mode: "normal" }, "multiply");
  await queue.drain(async () => {});
  const restored: string[] = [];
  const dispatch = (target: DocumentSnapshot) => vi.fn(async (text: string) => {
    const action = textHistoryAction(text, "voice")!;
    await runHistoryCommand(target, action, {
      cancelBlendModePreview: async (doc) => {
        queue.restore(doc);
        await queue.drain(async (request) => { restored.push(request.document); });
      },
      recordCommandTiming: vi.fn(), handleProtocolFailure: vi.fn(), applyHistorySnapshot: vi.fn(),
    });
  });
  const first = dispatch(a);
  const ref = { current: first };
  const onresult = voiceResultHandler(ref, vi.fn(), () => ({ ...b, layerId: null }));
  const result = (isFinal: boolean) => ({ results: [{ isFinal, 0: { transcript: "undo" } }] });
  invoke.mockReset().mockResolvedValue({ ok: true, data: { snapshot: b } });
  await onresult(result(false));
  ref.current = dispatch(b);
  await onresult(result(true));
  expect(first).not.toHaveBeenCalled();
  expect(restored).toEqual([b.document]);
  expect(queue.isHovering(a)).toBe(true);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("doc_command", expect.objectContaining({
    command: "history.undo", document: b.document, incarnation: b.incarnation, expectedSession: b.session,
  }));
});

it("reconciles an agent restoration without dropping a newer or in-flight hover", async () => {
  const queue = new BlendPreviewQueue();
  const layer = { id: "white", mode: "normal" };
  const restored = { ...snapshot, revision: 9, exchangeSeq: 12 };
  queue.hover(snapshot, layer, "multiply");
  await queue.drain(async () => ({ revision: 8, exchangeSeq: 11 }));
  queue.reconcileRestoration({ ...restored, session: "other" });
  expect(queue.isHovering(snapshot)).toBe(true);
  queue.reconcileRestoration(restored);
  expect(queue.has(snapshot)).toBe(false);
  queue.hover(snapshot, layer, "screen");
  await queue.drain(async () => {
    queue.reconcileRestoration(restored);
    return { revision: 10, exchangeSeq: 13 };
  });
  queue.reconcileRestoration(restored);
  expect(queue.isHovering(snapshot)).toBe(true);
  queue.reconcileRestoration({ ...restored, revision: 10, exchangeSeq: 14 });
  expect(queue.has(snapshot)).toBe(false);
});

it.each([true, false])("keeps opacity.begin restoration damage for white over black (commit %s)", async (commit) => {
  const queue = new BlendPreviewQueue();
  const white = { id: "white", mode: "normal", opacity: 1 };
  const doc = { ...snapshot, layers: [white, { id: "black" }] } as DocumentSnapshot;
  queue.hover(doc, white, "multiply");
  await queue.drain(async () => {});
  const damage = [{ x: 0, y: 0, width: 64, height: 32 }];
  const invalidate = vi.fn();
  invoke.mockReset().mockImplementation(async (_, { command }) => {
    expect(queue.has(doc)).toBe(false);
    if (command === "opacity.begin") {
      return { ok: true, data: { gestureId: "gesture", restoredPreview: true, dirtyRegions: damage } };
    }
    if (command === "opacity.update") return { ok: commit, data: { dirtyRegions: [] } };
    return { ok: true, data: { snapshot: doc, dirtyRegions: [] } };
  });
  const reconcileRestoration = vi.fn();
  await runOpacityCommand(doc, white.id, [white.id], 1, {
    cancelBlendModePreview: async (target) => {
      queue.restore(target);
      await queue.drain(async () => {});
    },
    handleProtocolFailure: vi.fn(), reconcileRestoration,
    applySnapshot: (snap, dirtyRegions) => invalidate(computeDirtyInvalidationPlan({
      activeDocId: doc.document, activeIncarnation: doc.incarnation, activeSession: doc.session,
      prevSnapshot: doc, incomingSnapshot: snap, dirtyRegions, decision: shouldAcceptSnapshot(doc, snap),
    })),
  });
  expect(invoke.mock.calls.map(([, args]) => args.command)).toEqual([
    "opacity.begin", "opacity.update", commit ? "opacity.commit" : "opacity.cancel",
  ]);
  expect(invoke.mock.calls[1][1].arguments).toEqual({ gestureId: "gesture", opacity: 1 });
  expect(invoke.mock.calls[2][1].arguments).toEqual({ gestureId: "gesture" });
  expect(invalidate).toHaveBeenCalledWith({ kind: "regions", regions: damage });
  expect(reconcileRestoration).toHaveBeenCalledWith(doc);
});

it.each([true, false])("preserves live filter restoration and damage across commit or abort (%s)", async (ok) => {
  const damage = [{ x: 2, y: 4, width: 20, height: 10 }];
  const canceled = [{ x: 1, y: 0, width: 10, height: 5 }];
  invoke.mockReset().mockResolvedValueOnce({ ok: true, exchangeSeq: 20, data: {
    previewId: "p", revision: 7, restoredPreview: true, dirtyRegions: damage,
  } }).mockResolvedValueOnce(ok ? { ok, data: { snapshot, dirtyRegions: [] } } : { ok: false })
    .mockResolvedValueOnce({ ok: true, data: { snapshot, dirtyRegions: canceled } });
  const hooks = { handleProtocolFailure: vi.fn(), reconcileRestoration: vi.fn(), applySnapshot: vi.fn() };
  await runLiveFilterCommand(snapshot, { operation: "gegl:exposure", layerId: "white" }, hooks);
  expect(hooks.reconcileRestoration).toHaveBeenCalledWith({ ...snapshot, exchangeSeq: 20 });
  expect(hooks.applySnapshot).toHaveBeenCalledWith(snapshot, ok ? damage : [...damage, ...canceled]);
  expect(hooks.handleProtocolFailure).toHaveBeenCalledTimes(ok ? 0 : 1);
  expect(invoke.mock.calls.map(([, args]) => args.command)).toEqual([
    "filter.previewBegin", "filter.commitLive", ...(ok ? [] : ["filter.previewAbort"]),
  ]);
});

describe("tab-owned recovery", () => {
  it.each([[true, 10], [true, 8], [false, 10], ["uncertain", 8]] as const)(
    "rechecks dirty state and published revision after clean undo (redo %s, written %s)", async (redo, revision) => {
      const checkpoints = new SessionCheckpoints();
      const tab = { recoveryKey: "rec-race", snapshot: { ...snapshot, dirty: true, revision: 8 } };
      const key = checkpointKey(snapshot);
      const remove = vi.fn().mockResolvedValue("deleted");
      let finish!: (entry: RecoveryEntry) => void;
      const accept = (dirty: boolean, revision: number) => checkpoints.reconcileClean(
        tab, { ...snapshot, dirty, revision }, vi.fn(), (clean) => checkpoints.discard(clean, remove)
      );
      accept(true, 8);
      void checkpoints.publish(tab, () => new Promise<RecoveryEntry>((resolve) => { finish = resolve; }));
      accept(false, 9);
      if (redo === "uncertain") checkpoints.markUncertain(tab.snapshot);
      else if (redo) accept(true, 10);
      finish({ ...entry(tab.recoveryKey), revision });
      await checkpoints.pending.get(key);
      expect(remove).not.toHaveBeenCalled();
      expect(checkpoints.written.get(key)?.revision).toBe(revision);
    }
  );

  it.each([
    ["palette", "undo", "history.undo"], ["palette", "REDO", "history.redo"],
    ["voice", "please undo that", "history.undo"], ["voice", "redo please", "history.redo"],
  ] as const)("%s '%s' waits for hover restoration and reconciles clean history", async (source, text, command) => {
    const action = textHistoryAction(text, source);
    if (!action) throw new Error("history action was not recognized");
    for (const recoveredFromCheckpoint of [true, false]) {
      const checkpoints = new SessionCheckpoints();
      const prior = entry("rec-art");
      const tab = { snapshot: { ...snapshot, dirty: true, revision: prior.revision },
        recoveryKey: prior.docKey, recoveredFromCheckpoint };
      const key = checkpointKey(snapshot);
      checkpoints.written.set(key, prior);
      const dirtyRegions = [{ x: 0, y: 0, width: 4, height: 4 }];
      const remove = vi.fn().mockResolvedValue("deleted");
      const publish = vi.fn(async () => ({ ...prior, revision: snapshot.revision, generation: prior.generation + 1 }));
      const apply = vi.fn((accepted: DocumentSnapshot) => checkpoints.reconcileClean(
        tab, accepted, (clean) => checkpoints.publish(clean, publish), (clean) => checkpoints.discard(clean, remove)
      ));
      let restored!: () => void;
      const pending = new Promise<void>((resolve) => { restored = resolve; });
      invoke.mockReset().mockResolvedValue({ ok: true, data: { snapshot, dirtyRegions } });
      const result = runHistoryCommand(tab.snapshot, action, {
        cancelBlendModePreview: () => pending,
        recordCommandTiming: vi.fn(),
        handleProtocolFailure: vi.fn(),
        applyHistorySnapshot: apply,
      });
      await Promise.resolve();
      expect(invoke).not.toHaveBeenCalled();
      restored();
      expect(await result).toBe(snapshot);
      expect(invoke).toHaveBeenCalledExactlyOnceWith("doc_command", expect.objectContaining({
        command, document: snapshot.document, incarnation: snapshot.incarnation, expectedSession: snapshot.session,
      }));
      expect(apply).toHaveBeenCalledExactlyOnceWith(snapshot, dirtyRegions);
      await checkpoints.pending.get(key);
      if (recoveredFromCheckpoint) {
        expect(publish).toHaveBeenCalledExactlyOnceWith(prior);
        expect(checkpoints.written.get(key)?.revision).toBe(snapshot.revision);
        expect(remove).not.toHaveBeenCalled();
      } else {
        expect(remove).toHaveBeenCalledExactlyOnceWith(prior);
        expect(checkpoints.written.has(key)).toBe(false);
        expect(publish).not.toHaveBeenCalled();
      }
    }
  });

  it.each([[true, true], [true, false], [false, true], [false, false]])(
    "reconciles agent-doc-updated after MCP edit, autosave and clean undo (recovered %s, published %s)",
    async (recoveredFromCheckpoint, published) => {
      const session = new SessionCheckpoints();
      const tab = { snapshot, recoveryKey: "rec-agent", recoveredFromCheckpoint };
      const key = checkpointKey(snapshot);
      const remove = vi.fn().mockResolvedValue("deleted");
      const publish = vi.fn((next: typeof tab) => session.publish(next, async (prev) => ({
        ...entry(tab.recoveryKey), revision: next.snapshot.revision, generation: (prev?.generation ?? 0) + 1,
      })));
      const agentUpdated = (next: DocumentSnapshot) => {
        if (!shouldAcceptSnapshot(tab.snapshot, next).accept) return;
        session.reconcileClean(tab, next, publish, (clean) => session.discard(clean, remove));
        tab.snapshot = next;
      };
      agentUpdated({ ...snapshot, dirty: true, revision: 8 });
      const saving = publish({ ...tab });
      if (published) await saving;
      const pending = session.pending.get(key);
      expect(session.written.has(key)).toBe(published);
      agentUpdated(snapshot); // late clean response cannot erase a published edit
      expect(session.pending.get(key)).toBe(pending);
      agentUpdated({ ...snapshot, dirty: false, revision: 9 });
      await session.pending.get(key);
      if (recoveredFromCheckpoint) {
        expect(session.written.get(key)).toMatchObject({ revision: 9, generation: 2 });
        expect(remove).not.toHaveBeenCalled();
      } else {
        expect(remove).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ revision: 8 }));
        expect(session.written.has(key)).toBe(false);
      }
    }
  );

  it.each([true, false])("republishes recovered layers on clean undo (edit already published: %s)", async (published) => {
    const session = new SessionCheckpoints();
    const openedCheckpoint = entry("rec-art");
    const tab = { recoveredFromCheckpoint: true, recoveryKey: openedCheckpoint.docKey, openedCheckpoint };
    const original = { ...snapshot, path: openedCheckpoint.checkpointPath, layers: ["top", "base"] };
    const deleted = { ...original, revision: 8, layers: ["base"], dirty: true };
    const undone = { ...original, revision: 9, dirty: false };
    const key = checkpointKey(original);
    const files = new Map([[original.path, original.layers]]);
    const publish = (s: typeof original, previous?: RecoveryEntry) => {
      const checkpointPath = `/recovery/copy-gen${s.revision}.xcf`;
      files.set(checkpointPath, s.layers);
      return { ...openedCheckpoint, checkpointPath, revision: s.revision, generation: previous!.generation + 1 };
    };
    expect(session.shouldPublish({ ...tab, snapshot: original })).toBe(false);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const edit = session.publish({ ...tab, snapshot: deleted }, async (previous) => {
      expect(previous).toBe(openedCheckpoint);
      if (!published) await pending;
      return publish(deleted, previous);
    });
    if (published) await edit;
    const restart = () => {
      const cp = session.written.get(key);
      return restartSource({ ...tab, dirty: undone.dirty, revision: undone.revision,
        checkpointRevision: cp?.revision, reopenPath: "" }, cp);
    };
    const cleanTab = { ...tab, snapshot: undone };
    const rewrite = session.publish(cleanTab, async (previous) => {
      expect(previous?.revision).toBe(deleted.revision);
      expect(files.get(previous!.checkpointPath)).toEqual(["base"]);
      expect(session.shouldPublish(cleanTab)).toBe(true);
      expect(restart().lostEdits).toBe(true);
      return publish(undone, previous);
    });
    expect(session.pending.get(key)).toBe(rewrite);
    release();
    await rewrite;
    expect(restart().lostEdits).toBe(false);
    expect(files.get(restart().path)).toEqual(["top", "base"]);
    expect(session.shouldPublish(cleanTab)).toBe(false);
  });

  it("leaves a prior crash checkpoint alone on undo and clean close, even at a matching path", async () => {
    const session = new SessionCheckpoints();
    const tab = { snapshot, recoveryKey: snapshot.path };
    const remove = vi.fn().mockResolvedValue("deleted");
    const other = { ...snapshot, incarnation: 2 };
    session.written.set(checkpointKey(other), entry(snapshot.path));
    await session.discard(tab, remove);
    expect(remove).not.toHaveBeenCalled();
    expect(session.written.has(checkpointKey(other))).toBe(true);
    const owned = entry(snapshot.path);
    session.written.set(checkpointKey(snapshot), owned);
    await session.discard(tab, remove);
    await session.discard(tab, remove);
    expect(remove).toHaveBeenCalledExactlyOnceWith(owned);
  });

  it("only acknowledges an opened crash file on explicit discard or save", async () => {
    const session = new SessionCheckpoints();
    const openedCheckpoint = entry(snapshot.path);
    const tab = { snapshot, recoveryKey: snapshot.path, recoveredFromCheckpoint: true, openedCheckpoint };
    const remove = vi.fn().mockResolvedValue("deleted");
    await session.discard(tab, remove);
    expect(remove).not.toHaveBeenCalled();
    await session.discard(tab, remove, true);
    expect(remove).toHaveBeenCalledExactlyOnceWith(openedCheckpoint);
  });

  it("preserves the owned checkpoint until the tab is certainly clean", async () => {
    const session = new SessionCheckpoints();
    const tab = { snapshot, recoveryKey: snapshot.path };
    session.written.set(checkpointKey(snapshot), entry(snapshot.path));
    const remove = vi.fn().mockResolvedValue("deleted");
    await session.discard({ ...tab, uncertainDirty: true }, remove);
    await session.discard({ ...tab, snapshot: { ...snapshot, dirty: true } }, remove);
    expect(remove).not.toHaveBeenCalled();
    await session.discard(tab, remove);
    expect(remove).toHaveBeenCalledExactlyOnceWith(entry(snapshot.path));
  });

  it("creates distinct v4 recovery keys in WebViews without randomUUID", () => {
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
    try {
      const key = makeRecoveryKey();
      expect(key).toMatch(/^rec-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
      expect(makeRecoveryKey()).not.toBe(key);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the original and recovered Open Both documents independent", async () => {
    const session = new SessionCheckpoints();
    const recovered = entry(snapshot.path);
    const source = { snapshot, recoveryKey: makeRecoveryKey() };
    expect(source.recoveryKey).not.toBe(recovered.docKey);
    expect(source.recoveryKey).toMatch(/^rec-[0-9a-f-]{36}$/);
    const second = { snapshot, recoveryKey: makeRecoveryKey() };
    expect(second.recoveryKey).not.toBe(source.recoveryKey);
    const copy = { ...snapshot, document: "doc-2", path: recovered.checkpointPath };
    session.written.set(checkpointKey(copy), recovered);
    session.written.set(checkpointKey(snapshot), entry(source.recoveryKey));
    const remove = vi.fn().mockResolvedValue("deleted");
    await session.discard(source, remove);
    expect(remove).toHaveBeenCalledExactlyOnceWith(entry(source.recoveryKey));
    expect(session.written.get(checkpointKey(copy))).toBe(recovered);
  });

  it("waits for a pathless import's write to publish before cleanup", async () => {
    const session = new SessionCheckpoints();
    const tab = { snapshot: { ...snapshot, path: "", importedPath: "/art.png" }, recoveryKey: "rec-art" };
    const key = checkpointKey(tab.snapshot);
    const remove = vi.fn().mockResolvedValue("deleted");
    let release!: () => void;
    const write = new Promise<void>((resolve) => { release = resolve; });
    session.track(key, write.then(() => { session.written.set(key, entry("rec-art")); }));
    const cleanup = session.discard(tab, remove);
    await Promise.resolve();
    expect(remove).not.toHaveBeenCalled();
    release();
    await cleanup;
    expect(remove).toHaveBeenCalledExactlyOnceWith(entry("rec-art"));
    expect(session.pending.has(key)).toBe(false);
    expect(session.written.has(key)).toBe(false);
  });
});

it("hides Overwrite Source for every staging directory, including Windows paths", () => {
  const dialog = (importedPath: string) => renderToStaticMarkup(
    <ExportDialog open doc={{ ...snapshot, path: "", imported: true, importedPath }}
      onClose={vi.fn()} onExport={vi.fn()} onOverwriteOriginal={vi.fn()} />
  );
  for (const folder of ["recovery", "photo-merge-tmp", "external-imports", "vision-work", "gen-expand-tmp", "window-captures", "clipboard"]) {
    for (const path of [`/app/${folder}/nested/out.png`, `C:\\App\\${folder.toUpperCase()}\\out.jpg`]) {
      expect(isInternalStagingPath(path)).toBe(true);
      expect(dialog(path)).not.toContain("Overwrite Source");
    }
  }
  expect(dialog("/work/my-recovery/out.png")).toContain("Overwrite Source");
});

describe("mixed-opacity pointer tracking without native capture", () => {
  it.each(["pointerup", "buttons", "pointercancel", "unmount", "Escape"])("disarms on %s and ignores later hover", (end) => {
    const events = new EventTarget() as Window;
    const input = { setPointerCapture: vi.fn(() => { throw Error("not supported"); }) };
    const onChange = vi.fn(), onEnd = vi.fn(), onCancel = vi.fn(), finish = vi.fn();
    const drag = beginRangeDrag(10, 0.1, (x) => x / 100, { onChange, onEnd, onCancel });
    const tracked = trackRangePointer(input, 42, drag, finish, events);
    const send = (type: string, pointerId: number, clientX: number, buttons: number) =>
      events.dispatchEvent(Object.assign(new Event(type), { pointerId, clientX, buttons }));
    send("pointermove", 99, 80, 1);
    send("pointerup", 99, 80, 0);
    send("pointermove", 42, 60, 1);
    if (end === "unmount") tracked.finish(true);
    else if (end === "Escape") events.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
    else send(end === "buttons" ? "pointermove" : end, 42, 90, 0);
    send("pointermove", 42, 99, 0);
    send("pointermove", 42, 80, 1);
    send("pointerup", 42, 80, 0);
    expect(input.setPointerCapture).toHaveBeenCalledWith(42);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(0.6);
    expect(finish).toHaveBeenCalledOnce();
    const cancel = end === "pointercancel" || end === "unmount" || end === "Escape";
    expect(onCancel).toHaveBeenCalledTimes(cancel ? 1 : 0);
    expect(onEnd.mock.calls).toEqual(cancel ? [] : [[0.6]]);
  });
});

describe("partial Photoshop placement", () => {
  it.each(["visionConflict", "mcpStalePlacement"])("keeps %s actionable when switching to an import", (key) => {
    const current = { severity: "warning", message: "Recover result", [key]: { document: "doc-1" } };
    const warning = { severity: "warning" as const, message: "Profile rejected" };
    expect(nextBannerOnTabSwitch(current, warning)).toBe(current);
    expect(nextBannerOnTabSwitch(current, null)).toBe(current);
    expect(nextBannerOnTabSwitch({ message: "Saved" }, warning)).toBe(warning);
    expect(nextBannerOnTabSwitch(null, warning)).toBe(warning);
  });

  it("keeps native WebP profile warnings on single and multi-file Open", async () => {
    const message = "Could not read the embedded ICC profile. Colors may differ.";
    const show = vi.fn();
    const open: Parameters<typeof openMultiplePaths>[1] = async (path, options) => {
      const warning = rasterImportWarning({ ...snapshot, name: path, warnings: path === "A.webp" ? [message] : [] });
      if (warning) (options?.onImportWarning ?? show)(warning);
      return true;
    };
    await openMultiplePaths(["A.webp"], open);
    expect(show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ severity: "warning", details: message }));
    const summary = await openMultiplePaths(["A.webp", "B.png"], open);
    expect(summary?.details).toBe("A.webp\n" + message);
    expect(summary?.importWarnings).toHaveLength(1);
    expect(show).toHaveBeenCalledTimes(1);
  });

  it.each(["Invalid ICC header", ""])("reports flattened ICC rejection on single and batch Open (%s)", async (message) => {
    const expected = message || "Could not assign the embedded color profile.";
    const show = vi.fn();
    const open: Parameters<typeof openMultiplePaths>[1] = async (path, options) => {
      if (path.endsWith(".xcf")) return true;
      const finalized = { ...snapshot, importedPath: path };
      const run = vi.fn(async (command: string) => command === "image.colorProfile"
        ? { ok: false, error: { message } }
        : { ok: true, data: { snapshot: finalized } });
      const result = await finishRasterImport(run, snapshot, path, {
        kind: "raster", name: path, formatLabel: "PSD", width: 64, height: 32, layers: [],
        iccPath: "/tmp/embedded.icc",
      }, ["Flattened composite"]);
      expect(run).toHaveBeenNthCalledWith(1, "image.colorProfile", { action: "assign", iccPath: "/tmp/embedded.icc" });
      expect(run).toHaveBeenNthCalledWith(2, "document.finalizeImport", { sourcePath: path });
      expect(result.snapshot).toBe(finalized);
      if (result.importWarning) (options?.onImportWarning ?? show)(result.importWarning);
      return true;
    };
    await openMultiplePaths(["Flat.psd"], open);
    expect(show).toHaveBeenCalledWith(expect.objectContaining({
      severity: "warning", message: expect.stringContaining(expected), details: "Flattened composite\n" + expected,
    }));
    const summary = await openMultiplePaths(["Flat.psd", "Clean.xcf"], open);
    expect(show).toHaveBeenCalledTimes(1);
    expect(summary?.message).toContain("Flat.psd");
    expect(summary?.details).toContain(expected);
    expect(summary?.importWarnings).toHaveLength(1);
  });

  const layer: ImportedPsdLayer = {
    kind: "layer", id: "p", name: "Clouds", pngPath: "clouds.png", x: 0, y: 0, width: 4, height: 4,
    opacity: 0.5, mode: "multiply", visible: false, clipped: true, maskPngPath: "mask.png", maskDisabled: true,
  };
  it("preserves layered PSD warnings across a clean XCF and aggregates only the current Open batch", async () => {
    const opened: string[] = [];
    const open: Parameters<typeof openMultiplePaths>[1] = async (path, options) => {
      opened.push(path);
      if (path.endsWith(".xcf")) return true;
      const doc = { ...snapshot, layers: [] };
      const { banner } = await openPsdLayers(async (cmd) =>
        cmd === "layer.setMode" ? { ok: false, error: { message: `Unsupported mode in ${path}` } } :
          { ok: true, data: { snapshot: doc, layerId: "clouds", gestureId: "g" } },
        doc, path, { kind: "psd-layers", name: path, formatLabel: "PSD", width: 4, height: 4, layers: [layer] });
      if (banner.severity === "warning") options?.onImportWarning(banner);
      return true;
    };
    const first = await openMultiplePaths(["Sky.psd", "Clean.xcf"], open);
    expect(opened).toEqual(["Sky.psd", "Clean.xcf"]);
    expect(first?.severity).toBe("warning");
    expect(first?.message).toContain("Unsupported mode in Sky.psd");
    expect(first?.importWarnings).toHaveLength(1);
    const second = await openMultiplePaths(["A.psd", "Clean.xcf", "B.psd"], open);
    expect(second?.details).toContain("Unsupported mode in A.psd");
    expect(second?.details).toContain("Unsupported mode in B.psd");
    expect(second?.details).not.toContain("Sky.psd");
    expect(await openMultiplePaths(["Clean.xcf"], open)).toBeUndefined();
  });

  it.each(["layer.setMode", "opacity.begin", "opacity.update", "opacity.commit", "opacity.cancel",
    "layer.setVisibility", "layer.setClipping", "mask.fromPng", "mask.setDisabled"])("reports a rejected %s", async (failed) => {
    const commands: string[] = [];
    const warnings: string[] = [];
    const attributes = placementAttributes(async (command) => {
      commands.push(command);
      if (command === failed || (failed === "opacity.cancel" && command === "opacity.update")) {
        return { ok: false, error: { message: `Rejected ${command}` } };
      }
      return { ok: true, data: { gestureId: "g", snapshot } };
    }, vi.fn(), warnings);
    await attributes.apply(layer, "layer-id");
    await attributes.finish();
    const summary = placementSummary("Sky", 1, [], warnings);
    expect(summary.warning).toBe(true);
    expect(summary.message).toContain(`Rejected ${failed}`);
    expect(summary.message).toContain("Clouds");
    if (["opacity.update", "opacity.commit"].includes(failed)) expect(commands).toContain("opacity.cancel");
    if (failed === "mask.fromPng") expect(commands).not.toContain("mask.setDisabled");
  });
  it.each(["mask.fromPng", "mask.setDisabled"])("defers group masks and reports failed %s", async (failed) => {
    const warnings: string[] = [];
    const mask = vi.fn();
    const attributes = placementAttributes(async (command, args) => {
      if (command === "mask.fromPng") mask(args);
      return command === failed ? { ok: false, error: { message: "mask rejected" } } :
        { ok: true, data: { gestureId: "g", snapshot } };
    }, vi.fn(), warnings);
    await attributes.apply({ ...layer, kind: "group" }, "group");
    expect(mask).not.toHaveBeenCalled();
    await attributes.finish();
    expect(mask).toHaveBeenCalledWith({ layerId: "group", path: "mask.png", cropToLayer: true });
    expect(warnings).toEqual([expect.stringContaining("mask rejected")]);
  });
  it.each(["layer.setMode", "opacity.begin", "opacity.update", "opacity.commit", "opacity.cancel",
    "layer.setVisibility", "layer.setClipping", "mask.fromPng", "mask.setDisabled"])(
    "shows a rejected group attribute (%s) in the layered Open banner", async (failed) => {
      const group = { ...layer, kind: "group" as const, name: "Folder", mode: "pass-through", pngPath: "" };
      const result = { kind: "psd-layers" as const, name: "Photo", width: 4, height: 4, formatLabel: "PSD",
        layers: [group, { ...layer, id: "child", parentId: group.id }], iccPath: "/rgb.icc",
        exifPath: "/camera.exif", xmpPath: "/creator.xmp" };
      const requests: Array<[string, Record<string, unknown>]> = [];
      const { banner } = await openPsdLayers(async (cmd, args) => {
        requests.push([cmd, args]);
        if (cmd === failed || (failed === "opacity.cancel" && cmd === "opacity.update")) {
          return { ok: false, error: { message: "Rejected " + cmd } };
        }
        return { ok: true, data: { snapshot: { ...snapshot, layers: [] }, gestureId: "gesture",
          layerId: cmd === "layer.create" ? "folder" : "child" } };
      }, { ...snapshot, layers: [] }, "/photo.psd", result);
      expect(banner.severity).toBe("warning");
      expect(banner.message).toContain("Folder");
      expect(banner.message).toContain("Rejected " + failed);
      expect(requests).toContainEqual(["layer.pastePng", expect.objectContaining({ parentId: "folder" })]);
      expect(requests.at(-1)).toEqual(["document.finalizeImport", {
        sourcePath: "/photo.psd", exifPath: "/camera.exif", xmpPath: "/creator.xmp",
      }]);
      expect(stagedImportFiles(result, "/photo.psd")).toEqual(
        expect.arrayContaining(["/camera.exif", "/creator.xmp", "/rgb.icc", "clouds.png", "mask.png"])
      );
    }
  );
  it("retains valid XMP and reports malformed EXIF while finalizing a layered import", async () => {
    const attempts: Record<string, unknown>[] = [];
    const doc = { ...snapshot, layers: [] };
    const result = await openPsdLayers(async (cmd, args) => {
      if (cmd === "document.finalizeImport") {
        attempts.push(args);
        if (args.exifPath) return { ok: false, error: { target: "exifPath", message: "Bad TIFF" } };
      }
      return { ok: true, data: { layerId: "id", gestureId: "g", snapshot: doc } };
    }, doc, "/art.psb", {
      kind: "psd-layers", name: "Art", width: 4, height: 4, formatLabel: "PSB",
      layers: [layer], exifPath: "/broken.exif", xmpPath: "/valid.xmp",
    });
    expect(attempts).toEqual([
      { sourcePath: "/art.psb", exifPath: "/broken.exif", xmpPath: "/valid.xmp" },
      { sourcePath: "/art.psb", xmpPath: "/valid.xmp" },
    ]);
    expect(result.banner).toMatchObject({ severity: "warning", message: expect.stringContaining("Bad TIFF") });
  });
  it("surfaces flattened-composite warnings", () => {
    expect(rasterPlacementSummary("Sky", ["Flattened unsupported layers"])).toMatchObject({
      warning: true, message: expect.stringContaining("Flattened unsupported layers"),
    });
    expect(rasterPlacementSummary("Sky").warning).toBe(false);
  });
});

it("matches full-resolution CPU relighting across sharp depth edges in a smaller preview", () => {
  const w = 63, h = 45, scale = 9;
  const params = {
    focusDepth: 0.5, aperture: 0, fogDensity: 0, fogColor: "#ffffff",
    lightIntensity: 1, lightX: 0.1, lightY: 0.2, lightColor: "#ffffff",
  };
  const depth = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    depth[(y * w + x) * 4] = x >= 33 && y >= 21 ? 255 : 0;
  }
  const render = (factor: number) => renderDepthStudioFloat32(
    new Float32Array(w * h * 4 / (factor * factor)).fill(0.5), w / factor, h / factor,
    depth, w, h, factor === 1 ? params : { ...params, sourceWidth: w, sourceHeight: h }
  );
  const full = render(1), preview = render(scale);
  // Odd scale makes every preview pixel center coincide with a source center.
  for (let y = 0; y < h / scale; y++) for (let x = 0; x < w / scale; x++) {
    const index = ((y * scale + 4) * w + x * scale + 4) * 4;
    expect(preview[(y * (w / scale) + x) * 4]).toBeCloseTo(full[index], 6);
  }
});

it("forwards mask component through studio export and commit IPC frames", async () => {
  const headerJson = JSON.stringify({
    width: 1,
    height: 1,
    offsetX: 0,
    offsetY: 0,
    bitDepth: 8,
    component: "mask",
    linear: false,
    session: "W1",
    revision: 9,
  });
  const enc = new TextEncoder().encode(headerJson);
  const pad = (4 - ((4 + enc.byteLength) % 4)) % 4;
  const frame = new Uint8Array(4 + enc.byteLength + pad + 4);
  new DataView(frame.buffer).setUint32(0, enc.byteLength + pad, true);
  frame.set(enc, 4);
  frame.fill(0x20, 4 + enc.byteLength, 4 + enc.byteLength + pad);
  frame.set([128, 128, 128, 255], 4 + enc.byteLength + pad);

  invoke.mockReset().mockResolvedValueOnce(frame.buffer);
  const exported = await layerExportStudioBuffer("doc-1", 1, "W1", "layer-1", "mask");
  expect(invoke).toHaveBeenCalledWith("layer_export_studio_buffer", {
    expectedSession: "W1",
    document: "doc-1",
    incarnation: 1,
    layerId: "layer-1",
    component: "mask",
  });
  expect(exported.component).toBe("mask");
  expect(exported.data).toEqual(new Uint8Array([128, 128, 128, 255]));

  invoke.mockReset().mockResolvedValueOnce({ ok: true, data: { snapshot } });
  await layerCommitRgbaBytes({
    document: "doc-1",
    incarnation: 1,
    expectedSession: "W1",
    baseRevision: 9,
    layerId: "layer-1",
    component: "mask",
    width: 1,
    height: 1,
    rgba: new Uint8Array([64, 64, 64, 255]),
  });
  expect(invoke).toHaveBeenCalledTimes(1);
  const [cmd, rawPayload] = invoke.mock.calls[0];
  expect(cmd).toBe("layer_commit_rgba_bytes");
  const bytes = new Uint8Array(rawPayload as ArrayBuffer);
  const hdrLen = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
  const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + hdrLen)));
  expect(meta.component).toBe("mask");
  expect(meta.layerId).toBe("layer-1");
});

it("renders Editing Mask indicators only for in-place mask targets and never for new-layer defaults", () => {
  const maskedLayer = {
    id: "layer-1",
    name: "Portrait",
    kind: "layer" as const,
    visible: true,
    opacity: 1,
    mode: "normal",
    hasMask: true,
    maskId: "mask-1",
    maskDisabled: false,
    maskLockContent: false,
    clipping: false,
    lockContent: false,
    lockAlpha: false,
    lockPosition: false,
    width: 64,
    height: 64,
    offsetX: 0,
    offsetY: 0,
    filters: [],
    children: [],
  };
  const noop = async () => {};

  // In-place studios clearly disclose Editing Mask + Mask commit action when mask is targeted
  for (const html of [
    renderToStaticMarkup(
      <DevelopStudioDialog open workerSession="W1" documentId="doc-1" incarnation={1} layer={maskedLayer} targetComponent="mask" busy={false} onClose={() => {}} onCommit={noop} />
    ),
    renderToStaticMarkup(
      <RelightStudioDialog open workerSession="W1" documentId="doc-1" incarnation={1} layer={maskedLayer} targetComponent="mask" busy={false} onClose={() => {}} onCommit={noop} />
    ),
    renderToStaticMarkup(
      <CreativeFxPluginDialog open workerSession="W1" documentId="doc-1" incarnation={1} layer={maskedLayer} targetComponent="mask" busy={false} onClose={() => {}} onCommit={noop} />
    ),
  ]) {
    expect(html).toContain("Editing Mask");
    expect(html).toContain("Apply to Mask");
  }

  const liquifyHtml = renderToStaticMarkup(
    <LiquifyStudioDialog open workerSession="W1" documentId="doc-1" incarnation={1} layer={maskedLayer} targetComponent="mask" busy={false} onClose={() => {}} onCommit={noop} />
  );
  expect(liquifyHtml).toContain("Editing Mask");
  expect(liquifyHtml).toContain("Commit Liquify to Mask");

  const warpHtml = renderToStaticMarkup(
    <MeshWarpDialog open workerSession="W1" documentId="doc-1" incarnation={1} layer={maskedLayer} targetComponent="mask" busy={false} onClose={() => {}} onCommit={noop} />
  );
  expect(warpHtml).toContain("Editing Mask");
  expect(warpHtml).toContain("Commit Warp to Mask");

  // Default Color Studio (presets / asNewLayer=true) and Channels plate tab operate on the photo layer, NOT mask
  const colorDefaultHtml = renderToStaticMarkup(
    <ColorWheelsAndPresetsDialog open workerSession="W1" documentId="doc-1" incarnation={1} layer={maskedLayer} targetComponent="mask" busy={false} onClose={() => {}} onApplyPresetLut={noop} onAutoEnhance={noop} onSuperResolution={noop} onMatchColor={noop} onApplyColorWheels={noop} />
  );
  expect(colorDefaultHtml).not.toContain("Editing Mask");

  const channelsPlateHtml = renderToStaticMarkup(
    <ChannelsStudioDialog open initialTab="channels" workerSession="W1" documentId="doc-1" incarnation={1} layer={maskedLayer} targetComponent="mask" busy={false} onClose={() => {}} onApplyRgbaToLayer={noop} />
  );
  expect(channelsPlateHtml).not.toContain("Editing Mask");

  // Channels Blend-If tab edits in-place -> shows Editing Mask
  const channelsBlendIfHtml = renderToStaticMarkup(
    <ChannelsStudioDialog open initialTab="blendif" workerSession="W1" documentId="doc-1" incarnation={1} layer={maskedLayer} targetComponent="mask" busy={false} onClose={() => {}} onApplyRgbaToLayer={noop} />
  );
  expect(channelsBlendIfHtml).toContain("Editing Mask");
  expect(channelsBlendIfHtml).toContain("Apply Blend-If to Mask");

  // LUT dialog defaults to asNewLayer=true -> does NOT show Editing Mask when creating a new LUT layer
  const lutHtml = renderToStaticMarkup(
    <LutAndRangeDialog open busy={false} hasActiveLayer targetComponent="mask" onClose={() => {}} onApplyLut={noop} onApplyRangeMask={noop} />
  );
  expect(lutHtml).not.toContain("Editing Mask");
});
