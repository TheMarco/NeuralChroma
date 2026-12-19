import React, { useEffect, useRef, useState } from "react";
import { Sparkle, TextAa, X } from "@phosphor-icons/react";

type WarpStyle = "arc" | "arch" | "flag" | "wave" | "bulge" | "rise" | "circle";

const WARP_STYLES: Array<{ id: WarpStyle; label: string }> = [
  { id: "arc", label: "Arc" },
  { id: "arch", label: "Arch" },
  { id: "circle", label: "Circle Emblem" },
  { id: "flag", label: "Flag" },
  { id: "wave", label: "Wave" },
  { id: "bulge", label: "Bulge" },
  { id: "rise", label: "Rise" },
];

const FONTS = [
  "Inter, -apple-system, BlinkMacSystemFont, sans-serif",
  "Georgia, 'Times New Roman', serif",
  "'Impact', 'Arial Black', sans-serif",
  "'Avenir Next', 'Helvetica Neue', sans-serif",
  "'SF Mono', Menlo, monospace",
];

function renderWarpedTextToCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  opts: {
    text: string;
    style: WarpStyle;
    fontFamily: string;
    fontWeight: number;
    fontSize: number;
    tracking: number;
    bend: number; // -100..100
    fillHex: string;
    strokeHex: string;
    strokeWidth: number;
    shadowBlur: number;
  }
): void {
  ctx.clearRect(0, 0, w, h);
  const chars = Array.from(opts.text || "NeuralChroma STUDIO");
  if (chars.length === 0) return;

  ctx.save();
  ctx.font = `${opts.fontWeight} ${opts.fontSize}px ${opts.fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";

  const widths = chars.map((ch) => Math.max(opts.fontSize * 0.25, ctx.measureText(ch).width + opts.tracking));
  const totalW = widths.reduce((a, b) => a + b, 0);
  const cx = w * 0.5;
  const cy = h * 0.5;
  const bendNorm = opts.bend / 100; // -1..1

  const drawGlyph = (ch: string) => {
    if (opts.shadowBlur > 0) {
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = opts.shadowBlur;
      ctx.shadowOffsetY = Math.round(opts.shadowBlur * 0.35);
    } else {
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
    }
    if (opts.strokeWidth > 0) {
      ctx.strokeStyle = opts.strokeHex;
      ctx.lineWidth = opts.strokeWidth;
      ctx.strokeText(ch, 0, 0);
    }
    ctx.fillStyle = opts.fillHex;
    ctx.fillText(ch, 0, 0);
  };

  if (opts.style === "circle") {
    const radius = Math.max(opts.fontSize * 1.1, Math.min(w, h) * 0.34);
    const arcSpan = Math.max(0.4, Math.min(Math.PI * 1.92, (Math.abs(bendNorm) * 1.5 + 0.55) * Math.PI));
    const dir = bendNorm >= 0 ? 1 : -1;
    const startAngle = -Math.PI * 0.5 - (arcSpan * 0.5) * dir;
    let cursor = 0;
    for (let i = 0; i < chars.length; i++) {
      const cw = widths[i];
      const t = totalW > 0 ? (cursor + cw * 0.5) / totalW : 0.5;
      const angle = startAngle + t * arcSpan * dir;
      const px = cx + Math.cos(angle) * radius;
      const py = cy + Math.sin(angle) * radius;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(angle + (dir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5));
      drawGlyph(chars[i]);
      ctx.restore();
      cursor += cw;
    }
    ctx.restore();
    return;
  }

  let cursor = -totalW * 0.5;
  const amp = h * 0.24 * bendNorm;
  for (let i = 0; i < chars.length; i++) {
    const cw = widths[i];
    const xRel = cursor + cw * 0.5;
    const u = totalW > 0 ? xRel / (totalW * 0.5) : 0; // -1..1
    let px = cx + xRel;
    let py = cy;
    let rot = 0;
    let scaleY = 1;

    if (opts.style === "arc") {
      py = cy + amp * (u * u - 0.5);
      rot = Math.atan2(2 * amp * u, totalW * 0.5);
    } else if (opts.style === "arch") {
      py = cy + amp * (u * u - 0.5);
      rot = 0;
    } else if (opts.style === "flag") {
      py = cy + Math.sin(u * Math.PI) * amp * 0.75;
      rot = Math.atan2(Math.cos(u * Math.PI) * Math.PI * amp * 0.35, totalW * 0.5);
    } else if (opts.style === "wave") {
      py = cy + Math.sin(u * Math.PI * 1.5) * amp * 0.62;
      rot = Math.atan2(Math.cos(u * Math.PI * 1.5) * amp * 0.9, totalW * 0.5);
    } else if (opts.style === "bulge") {
      scaleY = Math.max(0.45, 1 + (1 - u * u) * bendNorm * 0.85);
    } else if (opts.style === "rise") {
      py = cy - u * amp * 0.65;
    }

    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(rot);
    ctx.scale(1, scaleY);
    drawGlyph(chars[i]);
    ctx.restore();
    cursor += cw;
  }

  ctx.restore();
}

interface TextWarpDialogProps {
  open: boolean;
  docWidth: number;
  docHeight: number;
  busy: boolean;
  onClose: () => void;
  onCommitLayer: (rgba: Uint8Array, w: number, h: number, layerName: string) => Promise<void>;
}

export const TextWarpDialog: React.FC<TextWarpDialogProps> = ({
  open,
  docWidth,
  docHeight,
  busy,
  onClose,
  onCommitLayer,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [text, setText] = useState("NeuralChroma STUDIO");
  const [style, setStyle] = useState<WarpStyle>("arc");
  const [fontIdx, setFontIdx] = useState(0);
  const [fontWeight, setFontWeight] = useState(800);
  const [fontSize, setFontSize] = useState(56);
  const [tracking, setTracking] = useState(4);
  const [bend, setBend] = useState(52);
  const [fillHex, setFillHex] = useState("#ffffff");
  const [strokeHex, setStrokeHex] = useState("#0f172a");
  const [strokeWidth, setStrokeWidth] = useState(4);
  const [shadowBlur, setShadowBlur] = useState(10);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = 500;
    canvas.height = 300;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    renderWarpedTextToCanvas(ctx, 500, 300, {
      text,
      style,
      fontFamily: FONTS[fontIdx],
      fontWeight,
      fontSize,
      tracking,
      bend,
      fillHex,
      strokeHex,
      strokeWidth,
      shadowBlur,
    });
  }, [open, text, style, fontIdx, fontWeight, fontSize, tracking, bend, fillHex, strokeHex, strokeWidth, shadowBlur]);

  if (!open) return null;

  const handleCommit = async () => {
    const rawW = Math.max(256, Math.round(docWidth || 1024));
    const rawH = Math.max(256, Math.round(docHeight || 768));
    const clampScale = Math.min(1, 8192 / Math.max(rawW, rawH));
    const outW = Math.max(1, Math.round(rawW * clampScale));
    const outH = Math.max(1, Math.round(rawH * clampScale));
    const scale = outW / 500;
    const c = document.createElement("canvas");
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext("2d")!;
    renderWarpedTextToCanvas(ctx, outW, outH, {
      text,
      style,
      fontFamily: FONTS[fontIdx],
      fontWeight,
      fontSize: Math.round(fontSize * scale),
      tracking: Math.round(tracking * scale),
      bend,
      fillHex,
      strokeHex,
      strokeWidth: Math.round(strokeWidth * scale),
      shadowBlur: Math.round(shadowBlur * scale),
    });
    const data = ctx.getImageData(0, 0, outW, outH).data;
    const cleanName = (text.trim() || "Warped Text").slice(0, 26);
    await onCommitLayer(new Uint8Array(data.buffer), outW, outH, `Warp: ${cleanName}`);
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 820, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="text-warp-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="text-warp-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <TextAa size={17} weight="duotone" aria-hidden="true" />
          Text Warp &amp; Curved Path Type Studio
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Text Warp Studio" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "grid", gridTemplateColumns: "1fr 270px", gap: 14, alignItems: "start" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div
            style={{
              borderRadius: 10,
              overflow: "hidden",
              border: "1px solid var(--border-strong)",
              background:
                "repeating-conic-gradient(#1f222b 0% 25%, #2a2e39 0% 50%) 50% / 16px 16px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <canvas ref={canvasRef} style={{ width: "100%", height: "auto", display: "block" }} />
          </div>

          <input
            type="text"
            className="text-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Enter headline, emblem, or curved path text…"
            aria-label="Warped text content"
          />

          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {WARP_STYLES.map((s) => (
              <button
                key={s.id}
                type="button"
                className={style === s.id ? "btn-primary" : "btn-ghost"}
                style={{ fontSize: 11, padding: "4px 10px" }}
                onClick={() => setStyle(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        <div className="enhance-card" style={{ gap: 9 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
            <span>Font Family</span>
            <select
              className="text-input"
              value={fontIdx}
              onChange={(e) => setFontIdx(Number(e.target.value))}
            >
              <option value={0}>Modern Sans (Inter / SF)</option>
              <option value={1}>Editorial Serif (Georgia)</option>
              <option value={2}>Display Poster (Impact)</option>
              <option value={3}>Geometric (Avenir Next)</option>
              <option value={4}>Technical Mono</option>
            </select>
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Bend / Curve</span>
              <strong>{bend > 0 ? `+${bend}%` : `${bend}%`}</strong>
            </div>
            <input type="range" min={-100} max={100} step={2} value={bend} onChange={(e) => setBend(Number(e.target.value))} />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Font Size</span>
              <strong>{fontSize} px</strong>
            </div>
            <input type="range" min={18} max={110} step={2} value={fontSize} onChange={(e) => setFontSize(Number(e.target.value))} />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Weight</span>
              <strong>{fontWeight}</strong>
            </div>
            <input type="range" min={300} max={900} step={100} value={fontWeight} onChange={(e) => setFontWeight(Number(e.target.value))} />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Letter Tracking</span>
              <strong>{tracking} px</strong>
            </div>
            <input type="range" min={-4} max={28} step={1} value={tracking} onChange={(e) => setTracking(Number(e.target.value))} />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Outline Stroke</span>
              <strong>{strokeWidth} px</strong>
            </div>
            <input type="range" min={0} max={16} step={1} value={strokeWidth} onChange={(e) => setStrokeWidth(Number(e.target.value))} />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Drop Shadow</span>
              <strong>{shadowBlur} px</strong>
            </div>
            <input type="range" min={0} max={28} step={1} value={shadowBlur} onChange={(e) => setShadowBlur(Number(e.target.value))} />
          </label>

          <div style={{ display: "flex", gap: 14, paddingTop: 4 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11 }}>
              Fill <input type="color" value={fillHex} onChange={(e) => setFillHex(e.target.value)} />
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11 }}>
              Stroke <input type="color" value={strokeHex} onChange={(e) => setStrokeHex(e.target.value)} />
            </label>
          </div>
        </div>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void handleCommit()}>
          <Sparkle size={14} weight="fill" aria-hidden="true" />
          {busy ? "Rendering…" : "Place Warped Text Layer"}
        </button>
      </div>
    </dialog>
  );
};
