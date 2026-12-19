import React, { useEffect, useRef, useState } from "react";
import { ArrowsClockwise, BoundingBox, FolderOpen, Sparkle, X } from "@phosphor-icons/react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { LayerNode, layerExportPngBytes } from "../protocol";

type BlendPreset = "source-over" | "multiply" | "screen" | "hard-light" | "overlay";

interface CornerPt {
  x: number; // 0..1
  y: number; // 0..1
}

// Bilinear mesh subdivision warp onto a 4-corner perspective quad + optional subtle cylinder arc
function drawQuadWarp(
  ctx: CanvasRenderingContext2D,
  src: HTMLCanvasElement | HTMLImageElement,
  corners: [CornerPt, CornerPt, CornerPt, CornerPt],
  w: number,
  h: number,
  bend: number,
  sheen: number,
  blend: BlendPreset,
  opacity: number
): void {
  const [tl, tr, br, bl] = corners;
  const cols = 18;
  const rows = 14;
  const sw = src instanceof HTMLImageElement ? src.naturalWidth : src.width;
  const sh = src instanceof HTMLImageElement ? src.naturalHeight : src.height;
  if (sw < 1 || sh < 1) return;

  const evalPt = (u: number, v: number): [number, number] => {
    const topX = tl.x + (tr.x - tl.x) * u;
    const topY = tl.y + (tr.y - tl.y) * u;
    const botX = bl.x + (br.x - bl.x) * u;
    const botY = bl.y + (br.y - bl.y) * u;
    const arch = Math.sin(u * Math.PI) * bend * 0.08;
    const x = (topX + (botX - topX) * v) * w;
    const y = (topY + (botY - topY) * v + arch) * h;
    return [x, y];
  };

  ctx.save();
  ctx.globalCompositeOperation = blend;
  ctx.globalAlpha = opacity;

  for (let r = 0; r < rows; r++) {
    const v0 = r / rows;
    const v1 = (r + 1) / rows;
    for (let c = 0; c < cols; c++) {
      const u0 = c / cols;
      const u1 = (c + 1) / cols;
      const p00 = evalPt(u0, v0);
      const p10 = evalPt(u1, v0);
      const p11 = evalPt(u1, v1);
      const p01 = evalPt(u0, v1);

      const drawTri = (
        dx0: number, dy0: number, dx1: number, dy1: number, dx2: number, dy2: number,
        sx0: number, sy0: number, sx1: number, sy1: number, sx2: number, sy2: number
      ) => {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(dx0, dy0);
        ctx.lineTo(dx1, dy1);
        ctx.lineTo(dx2, dy2);
        ctx.closePath();
        ctx.clip();

        const denom = sx0 * (sy1 - sy2) + sx1 * (sy2 - sy0) + sx2 * (sy0 - sy1);
        if (Math.abs(denom) > 0.0001) {
          const m11 = (dx0 * (sy1 - sy2) + dx1 * (sy2 - sy0) + dx2 * (sy0 - sy1)) / denom;
          const m12 = (dx0 * (sx2 - sx1) + dx1 * (sx0 - sx2) + dx2 * (sx1 - sx0)) / denom;
          const m13 = (dx0 * (sx1 * sy2 - sx2 * sy1) + dx1 * (sx2 * sy0 - sx0 * sy2) + dx2 * (sx0 * sy1 - sx1 * sy0)) / denom;
          const m21 = (dy0 * (sy1 - sy2) + dy1 * (sy2 - sy0) + dy2 * (sy0 - sy1)) / denom;
          const m22 = (dy0 * (sx2 - sx1) + dy1 * (sx0 - sx2) + dy2 * (sx1 - sx0)) / denom;
          const m23 = (dy0 * (sx1 * sy2 - sx2 * sy1) + dy1 * (sx2 * sy0 - sx0 * sy2) + dy2 * (sx0 * sy1 - sx1 * sy0)) / denom;
          ctx.transform(m11, m21, m12, m22, m13, m23);
          ctx.drawImage(src, 0, 0);
        }
        ctx.restore();
      };

      const sx0 = u0 * sw;
      const sy0 = v0 * sh;
      const sx1 = u1 * sw;
      const sy1 = v1 * sh;
      drawTri(p00[0], p00[1], p10[0], p10[1], p11[0], p11[1], sx0, sy0, sx1, sy0, sx1, sy1);
      drawTri(p00[0], p00[1], p11[0], p11[1], p01[0], p01[1], sx0, sy0, sx1, sy1, sx0, sy1);
    }
  }

  // Optional diagonal glass specular sheen
  if (sheen > 0.01) {
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = sheen * 0.5;
    ctx.beginPath();
    const pTL = evalPt(0, 0);
    const pTR = evalPt(1, 0);
    const pBR = evalPt(1, 1);
    const pBL = evalPt(0, 1);
    ctx.moveTo(pTL[0], pTL[1]);
    ctx.lineTo(pTR[0], pTR[1]);
    ctx.lineTo(pBR[0], pBR[1]);
    ctx.lineTo(pBL[0], pBL[1]);
    ctx.closePath();
    const grad = ctx.createLinearGradient(pTL[0], pTL[1], pBR[0], pBR[1]);
    grad.addColorStop(0, "rgba(255,255,255,0.75)");
    grad.addColorStop(0.45, "rgba(255,255,255,0.08)");
    grad.addColorStop(0.55, "rgba(255,255,255,0)");
    grad.addColorStop(1, "rgba(255,255,255,0.2)");
    ctx.fillStyle = grad;
    ctx.fill();
  }
  ctx.restore();
}

