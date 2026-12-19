import React, { useEffect, useRef, useState } from "react";
import { DownloadSimple, FilmSlate, Pause, Play, Sparkle, X } from "@phosphor-icons/react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { DocumentSnapshot, LayerNode, exportAnimatedGif, flattenLayers, layerExportPngBytes } from "../protocol";

type AnimMode = "motion" | "frames";
type MotionPreset = "ken-burns" | "parallax-pan" | "cinematic-zoom" | "orbital-spin" | "pulse-fade";

interface AnimationStudioDialogProps {
  open: boolean;
  doc: DocumentSnapshot | null;
  activeLayer: LayerNode | null;
  onClose: () => void;
}

// Keep partially decoded frames owned by the effect until the entire set is ready.
export function loadAnimationFrames(
  loadGenRef: { current: number }, frames: { current: ImageBitmap[] },
  loads: Array<() => Promise<ImageBitmap>>, ready: () => void
) {
  const generation = ++loadGenRef.current;
  const decoding = new Set<ImageBitmap>();
  void Promise.all(loads.map(async (load) => {
    try {
      const bitmap = await load();
      if (generation !== loadGenRef.current) {
        bitmap.close();
        return null;
      }
      decoding.add(bitmap);
      return bitmap;
    } catch {
      return null;
    }
  })).then((results) => {
    if (generation !== loadGenRef.current) return;
    frames.current.forEach((bitmap) => bitmap.close());
    frames.current = results.filter((bitmap): bitmap is ImageBitmap => bitmap !== null);
    decoding.clear();
    ready();
  });
  return () => {
    decoding.forEach((bitmap) => bitmap.close());
    decoding.clear();
    if (generation !== loadGenRef.current) return;
    ++loadGenRef.current;
    frames.current.forEach((bitmap) => bitmap.close());
    frames.current = [];
  };
}

