import React, { useEffect, useRef, useState } from "react";
import { DownloadSimple, PenNib, Shapes, Sparkle, X } from "@phosphor-icons/react";

type BoolOp = "union" | "subtract" | "intersect" | "exclude";
type PrimKind = "circle" | "rounded-rect" | "star" | "bezier-ribbon";

interface VecShape {
  id: string;
  label: string;
  kind: PrimKind;
  cx: number;
  cy: number;
  r: number;
  fill: string;
}

function shapeToSvgPath(s: VecShape): string {
  if (s.kind === "circle") {
    const r = s.r;
    return `M ${s.cx - r} ${s.cy} A ${r} ${r} 0 1 0 ${s.cx + r} ${s.cy} A ${r} ${r} 0 1 0 ${s.cx - r} ${s.cy} Z`;
  }
  if (s.kind === "rounded-rect") {
    const w = s.r * 1.9;
    const h = s.r * 1.35;
    const x = s.cx - w / 2;
    const y = s.cy - h / 2;
    const rad = Math.min(28, s.r * 0.28);
    return `M ${x + rad} ${y} H ${x + w - rad} Q ${x + w} ${y} ${x + w} ${y + rad} V ${y + h - rad} Q ${x + w} ${y + h} ${x + w - rad} ${y + h} H ${x + rad} Q ${x} ${y + h} ${x} ${y + h - rad} V ${y + rad} Q ${x} ${y} ${x + rad} ${y} Z`;
  }
  if (s.kind === "star") {
    const pts: string[] = [];
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const rad = i % 2 === 0 ? s.r : s.r * 0.44;
      pts.push(`${(s.cx + Math.cos(a) * rad).toFixed(1)} ${(s.cy + Math.sin(a) * rad).toFixed(1)}`);
    }
    return `M ${pts[0]} L ${pts.slice(1).join(" L ")} Z`;
  }
  // Custom smooth cubic Bézier organic ribbon/badge
  const r = s.r;
  return `M ${s.cx - r} ${s.cy} C ${s.cx - r * 0.5} ${s.cy - r * 1.15}, ${s.cx + r * 0.5} ${s.cy - r * 1.15}, ${s.cx + r} ${s.cy} C ${s.cx + r * 0.55} ${s.cy + r * 1.05}, ${s.cx - r * 0.55} ${s.cy + r * 1.05}, ${s.cx - r} ${s.cy} Z`;
}

function drawBooleanToCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  a: VecShape,
  b: VecShape,
  op: BoolOp,
  fillHex: string,
  strokeHex: string,
  strokeWidth: number
): void {
  const scaleX = w / 520;
  const scaleY = h / 340;
  ctx.clearRect(0, 0, w, h);

  const pa = new Path2D(shapeToSvgPath(a));
  const pb = new Path2D(shapeToSvgPath(b));

  const off = document.createElement("canvas");
  off.width = w;
  off.height = h;
  const octx = off.getContext("2d")!;
  octx.scale(scaleX, scaleY);
  octx.fillStyle = fillHex;
  octx.fill(pa);

  if (op === "union") {
    octx.globalCompositeOperation = "source-over";
    octx.fill(pb);
  } else if (op === "subtract") {
    octx.globalCompositeOperation = "destination-out";
    octx.fill(pb);
  } else if (op === "intersect") {
    octx.globalCompositeOperation = "destination-in";
    octx.fill(pb);
  } else {
    octx.globalCompositeOperation = "xor";
    octx.fill(pb);
  }

  ctx.drawImage(off, 0, 0);

  if (strokeWidth > 0) {
    ctx.save();
    ctx.scale(scaleX, scaleY);
    ctx.strokeStyle = strokeHex;
    ctx.lineWidth = strokeWidth;
    ctx.lineJoin = "round";
    if (op === "union" || op === "exclude") {
      ctx.stroke(pa);
      ctx.stroke(pb);
    } else {
      ctx.stroke(pa);
    }
    ctx.restore();
  }
}

interface VectorPathfinderDialogProps {
  open: boolean;
  docWidth: number;
  docHeight: number;
  busy: boolean;
  onClose: () => void;
  onCommitLayer: (rgba: Uint8Array, w: number, h: number, layerName: string) => Promise<void>;
}

