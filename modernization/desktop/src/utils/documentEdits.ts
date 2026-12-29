import type { TextUpdatePayload } from "../components/TextInspector";
import {
  docCommand, type DirtyRect, type DocumentSnapshot, type Envelope, type ExternalImportResult,
  type ImportedPsdLayer, type LayerNode, type RecoveryEntry, type DiscardStatus,
} from "../protocol";

type Identity = Pick<DocumentSnapshot, "document" | "incarnation" | "session" | "revision">;

export function latestDocument<T extends Identity>(snapshot: T, latest: ReadonlyMap<string, T>): T {
  const current = latest.get(snapshot.document);
  return current && current.incarnation === snapshot.incarnation && current.session === snapshot.session &&
    current.revision >= snapshot.revision ? current : snapshot;
}

export type CompactState = Pick<DocumentSnapshot, "session" | "document" | "incarnation" | "revision" |
  "dirty" | "path" | "name" | "width" | "height"> & {
  imported?: boolean;
  importedPath?: string;
  protectedOpen?: boolean;
  canDisplayFaithfully?: boolean;
  compatibilityIssueCount?: number;
  compatibilitySummaries?: string[];
  history?: Pick<DocumentSnapshot["history"], "undoDepth" | "redoDepth">;
};

export type OpenResponse = { snapshot?: DocumentSnapshot; compact?: boolean; state?: CompactState; warnings?: string[] };

function compactCompatibility(state: CompactState, previous?: DocumentSnapshot["compatibility"]) {
  if (state.protectedOpen == null || state.canDisplayFaithfully == null) return previous;
  const { protectedOpen, canDisplayFaithfully, compatibilityIssueCount } = state;
  const summaries = state.compatibilitySummaries ?? [];
  const issues = previous?.issues.length && previous.issues.length === compatibilityIssueCount
    ? previous.issues : summaries.map((summary) => ({
        summary, detail: summary, classification: "approximate" as const, canDisplayFaithfully,
        layerId: null, layerName: null, resource: null,
      }));
  return { protectedOpen, canDisplayFaithfully, compatibilityIssueCount, issues };
}

export function openedSnapshot(env: Envelope<OpenResponse>, path: string): DocumentSnapshot | undefined {
  if (!env.ok || !env.data) return;
  const { snapshot, compact, state, warnings } = env.data;
  if (snapshot) return snapshot;
  if (!compact || !state?.session || state.session !== env.session || !state.history) return;
  const { undoDepth, redoDepth } = state.history;
  return {
    ...state, exchangeSeq: env.exchangeSeq, oversizedSnapshot: true, layers: [],
    name: state.name || path.split(/[\\/]/).pop() || "Untitled",
    compatibility: compactCompatibility(state),
    precision: "unknown", warnings: [...(warnings ?? []), ...(state.compatibilitySummaries ?? [])], dirtyCount: Number(state.dirty),
    history: { undoDepth, redoDepth, canUndo: undoDepth > 0, canRedo: redoDepth > 0, undoLabel: null, redoLabel: null },
  };
}

export function mergeCompactState(base: DocumentSnapshot, state: CompactState, exchangeSeq?: number, savedPath?: string) {
  if (checkpointKey(base) !== checkpointKey(state) || exchangeSeq == null ||
      state.revision < base.revision || exchangeSeq < (base.exchangeSeq ?? 0)) return;
  return {
    ...base, compatibility: compactCompatibility(state, base.compatibility), exchangeSeq, dirty: state.dirty, revision: state.revision,
    width: state.width, height: state.height,
    path: savedPath || state.path || base.path, name: state.name || base.name,
    imported: savedPath ? false : state.imported ?? base.imported,
    importedPath: savedPath ? "" : state.importedPath ?? base.importedPath,
    history: state.history ? { ...base.history, ...state.history,
      canUndo: state.history.undoDepth > 0, canRedo: state.history.redoDepth > 0 } : base.history,
  };
}

export function requireWorkerSession(doc: Pick<DocumentSnapshot, "session">) {
  if (!doc.session?.trim()) throw new Error("STALE_SESSION: Missing originating worker");
  return doc.session;
}

export function assistMatchesDocument(
  job: { workerSession: string; documentId: string; incarnation: number },
  doc: DocumentTarget | null,
) {
  return !!doc?.session && job.workerSession === doc.session &&
    job.documentId === doc.document && job.incarnation === doc.incarnation;
}

export function boundDocument(target: DocumentTarget) {
  return { expectedSession: requireWorkerSession(target), document: target.document, incarnation: target.incarnation };
}

// Finder, recents, drops and restart must agree even for formats without
// an explicit picker entry. Native raster import preserves HDR precision.
export function imageOpenRoute(path: string) {
  if (/\.xcf(?:\.?(?:gz|bz2|xz))?$/i.test(path)) return "project";
  if (/\.(hdr|png|jpe?g|webp|tiff?)$/i.test(path)) return "raster";
  return "external";
}

export function suggestedXcfPath(path: string): string {
  if (!path || /\.xcf$/i.test(path)) return path;
  return path.replace(/(?:\.xcf\.?(?:gz|bz2|xz)|\.[a-z0-9]{1,8})?$/i, ".xcf");
}

export function allowGroupModes(active: Pick<LayerNode, "kind"> | null, selected: Pick<LayerNode, "kind">[]) {
  return active?.kind === "group" && selected.every((layer) => layer.kind === "group");
}

type DocumentTarget = Omit<Identity, "revision">;

