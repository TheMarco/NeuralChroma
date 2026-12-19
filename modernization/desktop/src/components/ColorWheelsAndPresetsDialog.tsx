import React, { useEffect, useRef, useState } from "react";
import { loadStudioPreview, useStudioRequest } from "./StudioEditTarget";
import { ArrowsOut, FolderOpen, MagicWand, Palette, Sparkle, X } from "@phosphor-icons/react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { LayerNode } from "../protocol";
import { LutPresetId } from "./LutAndRangePopover";
import {
  StudioCommitMeta,
  StudioSourceBuffer,
  processColorWheelsFloat32,
} from "../utils/studioPixelPipeline";

export interface ColorWheelValues {
  shadows: { x: number; y: number; lift: number };
  midtones: { x: number; y: number; gamma: number };
  highlights: { x: number; y: number; gain: number };
}

interface ColorWheelsAndPresetsDialogProps {
  open: boolean;
  initialTab?: "presets" | "wheels" | "enhance";
  workerSession: string;
  documentId: string | null;
  documentRevision?: number;
  incarnation: number;
  layer: LayerNode | null;
  targetComponent?: "layer" | "mask";
  busy: boolean;
  onClose: () => void;
  onApplyPresetLut: (preset: LutPresetId, meta: StudioCommitMeta) => Promise<void>;
  onAutoEnhance: () => Promise<void>;
  onSuperResolution: (scale: 2 | 4, denoise: number) => Promise<void>;
  onMatchColor: (referencePath: string, strength: number) => Promise<void>;
  onApplyColorWheels: (
    rgba: Uint8Array | Float32Array,
    width: number,
    height: number,
    asNewLayer: boolean,
    meta?: StudioCommitMeta
  ) => Promise<void>;
}

const VISUAL_LOOKS: Array<{ id: LutPresetId; label: string; cssFilter: string }> = [
  { id: "teal-orange", label: "Teal & Orange", cssFilter: "contrast(1.12) saturate(1.22) sepia(0.14) hue-rotate(-8deg)" },
  { id: "kodak-portra", label: "Kodak Portra", cssFilter: "brightness(1.04) sepia(0.16) saturate(1.12) contrast(0.96)" },
  { id: "fuji-velvia", label: "Fuji Velvia", cssFilter: "contrast(1.14) saturate(1.48)" },
  { id: "matte-film", label: "Matte Film", cssFilter: "contrast(0.86) brightness(1.07) saturate(0.85)" },
  { id: "noir-bw", label: "Noir B&W", cssFilter: "grayscale(1) contrast(1.38)" },
  { id: "bleach-bypass", label: "Bleach Bypass", cssFilter: "saturate(0.42) contrast(1.42)" },
];