export const VectorPathfinderDialog: React.FC<VectorPathfinderDialogProps> = ({
  open,
  docWidth,
  docHeight,
  busy,
  onClose,
  onCommitLayer,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [shapeA, setShapeA] = useState<VecShape>({ id: "a", label: "Shape A", kind: "circle", cx: 215, cy: 170, r: 92, fill: "#6366f1" });
  const [shapeB, setShapeB] = useState<VecShape>({ id: "b", label: "Shape B", kind: "star", cx: 295, cy: 170, r: 88, fill: "#38bdf8" });
  const [boolOp, setBoolOp] = useState<BoolOp>("subtract");
  const [fillHex, setFillHex] = useState("#60a5fa");
  const [strokeHex, setStrokeHex] = useState("#ffffff");
  const [strokeWidth, setStrokeWidth] = useState(3);
  const [dragging, setDragging] = useState<"a" | "b" | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  }, [open]);

  useEffect(() => {
    if (!open || !canvasRef.current) return;
    const c = canvasRef.current;
    c.width = 520;
    c.height = 340;
    const ctx = c.getContext("2d")!;
    drawBooleanToCanvas(ctx, 520, 340, shapeA, shapeB, boolOp, fillHex, strokeHex, strokeWidth);
    // Faint dashed wireframe guides for A and B
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
    ctx.stroke(new Path2D(shapeToSvgPath(shapeA)));
    ctx.strokeStyle = "rgba(56, 189, 248, 0.7)";
    ctx.stroke(new Path2D(shapeToSvgPath(shapeB)));
    ctx.restore();
  }, [open, shapeA, shapeB, boolOp, fillHex, strokeHex, strokeWidth]);

  if (!open) return null;

  const buildSvgString = () => {
    const dA = shapeToSvgPath(shapeA);
    const dB = shapeToSvgPath(shapeB);
    const maskDef =
      boolOp === "subtract"
        ? `<mask id="boolMask"><rect width="520" height="340" fill="white"/><path d="${dB}" fill="black"/></mask>`
        : boolOp === "intersect"
        ? `<mask id="boolMask"><rect width="520" height="340" fill="black"/><path d="${dB}" fill="white"/></mask>`
        : "";
    const body =
      boolOp === "union"
        ? `<path d="${dA} ${dB}" fill="${fillHex}" stroke="${strokeHex}" stroke-width="${strokeWidth}"/>`
        : boolOp === "exclude"
        ? `<path d="${dA} ${dB}" fill="${fillHex}" fill-rule="evenodd" stroke="${strokeHex}" stroke-width="${strokeWidth}"/>`
        : `<path d="${dA}" fill="${fillHex}" mask="url(#boolMask)" stroke="${strokeHex}" stroke-width="${strokeWidth}"/>`;
    return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 340" width="520" height="340">\n  <defs>${maskDef}</defs>\n  ${body}\n</svg>\n`;
  };

  const handleExportSvg = () => {
    const blob = new Blob([buildSvgString()], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `neuralchroma-vector-${boolOp}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCommit = async () => {
    const rawW = Math.max(256, Math.round(docWidth || 1024));
    const rawH = Math.max(256, Math.round(docHeight || 768));
    const clampScale = Math.min(1, 8192 / Math.max(rawW, rawH));
    const outW = Math.max(1, Math.round(rawW * clampScale));
    const outH = Math.max(1, Math.round(rawH * clampScale));
    const c = document.createElement("canvas");
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext("2d")!;
    drawBooleanToCanvas(ctx, outW, outH, shapeA, shapeB, boolOp, fillHex, strokeHex, strokeWidth);
    const data = ctx.getImageData(0, 0, outW, outH).data;
    await onCommitLayer(new Uint8Array(data.buffer), outW, outH, `Vector ${boolOp.toUpperCase()}`);
    onClose();
  };

  const handleDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(24, Math.min(496, ((e.clientX - rect.left) / Math.max(1, rect.width)) * 520));
    const y = Math.max(24, Math.min(316, ((e.clientY - rect.top) / Math.max(1, rect.height)) * 340));
    if (dragging === "a") setShapeA((p) => ({ ...p, cx: x, cy: y }));
    else setShapeB((p) => ({ ...p, cx: x, cy: y }));
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 850, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="vector-pathfinder-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="vector-pathfinder-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <PenNib size={17} weight="duotone" color="#60a5fa" aria-hidden="true" />
          Bézier Vector Boolean Pathfinder &amp; True SVG Studio
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Vector Pathfinder Studio" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "grid", gridTemplateColumns: "1fr 270px", gap: 14, alignItems: "start" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div
            style={{
              position: "relative",
              borderRadius: 10,
              overflow: "hidden",
              border: "1px solid var(--border-strong)",
              background: "repeating-conic-gradient(#1b1f29 0% 25%, #242936 0% 50%) 50% / 16px 16px",
              userSelect: "none",
            }}
            onPointerMove={handleDragMove}
            onPointerUp={() => setDragging(null)}
            onPointerLeave={() => setDragging(null)}
          >
            <canvas ref={canvasRef} style={{ width: "100%", height: "auto", display: "block" }} />
            {(
              [
                ["a", shapeA, "#a78bfa"],
                ["b", shapeB, "#38bdf8"],
              ] as const
            ).map(([key, sh, col]) => (
              <button
                key={key}
                type="button"
                aria-label={`Drag vector ${sh.label}`}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setDragging(key);
                }}
                style={{
                  position: "absolute",
                  left: `${(sh.cx / 520) * 100}%`,
                  top: `${(sh.cy / 340) * 100}%`,
                  transform: "translate(-50%, -50%)",
                  width: 22,
                  height: 22,
                  borderRadius: "50%",
                  background: col,
                  color: "#090b10",
                  fontWeight: 800,
                  fontSize: 10,
                  border: "2px solid #fff",
                  cursor: "grab",
                  padding: 0,
                }}
              >
                {key.toUpperCase()}
              </button>
            ))}
          </div>

          <div className="segmented-control" style={{ width: "100%", display: "grid", gridTemplateColumns: "repeat(4, 1fr)" }}>
            {(["union", "subtract", "intersect", "exclude"] as const).map((op) => (
              <button
                key={op}
                type="button"
                className={boolOp === op ? "is-active" : ""}
                style={{ justifyContent: "center", textTransform: "capitalize" }}
                onClick={() => setBoolOp(op)}
              >
                <Shapes size={12} aria-hidden="true" /> {op}
              </button>
            ))}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
            Drag center handles <strong>A</strong> &amp; <strong>B</strong> live to sculpt vector boolean geometry, then place onto canvas or export clean standalone <code>.svg</code>.
          </div>
        </div>

        <div className="enhance-card" style={{ gap: 9 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
            <span>Shape A (Base Path)</span>
            <select
              className="text-input"
              value={shapeA.kind}
              onChange={(e) => setShapeA((p) => ({ ...p, kind: e.target.value as PrimKind }))}
            >
              <option value="circle">Circle</option>
              <option value="rounded-rect">Rounded Rectangle</option>
              <option value="star">5-Point Star</option>
              <option value="bezier-ribbon">Cubic Bézier Lens</option>
            </select>
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Shape A Size</span>
              <strong>{Math.round(shapeA.r)} px</strong>
            </div>
            <input type="range" min={35} max={145} value={shapeA.r} onChange={(e) => setShapeA((p) => ({ ...p, r: Number(e.target.value) }))} />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
            <span>Shape B (Boolean Cutter)</span>
            <select
              className="text-input"
              value={shapeB.kind}
              onChange={(e) => setShapeB((p) => ({ ...p, kind: e.target.value as PrimKind }))}
            >
              <option value="star">5-Point Star</option>
              <option value="circle">Circle</option>
              <option value="rounded-rect">Rounded Rectangle</option>
              <option value="bezier-ribbon">Cubic Bézier Lens</option>
            </select>
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Shape B Size</span>
              <strong>{Math.round(shapeB.r)} px</strong>
            </div>
            <input type="range" min={35} max={145} value={shapeB.r} onChange={(e) => setShapeB((p) => ({ ...p, r: Number(e.target.value) }))} />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Vector Stroke Width</span>
              <strong>{strokeWidth} px</strong>
            </div>
            <input type="range" min={0} max={14} value={strokeWidth} onChange={(e) => setStrokeWidth(Number(e.target.value))} />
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
        <button type="button" className="btn-ghost" onClick={handleExportSvg}>
          <DownloadSimple size={14} aria-hidden="true" /> Export True .SVG
        </button>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void handleCommit()}>
          <Sparkle size={14} weight="fill" aria-hidden="true" />
          Place Vector Layer
        </button>
      </div>
    </dialog>
  );
};