export function checkpointKey(s: DocumentTarget): string {
  return `${s.session ?? ""}:${s.document}:${s.incarnation}`;
}

type PreviewStamp = Pick<DocumentSnapshot, "revision" | "exchangeSeq">;
type BlendPreviewRequest = DocumentTarget & {
  restoredAt?: PreviewStamp;
  preview: { layerId: string; mode: string; preview: true } | { restorePreview: true };
};

/** Coalesce within one document only. A leave behind a slow hover keeps its
 * FIFO position when another tab starts previewing. */
export class BlendPreviewQueue {
  private readonly desired = new Map<string, BlendPreviewRequest>();
  private readonly originals = new Map<string, { layerId: string; mode: string; applied?: PreviewStamp }>();
  private readonly latestUnmasked = new Map<string, DocumentSnapshot>();
  private readonly publish = new Map<string, (snapshot: DocumentSnapshot) => void>();
  private active?: BlendPreviewRequest;
  private draining?: Promise<void>;

  get hovering() { return this.originals.size > 0; }

  // The worker snapshot includes committed edits that can overtake their
  // notifications. Only the previewed mode is transient, even inside groups.
  committedSnapshot(snapshot: DocumentSnapshot, hoverReply = false): DocumentSnapshot {
    const original = this.originals.get(checkpointKey(snapshot));
    if (!original) return snapshot;
    if (!hoverReply) this.rememberSnapshot(checkpointKey(snapshot), snapshot);
    const restore = (layers: LayerNode[]): LayerNode[] => {
      let changed = false;
      const next = layers.map((layer) => {
        if (layer.id === original.layerId && layer.mode !== original.mode) {
          changed = true;
          return { ...layer, mode: original.mode };
        }
        if (layer.children?.length) {
          const children = restore(layer.children);
          if (children !== layer.children) {
            changed = true;
            return { ...layer, children };
          }
        }
        return layer;
      });
      return changed ? next : layers;
    };
    const layers = restore(snapshot.layers);
    return layers === snapshot.layers ? snapshot : { ...snapshot, layers };
  }

  isHovering(doc: DocumentTarget) { return this.originals.has(checkpointKey(doc)); }

  has(doc: DocumentTarget) {
    const key = checkpointKey(doc);
    return this.originals.has(key) || this.desired.has(key) ||
      (this.active !== undefined && checkpointKey(this.active) === key);
  }

  private enqueue({ document, incarnation, session }: DocumentTarget, preview: BlendPreviewRequest["preview"]) {
    const request = { document, incarnation, session, preview };
    this.desired.set(checkpointKey(request), request);
  }

  hover(doc: DocumentTarget & Partial<PreviewStamp>, layer: Pick<LayerNode, "id" | "mode">, mode: string) {
    const key = checkpointKey(doc);
    if (!this.originals.has(key)) {
      this.originals.set(key, {
        layerId: layer.id, mode: layer.mode ?? "normal",
        applied: doc.revision === undefined ? undefined : { revision: doc.revision, exchangeSeq: doc.exchangeSeq },
      });
    }
    this.enqueue(doc, { layerId: layer.id, mode, preview: true });
  }

  restore(doc: DocumentTarget) {
    const key = checkpointKey(doc);
    if (!this.has(doc)) return;
    this.forget(key);
    if (!this.desired.has(key) && this.active && "restorePreview" in this.active.preview &&
        checkpointKey(this.active) === key) return;
    this.enqueue(doc, { restorePreview: true });
  }

  takeForCommit(doc: DocumentTarget) {
    const key = checkpointKey(doc);
    const original = this.originals.get(key);
    this.forget(key);
    // An already queued leave still needs to restore before the commit.
    if (original) this.desired.delete(key);
    return original;
  }

  private forget(key: string) {
    this.originals.delete(key);
    this.latestUnmasked.delete(key);
    this.publish.delete(key);
  }

  private rememberSnapshot(key: string, snapshot: DocumentSnapshot) {
    const previous = this.latestUnmasked.get(key);
    if (!previous || (snapshot.revision >= previous.revision &&
        (snapshot.exchangeSeq ?? 0) >= (previous.exchangeSeq ?? 0))) {
      this.latestUnmasked.set(key, snapshot);
    }
  }

  // Events can overtake a preview response. Use the worker exchange order
  // to decide which projection won, without sending another restore IPC.
  reconcileRestoration(snapshot: DocumentTarget & PreviewStamp, authoritative?: DocumentSnapshot) {
    const key = checkpointKey(snapshot);
    if (!this.originals.has(key) || this.desired.has(key)) return;
    if (authoritative) this.rememberSnapshot(key, authoritative);
    if (this.active && checkpointKey(this.active) === key) {
      const previous = this.active.restoredAt;
      if (!previous || snapshot.revision > previous.revision ||
          (snapshot.revision === previous.revision && (snapshot.exchangeSeq ?? 0) >= (previous.exchangeSeq ?? 0))) {
        this.active.restoredAt = { revision: snapshot.revision, exchangeSeq: snapshot.exchangeSeq };
      }
    } else {
      this.clearRestored(key, snapshot);
    }
  }

  private clearRestored(key: string, restored: PreviewStamp) {
    const applied = this.originals.get(key)?.applied;
    if (applied && (applied.revision > restored.revision ||
        (applied.exchangeSeq ?? 0) > (restored.exchangeSeq ?? Infinity))) return;
    const snap = this.latestUnmasked.get(key);
    const publish = this.publish.get(key);
    this.forget(key);
    if (snap && snap.revision >= restored.revision &&
        (snap.exchangeSeq ?? 0) >= (restored.exchangeSeq ?? 0)) publish?.(snap);
  }

