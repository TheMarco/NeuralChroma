import React, { useEffect, useRef, useState } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { ArrowsClockwise, DownloadSimple, Eye, FolderOpen, Sliders, Sparkle, X } from "@phosphor-icons/react";
import {
  ImportedXmpPreset,
  LayerNode,
  exportXmpPreset,
  importAdobeGradients,
  importXmpPresets,
} from "../protocol";
import {
  StudioCommitMeta,
  float32ToRgba8,
  loadStudioSourceBuffer,
  processDevelopFloat32,
} from "../utils/studioPixelPipeline";

type DevelopTab = "basic" | "hsl" | "gradmap" | "hdr";
type HslBand = "red" | "orange" | "yellow" | "green" | "aqua" | "blue" | "purple" | "magenta";

const HSL_BANDS: Array<{ id: HslBand; label: string; centerHue: number; swatch: string }> = [
  { id: "red", label: "Red", centerHue: 0, swatch: "#ef4444" },
  { id: "orange", label: "Orange", centerHue: 30, swatch: "#f97316" },
  { id: "yellow", label: "Yellow", centerHue: 60, swatch: "#eab308" },
  { id: "green", label: "Green", centerHue: 120, swatch: "#22c55e" },
  { id: "aqua", label: "Aqua", centerHue: 180, swatch: "#06b6d4" },
  { id: "blue", label: "Blue", centerHue: 225, swatch: "#3b82f6" },
  { id: "purple", label: "Purple", centerHue: 275, swatch: "#a855f7" },
  { id: "magenta", label: "Magenta", centerHue: 320, swatch: "#ec4899" },
];

const GRAD_MAP_PRESETS = [
  { id: "none", name: "Off", shadow: "#0b0d14", mid: "#7c8599", high: "#f8fafc" },
  { id: "cyanotype", name: "Cyanotype", shadow: "#061830", mid: "#2b6cb0", high: "#f0f9ff" },
  { id: "cyber", name: "Cyber Neon", shadow: "#120428", mid: "#d946ef", high: "#38bdf8" },
  { id: "sepia", name: "Warm Archive", shadow: "#1c1209", mid: "#9a6b3e", high: "#fdf2df" },
  { id: "chrome", name: "Silver Chrome", shadow: "#090b10", mid: "#64748b", high: "#f8fafc" },
  { id: "sunset", name: "Editorial Coral", shadow: "#1f0c24", mid: "#f43f5e", high: "#fde68a" },
];

interface DevelopStudioDialogProps {
  open: boolean;
  workerSession: string;
  documentId: string | null;
  incarnation: number | null;
  layer: LayerNode | null;
  targetComponent?: "layer" | "mask";
  initialXmpPreset?: ImportedXmpPreset | null;
  busy: boolean;
  onClose: () => void;
  onCommit: (
    rgba: Uint8Array | Float32Array,
    w: number,
    h: number,
    asNewLayerName?: string,
    meta?: StudioCommitMeta
  ) => Promise<void>;
}