function buildDefaultArtworkCanvas(label: string): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = 640;
  c.height = 400;
  const ctx = c.getContext("2d")!;
  const g = ctx.createLinearGradient(0, 0, 640, 400);
  g.addColorStop(0, "#1e1b4b");
  g.addColorStop(0.5, "#4f46e5");
  g.addColorStop(1, "#06b6d4");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 640, 400);
  ctx.fillStyle = "rgba(255,255,255,0.12)";
  ctx.beginPath();
  ctx.arc(510, 95, 130, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = "800 54px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(label || "NeuralChroma PRO", 48, 195);
  ctx.font = "500 22px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillStyle = "rgba(255,255,255,0.84)";
  ctx.fillText("LIVE SMART OBJECT · PERSPECTIVE MOCKUP", 48, 240);
  return c;
}

interface SmartMockupDialogProps {
  open: boolean;
  workerSession: string;
  documentId: string | null;
  incarnation: number | null;
  docWidth: number;
  docHeight: number;
  layer: LayerNode | null;
  busy: boolean;
  onClose: () => void;
  onCommitLayer: (rgba: Uint8Array, w: number, h: number, layerName: string, blendMode?: string) => Promise<void>;
}

export const SmartMockupDialog: React.FC<SmartMockupDialogProps> = ({
  open,
  workerSession,
  documentId,
  incarnation,
  docWidth,
  docHeight,
  layer,
  busy,
  onClose,
  onCommitLayer,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const bgBmpRef = useRef<ImageBitmap | null>(null);
  const artRef = useRef<HTMLCanvasElement | HTMLImageElement | null>(null);

  const [corners, setCorners] = useState<[CornerPt, CornerPt, CornerPt, CornerPt]>([
    { x: 0.42, y: 0.28 },
    { x: 0.74, y: 0.24 },
    { x: 0.74, y: 0.62 },
    { x: 0.42, y: 0.58 },
  ]);
  const [draggingCorner, setDraggingCorner] = useState<number | null>(null);
  const [blend, setBlend] = useState<BlendPreset>("hard-light");
  const [opacity, setOpacity] = useState(0.92);
  const [bend, setBend] = useState(0);
  const [sheen, setSheen] = useState(0.38);
  const [artworkLabel, setArtworkLabel] = useState("NeuralChroma STUDIO");
  const [sourceFileLabel, setSourceFileLabel] = useState("Built-in Live Smart Card");
  const [renderTick, setRenderTick] = useState(0);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (!open) {
      if (dlg.open) dlg.close();
      return;
    }
    if (!dlg.open) dlg.showModal();
    if (!artRef.current) artRef.current = buildDefaultArtworkCanvas(artworkLabel);
    if (documentId && incarnation !== null && layer) {
      void layerExportPngBytes(documentId, incarnation, workerSession, layer.id)
        .then(async (res) => {
          const blob = new Blob([res.png.slice().buffer], { type: "image/png" });
          bgBmpRef.current?.close();
          bgBmpRef.current = await createImageBitmap(blob);
          setRenderTick((t) => t + 1);
        })
        .catch(() => {});
    }
  }, [open, workerSession, documentId, incarnation, layer?.id]);

  useEffect(() => {
    if (!open || !previewRef.current) return;
    const c = previewRef.current;
    const pw = 520;
    const ph = Math.max(220, Math.min(350, Math.round((docHeight / Math.max(1, docWidth)) * pw)));
    c.width = pw;
    c.height = ph;
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, pw, ph);
    if (bgBmpRef.current) {
      ctx.drawImage(bgBmpRef.current, 0, 0, pw, ph);
    } else {
      ctx.fillStyle = "#111622";
      ctx.fillRect(0, 0, pw, ph);
    }
    if (artRef.current) {
      drawQuadWarp(ctx, artRef.current, corners, pw, ph, bend, sheen, blend, opacity);
    }
    // Draw wireframe boundary
    ctx.save();
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(corners[0].x * pw, corners[0].y * ph);
    ctx.lineTo(corners[1].x * pw, corners[1].y * ph);
    ctx.lineTo(corners[2].x * pw, corners[2].y * ph);
    ctx.lineTo(corners[3].x * pw, corners[3].y * ph);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }, [open, corners, blend, opacity, bend, sheen, renderTick, docWidth, docHeight]);

  if (!open) return null;

  const handleLoadArtworkFile = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
      });
      if (typeof picked === "string" && picked) {
        setSourceFileLabel(picked.split(/[\\/]/).pop() ?? picked);
        // Load via file input fallback if outside asset scope; rebuild label card with filename immediately
        artRef.current = buildDefaultArtworkCanvas((picked.split(/[\\/]/).pop() ?? "MOCKUP").replace(/\.[^.]+$/, "").toUpperCase());
        setRenderTick((t) => t + 1);
      }
    } catch {
      // ignore
    }
  };

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => {
      artRef.current = img;
      setSourceFileLabel(f.name);
      setRenderTick((t) => t + 1);
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const handleCommit = async () => {
    const rawW = Math.max(256, Math.round(docWidth || 1280));
    const rawH = Math.max(256, Math.round(docHeight || 720));
    const clampScale = Math.min(1, 8192 / Math.max(rawW, rawH));
    const outW = Math.max(1, Math.round(rawW * clampScale));
    const outH = Math.max(1, Math.round(rawH * clampScale));
    const c = document.createElement("canvas");
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext("2d")!;
    if (artRef.current) {
      drawQuadWarp(ctx, artRef.current, corners, outW, outH, bend, sheen, "source-over", opacity);
    }
    const data = ctx.getImageData(0, 0, outW, outH).data;
    const gimpBlend =
      blend === "source-over"
        ? "normal"
        : blend === "hard-light"
        ? "hardlight"
        : blend;
    await onCommitLayer(new Uint8Array(data.buffer), outW, outH, `Smart Mockup (${sourceFileLabel})`, gimpBlend);
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 880, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="smart-mockup-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="smart-mockup-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <BoundingBox size={17} weight="duotone" color="#38bdf8" aria-hidden="true" />
          Live Smart-Object Perspective &amp; Packaging Mockup Studio
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Smart Mockup Studio" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "grid", gridTemplateColumns: "1fr 270px", gap: 14, alignItems: "start" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div
            style={{
              position: "relative",
              borderRadius: 10,
              overflow: "hidden",
              border: "1px solid var(--border-strong)",
              userSelect: "none",
            }}
            onPointerMove={(e) => {
              if (draggingCorner === null) return;
              const r = e.currentTarget.getBoundingClientRect();
              const nx = Math.max(0.01, Math.min(0.99, (e.clientX - r.left) / Math.max(1, r.width)));
              const ny = Math.max(0.01, Math.min(0.99, (e.clientY - r.top) / Math.max(1, r.height)));
              setCorners((prev) => {
                const next = [...prev] as [CornerPt, CornerPt, CornerPt, CornerPt];
                next[draggingCorner] = { x: nx, y: ny };
                return next;
              });
            }}
            onPointerUp={() => setDraggingCorner(null)}
            onPointerLeave={() => setDraggingCorner(null)}
          >
            <canvas ref={previewRef} style={{ width: "100%", height: "auto", display: "block" }} />
            {corners.map((pt, idx) => (
              <button
                key={idx}
                type="button"
                aria-label={`Drag mockup perspective pin ${idx + 1}`}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setDraggingCorner(idx);
                }}
                style={{
                  position: "absolute",
                  left: `${pt.x * 100}%`,
                  top: `${pt.y * 100}%`,
                  transform: "translate(-50%, -50%)",
                  width: 18,
                  height: 18,
                  borderRadius: "50%",
                  background: "#38bdf8",
                  border: "2.5px solid #fff",
                  boxShadow: "0 2px 10px rgba(0,0,0,0.8)",
                  cursor: "grab",
                  padding: 0,
                }}
              />
            ))}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
            Drag the 4 perspective pins onto any billboard, laptop screen, window panel, or bottle. Adjust cylinder curvature and glass specular sheen live.
          </div>
        </div>

        <div className="enhance-card" style={{ gap: 9 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--ink-secondary)", textTransform: "uppercase" }}>
            Smart Object Artwork Source
          </div>
          <div style={{ fontSize: 11.5, color: "var(--ink-primary)", fontWeight: 600 }}>{sourceFileLabel}</div>
          <label className="btn-ghost" style={{ cursor: "pointer", justifyContent: "center" }}>
            <FolderOpen size={13} aria-hidden="true" /> Replace Mockup Image…
            <input type="file" accept="image/*" style={{ display: "none" }} onChange={handleFileInput} />
          </label>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              type="text"
              className="text-input"
              style={{ flex: 1 }}
              value={artworkLabel}
              onChange={(e) => {
                setArtworkLabel(e.target.value);
                artRef.current = buildDefaultArtworkCanvas(e.target.value);
                setSourceFileLabel(`Live Card: ${e.target.value}`);
                setRenderTick((t) => t + 1);
              }}
              aria-label="Live Smart Card Headline"
              placeholder="Live card title…"
            />
            <button type="button" className="btn-ghost" title="Refresh Smart Link" onClick={() => void handleLoadArtworkFile()}>
              <ArrowsClockwise size={13} aria-hidden="true" />
            </button>
          </div>

          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
            <span>Surface Lighting Blend</span>
            <select className="text-input" value={blend} onChange={(e) => setBlend(e.target.value as BlendPreset)}>
              <option value="hard-light">Hard Light (Realistic Surface)</option>
              <option value="multiply">Multiply (Paper / Fabric Ink)</option>
              <option value="screen">Screen (Glowing Display / Glass)</option>
              <option value="overlay">Overlay (Painted Signage)</option>
              <option value="source-over">Normal (Opaque Sticker)</option>
            </select>
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Cylinder / Bottle Curve</span>
              <strong>{Math.round(bend * 100)}%</strong>
            </div>
            <input type="range" min={-1} max={1} step={0.05} value={bend} onChange={(e) => setBend(Number(e.target.value))} />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Glass Specular Sheen</span>
              <strong>{Math.round(sheen * 100)}%</strong>
            </div>
            <input type="range" min={0} max={1} step={0.04} value={sheen} onChange={(e) => setSheen(Number(e.target.value))} />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Opacity</span>
              <strong>{Math.round(opacity * 100)}%</strong>
            </div>
            <input type="range" min={0.15} max={1} step={0.02} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} />
          </label>
        </div>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void handleCommit()}>
          <Sparkle size={14} weight="fill" aria-hidden="true" />
          Place Warped Smart Mockup
        </button>
      </div>
    </dialog>
  );
};
