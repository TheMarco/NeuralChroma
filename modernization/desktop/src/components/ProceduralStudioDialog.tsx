import React, { useEffect, useRef, useState } from "react";
import { DotsNine, Palette, Plus, Sparkle, Trash, X } from "@phosphor-icons/react";
import { LayerNode, layerExportPngBytes } from "../protocol";

type ProceduralTab = "mesh" | "halftone";
type HalftoneStyle = "cmyk-rosette" | "mono-dots" | "scan-lines" | "risograph";

interface MeshNode {
  id: string;
  x: number; // 0..1
  y: number; // 0..1
  color: string;
  radius: number; // 0.3..1.2
}

const MESH_PRESETS: Array<{ name: string; bg: string; nodes: Array<Omit<MeshNode, "id">> }> = [
  {
    name: "Apple Pro Aura",
    bg: "#090b16",
    nodes: [
      { x: 0.2, y: 0.25, color: "#6366f1", radius: 0.72 },
      { x: 0.82, y: 0.22, color: "#ec4899", radius: 0.68 },
      { x: 0.68, y: 0.82, color: "#06b6d4", radius: 0.75 },
      { x: 0.18, y: 0.78, color: "#a855f7", radius: 0.65 },
    ],
  },
  {
    name: "Editorial Sunset",
    bg: "#160a12",
    nodes: [
      { x: 0.18, y: 0.2, color: "#f97316", radius: 0.75 },
      { x: 0.82, y: 0.3, color: "#f43f5e", radius: 0.72 },
      { x: 0.52, y: 0.78, color: "#fbbf24", radius: 0.66 },
      { x: 0.22, y: 0.84, color: "#7c3aed", radius: 0.7 },
    ],
  },
  {
    name: "Nordic Glacier",
    bg: "#06111c",
    nodes: [
      { x: 0.22, y: 0.28, color: "#0ea5e9", radius: 0.78 },
      { x: 0.78, y: 0.2, color: "#34d399", radius: 0.72 },
      { x: 0.72, y: 0.8, color: "#1d4ed8", radius: 0.75 },
      { x: 0.25, y: 0.76, color: "#e0f2fe", radius: 0.56 },
    ],
  },
  {
    name: "Editorial Cream",
    bg: "#f5efe6",
    nodes: [
      { x: 0.24, y: 0.24, color: "#fde68a", radius: 0.74 },
      { x: 0.78, y: 0.28, color: "#fbcfe8", radius: 0.72 },
      { x: 0.65, y: 0.8, color: "#bfdbfe", radius: 0.74 },
      { x: 0.2, y: 0.78, color: "#fed7aa", radius: 0.68 },
    ],
  },
];

function hexToRgb(hex: string): [number, number, number] {
  const c = hex.replace("#", "");
  const n = parseInt(c.length === 3 ? c.split("").map((x) => x + x).join("") : c, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function renderMeshRgba(
  w: number,
  h: number,
  bgHex: string,
  nodes: MeshNode[],
  grain: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  const [br, bg, bb] = hexToRgb(bgHex);
  const parsed = nodes.map((n) => {
    const [r, g, b] = hexToRgb(n.color);
    return { x: n.x, y: n.y, r, g, b, invR2: 1 / Math.max(0.04, n.radius * n.radius) };
  });
  let seed = 2463534242;
  const nextNoise = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) / 4294967295) * 2 - 1;
  };
  const grainAmp = grain * 26;
  const invW = 1 / Math.max(1, w - 1);
  const invH = 1 / Math.max(1, h - 1);
  for (let y = 0; y < h; y++) {
    const ny = y * invH;
    for (let x = 0; x < w; x++) {
      const nx = x * invW;
      let wSum = 0.28;
      let rAcc = br * wSum;
      let gAcc = bg * wSum;
      let bAcc = bb * wSum;
      for (let i = 0; i < parsed.length; i++) {
        const p = parsed[i];
        const dx = nx - p.x;
        const dy = ny - p.y;
        const d2 = (dx * dx + dy * dy) * p.invR2;
        const wt = Math.exp(-d2 * 2.6);
        rAcc += p.r * wt;
        gAcc += p.g * wt;
        bAcc += p.b * wt;
        wSum += wt;
      }
      const nVal = grainAmp > 0 ? nextNoise() * grainAmp : 0;
      const off = (y * w + x) * 4;
      out[off] = Math.max(0, Math.min(255, Math.round(rAcc / wSum + nVal)));
      out[off + 1] = Math.max(0, Math.min(255, Math.round(gAcc / wSum + nVal)));
      out[off + 2] = Math.max(0, Math.min(255, Math.round(bAcc / wSum + nVal)));
      out[off + 3] = 255;
    }
  }
  return out;
}