function WheelControl({
  title,
  value,
  trimLabel,
  trimVal,
  onChange,
  onTrimChange,
}: {
  title: string;
  value: { x: number; y: number };
  trimLabel: string;
  trimVal: number;
  onChange: (next: { x: number; y: number }) => void;
  onTrimChange: (v: number) => void;
}) {
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const updateFromClient = (cx: number, cy: number) => {
    const el = wheelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const rx = rect.width * 0.5;
    const ry = rect.height * 0.5;
    let dx = (cx - (rect.left + rx)) / rx;
    let dy = (cy - (rect.top + ry)) / ry;
    const len = Math.hypot(dx, dy);
    if (len > 1) {
      dx /= len;
      dy /= len;
    }
    onChange({ x: dx, y: dy });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
      <span style={{ fontSize: 11, fontWeight: 650, color: "var(--ink-secondary)", textTransform: "uppercase" }}>
        {title}
      </span>
      <div
        ref={wheelRef}
        className="color-grade-wheel"
        role="slider"
        aria-label={`${title} color wheel`}
        tabIndex={0}
        onDoubleClick={() => onChange({ x: 0, y: 0 })}
        onPointerDown={(e) => {
          draggingRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          updateFromClient(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (draggingRef.current) updateFromClient(e.clientX, e.clientY);
        }}
        onPointerUp={() => {
          draggingRef.current = false;
        }}
      >
        <div
          className="color-grade-puck"
          style={{
            left: `${50 + value.x * 46}%`,
            top: `${50 + value.y * 46}%`,
          }}
        />
      </div>
      <div style={{ width: "100%", fontSize: 10.5 }}>
        <div style={{ display: "flex", justifyContent: "space-between", color: "var(--ink-secondary)" }}>
          <span>{trimLabel}</span>
          <span className="tabular">{trimVal >= 0 ? `+${trimVal.toFixed(2)}` : trimVal.toFixed(2)}</span>
        </div>
        <input
          type="range"
          min={-0.35}
          max={0.35}
          step={0.01}
          value={trimVal}
          onChange={(e) => onTrimChange(Number(e.target.value))}
          style={{ width: "100%" }}
        />
      </div>
    </div>
  );
}

function wheelVecToRgbShift(v: { x: number; y: number }): [number, number, number] {
  const mag = Math.hypot(v.x, v.y);
  if (mag < 0.005) return [0, 0, 0];
  const angle = Math.atan2(v.y, v.x); // 0 = red, 120 = green, 240 = blue
  const r = Math.cos(angle) * mag * 0.28;
  const g = Math.cos(angle - (2 * Math.PI) / 3) * mag * 0.28;
  const b = Math.cos(angle - (4 * Math.PI) / 3) * mag * 0.28;
  return [r, g, b];
}

export const ColorWheelsAndPresetsDialog: React.FC<ColorWheelsAndPresetsDialogProps> = ({
  open,
  initialTab = "presets",
  workerSession,
  documentId,
  documentRevision,
  incarnation,
  layer,
  targetComponent = "layer",
  busy,
  onClose,
  onApplyPresetLut,
  onAutoEnhance,
  onSuperResolution,
  onMatchColor,
  onApplyColorWheels,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<"presets" | "wheels" | "enhance">(initialTab);
  const [wheels, setWheels] = useState<ColorWheelValues>({
    shadows: { x: 0, y: 0, lift: 0 },
    midtones: { x: 0, y: 0, gamma: 0 },
    highlights: { x: 0, y: 0, gain: 0 },
  });
  const [asNewLayer, setAsNewLayer] = useState(true);
  const [srScale, setSrScale] = useState<2 | 4>(2);
  const [srDenoise, setSrDenoise] = useState(0.35);
  const [matchPath, setMatchPath] = useState("");
  const [matchStrength, setMatchStrength] = useState(0.85);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      setTab(initialTab);
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [open, initialTab]);

  // Creating a new graded layer or previewing presets always sources the layer pixels,
  // never a gray copy of the layer mask; in-place Wheels edits target the active mask.
  const effectiveComponent: "layer" | "mask" =
    tab === "wheels" && !asNewLayer && targetComponent === "mask" ? "mask" : "layer";

  const { request, commit, committing, commitError } = useStudioRequest(
    open, workerSession, documentId, incarnation, layer?.id, effectiveComponent, 320, documentRevision
  );
  const [rawImage, setRawImage] = useState<{
    request: typeof request;
    source?: StudioSourceBuffer;
    thumbUrl?: string;
    error?: string;
  } | null>(null);

  useEffect(() => {
    if (!request) {
      setRawImage(null);
      return;
    }
    // Discard old pixels as soon as the layer switch commits. Worker
    // actions need only the new identity, even if its preview never loads.
    setRawImage({ request });
    let alive = true;
    void loadStudioPreview(request).then((source) => {
      if (alive) setRawImage({ request, source, thumbUrl: source.previewCanvas.toDataURL("image/png") });
    }).catch((err) => {
      if (alive) setRawImage({ request, error: String(err) });
    });
    return () => { alive = false; };
  }, [request]);

  const current = rawImage?.request === request ? rawImage : null;
  const thumbUrl = current?.thumbUrl;
  const error = commitError || current?.error;
  const disabled = busy || committing || !request || !current;
  if (!open || !layer) return null;

  const apply = (action: (meta: StudioCommitMeta) => Promise<void>) => commit(async (close) => {
    if (disabled || !request) return;
    await action({
      expectedSession: request.workerSession,
      baseRevision: request.documentRevision ?? current?.source?.revision,
      component: "layer",
    });
    close();
  }, onClose);

  const commitWheels = () => commit(async (close) => {
    const src = current?.source;
    if (disabled || !src) return;
    const commitMeta = { expectedSession: src.session, baseRevision: src.revision, component: src.component };
    const w = src.w;
    const h = src.h;
    const [sr, sg, sb] = wheelVecToRgbShift(wheels.shadows);
    const [mr, mg, mb] = wheelVecToRgbShift(wheels.midtones);
    const [hr, hg, hb] = wheelVecToRgbShift(wheels.highlights);
    if (src.rgbaF32) {
      const outF32 = processColorWheelsFloat32(src.rgbaF32, {
        shadowShift: [sr, sg, sb],
        midShift: [mr, mg, mb],
        highShift: [hr, hg, hb],
        lift: wheels.shadows.lift,
        gamma: wheels.midtones.gamma,
        gain: wheels.highlights.gain,
      });
      await onApplyColorWheels(outF32, w, h, asNewLayer, commitMeta);
      close();
      return;
    }
    const d = new Uint8ClampedArray(src.rgba8);
    const lift = wheels.shadows.lift;
    const gamma = Math.pow(2, -wheels.midtones.gamma * 1.4);
    const gain = 1 + wheels.highlights.gain;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      let r = d[i] / 255;
      let g = d[i + 1] / 255;
      let b = d[i + 2] / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const wSh = Math.pow(Math.max(0, 1 - lum * 1.6), 1.4);
      const wHi = Math.pow(Math.max(0, lum * 1.6 - 0.6), 1.4);
      const wMid = Math.max(0, 1 - wSh - wHi);
      r = Math.pow(Math.max(0, Math.min(1, r * gain + lift + sr * wSh + mr * wMid + hr * wHi)), gamma);
      g = Math.pow(Math.max(0, Math.min(1, g * gain + lift + sg * wSh + mg * wMid + hg * wHi)), gamma);
      b = Math.pow(Math.max(0, Math.min(1, b * gain + lift + sb * wSh + mb * wMid + hb * wHi)), gamma);
      d[i] = Math.round(r * 255);
      d[i + 1] = Math.round(g * 255);
      d[i + 2] = Math.round(b * 255);
    }
    await onApplyColorWheels(new Uint8Array(d.buffer), w, h, asNewLayer, commitMeta);
    close();
  }, onClose);

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 660, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="wheels-presets-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="wheels-presets-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Palette size={17} weight="duotone" aria-hidden="true" />
          Color Studio · Live Presets, 3-Way Wheels &amp; Local Enhance
          {effectiveComponent === "mask" && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 650,
                padding: "2px 7px",
                borderRadius: 999,
                background: "rgba(245, 158, 11, 0.16)",
                border: "1px solid rgba(245, 158, 11, 0.45)",
                color: "#fbbf24",
              }}
            >
              Editing Mask
            </span>
          )}
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Color Studio dialog" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="segmented-mini" style={{ alignSelf: "flex-start" }}>
          <button type="button" disabled={committing} className={tab === "presets" ? "is-active" : ""} onClick={() => setTab("presets")}>
            Live Visual Presets
          </button>
          <button type="button" disabled={committing} className={tab === "wheels" ? "is-active" : ""} onClick={() => setTab("wheels")}>
            3-Way Color Wheels
          </button>
          <button type="button" disabled={committing} className={tab === "enhance" ? "is-active" : ""} onClick={() => setTab("enhance")}>
            Super-Res, Auto-Enhance &amp; Match Color
          </button>
        </div>

        {tab === "presets" && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10 }}>
            <button
              type="button"
              className="visual-preset-tile"
              disabled={disabled}
              onClick={() => void apply(() => onAutoEnhance())}
            >
              <div className="visual-preset-thumb">
                {thumbUrl ? (
                  <img src={thumbUrl} alt="" style={{ filter: "contrast(1.08) saturate(1.14) brightness(1.03)" }} />
                ) : (
                  <Sparkle size={22} />
                )}
              </div>
              <span>ML Auto-Enhance</span>
            </button>
            {VISUAL_LOOKS.map((look) => (
              <button
                key={look.id}
                type="button"
                className="visual-preset-tile"
                disabled={disabled}
                onClick={() => void apply((meta) => onApplyPresetLut(look.id, meta))}
              >
                <div className="visual-preset-thumb">
                  {thumbUrl ? <img src={thumbUrl} alt="" style={{ filter: look.cssFilter }} /> : <Palette size={20} />}
                </div>
                <span>{look.label}</span>
              </button>
            ))}
          </div>
        )}

        {tab === "wheels" && (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 16 }}>
              <WheelControl
                title="Shadows"
                value={wheels.shadows}
                trimLabel="Lift"
                trimVal={wheels.shadows.lift}
                onChange={(v) => setWheels((p) => ({ ...p, shadows: { ...p.shadows, ...v } }))}
                onTrimChange={(lift) => setWheels((p) => ({ ...p, shadows: { ...p.shadows, lift } }))}
              />
              <WheelControl
                title="Midtones"
                value={wheels.midtones}
                trimLabel="Gamma"
                trimVal={wheels.midtones.gamma}
                onChange={(v) => setWheels((p) => ({ ...p, midtones: { ...p.midtones, ...v } }))}
                onTrimChange={(gamma) => setWheels((p) => ({ ...p, midtones: { ...p.midtones, gamma } }))}
              />
              <WheelControl
                title="Highlights"
                value={wheels.highlights}
                trimLabel="Gain"
                trimVal={wheels.highlights.gain}
                onChange={(v) => setWheels((p) => ({ ...p, highlights: { ...p.highlights, ...v } }))}
                onTrimChange={(gain) => setWheels((p) => ({ ...p, highlights: { ...p.highlights, gain } }))}
              />
            </div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                <input type="checkbox" disabled={busy || committing} checked={asNewLayer} onChange={(e) => setAsNewLayer(e.target.checked)} />
                Commit as new non-destructive Color Grade layer
              </label>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() =>
                  setWheels({
                    shadows: { x: 0, y: 0, lift: 0 },
                    midtones: { x: 0, y: 0, gamma: 0 },
                    highlights: { x: 0, y: 0, gain: 0 },
                  })
                }
              >
                Reset Wheels
              </button>
            </div>
          </>
        )}

        {tab === "enhance" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {/* Local ML Super Resolution */}
            <div className="enhance-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong style={{ fontSize: 12.5, display: "flex", alignItems: "center", gap: 6 }}>
                  <ArrowsOut size={15} aria-hidden="true" /> Local Super Resolution (Metal GPU)
                </strong>
                <div className="segmented-mini">
                  <button type="button" className={srScale === 2 ? "is-active" : ""} onClick={() => setSrScale(2)}>2× Upscale</button>
                  <button type="button" className={srScale === 4 ? "is-active" : ""} onClick={() => setSrScale(4)}>4× Upscale</button>
                </div>
              </div>
              <div className="slider-field">
                <label><span>Smart Denoise</span><span className="tabular">{Math.round(srDenoise * 100)}%</span></label>
                <input type="range" min={0} max={1} step={0.05} value={srDenoise} onChange={(e) => setSrDenoise(Number(e.target.value))} />
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  disabled={disabled}
                  onClick={() => void apply(() => onSuperResolution(srScale, srDenoise))}
                >
                  Upscale Layer {srScale}× Now
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={disabled}
                  onClick={() => void apply(() => onAutoEnhance())}
                >
                  <MagicWand size={13} aria-hidden="true" /> Apple ML Auto-Enhance
                </button>
              </div>
            </div>

            {/* CIE L*a*b* Match Color from Reference Photo */}
            <div className="enhance-card">
              <strong style={{ fontSize: 12.5 }}>Match Color from Any Reference Photo (CIE L*a*b*)</strong>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={async () => {
                    const picked = await openFileDialog({
                      multiple: false,
                      title: "Choose Reference Image to Match Color From",
                      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "heic", "tiff", "tif"] }],
                    });
                    if (typeof picked === "string" && picked) setMatchPath(picked);
                  }}
                >
                  <FolderOpen size={13} aria-hidden="true" /> Choose Reference Photo…
                </button>
                {matchPath && <span className="truncate" style={{ fontSize: 11.5, color: "var(--accent-focus)", flex: 1 }}>{matchPath.split("/").pop()}</span>}
              </div>
              <div className="slider-field">
                <label><span>Color Transfer Strength</span><span className="tabular">{Math.round(matchStrength * 100)}%</span></label>
                <input type="range" min={0.1} max={1} step={0.05} value={matchStrength} onChange={(e) => setMatchStrength(Number(e.target.value))} />
              </div>
              <button
                type="button"
                className="btn btn-primary btn-xs"
                style={{ alignSelf: "flex-start" }}
                disabled={disabled || !matchPath}
                onClick={() => void apply(() => onMatchColor(matchPath, matchStrength))}
              >
                Transfer Color Mood to Layer
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="dialog-footer">
        {error && <span role="alert">{error}</span>}
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
        {tab === "wheels" && (
          <button type="button" className="btn btn-primary" disabled={disabled || !current?.source} onClick={() => void commitWheels()}>
            {busy || committing ? "Grading…" : "Apply Color Wheels"}
          </button>
        )}
      </div>
    </dialog>
  );
};
