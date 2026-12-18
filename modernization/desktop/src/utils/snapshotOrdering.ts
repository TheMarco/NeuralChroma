// SPDX-License-Identifier: GPL-3.0-or-later
import type { DirtyRect, DocumentSnapshot } from "../protocol";
import { findLayerById } from "../protocol";

export interface SnapshotOrderDecision {
  accept: boolean;
  revisionGap: boolean;
  sessionChanged: boolean;
  reason?: string;
}

/**
 * Decides whether an incoming document snapshot should replace the currently
 * held snapshot for a tab. Orders strictly by host-assigned `(session,
 * exchangeSeq)` and monotonic `(incarnation, revision)` so:
 * - Out-of-order responses (`rev 10 -> 12 -> 11`) are dropped.
 * - Same-revision metadata mutations (`document.save` updating `path`/`dirty`)
 *   are ordered cleanly via `exchangeSeq`.
 * - Worker restarts (`session` change) only advance when `exchangeSeq` is newer.
 */
export function shouldAcceptSnapshot(
  current: DocumentSnapshot | null,
  incoming: DocumentSnapshot
): SnapshotOrderDecision {
  if (!current) {
    return { accept: true, revisionGap: true, sessionChanged: false };
  }
  if (current.document !== incoming.document) {
    return {
      accept: false,
      revisionGap: false,
      sessionChanged: false,
      reason: "document-mismatch",
    };
  }

  const hasBothSessions = Boolean(current.session && incoming.session);
  const sessionChanged = hasBothSessions && current.session !== incoming.session;
  const hasBothSeqs =
    typeof current.exchangeSeq === "number" &&
    typeof incoming.exchangeSeq === "number";

  if (sessionChanged) {
    if (hasBothSeqs && incoming.exchangeSeq! <= current.exchangeSeq!) {
      return {
        accept: false,
        revisionGap: false,
        sessionChanged: true,
        reason: "stale-session-seq",
      };
    }
    return { accept: true, revisionGap: true, sessionChanged: true };
  }

  if (incoming.incarnation < current.incarnation) {
    return {
      accept: false,
      revisionGap: false,
      sessionChanged: false,
      reason: "stale-incarnation",
    };
  }

  if (incoming.incarnation > current.incarnation) {
    return { accept: true, revisionGap: true, sessionChanged: false };
  }

  // Same (session, document, incarnation): reject strictly older exchangeSeq first,
  // then strictly older revision. Same revision with higher exchangeSeq (e.g.
  // document.save) is accepted cleanly.
  if (hasBothSeqs && incoming.exchangeSeq! < current.exchangeSeq!) {
    return {
      accept: false,
      revisionGap: false,
      sessionChanged: false,
      reason: "stale-exchange-seq",
    };
  }

  if (incoming.revision < current.revision) {
    return {
      accept: false,
      revisionGap: false,
      sessionChanged: false,
      reason: "stale-revision",
    };
  }

  const revisionGap = incoming.revision > current.revision + 1;
  return { accept: true, revisionGap, sessionChanged: false };
}

export type DirtyInvalidationPlan =
  | { kind: "none" }
  | { kind: "all" }
  | { kind: "regions"; regions: DirtyRect[] };

/**
 * Computes the WebGL tile invalidation plan for an accepted snapshot update.
 * - Background tabs NEVER invalidate the active tab's canvas tiles.
 * - Empty `dirtyRegions: []` on a contiguous step (e.g. `layer.rename`,
 *   `layer.setLockContent`, `document.save`) produces `{ kind: "none" }` so
 *   metadata edits never trigger a full-viewport tile wipe.
 * - Revision gaps (`rev 10 -> 13`), session changes, or omitted `dirtyRegions`
 *   with a revision advance produce `{ kind: "all" }` for the active tab only.
 */
export function computeDirtyInvalidationPlan(params: {
  activeDocId: string | null;
  activeIncarnation: number | null;
  activeSession?: string | null;
  prevSnapshot: DocumentSnapshot | null;
  incomingSnapshot: DocumentSnapshot;
  dirtyRegions?: DirtyRect[] | null;
  decision: SnapshotOrderDecision;
}): DirtyInvalidationPlan {
  const {
    activeDocId,
    activeIncarnation,
    activeSession,
    prevSnapshot,
    incomingSnapshot,
    dirtyRegions,
    decision,
  } = params;

  const sameActiveDoc =
    Boolean(activeDocId) &&
    incomingSnapshot.document === activeDocId &&
    (activeIncarnation === null ||
      incomingSnapshot.incarnation === activeIncarnation ||
      decision.sessionChanged);

  if (!sameActiveDoc) {
    return { kind: "none" };
  }

  // H4: Track pixel damage independently from snapshot acceptance!
  // If a delayed pixel-mutating or unknown-damage (dirtyRegions == null)
  // response arrives AFTER a newer same-session query/metadata snapshot,
  // still flush its damage onto the active canvas so pixels never stay stale.
  if (!decision.accept) {
    const sameSession =
      !activeSession ||
      !incomingSnapshot.session ||
      activeSession === incomingSnapshot.session;
    if (!sameSession) {
      return { kind: "none" };
    }
    if (dirtyRegions == null) {
      return { kind: "all" };
    }
    if (dirtyRegions.length > 0) {
      return { kind: "regions", regions: dirtyRegions };
    }
    return { kind: "none" };
  }

  // If intermediate revisions were skipped (or the worker restarted), we may have
  // missed prior dirty rectangles: refresh all tiles for this active document.
  if (decision.revisionGap || decision.sessionChanged) {
    return { kind: "all" };
  }

  if (dirtyRegions == null) {
    const revChanged =
      !prevSnapshot || incomingSnapshot.revision !== prevSnapshot.revision;
    return revChanged ? { kind: "all" } : { kind: "none" };
  }

  if (dirtyRegions.length === 0) {
    return { kind: "none" };
  }

  return { kind: "regions", regions: dirtyRegions };
}

/**
 * Returns the screen-reader announcement using the committed layer name from
 * the returned worker snapshot (reflecting GIMP uniquefication such as
 * `"Café #1"` and whitespace trimming).
 */
export function formatCommittedRenameAnnouncement(
  snapshot: DocumentSnapshot,
  layerId: string,
  requestedName: string
): string {
  const committed = findLayerById(snapshot.layers, layerId)?.name ?? requestedName;
  return `Renamed layer to ${committed}`;
}
