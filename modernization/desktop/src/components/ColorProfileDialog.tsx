import React, { useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Palette, X } from "@phosphor-icons/react";
import { DocumentSnapshot } from "../protocol";
import { indexedRestriction } from "./IndexedColorDialog";

export type ColorModeOption = "rgb" | "cmyk-proof" | "grayscale" | "indexed";
export type PrecisionOption = "u8" | "u16" | "u16-linear" | "f16" | "f32" | "f32-non-linear";
export type ProfilePreset =
  | "srgb"
  | "display-p3"
  | "dci-p3"
  | "adobe-rgb"
  | "prophoto-rgb"
  | "rec2020"
  | "acescg"
  | "linear-srgb"
  | "cmyk"
  | "gray-srgb"
  | "none";
export type RenderingIntent = "perceptual" | "relative" | "saturation" | "absolute";

interface ColorProfileDialogProps {
  open: boolean;
  doc: DocumentSnapshot | null;
  busy: boolean;
  onClose: () => void;
  onConvertMode: (mode: ColorModeOption) => Promise<void>;
  onConvertPrecision: (precision: PrecisionOption) => Promise<void>;
  onColorProfileAction: (params: {
    action: "convert" | "assign" | "softProof";
    preset?: ProfilePreset;
    iccPath?: string;
    intent?: RenderingIntent;
    bpc?: boolean;
  }) => Promise<void>;
}

