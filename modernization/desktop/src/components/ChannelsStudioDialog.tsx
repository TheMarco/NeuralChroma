import React, { useEffect, useRef, useState } from "react";
import { Aperture, Eye, Sparkle, Stack, X } from "@phosphor-icons/react";
import { LayerNode } from "../protocol";
import {
  StudioCommitMeta,
  extractChannelPlateFloat32,
  loadStudioSourceBuffer,
  processBlendIfFloat32,
} from "../utils/studioPixelPipeline";

type ChannelView = "composite" | "r" | "g" | "b" | "a" | "c" | "m" | "y" | "k" | "tac" | "gamut";

interface ChannelsStudioDialogProps {
  open: boolean;
  initialTab?: "channels" | "blendif";
  workerSession: string;
  documentId: string | null;
  documentRevision?: number;
  incarnation: number | null;
  layer: LayerNode | null;
  targetComponent?: "layer" | "mask";
  busy: boolean;
  onClose: () => void;
  onApplyRgbaToLayer: (
    rgba: Uint8Array | Float32Array,
    w: number,
    h: number,
    asNewLayerName?: string,
    meta?: StudioCommitMeta
  ) => Promise<void>;
}

export const ChannelsStudioDialog: React.FC<ChannelsStudioDialogProps> = ({
  open,
  initialTab = "channels",
  workerSession,
  documentId,
  documentRevision,
  incarnation,
  layer,
  targetComponent = "layer",
  busy,
  onClose,
  onApplyRgbaToLayer,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const srcRef = useRef<{
    w: number;
    h: number;
    revision?: number;
    session?: string;
    component?: "layer" | "mask";
    rgba: Uint8ClampedArray;
    rgbaF32: Float32Array | null;
    pw: number;
    ph: number;
    prgba: Uint8ClampedArray;
  } | null>(null);

  const [tab, setTab] = useState<"channels" | "blendif">(initialTab);
  const [channel, setChannel] = useState<ChannelView>("tac");
  const [tacLimit, setTacLimit] = useState(300);
  const [stats, setStats] = useState<{ maxTac: number; overTacPct: number; outGamutPct: number }>({
    maxTac: 0,
    overTacPct: 0,
    outGamutPct: 0,
  });

  // Photoshop-style Blend-If Luminosity Sliders (with split feather handles!)
  const [blackLo, setBlackLo] = useState(0);
  const [blackHi, setBlackHi] = useState(0);
  const [whiteLo, setWhiteLo] = useState(255);
  const [whiteHi, setWhiteHi] = useState(255);
  const [loading, setLoading] = useState(false);

  // Channel inspection & plate extraction always operate on the photo layer;
  // Blend-If in-place edits target the active mask when selected.
  const effectiveComponent: "layer" | "mask" = tab === "blendif" && targetComponent === "mask" ? "mask" : "layer";

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (!open) {
      if (dlg.open) dlg.close();
      return;
    }
    setTab(initialTab);
    if (!dlg.open) dlg.showModal();
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || !documentId || incarnation === null || !layer) return;
    let alive = true;
    srcRef.current = null;
    setLoading(true);
    void loadStudioSourceBuffer(documentId, incarnation, workerSession, layer.id, 520, effectiveComponent)
      .then((buf) => {
        if (!alive) return;
        srcRef.current = {
          w: buf.w,
          h: buf.h,
          revision: buf.revision,
          session: buf.session,
          component: buf.component ?? effectiveComponent,
          rgba: buf.rgba8,
          rgbaF32: buf.rgbaF32,
          pw: buf.pw,
          ph: buf.ph,
          prgba: buf.previewRgba,
        };
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, workerSession, documentId, documentRevision, incarnation, layer?.id, effectiveComponent]);

  const computeBlendIfRgba = (src: Uint8ClampedArray): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(src.length);
    for (let i = 0; i < src.length; i += 4) {
      const r = src[i];
      const g = src[i + 1];
      const b = src[i + 2];
      const a = src[i + 3];
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      let wt = 1.0;
      if (blackHi > 0 || blackLo > 0) {
        if (lum <= blackLo) wt = 0;
        else if (lum < blackHi) wt *= (lum - blackLo) / Math.max(1, blackHi - blackLo);
      }
      if (whiteLo < 255 || whiteHi < 255) {
        if (lum >= whiteHi) wt = 0;
        else if (lum > whiteLo) wt *= (whiteHi - lum) / Math.max(1, whiteHi - whiteLo);
      }
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = Math.round(a * wt);
    }
    return out;
  };

  useEffect(() => {
    const src = srcRef.current;
    const c = canvasRef.current;
    if (!open || !src || !c) return;
    c.width = src.pw;
    c.height = src.ph;
    const ctx = c.getContext("2d");
    if (!ctx) return;

    if (tab === "blendif") {
      // Draw subtle checkerboard behind Blend-If transparency preview
      for (let y = 0; y < src.ph; y += 12) {
        for (let x = 0; x < src.pw; x += 12) {
          ctx.fillStyle = ((x / 12 + y / 12) & 1) === 0 ? "#242834" : "#181b24";
          ctx.fillRect(x, y, 12, 12);
        }
      }
      const blended = computeBlendIfRgba(src.prgba);
      const tmp = document.createElement("canvas");
      tmp.width = src.pw;
      tmp.height = src.ph;
      tmp.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(blended), src.pw, src.ph), 0, 0);
      ctx.drawImage(tmp, 0, 0);
      return;
    }

    const out = new Uint8ClampedArray(src.prgba.length);
    let maxTac = 0;
    let overTac = 0;
    let outGamut = 0;
    const total = src.pw * src.ph;

    for (let i = 0; i < total; i++) {
      const o = i * 4;
      const r = src.prgba[o] / 255;
      const g = src.prgba[o + 1] / 255;
      const b = src.prgba[o + 2] / 255;
      const a = src.prgba[o + 3];
      const k = 1 - Math.max(r, g, b);
      const inv = k >= 0.999 ? 0 : 1 / (1 - k);
      const cVal = (1 - r - k) * inv;
      const mVal = (1 - g - k) * inv;
      const yVal = (1 - b - k) * inv;
      const tac = (cVal + mVal + yVal + k) * 100;
      if (tac > maxTac) maxTac = tac;
      if (tac > tacLimit) overTac += 1;
      // Approximate vibrant neon RGB outside printable CMYK gamut (high saturation electric blues/greens/magentas)
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      const isNeonOut = sat > 0.76 && maxC > 0.68 && (g > 0.72 || b > 0.76);
      if (isNeonOut) outGamut += 1;

      if (channel === "composite") {
        out[o] = src.prgba[o];
        out[o + 1] = src.prgba[o + 1];
        out[o + 2] = src.prgba[o + 2];
        out[o + 3] = a;
      } else if (channel === "tac") {
        if (tac > tacLimit) {
          out[o] = 244;
          out[o + 1] = 45;
          out[o + 2] = 68;
          out[o + 3] = 255;
        } else {
          const v = Math.round((tac / 400) * 230);
          out[o] = v;
          out[o + 1] = v;
          out[o + 2] = v;
          out[o + 3] = 255;
        }
      } else if (channel === "gamut") {
        if (isNeonOut) {
          out[o] = 255;
          out[o + 1] = 0;
          out[o + 2] = 212;
          out[o + 3] = 255;
        } else {
          out[o] = Math.round(src.prgba[o] * 0.45);
          out[o + 1] = Math.round(src.prgba[o + 1] * 0.45);
          out[o + 2] = Math.round(src.prgba[o + 2] * 0.45);
          out[o + 3] = 255;
        }
      } else {
        const v =
          channel === "r"
            ? src.prgba[o]
            : channel === "g"
            ? src.prgba[o + 1]
            : channel === "b"
            ? src.prgba[o + 2]
            : channel === "a"
            ? a
            : channel === "c"
            ? Math.round((1 - cVal) * 255)
            : channel === "m"
            ? Math.round((1 - mVal) * 255)
            : channel === "y"
            ? Math.round((1 - yVal) * 255)
            : Math.round((1 - k) * 255);
        out[o] = v;
        out[o + 1] = v;
        out[o + 2] = v;
        out[o + 3] = 255;
      }
    }
    ctx.putImageData(new ImageData(out, src.pw, src.ph), 0, 0);
    setStats({
      maxTac: Math.round(maxTac),
      overTacPct: total > 0 ? Math.round((overTac / total) * 1000) / 10 : 0,
      outGamutPct: total > 0 ? Math.round((outGamut / total) * 1000) / 10 : 0,
    });
  }, [open, loading, tab, channel, tacLimit, blackLo, blackHi, whiteLo, whiteHi]);

  if (!open) return null;

  const handleApplyBlendIf = async () => {
    const src = srcRef.current;
    if (!src) return;
    const commitMeta: StudioCommitMeta = {
      expectedSession: src.session,
      baseRevision: src.revision,
      component: src.component ?? targetComponent,
    };
    if (src.rgbaF32) {
      const fullF32 = processBlendIfFloat32(src.rgbaF32, blackLo, blackHi, whiteLo, whiteHi);
      await onApplyRgbaToLayer(fullF32, src.w, src.h, undefined, commitMeta);
      onClose();
      return;
    }
    const full = computeBlendIfRgba(src.rgba);
    await onApplyRgbaToLayer(new Uint8Array(full.buffer), src.w, src.h, undefined, commitMeta);
    onClose();
  };

  const handleExtractChannelLayer = async () => {
    let src = srcRef.current;
    if (!src) return;
    if (src.component === "mask") {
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
        pw: layerBuf.pw,
        ph: layerBuf.ph,
        prgba: layerBuf.previewRgba,
      };
    }
    const commitMeta: StudioCommitMeta = {
      expectedSession: src.session,
      baseRevision: src.revision,
      component: "layer",
    };
    if (src.rgbaF32) {
      const outF32 = extractChannelPlateFloat32(src.rgbaF32, channel);
      await onApplyRgbaToLayer(outF32, src.w, src.h, `Plate · ${channel.toUpperCase()}`, commitMeta);
      onClose();
      return;
    }
    const out = new Uint8Array(src.w * src.h * 4);
    for (let i = 0; i < src.w * src.h; i++) {
      const o = i * 4;
      const r = src.rgba[o] / 255;
      const g = src.rgba[o + 1] / 255;
      const b = src.rgba[o + 2] / 255;
      const k = 1 - Math.max(r, g, b);
      const inv = k >= 0.999 ? 0 : 1 / (1 - k);
      const v =
        channel === "r"
          ? src.rgba[o]
          : channel === "g"
          ? src.rgba[o + 1]
          : channel === "b"
          ? src.rgba[o + 2]
          : channel === "a"
          ? src.rgba[o + 3]
          : channel === "c"
          ? Math.round((1 - (1 - r - k) * inv) * 255)
          : channel === "m"
          ? Math.round((1 - (1 - g - k) * inv) * 255)
          : channel === "y"
          ? Math.round((1 - (1 - b - k) * inv) * 255)
          : Math.round((1 - k) * 255);
      out[o] = v;
      out[o + 1] = v;
      out[o + 2] = v;
      out[o + 3] = 255;
    }
    await onApplyRgbaToLayer(out, src.w, src.h, `Plate · ${channel.toUpperCase()}`, commitMeta);
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 820, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="channels-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="channels-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Aperture size={17} weight="duotone" aria-hidden="true" />
          Channels, CMYK Prepress &amp; Blend-If Luminosity Studio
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
        <button type="button" className="icon-btn" aria-label="Close Channels & Blend-If Studio" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "grid", gridTemplateColumns: "1.15fr 1fr", gap: 14 }}>
        <div style={{ borderRadius: 10, overflow: "hidden", background: "#090b10", border: "1px solid var(--border-subtle)", minHeight: 320, display: "flex", alignItems: "center", justifyContent: "center" }}>
          {loading ? (
            <span style={{ fontSize: 12, color: "var(--ink-secondary)" }}>Inspecting channels…</span>
          ) : (
            <canvas ref={canvasRef} style={{ maxWidth: "100%", maxHeight: 360, objectFit: "contain" }} />
          )}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="agent-tab-bar" role="tablist" aria-label="Channels and Blend-If tabs">
            <button type="button" role="tab" aria-selected={tab === "channels"} className={`agent-tab-btn ${tab === "channels" ? "is-active" : ""}`} onClick={() => setTab("channels")}>
              <Eye size={13} aria-hidden="true" /> Channels &amp; CMYK Ink
            </button>
            <button type="button" role="tab" aria-selected={tab === "blendif"} className={`agent-tab-btn ${tab === "blendif" ? "is-active" : ""}`} onClick={() => setTab("blendif")}>
              <Stack size={13} aria-hidden="true" /> Blend-If Sliders
            </button>
          </div>

          {tab === "channels" ? (
            <div className="enhance-card" style={{ gap: 10 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 5 }}>
                {(
                  [
                    ["composite", "RGB Full"],
                    ["tac", "Ink TAC %"],
                    ["gamut", "CMYK Gamut"],
                    ["c", "Cyan (C)"],
                    ["m", "Magenta (M)"],
                    ["y", "Yellow (Y)"],
                    ["k", "Black (K)"],
                    ["r", "Red (R)"],
                    ["g", "Green (G)"],
                    ["b", "Blue (B)"],
                    ["a", "Alpha (A)"],
                  ] as const
                ).map(([id, lbl]) => (
                  <button
                    key={id}
                    type="button"
                    className={`btn btn-xs ${channel === id ? "btn-primary" : "btn-secondary"}`}
                    onClick={() => setChannel(id)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              {channel === "tac" && (
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                  <span>Press Total Ink Limit Alert: <strong>{tacLimit}%</strong> (red = exceeds limit)</span>
                  <input type="range" min={240} max={360} step={10} value={tacLimit} onChange={(e) => setTacLimit(Number(e.target.value))} />
                </label>
              )}
              <div className="agent-stats-row" style={{ flexDirection: "column", gap: 4 }}>
                <div><strong>Peak Ink Coverage (TAC):</strong> {stats.maxTac}%</div>
                <div><strong>Pixels Over {tacLimit}% Ink Limit:</strong> {stats.overTacPct}%</div>
                <div><strong>Out-of-CMYK-Gamut Neon Pixels:</strong> {stats.outGamutPct}%</div>
              </div>
            </div>
          ) : (
            <div className="enhance-card" style={{ gap: 10 }}>
              <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                Photoshop-style <strong>Blend-If</strong>: knock out dark shadows or bright skies smoothly with split feather handles — zero manual masking required.
              </div>
              <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                <span>Knock Out Shadows Below: <strong>{blackLo}</strong></span>
                <input type="range" min={0} max={240} value={blackLo} onChange={(e) => { const v = Number(e.target.value); setBlackLo(v); if (v > blackHi) setBlackHi(v); }} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                <span>Shadow Feather Split To: <strong>{blackHi}</strong></span>
                <input type="range" min={0} max={250} value={blackHi} onChange={(e) => { const v = Number(e.target.value); setBlackHi(v); if (v < blackLo) setBlackLo(v); }} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                <span>Highlight Feather Split From: <strong>{whiteLo}</strong></span>
                <input type="range" min={5} max={255} value={whiteLo} onChange={(e) => { const v = Number(e.target.value); setWhiteLo(v); if (v > whiteHi) setWhiteHi(v); }} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11.5 }}>
                <span>Knock Out Highlights Above: <strong>{whiteHi}</strong></span>
                <input type="range" min={10} max={255} value={whiteHi} onChange={(e) => { const v = Number(e.target.value); setWhiteHi(v); if (v < whiteLo) setWhiteLo(v); }} />
              </label>
            </div>
          )}
        </div>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>
        {tab === "channels" ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || loading || channel === "composite" || channel === "tac" || channel === "gamut"}
            onClick={() => void handleExtractChannelLayer()}
          >
            <Sparkle size={14} weight="fill" aria-hidden="true" /> Extract {channel.toUpperCase()} Plate as Layer
          </button>
        ) : (
          <button type="button" className="btn btn-primary" disabled={busy || loading} onClick={() => void handleApplyBlendIf()}>
            <Sparkle size={14} weight="fill" aria-hidden="true" />{" "}
            {effectiveComponent === "mask" ? "Apply Blend-If to Mask" : "Apply Blend-If to Active Layer"}
          </button>
        )}
      </div>
    </dialog>
  );
};
