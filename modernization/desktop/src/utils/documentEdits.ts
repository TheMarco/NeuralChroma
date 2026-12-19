import type { TextUpdatePayload } from "../components/TextInspector";
import type { DocumentSnapshot, ImportedPsdLayer, LayerNode, RecoveryEntry } from "../protocol";

type Identity = Pick<DocumentSnapshot, "document" | "incarnation" | "session" | "revision">;

export function latestDocument<T extends Identity>(snapshot: T, latest: ReadonlyMap<string, T>): T {
  const current = latest.get(snapshot.document);
  return current && current.incarnation === snapshot.incarnation && current.session === snapshot.session &&
    current.revision >= snapshot.revision ? current : snapshot;
}

export function suggestedXcfPath(path: string): string {
  if (!path || /\.xcf$/i.test(path)) return path;
  return path.replace(/(?:\.xcf\.?(?:gz|bz2|xz)|\.[a-z0-9]{1,8})?$/i, ".xcf");
}

export function allowGroupModes(active: Pick<LayerNode, "kind"> | null, selected: Pick<LayerNode, "kind">[]) {
  return active?.kind === "group" && selected.every((layer) => layer.kind === "group");
}

export function checkpointKey(s: Identity): string {
  return `${s.session ?? ""}:${s.document}:${s.incarnation}`;
}

export function isInternalStagingPath(path: string): boolean {
  return /(?:^|[\\/])(?:recovery|photo-merge-tmp|external-imports|vision-work|gen-expand-tmp|window-captures)[\\/]/i.test(path);
}

