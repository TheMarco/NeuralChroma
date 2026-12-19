import { assistMatchesDocument, boundDocument } from "../utils/documentEdits";
import React, { useEffect, useRef, useState } from "react";
import {
  AssistConfig,
  AssistConnectionTest,
  AssistJob,
  DocumentSnapshot,
  LayerNode,
  cancelAssistJob,
  discardAssistJob,
  readAssistImage,
  saveAssistConfig,
  startAssistRepair,
  testAssistConnection,
} from "../protocol";

interface AssistDialogProps {
  open: boolean;
  doc: DocumentSnapshot | null;
  activeLayer: LayerNode | null;
  config: AssistConfig;
  jobs: AssistJob[];
  onClose: () => void;
  onConfigUpdated: (cfg: AssistConfig) => void;
  onJobsChanged: () => void;
  onAcceptCandidate: (
    job: AssistJob,
    candidatePath: string,
    allowStalePlacement: boolean
  ) => Promise<void>;
}

export const AssistDialog: React.FC<AssistDialogProps> = ({
  open,
  doc,
  activeLayer,
  config,
  jobs,
  onClose,
  onConfigUpdated,
  onJobsChanged,
  onAcceptCandidate,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [draftCfg, setDraftCfg] = useState<AssistConfig>(config);
  const [connResult, setConnResult] = useState<AssistConnectionTest | null>(null);
  const [prompt, setPrompt] = useState("Repair damaged surface naturally");
  const [seed, setSeed] = useState(42);
  const [padding, setPadding] = useState(32);
  const [scope, setScope] = useState<"merged" | "layer">("merged");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [selectedCandIdx, setSelectedCandIdx] = useState(0);
  const [showBefore, setShowBefore] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraftCfg(config);
  }, [config]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setErrorMsg(null);
      setConnResult(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const activeJob =
    jobs.find((j) => j.jobId === selectedJobId) ??
    jobs.find((j) => j.documentId === doc?.document) ??
    jobs[0] ??
    null;

  // Load candidate or before-crop PNG preview without touching document history
  useEffect(() => {
    let revoked = false;
    let url: string | null = null;
    if (!open || !activeJob) {
      setPreviewUrl(null);
      return;
    }
    const targetPath =
      showBefore || activeJob.candidates.length === 0
        ? activeJob.cropPath
        : activeJob.candidates[selectedCandIdx]?.path ?? activeJob.cropPath;
    if (!targetPath) return;

    void readAssistImage(targetPath)
      .then((bytes) => {
        if (revoked) return;
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const blob = new Blob([copy.buffer], { type: "image/png" });
        url = URL.createObjectURL(blob);
        setPreviewUrl(url);
      })
      .catch(() => {
        if (!revoked) setPreviewUrl(null);
      });

    return () => {
      revoked = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [activeJob, open, selectedCandIdx, showBefore]);

  const hasSelection = !!doc?.selection && !doc.selection.empty;
  const staleAlignment =
    !!activeJob &&
    !!doc &&
    assistMatchesDocument(activeJob, doc) &&
    activeJob.sourceRevision !== doc.revision;

  const handleSaveCfg = async () => {
    setErrorMsg(null);
    setBusy(true);
    try {
      const saved = await saveAssistConfig(draftCfg);
      onConfigUpdated(saved);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setErrorMsg(null);
    setBusy(true);
    try {
      const res = await testAssistConnection(draftCfg);
      setConnResult(res);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStartJob = async () => {
    if (!doc || !hasSelection) return;
    setErrorMsg(null);
    setBusy(true);
    try {
      const job = await startAssistRepair({
        ...boundDocument(doc),
        scope,
        layerId: scope === "layer" ? activeLayer?.id ?? null : null,
        padding,
        prompt,
        seed,
      });
      setSelectedJobId(job.jobId);
      setSelectedCandIdx(0);
      setShowBefore(false);
      onJobsChanged();
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog recipe-dialog"
      aria-labelledby="assist-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="assist-dialog-title" className="dialog-title">
          Optional Local Assistance (W4 · ComfyUI Loopback)
        </h2>
      </div>

      <div className="dialog-body new-doc-body">
        <div className="resolved-note">
          <strong>Capability flag (disabled by default):</strong> Zero background
          probes, downloads, or network requests run unless enabled below.
          Endpoints are strictly restricted to local loopback addresses with
          redirects disabled. Prompts and crops never appear in diagnostics.
        </div>

        <div className="form-grid">
          <label htmlFor="assist-enabled" className="field-label">
            Local service
          </label>
          <label className="checkbox-label">
            <input
              id="assist-enabled"
              type="checkbox"
              checked={draftCfg.enabled}
              onChange={(e) =>
                setDraftCfg({ ...draftCfg, enabled: e.target.checked })
              }
            />
            Enable optional local Repair with Model
          </label>

          <label htmlFor="assist-endpoint" className="field-label">
            Loopback URL
          </label>
          <div className="inline-pair">
            <input
              id="assist-endpoint"
              type="text"
              className="text-input"
              value={draftCfg.endpointUrl}
              onChange={(e) =>
                setDraftCfg({ ...draftCfg, endpointUrl: e.target.value })
              }
              placeholder="http://127.0.0.1:8188"
            />
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => void handleTest()}
            >
              Test
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => void handleSaveCfg()}
            >
              Save
            </button>
          </div>
        </div>

        {connResult && (
          <div
            className={`resolved-note ${connResult.reachable ? "" : "is-error"}`}
            role="status"
          >
            <strong>
              {connResult.reachable ? "Reachable:" : "Unavailable:"}
            </strong>{" "}
            {connResult.reachable
              ? connResult.serverInfo
              : connResult.error}
            {connResult.missingNodes.length > 0 && (
              <div>Missing ComfyUI nodes: {connResult.missingNodes.join(", ")}</div>
            )}
            <div className="meta-dim" style={{ marginTop: 4 }}>
              {connResult.trustBoundaryNotice}
            </div>
          </div>
        )}

        {config.enabled && doc && (
          <>
            <div className="section-header" style={{ marginTop: 10 }}>
              <h3 className="section-title">Prepare Masked Repair (W4)</h3>
              <span className="meta-dim tabular">
                {hasSelection
                  ? `Selection ${doc.selection!.width}×${doc.selection!.height} @ ${doc.selection!.x},${doc.selection!.y}`
                  : "Make a selection first"}
              </span>
            </div>

            {doc.precision !== "u8-non-linear" && (
              <div className="resolved-note">
                <strong>Precision disclosure:</strong> Document is{" "}
                <code>{doc.precision}</code>. Only the captured crop sent to the
                local model converts to 8-bit sRGB; your project remains{" "}
                <code>{doc.precision}</code> and pixels outside the selection mask
                stay untouched.
              </div>
            )}

            <div className="form-grid">
              <label htmlFor="assist-scope" className="field-label">
                Source input
              </label>
              <select
                id="assist-scope"
                className="select-input"
                value={scope}
                onChange={(e) => setScope(e.target.value as "merged" | "layer")}
              >
                <option value="merged">Visible composite (cropped to selection)</option>
                <option value="layer">Active layer only</option>
              </select>

              <label htmlFor="assist-pad" className="field-label">
                Crop padding
              </label>
              <div className="inline-pair">
                <input
                  id="assist-pad"
                  type="number"
                  className="text-input tabular"
                  min={0}
                  max={256}
                  value={padding}
                  onChange={(e) =>
                    setPadding(Math.max(0, Math.min(256, parseInt(e.target.value, 10) || 0)))
                  }
                />
                <span className="meta-dim">px context around mask</span>
              </div>

              <label htmlFor="assist-prompt" className="field-label">
                Prompt
              </label>
              <input
                id="assist-prompt"
                type="text"
                className="text-input"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />

              <label htmlFor="assist-seed" className="field-label">
                Seed
              </label>
              <div className="inline-pair">
                <input
                  id="assist-seed"
                  type="number"
                  className="text-input tabular"
                  value={seed}
                  onChange={(e) => setSeed(parseInt(e.target.value, 10) || 0)}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !hasSelection}
                  onClick={() => void handleStartJob()}
                >
                  Start Background Repair
                </button>
              </div>
            </div>
          </>
        )}

        {activeJob && (
          <div className="compat-group" style={{ marginTop: 10 }}>
            <div className="compat-group-header">
              <strong>
                Job {activeJob.jobId} · {activeJob.state.toUpperCase()}
              </strong>
              <div className="btn-group">
                {activeJob.state === "running" && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() =>
                      void cancelAssistJob(activeJob.jobId).then(onJobsChanged)
                    }
                  >
                    Cancel Job
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() =>
                    void discardAssistJob(activeJob.jobId).then(onJobsChanged)
                  }
                >
                  Discard
                </button>
              </div>
            </div>

            <div className="meta-dim tabular">
              Bounds: {activeJob.bounds.width}×{activeJob.bounds.height} @{" "}
              {activeJob.bounds.x},{activeJob.bounds.y} · Captured rev{" "}
              {activeJob.sourceRevision}
            </div>

            {activeJob.error && (
              <div className="resolved-note is-error" style={{ marginTop: 6 }}>
                {activeJob.error}
              </div>
            )}

            {activeJob.state === "completed" && !assistMatchesDocument(activeJob, doc) && (
              <p role="alert">This repair belongs to another document or an earlier worker session. Capture a new repair after restarting the engine.</p>
            )}
            {staleAlignment && activeJob.state === "completed" && (
              <div className="resolved-note is-error" style={{ marginTop: 6 }}>
                <strong>Alignment changed while job ran:</strong> Document moved
                from rev {activeJob.sourceRevision} to rev {doc?.revision}. Review
                before/after carefully before placing on a new masked layer.
              </div>
            )}

            {activeJob.candidates.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <div className="inline-pair" style={{ marginBottom: 6 }}>
                  {activeJob.candidates.map((c, idx) => (
                    <button
                      key={c.path}
                      type="button"
                      className={`btn ${
                        !showBefore && selectedCandIdx === idx
                          ? "btn-primary"
                          : "btn-secondary"
                      }`}
                      onClick={() => {
                        setShowBefore(false);
                        setSelectedCandIdx(idx);
                      }}
                    >
                      Candidate {idx + 1}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`btn ${showBefore ? "btn-primary" : "btn-ghost"}`}
                    onClick={() => setShowBefore((v) => !v)}
                  >
                    {showBefore ? "Showing Before" : "Compare Before"}
                  </button>
                </div>

                {previewUrl && (
                  <img
                    src={previewUrl}
                    alt={showBefore ? "Captured region before repair" : `Repair candidate ${selectedCandIdx + 1}`}
                    style={{
                      maxWidth: "100%",
                      maxHeight: 200,
                      borderRadius: 4,
                      border: "1px solid var(--border-strong)",
                    }}
                  />
                )}

                <div style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={
                      busy ||
                      !doc ||
                      !assistMatchesDocument(activeJob, doc)
                    }
                    onClick={() => {
                      const cand = activeJob.candidates[selectedCandIdx];
                      if (!cand) return;
                      void onAcceptCandidate(activeJob, cand.path, staleAlignment).then(() =>
                        onClose()
                      );
                    }}
                  >
                    {staleAlignment
                      ? "Place Reviewed Candidate on New Masked Layer"
                      : "Accept as Masked Layer (1 Undo)"}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {errorMsg && (
          <div className="resolved-note is-error" role="alert">
            {errorMsg}
          </div>
        )}
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
};
