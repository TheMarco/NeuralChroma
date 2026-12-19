import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { loadStudioSourceBuffer, type StudioSourceBuffer } from "../utils/studioPixelPipeline";

type Component = "layer" | "mask";

interface StudioRequest {
  documentId: string;
  incarnation: number;
  workerSession: string;
  layerId: string;
  previewSize: number;
  documentRevision?: number;
  component: Component;
}

// A preview can change while an action is awaiting its worker reply. Only
// closing the dialog retires the commit and its error/close callbacks.
function useStudioCommit(open: boolean, hasTarget: boolean) {
  const active = useRef<{ pending: boolean } | null>(null);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState("");
  useLayoutEffect(() => {
    active.current = open ? { pending: false } : null;
    setCommitting(false);
    setCommitError("");
    return () => { active.current = null; };
  }, [open]);

  async function commit(action: (close: () => void) => Promise<void>, onClose: () => void) {
    const session = active.current;
    if (!hasTarget || !session || session.pending) return;
    session.pending = true;
    setCommitting(true);
    setCommitError("");
    try {
      await action(() => { if (active.current === session) onClose(); });
    } catch (err) {
      if (active.current === session) {
        setCommitError(err instanceof Error ? err.message || "Commit failed" : String(err) || "Commit failed");
      }
    } finally {
      if (active.current === session) {
        session.pending = false;
        setCommitting(false);
      }
    }
  }

  return { committing, commitError, commit };
}

export function useStudioRequest(
  open: boolean, workerSession: string, documentId: string | null, incarnation: number | null,
  layerId: string | undefined, component: Component, previewSize: number, documentRevision?: number
) {
  // Only expose a buffer for this exact request, even during a switch or reopen.
  const request = useMemo(() => {
    if (!open || !documentId || incarnation === null || !layerId) return null;
    return { documentId, incarnation, workerSession, layerId, previewSize, component, documentRevision };
  }, [open, documentId, incarnation, workerSession, layerId, previewSize, component, documentRevision]);
  return { request, ...useStudioCommit(open, !!request) };
}

export async function loadStudioPreview(request: StudioRequest) {
  const { documentId, incarnation, workerSession, layerId, previewSize, component } = request;
  const source = await loadStudioSourceBuffer(documentId, incarnation, workerSession, layerId, previewSize, component);
  if (source.component !== component || source.session !== workerSession) {
    throw new Error("The preview source changed. Reload the studio.");
  }
  return source;
}

export function useStudioEditTarget(
  open: boolean,
  workerSession: string,
  documentId: string | null,
  incarnation: number | null,
  layerId: string | undefined,
  targetComponent: Component,
  previewSize: number,
  busy: boolean,
  documentRevision?: number
) {
  const [newLayer, setNewLayer] = useState(false);
  useEffect(() => {
    if (!open || targetComponent !== "mask") setNewLayer(false);
  }, [open, targetComponent]);
  const component = newLayer ? "layer" : targetComponent;
  const { request, committing, commitError, commit } = useStudioRequest(
    open, workerSession, documentId, incarnation, layerId, component, previewSize, documentRevision
  );
  const [loaded, setLoaded] = useState<{
    request: typeof request;
    source?: StudioSourceBuffer;
    error?: string;
  } | null>(null);

  useEffect(() => {
    setLoaded(null);
    if (!request) return;
    let alive = true;
    void loadStudioPreview(request).then((source) => {
      if (alive) setLoaded({ request, source });
    }).catch((err) => {
      if (alive) setLoaded({ request, error: String(err) });
    });
    return () => { alive = false; };
  }, [request]);

  const current = loaded?.request === request ? loaded : null;
  const error = current?.error || commitError;
  const controls = (
    <>
      {targetComponent === "mask" && (
        <label style={{ marginRight: "auto" }}>
          Target{" "}
          <select value={component} disabled={busy || committing}
            onChange={(event) => setNewLayer(event.target.value === "layer")}>
            <option value="mask">Layer Mask</option>
            <option value="layer">Photo (New Layer)</option>
          </select>
        </label>
      )}
      {error && <span role="alert" style={{ color: "var(--danger)", overflowWrap: "anywhere" }}>{error}</span>}
    </>
  );
  return {
    source: current?.source,
    loading: !!request && !current,
    disabled: busy || committing || !current?.source,
    commit,
    committing,
    editingMask: component === "mask",
    newLayer: targetComponent === "mask" && newLayer,
    controls,
  };
}