  drain(
    send: (request: BlendPreviewRequest) => Promise<PreviewStamp | void>,
    onRestorationWon?: (snapshot: DocumentSnapshot) => void
  ): Promise<void> {
    if (this.draining) return this.draining;
    this.draining = Promise.resolve().then(async () => {
      try {
        for (const [key, request] of this.desired) {
          this.desired.delete(key);
          this.active = request;
          if (onRestorationWon && "preview" in request.preview) this.publish.set(key, onRestorationWon);
          const applied = await send(request);
          this.active = undefined;
          const original = this.originals.get(key);
          if (original && "preview" in request.preview && !this.desired.has(key)) {
            if (applied) original.applied = { revision: applied.revision, exchangeSeq: applied.exchangeSeq };
            if (request.restoredAt) {
              this.clearRestored(key, request.restoredAt);
            }
          }
        }
      } finally {
        this.active = undefined;
        this.draining = undefined;
      }
    });
    return this.draining;
  }
}

export function isInternalStagingPath(path: string): boolean {
  return /(?:^|[\\/])(?:recovery|photo-merge-tmp|external-imports|vision-work|gen-expand-tmp|window-captures|clipboard)[\\/]/i.test(path);
}

/** Compare output names conservatively on case-insensitive volumes. Uppercasing
 * expands ligatures and ß, and unifies final and medial Greek sigma. */
export function outputPathKey(path: string): string {
  return path.normalize("NFC").toLowerCase().toUpperCase().normalize("NFC");
}

/** Only formats with a matching local encoder can replace their source. */
export function sourceExportFormat(path: string) {
  if (isInternalStagingPath(path)) return null;
  const ext = /\.(png|jpe?g|webp|tiff?|hdr)$/i.exec(path)?.[1].toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "jpeg";
  if (ext === "tif" || ext === "tiff") return "tiff";
  if (ext === "png" || ext === "webp" || ext === "hdr") return ext;
  return null;
}

export function makeRecoveryKey(): string {
  if (typeof crypto.randomUUID === "function") return `rec-${crypto.randomUUID()}`;
  // WebViews can expose getRandomValues without the secure-context UUID API.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `rec-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface UncertaintyStamp {
  token: number;
  exchangeSeq?: number;
  // Keep unsequenced notifications protected even if a delayed, sequenced
  // notification for an older edit arrives afterwards.
  unsequencedToken?: number;
}

interface CheckpointTab {
  snapshot: Identity & { dirty: boolean };
  recoveryKey?: string;
  recoveredFromCheckpoint?: boolean;
  uncertainDirty?: boolean;
  uncertainAt?: UncertaintyStamp;
  openedCheckpoint?: RecoveryEntry;
}

type HistoryDirection = "undo" | "redo";
export type HistoryAction = { kind: HistoryDirection } | { kind: "jump"; direction: HistoryDirection; steps: number };

const spokenNumbers = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];

export function textHistoryAction(text: string, source: "palette" | "voice"): HistoryAction | undefined {
  const normalized = text.trim().toLowerCase();
  const match = normalized.match(/\b(undo|redo|step back|step forward)\b(?:\s+(\d+|[a-z]+)\b(?:\s+(?:steps?|times?)\b)?)?/);
  if (!match || (source === "palette" && match[0] !== normalized)) return;
  const direction = match[1] === "redo" || match[1] === "step forward" ? "redo" : "undo";
  const count = match[2];
  const steps = count && /^\d+$/.test(count) ? Number(count) : spokenNumbers.indexOf(count);
  if (steps === 0) return;
  if (steps > 0) return { kind: "jump", direction, steps: Math.min(20, steps) };
  if (!count || source === "voice") return { kind: direction };
}

export type VoiceTarget = DocumentTarget & { layerId: string | null };

