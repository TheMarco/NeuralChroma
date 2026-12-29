import React, { useEffect, useRef, useState } from "react";
import { Link, LinkBreak, X } from "@phosphor-icons/react";
import { DocumentSnapshot } from "../protocol";

export type ScaleInterpolation = "nohalo" | "lohalo" | "cubic" | "linear" | "none";

interface ImageSizeDialogProps {
  open: boolean;
  doc: DocumentSnapshot | null;
  busy: boolean;
  onClose: () => void;
  onApply: (width: number, height: number, interpolation: ScaleInterpolation, confirmScale: boolean) =>
    Promise<void | { message: string; confirm: boolean }>;
}

type SizeUnit = "px" | "percent" | "in" | "cm";

export const ImageSizeDialog: React.FC<ImageSizeDialogProps> = ({
  open,
  doc,
  busy,
  onClose,
  onApply,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [notice, setNotice] = useState<{ key: string; message: string; confirm: boolean; accepted: boolean }>();
  const [unit, setUnit] = useState<SizeUnit>("px");
  const [widthPx, setWidthPx] = useState(1920);
  const [heightPx, setHeightPx] = useState(1080);
  const [widthDraft, setWidthDraft] = useState("1920");
  const [heightDraft, setHeightDraft] = useState("1080");
  const [lockAspect, setLockAspect] = useState(true);
  const [interpolation, setInterpolation] = useState<ScaleInterpolation>("nohalo");

  useEffect(() => {
    setNotice(undefined);
    if (open && doc) {
      setWidthPx(doc.width);
      setHeightPx(doc.height);
      setWidthDraft(String(doc.width));
      setHeightDraft(String(doc.height));
      setUnit("px");
      setLockAspect(true);
    }
  }, [doc, open]);

  useEffect(() => {
    setNotice(undefined);
  }, [widthPx, heightPx, interpolation]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  }, [open]);

  if (!open || !doc) return null;

  const aspect = doc.width / Math.max(1, doc.height);
  const pixelsPerUnit = (axis: "width" | "height", u: SizeUnit) => {
    if (u === "px") return 1;
    if (u === "percent") return doc[axis] / 100;
    const dpi = Math.max(1, (axis === "height" && doc.resolutionY) || doc.resolutionX || 300);
    return u === "cm" ? dpi / 2.54 : dpi;
  };

  const toDisplayForUnit = (px: number, axis: "width" | "height", u: SizeUnit): string => {
    if (u === "px") return String(px);
    const factor = pixelsPerUnit(axis, u);
    const value = px / factor;
    const compact = value.toFixed(u === "percent" ? 1 : 2);
    // A one-pixel edge at high resolution must not display as zero.
    return Math.round(Number(compact) * factor) === px ? compact : String(Number(value.toFixed(5)));
  };

  const handleWidthInput = (raw: string) => {
    setWidthDraft(raw);
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return;
    const nextW = Math.round(n * pixelsPerUnit("width", unit));
    setWidthPx(nextW);
    if (lockAspect) {
      const nextH = Math.max(1, Math.round(nextW / aspect));
      setHeightPx(nextH);
      setHeightDraft(toDisplayForUnit(nextH, "height", unit));
    }
  };

  const handleHeightInput = (raw: string) => {
    setHeightDraft(raw);
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return;
    const nextH = Math.round(n * pixelsPerUnit("height", unit));
    setHeightPx(nextH);
    if (lockAspect) {
      const nextW = Math.max(1, Math.round(nextH * aspect));
      setWidthPx(nextW);
      setWidthDraft(toDisplayForUnit(nextW, "width", unit));
    }
  };

  const handleUnitChange = (nextUnit: SizeUnit) => {
    setUnit(nextUnit);
    setWidthDraft(toDisplayForUnit(widthPx, "width", nextUnit));
    setHeightDraft(toDisplayForUnit(heightPx, "height", nextUnit));
  };

  const applyScalePct = (pct: number) => {
    const nw = Math.max(1, Math.round((doc.width * pct) / 100));
    const nh = Math.max(1, Math.round((doc.height * pct) / 100));
    setWidthPx(nw);
    setHeightPx(nh);
    setWidthDraft(toDisplayForUnit(nw, "width", unit));
    setHeightDraft(toDisplayForUnit(nh, "height", unit));
  };

  const applyLongEdge = (longEdge: number) => {
    let nw: number;
    let nh: number;
    if (doc.width >= doc.height) {
      nw = longEdge;
      nh = Math.max(1, Math.round(longEdge / aspect));
    } else {
      nh = longEdge;
      nw = Math.max(1, Math.round(longEdge * aspect));
    }
    setWidthPx(nw);
    setHeightPx(nh);
    setWidthDraft(toDisplayForUnit(nw, "width", unit));
    setHeightDraft(toDisplayForUnit(nh, "height", unit));
  };

  const origMb = ((doc.width * doc.height * 4) / (1024 * 1024)).toFixed(1);
  const nextMb = ((widthPx * heightPx * 4) / (1024 * 1024)).toFixed(1);
  const unchanged = widthPx === doc.width && heightPx === doc.height;
  const key = JSON.stringify([doc.session, doc.document, doc.incarnation, doc.revision, widthPx, heightPx, interpolation]);
  const warning = notice?.key === key ? notice : undefined;
  const valid = [widthPx, heightPx].every(px => Number.isInteger(px) && px >= 1 && px <= 32768)
    && [widthDraft, heightDraft].every(raw => Number(raw) > 0 && Number.isFinite(Number(raw))
      && (unit !== "px" || Number.isInteger(Number(raw))));
  const disabled = busy || !valid || unchanged || Boolean(warning?.confirm && !warning.accepted);

  const submit = async () => {
    if (disabled) return;
    try {
      const result = await onApply(widthPx, heightPx, interpolation, Boolean(warning?.confirm && warning.accepted));
      if (result) setNotice({ ...result, key, accepted: false });
      else onClose();
    } catch (error) {
      setNotice({ message: String(error), key, confirm: false, accepted: false });
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="modal-dialog"
      style={{ width: 440 }}
      aria-labelledby="image-size-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
      <div className="modal-header">
        <h3 id="image-size-title">Image Size</h3>
        <button type="button" className="icon-btn" aria-label="Close Image Size dialog" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            padding: "8px 11px",
            borderRadius: 9,
            background: "var(--surface-well)",
            border: "1px solid var(--border-subtle)",
            fontSize: 12,
          }}
        >
          <span style={{ color: "var(--ink-secondary)" }}>Image Memory (RGBA)</span>
          <strong className="tabular">
            {origMb} MB → {nextMb} MB ({widthPx} × {heightPx} px)
          </strong>
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button type="button" className="pill-toggle" onClick={() => applyScalePct(50)}>
            50%
          </button>
          <button type="button" className="pill-toggle" onClick={() => applyScalePct(200)}>
            200%
          </button>
          <button type="button" className="pill-toggle" onClick={() => applyLongEdge(1080)}>
            1080px Web
          </button>
          <button type="button" className="pill-toggle" onClick={() => applyLongEdge(1920)}>
            1920px HD
          </button>
          <button type="button" className="pill-toggle" onClick={() => applyLongEdge(3840)}>
            3840px 4K
          </button>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr auto", gap: 8, alignItems: "end" }}>
          <label className="field-label" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span>Width</span>
            <input
              type="number"
              className="text-input tabular"
              required
              min={unit === "px" ? 1 : 0}
              step={unit === "px" ? 1 : "any"}
              value={widthDraft}
              onChange={(e) => handleWidthInput(e.target.value)}
              onBlur={() => valid && setWidthDraft(toDisplayForUnit(widthPx, "width", unit))}
            />
          </label>
          <button
            type="button"
            className={`icon-btn ${lockAspect ? "is-active" : ""}`}
            aria-label={lockAspect ? "Unlock aspect ratio" : "Lock aspect ratio"}
            title={lockAspect ? "Aspect ratio locked" : "Aspect ratio unlocked"}
            style={{ marginBottom: 2 }}
            onClick={() => setLockAspect((v) => !v)}
          >
            {lockAspect ? <Link size={15} aria-hidden="true" /> : <LinkBreak size={15} aria-hidden="true" />}
          </button>
          <label className="field-label" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span>Height</span>
            <input
              type="number"
              className="text-input tabular"
              required
              min={unit === "px" ? 1 : 0}
              step={unit === "px" ? 1 : "any"}
              value={heightDraft}
              onChange={(e) => handleHeightInput(e.target.value)}
              onBlur={() => valid && setHeightDraft(toDisplayForUnit(heightPx, "height", unit))}
            />
          </label>
          <label className="field-label" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span>Unit</span>
            <select
              className="select-input"
              aria-label="Image size unit"
              value={unit}
              onChange={(e) => handleUnitChange(e.target.value as SizeUnit)}
            >
              <option value="px">px</option>
              <option value="percent">%</option>
              <option value="in">in</option>
              <option value="cm">cm</option>
            </select>
          </label>
        </div>

        <label className="field-label" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span>Resample Algorithm</span>
          <select
            className="select-input"
            value={interpolation}
            onChange={(e) => setInterpolation(e.target.value as ScaleInterpolation)}
          >
            <option value="nohalo">NoHalo (Best for Photos &amp; Downscaling)</option>
            <option value="lohalo">LoHalo (Sharp Detail Preservation)</option>
            <option value="cubic">Bicubic (Smooth Gradients)</option>
            <option value="linear">Bilinear (Fast)</option>
            <option value="none">Nearest Neighbor (Hard Pixel Art Edges)</option>
          </select>
        </label>
        {!valid && <div role="alert">Enter dimensions between 1 and 32768 pixels on both axes.</div>}
        {valid && warning && (
          <div style={{ display: "grid", gap: 8 }}>
            <div role="alert">{warning.message}</div>
            {warning.confirm && (
              <label>
                <input type="checkbox" checked={warning.accepted} disabled={busy}
                  onChange={e => setNotice({ ...warning, accepted: e.target.checked })} />
                {" "}Resize anyway
              </label>
            )}
          </div>
        )}
      </div>

      <div className="modal-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={disabled}
        >
          {busy ? "Resampling…" : "Resize Image"}
        </button>
      </div>
      </form>
    </dialog>
  );
};
