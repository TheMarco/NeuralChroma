import React, { useEffect, useRef, useState } from "react";
import { DocumentSnapshot, PlatformCapabilities } from "../protocol";
import { isInternalStagingPath } from "../utils/documentEdits";
import { PsdCompatibility } from "./PsdCompatibility";
import { StudioSlider } from "./StudioSlider";

export interface ExportRequest {
  web?: import("./SaveForWebDialog").WebOptions;
  format: "png8" | "png" | "jpeg" | "webp" | "tiff" | "cmyk-tiff" | "cmyk-jpeg" | "hdr" | "psd" | "psb" | "heic" | "pdf";
  quality: number;
  matteHex: string;
  bitDepth: 8 | 16 | 32;
}

interface ExportDialogProps {
  open: boolean;
  doc: DocumentSnapshot;
  platformCaps?: PlatformCapabilities | null;
  onClose: () => void;
  onExport: (req: ExportRequest) => Promise<boolean | void> | boolean | void;
  onEstimateSize?: (req: ExportRequest) => Promise<number | null>;
  onOverwriteOriginal?: (req: ExportRequest) => Promise<boolean | void> | boolean | void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const ExportDialog: React.FC<ExportDialogProps> = ({
  open,
  doc,
  platformCaps,
  onClose,
  onExport,
  onEstimateSize,
  onOverwriteOriginal,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [format, setFormat] = useState<ExportRequest["format"]>("png");
  const [quality, setQuality] = useState(90);
  const [matteHex, setMatteHex] = useState("#ffffff");
  const [bitDepth, setBitDepth] = useState<8 | 16 | 32>(8);
  const [estimatedBytes, setEstimatedBytes] = useState<number | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const supportsSips = platformCaps ? platformCaps.hasSips : true;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setConfirmOverwrite(false);
      setSubmitting(false);
      setBitDepth(
        doc.precision.startsWith("float") || doc.precision.startsWith("half")
          ? 32
          : doc.precision.startsWith("u16")
          ? 16
          : 8
      );
      setFormat(doc.colorProfile?.indexedColors?.length ? "png8" : doc.colorProfile?.isCmykProof && supportsSips ? "cmyk-tiff" : "png");
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [doc.document, doc.precision, doc.colorProfile?.indexedColors?.length, doc.colorProfile?.isCmykProof, open, supportsSips]);

  const effectiveBitDepth: 8 | 16 | 32 =
    format === "hdr"
      ? 32
      : format === "tiff" || format === "psd" || format === "psb"
      ? bitDepth
      : format === "png"
      ? bitDepth === 32
        ? 16
        : bitDepth
      : 8;

  useEffect(() => {
    if (
      !open ||
      !onEstimateSize ||
      format === "psd" ||
      format === "psb" ||
      format === "heic" ||
      format === "pdf" ||
      format === "cmyk-tiff" ||
      format === "cmyk-jpeg"
    ) {
      setEstimatedBytes(null);
      setEstimating(false);
      return;
    }
    let cancelled = false;
    setEstimating(true);
    const timer = window.setTimeout(() => {
      void onEstimateSize({ format, quality, matteHex, bitDepth: effectiveBitDepth })
        .then((bytes) => {
          if (!cancelled) {
            setEstimatedBytes(bytes);
            setEstimating(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setEstimatedBytes(null);
            setEstimating(false);
          }
        });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, format, quality, matteHex, effectiveBitDepth, doc.revision, onEstimateSize]);

  const resX = doc.resolutionX ?? 300;
  const resY = doc.resolutionY ?? 300;
  const inchesW = (doc.width / resX).toFixed(2);
  const inchesH = (doc.height / resY).toFixed(2);
  const sourcePath = doc.importedPath || (doc.imported ? doc.path : "");
  const canOverwriteSource = Boolean(
    doc.imported &&
      sourcePath &&
      !isInternalStagingPath(sourcePath) &&
      /\.(png|jpe?g|webp|tiff?|hdr)$/i.test(sourcePath) &&
      onOverwriteOriginal
  );
  // Overwrite Source must match the source file's format capabilities, never the unrelated export dropdown.
  const overwriteBitDepth: 8 | 16 | 32 = /\.hdr$/i.test(sourcePath)
    ? 32
    : /\.tiff?$/i.test(sourcePath)
    ? bitDepth
    : /\.png$/i.test(sourcePath)
    ? bitDepth === 32
      ? 16
      : bitDepth
    : 8;

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      aria-labelledby="export-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (submitting) return;
          setSubmitting(true);
          try {
            const ok = await onExport({ format, quality, matteHex, bitDepth: effectiveBitDepth });
            if (ok !== false) onClose();
          } finally {
            setSubmitting(false);
          }
        }}
      >
        <div className="dialog-header">
          <h2 id="export-dialog-title" className="dialog-title">
            Export Image — {doc.name}
          </h2>
          {(estimating || estimatedBytes !== null) && (
            <span className="export-size-pill tabular">
              {estimating
                ? "Estimating…"
                : estimatedBytes !== null
                ? `Est. ~${formatBytes(estimatedBytes)}`
                : ""}
            </span>
          )}
        </div>

        <div className="dialog-body new-doc-body">
          <div className="form-grid">
            <label htmlFor="exp-format" className="field-label">
              Format
            </label>
            <select
              id="exp-format"
              className="select-input"
              value={format}
              onChange={(e) => {
                setConfirmOverwrite(false);
                setFormat(e.target.value as ExportRequest["format"]);
              }}
            >
              <option value="png8">PNG-8 (Indexed · {doc.colorProfile?.indexedColors?.length ? "Document palette" : "Adaptive palette"})</option>
              <option value="png">PNG (Lossless · 8/16-bit Alpha)</option>
              <option value="psd">PSD (Adobe Photoshop Layered · 8/16/32-bit · Groups &amp; Masks)</option>
              <option value="psb">PSB (Photoshop Large Document · 8/16/32-bit · &gt;30,000px / 64-bit)</option>
              <option value="cmyk-tiff" disabled={!supportsSips}>
                CMYK TIFF (4-Channel Print Press · ColorSync ICC{!supportsSips ? " · macOS only" : ""})
              </option>
              <option value="cmyk-jpeg" disabled={!supportsSips}>
                CMYK JPEG (4-Channel Print Proof · Matte{!supportsSips ? " · macOS only" : ""})
              </option>
              <option value="tiff">TIFF (8 / 16 / 32-bit Float HDR · Lossless)</option>
              <option value="hdr">Radiance HDR (.hdr · 32-bit Linear Float)</option>
              <option value="heic" disabled={!supportsSips}>
                HEIC (Apple High-Efficiency Photo{!supportsSips ? " · macOS only" : ""})
              </option>
              <option value="jpeg">JPEG (Lossy · Matte Flattened)</option>
              <option value="webp">WebP (Alpha Supported)</option>
              <option value="pdf" disabled={!supportsSips}>
                PDF (Print-Ready Document{!supportsSips ? " · macOS only" : ""})
              </option>
            </select>

            {(format === "png" || format === "tiff" || format === "psd" || format === "psb") && (
              <>
                <label htmlFor="exp-bitdepth" className="field-label">
                  Bit depth
                </label>
                <select
                  id="exp-bitdepth"
                  className="select-input"
                  value={format === "png" && bitDepth === 32 ? 16 : bitDepth}
                  onChange={(e) =>
                    setBitDepth(parseInt(e.target.value, 10) as 8 | 16 | 32)
                  }
                >
                  <option value={8}>8-bit RGBA</option>
                  <option value={16}>16-bit RGBA (High Precision)</option>
                  {format !== "png" && (
                    <option value={32}>32-bit Float Linear (HDR / VFX)</option>
                  )}
                </select>
              </>
            )}

            {(format === "jpeg" || format === "cmyk-jpeg" || format === "webp" || format === "heic") && (
              <>
                <span className="field-label">Quality</span>
                <StudioSlider
                  id="exp-quality"
                  label="Compression Quality"
                  min={10}
                  max={100}
                  step={1}
                  defaultValue={90}
                  unit="%"
                  compact
                  value={quality}
                  onChange={(v) => setQuality(Math.round(v))}
                />
              </>
            )}

            {format === "jpeg" && (
              <>
                <label htmlFor="exp-matte" className="field-label">
                  Matte color
                </label>
                <label className="checkbox-label">
                  <input
                    id="exp-matte"
                    type="color"
                    className="color-well"
                    value={matteHex}
                    onChange={(e) => setMatteHex(e.target.value)}
                  />
                  <span className="tabular">
                    {matteHex.toUpperCase()} (transparency flattens to matte)
                  </span>
                </label>
              </>
            )}
          </div>

          {(format === "psd" || format === "psb") && <PsdCompatibility doc={doc} bitDepth={effectiveBitDepth} />}
          <div className="resolved-note tabular">
            <div>
              <strong>Output:</strong> {doc.width.toLocaleString()} ×{" "}
              {doc.height.toLocaleString()} px · {inchesW} × {inchesH} in @{" "}
              {Math.round(resX)} ppi
              {estimatedBytes !== null && ` · ~${formatBytes(estimatedBytes)}`}
            </div>
            <div>
              <strong>Color &amp; Alpha:</strong>{" "}
              {format === "png8"
                ? "Indexed sRGB · Binary transparency · No EXIF or XMP. Choose File → Save for Web for a preview and dithering controls."
                : format === "cmyk-tiff" || format === "cmyk-jpeg"
                ? `${doc.colorProfile?.name ?? "sRGB"} → 4-Channel CMYK (Generic CMYK ICC · Opaque)`
                : format === "psd" || format === "psb"
                ? `${doc.colorProfile?.baseType === "grayscale" ? "Converted to sRGB" : doc.colorProfile?.name ?? "sRGB"} · ICC and DPI included · EXIF and XMP included when present`
                : format === "hdr" || (format === "tiff" && bitDepth === 32)
                ? `${doc.colorProfile?.name ?? "Linear"} → 32-bit Scene-Referred Linear Float HDR`
                : `${doc.colorProfile?.name ?? "sRGB"} (ICC + EXIF/XMP/DPI preserved) · ${
                    format === "jpeg"
                      ? "Opaque (matted)"
                      : "Transparent alpha preserved (inspection backdrops excluded)"
                  }`}
            </div>
            {format !== "psd" && format !== "psb" && <div className="meta-dim" style={{ marginTop: 4 }}>
              Export creates a shareable {format.toUpperCase()} file. When closing
              after exporting, you can skip saving a separate .xcf project if you
              don&apos;t need layers.
            </div>}
          </div>
        </div>

        <div className="dialog-footer">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          {canOverwriteSource && (
            <button
              type="button"
              className={confirmOverwrite ? "btn btn-danger" : "btn btn-secondary"}
              disabled={submitting}
              onClick={async () => {
                if (!confirmOverwrite) {
                  setConfirmOverwrite(true);
                  return;
                }
                setSubmitting(true);
                try {
                  const ok = await onOverwriteOriginal?.({
                    format,
                    quality,
                    matteHex,
                    bitDepth: overwriteBitDepth,
                  });
                  if (ok !== false) onClose();
                } finally {
                  setSubmitting(false);
                  setConfirmOverwrite(false);
                }
              }}
              title={`Overwrite ${sourcePath}`}
            >
              {confirmOverwrite ? "Confirm Overwrite Source?" : "Overwrite Source"}
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? "Exporting…" : "Choose Destination & Export…"}
          </button>
        </div>
      </form>
    </dialog>
  );
};
