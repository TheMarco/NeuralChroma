import React, { useEffect, useRef, useState } from "react";
import {
  CheckCircle,
  DownloadSimple,
  FlowArrow,
  Play,
  Plus,
  Sparkle,
  Trash,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import {
  DirtyRect,
  DocumentSnapshot,
  LayerNode,
  docCommand,
  localPortraitRetouch,
  localVisionAction,
} from "../protocol";

type NodeKind =
  | "source"
  | "auto-enhance"
  | "lift-subject"
  | "exposure"
  | "blur"
  | "sharpen"
  | "dropshadow"
  | "portrait"
  | "vignette"
  | "output";

interface GraphNode {
  id: string;
  kind: NodeKind;
  title: string;
  x: number;
  y: number;
  accent: string;
  params: Record<string, number>;
  status?: "idle" | "running" | "done" | "error";
}

interface GraphEdge {
  id: string;
  from: string;
  to: string;
}

const NODE_LIBRARY: Array<{ kind: NodeKind; title: string; accent: string; defaultParams: Record<string, number> }> = [
  { kind: "auto-enhance", title: "ML Auto-Enhance", accent: "#a855f7", defaultParams: {} },
  { kind: "lift-subject", title: "Neural Subject Cutout", accent: "#ec4899", defaultParams: {} },
  { kind: "exposure", title: "Exposure Grade", accent: "#f59e0b", defaultParams: { exposure: 0.35, blackLevel: 0.01 } },
  { kind: "blur", title: "Gaussian Blur", accent: "#38bdf8", defaultParams: { stdDev: 4.5 } },
  { kind: "sharpen", title: "Micro-Sharpen", accent: "#10b981", defaultParams: { stdDev: 2.0, scale: 0.75 } },
  { kind: "dropshadow", title: "Studio Drop Shadow", accent: "#6366f1", defaultParams: { radius: 18, opacity: 0.48 } },
  { kind: "portrait", title: "Portrait Retouch AI", accent: "#f43f5e", defaultParams: { skinSmooth: 0.55, eyeBrighten: 0.45 } },
  { kind: "vignette", title: "Cinema Vignette", accent: "#0ea5e9", defaultParams: { radius: 0.78, softness: 0.55 } },
];

const GRAPH_TEMPLATES: Array<{ name: string; nodes: GraphNode[]; edges: GraphEdge[] }> = [
  {
    name: "Cinema Editorial Grade",
    nodes: [
      { id: "n-src", kind: "source", title: "Active Layer Input", x: 16, y: 145, accent: "#60a5fa", params: {} },
      { id: "n-enh", kind: "auto-enhance", title: "ML Auto-Enhance", x: 200, y: 65, accent: "#a855f7", params: {} },
      { id: "n-exp", kind: "exposure", title: "Exposure Grade", x: 375, y: 65, accent: "#f59e0b", params: { exposure: 0.3, blackLevel: 0.01 } },
      { id: "n-shp", kind: "sharpen", title: "Micro-Sharpen", x: 375, y: 225, accent: "#10b981", params: { stdDev: 1.8, scale: 0.7 } },
      { id: "n-out", kind: "output", title: "Live Canvas Output", x: 552, y: 145, accent: "#22c55e", params: {} },
    ],
    edges: [
      { id: "e1", from: "n-src", to: "n-enh" },
      { id: "e2", from: "n-enh", to: "n-exp" },
      { id: "e3", from: "n-exp", to: "n-shp" },
      { id: "e4", from: "n-shp", to: "n-out" },
    ],
  },
  {
    name: "Product Cutout + Shadow",
    nodes: [
      { id: "n-src", kind: "source", title: "Active Layer Input", x: 16, y: 145, accent: "#60a5fa", params: {} },
      { id: "n-cut", kind: "lift-subject", title: "Neural Subject Cutout", x: 196, y: 145, accent: "#ec4899", params: {} },
      { id: "n-shd", kind: "dropshadow", title: "Studio Drop Shadow", x: 376, y: 145, accent: "#6366f1", params: { radius: 22, opacity: 0.45 } },
      { id: "n-out", kind: "output", title: "Live Canvas Output", x: 552, y: 145, accent: "#22c55e", params: {} },
    ],
    edges: [
      { id: "e1", from: "n-src", to: "n-cut" },
      { id: "e2", from: "n-cut", to: "n-shd" },
      { id: "e3", from: "n-shd", to: "n-out" },
    ],
  },
  {
    name: "Portrait Studio Polish",
    nodes: [
      { id: "n-src", kind: "source", title: "Active Layer Input", x: 16, y: 145, accent: "#60a5fa", params: {} },
      { id: "n-por", kind: "portrait", title: "Portrait Retouch AI", x: 196, y: 95, accent: "#f43f5e", params: { skinSmooth: 0.55, eyeBrighten: 0.45 } },
      { id: "n-vig", kind: "vignette", title: "Cinema Vignette", x: 376, y: 195, accent: "#0ea5e9", params: { radius: 0.82, softness: 0.6 } },
      { id: "n-out", kind: "output", title: "Live Canvas Output", x: 552, y: 145, accent: "#22c55e", params: {} },
    ],
    edges: [
      { id: "e1", from: "n-src", to: "n-por" },
      { id: "e2", from: "n-por", to: "n-vig" },
      { id: "e3", from: "n-vig", to: "n-out" },
    ],
  },
];

function topologicalOrder(nodes: GraphNode[], edges: GraphEdge[]): GraphNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const indeg = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const adj = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    adj.get(e.from)!.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }
  const q: string[] = [];
  for (const [id, d] of indeg) {
    if (d === 0) q.push(id);
  }
  const out: GraphNode[] = [];
  while (q.length > 0) {
    const id = q.shift()!;
    const n = byId.get(id);
    if (n) out.push(n);
    for (const nxt of adj.get(id) ?? []) {
      const nd = (indeg.get(nxt) ?? 1) - 1;
      indeg.set(nxt, nd);
      if (nd === 0) q.push(nxt);
    }
  }
  return out;
}