export const DevelopStudioDialog: React.FC<DevelopStudioDialogProps> = ({
  open,
  workerSession,
  documentId,
  incarnation,
  layer,
  targetComponent = "layer",
  initialXmpPreset,
  busy,
  onClose,
  onCommit,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const srcImageRef = useRef<{
    w: number;
    h: number;
    revision?: number;
    session?: string;
    component?: "layer" | "mask";
    rgba: Uint8ClampedArray;
    rgbaF32: Float32Array | null;
    previewW: number;
    previewH: number;
    previewRgba: Uint8ClampedArray;
    previewRgbaF32: Float32Array | null;
  } | null>(null);

  const [tab, setTab] = useState<DevelopTab>("basic");
  const [showBefore, setShowBefore] = useState(false);
  const [loading, setLoading] = useState(false);

  // Basic + Clarity + Dehaze
  const [exposure, setExposure] = useState(0);
  const [contrast, setContrast] = useState(0);
  const [dehaze, setDehaze] = useState(0);
  const [clarity, setClarity] = useState(0);
  const [vibrance, setVibrance] = useState(0);
  const [temp, setTemp] = useState(0);
  const [tint, setTint] = useState(0);

  // 8-Channel HSL
  const [activeBand, setActiveBand] = useState<HslBand>("red");
  const [hslAdj, setHslAdj] = useState<Record<HslBand, { h: number; s: number; l: number }>>(() => ({
    red: { h: 0, s: 0, l: 0 },
    orange: { h: 0, s: 0, l: 0 },
    yellow: { h: 0, s: 0, l: 0 },
    green: { h: 0, s: 0, l: 0 },
    aqua: { h: 0, s: 0, l: 0 },
    blue: { h: 0, s: 0, l: 0 },
    purple: { h: 0, s: 0, l: 0 },
    magenta: { h: 0, s: 0, l: 0 },
  }));

  // Split Toning + Gradient Map
  const [splitShadowHex, setSplitShadowHex] = useState("#1d4ed8");
  const [splitHighHex, setSplitHighHex] = useState("#f59e0b");
  const [splitStrength, setSplitStrength] = useState(0);
  const [gradMapEnabled, setGradMapEnabled] = useState(false);
  const [gradShadowHex, setGradShadowHex] = useState("#061830");
  const [gradMidHex, setGradMidHex] = useState("#2b6cb0");
  const [xmpLibrary, setXmpLibrary] = useState<ImportedXmpPreset[]>([]);
  const [xmpStatus, setXmpStatus] = useState<string | null>(null);

  const applyXmpPresetValues = (pr: ImportedXmpPreset) => {
    setExposure(Math.max(-2, Math.min(2, pr.exposure)));
    setContrast(Math.max(-0.7, Math.min(1, pr.contrast / 100)));
    setDehaze(Math.max(-0.5, Math.min(1, pr.dehaze / 100)));
    setClarity(Math.max(-0.5, Math.min(1, pr.clarity / 100)));
    setVibrance(Math.max(-1, Math.min(1, (pr.vibrance + pr.saturation * 0.6) / 100)));
    setTemp(Math.max(-1, Math.min(1, pr.temperature / 100)));
    setTint(Math.max(-1, Math.min(1, pr.tint / 100)));
    setHslAdj((prev) => {
      const next = { ...prev };
      for (const b of HSL_BANDS) {
        const src = pr.hsl?.[b.id];
        if (src) {
          next[b.id] = {
            h: Math.max(-60, Math.min(60, src.h * 0.6)),
            s: Math.max(-1, Math.min(1, src.s / 100)),
            l: Math.max(-1, Math.min(1, src.l / 100)),
          };
        }
      }
      return next;
    });
    if (pr.splitStrength > 0.01) {
      setSplitShadowHex(pr.splitShadowHex);
      setSplitHighHex(pr.splitHighHex);
      setSplitStrength(Math.max(0, Math.min(1, pr.splitStrength)));
    }
    setXmpStatus(`Applied Lightroom preset "${pr.name}" (${pr.matchedFields} fields)`);
  };

  useEffect(() => {
    if (open && initialXmpPreset) {
      setXmpLibrary((prev) =>
        prev.some((p) => p.name === initialXmpPreset.name) ? prev : [initialXmpPreset, ...prev]
      );
      applyXmpPresetValues(initialXmpPreset);
    }
  }, [open, initialXmpPreset]);

  const handleImportXmp = async (folder: boolean) => {
    try {
      const picked = await openDialog({
        directory: folder,
        multiple: false,
        ...(folder ? {} : { filters: [{ name: "Lightroom / ACR Preset (.xmp)", extensions: ["xmp"] }] }),
      });
      if (!picked || Array.isArray(picked)) return;
      const list = await importXmpPresets(picked);
      setXmpLibrary((prev) => [...list, ...prev]);
      if (list[0]) applyXmpPresetValues(list[0]);
    } catch (err) {
      setXmpStatus(String(err));
    }
  };

  const handleExportXmp = async () => {
    try {
      const dest = await saveDialog({
        defaultPath: "NeuralChroma-Look.xmp",
        filters: [{ name: "Lightroom / ACR Preset (.xmp)", extensions: ["xmp"] }],
      });
      if (!dest) return;
      const hslOut: Record<string, { h: number; s: number; l: number }> = {};
      for (const b of HSL_BANDS) {
        hslOut[b.id] = {
          h: Math.round(hslAdj[b.id].h / 0.6),
          s: Math.round(hslAdj[b.id].s * 100),
          l: Math.round(hslAdj[b.id].l * 100),
        };
      }
      const presetName = dest.split(/[/\\]/).pop()?.replace(/\.xmp$/i, "") || "NeuralChroma Look";
      await exportXmpPreset(dest, {
        name: presetName,
        exposure,
        contrast: Math.round(contrast * 100),
        highlights: 0,
        shadows: 0,
        whites: 0,
        blacks: 0,
        clarity: Math.round(clarity * 100),
        dehaze: Math.round(dehaze * 100),
        vibrance: Math.round(vibrance * 100),
        saturation: 0,
        temperature: Math.round(temp * 100),
        tint: Math.round(tint * 100),
        hsl: hslOut,
        splitShadowHex,
        splitHighHex,
        splitStrength,
        toneCurve: [],
        matchedFields: 10,
      });
      setXmpStatus(`Exported Lightroom .xmp preset "${presetName}"`);
    } catch (err) {
      setXmpStatus(String(err));
    }
  };

  const handleImportGrdMap = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        filters: [{ name: "Photoshop Gradients (.grd)", extensions: ["grd"] }],
      });
      if (!picked || Array.isArray(picked)) return;
      const grads = await importAdobeGradients(picked);
      const first = grads[0];
      if (first && first.stops.length >= 2) {
        const midIdx = Math.floor(first.stops.length / 2);
        setGradMapEnabled(true);
        setGradShadowHex(first.stops[0].hex);
        setGradMidHex(first.stops[midIdx].hex);
        setGradHighHex(first.stops[first.stops.length - 1].hex);
        setXmpStatus(`Loaded Photoshop .grd gradient "${first.name}" into Gradient Map`);
      }
    } catch (err) {
      setXmpStatus(String(err));
    }
  };
  const [gradHighHex, setGradHighHex] = useState("#f0f9ff");
  const [gradMix, setGradMix] = useState(0.85);

  // HDR Tone Mapping
  const [toneMode, setToneMode] = useState<"none" | "aces" | "reinhard" | "drago">("none");
  const [hdrGain, setHdrGain] = useState(1.25);
  const [hdrComp, setHdrComp] = useState(0.45);

  const resetAll = () => {
    setExposure(0);
    setContrast(0);
    setDehaze(0);
    setClarity(0);
    setVibrance(0);
    setTemp(0);
    setTint(0);
    setSplitStrength(0);
    setGradMapEnabled(false);
    setToneMode("none");
    setHdrGain(1.25);
    setHdrComp(0.45);
    setHslAdj({
      red: { h: 0, s: 0, l: 0 },
      orange: { h: 0, s: 0, l: 0 },
      yellow: { h: 0, s: 0, l: 0 },
      green: { h: 0, s: 0, l: 0 },
      aqua: { h: 0, s: 0, l: 0 },
      blue: { h: 0, s: 0, l: 0 },
      purple: { h: 0, s: 0, l: 0 },
      magenta: { h: 0, s: 0, l: 0 },
    });
  };

  useEffect(() => {
    if (!showBefore) return;
    const end = () => setShowBefore(false);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", end);
    };
  }, [showBefore]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (!open) {
      if (dlg.open) dlg.close();
      return;
    }
    if (!dlg.open) {
      if (!initialXmpPreset) resetAll();
      setShowBefore(false);
      dlg.showModal();
    }
    if (!documentId || incarnation === null || !layer) return;

    let alive = true;
    srcImageRef.current = null;
    setLoading(true);
    void loadStudioSourceBuffer(documentId, incarnation, workerSession, layer.id, 520, targetComponent)
      .then((buf) => {
        if (!alive) return;
        srcImageRef.current = {
          w: buf.w,
          h: buf.h,
          revision: buf.revision,
          session: buf.session,
          component: buf.component ?? targetComponent,
          rgba: buf.rgba8,
          rgbaF32: buf.rgbaF32,
          previewW: buf.pw,
          previewH: buf.ph,
          previewRgba: buf.previewRgba,
          previewRgbaF32: buf.previewRgbaF32,
        };
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, workerSession, documentId, incarnation, layer?.id, targetComponent]);

  // Unified single-source-of-truth Develop pipeline: preview and commit execute the exact
  // same float32 math (processDevelopFloat32), using unclipped HDR float32 preview input
  // whenever available so HDR highlights (e.g. RGB 2.0 at -2 EV) match the Float32 commit!
  const processBuffer = (
    src: Uint8ClampedArray,
    w: number,
    h: number,
    srcF32?: Float32Array | null
  ): Uint8ClampedArray => {
    let f32: Float32Array;
    if (srcF32) {
      f32 = srcF32;
    } else {
      f32 = new Float32Array(src.length);
      for (let i = 0; i < src.length; i++) {
        f32[i] = src[i] / 255;
      }
    }
    const graded = processDevelopFloat32(f32, w, h, {
      exposure,
      contrast,
      dehaze,
      clarity,
      vibrance,
      temp,
      tint,
      hslBands: HSL_BANDS,
      hslAdj,
      splitShadowHex,
      splitHighHex,
      splitStrength,
      gradMapEnabled,
      gradShadowHex,
      gradMidHex,
      gradHighHex,
      gradMix,
      toneMode,
      hdrGain,
      hdrComp,
    });
    return float32ToRgba8(graded);
  };

  useEffect(() => {
    const src = srcImageRef.current;
    const c = canvasRef.current;
    if (!open || !src || !c) return;
    c.width = src.previewW;
    c.height = src.previewH;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const px = showBefore
      ? src.previewRgba
      : processBuffer(src.previewRgba, src.previewW, src.previewH, src.previewRgbaF32);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(px), src.previewW, src.previewH), 0, 0);
  }, [
    open,
    loading,
    showBefore,
    exposure,
    contrast,
    dehaze,
    clarity,
    vibrance,
    temp,
    tint,
    hslAdj,
    splitShadowHex,
    splitHighHex,
    splitStrength,
    gradMapEnabled,
    gradShadowHex,
    gradMidHex,
    gradHighHex,
    gradMix,
    toneMode,
    hdrGain,
    hdrComp,
  ]);

  if (!open) return null;

  const handleCommit = async (asNewLayer: boolean) => {
    let src = srcImageRef.current;
    if (!src) return;
    // "Commit as New Layer" always grades the photo layer rather than creating a gray copy of the mask.
    if (asNewLayer && (src.component ?? targetComponent) === "mask") {
      if (!documentId || incarnation === null || !layer) return;
      const layerBuf = await loadStudioSourceBuffer(documentId, incarnation, workerSession, layer.id, 520, "layer");
      src = {
        w: layerBuf.w,
        h: layerBuf.h,
        revision: layerBuf.revision,
        session: layerBuf.session,
        component: "layer",
        rgba: layerBuf.rgba8,
        rgbaF32: layerBuf.rgbaF32,
        previewW: layerBuf.pw,
        previewH: layerBuf.ph,
        previewRgba: layerBuf.previewRgba,
        previewRgbaF32: layerBuf.previewRgbaF32,
      };
    }
    const commitMeta: StudioCommitMeta = {
      expectedSession: src.session,
      baseRevision: src.revision,
      component: asNewLayer ? "layer" : (src.component ?? targetComponent),
    };
    if (src.rgbaF32) {
      const finalF32 = processDevelopFloat32(src.rgbaF32, src.w, src.h, {
        exposure,
        contrast,
        dehaze,
        clarity,
        vibrance,
        temp,
        tint,
        hslBands: HSL_BANDS,
        hslAdj,
        splitShadowHex,
        splitHighHex,
        splitStrength,
        gradMapEnabled,
        gradShadowHex,
        gradMidHex,
        gradHighHex,
        gradMix,
        toneMode,
        hdrGain,
        hdrComp,
      });
      await onCommit(finalF32, src.w, src.h, asNewLayer ? "Develop Grade" : undefined, commitMeta);
      onClose();
      return;
    }
    const finalBuf = processBuffer(src.rgba, src.w, src.h);
    await onCommit(
      new Uint8Array(finalBuf.buffer),
      src.w,
      src.h,
      asNewLayer ? "Develop Grade" : undefined,
      commitMeta
    );
    onClose();
  };

  const curBand = hslAdj[activeBand];

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 860, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="develop-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="develop-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Sliders size={17} weight="duotone" aria-hidden="true" />
          Camera RAW &amp; Develop Studio · 8-Channel HSL, Gradient Map &amp; HDR Tone Map
          {targetComponent === "mask" && (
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
        <button type="button" className="icon-btn" aria-label="Close Develop Studio" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "grid", gridTemplateColumns: "1.15fr 1fr", gap: 14 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ position: "relative", borderRadius: 10, overflow: "hidden", background: "#090b10", border: "1px solid var(--border-subtle)", minHeight: 320, display: "flex", alignItems: "center", justifyContent: "center" }}>
            {loading ? (
              <span style={{ fontSize: 12, color: "var(--ink-secondary)" }}>Loading layer pixels…</span>
            ) : (
              <canvas ref={canvasRef} style={{ maxWidth: "100%", maxHeight: 370, objectFit: "contain" }} />
            )}
            <button
              type="button"
              className={`btn btn-xs ${showBefore ? "btn-primary" : "btn-secondary"}`}
              style={{ position: "absolute", bottom: 8, right: 8 }}
              onPointerDown={() => setShowBefore(true)}
              onPointerUp={() => setShowBefore(false)}
              onPointerCancel={() => setShowBefore(false)}
              title="Hold to compare original image"
            >
              <Eye size={12} aria-hidden="true" /> {showBefore ? "Showing Original" : "Hold to Compare"}
            </button>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
              Non-destructive full-res grade · works on RAW, HDR, 16-bit &amp; 8-bit layers
            </span>
            <button type="button" className="btn btn-secondary btn-xs" onClick={resetAll}>
              <ArrowsClockwise size={12} aria-hidden="true" /> Reset All
            </button>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {/* Lightroom .xmp Preset Bar */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: "7px 9px", borderRadius: 8, background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span style={{ fontSize: 11, fontWeight: 650, color: "var(--ink-secondary)" }}>Lightroom / ACR .xmp Presets</span>
              <div style={{ display: "flex", gap: 4 }}>
                <button type="button" className="btn btn-secondary btn-xs" onClick={() => void handleImportXmp(false)}>
                  <FolderOpen size={11} /> Import .xmp
                </button>
                <button type="button" className="btn btn-secondary btn-xs" onClick={() => void handleImportXmp(true)}>
                  Folder…
                </button>
                <button type="button" className="btn btn-secondary btn-xs" onClick={() => void handleExportXmp()}>
                  <DownloadSimple size={11} /> Export .xmp
                </button>
              </div>
            </div>
            {xmpLibrary.length > 0 && (
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                {xmpLibrary.slice(0, 12).map((pr, idx) => (
                  <button
                    key={`${pr.name}-${idx}`}
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => applyXmpPresetValues(pr)}
                  >
                    {pr.name}
                  </button>
                ))}
              </div>
            )}
            {xmpStatus && <div style={{ fontSize: 10.5, color: "var(--accent-blue)" }}>{xmpStatus}</div>}
          </div>

          <div className="agent-tab-bar" role="tablist" aria-label="Develop panels" style={{ flexWrap: "nowrap" }}>
            {[
              { id: "basic", label: "Basic" },
              { id: "hsl", label: "8-Ch HSL" },
              { id: "gradmap", label: "Split / Grad" },
              { id: "hdr", label: "HDR Tone" },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`agent-tab-btn ${tab === t.id ? "is-active" : ""}`}
                onClick={() => setTab(t.id as DevelopTab)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === "basic" && (
            <div className="enhance-card" style={{ gap: 8 }}>
              {[
                { label: "Exposure (EV)", val: exposure, set: setExposure, min: -2, max: 2, step: 0.05 },
                { label: "Contrast", val: contrast, set: setContrast, min: -0.7, max: 1.0, step: 0.02 },
                { label: "Dehaze (Atmospheric)", val: dehaze, set: setDehaze, min: -0.5, max: 1.0, step: 0.02 },
                { label: "Clarity (Midtone Punch)", val: clarity, set: setClarity, min: -0.5, max: 1.0, step: 0.02 },
                { label: "Vibrance", val: vibrance, set: setVibrance, min: -1, max: 1, step: 0.02 },
                { label: "Temperature (Warm / Cool)", val: temp, set: setTemp, min: -1, max: 1, step: 0.02 },
                { label: "Tint (Green / Magenta)", val: tint, set: setTint, min: -1, max: 1, step: 0.02 },
              ].map((row) => (
                <label key={row.label} style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>{row.label}</span>
                    <strong className="tabular">{row.val > 0 ? `+${row.val.toFixed(2)}` : row.val.toFixed(2)}</strong>
                  </div>
                  <input type="range" min={row.min} max={row.max} step={row.step} value={row.val} onChange={(e) => row.set(Number(e.target.value))} />
                </label>
              ))}
            </div>
          )}

          {tab === "hsl" && (
            <div className="enhance-card" style={{ gap: 10 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 5 }}>
                {HSL_BANDS.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    className={`btn btn-xs ${activeBand === b.id ? "btn-primary" : "btn-secondary"}`}
                    onClick={() => setActiveBand(b.id)}
                    style={{ display: "flex", alignItems: "center", gap: 5, justifyContent: "center" }}
                  >
                    <span style={{ width: 8, height: 8, borderRadius: "50%", background: b.swatch }} />
                    {b.label}
                  </button>
                ))}
              </div>
              <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Hue Shift ({activeBand})</span>
                  <strong>{curBand.h > 0 ? `+${curBand.h}°` : `${curBand.h}°`}</strong>
                </div>
                <input
                  type="range"
                  min={-45}
                  max={45}
                  step={1}
                  value={curBand.h}
                  onChange={(e) => setHslAdj((p) => ({ ...p, [activeBand]: { ...p[activeBand], h: Number(e.target.value) } }))}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Saturation ({activeBand})</span>
                  <strong>{Math.round(curBand.s * 100)}%</strong>
                </div>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.02}
                  value={curBand.s}
                  onChange={(e) => setHslAdj((p) => ({ ...p, [activeBand]: { ...p[activeBand], s: Number(e.target.value) } }))}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Luminance ({activeBand})</span>
                  <strong>{Math.round(curBand.l * 100)}%</strong>
                </div>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.02}
                  value={curBand.l}
                  onChange={(e) => setHslAdj((p) => ({ ...p, [activeBand]: { ...p[activeBand], l: Number(e.target.value) } }))}
                />
              </label>
            </div>
          )}

          {tab === "gradmap" && (
            <div className="enhance-card" style={{ gap: 10 }}>
              <div style={{ fontSize: 11, fontWeight: 650, color: "var(--ink-secondary)", textTransform: "uppercase" }}>
                Split Toning (Shadows / Highlights)
              </div>
              <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5 }}>
                  Shadows <input type="color" value={splitShadowHex} onChange={(e) => setSplitShadowHex(e.target.value)} />
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5 }}>
                  Highlights <input type="color" value={splitHighHex} onChange={(e) => setSplitHighHex(e.target.value)} />
                </label>
              </div>
              <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                <span>Split Tone Strength: {Math.round(splitStrength * 100)}%</span>
                <input type="range" min={0} max={1} step={0.02} value={splitStrength} onChange={(e) => setSplitStrength(Number(e.target.value))} />
              </label>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
                <div style={{ fontSize: 11, fontWeight: 650, color: "var(--ink-secondary)", textTransform: "uppercase" }}>
                  Gradient Map (Duotone / Poster Look)
                </div>
                <button type="button" className="btn btn-secondary btn-xs" onClick={() => void handleImportGrdMap()}>
                  Import .grd…
                </button>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                {GRAD_MAP_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`btn btn-xs ${(!gradMapEnabled && p.id === "none") || (gradMapEnabled && gradShadowHex === p.shadow && gradHighHex === p.high) ? "btn-primary" : "btn-secondary"}`}
                    onClick={() => {
                      if (p.id === "none") {
                        setGradMapEnabled(false);
                      } else {
                        setGradMapEnabled(true);
                        setGradShadowHex(p.shadow);
                        setGradMidHex(p.mid);
                        setGradHighHex(p.high);
                      }
                    }}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
              {gradMapEnabled && (
                <>
                  <div style={{ display: "flex", gap: 10, fontSize: 11 }}>
                    <label>Dark <input type="color" value={gradShadowHex} onChange={(e) => setGradShadowHex(e.target.value)} /></label>
                    <label>Mid <input type="color" value={gradMidHex} onChange={(e) => setGradMidHex(e.target.value)} /></label>
                    <label>Light <input type="color" value={gradHighHex} onChange={(e) => setGradHighHex(e.target.value)} /></label>
                  </div>
                  <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                    <span>Gradient Map Opacity: {Math.round(gradMix * 100)}%</span>
                    <input type="range" min={0} max={1} step={0.02} value={gradMix} onChange={(e) => setGradMix(Number(e.target.value))} />
                  </label>
                </>
              )}
            </div>
          )}

          {tab === "hdr" && (
            <div className="enhance-card" style={{ gap: 10 }}>
              <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                Filmic &amp; Logarithmic HDR Tone Mapping compresses wide dynamic range into lush cinema highlights without harsh clipping.
              </div>
              <div className="segmented-control" role="radiogroup" aria-label="HDR tone mapper">
                {(["none", "aces", "reinhard", "drago"] as const).map((m) => (
                  <button key={m} type="button" className={toneMode === m ? "is-active" : ""} onClick={() => setToneMode(m)}>
                    {m === "none" ? "Off" : m === "aces" ? "ACES Filmic" : m === "reinhard" ? "Reinhard" : "Drago Log"}
                  </button>
                ))}
              </div>
              <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                <span>HDR Pre-Gain: {hdrGain.toFixed(2)}×</span>
                <input type="range" min={0.4} max={3.0} step={0.05} value={hdrGain} onChange={(e) => setHdrGain(Number(e.target.value))} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                <span>Highlight Compression: {Math.round(hdrComp * 100)}%</span>
                <input type="range" min={0.1} max={1.0} step={0.02} value={hdrComp} onChange={(e) => setHdrComp(Number(e.target.value))} />
              </label>
            </div>
          )}
        </div>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-secondary" disabled={busy || loading} onClick={() => void handleCommit(false)}>
          {targetComponent === "mask" ? "Apply to Mask" : "Apply to Layer"}
        </button>
        <button type="button" className="btn btn-primary" disabled={busy || loading} onClick={() => void handleCommit(true)}>
          <Sparkle size={14} weight="fill" aria-hidden="true" /> Commit as New Layer
        </button>
      </div>
    </dialog>
  );
};
