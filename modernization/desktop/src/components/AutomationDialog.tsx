import React, { useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  BatchConfig,
  BatchSummary,
  cancelBatchExport,
  planBatchExport,
  runBatchExport,
} from "../protocol";

interface AutomationDialogProps {
  open: boolean;
  onClose: () => void;
}

export const AutomationDialog: React.FC<AutomationDialogProps> = ({
  open,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [inputs, setInputs] = useState<string[]>([]);
  const [outputDir, setOutputDir] = useState("");
  const [maxLongEdge, setMaxLongEdge] = useState(1600);
  const [format, setFormat] = useState<"jpeg" | "png" | "webp" | "tiff">("jpeg");
  const [quality, setQuality] = useState(90);
  const [matteHex, setMatteHex] = useState("#ffffff");
  const [allowOverwrite, setAllowOverwrite] = useState(false);
  const [summary, setSummary] = useState<BatchSummary | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyMode, setBusyMode] = useState<"idle" | "dry-run" | "run">("idle");
  const busy = busyMode !== "idle";

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setErrorMsg(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const buildCfg = (): BatchConfig => ({
    inputs,
    outputDir,
    maxLongEdge: Math.max(16, Math.min(16384, maxLongEdge)),
    format,
    quality: Math.max(1, Math.min(100, quality)),
    matteHex,
    allowOverwrite,
  });

  const pickInputs = async () => {
    const picked = await openDialog({
      title: "Select Input Files for Batch Export",
      multiple: true,
      filters: [
        {
          name: "GIMP Projects & Images",
          extensions: ["xcf", "png", "jpg", "jpeg", "webp", "tif", "tiff"],
        },
      ],
    });
    if (!picked) return;
    setInputs(Array.isArray(picked) ? picked : [picked]);
    setSummary(null);
  };

  const pickOutputDir = async () => {
    const picked = await openDialog({
      title: "Choose Batch Output Directory",
      directory: true,
      multiple: false,
    });
    if (!picked || Array.isArray(picked)) return;
    setOutputDir(picked);
    setSummary(null);
  };

  const handleDryRun = async () => {
    setErrorMsg(null);
    setBusyMode("dry-run");
    try {
      const res = await planBatchExport(buildCfg());
      setSummary(res);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyMode("idle");
    }
  };

  const handleRun = async () => {
    setErrorMsg(null);
    setBusyMode("run");
    try {
      const res = await runBatchExport(buildCfg());
      setSummary(res);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusyMode("idle");
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog recipe-dialog"
      aria-labelledby="auto-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="auto-dialog-title" className="dialog-title">
          Batch Automation — Resize &amp; Export (M7)
        </h2>
      </div>

      <div className="dialog-body new-doc-body">
        <div className="resolved-note">
          Runs each file in an isolated temporary GIMP context (open projects stay
          untouched). Resizes longest edge to at most{" "}
          <strong>{maxLongEdge} px</strong> without upscaling, converts to sRGB,
          and defaults to a dry-run preview first.
        </div>

        <div className="form-grid">
          <label className="field-label">Input files</label>
          <div className="inline-pair">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => void pickInputs()}
            >
              Choose Files… ({inputs.length})
            </button>
            {inputs.length > 0 && (
              <span className="meta-dim tabular">{inputs.length} selected</span>
            )}
          </div>

          <label className="field-label">Output folder</label>
          <div className="inline-pair">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => void pickOutputDir()}
            >
              Choose Folder…
            </button>
            <span
              className="meta-dim"
              style={{ overflow: "hidden", textOverflow: "ellipsis" }}
            >
              {outputDir || "Not selected"}
            </span>
          </div>

          <label htmlFor="auto-edge" className="field-label">
            Max long edge
          </label>
          <div className="inline-pair">
            <input
              id="auto-edge"
              type="number"
              className="text-input tabular"
              min={16}
              max={16384}
              value={maxLongEdge}
              onChange={(e) => setMaxLongEdge(parseInt(e.target.value, 10) || 1600)}
            />
            <span className="meta-dim">px (never upscales smaller images)</span>
          </div>

          <label htmlFor="auto-fmt" className="field-label">
            Format
          </label>
          <select
            id="auto-fmt"
            className="select-input"
            value={format}
            onChange={(e) =>
              setFormat(e.target.value as "jpeg" | "png" | "webp" | "tiff")
            }
          >
            <option value="jpeg">JPEG (sRGB · Matte Flattened)</option>
            <option value="png">PNG (sRGB · Transparent Alpha)</option>
            <option value="webp">WebP (Alpha)</option>
            <option value="tiff">TIFF</option>
          </select>

          {format === "jpeg" && (
            <>
              <label htmlFor="auto-matte" className="field-label">
                Alpha matte
              </label>
              <div className="inline-pair">
                <input
                  id="auto-matte"
                  type="color"
                  className="color-well"
                  value={matteHex}
                  onChange={(e) => setMatteHex(e.target.value)}
                />
                <input
                  type="number"
                  aria-label="JPEG quality"
                  className="text-input tabular"
                  style={{ width: 68 }}
                  min={1}
                  max={100}
                  value={quality}
                  onChange={(e) => setQuality(parseInt(e.target.value, 10) || 90)}
                />
                <span className="meta-dim">% quality</span>
              </div>
            </>
          )}

          <label htmlFor="auto-overwrite" className="field-label">
            Overwrite policy
          </label>
          <label className="checkbox-label">
            <input
              id="auto-overwrite"
              type="checkbox"
              checked={allowOverwrite}
              onChange={(e) => setAllowOverwrite(e.target.checked)}
            />
            Allow overwriting existing destination files
          </label>
        </div>

        {summary && (
          <div className="compat-group" style={{ marginTop: 10 }}>
            <div className="compat-group-header">
              <strong>
                {summary.dryRun ? "Dry-Run Preview" : "Batch Results"}:{" "}
                {summary.readyOrCompleted}/{summary.total}{" "}
                {summary.dryRun ? "ready" : "completed"}
              </strong>
              <span className="meta-dim tabular">
                {summary.collisions > 0 ? `${summary.collisions} collisions · ` : ""}
                {summary.overwriteBlocked > 0
                  ? `${summary.overwriteBlocked} overwrite blocked · `
                  : ""}
                {summary.failed} failed
                {summary.canceled ? " · CANCELED" : ""}
              </span>
            </div>
            <ul className="warning-list">
              {summary.items.map((item, idx) => (
                <li key={idx} className="warning-item">
                  <span className="warning-badge">{item.status}</span>
                  <div className="tabular">
                    <div>
                      <strong>{item.filename}</strong>
                      {item.origWidth && item.outWidth
                        ? ` · ${item.origWidth}×${item.origHeight} → ${item.outWidth}×${item.outHeight}${
                            item.resized ? " (resized)" : " (no upscale)"
                          }`
                        : ""}
                      {item.bytes ? ` · ${(item.bytes / 1024).toFixed(1)} KiB` : ""}
                    </div>
                    {item.error && <div className="gamut-warn">{item.error}</div>}
                    {item.warnings.length > 0 && (
                      <div className="meta-dim">
                        Warnings: {item.warnings.join("; ")}
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {errorMsg && (
          <div className="resolved-note is-error" role="alert">
            {errorMsg}
          </div>
        )}
      </div>

      <div className="dialog-footer">
        {busyMode === "run" && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void cancelBatchExport()}
          >
            Cancel Batch
          </button>
        )}
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy || inputs.length === 0 || !outputDir}
          onClick={() => void handleDryRun()}
        >
          {busyMode === "dry-run" ? "Planning…" : "Dry Run Preview"}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || inputs.length === 0 || !outputDir}
          onClick={() => void handleRun()}
        >
          Run Batch Export
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </dialog>
  );
};