export const ColorProfileDialog: React.FC<ColorProfileDialogProps> = ({
  open,
  doc,
  busy,
  onClose,
  onConvertMode,
  onConvertPrecision,
  onColorProfileAction,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [preset, setPreset] = useState<ProfilePreset>("display-p3");
  const [customIccPath, setCustomIccPath] = useState("");
  const [intent, setIntent] = useState<RenderingIntent>("relative");
  const [bpc, setBpc] = useState(true);
  const [proofPreset, setProofPreset] = useState<ProfilePreset>("cmyk");
  const [proofIccPath, setProofIccPath] = useState("");

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  }, [open]);

  if (!open || !doc) return null;

  const baseType = doc.colorProfile?.baseType ?? (doc.colorProfile?.isRgb === false ? "grayscale" : "rgb");
  const activeSimLabel = doc.colorProfile?.simulationName ?? "";
  const isCmykProof = doc.colorProfile?.isCmykProof ?? activeSimLabel.toLowerCase().includes("cmyk");
  const prec = doc.precision || "u8-non-linear";
  const indexed = baseType === "indexed";
  const paletteSize = doc.colorProfile?.indexedColors?.length;
  const restriction = indexedRestriction(doc);
  const colorHint = restriction || (indexed ? "Convert to RGB or grayscale before increasing bit depth." : "");
  const currentPrec: PrecisionOption | undefined =
    prec === "u16-linear"
      ? "u16-linear"
      : prec.startsWith("u16")
      ? "u16"
      : prec.startsWith("half")
      ? "f16"
      : prec === "float-non-linear"
      ? "f32-non-linear"
      : prec.startsWith("float")
      ? "f32"
      : prec === "u8-non-linear" ? "u8" : undefined;

  const modeLabel = isCmykProof && baseType === "rgb"
    ? "CMYK Print (Live ICC Proof)"
    : baseType === "indexed"
    ? "Indexed Color" + (paletteSize ? ` · ${paletteSize} ${paletteSize === 1 ? "color" : "colors"}` : "")
    : baseType === "grayscale"
    ? "Grayscale"
    : "RGB Color";

  const handleBrowseIcc = async (target: "working" | "proof") => {
    const picked = await openDialog({
      multiple: false,
      title: target === "proof" ? "Select CMYK / Print ICC Profile" : "Select Working ICC Color Profile",
      filters: [{ name: "ICC Color Profiles", extensions: ["icc", "icm"] }],
    });
    if (typeof picked === "string" && picked.length > 0) {
      if (target === "proof") setProofIccPath(picked);
      else setCustomIccPath(picked);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 580, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="color-profile-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2
          id="color-profile-title"
          className="dialog-title"
          style={{ display: "flex", alignItems: "center", gap: 8 }}
        >
          <Palette size={17} weight="duotone" aria-hidden="true" />
          Color Mode, HDR Bit Depth &amp; CMYK / ICC Profiles
        </h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close Color Profile dialog"
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 13 }}>
        {/* Live Active Space Summary */}
        <div
          style={{
            padding: "10px 12px",
            borderRadius: 10,
            background: "var(--surface-well)",
            border: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 4,
            fontSize: 12,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <span style={{ color: "var(--ink-secondary)" }}>Active Working Profile</span>
            <strong>{doc.colorProfile?.name || "Built-in sRGB"}</strong>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <span style={{ color: "var(--ink-secondary)" }}>Color Mode &amp; Precision</span>
            <strong className="tabular">
              {modeLabel} · {prec}
            </strong>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <span style={{ color: "var(--ink-secondary)" }}>Live Soft Proof / Press Simulation</span>
            <strong>{activeSimLabel || "Off"}</strong>
          </div>
        </div>

        {/* Color Mode */}
        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          <span className="field-label">Color Mode</span>
          <div className="segmented-mini" role="group" aria-label="Image color mode">
            <button
              type="button"
              className={baseType === "rgb" && !isCmykProof ? "is-active" : ""}
              disabled={busy}
              onClick={async () => {
                await onConvertMode("rgb");
                if (isCmykProof) {
                  await onColorProfileAction({ action: "softProof", preset: "none" });
                }
              }}
            >
              RGB
            </button>
            <button
              type="button"
              className={isCmykProof ? "is-active" : ""}
              disabled={busy}
              onClick={() => void onConvertMode("cmyk-proof")}
              title="Enable live CMYK ICC press simulation while retaining full non-destructive filters & layers (export 4-channel CMYK TIFF/JPEG in Export)"
            >
              CMYK Print
            </button>
            <button
              type="button"
              className={baseType === "grayscale" ? "is-active" : ""}
              disabled={busy}
              onClick={() => void onConvertMode("grayscale")}
            >
              Grayscale
            </button>
            <button
              type="button"
              className={indexed ? "is-active" : ""}
              disabled={busy || Boolean(restriction)}
              onClick={() => void onConvertMode("indexed")}
              title="Choose the indexed palette, color count and dithering"
            >
              Indexed
            </button>
          </div>
        </div>

        {/* Bit Depth / HDR Precision */}
        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          <span className="field-label">Bit Depth &amp; HDR Precision / Channel</span>
          <div className="segmented-mini" role="group" aria-label="Bit depth precision">
            <button
              type="button"
              className={currentPrec === "u8" ? "is-active" : ""}
              disabled={busy}
              onClick={() => void onConvertPrecision("u8")}
            >
              8-bit
            </button>
            <button
              type="button"
              className={currentPrec === "u16" ? "is-active" : ""}
              disabled={busy || indexed}
              onClick={() => void onConvertPrecision("u16")}
            >
              16-bit
            </button>
            <button
              type="button"
              className={currentPrec === "u16-linear" ? "is-active" : ""}
              disabled={busy || indexed}
              onClick={() => void onConvertPrecision("u16-linear")}
            >
              16-bit Linear
            </button>
            <button
              type="button"
              className={currentPrec === "f16" ? "is-active" : ""}
              disabled={busy || indexed}
              onClick={() => void onConvertPrecision("f16")}
              title="16-bit Half-Float Linear (HDR / OpenEXR workflow)"
            >
              16-bit HDR
            </button>
            <button
              type="button"
              className={currentPrec === "f32" || currentPrec === "f32-non-linear" ? "is-active" : ""}
              disabled={busy || indexed}
              onClick={() => void onConvertPrecision("f32")}
              title="32-bit Floating-Point Linear (Full Scene-Referred HDR / ACEScg VFX)"
            >
              32-bit Float HDR
            </button>
          </div>
          {colorHint && <small style={{ color: "var(--ink-secondary)" }}>{colorHint}</small>}
        </div>

        {/* Convert or Assign Working ICC Profile */}
        <div
          style={{
            padding: "11px 12px",
            borderRadius: 10,
            border: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <span className="field-label" style={{ fontWeight: 650 }}>
            Working Gamut &amp; HDR ICC Color Space
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <select
              className="select-input"
              style={{ flex: 1 }}
              aria-label="Target ICC profile preset"
              value={preset}
              onChange={(e) => {
                setPreset(e.target.value as ProfilePreset);
                setCustomIccPath("");
              }}
            >
              <option value="srgb">sRGB IEC61966-2.1 (Web / Standard)</option>
              <option value="display-p3">Apple Display P3 (Wide Gamut)</option>
              <option value="dci-p3">DCI-P3 (Digital Cinema)</option>
              <option value="adobe-rgb">Adobe RGB (1998 · Print)</option>
              <option value="prophoto-rgb">ProPhoto / ROMM RGB (Widest Photo Gamut)</option>
              <option value="rec2020">ITU-R BT.2020 (Ultra-Wide HDR)</option>
              <option value="acescg">ACEScg Linear (VFX / Cinema 32-bit HDR)</option>
              <option value="linear-srgb">Linear sRGB (32-bit Compositing)</option>
              <option value="gray-srgb">D65 Grayscale (sRGB TRC)</option>
            </select>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => void handleBrowseIcc("working")}
              title="Load a custom .icc / .icm working profile from disk"
            >
              <FolderOpen size={13} style={{ marginRight: 4 }} aria-hidden="true" />
              .icc…
            </button>
          </div>
          {customIccPath && (
            <div className="field-hint truncate">Custom ICC: {customIccPath}</div>
          )}

          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <select
              className="select-input"
              style={{ flex: 1 }}
              aria-label="Color rendering intent"
              value={intent}
              onChange={(e) => setIntent(e.target.value as RenderingIntent)}
            >
              <option value="relative">Intent: Relative Colorimetric</option>
              <option value="perceptual">Intent: Perceptual (Photos)</option>
              <option value="saturation">Intent: Saturation (Graphics)</option>
              <option value="absolute">Intent: Absolute Colorimetric</option>
            </select>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={bpc}
                onChange={(e) => setBpc(e.target.checked)}
              />
              Black Point Comp.
            </label>
          </div>

          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={busy}
              onClick={() =>
                void onColorProfileAction({
                  action: "convert",
                  preset: customIccPath ? undefined : preset,
                  iccPath: customIccPath || undefined,
                  intent,
                  bpc,
                })
              }
            >
              Convert Pixels to Profile
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={busy}
              onClick={() =>
                void onColorProfileAction({
                  action: "assign",
                  preset: customIccPath ? undefined : preset,
                  iccPath: customIccPath || undefined,
                })
              }
            >
              Assign Profile Tag
            </button>
          </div>
        </div>

        {/* Live CMYK & Print Soft Proofing */}
        <div
          style={{
            padding: "11px 12px",
            borderRadius: 10,
            border: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <span className="field-label" style={{ fontWeight: 650 }}>
            Live CMYK Press &amp; Target Soft Proofing
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <select
              className="select-input"
              style={{ flex: 1 }}
              aria-label="Soft proof target profile"
              value={proofPreset}
              onChange={(e) => {
                setProofPreset(e.target.value as ProfilePreset);
                setProofIccPath("");
              }}
            >
              <option value="cmyk">Simulate CMYK Print Press (Generic CMYK ICC)</option>
              <option value="srgb">Simulate sRGB Web Output</option>
              <option value="display-p3">Simulate Apple Display P3</option>
              <option value="adobe-rgb">Simulate Adobe RGB Print</option>
              <option value="rec2020">Simulate Rec.2020 HDR</option>
              <option value="none">Disable Soft Proofing</option>
            </select>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => void handleBrowseIcc("proof")}
              title="Load FOGRA39, US Web Coated SWOP v2, GRACoL, or any custom CMYK .icc profile"
            >
              <FolderOpen size={13} style={{ marginRight: 4 }} aria-hidden="true" />
              CMYK .icc…
            </button>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={busy}
              onClick={() =>
                void onColorProfileAction({
                  action: "softProof",
                  preset: proofIccPath ? undefined : proofPreset,
                  iccPath: proofIccPath || undefined,
                  intent,
                  bpc,
                })
              }
            >
              Apply Proof
            </button>
          </div>
          {proofIccPath && (
            <div className="field-hint truncate">Custom Proof ICC: {proofIccPath}</div>
          )}
          <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
            Tip: Export genuine 4-channel <strong>CMYK TIFF / CMYK JPEG</strong> or <strong>32-bit Float HDR TIFF / Radiance .hdr</strong> anytime via <strong>File → Export Image…</strong>
          </div>
        </div>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </dialog>
  );
};