/** Final results are immutable and precede the changing interim suffix. */
export function voiceResultHandler(
  handleVoicePhraseRef: { current: (transcript: string, target: VoiceTarget | null) => Promise<void> },
  setTranscript: (transcript: string) => void,
  captureTarget: () => VoiceTarget | null
) {
  const finalized = new Set<number>();
  let pending = Promise.resolve();
  return (ev: { resultIndex?: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => {
    const start = Math.max(0, ev.resultIndex ?? 0);
    for (let i = start; i < ev.results.length; i++) {
      const result = ev.results[i];
      const transcript = result[0]?.transcript ?? "";
      if (i === ev.results.length - 1 || result.isFinal) setTranscript(transcript);
      if (!result.isFinal || finalized.has(i)) continue;
      finalized.add(i);
      if (transcript.trim()) {
        const target = captureTarget();
        const dispatch = () => handleVoicePhraseRef.current(transcript, target);
        pending = pending.then(dispatch, dispatch);
      }
    }
    return pending;
  };
}

export async function runHistoryCommand(
  target: DocumentTarget, action: HistoryAction, hooks: {
    cancelBlendModePreview: (target: DocumentTarget) => Promise<void>;
    prepare?: () => Promise<boolean>;
    recordCommandTiming: (command: string, env: Envelope<unknown>) => void;
    handleProtocolFailure: (command: string, env: Envelope<unknown>) => void;
    applyHistorySnapshot: (snapshot: DocumentSnapshot, regions?: DirtyRect[]) => void;
  }
) {
  await hooks.cancelBlendModePreview(target);
  if (hooks.prepare && !await hooks.prepare()) return;
  const command = "history." + action.kind;
  const env = await docCommand<{ snapshot: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(command, {
    ...boundDocument(target),
    arguments: action.kind === "jump" ? { direction: action.direction, steps: action.steps } : {},
  });
  hooks.recordCommandTiming(command, env);
  if (!env.ok || !env.data?.snapshot) {
    hooks.handleProtocolFailure(command, env);
    return;
  }
  const { snapshot, dirtyRegions } = env.data;
  hooks.applyHistorySnapshot(snapshot, dirtyRegions);
  return snapshot;
}

interface EditHooks {
  applySnapshot: (snapshot: DocumentSnapshot, regions?: DirtyRect[]) => void;
  reconcileRestoration: (snapshot: DocumentSnapshot) => void;
  handleProtocolFailure: (command: string, env: Envelope<unknown>) => void;
}

export async function runOpacityCommand(
  target: DocumentSnapshot, layerId: string, layerIds: string[], opacity: number,
  hooks: EditHooks & { cancelBlendModePreview: (target: DocumentTarget) => Promise<void> }
) {
  await hooks.cancelBlendModePreview(target);
  return runPreviewCommand(target, layerIds.length > 1 ? { layerId, layerIds } : { layerId }, hooks, { kind: "opacity", opacity });
}

export function runLiveFilterCommand(target: DocumentSnapshot, args: Record<string, unknown>, hooks: EditHooks) {
  return runPreviewCommand(target, args, hooks, { kind: "filter" });
}

/** Damage and restoration belong to the whole gesture, including a no-op
 * commit or a failed command followed by cancellation. */
async function runPreviewCommand(
  target: DocumentSnapshot, args: Record<string, unknown>, hooks: EditHooks,
  action: { kind: "filter" } | { kind: "opacity"; opacity: number }
) {
  const identity = boundDocument(target);
  const regions: DirtyRect[] = [];
  let restored: PreviewStamp | undefined;
  let damageKnown = true;
  type Reply = { previewId?: string; gestureId?: string; revision?: number; snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[]; restoredPreview?: boolean };
  const send = async (command: string, args: Record<string, unknown>) => {
    const env = await docCommand<Reply>(command, { ...identity, arguments: args });
    const damage = env.ok ? env.data : env.error?.details;
    if (damage?.restoredPreview) {
      restored = {
        revision: damage.revision ?? env.data?.snapshot?.revision ?? target.revision,
        exchangeSeq: env.exchangeSeq ?? env.data?.snapshot?.exchangeSeq,
      };
    }
    if (damage?.dirtyRegions) regions.push(...damage.dirtyRegions);
    else if (env.ok || damage?.restoredPreview) damageKnown = false;
    return env;
  };
  const apply = (snapshot: DocumentSnapshot) => {
    if (restored) hooks.reconcileRestoration({
      ...snapshot, ...restored, exchangeSeq: restored.exchangeSeq ?? snapshot.exchangeSeq,
    });
    // A reply without damage information needs a full refresh even if the
    // final commit was a no-op and the revision did not advance.
    hooks.applySnapshot(snapshot, damageKnown ? regions : [
      { x: 0, y: 0, width: snapshot.width, height: snapshot.height },
    ]);
  };
  const filter = action.kind === "filter";
  const beginCommand = filter ? "filter.previewBegin" : "opacity.begin";
  const begin = await send(beginCommand, args);
  const id = filter ? begin.data?.previewId : begin.data?.gestureId;
  if (!begin.ok || !id) {
    hooks.handleProtocolFailure(beginCommand, begin);
    return;
  }
  const token = filter ? { previewId: id } : { gestureId: id };
  let committed = false;
  try {
    if (!filter) {
      const update = await send("opacity.update", { ...token, opacity: action.opacity });
      if (!update.ok) {
        hooks.handleProtocolFailure("opacity.update", update);
        return;
      }
    }
    const command = filter ? "filter.commitLive" : "opacity.commit";
    const end = await send(command, token);
    if (end.ok && end.data?.snapshot) {
      committed = true;
      apply(end.data.snapshot);
      return end.data.snapshot;
    }
    hooks.handleProtocolFailure(command, end);
  } finally {
    if (!committed) {
      const cancel = await send(filter ? "filter.previewAbort" : "opacity.cancel", token).catch(() => undefined);
      if (cancel?.data?.snapshot) apply(cancel.data.snapshot);
      else {
        const fresh = await docCommand<Reply>("document.snapshot", identity).catch(() => undefined);
        if (fresh?.data?.snapshot) apply(fresh.data.snapshot);
      }
    }
  }
}

type CheckpointCleanup = { retired: boolean; cleared: boolean };

/** Ownership starts when the host publishes a verified checkpoint, never on open.
 * Keep cleanup in the same per-tab queue so a pending save cannot resurrect it. */
export class SessionCheckpoints {
  private readonly latest = new Map<string, { revision: number; dirty: boolean }>();
  readonly written = new Map<string, RecoveryEntry>();
  readonly pending = new Map<string, Promise<void>>();

  // This map also owns uncertainty for documents whose tab hasn't opened yet.
  private readonly uncertain = new Map<string, UncertaintyStamp>();
  private readonly savedThrough = new Map<string, number>();
  private token = 0;

  markUncertain(target: DocumentTarget, exchangeSeq?: number) {
    const key = checkpointKey(target);
    if (exchangeSeq != null && exchangeSeq < (this.savedThrough.get(key) ?? 0)) return;
    const previous = this.uncertain.get(key);
    const token = ++this.token;
    this.uncertain.set(key, {
      token,
      exchangeSeq: exchangeSeq == null ? previous?.exchangeSeq : Math.max(exchangeSeq, previous?.exchangeSeq ?? 0),
      unsequencedToken: exchangeSeq == null ? token : previous?.unsequencedToken,
    });
  }

  protect<T extends CheckpointTab>(tab: T): T {
    const stamp = this.uncertain.get(checkpointKey(tab.snapshot));
    return stamp && stamp !== tab.uncertainAt ? { ...tab, uncertainDirty: true, uncertainAt: stamp } : tab;
  }

  isUncertain(key: string) { return this.uncertain.has(key); }

  beginSave() { return this.token; }

  acceptSave(saved: DocumentSnapshot, started: number, latest?: DocumentSnapshot) {
    const key = checkpointKey(saved);
    if (saved.dirty || !latest || checkpointKey(latest) !== key ||
        latest.revision !== saved.revision || latest.exchangeSeq !== saved.exchangeSeq) return false;
    const stamp = this.uncertain.get(key);
    if (stamp && ((stamp.unsequencedToken ?? 0) > started ||
        (stamp.exchangeSeq !== undefined && (saved.exchangeSeq ?? 0) <= stamp.exchangeSeq))) return false;
    this.uncertain.delete(key);
    if (saved.exchangeSeq !== undefined) this.savedThrough.set(key, saved.exchangeSeq);
    this.latest.set(key, { revision: saved.revision, dirty: false });
    return true;
  }

  /** Called only after snapshot ordering has accepted the update. Queue
   * behind any in-flight publication so an older edit cannot reappear. */
  reconcileClean<T extends CheckpointTab>(
    tab: T, snapshot: DocumentSnapshot, checkpointTab: (tab: T) => void,
    discardTabCheckpoint: (tab: T) => Promise<CheckpointCleanup | void>
  ) {
    const key = checkpointKey(snapshot);
    this.latest.set(key, { revision: snapshot.revision, dirty: snapshot.dirty || !!tab.uncertainDirty });
    if (snapshot.dirty || this.uncertain.has(key) || checkpointKey(tab.snapshot) !== key ||
        (!this.written.has(key) && !this.pending.has(key))) return;
    const clean = { ...tab, snapshot };
    if (tab.recoveredFromCheckpoint) checkpointTab(clean);
    else void discardTabCheckpoint(clean);
  }

  shouldPublish(tab: CheckpointTab) {
    const published = this.written.get(checkpointKey(tab.snapshot));
    return (!published || published.revision < tab.snapshot.revision) &&
      Boolean(tab.snapshot.dirty || tab.uncertainDirty || (tab.recoveredFromCheckpoint && published));
  }

  publish(tab: CheckpointTab, write: (previous?: RecoveryEntry) => Promise<RecoveryEntry | undefined>) {
    const key = checkpointKey(tab.snapshot);
    const pending = this.pending.get(key);
    // Undo can reach the clean recovery baseline while an edit is publishing.
    // Register its successor immediately so restart and discard wait for both.
    if (pending && (!tab.recoveredFromCheckpoint || tab.snapshot.dirty)) return pending;
    if (!pending && !this.shouldPublish(tab)) return Promise.resolve();
    const publish = async () => {
      const latest = this.latest.get(key);
      if (latest && latest.revision > tab.snapshot.revision) return;
      if (!this.shouldPublish(tab)) return;
      const entry = await write(this.written.get(key) ?? tab.openedCheckpoint);
      if (typeof entry?.revision === "number") this.written.set(key, entry);
    };
    return this.track(key, pending ? pending.then(publish) : publish());
  }

  track(key: string, task: Promise<void>) {
    const tracked = task.finally(() => {
      if (this.pending.get(key) === tracked) this.pending.delete(key);
    });
    this.pending.set(key, tracked);
    return tracked;
  }

  async discard(
    tab: CheckpointTab,
    remove: (entry: RecoveryEntry) => Promise<DiscardStatus>,
    explicit: boolean | "saved" = false
  ): Promise<CheckpointCleanup> {
    const result = { retired: false, cleared: false };
    if (!explicit && needsSave(tab)) return result;
    const key = checkpointKey(tab.snapshot);
    const cleanRevision = tab.snapshot.revision;
    await this.track(key, Promise.resolve(this.pending.get(key)).then(async () => {
      const entry = this.written.get(key) ?? (explicit ? tab.openedCheckpoint : undefined);
      const latest = this.latest.get(key);
      // Only a deliberate discard can override changes received while queued.
      // A reopened checkpoint's previous worker used a different revision counter.
      if (explicit !== true && (this.uncertain.has(key) || latest?.dirty ||
          (latest && latest.revision > cleanRevision) ||
          (entry && entry !== tab.openedCheckpoint && entry.revision > cleanRevision))) return;
      if (!entry) { result.retired = result.cleared = true; return; }
      if (entry.docKey !== tab.recoveryKey) return;
      const status = await remove(entry);
      if (status !== "deleted" && status !== "absent" && status !== "replaced") return;
      if (this.written.get(key) === entry) this.written.delete(key);
      result.retired = true;
      // A competing generation is never ours to delete or use as an autosave baseline.
      if (status === "replaced") return;
      // The disk generation is gone even if another edit won the IPC race.
      const current = this.latest.get(key);
      result.cleared = explicit === true || (!this.uncertain.has(key) && !current?.dirty &&
        (!current || current.revision <= cleanRevision));
    }));
    return result;
  }
}

export function needsSave(tab: ({ snapshot: { dirty: boolean } } | { dirty: boolean }) & {
  recoveredFromCheckpoint?: boolean;
  uncertainDirty?: boolean;
}): boolean {
  const dirty = "snapshot" in tab ? tab.snapshot.dirty : tab.dirty;
  return Boolean(dirty || tab.recoveredFromCheckpoint || tab.uncertainDirty);
}

// Cancellation kills the entire worker, so permission must precede even the first IPC.
export async function restartDecision(
  dirty: boolean, confirmed: boolean, cancel?: () => Promise<boolean>
): Promise<"confirm" | "cancel-failed" | "restart"> {
  if (dirty && !confirmed) return "confirm";
  if (cancel && !(await cancel().catch(() => false))) return "cancel-failed";
  return "restart";
}

export function ownedCheckpoint(entry?: RecoveryEntry, owner?: RecoveryEntry) {
  return entry && owner && owner.docKey === entry.docKey && owner.generation === entry.generation &&
    owner.checkpointPath === entry.checkpointPath ? entry : undefined;
}

export function restartSource<T extends Pick<RecoveryEntry, "checkpointPath" | "revision">>(
  prev: {
    dirty: boolean;
    uncertainDirty?: boolean;
    recoveredFromCheckpoint?: boolean;
    revision: number;
    checkpointRevision?: number;
    recoveredPath?: string;
    reopenPath: string;
  },
  checkpoint?: T
) {
  const needsRecovery = needsSave(prev);
  const recovery = needsRecovery && checkpoint?.checkpointPath ? checkpoint : undefined;
  const current = recovery && !prev.uncertainDirty &&
    (prev.recoveredPath === recovery.checkpointPath ||
      (prev.checkpointRevision === prev.revision && recovery.revision === prev.revision));
  return {
    path: recovery?.checkpointPath || prev.reopenPath,
    recovery,
    lostEdits: needsRecovery && !current,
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
  pathId?: string;
  filterId?: string;
  previewId?: string;
  layerId?: string;
  snapshot?: DocumentSnapshot;
  gestureId?: string;
}

type PlacementCommand = (command: string, args: Record<string, unknown>) => Promise<{
  ok: boolean; data?: PlacementResult; error?: { message: string; target?: string };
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
    const applyVector=async()=>{
      const v=layer.vectorPath;
      if(!v)return;
      const path = await step("vector contour","path.create",{name:name+" mask",closed:true,points:v.points});
      if(!path?.pathId)return;
      const mask=await step("vector mask","path.vectorMask",{action:layer.maskPngPath?"wrap":"link",layerId,pathId:path.pathId});
      if(!mask)return;
      const target=mask.layerId??layerId;
      for(const [i,part] of (v.parts??[]).entries()){
        const contour=await step("mask contour","path.create",{name:name+" mask "+(i+2),closed:true,points:part.points});
        if(contour?.pathId)await step("combine contours","path.vectorMask",{action:"combine",operation:part.op,layerId:target,pathId:contour.pathId});
      }
      if(v.disabled)await step("disable vector mask","mask.setDisabled",{layerId:target,disabled:true});
    };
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
    if(layer.vectorPath){
      if(layer.kind==="group") deferredMasks.push(applyVector);
      else await applyVector();
    }
  }
  return { apply, async finish() { for (const mask of deferredMasks) await mask(); } };
}

export function stagedImportFiles(result: ExternalImportResult, source: string): string[] {
  return [
    result.rasterPath, result.iccPath, result.exifPath, result.xmpPath,
    ...(result.alphaChannels ?? []).map(channel => channel.path),
    ...result.layers.flatMap((layer) => [layer.pngPath, layer.floatPath, layer.maskPngPath, layer.filterMaskPath, layer.smartObject?.path]),
  ].filter((p): p is string => !!p && p !== source);
}

export async function finalizeExternalImport(
  run: PlacementCommand, sourcePath: string, result: ExternalImportResult, warnings: string[]
) {
  // The worker inserts channels at the top. Preserve the PSD plane order
  // and restore them before finalizeImport marks the document clean.
  let latest: DocumentSnapshot | undefined;
  const plateSet = result.alphaChannels?.some(c => c.process) ? crypto.randomUUID() : undefined;
  for (const { name, path,spotColor,solidity, process } of [...(result.alphaChannels ?? [])].reverse()) {
    const { ok, data, error } = await run("channel.fromPng", { name, path,...(spotColor?{spotColor,solidity}:{} ),
      ...(process ? { plateSet, processMode: process.mode, plateIndex: process.index } : {}) });
    if (ok && data?.snapshot) latest = data.snapshot;
    else warnings.push(name + " could not be restored. " + (error?.message ?? ""));
  }
  const args: Record<string, string> = { sourcePath };
  if (result.exifPath) args.exifPath = result.exifPath;
  if (result.xmpPath) args.xmpPath = result.xmpPath;
  // Metadata is optional. A malformed packet must not lose the other resource
  // or leave a document pointing at its temporary raster after cleanup.
  for (;;) {
    const { ok, data, error } = await run("document.finalizeImport", { ...args });
    if (ok && data?.snapshot) return data.snapshot;
    const field = error?.target;
    if ((field === "exifPath" || field === "xmpPath") && args[field]) {
      warnings.push((field === "exifPath" ? "EXIF" : "XMP") + " could not be loaded. " + error?.message);
      delete args[field];
      continue;
    }
    warnings.push(error?.message || "Could not finalize the imported document.");
    return latest;
  }
}

export interface ImportWarning {
  severity: "warning";
  message: string;
  details?: string;
}

type RecoveryBanner = { message: string; visionConflict?: unknown; mcpStalePlacement?: unknown };

export function nextBannerOnTabSwitch<T extends RecoveryBanner, U extends RecoveryBanner | null>(
  current: T | null, nextTabWarning?: U
) {
  if (current?.visionConflict || current?.mcpStalePlacement || nextTabWarning === undefined) return current;
  return nextTabWarning;
}

async function assignImportedProfile(run: PlacementCommand, iccPath: string, warnings: string[], result: ExternalImportResult) {
  const mode = result.alphaChannels?.find(c => c.process)?.process?.mode;
  if (mode === "lab") return;
  const profile = await run("image.colorProfile", { action: mode === "cmyk" ? "softProof" : "assign", iccPath });
  if (profile.ok && profile.data?.snapshot) return profile.data.snapshot;
  warnings.push(profile.error?.message || "Could not assign the embedded color profile.");
}

export async function finishRasterImport(
  run: PlacementCommand, snapshot: DocumentSnapshot, source: string, result: ExternalImportResult,
  externalWarnings: readonly string[]
) {
  const warnings = [...externalWarnings];
  const { dpiX, dpiY, iccPath } = result;
  if (typeof dpiX === "number" && dpiX >= 1 && dpiX <= 2400 &&
      typeof dpiY === "number" && dpiY >= 1 && dpiY <= 2400) {
    const resolution = await run("image.setResolution", { resolutionX: dpiX, resolutionY: dpiY });
    if (resolution.ok && resolution.data?.snapshot) snapshot = resolution.data.snapshot;
  }
  if (iccPath) snapshot = await assignImportedProfile(run, iccPath, warnings, result) ?? snapshot;
  snapshot = await finalizeExternalImport(run, source, result, warnings) ?? snapshot;
  return { snapshot, importWarning: rasterImportWarning(snapshot, warnings, result.formatLabel) };
}

export function rasterImportWarning(
  snapshot: DocumentSnapshot, notes: readonly string[] = [], label = snapshot.name
): ImportWarning | undefined {
  const warnings = [...new Set([...notes, ...(snapshot.warnings ?? [])])];
  return warnings.length ? {
    severity: "warning",
    message: `Imported ${label || snapshot.name} with notes: ${warnings.slice(0, 3).join(" · ")}` +
      (warnings.length > 3 ? ` (+${warnings.length - 3} more)` : ""),
    details: warnings.join("\n"),
  } : undefined;
}

/** One accumulator per Open operation. Only batch callers defer their banners. */
export async function openMultiplePaths(
  paths: string[],
  open: (path: string, options?: { onImportWarning: (warning: ImportWarning) => void }) => Promise<boolean>
) {
  if (paths.length < 2) {
    if (paths.length) await open(paths[0]);
    return;
  }
  const notes: Array<{ name: string; warning: ImportWarning }> = [];
  for (const path of paths) {
    const name = path.split(/[\\/]/).pop() || path;
    await open(path, { onImportWarning: (warning) => notes.push({ name, warning }) });
  }
  if (!notes.length) return;
  return {
    severity: "warning" as const,
    message: notes.map(({ name, warning }) => `${name} — ${warning.message}`).join(" · "),
    details: notes.map(({ name, warning }) => `${name}\n${warning.details ?? warning.message}`).join("\n\n"),
    importWarnings: notes.map(({ warning }) => warning),
  };
}

// Both File > Open and dropping a PSD into another document use this path.
// Effect commands can return a different selection. Keep the original layer ID
// for later mask assignment, group membership, clipping and opacity.
export async function placePsdLayer(
  run: PlacementCommand, layer: ImportedPsdLayer, warnings: string[], parentId?: string, iccPath?: string
) {
  const created = await placePsdSource(run, layer, warnings, parentId, iccPath);
  const layerId = created.data?.layerId;
  if (!created.ok || !created.data || !layerId) return created;
  let snapshot = created.data.snapshot;
  const step = async (cmd: string, args: Record<string, unknown>) => {
    const env = await run(cmd, args);
    if (env.data?.snapshot) snapshot = env.data.snapshot;
    if (!env.ok) {
      warnings.push(layer.name + " — " + cmd + " failed. " + (env.error?.message ?? ""));
      return undefined;
    }
    return env.data;
  };
  if (layer.adjustment && created.data.filterId) {
    const { kind, properties } = layer.adjustment;
    const channels = properties.channels;
    const updates = kind === "curves" && channels && typeof channels === "object"
      ? Object.entries(channels).map(([channel, points]) => ({ channel, points })) : [properties];
    for (const props of updates) {
      if (Object.keys(props).length) {
        await step("filter.revise", { layerId, filterId: created.data.filterId, properties: props });
      }
    }
  }
  // Native commits insert at the top of the filter stack.
  for (const fx of [...(layer.smartFilters ?? [])].reverse()) {
    const { operation, name, properties, blendMode, opacity } = fx;
    const preview = await step("filter.previewBegin", { layerId, operation, name, properties });
    if (!preview?.previewId) continue;
    const { previewId } = preview;
    const committed = await step("filter.commitLive", { previewId });
    if (!committed?.filterId) {
      await step("filter.previewAbort", { previewId });
      continue;
    }
    const { filterId } = committed;
    if (blendMode || opacity !== undefined) {
      await step("filter.revise", { layerId, filterId, blendMode, opacity });
    }
    if (!fx.visible) await step("filter.setVisible", { layerId, filterId, visible: false });
  }
  if (layer.filterMaskPath && layer.smartFilters?.length) {
    await step("filter.mask", { layerId, action: "import", path: layer.filterMaskPath });
  }
  if (layer.styles) await step("layer.applyStyle", { layerId, styles: layer.styles });
  return { ...created, data: { ...created.data, snapshot, layerId } };
}

async function placePsdSource(
  run: PlacementCommand, layer: ImportedPsdLayer, warnings: string[], parentId?: string, iccPath?: string
) {
  const group = layer.kind === "group";
  const name = layer.name || (group ? "Group" : "Layer");
  const location = { name, position: 0, ...(parentId ? { parentId } : {}) };
  if(group && layer.artboard && !parentId && layer.maskPngPath) return run("layer.create",{...location,kind:"group",artboard:layer.artboard});
  if (group && layer.artboard && !parentId) {
    const created=await run("layer.artboard",{name,...layer.artboard});
    if(created.ok)return created;
    warnings.push(name+" opened as a group because the artboard extends outside the document.");
  }
  if (group) return run("layer.create", { ...location, kind: "group" });
  if (layer.fillSource) {
    const created=await run("layer.fillSource",{...location,action:"create",config:layer.fillSource});
    if(created.ok || !layer.pngPath)return created;
    warnings.push(name+" uses saved pixels because the fill could not be created.");
  }
  if (layer.adjustment) {
    const { kind, properties } = layer.adjustment;
    const created = await run("layer.addAdjustment", {
      ...location, kind, clipToBelow: layer.clipped,
      ...(kind === "selective-color" || kind === "channel-mixer" ? {values:properties.values, relative:properties.relative} : {}),
      ...(kind === "gradient-map" ? { startColor: properties.startColor, endColor: properties.endColor } : {}),
    });
    if (created.ok || !layer.pngPath) return created;
    warnings.push(name + " uses its saved pixels because the adjustment could not be created. " + (created.error?.message ?? ""));
  }
  if (layer.text) {
    const created = await run("text.create", {
      ...location, ...layer.text, x: layer.x, y: layer.y,
      ...(layer.text.boxMode === "fixed" ? { boxWidth: layer.width, boxHeight: layer.height } : {}),
    });
    if (created.ok) return created;
    warnings.push(name + " uses its saved pixels because editable type could not be created. " + (created.error?.message ?? ""));
  }
  const pasted = await run("layer.pastePng", {
    ...location, x: layer.x, y: layer.y,
    ...(layer.floatPath?{path:layer.floatPath,raw:true,linear:true,bitDepth:32,width:layer.width,height:layer.height}
      :{path:layer.pngPath,...(iccPath?{iccPath}:{})}),
  });
  if (layer.smartObject && pasted.ok && pasted.data?.layerId) {
    const layerId = pasted.data.layerId;
    const attached = await run("smart.attach", { ...layer.smartObject, layerId });
    if (attached.ok && attached.data?.snapshot) return { ...attached, data: { ...attached.data, layerId } };
    warnings.push(name + " uses its saved pixels because the embedded source could not be attached. " + (attached.error?.message ?? ""));
  }
  return pasted;
}

export async function openPsdLayers(
  run: PlacementCommand, created: DocumentSnapshot, source: string, result: ExternalImportResult
) {
  let snapshot = created;
  const starter = created.layers[0]?.id;
  const ids = new Map<string, string>();
  const warnings: string[] = [];
  const attributes = placementAttributes(run, (next) => { snapshot = next; }, warnings);
  for (const layer of result.layers) {
    const parentId = layer.parentId ? ids.get(layer.parentId) : undefined;
    const group = layer.kind === "group";
    const name = layer.name || (group ? "Group" : "Layer");
    const { ok, data, error } = await placePsdLayer(run, layer, warnings, parentId);
    if (!ok || !data?.snapshot || !data.layerId) {
      warnings.push(name + " could not be imported. " + (error?.message ?? ""));
      continue;
    }
    snapshot = data.snapshot;
    if (layer.id) ids.set(layer.id, data.layerId);
    await attributes.apply(layer, data.layerId);
  }
  await attributes.finish();
  if (starter && snapshot.layers.length > 1) {
    const del = await run("layer.delete", { layerId: starter });
    if (del.ok && del.data?.snapshot) snapshot = del.data.snapshot;
    else warnings.push(del.error?.message || "Could not remove the initial background.");
  }
  if (result.iccPath) snapshot = await assignImportedProfile(run, result.iccPath, warnings, result) ?? snapshot;
  snapshot = await finalizeExternalImport(run, source, result, warnings) ?? snapshot;
  warnings.push(...(result.warnings ?? []));
  const title = "Imported " + result.formatLabel + " (" + result.layers.length + " layers)";
  const details = warnings.slice(0, 3).join(" · ") + (warnings.length > 3 ? " (+" + (warnings.length - 3) + " more)" : "");
  const banner = warnings.length
    ? { severity: "warning" as const, message: title + " with notes: " + details, details: warnings.join("\n") }
    : { severity: "info" as const, message: title };
  return { snapshot, banner };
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
