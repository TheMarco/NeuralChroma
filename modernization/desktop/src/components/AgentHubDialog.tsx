import React, { useCallback, useEffect, useRef, useState } from "react";
import type { useAgentServer } from "../useAgentServer";
import {
  ArrowsClockwise,
  Check,
  Copy,
  DownloadSimple,
  Eye,
  Key,
  Lightning,
  Play,
  PlugsConnected,
  Record as RecordIcon,
  ShieldCheck,
  StopCircle,
  Terminal,
  Trash,
  Wrench,
  X,
} from "@phosphor-icons/react";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import {
  DocumentSnapshot,
  ProvenanceEntry,
  RecordedSkillStep,
  SavedAgentSkill,
  agentDeleteSkill,
  agentExportProvenance,
  agentInstallMcpClient,
  agentListProvenance,
  agentListSkills,
  agentRenderAnnotatedPreview,
  agentRunSkill,
  agentSaveSkill,
  agentServerRotateToken,
} from "../protocol";

export type AgentHubTab = "mcp" | "skills" | "provenance";

interface AgentHubDialogProps {
  open: boolean;
  initialTab?: AgentHubTab;
  workerSession: string;
  documentId: string | null;
  incarnation: number | null;
  server: ReturnType<typeof useAgentServer>;
  onPortStarted: (port: number) => void;
  autoStartMcp?: boolean;
  onToggleAutoStartMcp?: (enabled: boolean) => void;
  isRecordingSkill: boolean;
  recordedSteps: RecordedSkillStep[];
  onToggleRecording: () => void;
  onClearRecordedSteps: () => void;
  onClose: () => void;
  onSnapshotUpdated?: (snapshot: DocumentSnapshot) => void;
}

const CORE_MCP_TOOLS = [
  { name: "neuralchroma_create_document", desc: "Create & open a new live canvas tab (width, height, bg, precision)" },
  { name: "neuralchroma_list_documents", desc: "List all open documents, dimensions, layer counts & active tab" },
  { name: "neuralchroma_activate_document", desc: "Switch active MCP target & UI tab by document ID or name" },
  { name: "neuralchroma_add_text", desc: "Live vector text (anchorX/Y, letterSpacing, lineSpacing, boxWidth, rotation, parentGroup)" },
  { name: "neuralchroma_list_fonts", desc: "Search installed Pango/system font families cleanly" },
  { name: "neuralchroma_add_shape", desc: "Vector shapes: rect, ellipse, line/arrow (x1/y1/x2/y2), polygon, SVG Bezier path, rotation, gradients, CAD hatches & dashes" },
  { name: "neuralchroma_fill_gradient", desc: "Multi-stop linear/radial/conical gradient onto layer, clipped new layer, or layer mask" },
  { name: "neuralchroma_apply_layer_style", desc: "Photoshop Layer Styles: drop/inner shadow, outer/inner glow, bevel, stroke, overlays" },
  { name: "neuralchroma_add_adjustment_layer", desc: "Independent clippable Curves, Levels, Exposure, Hue-Sat & Color Balance layers" },
  { name: "neuralchroma_draw_path", desc: "Native cubic Bezier or SVG path -> stroke, fill, selection, or vector mask" },
  { name: "neuralchroma_mask_from_selection", desc: "Apply current selection as non-destructive layer mask (feather, invert, replace)" },
  { name: "neuralchroma_group_layers", desc: "Group layers by name or ID into a named Layer Group (Cmd+G)" },
  { name: "neuralchroma_import_svg_as_layers", desc: "Native SVG-to-layers importer: <g> groups, vector shapes/gradients & live <text>" },
  { name: "neuralchroma_add_image_layer", desc: "Paste base64 PNG/JPEG/WebP as layer with parentGroup/clip/opacity (zero FS read)" },
  { name: "neuralchroma_apply_filter", desc: "Attach live GEGL/GIMP filter by layer name or 'active'" },
  { name: "neuralchroma_adjust_layer", desc: "Opacity, blend, clip, move, align/relativeTo, rotate, scale, reorder, rename, merge, delete" },
  { name: "neuralchroma_select_and_mask", desc: "Rect/ellipse/lasso/layer-alpha/all/clear/invert selections + subject/sky/bg masks" },
  { name: "neuralchroma_undo_redo", desc: "Undo or redo 1–20 steps with live GUI sync" },
  { name: "neuralchroma_sample_and_histogram", desc: "Sample pixel RGBA/hex + compute RGB/luminance histogram" },
  { name: "neuralchroma_describe_command", desc: "Schemas and examples for 174 native commands and 4 Vision shortcuts" },
  { name: "neuralchroma_export_preview", desc: "Return inline PNG/JPEG preview (sandboxed, zero FS write)" },
  { name: "neuralchroma_scene_graph", desc: "Compact JSON scene graph of layers, bounds, masks, text & filters" },
  { name: "neuralchroma_render_annotated", desc: "Set-of-Mark annotated preview PNG with numbered layer boxes" },
  { name: "neuralchroma_batch_execute", desc: "Multi-step GIMP commands returning per-step data, $lastLayer/$lastPath & atomic rollback" },
  { name: "neuralchroma_visual_diff", desc: "Execute steps & return Before|After PNG + changed-pixel %" },
  { name: "neuralchroma_vision_action", desc: "Apple Neural Engine / Metal (lift-subject, select-sky, super-res)" },
  { name: "neuralchroma_semantic_mask", desc: "Ground normalized [x,y,w,h] object box onto foreground matte" },
  { name: "neuralchroma_list_commands", desc: "List native commands and their permissions" },
  { name: "neuralchroma_provenance_report", desc: "C2PA-style edit & AI provenance ledger" },
];

