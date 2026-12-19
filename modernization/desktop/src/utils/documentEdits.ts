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

export function placementSummary(name: string, total: number, failed: string[], warnings: string[]) {
  const placed = total - failed.length;
  const message = `Placed ${placed} of ${total} layers from “${name}”.` +
    (failed.length ? ` ${failed.length} failed.` : "");
  const details = [...failed, ...warnings].slice(0, 3).join(" · ");
  return {
    message: details ? `${message} ${details}` : message,
    warning: failed.length > 0 || warnings.length > 0,
  };
}