export const AnimationStudioDialog: React.FC<AnimationStudioDialogProps> = ({
  open,
  doc,
  activeLayer,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loadGenRef = useRef(0);
  const frameBmpsRef = useRef<ImageBitmap[]>([]);

  const [mode, setMode] = useState<AnimMode>("motion");
  const [preset, setPreset] = useState<MotionPreset>("ken-burns");
  const [fps, setFps] = useState(12);
  const [frameCount, setFrameCount] = useState(18);
  const [onionSkin, setOnionSkin] = useState(true);
  const [playing, setPlaying] = useState(true);
  const [curFrame, setCurFrame] = useState(0);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (!open) {
      if (dlg.open) dlg.close();
      return;
    }
    if (!dlg.open) dlg.showModal();
    if (!doc?.session) { setLoading(false); return; }
    const workerSession = doc.session;
    setLoading(true);
    setExporting(false);
    setStatusMsg(null);
    const rasterLayers = flattenLayers(doc.layers)
      .map((x) => x.layer)
      .filter((l: LayerNode) => l.visible && l.kind !== "group")
      .slice(0, 16);
    const targets = rasterLayers.length > 0 ? rasterLayers : activeLayer ? [activeLayer] : [];

    return loadAnimationFrames(loadGenRef, frameBmpsRef, targets.map((layer) => async () => {
      const res = await layerExportPngBytes(doc.document, doc.incarnation, workerSession, layer.id);
      return createImageBitmap(new Blob([res.png.slice().buffer], { type: "image/png" }));
    }), () => {
      setCurFrame(0);
      setLoading(false);
    });
  }, [open, doc?.session, doc?.document, doc?.incarnation, activeLayer?.id]);

  const totalFrames = mode === "frames" ? Math.max(1, frameBmpsRef.current.length) : frameCount;

  useEffect(() => {
    if (!open || !playing || totalFrames <= 1) return;
    const id = window.setInterval(() => {
      setCurFrame((f) => (f + 1) % totalFrames);
    }, Math.max(40, Math.round(1000 / Math.max(2, fps))));
    return () => window.clearInterval(id);
  }, [open, playing, fps, totalFrames]);

  const renderFrameToCtx = (ctx: CanvasRenderingContext2D, w: number, h: number, fi: number, showOnion: boolean) => {
    ctx.fillStyle = "#0b0e15";
    ctx.fillRect(0, 0, w, h);
    const bmps = frameBmpsRef.current;
    if (bmps.length === 0) return;

    if (mode === "frames") {
      if (showOnion && bmps.length > 1) {
        const prev = bmps[(fi - 1 + bmps.length) % bmps.length];
        const next = bmps[(fi + 1) % bmps.length];
        ctx.save();
        ctx.globalAlpha = 0.24;
        ctx.drawImage(prev, 0, 0, w, h);
        ctx.globalAlpha = 0.14;
        ctx.drawImage(next, 0, 0, w, h);
        ctx.restore();
      }
      ctx.drawImage(bmps[fi % bmps.length], 0, 0, w, h);
      return;
    }

    // Keyframe Motion Mode with smooth ease-in-out ping-pong loop
    const base = bmps[bmps.length - 1];
    const phase = (fi / Math.max(1, frameCount)) * Math.PI * 2;
    const t = 0.5 - 0.5 * Math.cos(phase); // smooth 0..1..0 ping-pong

    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    if (preset === "ken-burns") {
      const sc = 1 + t * 0.14;
      ctx.scale(sc, sc);
      ctx.translate((t - 0.5) * w * 0.08, (0.5 - t) * h * 0.05);
    } else if (preset === "parallax-pan") {
      const sc = 1.14;
      ctx.scale(sc, sc);
      ctx.translate((t - 0.5) * w * 0.12, 0);
    } else if (preset === "cinematic-zoom") {
      const sc = 1 + t * 0.22;
      ctx.scale(sc, sc);
    } else if (preset === "orbital-spin") {
      ctx.rotate((t - 0.5) * 0.16);
      ctx.scale(1.12, 1.12);
    } else {
      ctx.globalAlpha = 0.45 + 0.55 * t;
    }
    ctx.drawImage(base, -w * 0.5, -h * 0.5, w, h);
    ctx.restore();
  };

  useEffect(() => {
    if (!open || !canvasRef.current) return;
    const c = canvasRef.current;
    c.width = 480;
    c.height = Math.max(200, Math.min(320, Math.round(((doc?.height ?? 720) / Math.max(1, doc?.width ?? 1280)) * 480)));
    const ctx = c.getContext("2d")!;
    renderFrameToCtx(ctx, c.width, c.height, curFrame, onionSkin);
  }, [open, curFrame, mode, preset, frameCount, onionSkin, loading, doc?.width, doc?.height]);

  if (!open) return null;

  const noFrames = frameBmpsRef.current.length === 0;
  const handleExportGif = async () => {
    if (loading || exporting || !frameBmpsRef.current.length) return;
    const generation = loadGenRef.current;
    const dest = await saveDialog({
      title: "Export Looping Animated GIF89a",
      defaultPath: `${(doc?.name ?? "neuralchroma-animation").replace(/\.[^.]+$/, "")}.gif`,
      filters: [{ name: "Animated GIF", extensions: ["gif"] }],
    });
    if (!dest || generation !== loadGenRef.current || !frameBmpsRef.current.length) return;

    setExporting(true);
    setStatusMsg("Encoding pure-Rust GIF89a frames…");
    try {
      const gw = 480;
      const gh = Math.max(180, Math.min(360, Math.round(((doc?.height ?? 720) / Math.max(1, doc?.width ?? 1280)) * gw)));
      const off = document.createElement("canvas");
      off.width = gw;
      off.height = gh;
      const octx = off.getContext("2d")!;
      const framesRgba: number[][] = [];
      for (let i = 0; i < totalFrames; i++) {
        renderFrameToCtx(octx, gw, gh, i, false);
        framesRgba.push(Array.from(octx.getImageData(0, 0, gw, gh).data));
      }
      const delayCs = Math.max(3, Math.round(100 / Math.max(2, fps)));
      const res = await exportAnimatedGif({
        destPath: dest,
        width: gw,
        height: gh,
        delayCs,
        framesRgba,
      });
      if (generation !== loadGenRef.current) return;
      setStatusMsg(`Exported looping Animated GIF (${res.frameCount} frames, ${(res.bytes / 1024).toFixed(1)} KB)`);
    } catch (err) {
      if (generation !== loadGenRef.current) return;
      setStatusMsg(`GIF export failed: ${String(err)}`);
    } finally {
      if (generation === loadGenRef.current) setExporting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 820, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="anim-studio-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!exporting) onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="anim-studio-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <FilmSlate size={17} weight="duotone" color="#ec4899" aria-hidden="true" />
          Animation &amp; Motion Timeline Studio (Onion Skinning + Keyframe GIF89a)
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Animation Studio" disabled={exporting} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "grid", gridTemplateColumns: "1fr 265px", gap: 14, alignItems: "start" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ borderRadius: 10, overflow: "hidden", border: "1px solid var(--border-strong)", background: "#090b12" }}>
            <canvas ref={canvasRef} style={{ width: "100%", height: "auto", display: "block" }} />
          </div>

          <div className="enhance-card" style={{ gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <button
                type="button"
                className="btn-primary"
                style={{ minHeight: 28, padding: "0 12px" }}
                onClick={() => setPlaying((p) => !p)}
              >
                {playing ? <Pause size={13} weight="fill" aria-hidden="true" /> : <Play size={13} weight="fill" aria-hidden="true" />}
                {playing ? "Pause" : "Play"}
              </button>
              <input
                type="range"
                style={{ flex: 1 }}
                min={0}
                max={Math.max(0, totalFrames - 1)}
                value={curFrame}
                aria-label="Animation timeline scrubber"
                onChange={(e) => {
                  setPlaying(false);
                  setCurFrame(Number(e.target.value));
                }}
              />
              <span style={{ fontSize: 11.5, fontVariantNumeric: "tabular-nums", minWidth: 66, textAlign: "right" }}>
                {curFrame + 1} / {totalFrames}
              </span>
            </div>
          </div>
          {!loading && noFrames && (
            <div role="status">GIF export unavailable. No image frames could be loaded from this document.</div>
          )}
          {statusMsg && <div style={{ fontSize: 12, color: "#93c5fd" }}>{statusMsg}</div>}
        </div>

        <div className="enhance-card" style={{ gap: 10 }}>
          <div className="segmented-control" style={{ width: "100%", display: "grid", gridTemplateColumns: "1fr 1fr" }}>
            <button type="button" className={mode === "motion" ? "is-active" : ""} style={{ justifyContent: "center" }} onClick={() => setMode("motion")}>
              Keyframe Motion
            </button>
            <button type="button" className={mode === "frames" ? "is-active" : ""} style={{ justifyContent: "center" }} onClick={() => setMode("frames")}>
              Layer Frames
            </button>
          </div>

          {mode === "motion" ? (
            <>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
                <span>Motion Curve Preset</span>
                <select className="text-input" value={preset} onChange={(e) => setPreset(e.target.value as MotionPreset)}>
                  <option value="ken-burns">Ken Burns Slow Pan + Zoom</option>
                  <option value="parallax-pan">Horizontal Parallax Sweep</option>
                  <option value="cinematic-zoom">Cinematic Push-In Zoom</option>
                  <option value="orbital-spin">Subtle Orbital Tilt</option>
                  <option value="pulse-fade">Luminous Breathing Fade</option>
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Loop Length</span>
                  <strong>{frameCount} frames</strong>
                </div>
                <input type="range" min={8} max={36} step={2} value={frameCount} onChange={(e) => setFrameCount(Number(e.target.value))} />
              </label>
            </>
          ) : (
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
              <input type="checkbox" checked={onionSkin} onChange={(e) => setOnionSkin(e.target.checked)} />
              <span>Onion Skinning (Ghost Prev/Next Layer)</span>
            </label>
          )}

          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Playback Rate</span>
              <strong>{fps} FPS</strong>
            </div>
            <input type="range" min={2} max={24} step={1} value={fps} onChange={(e) => setFps(Number(e.target.value))} />
          </label>

          <div style={{ fontSize: 11, color: "var(--ink-secondary)", lineHeight: 1.45 }}>
            Encodes native looping <strong>GIF89a</strong> directly in pure Rust — works 100% offline across macOS, Linux, and Windows.
          </div>
        </div>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn-ghost" disabled={exporting} onClick={onClose}>
          Close
        </button>
        <button type="button" className="btn-primary" disabled={exporting || loading || noFrames} onClick={() => void handleExportGif()}>
          <Sparkle size={13} weight="fill" aria-hidden="true" />
          <DownloadSimple size={13} aria-hidden="true" />
          {exporting ? "Encoding GIF…" : "Export Animated .GIF"}
        </button>
      </div>
    </dialog>
  );
};
