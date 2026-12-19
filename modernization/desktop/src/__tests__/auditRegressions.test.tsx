import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ExportDialog } from "../components/ExportDialog";
import { beginRangeDrag, trackRangePointer } from "../components/StudioSlider";
import { renderDepthStudioFloat32 } from "../utils/studioPixelPipeline";
import type { DocumentSnapshot, ImportedPsdLayer, RecoveryEntry } from "../protocol";
import {
  SessionCheckpoints, checkpointKey, isInternalStagingPath, placementAttributes,
  placementSummary, rasterPlacementSummary, recoveryKeyForPath,
} from "../utils/documentEdits";

const snapshot = {
  session: "worker", document: "doc-1", incarnation: 1, revision: 7,
  path: "/work/project.xcf", name: "Project", width: 64, height: 32,
  dirty: false, precision: "u8-non-linear",
} as DocumentSnapshot;

function entry(docKey: string): RecoveryEntry {
  return {
    docKey, revision: 6, generation: 2, savedAtMs: 42, sha256: "digest",
    checkpointPath: "/recovery/copy-gen2.xcf", sourcePath: snapshot.path,
    width: 64, height: 32, displayName: "Project",
  };
}

describe("tab-owned recovery", () => {
  it("leaves a prior crash checkpoint alone on undo and clean close, even at a matching path", async () => {
    const session = new SessionCheckpoints();
    const tab = { snapshot, recoveryKey: snapshot.path };
    const remove = vi.fn().mockResolvedValue(undefined);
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
    const remove = vi.fn().mockResolvedValue(undefined);
    await session.discard(tab, remove);
    expect(remove).not.toHaveBeenCalled();
    await session.discard(tab, remove, true);
    expect(remove).toHaveBeenCalledExactlyOnceWith(openedCheckpoint);
  });

  it("preserves the owned checkpoint until the tab is certainly clean", async () => {
    const session = new SessionCheckpoints();
    const tab = { snapshot, recoveryKey: snapshot.path };
    session.written.set(checkpointKey(snapshot), entry(snapshot.path));
    const remove = vi.fn().mockResolvedValue(undefined);
    await session.discard({ ...tab, uncertainDirty: true }, remove);
    await session.discard({ ...tab, snapshot: { ...snapshot, dirty: true } }, remove);
    expect(remove).not.toHaveBeenCalled();
    await session.discard(tab, remove);
    expect(remove).toHaveBeenCalledExactlyOnceWith(entry(snapshot.path));
  });

  it("keeps the original and recovered Open Both documents independent", async () => {
    const session = new SessionCheckpoints();
    const recovered = entry(snapshot.path);
    const source = { snapshot, recoveryKey: recoveryKeyForPath(snapshot.path, [recovered.docKey]) };
    expect(source.recoveryKey).not.toBe(recovered.docKey);
    const copy = { ...snapshot, document: "doc-2", path: recovered.checkpointPath };
    session.written.set(checkpointKey(copy), recovered);
    session.written.set(checkpointKey(snapshot), entry(source.recoveryKey));
    const remove = vi.fn().mockResolvedValue(undefined);
    await session.discard(source, remove);
    expect(remove).toHaveBeenCalledExactlyOnceWith(entry(source.recoveryKey));
    expect(session.written.get(checkpointKey(copy))).toBe(recovered);
  });

  it("waits for a pathless import's write to publish before cleanup", async () => {
    const session = new SessionCheckpoints();
    const tab = { snapshot: { ...snapshot, path: "", importedPath: "/art.png" }, recoveryKey: "rec-art" };
    const key = checkpointKey(tab.snapshot);
    const remove = vi.fn().mockResolvedValue(undefined);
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
  for (const folder of ["recovery", "photo-merge-tmp", "external-imports", "vision-work", "gen-expand-tmp", "window-captures"]) {
    for (const path of [`/app/${folder}/nested/out.png`, `C:\\App\\${folder.toUpperCase()}\\out.jpg`]) {
      expect(isInternalStagingPath(path)).toBe(true);
      expect(dialog(path)).not.toContain("Overwrite Source");
    }
  }
  expect(dialog("/work/my-recovery/out.png")).toContain("Overwrite Source");
});

describe("mixed-opacity pointer tracking without native capture", () => {
  it.each(["pointerup", "buttons", "pointercancel", "unmount"])("disarms on %s and ignores later hover", (end) => {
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
    else send(end === "buttons" ? "pointermove" : end, 42, 90, 0);
    send("pointermove", 42, 99, 0);
    send("pointermove", 42, 80, 1);
    send("pointerup", 42, 80, 0);
    expect(input.setPointerCapture).toHaveBeenCalledWith(42);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(0.6);
    expect(finish).toHaveBeenCalledOnce();
    const cancel = end === "pointercancel" || end === "unmount";
    expect(onCancel).toHaveBeenCalledTimes(cancel ? 1 : 0);
    expect(onEnd.mock.calls).toEqual(cancel ? [] : [[0.6]]);
  });
});

describe("partial Photoshop placement", () => {
  const layer: ImportedPsdLayer = {
    kind: "layer", id: "p", name: "Clouds", pngPath: "clouds.png", x: 0, y: 0, width: 4, height: 4,
    opacity: 0.5, mode: "multiply", visible: false, clipped: true, maskPngPath: "mask.png", maskDisabled: true,
  };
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