interface NodeGraphDialogProps {
  open: boolean;
  workerSession: string;
  onProtocolFailure: (command: string, env: import("../protocol").Envelope<unknown>) => void;
  documentId: string | null;
  incarnation: number | null;
  layer: LayerNode | null;
  onClose: () => void;
  onSnapshotUpdated: (snap: DocumentSnapshot, dirty?: DirtyRect[]) => void;
}

export const NodeGraphDialog: React.FC<NodeGraphDialogProps> = ({
  open,
  onProtocolFailure,
  workerSession,
  documentId,
  incarnation,
  layer,
  onClose,
  onSnapshotUpdated,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [nodes, setNodes] = useState<GraphNode[]>(() => GRAPH_TEMPLATES[0].nodes.map((n) => ({ ...n, params: { ...n.params } })));
  const [edges, setEdges] = useState<GraphEdge[]>(() => GRAPH_TEMPLATES[0].edges.map((e) => ({ ...e })));
  const [selectedId, setSelectedId] = useState<string>("n-exp");
  const [wireFromId, setWireFromId] = useState<string | null>(null);
  const [dragState, setDragState] = useState<{ id: string; ox: number; oy: number } | null>(null);
  const [running, setRunning] = useState(false);
  const [runLog, setRunLog] = useState<string>("Ready — connect nodes or drag cards, then Run Graph Pipeline.");

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  }, [open]);

  if (!open) return null;

  const selectedNode = nodes.find((n) => n.id === selectedId) ?? null;

  const addNode = (spec: (typeof NODE_LIBRARY)[number]) => {
    const id = `n-${Date.now().toString(36)}`;
    const x = 220 + ((nodes.length * 64) % 360);
    const y = 70 + ((nodes.length * 48) % 210);
    setNodes((prev) => [
      ...prev,
      { id, kind: spec.kind, title: spec.title, x, y, accent: spec.accent, params: { ...spec.defaultParams }, status: "idle" },
    ]);
    // Auto-splice before Output if Output exists
    const outEdge = edges.find((e) => e.to === "n-out");
    if (outEdge) {
      setEdges((prev) => [
        ...prev.filter((e) => e.id !== outEdge.id),
        { id: `e-${Date.now()}-a`, from: outEdge.from, to: id },
        { id: `e-${Date.now()}-b`, from: id, to: "n-out" },
      ]);
    }
    setSelectedId(id);
  };

  const removeSelected = () => {
    if (!selectedNode || selectedNode.kind === "source" || selectedNode.kind === "output") return;
    const incoming = edges.filter((e) => e.to === selectedNode.id);
    const outgoing = edges.filter((e) => e.from === selectedNode.id);
    const remaining = edges.filter((e) => e.from !== selectedNode.id && e.to !== selectedNode.id);
    if (incoming.length === 1 && outgoing.length === 1) {
      remaining.push({ id: `e-bridge-${Date.now()}`, from: incoming[0].from, to: outgoing[0].to });
    }
    setEdges(remaining);
    setNodes((prev) => prev.filter((n) => n.id !== selectedNode.id));
    setSelectedId("n-src");
  };

  const handleConnectTo = (targetId: string) => {
    if (!wireFromId || wireFromId === targetId) {
      setWireFromId(null);
      return;
    }
    if (!edges.some((e) => e.from === wireFromId && e.to === targetId)) {
      setEdges((prev) => [...prev, { id: `e-${Date.now()}`, from: wireFromId, to: targetId }]);
    }
    setWireFromId(null);
  };

  const handleExportJson = () => {
    const payload = JSON.stringify({ schema: "neuralchroma-node-graph/v1", nodes, edges }, null, 2);
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "pipeline.neuralchroma-graph.json";
    a.click();
    URL.revokeObjectURL(url);
    setRunLog("Exported reusable pipeline.neuralchroma-graph.json");
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    void file.text().then((txt) => {
      try {
        const parsed = JSON.parse(txt) as { nodes?: GraphNode[]; edges?: GraphEdge[] };
        if (Array.isArray(parsed.nodes) && Array.isArray(parsed.edges)) {
          setNodes(parsed.nodes);
          setEdges(parsed.edges);
          setRunLog(`Loaded graph "${file.name}" (${parsed.nodes.length} nodes)`);
        }
      } catch {
        setRunLog("Invalid .neuralchroma-graph.json file.");
      }
    });
    e.target.value = "";
  };

  const handleRunGraph = async () => {
    if (!documentId || incarnation === null || !layer) {
      setRunLog("Open a document with an active raster layer first.");
      return;
    }
    const ordered = topologicalOrder(nodes, edges);
    setRunning(true);
    setNodes((prev) => prev.map((n) => ({ ...n, status: "idle" })));
    try {
      let executed = 0;
      for (const node of ordered) {
        setNodes((prev) => prev.map((n) => (n.id === node.id ? { ...n, status: "running" } : n)));
        setRunLog(`Executing node: ${node.title}…`);

        if (node.kind === "source" || node.kind === "output") {
          setNodes((prev) => prev.map((n) => (n.id === node.id ? { ...n, status: "done" } : n)));
          continue;
        }

        if (node.kind === "auto-enhance" || node.kind === "lift-subject") {
          const res = await localVisionAction({
            expectedSession: workerSession,
            document: documentId,
            incarnation,
            layerId: layer.id,
            action: node.kind === "auto-enhance" ? "auto-enhance" : "lift-subject",
          });
          if (res.staleConflict) {
            throw new Error(res.staleConflict.message);
          }
          if (!res.envelope?.ok) {
            if (res.envelope) onProtocolFailure(node.kind, res.envelope);
            throw new Error(res.envelope?.error?.message ?? `${node.title} failed`);
          }
          if (res.envelope.data?.snapshot) {
            onSnapshotUpdated(res.envelope.data.snapshot, res.envelope.data.dirtyRegions);
          }
          executed++;
        } else if (node.kind === "portrait") {
          const res = await localPortraitRetouch({
            expectedSession: workerSession,
            document: documentId,
            incarnation,
            layerId: layer.id,
            skinSmooth: node.params.skinSmooth ?? 0.55,
            eyeBrighten: node.params.eyeBrighten ?? 0.45,
            lipVibrance: 0.25,
          });
          if (!res.envelope?.ok) {
            if (res.envelope) onProtocolFailure(node.kind, res.envelope);
            throw new Error(res.envelope?.error?.message ?? "Portrait retouch failed");
          }
          if (res.envelope.data?.snapshot) {
            onSnapshotUpdated(res.envelope.data.snapshot, res.envelope.data.dirtyRegions);
          }
          executed++;
        } else {
          const opMap: Record<string, { op: string; props: Record<string, number> }> = {
            exposure: { op: "gegl:exposure", props: { exposure: node.params.exposure ?? 0.3, blackLevel: node.params.blackLevel ?? 0.01 } },
            blur: { op: "gegl:gaussian-blur", props: { stdDevX: node.params.stdDev ?? 4.5, stdDevY: node.params.stdDev ?? 4.5 } },
            sharpen: { op: "gegl:unsharp-mask", props: { stdDev: node.params.stdDev ?? 2.0, scale: node.params.scale ?? 0.75, threshold: 0 } },
            dropshadow: { op: "gegl:dropshadow", props: { x: 0, y: 8, radius: node.params.radius ?? 18, opacity: node.params.opacity ?? 0.48 } },
            vignette: { op: "gegl:vignette", props: { radius: node.params.radius ?? 0.78, softness: node.params.softness ?? 0.55, gamma: 2.0 } },
          };
          const spec = opMap[node.kind];
          if (spec) {
            // H16: Begin a real preview session before filter.commitLive and verify env.ok!
            const beg = await docCommand<{ previewId?: string }>(
              "filter.previewBegin",
              {
                expectedSession: workerSession,
                document: documentId,
                incarnation,
                arguments: { layerId: layer.id, operation: spec.op, name: node.title, properties: spec.props },
              }
            );
            if (!beg.ok || !beg.data?.previewId) {
              onProtocolFailure("filter.previewBegin", beg);
              throw new Error(beg.error?.message ?? `Failed starting ${node.title}`);
            }
            const env = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
              "filter.commitLive",
              {
                expectedSession: workerSession,
                document: documentId,
                incarnation,
                arguments: { previewId: beg.data.previewId },
              }
            );
            if (!env.ok) {
              onProtocolFailure("filter.commitLive", env);
              if (!env.uncertainOutcome && !env.error?.uncertainOutcome) {
                const aborted = await docCommand("filter.previewAbort", {
                  document: documentId, incarnation, expectedSession: workerSession,
                  arguments: { previewId: beg.data.previewId },
                });
                if (!aborted.ok) onProtocolFailure("filter.previewAbort", aborted);
              }
              throw new Error(env.error?.message ?? `Failed committing ${node.title}`);
            }
            if (env.data?.snapshot) {
              onSnapshotUpdated(env.data.snapshot, env.data.dirtyRegions);
            }
            executed++;
          }
        }
        setNodes((prev) => prev.map((n) => (n.id === node.id ? { ...n, status: "done" } : n)));
      }
      setRunLog(`Pipeline complete — executed ${executed} non-destructive graph node${executed === 1 ? "" : "s"}!`);
    } catch (err) {
      setRunLog(`Graph error: ${String(err)}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 1020, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="node-graph-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!running) onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="node-graph-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <FlowArrow size={17} weight="duotone" color="#38bdf8" aria-hidden="true" />
          Visual Node-Graph Compositor &amp; AI Pipeline
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Node-Graph Compositor" disabled={running} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {/* Toolbar */}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          {GRAPH_TEMPLATES.map((t) => (
            <button
              key={t.name}
              type="button"
              className="btn-ghost"
              style={{ fontSize: 11 }}
              onClick={() => {
                setNodes(t.nodes.map((n) => ({ ...n, params: { ...n.params }, status: "idle" })));
                setEdges(t.edges.map((e) => ({ ...e })));
                setSelectedId(t.nodes[1]?.id ?? "n-src");
              }}
            >
              {t.name}
            </button>
          ))}
          <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
            <button type="button" className="btn-ghost" style={{ fontSize: 11 }} onClick={handleExportJson}>
              <DownloadSimple size={13} aria-hidden="true" /> Save .neuralchroma-graph.json
            </button>
            <button type="button" className="btn-ghost" style={{ fontSize: 11 }} onClick={() => fileInputRef.current?.click()}>
              <UploadSimple size={13} aria-hidden="true" /> Load Graph
            </button>
            <input ref={fileInputRef} type="file" accept=".json" style={{ display: "none" }} onChange={handleImportJson} />
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 240px", gap: 12 }}>
          {/* Interactive DAG Canvas */}
          <div
            style={{
              position: "relative",
              height: 360,
              borderRadius: 10,
              border: "1px solid var(--border-strong)",
              background:
                "radial-gradient(rgba(148,163,184,0.16) 1px, transparent 1px) 0 0 / 20px 20px, #090c14",
              overflow: "hidden",
              userSelect: "none",
            }}
            onPointerMove={(e) => {
              if (!dragState) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const nx = Math.max(8, Math.min(rect.width - 178, e.clientX - rect.left - dragState.ox));
              const ny = Math.max(8, Math.min(rect.height - 64, e.clientY - rect.top - dragState.oy));
              setNodes((prev) => prev.map((n) => (n.id === dragState.id ? { ...n, x: nx, y: ny } : n)));
            }}
            onPointerUp={() => setDragState(null)}
            onPointerLeave={() => setDragState(null)}
          >
            {/* Bézier Noodle Wires */}
            <svg style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
              {edges.map((edge) => {
                const a = nodes.find((n) => n.id === edge.from);
                const b = nodes.find((n) => n.id === edge.to);
                if (!a || !b) return null;
                const x1 = a.x + 170;
                const y1 = a.y + 30;
                const x2 = b.x;
                const y2 = b.y + 30;
                const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
                const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
                return (
                  <g key={edge.id}>
                    <path d={d} fill="none" stroke="rgba(96,165,250,0.22)" strokeWidth={6} />
                    <path d={d} fill="none" stroke="#60a5fa" strokeWidth={2} />
                  </g>
                );
              })}
            </svg>

            {/* Draggable Nodes */}
            {nodes.map((node) => {
              const isSel = node.id === selectedId;
              return (
                <div
                  key={node.id}
                  onPointerDown={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setSelectedId(node.id);
                    setDragState({ id: node.id, ox: e.clientX - rect.left, oy: e.clientY - rect.top });
                  }}
                  style={{
                    position: "absolute",
                    left: node.x,
                    top: node.y,
                    width: 170,
                    borderRadius: 9,
                    background: "rgba(17, 22, 34, 0.94)",
                    border: isSel ? `1.5px solid ${node.accent}` : "1px solid rgba(255,255,255,0.14)",
                    boxShadow: isSel ? `0 0 0 2px ${node.accent}44, 0 8px 22px rgba(0,0,0,0.5)` : "0 6px 18px rgba(0,0,0,0.45)",
                    cursor: "grab",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "6px 9px",
                      borderBottom: "1px solid rgba(255,255,255,0.08)",
                      fontSize: 11,
                      fontWeight: 700,
                    }}
                  >
                    <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span style={{ width: 7, height: 7, borderRadius: "50%", background: node.accent }} />
                      {node.title}
                    </span>
                    {node.status === "done" && <CheckCircle size={13} color="#4ade80" weight="fill" aria-hidden="true" />}
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 8px", fontSize: 10, color: "var(--ink-secondary)" }}>
                    {node.kind !== "source" ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleConnectTo(node.id);
                        }}
                        style={{
                          padding: "2px 6px",
                          borderRadius: 999,
                          border: wireFromId ? "1px solid #38bdf8" : "1px solid rgba(255,255,255,0.16)",
                          background: wireFromId ? "rgba(56,189,248,0.22)" : "rgba(255,255,255,0.05)",
                          color: "#e2e8f0",
                          fontSize: 9.5,
                          cursor: "pointer",
                        }}
                      >
                        ● In
                      </button>
                    ) : (
                      <span>RGBA</span>
                    )}
                    {node.kind !== "output" ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setWireFromId(wireFromId === node.id ? null : node.id);
                        }}
                        style={{
                          padding: "2px 6px",
                          borderRadius: 999,
                          border: wireFromId === node.id ? "1px solid #fbbf24" : "1px solid rgba(255,255,255,0.16)",
                          background: wireFromId === node.id ? "rgba(251,191,36,0.25)" : "rgba(255,255,255,0.05)",
                          color: "#e2e8f0",
                          fontSize: 9.5,
                          cursor: "pointer",
                        }}
                      >
                        Out ●
                      </button>
                    ) : (
                      <span>Canvas</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right Node Inspector & Library */}
          <div className="enhance-card" style={{ gap: 9, maxHeight: 360, overflowY: "auto" }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "var(--ink-secondary)", textTransform: "uppercase" }}>
              Add Processing Node
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 4 }}>
              {NODE_LIBRARY.map((spec) => (
                <button
                  key={spec.kind}
                  type="button"
                  className="btn-ghost"
                  style={{ justifyContent: "flex-start", fontSize: 11, minHeight: 26, padding: "0 8px" }}
                  onClick={() => addNode(spec)}
                >
                  <Plus size={11} aria-hidden="true" />
                  <span style={{ width: 7, height: 7, borderRadius: "50%", background: spec.accent }} />
                  {spec.title}
                </button>
              ))}
            </div>

            {selectedNode && Object.keys(selectedNode.params).length > 0 && (
              <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ fontSize: 11, fontWeight: 700 }}>{selectedNode.title} Params</div>
                {Object.entries(selectedNode.params).map(([k, val]) => (
                  <label key={k} style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <span>{k}</span>
                      <strong>{val.toFixed(2)}</strong>
                    </div>
                    <input
                      type="range"
                      min={k === "exposure" ? -2 : 0}
                      max={k === "radius" ? 40 : k === "stdDev" ? 24 : 2}
                      step={0.05}
                      value={val}
                      onChange={(e) => {
                        const nv = Number(e.target.value);
                        setNodes((prev) =>
                          prev.map((n) => (n.id === selectedNode.id ? { ...n, params: { ...n.params, [k]: nv } } : n))
                        );
                      }}
                    />
                  </label>
                ))}
              </div>
            )}

            {selectedNode && selectedNode.kind !== "source" && selectedNode.kind !== "output" && (
              <button type="button" className="btn-ghost" style={{ fontSize: 11 }} onClick={removeSelected}>
                <Trash size={12} aria-hidden="true" /> Remove Selected Node
              </button>
            )}
          </div>
        </div>

        <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>{runLog}</div>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn-ghost" disabled={running} onClick={onClose}>
          Close
        </button>
        <button type="button" className="btn-primary" disabled={running || !documentId} onClick={() => void handleRunGraph()}>
          <Sparkle size={14} weight="fill" aria-hidden="true" />
          <Play size={12} weight="fill" aria-hidden="true" />
          {running ? "Executing Pipeline…" : "Run Graph Pipeline"}
        </button>
      </div>
    </dialog>
  );
};
