import React, { useEffect, useRef, useState } from "react";
import { DocumentSnapshot } from "../protocol";

interface CanvasSizeDialogProps {
  open: boolean;
  doc: DocumentSnapshot;
  onClose: () => void;
  onApply: (opts: {
    canvas?: { width: number; height: number; offsetX: number; offsetY: number };
    ppi?: number;
  }) => Promise<string | undefined>;
}

const ANCHOR_LABELS: Array<{ row: 0 | 1 | 2; col: 0 | 1 | 2; label: string }> = [
  { row: 0, col: 0, label: "Top Left" },
  { row: 0, col: 1, label: "Top Center" },
  { row: 0, col: 2, label: "Top Right" },
  { row: 1, col: 0, label: "Middle Left" },
  { row: 1, col: 1, label: "Center" },
  { row: 1, col: 2, label: "Middle Right" },
  { row: 2, col: 0, label: "Bottom Left" },
  { row: 2, col: 1, label: "Bottom Center" },
  { row: 2, col: 2, label: "Bottom Right" },
];

export const CanvasSizeDialog: React.FC<CanvasSizeDialogProps> = ({
  open,
  doc,
  onClose,
  onApply,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [widthDraft, setWidthDraft] = useState(String(doc.width));
  const [heightDraft, setHeightDraft] = useState(String(doc.height));
  const horizontal = doc.resolutionX ?? 300;
  const vertical = doc.resolutionY ?? horizontal;
  const mixed = horizontal !== vertical;
  const initialPpi = mixed ? "" : String(horizontal);
  const [ppiDraft, setPpiDraft] = useState(initialPpi);
  const [saving, setSaving] = useState(false);
  const [error, showError] = useState("");
  const [anchor, setAnchor] = useState<{ row: 0 | 1 | 2; col: 0 | 1 | 2 }>({ row: 1, col: 1 });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      showError("");
      setWidthDraft(String(doc.width));
      setHeightDraft(String(doc.height));
      setPpiDraft(initialPpi);
      setAnchor({ row: 1, col: 1 });
      if (!dialog.open) dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [doc.document, doc.incarnation, doc.height, initialPpi, doc.width, open]);

  const width = Number(widthDraft);
  const height = Number(heightDraft);
  const ppi = Number(ppiDraft);
  const keepAxes = mixed && !ppiDraft;
  const ppiLabel = keepAxes ? `${horizontal} × ${vertical}` : String(ppi);
  const validSize =
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= 1 &&
    width <= 32768 &&
    height >= 1 &&
    height <= 32768;
  const validPpi = keepAxes || (Number.isFinite(ppi) && ppi >= 1 && ppi <= 2400);
  const inchesW = validSize && validPpi ? (width / (keepAxes ? horizontal : ppi)).toFixed(2) : "—";
  const inchesH = validSize && validPpi ? (height / (keepAxes ? vertical : ppi)).toFixed(2) : "—";

  const sizeChanged = validSize && (width !== doc.width || height !== doc.height);
  const ppiChanged = validPpi && !keepAxes &&
    (Math.abs(ppi - horizontal) >= 1e-5 || Math.abs(ppi - vertical) >= 1e-5);
  const disabled = saving || !validSize || !validPpi || (!sizeChanged && !ppiChanged);
  const offsetX = validSize ? Math.round(((width - doc.width) * anchor.col) / 2) : 0;
  const offsetY = validSize ? Math.round(((height - doc.height) * anchor.row) / 2) : 0;

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      aria-labelledby="canvas-size-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) onClose();
      }}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (disabled) return;
          setSaving(true);
          showError("");
          try {
            const message = await onApply({
              canvas: sizeChanged ? { width, height, offsetX, offsetY } : undefined,
              ppi: ppiChanged ? ppi : undefined,
            });
            if (message) showError(message);
            else onClose();
          } catch (reason) {
            showError(String(reason));
          } finally {
            setSaving(false);
          }
        }}
      >
        <div className="dialog-header">
          <h2 id="canvas-size-title" className="dialog-title">
            Canvas &amp; Print Size — {doc.name}
          </h2>
        </div>

        <div className="dialog-body new-doc-body">
          <div className="form-grid">
            <label htmlFor="cs-w" className="field-label">
              Width (px)
            </label>
            <input
              id="cs-w"
              type="number"
              className="text-input tabular"
              min={1}
              max={32768}
              value={widthDraft}
              onChange={(e) => setWidthDraft(e.target.value)}
            />

            <label htmlFor="cs-h" className="field-label">
              Height (px)
            </label>
            <input
              id="cs-h"
              type="number"
              className="text-input tabular"
              min={1}
              max={32768}
              value={heightDraft}
              onChange={(e) => setHeightDraft(e.target.value)}
            />

            <span className="field-label">Anchor</span>
            <div className="inline-pair" style={{ alignItems: "center", gap: 12 }}>
              <div
                className="anchor-grid-9"
                role="radiogroup"
                aria-label="Canvas resize anchor point"
              >
                {ANCHOR_LABELS.map((pt) => {
                  const selected = anchor.row === pt.row && anchor.col === pt.col;
                  return (
                    <button
                      key={`${pt.row}-${pt.col}`}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      aria-label={pt.label}
                      title={pt.label}
                      className={`anchor-cell ${selected ? "is-active" : ""}`}
                      onClick={() => setAnchor({ row: pt.row, col: pt.col })}
                    />
                  );
                })}
              </div>
              <span className="meta-dim tabular">
                {ANCHOR_LABELS.find((a) => a.row === anchor.row && a.col === anchor.col)?.label} (
                {offsetX >= 0 ? `+${offsetX}` : offsetX}, {offsetY >= 0 ? `+${offsetY}` : offsetY} px)
              </span>
            </div>

            <label htmlFor="cs-ppi" className="field-label">
              Print DPI
            </label>
            <div className="inline-pair">
              <input
                id="cs-ppi"
                type="number"
                className="text-input tabular"
                min={1}
                max={2400}
                step="any"
                placeholder={mixed ? `${horizontal} × ${vertical}` : undefined}
                value={ppiDraft}
                onChange={(e) => setPpiDraft(e.target.value)}
              />
              <span className="meta-dim">{mixed ? "Enter a value for both axes" : "ppi (no pixel resampling)"}</span>
            </div>
          </div>

          <div className="preset-row">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setWidthDraft("4500");
                setHeightDraft("5400");
                setPpiDraft("300");
              }}
            >
              15 × 18 in @ 300 ppi (4500 × 5400)
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setPpiDraft("150")}
            >
              Set 150 ppi (print only)
            </button>
          </div>

          <p className={`resolved-note tabular ${validSize && validPpi ? "" : "is-error"}`}>
            {validSize && validPpi
              ? `Print size: ${inchesW} × ${inchesH} inches (${width.toLocaleString()} × ${height.toLocaleString()} px @ ${ppiLabel} ppi). Changing resolution alone leaves pixels untouched.`
              : "Use whole dimensions from 1 to 32,768 px and 1 to 2,400 ppi."}
          </p>
          {error && <p role="alert" className="resolved-note is-error">{error}</p>}
        </div>

        <div className="dialog-footer">
          <button type="button" className="btn btn-secondary" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={disabled}
          >
            Apply
          </button>
        </div>
      </form>
    </dialog>
  );
};
