import React, { useEffect, useRef, useState } from "react";
import { SelectionSummary } from "../protocol";

export type SelectionOperation = "grow" | "shrink" | "feather" | "smooth" | "border" | "transform";

export interface SelectionApplyParams {
  mode: SelectionOperation;
  radius?: number;
  width?: number;
  height?: number;
  angle?: number;
  offsetX?: number;
  offsetY?: number;
}

interface SelectionOptionsDialogProps {
  initial: SelectionOperation;
  selection: SelectionSummary;
  busy: boolean;
  onClose: () => void;
  onApply: (params: SelectionApplyParams) => Promise<void>;
}

const MODES: Array<{ value: SelectionOperation; label: string }> = [
  { value: "grow", label: "Expand" },
  { value: "shrink", label: "Contract" },
  { value: "feather", label: "Feather" },
  { value: "smooth", label: "Smooth" },
  { value: "border", label: "Border" },
  { value: "transform", label: "Transform" },
];

function defaultRadius(mode: SelectionOperation): number {
  return mode === "feather" ? 4 : 2;
}

function toInt(text: string): number | null {
  if (text.trim() === "") return null;
  const n = Number(text);
  if (!Number.isInteger(n)) return null;
  return n;
}

export const SelectionOptionsDialog: React.FC<SelectionOptionsDialogProps> = ({
  initial,
  selection,
  busy,
  onClose,
  onApply,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [mode, setMode] = useState<SelectionOperation>(initial);
  const [radiusDraft, setRadiusDraft] = useState(String(defaultRadius(initial)));
  const [widthDraft, setWidthDraft] = useState(String(Math.max(1, Math.round(selection.width))));
  const [heightDraft, setHeightDraft] = useState(String(Math.max(1, Math.round(selection.height))));
  const [lockAspect, setLockAspect] = useState(true);
  const [angleDraft, setAngleDraft] = useState("0");
  const [offsetXDraft, setOffsetXDraft] = useState("0");
  const [offsetYDraft, setOffsetYDraft] = useState("0");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const isTransform = mode === "transform";
  const radius = toInt(radiusDraft);
  const validRadius = radius !== null && radius >= 1 && radius <= 200;

  const width = toInt(widthDraft);
  const height = toInt(heightDraft);
  const angle = toInt(angleDraft);
  const offsetX = toInt(offsetXDraft);
  const offsetY = toInt(offsetYDraft);
  const validSize = width !== null && width >= 1 && width <= 100000 && height !== null && height >= 1 && height <= 100000;
  const validAngle = angle !== null && angle >= -360 && angle <= 360;
  const validOffset =
    offsetX !== null && offsetX >= -100000 && offsetX <= 100000 &&
    offsetY !== null && offsetY >= -100000 && offsetY <= 100000;
  const valid = isTransform ? validSize && validAngle && validOffset : validRadius;

  const handleModeChange = (next: SelectionOperation) => {
    setMode(next);
    setError(null);
    if (next !== "transform") setRadiusDraft(String(defaultRadius(next)));
  };

  const handleLockToggle = (checked: boolean) => {
    setLockAspect(checked);
    if (checked && selection.width > 0 && selection.height > 0 && width !== null) {
      setHeightDraft(String(Math.max(1, Math.round((width * selection.height) / selection.width))));
    }
  };

  const handleWidthChange = (text: string) => {
    setWidthDraft(text);
    if (lockAspect) {
      const w = toInt(text);
      if (w !== null && w >= 1 && selection.width > 0 && selection.height > 0) {
        setHeightDraft(String(Math.max(1, Math.round((w * selection.height) / selection.width))));
      }
    }
  };

  const handleHeightChange = (text: string) => {
    setHeightDraft(text);
    if (lockAspect) {
      const h = toInt(text);
      if (h !== null && h >= 1 && selection.width > 0 && selection.height > 0) {
        setWidthDraft(String(Math.max(1, Math.round((h * selection.width) / selection.height))));
      }
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      aria-labelledby="selection-options-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid || busy) return;
          setError(null);
          const params: SelectionApplyParams = isTransform
            ? { mode, width: width as number, height: height as number, angle: angle as number, offsetX: offsetX as number, offsetY: offsetY as number }
            : { mode, radius: radius as number };
          void onApply(params).catch((err: unknown) => {
            setError(err instanceof Error ? err.message : "Could not apply selection change.");
          });
        }}
      >
        <div className="dialog-header">
          <h2 id="selection-options-title" className="dialog-title">
            Selection Options
          </h2>
        </div>

        <div className="dialog-body new-doc-body">
          <div className="form-grid">
            <label htmlFor="sel-mode" className="field-label">
              Operation
            </label>
            <select
              id="sel-mode"
              className="text-input"
              value={mode}
              disabled={busy}
              onChange={(e) => handleModeChange(e.target.value as SelectionOperation)}
            >
              {MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>

            {!isTransform ? (
              <>
                <label htmlFor="sel-radius" className="field-label">
                  Radius (px)
                </label>
                <div className="inline-pair">
                  <input
                    id="sel-radius"
                    type="number"
                    className="text-input tabular"
                    min={1}
                    max={200}
                    step={1}
                    value={radiusDraft}
                    disabled={busy}
                    onChange={(e) => setRadiusDraft(e.target.value)}
                    aria-describedby="sel-radius-hint"
                  />
                  <span id="sel-radius-hint" className="meta-dim">1–200 px</span>
                </div>
              </>
            ) : (
              <>
                <label htmlFor="sel-w" className="field-label">
                  Width (px)
                </label>
                <input
                  id="sel-w"
                  type="number"
                  className="text-input tabular"
                  min={1}
                  step={1}
                  value={widthDraft}
                  disabled={busy}
                  onChange={(e) => handleWidthChange(e.target.value)}
                />
                <label htmlFor="sel-h" className="field-label">
                  Height (px)
                </label>
                <input
                  id="sel-h"
                  type="number"
                  className="text-input tabular"
                  min={1}
                  step={1}
                  value={heightDraft}
                  disabled={busy}
                  onChange={(e) => handleHeightChange(e.target.value)}
                />
                <span className="field-label">Aspect</span>
                <label className="meta-dim" htmlFor="sel-lock">
                  <input
                    id="sel-lock"
                    type="checkbox"
                    checked={lockAspect}
                    disabled={busy}
                    onChange={(e) => handleLockToggle(e.target.checked)}
                  />{" "}
                  Lock aspect ratio
                </label>
                <label htmlFor="sel-angle" className="field-label">
                  Angle (° cw)
                </label>
                <div className="inline-pair">
                  <input
                    id="sel-angle"
                    type="number"
                    className="text-input tabular"
                    min={-360}
                    max={360}
                    step={1}
                    value={angleDraft}
                    disabled={busy}
                    onChange={(e) => setAngleDraft(e.target.value)}
                  />
                  <span className="meta-dim">clockwise</span>
                </div>
                <label htmlFor="sel-ox" className="field-label">
                  Offset X (px)
                </label>
                <input
                  id="sel-ox"
                  type="number"
                  className="text-input tabular"
                  step={1}
                  value={offsetXDraft}
                  disabled={busy}
                  onChange={(e) => setOffsetXDraft(e.target.value)}
                />
                <label htmlFor="sel-oy" className="field-label">
                  Offset Y (px)
                </label>
                <input
                  id="sel-oy"
                  type="number"
                  className="text-input tabular"
                  step={1}
                  value={offsetYDraft}
                  disabled={busy}
                  onChange={(e) => setOffsetYDraft(e.target.value)}
                />
              </>
            )}
          </div>

          <p className="meta-dim">
            {isTransform
              ? `Rotate/scale about the selection center, then offset. Affects the selection outline only (${selection.width} × ${selection.height} px at ${selection.x}, ${selection.y}).`
              : "Adjusts the selection outline only."}
          </p>
          {!valid && (
            <p className="resolved-note is-error" role="alert">
              {isTransform
                ? "Width/height must be integers ≥ 1, angle −360…360°, offsets −100,000…100,000."
                : "Radius must be a whole number from 1 to 200 px."}
            </p>
          )}
          {error && (
            <p className="resolved-note is-error" role="alert">
              {error}
            </p>
          )}
        </div>

        <div className="dialog-footer">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !valid}>
            Apply
          </button>
        </div>
      </form>
    </dialog>
  );
};