const MCP_RESOURCES = [
  "neuralchroma://canvas/scene-graph.json",
  "neuralchroma://canvas/preview.png",
  "neuralchroma://reference/commands.json",
  "neuralchroma://provenance.json",
];

const MCP_PROMPTS = [
  "design_youtube_thumbnail",
  "retouch_portrait",
  "cinematic_color_grade",
  "clean_product_shot",
  "social_promo_banner",
];

export const AgentHubDialog: React.FC<AgentHubDialogProps> = ({
  open,
  initialTab = "mcp",
  workerSession,
  documentId,
  incarnation,
  server,
  onPortStarted,
  autoStartMcp = false,
  onToggleAutoStartMcp,
  isRecordingSkill,
  recordedSteps,
  onToggleRecording,
  onClearRecordedSteps,
  onClose,
  onSnapshotUpdated,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<AgentHubTab>(initialTab);
  const { status, pending, failure, refresh } = server;
  const [portDraft, setPortDraft] = useState<string | null>(null);
  const portInput = status?.running ? String(status.port) : portDraft ?? String(failure?.port ?? server.preferredPort);
  const [transportMode, setTransportMode] = useState<"stdio" | "http">("stdio");
  const [skills, setSkills] = useState<SavedAgentSkill[]>([]);
  const [provenance, setProvenance] = useState<ProvenanceEntry[]>([]);
  const [actorFilter, setActorFilter] = useState<"all" | "human" | "ai">("all");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Skill saving form
  const [skillName, setSkillName] = useState("");
  const [skillDesc, setSkillDesc] = useState("");

  // Set-of-Mark test preview
  const [somPreviewB64, setSomPreviewB64] = useState<string | null>(null);
  const [somLegendCount, setSomLegendCount] = useState<number>(0);

  const refreshAll = useCallback(async () => {
    void refresh();
    try {
      const [sk, prov] = await Promise.all([
        agentListSkills(),
        agentListProvenance(workerSession, documentId, incarnation),
      ]);
      setSkills(sk);
      setProvenance(prov);
    } catch {
      // Browser preview fallback
    }
  }, [workerSession, documentId, incarnation, refresh]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!open || !el) return;
    setTab(initialTab);
    setPortDraft(null);
    setBanner(null);
    setSomPreviewB64(null);
    if (!el.open) el.showModal();
    void refreshAll();
  }, [open, initialTab, refreshAll]);

  if (!open) return null;

  const dismiss = () => {
    // Let the browser restore focus before React removes the dialog.
    dialogRef.current?.close();
    onClose();
  };

  const port = Number(portInput);
  const validPort = /^\d+$/.test(portInput) && port >= 1024 && port <= 65535;
  const conflict = Boolean(failure?.port);
  const stateLabel = pending === "start" ? "STARTING…" : pending === "stop" ? "STOPPING…"
    : status?.running ? "LISTENING (127.0.0.1)"
    : failure?.port === port ? "PORT IN USE"
    : status ? "STOPPED" : failure ? "UNAVAILABLE" : "CHECKING…";
  const endpoint = status?.running ? status.endpoint : `http://127.0.0.1:${server.preferredPort}/mcp`;
  const authToken = status?.authToken ?? "<start-server-to-reveal-token>";
  const binaryPath = status?.binaryPath || "/Applications/NeuralChroma.app/Contents/MacOS/neuralchroma";

  const stdioConfig = JSON.stringify(
    {
      mcpServers: {
        neuralchroma: {
          command: binaryPath,
          args: ["--mcp-stdio"],
        },
      },
    },
    null,
    2
  );

  const httpConfig = JSON.stringify(
    {
      mcpServers: {
        neuralchroma: {
          type: "http",
          url: endpoint,
          headers: {
            Authorization: `Bearer ${authToken}`,
          },
        },
      },
    },
    null,
    2
  );

  const claudeCodeCli =
    transportMode === "stdio"
      ? `claude mcp add neuralchroma -- "${binaryPath}" --mcp-stdio`
      : `claude mcp add --transport http neuralchroma "${endpoint}" --header "Authorization: Bearer ${authToken}"`;

  const codexCli =
    transportMode === "stdio"
      ? `codex mcp add neuralchroma -- "${binaryPath}" --mcp-stdio`
      : `codex mcp add neuralchroma --url "${endpoint}"`;

  const copyText = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const handleRotateToken = async () => {
    setBusy(true);
    setBanner(null);
    try {
      await agentServerRotateToken();
      await refresh();
      setBanner({
        kind: "ok",
        text: "Rotated persistent Keychain bearer token live! Clients using --mcp-stdio pick up the new token automatically.",
      });
    } catch (e) {
      setBanner({ kind: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleInstallClient = async (client: "claude-desktop" | "cursor" | "windsurf" | "antigravity") => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await agentInstallMcpClient(client, transportMode);
      setBanner({ kind: "ok", text: res.message });
    } catch (e) {
      setBanner({ kind: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleServer = async () => {
    setBanner(null);
    const next = status?.running ? await server.change("stop") : await server.change("start", port);
    if (!next) return;
    if (next.running) onPortStarted(next.port);
    setPortDraft(null);
    setBanner({
      kind: "ok",
      text: next.running ? `Live MCP Server listening on ${next.endpoint} (127.0.0.1 loopback only).` : "NeuralChroma Local MCP Server stopped.",
    });
  };

  const handleTestSomPreview = async () => {
    if (!documentId || incarnation === null) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await agentRenderAnnotatedPreview({
        expectedSession: workerSession,
        document: documentId,
        incarnation,
        maxEdge: 768,
        annotate: true,
      });
      setSomPreviewB64(res.pngBase64);
      setSomLegendCount(res.legend.length);
    } catch (e) {
      setBanner({ kind: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSkill = async () => {
    if (!skillName.trim() || recordedSteps.length === 0) return;
    setBusy(true);
    setBanner(null);
    try {
      const slug = skillName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 36) || `skill_${Date.now()}`;
      await agentSaveSkill({
        id: slug,
        name: skillName.trim(),
        description: skillDesc.trim() || `Recorded ${recordedSteps.length}-step NeuralChroma workflow`,
        createdAtMs: Date.now(),
        steps: recordedSteps,
      });
      setSkillName("");
      setSkillDesc("");
      onClearRecordedSteps();
      await refreshAll();
      setBanner({
        kind: "ok",
        text: `Saved skill "${skillName.trim()}" and registered it as MCP tool skill_${slug}!`,
      });
    } catch (e) {
      setBanner({ kind: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleRunSkill = async (id: string, name: string) => {
    if (!documentId || incarnation === null) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await agentRunSkill(workerSession, documentId, incarnation, id);
      if (res.snapshot && onSnapshotUpdated) {
        onSnapshotUpdated(res.snapshot);
      }
      await refreshAll();
      setBanner({ kind: "ok", text: `Executed skill "${name}" (${res.executed} steps).` });
    } catch (e) {
      setBanner({ kind: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSkill = async (id: string) => {
    setBusy(true);
    try {
      await agentDeleteSkill(id);
      await refreshAll();
    } catch (e) {
      setBanner({ kind: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleExportProvenance = async () => {
    try {
      const dest = await saveFileDialog({
        defaultPath: `neuralchroma-provenance-${Date.now()}.c2pa.json`,
        filters: [{ name: "C2PA Provenance JSON", extensions: ["json"] }],
      });
      if (typeof dest === "string" && dest) {
        await agentExportProvenance(workerSession, documentId, incarnation, dest);
        setBanner({ kind: "ok", text: `Exported C2PA provenance ledger to ${dest.split("/").pop()}` });
      }
    } catch (e) {
      setBanner({ kind: "err", text: String(e) });
    }
  };

  const filteredProv = provenance.filter((e) => {
    if (actorFilter === "human") return e.actor === "human";
    if (actorFilter === "ai") return e.actor !== "human";
    return true;
  });

  const humanCount = provenance.filter((e) => e.actor === "human").length;
  const aiCount = provenance.length - humanCount;

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 760, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="agent-hub-title"
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <div className="dialog-header">
        <h2 id="agent-hub-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <PlugsConnected size={18} weight="duotone" aria-hidden="true" />
          NeuralChroma Agent Hub · Local MCP Server, Macro Skills &amp; Provenance
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Agent Hub" onClick={dismiss}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="agent-tab-bar" role="tablist" aria-label="Agent Hub sections">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "mcp"}
            className={`agent-tab-btn ${tab === "mcp" ? "is-active" : ""}`}
            onClick={() => setTab("mcp")}
          >
            <PlugsConnected size={14} aria-hidden="true" />
            <span>Local MCP Server</span>
            <span className={`agent-dot ${status?.running ? "is-live" : ""}`} />
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "skills"}
            className={`agent-tab-btn ${tab === "skills" ? "is-active" : ""}`}
            onClick={() => setTab("skills")}
          >
            <Wrench size={14} aria-hidden="true" />
            <span>Macro Skills ({skills.length})</span>
            {isRecordingSkill && <span className="agent-dot is-rec" />}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "provenance"}
            className={`agent-tab-btn ${tab === "provenance" ? "is-active" : ""}`}
            onClick={() => {
              setTab("provenance");
              void refreshAll();
            }}
          >
            <ShieldCheck size={14} aria-hidden="true" />
            <span>C2PA Provenance ({provenance.length})</span>
          </button>
        </div>

        {banner && (
          <div className={`agent-alert ${banner.kind === "err" ? "is-error" : "is-ok"}`}>
            {banner.text}
          </div>
        )}

        {tab === "mcp" && (
          <>
            {failure && (
              <div className="agent-alert is-error" role="alert">{failure.message}</div>
            )}
            <div className="enhance-card" style={{ gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className={`agent-status-pill ${status?.running ? "is-live" : ""}`} role="status">
                      {stateLabel}
                    </span>
                    {status?.running && <code style={{ fontSize: 12 }}>{endpoint}</code>}
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-secondary)", marginTop: 4 }}>
                    External coding &amp; AI agents (Claude Code, Codex, Cursor, Antigravity) can inspect your open canvas, run batch GIMP commands, and watch live canvas updates in real time.
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <label style={{ fontSize: 11.5, display: "flex", alignItems: "center", gap: 5 }}>
                    Port
                    <input
                      className="text-input"
                      style={{ width: 72 }}
                      value={portInput}
                      disabled={status?.running || !!pending}
                      aria-invalid={!validPort}
                      onChange={(e) => setPortDraft(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className={`btn ${status?.running ? "btn-secondary" : "btn-primary"}`}
                    disabled={busy || !!pending || (!status?.running && (!validPort || (!status && !failure)))}
                    onClick={() => void handleToggleServer()}
                  >
                    {status?.running ? "Stop Server" : failure?.port === port ? "Retry Start" : "Start Live MCP Server"}
                  </button>
                </div>
              </div>

              {!validPort && <div role="alert">Enter a port from 1024 to 65535.</div>}
              <div className="agent-stats-row">
                <div><strong>Requests:</strong> {status?.requestCount ?? 0}</div>
                <div><strong>Tools:</strong> {CORE_MCP_TOOLS.length + skills.length} ({skills.length} skills)</div>
                <div><strong>Resources / Prompts:</strong> {MCP_RESOURCES.length} / {MCP_PROMPTS.length}</div>
                <div><strong>Active Canvas:</strong> {!status?.running ? "Offline" : documentId ? "Synced Live" : "Ready (agent can create)"}</div>
              </div>

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, paddingTop: 4, borderTop: "1px solid var(--border-subtle)" }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={autoStartMcp}
                    onChange={(e) => onToggleAutoStartMcp?.(e.target.checked)}
                  />
                  <span>Auto-start Local MCP Server when NeuralChroma launches</span>
                </label>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 11, color: status?.tokenPersisted ? "#6ee7b7" : "var(--ink-secondary)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <Key size={12} aria-hidden="true" />
                    {status?.tokenPersisted ? "Token persisted in OS Keychain" : "Token initialized on start"}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    disabled={busy || !!pending || conflict}
                    onClick={() => void handleRotateToken()}
                    title="Generate a fresh 256-bit bearer token in OS Keychain immediately"
                  >
                    <ArrowsClockwise size={12} aria-hidden="true" /> Rotate Token
                  </button>
                </div>
              </div>
            </div>

            {!conflict && !pending && <div className="enhance-card" style={{ gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <div>
                  <strong style={{ fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <Lightning size={13} weight="fill" color="#facc15" aria-hidden="true" />
                    1-Click Client Setup (Zero-Config Agent DX 2.0)
                  </strong>
                  <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                    {transportMode === "http" ? (
                      <span style={{ color: "light-dark(#b45309, #fcd34d)" }}>
                        Note: Streamable HTTP mode writes a plaintext bearer token into the target client&apos;s config file (backed up first; <code>0600</code> on macOS/Linux). Prefer <code>--mcp-stdio</code> to keep tokens exclusively in your OS Keychain.
                      </span>
                    ) : (
                      <>
                        <code>--mcp-stdio</code> reads your persisted Keychain token &amp; active port automatically — zero tokens written to external config files!
                      </>
                    )}
                  </div>
                </div>
                <div className="segmented-control" role="radiogroup" aria-label="MCP transport mode">
                  <button type="button" className={transportMode === "stdio" ? "is-active" : ""} onClick={() => setTransportMode("stdio")}>
                    --mcp-stdio (Recommended)
                  </button>
                  <button type="button" className={transportMode === "http" ? "is-active" : ""} onClick={() => setTransportMode("http")}>
                    Streamable HTTP
                  </button>
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6 }}>
                <button type="button" className="btn btn-primary btn-xs" disabled={busy} onClick={() => void handleInstallClient("claude-desktop")}>
                  Install Claude Desktop
                </button>
                <button type="button" className="btn btn-primary btn-xs" disabled={busy} onClick={() => void handleInstallClient("cursor")}>
                  Install Cursor
                </button>
                <button type="button" className="btn btn-secondary btn-xs" disabled={busy} onClick={() => void handleInstallClient("windsurf")}>
                  Install Windsurf
                </button>
                <button type="button" className="btn btn-secondary btn-xs" disabled={busy} onClick={() => void handleInstallClient("antigravity")}>
                  Install Antigravity
                </button>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                <button type="button" className="btn btn-secondary btn-xs" style={{ justifyContent: "space-between" }} onClick={() => copyText("claude-cli", claudeCodeCli)}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <Terminal size={12} aria-hidden="true" /> Copy Claude Code CLI
                  </span>
                  <span>{copiedId === "claude-cli" ? "Copied!" : "claude mcp add"}</span>
                </button>
                <button type="button" className="btn btn-secondary btn-xs" style={{ justifyContent: "space-between" }} onClick={() => copyText("codex-cli", codexCli)}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <Terminal size={12} aria-hidden="true" /> Copy Codex CLI
                  </span>
                  <span>{copiedId === "codex-cli" ? "Copied!" : "codex mcp add"}</span>
                </button>
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                  Manual JSON snippet ({transportMode === "stdio" ? "Native --mcp-stdio bridge" : "Direct HTTP + Persistent Keychain Bearer Token"}):
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => copyText("manual-json", transportMode === "stdio" ? stdioConfig : httpConfig)}
                >
                  {copiedId === "manual-json" ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                  {copiedId === "manual-json" ? "Copied" : "Copy JSON"}
                </button>
              </div>
              <pre className="agent-code-pre">{transportMode === "stdio" ? stdioConfig : httpConfig}</pre>
            </div>}

            <div className="enhance-card" style={{ gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong style={{ fontSize: 11.5, textTransform: "uppercase", color: "var(--ink-secondary)" }}>
                  {CORE_MCP_TOOLS.length} Built-In Semantic &amp; Power Tools · {MCP_RESOURCES.length} Live Resources · {MCP_PROMPTS.length} Prompts
                </strong>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={busy || !documentId}
                  onClick={() => void handleTestSomPreview()}
                >
                  <Eye size={12} aria-hidden="true" /> Preview Set-of-Mark View
                </button>
              </div>
              <div className="agent-tools-grid" style={{ maxHeight: 205, overflowY: "auto" }}>
                {CORE_MCP_TOOLS.map((t) => (
                  <div key={t.name} className="agent-tool-chip">
                    <code>{t.name}</code>
                    <span>{t.desc}</span>
                  </div>
                ))}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 5, fontSize: 10.5, color: "var(--ink-secondary)", paddingTop: 4 }}>
                <strong>Resources:</strong>
                {MCP_RESOURCES.map((r) => (
                  <code key={r} style={{ fontSize: 10, padding: "1px 5px", borderRadius: 4, background: "rgba(255,255,255,0.05)" }}>{r}</code>
                ))}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 5, fontSize: 10.5, color: "var(--ink-secondary)" }}>
                <strong>Prompts:</strong>
                {MCP_PROMPTS.map((p) => (
                  <code key={p} style={{ fontSize: 10, padding: "1px 5px", borderRadius: 4, background: "rgba(56,189,248,0.12)", color: "#7dd3fc" }}>{p}</code>
                ))}
              </div>
              {somPreviewB64 && (
                <div className="agent-verify-card" style={{ marginTop: 6 }}>
                  <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                    What external Vision-LLM agents see via <code>neuralchroma_render_annotated</code> ({somLegendCount} marked layers):
                  </div>
                  <img
                    src={`data:image/png;base64,${somPreviewB64}`}
                    alt="Set-of-Mark annotated preview of the current canvas"
                    style={{ width: "100%", maxHeight: 200, objectFit: "contain", borderRadius: 6, background: "#090b10" }}
                  />
                </div>
              )}
            </div>
          </>
        )}

        {tab === "skills" && (
          <>
            <div className="enhance-card" style={{ gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div>
                  <strong style={{ fontSize: 13 }}>Macro Skill Recorder → Instant MCP Tool</strong>
                  <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
                    Record your edits on canvas, save as a named Skill, and NeuralChroma automatically publishes it as <code>skill_&lt;name&gt;</code> on the Local MCP Server!
                  </div>
                </div>
                <button
                  type="button"
                  className={`btn ${isRecordingSkill ? "btn-danger" : "btn-primary"}`}
                  onClick={onToggleRecording}
                >
                  {isRecordingSkill ? (
                    <>
                      <StopCircle size={15} weight="fill" aria-hidden="true" /> Stop Recording ({recordedSteps.length})
                    </>
                  ) : (
                    <>
                      <RecordIcon size={15} weight="fill" aria-hidden="true" /> Start Recording
                    </>
                  )}
                </button>
              </div>

              {recordedSteps.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ fontSize: 11.5, color: "#93C5FD" }}>
                    Captured {recordedSteps.length} step(s):{" "}
                    {recordedSteps.map((s) => s.label || s.command).slice(0, 5).join(" → ")}
                    {recordedSteps.length > 5 ? ` (+${recordedSteps.length - 5} more)` : ""}
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1.5fr auto auto", gap: 8 }}>
                    <input
                      className="text-input"
                      placeholder="Skill name (e.g. YouTube Thumbnail Pop)"
                      value={skillName}
                      onChange={(e) => setSkillName(e.target.value)}
                    />
                    <input
                      className="text-input"
                      placeholder="Short description for humans & AI agents…"
                      value={skillDesc}
                      onChange={(e) => setSkillDesc(e.target.value)}
                    />
                    <button type="button" className="btn btn-secondary" onClick={onClearRecordedSteps}>
                      Clear
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || !skillName.trim()}
                      onClick={() => void handleSaveSkill()}
                    >
                      Save Skill
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="enhance-card" style={{ gap: 6 }}>
              <strong style={{ fontSize: 11.5, textTransform: "uppercase", color: "var(--ink-secondary)" }}>
                Saved Reusable Skills ({skills.length})
              </strong>
              {skills.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                  No skills saved yet. Click <strong>Start Recording</strong> above, perform a few filters/LUTs/crops on your canvas, then come back to save!
                </div>
              ) : (
                skills.map((sk) => (
                  <div key={sk.id} className="agent-step-row">
                    <div>
                      <strong>{sk.name}</strong>{" "}
                      <code style={{ fontSize: 10.5, color: "#93C5FD" }}>MCP: skill_{sk.id}</code>
                      <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                        {sk.description} · {sk.steps.length} step{sk.steps.length === 1 ? "" : "s"}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-xs"
                        disabled={busy || !documentId}
                        onClick={() => void handleRunSkill(sk.id, sk.name)}
                      >
                        <Play size={12} weight="fill" aria-hidden="true" /> Run
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Delete skill ${sk.name}`}
                        onClick={() => void handleDeleteSkill(sk.id)}
                      >
                        <Trash size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {tab === "provenance" && (
          <div className="enhance-card" style={{ gap: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <div style={{ display: "flex", gap: 10, fontSize: 12 }}>
                <span><strong>Human Edits:</strong> {humanCount}</span>
                <span><strong>AI / Agent Actions:</strong> {aiCount}</span>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <div className="segmented-control" role="radiogroup" aria-label="Filter provenance actor">
                  <button type="button" className={actorFilter === "all" ? "is-active" : ""} onClick={() => setActorFilter("all")}>All</button>
                  <button type="button" className={actorFilter === "human" ? "is-active" : ""} onClick={() => setActorFilter("human")}>Human</button>
                  <button type="button" className={actorFilter === "ai" ? "is-active" : ""} onClick={() => setActorFilter("ai")}>AI / Agent</button>
                </div>
                <button type="button" className="btn btn-primary btn-xs" onClick={() => void handleExportProvenance()}>
                  <DownloadSimple size={13} aria-hidden="true" /> Export .c2pa.json
                </button>
              </div>
            </div>

            <div className="agent-prov-list scroller">
              {filteredProv.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--ink-secondary)", padding: 12 }}>
                  No recorded actions yet for this document. Every human tool stroke, Apple Vision neural mask, Vision-LLM edit, and MCP agent call is logged automatically.
                </div>
              ) : (
                [...filteredProv].reverse().map((e, i) => (
                  <div key={`${e.timestampMs}-${i}`} className="agent-prov-row">
                    <span className={`agent-actor-badge actor-${e.actor}`}>{e.actor}</span>
                    <code style={{ fontSize: 11 }}>{e.action}</code>
                    <span style={{ fontSize: 11.5, color: "var(--ink-secondary)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {e.detail || e.layerId || "—"}
                    </span>
                    <span style={{ fontSize: 10.5, color: "var(--ink-muted)", fontVariantNumeric: "tabular-nums" }}>
                      {new Date(e.timestampMs).toLocaleTimeString()}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" onClick={dismiss}>
          Close
        </button>
      </div>
    </dialog>
  );
};
