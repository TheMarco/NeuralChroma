import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type WebOptions = {
  palette: "adaptive" | "document";
  maxColors: number;
  dither: "none" | "fs" | "fs-low-bleed" | "pattern";
  transparent: boolean;
  ditherAlpha: boolean;
  matteHex: string;
};

interface WebPreview {
  original: string;
  indexed: string;
  bytes: number;
  originalBytes: number;
  colors: number;
}

interface SaveForWebDialogProps {
  documentColors: number;
  busy: boolean;
  onClose: () => void;
  onPreview: (options: WebOptions) => Promise<WebPreview>;
  onExport: (options: WebOptions) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function clampColors(value: number): number {
  if (!Number.isFinite(value)) return 256;
  return Math.min(256, Math.max(2, Math.round(value)));
}

const checkerStyle: React.CSSProperties = {
  backgroundColor: "#c8c8c8",
  backgroundImage:
    "linear-gradient(45deg, #8a8a8a 25%, transparent 25%, transparent 75%, #8a8a8a 75%)," +
    "linear-gradient(45deg, #8a8a8a 25%, transparent 25%, transparent 75%, #8a8a8a 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 8px 8px",
};

const previewImgStyle: React.CSSProperties = {
  display: "block",
  maxWidth: "100%",
  maxHeight: 180,
  objectFit: "contain",
  margin: "0 auto",
};

export function SaveForWebDialog({
  documentColors,
  busy,
  onClose,
  onPreview,
  onExport,
}: SaveForWebDialogProps): React.JSX.Element {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const indexed = documentColors > 0;
  const [palette, setPalette] = useState<WebOptions["palette"]>(
    indexed ? "document" : "adaptive"
  );
  const [maxColors, setMaxColors] = useState("256");
  const [dither, setDither] = useState<WebOptions["dither"]>("none");
  const [transparent, setTransparent] = useState(true);
  const [ditherAlpha, setDitherAlpha] = useState(false);
  const [matteHex, setMatteHex] = useState("#ffffff");
  const [preview, setPreview] = useState<WebPreview | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const seqRef = useRef(0);
  const inFlightRef = useRef(false);
  const pendingRef = useRef<{ options: WebOptions; key: string } | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog && dialog.open) dialog.close();
    };
  }, []);

  const options: WebOptions = useMemo(
    () => ({
      palette,
      maxColors: clampColors(Number(maxColors)),
      dither: palette === "document" ? "none" : dither,
      transparent,
      ditherAlpha: transparent ? ditherAlpha : false,
      matteHex,
    }),
    [palette, maxColors, dither, transparent, ditherAlpha, matteHex]
  );
  const validCount = palette === "document" || (Number.isInteger(Number(maxColors)) && Number(maxColors) >= 2 && Number(maxColors) <= 256);
  const optionsKey = JSON.stringify(options);
  const table = palette === "document";

  const runPreview = useCallback(
    async (opts: WebOptions, key: string) => {
      if (inFlightRef.current) {
        pendingRef.current = { options: opts, key };
        return;
      }
      inFlightRef.current = true;
      const mySeq = ++seqRef.current;
      setPreviewing(true);
      try {
        const result = await onPreview(opts);
        if (mySeq !== seqRef.current) return;
        setPreview(result);
        setPreviewKey(key);
        setPreviewError(null);
      } catch (err) {
        if (mySeq !== seqRef.current) return;
        setPreviewError(err instanceof Error ? err.message : "Preview failed.");
      } finally {
        inFlightRef.current = false;
        const next = pendingRef.current;
        pendingRef.current = null;
        if (next) {
          void runPreview(next.options, next.key);
        } else if (mySeq === seqRef.current) {
          setPreviewing(false);
        }
      }
    },
    [onPreview]
  );

  useEffect(() => {
    if (!validCount) { setPreviewing(false); return; }
    const timer = window.setTimeout(() => {
      void runPreview(options, optionsKey);
    }, 250);
    return () => {
      seqRef.current++;
      pendingRef.current = null;
      window.clearTimeout(timer);
    };
  }, [options, optionsKey, runPreview, validCount]);

  const matteValid = transparent || /^#[0-9a-fA-F]{6}$/.test(matteHex);
  const previewCurrent =
    preview !== null && previewKey === optionsKey && previewError === null;
  const canExport =
    validCount && previewCurrent && matteValid && !busy && !exporting && !previewing;

  const handleExport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canExport) return;
    setExporting(true);
    setExportError(null);
    try {
      await onExport(options);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "Export failed.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: "min(640px, calc(100vw - 32px))" }}
      aria-labelledby="save-web-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy && !exporting) onClose();
      }}
    >
      <form onSubmit={handleExport}>
        <div className="dialog-header">
          <h2 id="save-web-title" className="dialog-title">
            Save for Web · PNG-8
          </h2>
        </div>

        <div className="dialog-body new-doc-body">
          <div className="form-grid" style={{ gridTemplateColumns: "110px minmax(0, 1fr)" }}>
            <label htmlFor="sfw-palette" className="field-label">
              Palette
            </label>
            <select
              id="sfw-palette"
              className="text-input"
              value={options.palette}
              disabled={!indexed}
              onChange={(e) =>
                setPalette(e.target.value as WebOptions["palette"])
              }
            >
              <option value="adaptive">Adaptive</option>
              {indexed && <option value="document">Document</option>}
            </select>

            <label htmlFor="sfw-colors" className="field-label">
              {table ? "Table colors" : "Max colors"}
            </label>
            <span className="inline-pair">
              <input
                id="sfw-colors"
                type="range"
                min={table ? 1 : 2}
                max={256}
                step={1}
                value={table ? documentColors : options.maxColors}
                disabled={table}
                onChange={(e) => setMaxColors(e.target.value)}
                aria-label={table ? "Document palette size" : "Max colors"}
              />
              <input
                type="number"
                className="text-input tabular"
                style={{ width: 64 }}
                min={table ? 1 : 2}
                max={256}
                value={table ? documentColors : maxColors}
                disabled={table}
                onChange={(e) => setMaxColors(e.target.value)}
                aria-label={table ? "Document palette size value" : "Max colors value"}
              />
            </span>

            <label htmlFor="sfw-dither" className="field-label">
              Dither
            </label>
            <select
              id="sfw-dither"
              className="text-input"
              value={options.dither}
              disabled={table}
              onChange={(e) => setDither(e.target.value as WebOptions["dither"])}
            >
              <option value="none">None</option>
              <option value="fs">Diffusion (Floyd–Steinberg)</option>
              <option value="fs-low-bleed">Diffusion (low bleed)</option>
              <option value="pattern">Pattern (ordered)</option>
            </select>

            <span className="field-label">Transparency</span>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={transparent}
                onChange={(e) => setTransparent(e.target.checked)}
              />
              <span>Transparent (one palette slot may hold transparency)</span>
            </label>

            {transparent ? (
              <>
                <span className="field-label">Alpha dither</span>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={ditherAlpha}
                    onChange={(e) => setDitherAlpha(e.target.checked)}
                  />
                  <span>Diffuse partially transparent edges</span>
                </label>
              </>
            ) : (
              <>
                <label htmlFor="sfw-matte" className="field-label">
                  Matte color
                </label>
                <label className="checkbox-label">
                  <input
                    id="sfw-matte"
                    type="color"
                    className="color-well"
                    value={matteValid ? matteHex : "#ffffff"}
                    onChange={(e) => setMatteHex(e.target.value)}
                  />
                  <span className="tabular">
                    {matteHex.toUpperCase()} (flattens transparency)
                  </span>
                </label>
              </>
            )}
          </div>

          <div
            style={{
              display: "flex",
              gap: 12,
              marginTop: 12,
            }}
          >
            <figure style={{ flex: 1, margin: 0, minWidth: 0 }}>
              <figcaption
                className="field-label"
                style={{ marginBottom: 4, display: "block" }}
              >
                Original PNG{" "}
                <span className="tabular">
                  {preview ? `· ${formatBytes(preview.originalBytes)}` : ""}
                </span>
              </figcaption>
              <div style={{ ...checkerStyle, padding: 4, borderRadius: 4 }}>
                {preview && (
                  <img
                    style={previewImgStyle}
                    src={`data:image/png;base64,${preview.original}`}
                    alt="Original PNG preview"
                  />
                )}
              </div>
            </figure>
            <figure style={{ flex: 1, margin: 0, minWidth: 0 }}>
              <figcaption
                className="field-label"
                style={{ marginBottom: 4, display: "block" }}
              >
                Optimized PNG-8{" "}
                <span className="tabular">
                  {preview
                    ? `· ${preview.colors} colors · ${formatBytes(preview.bytes)}`
                    : ""}
                </span>
              </figcaption>
              <div style={{ ...checkerStyle, padding: 4, borderRadius: 4 }}>
                {preview && (
                  <img
                    style={previewImgStyle}
                    src={`data:image/png;base64,${preview.indexed}`}
                    alt="Optimized PNG-8 preview"
                  />
                )}
              </div>
            </figure>
          </div>

          <div className="resolved-note tabular" aria-live="polite">
            {!validCount ? "Enter 2 to 256 colors." : previewing
              ? "Updating preview…"
              : previewError
              ? null
              : previewCurrent && preview
              ? `PNG-8 ${formatBytes(preview.bytes)} vs original ${formatBytes(
                  preview.originalBytes
                )} · ${preview.colors} colors`
              : "Waiting for a current preview…"}
          </div>
          {(previewError || exportError) && (
            <div
              className="resolved-note is-error"
              role="alert"
              style={{ marginTop: 8 }}
            >
              {exportError ?? previewError}
            </div>
          )}
          {!matteValid && (
            <div className="resolved-note is-error" style={{ marginTop: 8 }}>
              Matte color must be #rrggbb.
            </div>
          )}
        </div>

        <div className="dialog-footer">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onClose}
            disabled={busy || exporting}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!canExport}
          >
            {busy || exporting ? "Exporting…" : "Export"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