export function recoveryKeyForPath(path: string, reserved: (string | undefined)[] = []): string {
  if (path && !reserved.includes(path)) return path;
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `rec-${crypto.randomUUID()}`;
  }
  return `rec-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Ownership starts when the host publishes a verified checkpoint, never on open.
 * Keep cleanup in the same per-tab queue so a pending save cannot resurrect it. */
export class SessionCheckpoints {
  readonly written = new Map<string, RecoveryEntry>();
  readonly pending = new Map<string, Promise<void>>();

  track(key: string, task: Promise<void>) {
    const tracked = task.finally(() => {
      if (this.pending.get(key) === tracked) this.pending.delete(key);
    });
    this.pending.set(key, tracked);
    return tracked;
  }

  discard(
    tab: {
      snapshot: Identity & { dirty: boolean };
      recoveryKey?: string;
      recoveredFromCheckpoint?: boolean;
      uncertainDirty?: boolean;
      openedCheckpoint?: RecoveryEntry;
    },
    remove: (entry: RecoveryEntry) => Promise<void>,
    explicit = false
  ): Promise<void> {
    if (!explicit && needsSave(tab)) return Promise.resolve();
    const key = checkpointKey(tab.snapshot);
    return this.track(key, Promise.resolve(this.pending.get(key)).then(async () => {
      const entry = this.written.get(key) ?? (explicit ? tab.openedCheckpoint : undefined);
      if (!entry || entry.docKey !== tab.recoveryKey) return;
      await remove(entry);
      this.written.delete(key);
    }));
  }
}

export function needsSave(tab: {
  snapshot: { dirty: boolean };
  recoveredFromCheckpoint?: boolean;
  uncertainDirty?: boolean;
}): boolean {
  return Boolean(tab.snapshot.dirty || tab.recoveredFromCheckpoint || tab.uncertainDirty);
}

// Cancellation kills the entire worker, so permission must precede even the first IPC.
export async function restartDecision(
  dirty: boolean, confirmed: boolean, cancel?: () => Promise<boolean>
): Promise<"confirm" | "cancel-failed" | "restart"> {
  if (dirty && !confirmed) return "confirm";
  if (cancel && !(await cancel().catch(() => false))) return "cancel-failed";
  return "restart";
}

export function restartSource<T extends Pick<RecoveryEntry, "checkpointPath" | "revision">>(
  prev: {
    dirty: boolean;
    uncertainDirty?: boolean;
    revision: number;
    checkpointRevision?: number;
    recoveredPath?: string;
    reopenPath: string;
  },
  checkpoint?: T
) {
  const recovery = prev.dirty && checkpoint?.checkpointPath ? checkpoint : undefined;
  const current = recovery && !prev.uncertainDirty &&
    (prev.recoveredPath === recovery.checkpointPath ||
      (prev.checkpointRevision === prev.revision && recovery.revision === prev.revision));
  return {
    path: recovery?.checkpointPath || prev.reopenPath,
    recovery,
    lostEdits: prev.dirty && !current,
  };
}

interface TextJob {
  docId: string;
  incarnation: number;
  session?: string;
  params: TextUpdatePayload;
}

/** Updating a Map entry retains its FIFO position. Merge partial typography edits. */
export class PendingTextUpdates {
  private readonly pending = new Map<string, TextJob>();

  enqueue(doc: Identity, params: TextUpdatePayload) {
    const key = `${doc.document}:${params.layerId}`;
    const last = this.pending.get(key);
    const previous = last?.incarnation === doc.incarnation && last.session === doc.session ? last.params : {};
    this.pending.set(key, {
      docId: doc.document, incarnation: doc.incarnation, session: doc.session,
      params: { ...previous, ...params },
    });
  }

  take(): TextJob | undefined {
    const first = this.pending.entries().next();
    if (first.done) return;
    this.pending.delete(first.value[0]);
    return first.value[1];
  }
}

export function psdPasteArguments(
  layer: Pick<ImportedPsdLayer, "pngPath" | "x" | "y" | "name">, parentId: string, iccPath?: string
) {
  return {
    path: layer.pngPath, x: layer.x, y: layer.y, name: layer.name || "Layer", parentId, position: 0,
    ...(iccPath ? { iccPath } : {}),
  };
}

export interface PlacementResult {
  snapshot?: DocumentSnapshot;
  gestureId?: string;
}

type PlacementCommand = (command: string, args: Record<string, unknown>) => Promise<{
  ok: boolean; data?: PlacementResult; error?: { message: string };
}>;

export function placementAttributes(
  run: PlacementCommand, update: (snapshot: DocumentSnapshot) => void, warnings: string[]
) {
  const deferredMasks: Array<() => Promise<void>> = [];
  async function apply(layer: ImportedPsdLayer, layerId: string) {
    const name = layer.name || (layer.kind === "group" ? "Group" : "Layer");
    const step = async (label: string, command: string, args: Record<string, unknown>) => {
      try {
        const { ok, data, error } = await run(command, args);
        if (!ok) throw Error(error?.message || "rejected");
        if (command === "opacity.begin" && !data?.gestureId) throw Error("missing gesture");
        if (data?.snapshot) update(data.snapshot);
        return data ?? {};
      } catch (error) {
        warnings.push(`${name} — ${label}: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      }
    };
    if (layer.mode && (layer.mode !== "normal" || layer.kind === "group")) {
      await step("blend mode", "layer.setMode", { layerId, mode: layer.mode });
    }
    if (layer.opacity < 0.995) {
      const gestureId = (await step("opacity", "opacity.begin", { layerId }))?.gestureId;
      if (gestureId) {
        const updated = await step("opacity", "opacity.update", { gestureId, opacity: layer.opacity });
        if (!updated || !(await step("opacity", "opacity.commit", { gestureId }))) {
          await step("cancel opacity", "opacity.cancel", { gestureId });
        }
      }
    }
    if (!layer.visible) await step("visibility", "layer.setVisibility", { layerId, visible: false });
    if (layer.clipped) await step("clipping", "layer.setClipping", { layerId, clipped: true });
    if (layer.maskPngPath) {
      const group = layer.kind === "group";
      const mask = async () => {
        const added = await step(group ? "group mask" : "mask", "mask.fromPng", {
          layerId, path: layer.maskPngPath, cropToLayer: group,
        });
        if (added && layer.maskDisabled) {
          await step("disable mask", "mask.setDisabled", { layerId, disabled: true });
        }
      };
      if (group) deferredMasks.push(mask);
      else await mask();
    }
  }
  return { apply, async finish() { for (const mask of deferredMasks) await mask(); } };
}

export function rasterPlacementSummary(name: string, warnings: string[] = []) {
  const message = `Placed ${name || "dropped image"} as new layer`;
  return { warning: warnings.length > 0, message: [message, ...warnings].join(" · ") };
}

export function placementSummary(name: string, total: number, failed: string[], warnings: string[]) {
  const placed = total - failed.length;
  const message = `Placed ${placed} of ${total} layers from “${name}”.` +
    (failed.length ? ` ${failed.length} failed.` : "");
  const issues = [...failed, ...warnings];
  const details = issues.slice(0, 3).join(" · ") + (issues.length > 3 ? ` (+${issues.length - 3} more)` : "");
  return {
    message: details ? `${message} ${details}` : message,
    warning: failed.length > 0 || warnings.length > 0,
  };
}