function renderHalftoneOnCanvas(
  ctx: CanvasRenderingContext2D,
  srcW: number,
  srcH: number,
  srcRgba: Uint8ClampedArray,
  outW: number,
  outH: number,
  style: HalftoneStyle,
  pitch: number,
  angleDeg: number,
  paperHex: string,
  ink1Hex: string,
  ink2Hex: string,
  contrast: number
): void {
  ctx.save();
  ctx.fillStyle = paperHex;
  ctx.fillRect(0, 0, outW, outH);

  const step = Math.max(4, Math.min(48, pitch));
  const sampleAt = (ox: number, oy: number): [number, number, number, number] => {
    const sx = Math.max(0, Math.min(srcW - 1, Math.round((ox / Math.max(1, outW)) * srcW)));
    const sy = Math.max(0, Math.min(srcH - 1, Math.round((oy / Math.max(1, outH)) * srcH)));
    const idx = (sy * srcW + sx) * 4;
    return [srcRgba[idx] / 255, srcRgba[idx + 1] / 255, srcRgba[idx + 2] / 255, srcRgba[idx + 3] / 255];
  };

  const drawAngledDots = (
    deg: number,
    color: string,
    composite: GlobalCompositeOperation,
    channelFn: (r: number, g: number, b: number) => number,
    isLines = false
  ) => {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = outW * 0.5;
    const cy = outH * 0.5;
    const diag = Math.hypot(outW, outH) * 0.55;
    ctx.save();
    ctx.globalCompositeOperation = composite;
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    for (let gy = -diag; gy <= diag; gy += step) {
      if (isLines) {
        for (let gx = -diag; gx <= diag; gx += step * 0.75) {
          const px = cx + gx * cos - gy * sin;
          const py = cy + gx * sin + gy * cos;
          if (px < -step || px > outW + step || py < -step || py > outH + step) continue;
          const [r, g, b, a] = sampleAt(px, py);
          if (a < 0.05) continue;
          const v = Math.max(0, Math.min(1, Math.pow(channelFn(r, g, b), 1 / Math.max(0.35, contrast))));
          if (v < 0.04) continue;
          ctx.beginPath();
          ctx.arc(px, py, step * 0.46 * v, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        for (let gx = -diag; gx <= diag; gx += step) {
          const px = cx + gx * cos - gy * sin;
          const py = cy + gx * sin + gy * cos;
          if (px < -step || px > outW + step || py < -step || py > outH + step) continue;
          const [r, g, b, a] = sampleAt(px, py);
          if (a < 0.05) continue;
          const raw = channelFn(r, g, b);
          const v = Math.max(0, Math.min(1, Math.pow(raw, 1 / Math.max(0.35, contrast))));
          const radDot = step * 0.54 * Math.sqrt(v);
          if (radDot < 0.45) continue;
          ctx.beginPath();
          ctx.arc(px, py, radDot, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  };

  if (style === "cmyk-rosette") {
    drawAngledDots(angleDeg + 15, "rgba(0, 174, 239, 0.88)", "multiply", (r, g, b) => {
      const k = 1 - Math.max(r, g, b);
      return k >= 0.99 ? 0 : (1 - r - k) / (1 - k);
    });
    drawAngledDots(angleDeg + 75, "rgba(236, 0, 140, 0.88)", "multiply", (r, g, b) => {
      const k = 1 - Math.max(r, g, b);
      return k >= 0.99 ? 0 : (1 - g - k) / (1 - k);
    });
    drawAngledDots(angleDeg + 0, "rgba(255, 242, 0, 0.90)", "multiply", (r, g, b) => {
      const k = 1 - Math.max(r, g, b);
      return k >= 0.99 ? 0 : (1 - b - k) / (1 - k);
    });
    drawAngledDots(angleDeg + 45, "rgba(24, 24, 28, 0.88)", "multiply", (r, g, b) => {
      return 1 - Math.max(r, g, b);
    });
  } else if (style === "mono-dots") {
    drawAngledDots(angleDeg + 45, ink1Hex, "source-over", (r, g, b) => {
      return 1 - (0.299 * r + 0.587 * g + 0.114 * b);
    });
  } else if (style === "scan-lines") {
    drawAngledDots(
      angleDeg,
      ink1Hex,
      "source-over",
      (r, g, b) => 1 - (0.299 * r + 0.587 * g + 0.114 * b),
      true
    );
  } else {
    // 2-Color Risograph Duotone print screen
    drawAngledDots(angleDeg + 18, ink1Hex, "multiply", (r, g, b) => {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      return Math.max(0, Math.min(1, (0.72 - lum) * 1.45));
    });
    drawAngledDots(angleDeg + 62, ink2Hex, "multiply", (r, g, b) => {
      const warm = (r - b) * 0.5 + 0.5;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      return Math.max(0, Math.min(1, (1 - lum) * 0.65 + (warm - 0.35) * 0.6));
    });
  }
  ctx.restore();
}

interface ProceduralStudioDialogProps {
  open: boolean;
  initialTab?: ProceduralTab;
  workerSession: string;
  documentId: string | null;
  incarnation: number | null;
  docWidth: number;
  docHeight: number;
  layer: LayerNode | null;
  busy: boolean;
  onClose: () => void;
  onCommitLayer: (rgba: Uint8Array, w: number, h: number, layerName: string) => Promise<void>;
}

export const ProceduralStudioDialog: React.FC<ProceduralStudioDialogProps> = ({
  open,
  initialTab = "mesh",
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
  const meshCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const halfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const srcLayerRef = useRef<{ w: number; h: number; rgba: Uint8ClampedArray } | null>(null);

  const [tab, setTab] = useState<ProceduralTab>(initialTab);
  const [meshBg, setMeshBg] = useState(MESH_PRESETS[0].bg);
  const [nodes, setNodes] = useState<MeshNode[]>(() =>
    MESH_PRESETS[0].nodes.map((n, i) => ({ ...n, id: `n-${i}` }))
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string>("n-0");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [grain, setGrain] = useState(0.18);

  const [halfStyle, setHalfStyle] = useState<HalftoneStyle>("cmyk-rosette");
  const [pitch, setPitch] = useState(10);
  const [angleDeg, setAngleDeg] = useState(15);
  const [contrast, setContrast] = useState(1.1);
  const [paperHex, setPaperHex] = useState("#f8f5ee");
  const [ink1Hex, setInk1Hex] = useState("#1d4ed8");
  const [ink2Hex, setInk2Hex] = useState("#f43f5e");
  const [loadingLayer, setLoadingLayer] = useState(false);

  const previewW = 460;
  const previewH = Math.max(200, Math.min(340, Math.round((docHeight / Math.max(1, docWidth)) * previewW)));

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (!open) {
      if (dlg.open) dlg.close();
      return;
    }
    setTab(initialTab);
    if (!dlg.open) dlg.showModal();
    if (documentId && incarnation !== null && layer) {
      setLoadingLayer(true);
      void layerExportPngBytes(documentId, incarnation, workerSession, layer.id)
        .then(async (res) => {
          const blob = new Blob([res.png.slice().buffer], { type: "image/png" });
          const bmp = await createImageBitmap(blob);
          const c = document.createElement("canvas");
          c.width = bmp.width;
          c.height = bmp.height;
          const ctx = c.getContext("2d")!;
          ctx.drawImage(bmp, 0, 0);
          srcLayerRef.current = {
            w: bmp.width,
            h: bmp.height,
            rgba: ctx.getImageData(0, 0, bmp.width, bmp.height).data,
          };
          bmp.close();
        })
        .catch(() => {
          srcLayerRef.current = null;
        })
        .finally(() => setLoadingLayer(false));
    }
  }, [open, initialTab, workerSession, documentId, incarnation, layer?.id]);

  // Render Mesh preview
  useEffect(() => {
    if (!open || tab !== "mesh") return;
    const canvas = meshCanvasRef.current;
    if (!canvas) return;
    const rw = Math.max(120, Math.round(previewW * 0.55));
    const rh = Math.max(90, Math.round(previewH * 0.55));
    canvas.width = rw;
    canvas.height = rh;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const rgba = renderMeshRgba(rw, rh, meshBg, nodes, grain);
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), rw, rh), 0, 0);
  }, [open, tab, meshBg, nodes, grain, previewW, previewH]);

  // Render Halftone preview
  useEffect(() => {
    if (!open || tab !== "halftone") return;
    const canvas = halfCanvasRef.current;
    if (!canvas) return;
    canvas.width = previewW;
    canvas.height = previewH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const src = srcLayerRef.current;
    if (src) {
      renderHalftoneOnCanvas(
        ctx,
        src.w,
        src.h,
        src.rgba,
        previewW,
        previewH,
        halfStyle,
        pitch,
        angleDeg,
        paperHex,
        ink1Hex,
        ink2Hex,
        contrast
      );
    } else {
      // Fallback preview from mesh gradient if layer hasn't loaded yet
      const fallbackRgba = renderMeshRgba(160, 120, meshBg, nodes, 0);
      renderHalftoneOnCanvas(
        ctx,
        160,
        120,
        fallbackRgba,
        previewW,
        previewH,
        halfStyle,
        pitch,
        angleDeg,
        paperHex,
        ink1Hex,
        ink2Hex,
        contrast
      );
    }
  }, [open, tab, halfStyle, pitch, angleDeg, contrast, paperHex, ink1Hex, ink2Hex, loadingLayer, previewW, previewH, meshBg, nodes]);

  if (!open) return null;

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) ?? nodes[0];

  const handleMeshPointer = (e: React.PointerEvent<HTMLDivElement>, activeId: string) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / Math.max(1, rect.height)));
    setNodes((prev) => prev.map((n) => (n.id === activeId ? { ...n, x: nx, y: ny } : n)));
  };

  const handleCommit = async () => {
    const outW = Math.max(16, Math.min(4096, docWidth || 1024));
    const outH = Math.max(16, Math.min(4096, docHeight || 1024));
    if (tab === "mesh") {
      // Render at up to 1400px internally and upscale crisply via smooth bilinear if huge
      const rw = Math.min(outW, 1280);
      const rh = Math.min(outH, 1280);
      const raw = renderMeshRgba(rw, rh, meshBg, nodes, grain);
      const c1 = document.createElement("canvas");
      c1.width = rw;
      c1.height = rh;
      c1.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(raw), rw, rh), 0, 0);
      if (rw === outW && rh === outH) {
        await onCommitLayer(new Uint8Array(raw.buffer), outW, outH, "Mesh Gradient");
      } else {
        const c2 = document.createElement("canvas");
        c2.width = outW;
        c2.height = outH;
        const ctx2 = c2.getContext("2d")!;
        ctx2.imageSmoothingQuality = "high";
        ctx2.drawImage(c1, 0, 0, outW, outH);
        const scaled = ctx2.getImageData(0, 0, outW, outH).data;
        await onCommitLayer(new Uint8Array(scaled.buffer), outW, outH, "Mesh Gradient");
      }
      onClose();
      return;
    }

    const c = document.createElement("canvas");
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext("2d")!;
    const src = srcLayerRef.current;
    const scaledPitch = Math.max(5, Math.round(pitch * (outW / previewW)));
    if (src) {
      renderHalftoneOnCanvas(
        ctx,
        src.w,
        src.h,
        src.rgba,
        outW,
        outH,
        halfStyle,
        scaledPitch,
        angleDeg,
        paperHex,
        ink1Hex,
        ink2Hex,
        contrast
      );
    } else {
      const fallbackRgba = renderMeshRgba(200, 150, meshBg, nodes, 0);
      renderHalftoneOnCanvas(
        ctx,
        200,
        150,
        fallbackRgba,
        outW,
        outH,
        halfStyle,
        scaledPitch,
        angleDeg,
        paperHex,
        ink1Hex,
        ink2Hex,
        contrast
      );
    }
    const imgData = ctx.getImageData(0, 0, outW, outH).data;
    const label =
      halfStyle === "cmyk-rosette"
        ? "CMYK Halftone"
        : halfStyle === "risograph"
        ? "Risograph Print"
        : halfStyle === "scan-lines"
        ? "Print Scanlines"
        : "Mono Halftone";
    await onCommitLayer(new Uint8Array(imgData.buffer), outW, outH, label);
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 820, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="procedural-studio-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="procedural-studio-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Palette size={17} weight="duotone" aria-hidden="true" />
          Mesh Gradient &amp; Halftone / Risograph Print Studio
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Procedural Studio" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="segmented-control" style={{ maxWidth: 420 }}>
          <button type="button" className={tab === "mesh" ? "active" : ""} onClick={() => setTab("mesh")}>
            <Palette size={13} aria-hidden="true" /> Organic Mesh Gradient
          </button>
          <button type="button" className={tab === "halftone" ? "active" : ""} onClick={() => setTab("halftone")}>
            <DotsNine size={13} aria-hidden="true" /> Halftone &amp; Risograph
          </button>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 290px", gap: 14, alignItems: "start" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {tab === "mesh" ? (
              <div
                style={{
                  position: "relative",
                  width: previewW,
                  height: previewH,
                  borderRadius: 10,
                  overflow: "hidden",
                  border: "1px solid var(--border-strong)",
                  cursor: draggingId ? "grabbing" : "default",
                  userSelect: "none",
                }}
                onPointerMove={(e) => {
                  if (draggingId) handleMeshPointer(e, draggingId);
                }}
                onPointerUp={() => setDraggingId(null)}
                onPointerLeave={() => setDraggingId(null)}
              >
                <canvas
                  ref={meshCanvasRef}
                  style={{ width: "100%", height: "100%", display: "block" }}
                />
                {nodes.map((node) => (
                  <button
                    key={node.id}
                    type="button"
                    aria-label={`Drag mesh gradient node ${node.color}`}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSelectedNodeId(node.id);
                      setDraggingId(node.id);
                    }}
                    style={{
                      position: "absolute",
                      left: `${node.x * 100}%`,
                      top: `${node.y * 100}%`,
                      transform: "translate(-50%, -50%)",
                      width: node.id === selectedNodeId ? 24 : 18,
                      height: node.id === selectedNodeId ? 24 : 18,
                      borderRadius: "50%",
                      background: node.color,
                      border: node.id === selectedNodeId ? "3px solid #fff" : "2px solid rgba(255,255,255,0.85)",
                      boxShadow: "0 2px 10px rgba(0,0,0,0.65)",
                      cursor: "grab",
                      padding: 0,
                    }}
                  />
                ))}
              </div>
            ) : (
              <div
                style={{
                  width: previewW,
                  height: previewH,
                  borderRadius: 10,
                  overflow: "hidden",
                  border: "1px solid var(--border-strong)",
                  background: "#111",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <canvas
                  ref={halfCanvasRef}
                  style={{ width: "100%", height: "100%", display: "block" }}
                />
              </div>
            )}
            <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
              {tab === "mesh"
                ? "Drag any color orb directly on the canvas to sculpt the organic mesh gradient. Outputs full document resolution."
                : loadingLayer
                ? "Sampling active layer…"
                : "Live print-screen preview over your active layer. Renders crisp non-destructive layer at full resolution."}
            </div>
          </div>

          <div className="enhance-card" style={{ gap: 10 }}>
            {tab === "mesh" ? (
              <>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--ink-secondary)", textTransform: "uppercase" }}>
                  Studio Palettes
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                  {MESH_PRESETS.map((p) => (
                    <button
                      key={p.name}
                      type="button"
                      className="btn-ghost"
                      style={{ fontSize: 11, padding: "5px 8px" }}
                      onClick={() => {
                        setMeshBg(p.bg);
                        const next = p.nodes.map((n, i) => ({ ...n, id: `n-${Date.now()}-${i}` }));
                        setNodes(next);
                        setSelectedNodeId(next[0].id);
                      }}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>

                <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
                  <span>Canvas Base Color</span>
                  <input type="color" value={meshBg} onChange={(e) => setMeshBg(e.target.value)} />
                </label>

                {selectedNode && (
                  <div style={{ padding: 8, borderRadius: 8, background: "rgba(255,255,255,0.03)", border: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
                      <strong>Selected Orb</strong>
                      <input
                        type="color"
                        value={selectedNode.color}
                        onChange={(e) =>
                          setNodes((prev) =>
                            prev.map((n) => (n.id === selectedNode.id ? { ...n, color: e.target.value } : n))
                          )
                        }
                      />
                    </div>
                    <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 11 }}>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span>Spread Radius</span>
                        <strong>{Math.round(selectedNode.radius * 100)}%</strong>
                      </div>
                      <input
                        type="range"
                        min={0.3}
                        max={1.2}
                        step={0.04}
                        value={selectedNode.radius}
                        onChange={(e) =>
                          setNodes((prev) =>
                            prev.map((n) => (n.id === selectedNode.id ? { ...n, radius: Number(e.target.value) } : n))
                          )
                        }
                      />
                    </label>
                  </div>
                )}

                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={nodes.length >= 8}
                    onClick={() => {
                      const id = `n-${Date.now()}`;
                      setNodes((prev) => [...prev, { id, x: 0.5, y: 0.5, color: "#38bdf8", radius: 0.65 }]);
                      setSelectedNodeId(id);
                    }}
                    style={{ flex: 1 }}
                  >
                    <Plus size={12} aria-hidden="true" /> Add Orb
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={nodes.length <= 2}
                    onClick={() => {
                      const next = nodes.filter((n) => n.id !== selectedNodeId);
                      setNodes(next);
                      setSelectedNodeId(next[0]?.id ?? "");
                    }}
                  >
                    <Trash size={12} aria-hidden="true" /> Remove
                  </button>
                </div>

                <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>Anti-Banding Film Grain</span>
                    <strong>{Math.round(grain * 100)}%</strong>
                  </div>
                  <input type="range" min={0} max={0.6} step={0.02} value={grain} onChange={(e) => setGrain(Number(e.target.value))} />
                </label>
              </>
            ) : (
              <>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--ink-secondary)", textTransform: "uppercase" }}>
                  Print Screen Style
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                  {(
                    [
                      ["cmyk-rosette", "CMYK Rosette"],
                      ["risograph", "2-Ink Risograph"],
                      ["mono-dots", "Pop-Art Dots"],
                      ["scan-lines", "Print Lines"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={halfStyle === id ? "btn-primary" : "btn-ghost"}
                      style={{ fontSize: 11, padding: "5px 8px" }}
                      onClick={() => setHalfStyle(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>Screen Pitch (Dot Size)</span>
                    <strong>{pitch} px</strong>
                  </div>
                  <input type="range" min={5} max={26} step={1} value={pitch} onChange={(e) => setPitch(Number(e.target.value))} />
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>Screen Angle</span>
                    <strong>{angleDeg}°</strong>
                  </div>
                  <input type="range" min={0} max={90} step={1} value={angleDeg} onChange={(e) => setAngleDeg(Number(e.target.value))} />
                </label>

                <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>Ink Density / Contrast</span>
                    <strong>{contrast.toFixed(2)}×</strong>
                  </div>
                  <input type="range" min={0.5} max={2.0} step={0.05} value={contrast} onChange={(e) => setContrast(Number(e.target.value))} />
                </label>

                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", paddingTop: 4 }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11 }}>
                    Paper <input type="color" value={paperHex} onChange={(e) => setPaperHex(e.target.value)} />
                  </label>
                  {halfStyle !== "cmyk-rosette" && (
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11 }}>
                      Ink A <input type="color" value={ink1Hex} onChange={(e) => setInk1Hex(e.target.value)} />
                    </label>
                  )}
                  {halfStyle === "risograph" && (
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11 }}>
                      Ink B <input type="color" value={ink2Hex} onChange={(e) => setInk2Hex(e.target.value)} />
                    </label>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void handleCommit()}>
          <Sparkle size={14} weight="fill" aria-hidden="true" />
          {busy ? "Rendering…" : tab === "mesh" ? "Add Mesh Gradient Layer" : "Add Halftone Print Layer"}
        </button>
      </div>
    </dialog>
  );
};
