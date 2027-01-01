import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke as invokeHub } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowClockwise,
  ArrowSquareOut,
  CaretDown,
  CaretRight,
  CheckCircle,
  Code,
  CurrencyDollar,
  DiceFive,
  DownloadSimple,
  Eye,
  EyeSlash,
  FileImage,
  FlowArrow,
  FolderOpen,
  GearSix,
  Globe,
  Image as ImageIcon,
  Key,
  Lightning,
  LinkSimple,
  MagnifyingGlass,
  Play,
  PlugsConnected,
  Plus,
  SignIn,
  SignOut,
  Sparkle,
  Stack,
  Stop,
  TerminalWindow,
  Trash,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import {
  DirtyRect,
  DiscoveredLocalMcp,
  DocumentSnapshot,
  LayerNode,
  McpCanvasBinding,
  McpCanvasSource,
  McpConnectResult,
  McpImageFormat,
  McpOAuthSession,
  McpOutputAsset,
  McpRunJob,
  McpServerConfig,
  McpToolSpec,
  cancelMcpJob,
  cancelMcpOAuth,
  connectMcpServer,
  deleteMcpServer,
  discardMcpJob,
  getMcpOAuthStatus,
  importLocalMcpApps,
  importMcpServersJson,
  listMcpJobs,
  listMcpServers,
  openExternalUrl,
  quickAddMcpInput,
  readMcpAsset,
  runMcpTool,
  scanLocalMcpApps,
  signOutMcpOAuth,
  startMcpOAuth,
  upsertMcpServer,
} from "../protocol";
import { sanitizeInlineError } from "../utils/inlineError";
import { StudioSlider } from "./StudioSlider";
import { ScenarioGuidedStudio } from "./ScenarioGuidedStudio";
import { McpWorkflowChainsTab } from "./McpWorkflowChainsTab";
import {
  AiLayerSourceBinding,
  MARKETPLACE_CATEGORIES,
  MARKETPLACE_PROVIDERS,
  MarketplaceCategory,
  MarketplaceProvider,
  ContextAiRecommendation,
  classifyMcpField,
  defaultMcpImageFormat,
  effectiveMcpFieldSchema,
  estimateToolCost,
  extractUnifiedParams,
  formatUsd,
  getContextAwareAiRecommendations,
  getSessionSpend,
  recordSessionSpend,
} from "../utils/mcpIntelligence";

const GUIDED_TOOL_ID = "__guided__";

function serverSupportsGuidedStudio(tools: McpToolSpec[]): boolean {
  const names = new Set(tools.map((t) => t.name));
  return names.has("models_list") && names.has("model_schema_get") && names.has("model_run");
}

function classifyToolTier(tool: McpToolSpec): "creative" | "browse" | "meta" {
  const n = tool.name.toLowerCase();
  if (
    n.includes("tools_search") ||
    n.includes("tools_list") ||
    n.includes("tool_execute") ||
    n.startsWith("diagnostics") ||
    n.startsWith("feedback") ||
    n === "usage" ||
    n.startsWith("memory_") ||
    n.startsWith("skill_")
  ) {
    return "meta";
  }
  if (
    n === "model_run" ||
    n === "workflow_run" ||
    n.includes("generate") ||
    n.includes("upscale") ||
    n.includes("edit") ||
    n.includes("inpaint") ||
    n.includes("outpaint") ||
    n.includes("relight") ||
    n.includes("remove_bg") ||
    n.includes("background") ||
    n.includes("segment") ||
    n.includes("render") ||
    n.includes("portrait") ||
    n.includes("video") ||
    n.includes("create_") ||
    n.includes("style") ||
    n.includes("enhance") ||
    n.includes("prompt_spark")
  ) {
    return "creative";
  }
  return "browse";
}

function sortToolsForStudio(tools: McpToolSpec[]): {
  primary: McpToolSpec[];
  meta: McpToolSpec[];
} {
  const creative: McpToolSpec[] = [];
  const browse: McpToolSpec[] = [];
  const meta: McpToolSpec[] = [];
  for (const t of tools) {
    const tier = classifyToolTier(t);
    if (tier === "creative") creative.push(t);
    else if (tier === "browse") browse.push(t);
    else meta.push(t);
  }
  return { primary: [...creative, ...browse], meta };
}

function pickDefaultToolForServer(tools: McpToolSpec[]): string {
  if (tools.length === 0) return "";
  if (serverSupportsGuidedStudio(tools)) return GUIDED_TOOL_ID;
  const { primary, meta } = sortToolsForStudio(tools);
  return primary[0]?.name ?? meta[0]?.name ?? tools[0].name;
}

function summarizeDescription(desc: string): { summary: string; hasMore: boolean } {
  const clean = desc.trim();
  if (!clean) return { summary: "", hasMore: false };
  const firstPara = clean.split(/\n\s*\n/)[0].trim();
  if (firstPara.length <= 190 && firstPara.length === clean.length) {
    return { summary: firstPara, hasMore: false };
  }
  if (firstPara.length <= 190) {
    return { summary: firstPara, hasMore: true };
  }
  const period = firstPara.indexOf(". ", 55);
  if (period > 0 && period < 190) {
    return { summary: firstPara.slice(0, period + 1), hasMore: true };
  }
  return { summary: `${firstPara.slice(0, 175).trimEnd()}…`, hasMore: true };
}

interface McpStudioDialogProps {
  open: boolean;
  doc: DocumentSnapshot | null;
  activeLayer: LayerNode | null;
  servers: McpServerConfig[];
  initialServerId?: string | null;
  initialToolName?: string | null;
  onClose: () => void;
  onServersChanged: (servers: McpServerConfig[]) => void;
  onInsertAssetAsLayer: (
    job: McpRunJob,
    asset: McpOutputAsset,
    masked: boolean,
    recipeHint?: {
      prompt?: string;
      seed?: number | null;
      params?: Record<string, unknown>;
      costLabel?: string;
      sourceBinding?: AiLayerSourceBinding | null;
    }
  ) => Promise<string | null>;
  onProtocolFailure: (command: string, env: import("../protocol").Envelope<unknown>) => void;
  onApplySnapshot?: (snapshot: DocumentSnapshot, dirtyRegions?: DirtyRect[]) => void;
  onOpenAssetAsDocument: (asset: McpOutputAsset) => void;
  onOpenLocalComfy?: () => void;
}

const PROVIDER_PRESETS: MarketplaceProvider[] = MARKETPLACE_PROVIDERS;

const DEMO_DISCOVERED_LOCAL: DiscoveredLocalMcp[] = [
  {
    sourceApp: "Antigravity",
    configPath: "~/.gemini/antigravity/mcp_config.json",
    serverId: "scenario",
    name: "Scenario",
    providerHint: "scenario",
    transport: "http",
    endpointPreview: "https://mcp.scenario.com/mcp",
    alreadyConfigured: false,
  },
  {
    sourceApp: "Cursor",
    configPath: "~/.cursor/mcp.json",
    serverId: "fal",
    name: "fal.ai",
    providerHint: "fal",
    transport: "http",
    endpointPreview: "https://mcp.fal.ai/mcp-relay",
    alreadyConfigured: false,
  },
];

const JSON_PASTE_PLACEHOLDER = `{
  "mcpServers": {
    "magnific": {
      "url": "https://mcp.magnific.com"
    },
    "hedra": {
      "url": "https://mcp.hedra.com"
    }
  }
}`;

interface SchemaPropMeta {
  key: string;
  type: string;
  title: string;
  description: string;
  required: boolean;
  minLength?: number;
  enumValues?: (string | number | boolean)[];
  minimum?: number;
  maximum?: number;
  defaultValue?: unknown;
  format?: string;
  items?: Record<string, unknown>;
  isArray: boolean;
  imagePriority: number;
  isImageLike: boolean;
  isMaskLike: boolean;
  isPromptLike: boolean;
}

export function classifySchemaProperties(schema: Record<string, unknown>): SchemaPropMeta[] {
  const propsObj =
    schema && typeof schema.properties === "object" && schema.properties !== null
      ? (schema.properties as Record<string, Record<string, unknown>>)
      : {};
  const requiredSet = new Set(
    Array.isArray(schema?.required)
      ? (schema.required as unknown[]).filter((x): x is string => typeof x === "string")
      : []
  );

  return Object.entries(propsObj).map(([key, schema]) => {
    const def = effectiveMcpFieldSchema(schema ?? {});
    const rawType = Array.isArray(def.type)
      ? String(def.type.find((t) => t !== "null") ?? "string")
      : String(def.type ?? "string");
    const desc = typeof def.description === "string" ? def.description : "";
    const cls = classifyMcpField(key, def);
    const isMaskLike = cls.role === "mask";
    const isImageLike = cls.role === "image";
    const isPromptLike = cls.role === "prompt";

    const enumValues = Array.isArray(def.enum)
      ? def.enum.filter((v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")
      : undefined;

    return {
      key,
      type: rawType,
      title:
        typeof def.title === "string" && def.title.trim()
          ? def.title
          : key
              .replace(/[_-]+/g, " ")
              .replace(/\b\w/g, (c) => c.toUpperCase()),
      description: desc,
      required: requiredSet.has(key),
      minLength: typeof def.minLength === "number" ? def.minLength : undefined,
      enumValues,
      minimum: typeof def.minimum === "number" ? def.minimum : undefined,
      maximum: typeof def.maximum === "number" ? def.maximum : undefined,
      defaultValue: def.default,
      format: typeof def.format === "string" ? def.format : undefined,
      items: def.items && typeof def.items === "object" && !Array.isArray(def.items)
        ? effectiveMcpFieldSchema(def.items as Record<string, unknown>)
        : undefined,
      isArray: cls.isArray,
      imagePriority: cls.priority,
      isImageLike,
      isMaskLike,
      isPromptLike,
    };
  });
}

function preferredField(props: SchemaPropMeta[], role: "isImageLike" | "isMaskLike") {
  return props.reduce<SchemaPropMeta | undefined>((best, prop) =>
    prop[role] && (!best || prop.imagePriority > best.imagePriority) ? prop : best, undefined);
}

function StudioError({ message }: { message: string }) {
  const { visible, full } = sanitizeInlineError(message);
  return <span title={full}>{visible}</span>;
}

function JobMessages({ job }: { job: McpRunJob }) {
  return (
    <>
      {job.error && <p className="mcp-job-error"><StudioError message={job.error} /></p>}
      {!!job.warnings?.length && (
        <p className="mcp-job-error" style={{ color: "#fbbf24" }}>
          <StudioError message={job.warnings.join(" · ")} />
        </p>
      )}
    </>
  );
}

function rawFormArguments(values: Record<string, unknown>) {
  return JSON.stringify(Object.fromEntries(
    Object.entries(values).filter(([, value]) => value != null && value !== "")
  ), null, 2);
}

const AssetPreviewThumb: React.FC<{ asset: McpOutputAsset }> = ({ asset }) => {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) {
      setUrl(asset.path);
      return;
    }
    let alive = true;
    let objUrl: string | null = null;
    void readMcpAsset(asset.path)
      .then((bytes) => {
        if (!alive) return;
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const blob = new Blob([copy], { type: asset.mimeType || "image/png" });
        objUrl = URL.createObjectURL(blob);
        setUrl(objUrl);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [asset.mimeType, asset.path]);

  if (!url) {
    return (
      <div className="mcp-asset-placeholder">
        <ImageIcon size={20} weight="duotone" aria-hidden="true" />
      </div>
    );
  }
  return <img src={url} alt={asset.sourceLabel} className="mcp-asset-img" />;
};

interface ApiKeyPromptState {
  server: McpServerConfig;
  headerKey: string;
  headerPrefix: string;
  keysUrl?: string;
  placeholder: string;
  keyValue: string;
  showSecret: boolean;
}

interface EditorDraft {
  id: string;
  name: string;
  providerHint: string;
  transport: "http" | "stdio";
  url: string;
  command: string;
  argsText: string;
  headersText: string;
  envText: string;
  timeoutSeconds: number;
  allowPrivateNetwork: boolean;
}

function formatShellArgs(args: string[]): string {
  return args
    .map((a) =>
      a.length === 0 || /[\s"'\\]/.test(a)
        ? `"${a.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
        : a
    )
    .join(" ");
}

function parseShellArgs(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let escaping = false;
  let hasToken = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escaping) {
      cur += ch;
      escaping = false;
      hasToken = true;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      // Only treat backslash as an escape inside double quotes (for \" or \\) or when escaping
      // whitespace/quotes outside quotes, so unquoted Windows paths like C:\Tools\server.js stay intact!
      const next = text[i + 1];
      if (quote === '"' && (next === '"' || next === "\\")) {
        escaping = true;
        hasToken = true;
        continue;
      }
      if (!quote && (next === '"' || next === "'" || next === "\\" || (next !== undefined && /\s/.test(next)))) {
        escaping = true;
        hasToken = true;
        continue;
      }
      cur += ch;
      hasToken = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        out.push(cur);
        cur = "";
        hasToken = false;
      }
      continue;
    }
    cur += ch;
    hasToken = true;
  }
  if (escaping) cur += "\\";
  if (hasToken) out.push(cur);
  return out;
}

function mapToLines(map: Record<string, string>): string {
  return Object.entries(map)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

function linesToMap(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    const colon = line.indexOf(":");
    const sep =
      eq >= 0 && (colon < 0 || eq < colon) ? eq : colon >= 0 ? colon : -1;
    if (sep > 0) {
      const k = line.slice(0, sep).trim();
      const v = line.slice(sep + 1).trim();
      if (k) out[k] = v;
    }
  }
  return out;
}

function findPresetForServer(srv: McpServerConfig): MarketplaceProvider | undefined {
  return PROVIDER_PRESETS.find(
    (p) =>
      p.id === srv.id ||
      p.providerHint === srv.providerHint ||
      (srv.url && p.url.replace(/\/$/, "") === srv.url.replace(/\/$/, ""))
  );
}

export const McpStudioDialog: React.FC<McpStudioDialogProps> = ({
  open,
  doc,
  activeLayer,
  servers,
  initialServerId,
  initialToolName,
  onClose,
  onServersChanged,
  onInsertAssetAsLayer,
  onProtocolFailure,
  onApplySnapshot,
  onOpenAssetAsDocument,
  onOpenLocalComfy,
}) => {
  const ref = useRef<HTMLDialogElement | null>(null);
  const isTauri =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

  const hasReadyServer = servers.some((s) => s.cachedTools.length > 0);
  const [tab, setTab] = useState<"connect" | "run" | "chains" | "jobs">(
    hasReadyServer ? "run" : "connect"
  );
  const [hubReport, setHubReport] = useState("");
  const [marketCategory, setMarketCategory] = useState<MarketplaceCategory>("all");
  const [marketSearch, setMarketSearch] = useState("");
  const [sessionSpend, setSessionSpend] = useState(() => getSessionSpend());
  const [lastRunParamsByJob, setLastRunParamsByJob] = useState<
    Record<
      string,
      {
        prompt?: string;
        seed?: number | null;
        params?: Record<string, unknown>;
        costLabel?: string;
        sourceBinding?: AiLayerSourceBinding | null;
      }
    >
  >({});
  const [selectedServerId, setSelectedServerId] = useState<string>("");
  const [selectedToolName, setSelectedToolName] = useState<string>("");
  const [toolSearch, setToolSearch] = useState("");
  const [jobs, setJobs] = useState<McpRunJob[]>([]);
  const [busyServerId, setBusyServerId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{
    tone: "info" | "ok" | "err";
    text: string;
  } | null>(null);

  // Easy-connect states
  const [discoveredLocal, setDiscoveredLocal] = useState<DiscoveredLocalMcp[]>([]);
  const [scanningLocal, setScanningLocal] = useState(false);
  const [hasScannedLocal, setHasScannedLocal] = useState(false);
  const [importingLocal, setImportingLocal] = useState(false);
  const [quickInput, setQuickInput] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);
  const [oauthSession, setOauthSession] = useState<McpOAuthSession | null>(null);
  const [apiKeyPrompt, setApiKeyPrompt] = useState<ApiKeyPromptState | null>(null);

  // Power-user disclosure states (hidden by default!)
  const [showJsonPaste, setShowJsonPaste] = useState(false);
  const [jsonPasteText, setJsonPasteText] = useState("");
  const [editingServer, setEditingServer] = useState<EditorDraft | null>(null);

  // Dynamic tool form state
  const [formValues, setFormValues] = useState<Record<string, unknown>>({});
  const [bindings, setBindings] = useState<Record<string, McpCanvasBinding>>({});
  const [recommendation, setRecommendation] = useState<ContextAiRecommendation | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [showFullDocs, setShowFullDocs] = useState(false);
  const [showMetaTools, setShowMetaTools] = useState(false);
  const [rawJsonMode, setRawJsonMode] = useState(false);
  const [rawArgsText, setRawArgsText] = useState("{}");
  const [submitting, setSubmitting] = useState(false);

  const hasSelection = Boolean(doc?.selection && !doc.selection.empty);

  const activeServer = useMemo(
    () => servers.find((s) => s.id === selectedServerId) ?? servers[0] ?? null,
    [selectedServerId, servers]
  );

  const activeTools = activeServer?.cachedTools ?? [];
  const supportsPreparedUpload = activeTools.some((tool) => tool.name === "prepare_upload");
  const supportsGuided = useMemo(
    () => serverSupportsGuidedStudio(activeTools),
    [activeTools]
  );

  const { primaryTools, metaTools } = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    const list = !q
      ? activeTools
      : activeTools.filter(
          (t) =>
            t.name.toLowerCase().includes(q) ||
            (t.title ?? "").toLowerCase().includes(q) ||
            t.description.toLowerCase().includes(q)
        );
    const sorted = sortToolsForStudio(list);
    return { primaryTools: sorted.primary, metaTools: sorted.meta };
  }, [activeTools, toolSearch]);

  const isGuidedSelected = supportsGuided && selectedToolName === GUIDED_TOOL_ID;

  const activeTool: McpToolSpec | null = useMemo(() => {
    if (isGuidedSelected) return null;
    return (
      activeTools.find((t) => t.name === selectedToolName) ??
      primaryTools[0] ??
      activeTools[0] ??
      null
    );
  }, [activeTools, isGuidedSelected, primaryTools, selectedToolName]);

  const schemaProps = useMemo(
    () => (activeTool ? classifySchemaProperties(activeTool.inputSchema) : []),
    [activeTool]
  );

  const unimportedLocal = useMemo(
    () => (Array.isArray(discoveredLocal) ? discoveredLocal : []).filter((d) => !d.alreadyConfigured),
    [discoveredLocal]
  );

  const openBrowserUrl = useCallback(
    async (url: string) => {
      if (isTauri) {
        await openExternalUrl(url).catch((e) =>
          setStatusMsg({ tone: "err", text: String(e) })
        );
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    },
    [isTauri]
  );

  // Sync dialog open/close + scan local AI apps for 1-click import
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open) {
      if (!el.open) el.showModal();
      setStatusMsg(null);
      if (initialServerId) {
        setSelectedServerId(initialServerId);
        setTab("run");
      } else if (servers.some((s) => s.cachedTools.length > 0)) {
        setTab("run");
        if (!selectedServerId && servers[0]) {
          setSelectedServerId(servers[0].id);
        }
      } else {
        setTab("connect");
      }
      if (initialToolName) {
        setSelectedToolName(initialToolName);
      }
      if (isTauri) {
        void listMcpJobs().then(setJobs).catch(() => {});
        // Security (#1): do NOT automatically read other AI apps' MCP configs on dialog open.
        // Users trigger local discovery explicitly via the "Scan Local AI Apps" button.
      } else {
        setDiscoveredLocal([]);
      }
    } else if (el.open) {
      el.close();
    }
  }, [initialServerId, initialToolName, isTauri, open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep selected server/tool valid when server list mutates (always prefer Guided or #1 Creative tool!)
  useEffect(() => {
    if (!activeServer) return;
    if (selectedServerId !== activeServer.id) {
      setSelectedServerId(activeServer.id);
    }
    const validGuided =
      selectedToolName === GUIDED_TOOL_ID &&
      serverSupportsGuidedStudio(activeServer.cachedTools);
    const validDirect = activeServer.cachedTools.some(
      (t) => t.name === selectedToolName
    );
    if (activeServer.cachedTools.length > 0 && !validGuided && !validDirect) {
      setSelectedToolName(pickDefaultToolForServer(activeServer.cachedTools));
    }
  }, [activeServer, selectedServerId, selectedToolName]);

  // Reset form defaults + smart Canvas Source Binders when active tool changes
  useEffect(() => {
    setFieldErrors({});
    setShowFullDocs(false);
    if (!activeTool) {
      setFormValues({});
      setBindings({});
      setRawArgsText("{}");
      return;
    }
    const defaults: Record<string, unknown> = {};
    const autoBind: Record<string, McpCanvasBinding> = {};
    const image = doc && preferredField(schemaProps, "isImageLike");
    const mask = hasSelection && preferredField(schemaProps, "isMaskLike");
    if (image) {
      autoBind[image.key] = {
        source: hasSelection ? "selection-crop" : "full-canvas",
        format: defaultMcpImageFormat(image, supportsPreparedUpload),
      };
    }
    if (mask) {
      autoBind[mask.key] = {
        source: "selection-mask",
        format: defaultMcpImageFormat(mask, supportsPreparedUpload),
      };
    }
    for (const prop of schemaProps) {
      if (autoBind[prop.key]) continue;
      if (prop.defaultValue === null || prop.isImageLike || prop.isMaskLike) {
        defaults[prop.key] = "";
      } else if (prop.type === "object") {
        defaults[prop.key] =
          prop.defaultValue !== undefined
            ? JSON.stringify(prop.defaultValue, null, 2)
            : "{}";
      } else if (prop.type === "array") {
        defaults[prop.key] =
          prop.defaultValue !== undefined
            ? JSON.stringify(prop.defaultValue)
            : "[]";
      } else if (prop.defaultValue !== undefined) {
        defaults[prop.key] = prop.defaultValue;
      } else if (prop.required && prop.enumValues && prop.enumValues.length > 0) {
        defaults[prop.key] = prop.enumValues[0];
      } else if (prop.required && prop.type === "boolean") {
        defaults[prop.key] = false;
      } else if (prop.required && (prop.type === "number" || prop.type === "integer")) {
        defaults[prop.key] = prop.minimum ?? 1;
      } else {
        defaults[prop.key] = "";
      }
    }
    setFormValues(defaults);
    setBindings(autoBind);
    setRawArgsText(rawFormArguments(defaults));
  }, [activeTool?.name, activeServer?.id, doc?.document, hasSelection, supportsPreparedUpload]); // eslint-disable-line react-hooks/exhaustive-deps

  // Apply suggestions after switching tools so the form reset cannot overwrite them.
  useEffect(() => {
    if (!recommendation || activeServer?.id !== recommendation.matchedServerId ||
        activeTool?.name !== recommendation.matchedToolName) return;
    const { promptKey } = extractUnifiedParams(activeTool.inputSchema);
    if (promptKey) {
      setFormValues((prev) => ({ ...prev, [promptKey]: prev[promptKey] || recommendation.promptHint }));
    }
    const image = doc && preferredField(schemaProps, "isImageLike");
    if (image) {
      setBindings((prev) => ({
        ...prev,
        [image.key]: {
          source: recommendation.bindingSource,
          format: prev[image.key]?.format ?? defaultMcpImageFormat(image, supportsPreparedUpload),
        },
      }));
    }
    setRecommendation(null);
  }, [recommendation, activeServer?.id, activeTool, doc, schemaProps, supportsPreparedUpload]);

  // Poll background MCP generation jobs while running
  useEffect(() => {
    if (!open || !isTauri) return;
    const anyRunning = jobs.some((j) => j.state === "running");
    if (!anyRunning) return;
    const id = window.setInterval(() => {
      void listMcpJobs().then(setJobs).catch(() => {});
    }, 650);
    return () => window.clearInterval(id);
  }, [isTauri, jobs, open]);

  // Poll active browser OAuth sign-in session until approved/failed/canceled
  useEffect(() => {
    if (!open || !isTauri || !oauthSession) return;
    const activeStates = ["discovering", "waiting_for_browser", "exchanging"];
    if (!activeStates.includes(oauthSession.state)) return;

    const id = window.setInterval(() => {
      void getMcpOAuthStatus()
        .then(async (fresh) => {
          if (!fresh || fresh.sessionId !== oauthSession.sessionId) return;
          setOauthSession(fresh);
          if (fresh.state === "completed") {
            const refreshed = await listMcpServers().catch(() => servers);
            onServersChanged(refreshed);
            setSelectedServerId(fresh.serverId);
            if (fresh.connectResult?.ok) {
              setStatusMsg({
                tone: "ok",
                text: `Signed in to ${fresh.serverName} — ${fresh.connectResult.tools.length} tools ready!`,
              });
              setOauthSession(null);
              if (fresh.connectResult.tools.length > 0) {
                setSelectedToolName(pickDefaultToolForServer(fresh.connectResult.tools));
                setTab("run");
              }
            } else {
              setStatusMsg({
                tone: "err",
                text: fresh.error || "Sign-in finished, but tool discovery failed.",
              });
            }
          } else if (fresh.state === "failed") {
            // If server doesn't advertise OAuth, seamlessly offer 1-field API Key fallback!
            const targetSrv = servers.find((s) => s.id === fresh.serverId);
            if (
              targetSrv &&
              (fresh.error ?? "").toLowerCase().includes("does not advertise browser oauth")
            ) {
              openApiKeyFallback(targetSrv);
              setOauthSession(null);
            }
            setStatusMsg({
              tone: "err",
              text: fresh.error || "Browser sign-in did not complete.",
            });
          }
        })
        .catch(() => {});
    }, 450);

    return () => window.clearInterval(id);
  }, [isTauri, oauthSession, onServersChanged, open, servers]); // eslint-disable-line react-hooks/exhaustive-deps

  const openApiKeyFallback = useCallback((srv: McpServerConfig) => {
    const preset = findPresetForServer(srv);
    setApiKeyPrompt({
      server: srv,
      headerKey: preset?.headerKey ?? "Authorization",
      headerPrefix: preset?.headerPrefix ?? "Bearer ",
      keysUrl: preset?.keysUrl,
      placeholder: preset?.placeholderKey ?? "Paste your API key or token…",
      keyValue: "",
      showSecret: false,
    });
  }, []);

  const beginBrowserSignIn = useCallback(
    async (srv: McpServerConfig) => {
      setApiKeyPrompt(null);
      setEditingServer(null);
      setShowJsonPaste(false);
      if (!isTauri) {
        setOauthSession({
          sessionId: "demo-oauth",
          serverId: srv.id,
          serverName: srv.name,
          state: "waiting_for_browser",
          authorizeUrl: srv.url,
          statusMessage: `Approve ${srv.name} in your browser — NeuralChroma will automatically connect and discover tools.`,
        });
        return;
      }
      try {
        setStatusMsg({
          tone: "info",
          text: `Opening ${srv.name} sign-in in your browser…`,
        });
        const sess = await startMcpOAuth(srv.id);
        setOauthSession(sess);
      } catch (err) {
        setStatusMsg({ tone: "err", text: String(err) });
      }
    },
    [isTauri]
  );

  const handleConnectOutcome = useCallback(
    async (res: McpConnectResult, srvList: McpServerConfig[]) => {
      const next = srvList.map((s) => (s.id === res.server.id ? res.server : s));
      onServersChanged(next);
      setSelectedServerId(res.server.id);

      if (res.ok) {
        setStatusMsg({
          tone: "ok",
          text: `Connected to ${res.server.name} · ${res.tools.length} tool${
            res.tools.length === 1 ? "" : "s"
          } ready.`,
        });
        setApiKeyPrompt(null);
        if (res.tools.length > 0) {
          setSelectedToolName(pickDefaultToolForServer(res.tools));
          setTab("run");
        }
        return;
      }

      if (res.authRequired && res.oauthSupported) {
        // Automatic 1-click transition straight into Browser Sign-In!
        await beginBrowserSignIn(res.server);
        return;
      }

      if (res.authRequired) {
        openApiKeyFallback(res.server);
        setStatusMsg({
          tone: "info",
          text: `${res.server.name} requires an API key — paste it below to connect.`,
        });
        return;
      }

      setStatusMsg({
        tone: "err",
        text: res.error || `Could not connect to ${res.server.name}`,
      });
    },
    [beginBrowserSignIn, onServersChanged, openApiKeyFallback]
  );

  // 1-Click Provider Card Click → Auto-save + Authenticate in Browser (or jump straight to Tools if already connected!)
  const handleOneClickProvider = useCallback(
    async (preset: MarketplaceProvider) => {
      if (preset.isLocalComfy && onOpenLocalComfy) {
        onClose();
        onOpenLocalComfy();
        return;
      }
      const existing = servers.find(
        (s) =>
          s.id === preset.id ||
          (s.url && s.url.replace(/\/$/, "") === preset.url.replace(/\/$/, ""))
      );

      if (existing && existing.cachedTools.length > 0) {
        setSelectedServerId(existing.id);
        setSelectedToolName(pickDefaultToolForServer(existing.cachedTools));
        setTab("run");
        return;
      }

      const target: McpServerConfig = existing ?? {
        id: preset.id,
        name: preset.name,
        providerHint: preset.providerHint,
        transport: preset.transport,
        enabled: true,
        command: "",
        args: [],
        env: {},
        url: preset.url,
        headers: {},
        oauth: null,
        timeoutSeconds: 180,
        cachedTools: [],
      };

      if (!isTauri) {
        if (!existing) {
          onServersChanged([...servers, target]);
        }
        await beginBrowserSignIn(target);
        return;
      }

      setBusyServerId(target.id);
      try {
        const updatedList = await upsertMcpServer(target);
        onServersChanged(updatedList);
        if (preset.authMode === "oauth" && !target.oauth?.accessToken) {
          // Go straight to 1-click browser sign-in!
          await beginBrowserSignIn(target);
        } else {
          const res = await connectMcpServer(target.id);
          await handleConnectOutcome(res, updatedList);
        }
      } catch (err) {
        setStatusMsg({ tone: "err", text: String(err) });
      } finally {
        setBusyServerId(null);
      }
    },
    [beginBrowserSignIn, handleConnectOutcome, isTauri, onServersChanged, servers]
  );

  // 1-Click Connect / Refresh on an existing configured server
  const handleConnectExisting = useCallback(
    async (srv: McpServerConfig) => {
      if (!isTauri) {
        setSelectedServerId(srv.id);
        if (srv.cachedTools.length > 0) setTab("run");
        return;
      }
      setBusyServerId(srv.id);
      setStatusMsg({ tone: "info", text: `Connecting to ${srv.name}…` });
      try {
        const res = await connectMcpServer(srv.id);
        await handleConnectOutcome(res, servers);
      } catch (err) {
        setStatusMsg({ tone: "err", text: String(err) });
      } finally {
        setBusyServerId(null);
      }
    },
    [handleConnectOutcome, isTauri, servers]
  );

  // Save API Key from the clean 1-field fallback sheet and connect immediately!
  const handleSubmitApiKey = useCallback(async () => {
    if (!apiKeyPrompt) return;
    const cleanKey = apiKeyPrompt.keyValue.trim();
    if (!cleanKey) {
      setStatusMsg({ tone: "err", text: "Paste your API key first." });
      return;
    }
    const headerVal =
      apiKeyPrompt.headerPrefix &&
      !cleanKey.toLowerCase().startsWith(apiKeyPrompt.headerPrefix.toLowerCase())
        ? `${apiKeyPrompt.headerPrefix}${cleanKey}`
        : cleanKey;

    const updatedSrv: McpServerConfig = {
      ...apiKeyPrompt.server,
      headers: {
        ...apiKeyPrompt.server.headers,
        [apiKeyPrompt.headerKey]: headerVal,
      },
      lastError: null,
    };

    if (!isTauri) {
      onServersChanged(
        servers.map((s) => (s.id === updatedSrv.id ? updatedSrv : s))
      );
      setApiKeyPrompt(null);
      setStatusMsg({ tone: "ok", text: `Saved API key for ${updatedSrv.name}.` });
      return;
    }

    setBusyServerId(updatedSrv.id);
    setStatusMsg({ tone: "info", text: `Authenticating ${updatedSrv.name}…` });
    try {
      const list = await upsertMcpServer(updatedSrv);
      onServersChanged(list);
      const res = await connectMcpServer(updatedSrv.id);
      await handleConnectOutcome(res, list);
    } catch (err) {
      setStatusMsg({ tone: "err", text: String(err) });
    } finally {
      setBusyServerId(null);
    }
  }, [apiKeyPrompt, handleConnectOutcome, isTauri, onServersChanged, servers]);

  // 1-Click Magic Bar: URL, `claude mcp add ...`, `npx ...`, or JSON!
  const handleQuickConnect = useCallback(async () => {
    const raw = quickInput.trim();
    if (!raw) return;
    if (!isTauri) {
      setStatusMsg({
        tone: "info",
        text: "Run inside desktop NeuralChroma.app to auto-connect live MCP URLs.",
      });
      return;
    }
    setQuickBusy(true);
    setStatusMsg({ tone: "info", text: "Connecting…" });
    try {
      const beforeIds = new Set(servers.map((s) => s.id));
      const updated = await quickAddMcpInput(raw);
      onServersChanged(updated);
      setQuickInput("");
      const newest =
        updated.find((s) => !beforeIds.has(s.id)) ?? updated[updated.length - 1];
      if (newest) {
        if (newest.transport === "stdio") {
          setStatusMsg({
            tone: "info",
            text: `Saved stdio MCP server "${newest.name}". Review the command in Saved Servers and click Connect when ready.`,
          });
        } else {
          const res = await connectMcpServer(newest.id);
          await handleConnectOutcome(res, updated);
        }
      }
    } catch (err) {
      setStatusMsg({ tone: "err", text: String(err) });
    } finally {
      setQuickBusy(false);
    }
  }, [handleConnectOutcome, isTauri, onServersChanged, quickInput, servers]);

  // Explicit opt-in scan of Claude Desktop / Antigravity / Cursor / Windsurf / Claude Code / VS Code
  const handleScanLocalApps = useCallback(async () => {
    if (!isTauri) {
      setDiscoveredLocal(DEMO_DISCOVERED_LOCAL);
      setHasScannedLocal(true);
      return;
    }
    setScanningLocal(true);
    try {
      const found = await scanLocalMcpApps();
      setDiscoveredLocal(found);
      setHasScannedLocal(true);
      if (found.length === 0) {
        setStatusMsg({
          tone: "info",
          text: "No external MCP server configs found in Claude Desktop, Cursor, Windsurf, Antigravity, Claude Code, or VS Code.",
        });
      }
    } catch (err) {
      setStatusMsg({ tone: "err", text: String(err) });
    } finally {
      setScanningLocal(false);
    }
  }, [isTauri]);

  // Opt-in Import from Local AI Apps (NEVER auto-executes imported stdio commands without review!)
  const handleImportDiscovered = useCallback(
    async (items: DiscoveredLocalMcp[]) => {
      if (items.length === 0) return;
      if (!isTauri) {
        setDiscoveredLocal((prev) =>
          prev.map((d) =>
            items.some((x) => x.serverId === d.serverId)
              ? { ...d, alreadyConfigured: true }
              : d
          )
        );
        setStatusMsg({
          tone: "ok",
          text: `Imported ${items.length} MCP server${items.length === 1 ? "" : "s"} — review settings and click Connect when ready.`,
        });
        return;
      }
      setImportingLocal(true);
      setStatusMsg({
        tone: "info",
        text: `Importing ${items.length} server${items.length === 1 ? "" : "s"}…`,
      });
      try {
        const list = await importLocalMcpApps(
          items.map((i) => ({ configPath: i.configPath, serverId: i.serverId }))
        );
        onServersChanged(list);
        const refreshedScan = await scanLocalMcpApps().catch(() => []);
        setDiscoveredLocal(refreshedScan);
        if (items.length === 1) {
          const target = list.find((s) => s.id === items[0].serverId);
          if (target) {
            setSelectedServerId(target.id);
            if (target.transport === "stdio") {
              // Security (#3): NEVER auto-spawn an imported stdio command before the user reviews it!
              const previewCmd = `${target.command} ${target.args.join(" ")}`.trim();
              setStatusMsg({
                tone: "ok",
                text: `Imported "${target.name}" (stdio: ${previewCmd}). Review the command in Saved Servers and click Connect when ready.`,
              });
            } else {
              const res = await connectMcpServer(target.id);
              await handleConnectOutcome(res, list);
            }
          }
        } else {
          setStatusMsg({
            tone: "ok",
            text: `Imported ${items.length} MCP servers — review each command/URL and click Connect when ready.`,
          });
        }
      } catch (err) {
        setStatusMsg({ tone: "err", text: String(err) });
      } finally {
        setImportingLocal(false);
      }
    },
    [handleConnectOutcome, isTauri, onServersChanged]
  );

  const handleImportJson = useCallback(async () => {
    const raw = jsonPasteText.trim();
    if (!raw) return;
    if (!isTauri) {
      setStatusMsg({
        tone: "info",
        text: "JSON import saves directly inside desktop NeuralChroma.app.",
      });
      return;
    }
    try {
      const updated = await importMcpServersJson(raw);
      onServersChanged(updated);
      setJsonPasteText("");
      setShowJsonPaste(false);
      setStatusMsg({
        tone: "ok",
        text: `Imported MCP config (${updated.length} total server${
          updated.length === 1 ? "" : "s"
        }).`,
      });
    } catch (err) {
      setStatusMsg({ tone: "err", text: String(err) });
    }
  }, [isTauri, jsonPasteText, onServersChanged]);

  const openEditorForServer = useCallback((srv: McpServerConfig) => {
    setApiKeyPrompt(null);
    setShowJsonPaste(false);
    setEditingServer({
      id: srv.id,
      name: srv.name,
      providerHint: srv.providerHint,
      transport: srv.transport,
      url: srv.url,
      command: srv.command,
      argsText: formatShellArgs(srv.args),
      headersText: mapToLines(srv.headers),
      envText: mapToLines(srv.env),
      timeoutSeconds: srv.timeoutSeconds || 120,
      allowPrivateNetwork: Boolean(srv.allowPrivateNetwork),
    });
  }, []);

  const handleSaveAdvancedServer = useCallback(
    async (autoConnect: boolean) => {
      if (!editingServer) return;
      const existing = servers.find((s) => s.id === editingServer.id);
      const cfg: McpServerConfig = {
        id:
          editingServer.id.trim() ||
          editingServer.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "") ||
          `mcp-${Date.now()}`,
        name: editingServer.name.trim() || "Custom MCP",
        providerHint: editingServer.providerHint || "custom",
        transport: editingServer.transport,
        enabled: true,
        url: editingServer.url.trim(),
        command: editingServer.command.trim(),
        args: parseShellArgs(editingServer.argsText),
        headers: linesToMap(editingServer.headersText),
        env: linesToMap(editingServer.envText),
        oauth: existing?.oauth ?? null,
        timeoutSeconds: editingServer.timeoutSeconds,
        cachedTools: existing?.cachedTools ?? [],
        lastConnectedMs: existing?.lastConnectedMs ?? null,
        lastServerInfo: existing?.lastServerInfo ?? null,
        lastError: null,
        allowPrivateNetwork: editingServer.allowPrivateNetwork,
      };
      if (!isTauri) {
        const next = [
          ...servers.filter((s) => s.id !== cfg.id),
          cfg,
        ];
        onServersChanged(next);
        setEditingServer(null);
        return;
      }
      try {
        const updated = await upsertMcpServer(cfg);
        onServersChanged(updated);
        setEditingServer(null);
        if (autoConnect) {
          setBusyServerId(cfg.id);
          const res = await connectMcpServer(cfg.id);
          setBusyServerId(null);
          await handleConnectOutcome(res, updated);
        }
      } catch (err) {
        setBusyServerId(null);
        setStatusMsg({ tone: "err", text: String(err) });
      }
    },
    [editingServer, handleConnectOutcome, isTauri, onServersChanged, servers]
  );

  const handleSignOut = useCallback(
    async (srv: McpServerConfig) => {
      if (!isTauri) return;
      try {
        const next = await signOutMcpOAuth(srv.id);
        onServersChanged(next);
        setStatusMsg({ tone: "info", text: `Signed out of ${srv.name}.` });
      } catch (err) {
        setStatusMsg({ tone: "err", text: String(err) });
      }
    },
    [isTauri, onServersChanged]
  );

  const handleDelete = useCallback(
    async (serverId: string) => {
      if (!isTauri) {
        onServersChanged(servers.filter((s) => s.id !== serverId));
        return;
      }
      try {
        const updated = await deleteMcpServer(serverId);
        onServersChanged(updated);
        const refreshedScan = await scanLocalMcpApps().catch(() => []);
        setDiscoveredLocal(refreshedScan);
        setStatusMsg({ tone: "info", text: "Removed MCP server." });
      } catch (err) {
        setStatusMsg({ tone: "err", text: String(err) });
      }
    },
    [isTauri, onServersChanged, servers]
  );

  const handleBindDiskFile = useCallback(
    async (prop: SchemaPropMeta) => {
      if (!isTauri) return;
      const picked = await openDialog({
        multiple: false,
        filters: [
          {
            name: "Images",
            extensions: ["png", "jpg", "jpeg", "webp", "tif", "tiff"],
          },
        ],
      });
      if (!picked || Array.isArray(picked)) return;
      setBindings((prev) => ({
        ...prev,
        [prop.key]: {
          source: "disk-file",
          format: prev[prop.key]?.format ?? defaultMcpImageFormat(prop, supportsPreparedUpload),
          diskPath: picked,
        },
      }));
    },
    [isTauri, supportsPreparedUpload]
  );

  const handleRunTool = useCallback(async () => {
    if (!activeServer || !activeTool) return;
    let payloadArgs: Record<string, unknown> = {};
    if (rawJsonMode) {
      try {
        const parsed = JSON.parse(rawArgsText);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          payloadArgs = parsed as Record<string, unknown>;
        } else {
          setStatusMsg({ tone: "err", text: "Raw JSON arguments must be an object { … }" });
          return;
        }
      } catch (err) {
        setStatusMsg({ tone: "err", text: `Invalid JSON: ${String(err)}` });
        return;
      }
    } else {
      const nextErrors: Record<string, string> = {};
      for (const prop of schemaProps) {
        if (bindings[prop.key]) continue;
        const val = formValues[prop.key];

        if (prop.type === "object") {
          const text = typeof val === "string" ? val.trim() : "";
          if (!text && !prop.required) continue;
          try {
            const parsed = JSON.parse(text || "{}");
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              nextErrors[prop.key] = "Expected a JSON object like { \"prompt\": \"…\" }";
            } else {
              payloadArgs[prop.key] = parsed;
            }
          } catch {
            nextErrors[prop.key] = "Invalid JSON object syntax";
          }
          continue;
        }

        if (prop.type === "array") {
          const text = typeof val === "string" ? val.trim() : "";
          if ((!text || text === "[]") && !prop.required) continue;
          if (text.startsWith("[")) {
            try {
              const parsed = JSON.parse(text);
              if (!Array.isArray(parsed)) {
                nextErrors[prop.key] = "Expected a JSON array like [\"item\"]";
              } else if (prop.required && parsed.length === 0) {
                nextErrors[prop.key] = `Required — add at least one item`;
              } else {
                payloadArgs[prop.key] = parsed;
              }
            } catch {
              nextErrors[prop.key] = "Invalid JSON array syntax";
            }
          } else {
            const items = text
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            if (prop.required && items.length === 0) {
              nextErrors[prop.key] = "Required — enter one or more comma-separated items";
            } else if (items.length > 0) {
              payloadArgs[prop.key] = items;
            }
          }
          continue;
        }

        if (typeof val === "string") {
          const trimmed = val.trim();
          const minLen = prop.minLength ?? (prop.required ? 1 : 0);
          if (prop.required && trimmed.length < Math.max(1, minLen)) {
            nextErrors[prop.key] =
              minLen > 1
                ? `Required — enter at least ${minLen} characters`
                : `Required — enter a ${prop.title.toLowerCase()}`;
            continue;
          }
          if (!trimmed) continue;
          if (minLen > 0 && trimmed.length < minLen) {
            nextErrors[prop.key] = `Must be at least ${minLen} characters`;
            continue;
          }
          payloadArgs[prop.key] = val;
          continue;
        }

        if (val != null && val !== "") {
          payloadArgs[prop.key] = val;
        } else if (prop.required) {
          nextErrors[prop.key] = `Required — enter a ${prop.title.toLowerCase()}`;
        }
      }

      if (Object.keys(nextErrors).length > 0) {
        setFieldErrors(nextErrors);
        const firstKey = Object.keys(nextErrors)[0];
        const firstEl = document.getElementById(`mcp-f-${firstKey}`);
        firstEl?.focus();
        setStatusMsg({
          tone: "err",
          text: `Please fill in required field${Object.keys(nextErrors).length > 1 ? "s" : ""}: ${Object.keys(
            nextErrors
          )
            .map((k) => schemaProps.find((p) => p.key === k)?.title ?? k)
            .join(", ")}.`,
        });
        return;
      }
      setFieldErrors({});
    }

    if (!isTauri) {
      setStatusMsg({
        tone: "info",
        text: `Preview mode: would run "${activeTool.name}" on ${activeServer.name} with ${
          Object.keys(bindings).length
        } canvas binding(s).`,
      });
      return;
    }

    setSubmitting(true);
    setStatusMsg({
      tone: "info",
      text: `Running ${activeTool.title || activeTool.name} on ${activeServer.name}…`,
    });
    try {
      const estCost = estimateToolCost(activeServer, activeTool, payloadArgs);
      const job = await runMcpTool({
        serverId: activeServer.id,
        toolName: activeTool.name,
        arguments: payloadArgs,
        bindings,
        workerSession: doc?.session,
        document: doc?.document ?? null,
        incarnation: doc?.incarnation ?? null,
        activeLayerId: activeLayer?.id ?? null,
      });
      setSessionSpend(recordSessionSpend(estCost));
      const uMap = extractUnifiedParams(activeTool.inputSchema);
      const promptVal = uMap.promptKey ? String(payloadArgs[uMap.promptKey] ?? "") : "";
      const rawSeed = uMap.seedKey ? payloadArgs[uMap.seedKey] : null;
      const seedVal =
        typeof rawSeed === "number" && Number.isFinite(rawSeed) ? Math.floor(rawSeed) : null;
      const boundEntries = Object.entries(bindings);
      const imgBound = boundEntries.find(([k]) => !k.toLowerCase().includes("mask"));
      const maskBound = boundEntries.find(([k]) => k.toLowerCase().includes("mask"));
      const sourceBinding: AiLayerSourceBinding | null = imgBound
        ? {
            paramKey: imgBound[0],
            source: imgBound[1].source,
            format: imgBound[1].format,
            maskParamKey: maskBound?.[0] ?? null,
            maskFormat: maskBound?.[1]?.format,
          }
        : null;
      setLastRunParamsByJob((prev) => ({
        ...prev,
        [job.jobId]: {
          prompt: promptVal || `${activeTool.title || activeTool.name}`,
          seed: seedVal,
          params: payloadArgs,
          costLabel: estCost.label,
          sourceBinding,
        },
      }));
      setJobs((prev) => [job, ...prev.filter((j) => j.jobId !== job.jobId)]);
      setStatusMsg({
        tone: "ok",
        text: `Started ${activeTool.title || activeTool.name} (${estCost.label}) — watch progress below or in Results.`,
      });
    } catch (err) {
      setStatusMsg({ tone: "err", text: String(err) });
    } finally {
      setSubmitting(false);
    }
  }, [
    activeLayer?.id,
    activeServer,
    activeTool,
    bindings,
    doc?.document,
    doc?.session,
    doc?.incarnation,
    formValues,
    isTauri,
    rawArgsText,
    rawJsonMode,
    schemaProps,
  ]);

  const runningCount = jobs.filter((j) => j.state === "running").length;
  const connectedCount = servers.filter((s) => s.cachedTools.length > 0).length;

  const filteredMarketplace = useMemo(() => {
    const q = marketSearch.trim().toLowerCase();
    return PROVIDER_PRESETS.filter((p) => {
      if (marketCategory !== "all" && p.category !== marketCategory) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.tagline.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.capabilities.some((c) => c.toLowerCase().includes(q))
      );
    });
  }, [marketCategory, marketSearch]);

  const contextRecs = useMemo(
    () => getContextAwareAiRecommendations(doc, activeLayer, servers),
    [activeLayer, doc, servers]
  );

  const activeCostEst = useMemo(
    () => estimateToolCost(activeServer, activeTool, formValues),
    [activeServer, activeTool, formValues]
  );

  const unifiedSchema = useMemo(
    () => extractUnifiedParams(activeTool?.inputSchema),
    [activeTool?.inputSchema]
  );

  const handleCancelRunningJob = useCallback(
    async (jobId: string) => {
      if (!isTauri) return;
      try {
        const updated = await cancelMcpJob(jobId);
        if (updated) {
          setJobs((prev) => prev.map((j) => (j.jobId === jobId ? updated : j)));
        }
        setStatusMsg({
          tone: "info",
          text: "Stopped waiting locally (remote cancel sent where supported by the provider; synchronous cloud calls may still finish or bill remotely).",
        });
      } catch (e) {
        setStatusMsg({ tone: "err", text: `Cancel failed: ${String(e)}` });
      }
    },
    [isTauri]
  );

  return (
    <dialog
      ref={ref}
      className="native-dialog mcp-studio-dialog"
      aria-labelledby="mcp-studio-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {/* Top Studio Header */}
      <div className="mcp-header">
        <div className="mcp-header-left">
          <div className="mcp-header-badge">
            <Sparkle size={18} weight="duotone" aria-hidden="true" />
          </div>
          <div>
            <h2 id="mcp-studio-title" className="dialog-title">
              AI &amp; MCP Studio
            </h2>
            <p className="mcp-subtitle">
              Click any studio provider to sign in &amp; connect — or paste any MCP URL
            </p>
          </div>
        </div>
        <div className="mcp-header-right">
          {sessionSpend.runCount > 0 && (
            <span
              className="mcp-spend-pill tabular"
              title={`Estimated session total across ${sessionSpend.runCount} run(s) (${sessionSpend.freeRuns} free/local)`}
            >
              <CurrencyDollar size={11} weight="bold" aria-hidden="true" />
              {sessionSpend.totalUsd > 0
                ? `Est. ${formatUsd(sessionSpend.totalUsd)}`
                : "Free · Local"}
            </span>
          )}
          <div className="segmented-mini" role="tablist" aria-label="AI Studio views">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "connect"}
              className={tab === "connect" ? "is-active" : ""}
              onClick={() => setTab("connect")}
            >
              Marketplace
              {connectedCount > 0 ? ` (${connectedCount})` : ""}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "run"}
              className={tab === "run" ? "is-active" : ""}
              onClick={() => setTab("run")}
            >
              Use Tools
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "chains"}
              className={tab === "chains" ? "is-active" : ""}
              onClick={() => setTab("chains")}
            >
              <FlowArrow size={11} style={{ marginRight: 3, verticalAlign: "-1px" }} aria-hidden="true" />
              Workflows
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "jobs"}
              className={tab === "jobs" ? "is-active" : ""}
              onClick={() => setTab("jobs")}
            >
              Results
              {runningCount > 0
                ? ` (${runningCount} live)`
                : jobs.length > 0
                ? ` (${jobs.length})`
                : ""}
            </button>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close AI & MCP Studio"
            onClick={onClose}
          >
            <X size={15} weight="bold" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Live Status Banner */}
      {statusMsg && (
        <div className={`mcp-status-strip is-${statusMsg.tone}`} role="status">
          {statusMsg.tone === "ok" ? (
            <CheckCircle size={14} weight="fill" aria-hidden="true" />
          ) : statusMsg.tone === "err" ? (
            <WarningCircle size={14} weight="fill" aria-hidden="true" />
          ) : (
            <Lightning size={14} weight="fill" aria-hidden="true" />
          )}
          <span style={{ flex: 1 }}>
            {statusMsg.tone === "err" ? <StudioError message={statusMsg.text} /> : statusMsg.text}
          </span>
          <button
            type="button"
            className="icon-btn mini-btn"
            aria-label="Dismiss status"
            onClick={() => setStatusMsg(null)}
          >
            <X size={11} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* TAB 1: EFFORTLESS 1-CLICK CONNECT & AUTHENTICATE */}
      {tab === "connect" && (
        <div className="mcp-servers-pane scroller">
          {/* Active Browser OAuth Waiting Card */}
          {oauthSession &&
            ["discovering", "waiting_for_browser", "exchanging"].includes(
              oauthSession.state
            ) && (
              <div className="mcp-auth-live-card" role="status">
                <div className="mcp-auth-live-head">
                  <div className="mcp-auth-pulse" aria-hidden="true" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <strong>Signing in to {oauthSession.serverName}…</strong>
                    <p>{oauthSession.statusMessage}</p>
                  </div>
                </div>
                <div className="mcp-auth-live-actions">
                  {oauthSession.authorizeUrl && (
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      onClick={() =>
                        oauthSession.authorizeUrl &&
                        void openBrowserUrl(oauthSession.authorizeUrl)
                      }
                    >
                      <ArrowSquareOut size={12} style={{ marginRight: 4 }} />
                      Open Sign-In Page
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => {
                      const srv = servers.find((s) => s.id === oauthSession.serverId);
                      if (isTauri) void cancelMcpOAuth().catch(() => {});
                      setOauthSession(null);
                      if (srv) openApiKeyFallback(srv);
                    }}
                  >
                    <Key size={12} style={{ marginRight: 4 }} />
                    Use API Key Instead
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => {
                      if (isTauri) void cancelMcpOAuth().catch(() => {});
                      setOauthSession(null);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

          {/* Simple 1-Field API Key Fallback Sheet (only shown when needed) */}
          {apiKeyPrompt && (
            <div className="mcp-apikey-card">
              <div className="mcp-rail-head" style={{ marginBottom: 2 }}>
                <span>
                  <Key size={12} style={{ marginRight: 5, verticalAlign: "-2px" }} />
                  Connect {apiKeyPrompt.server.name} with API Key
                </span>
                {apiKeyPrompt.keysUrl && (
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() =>
                      apiKeyPrompt.keysUrl && void openBrowserUrl(apiKeyPrompt.keysUrl)
                    }
                  >
                    Get API Key ↗
                  </button>
                )}
              </div>
              <p className="mcp-field-help">
                Stored locally on your Mac only — never shared in XCF files or diagnostics.
              </p>
              <div className="mcp-apikey-row">
                <div className="mcp-apikey-input-wrap">
                  <input
                    type={apiKeyPrompt.showSecret ? "text" : "password"}
                    className="text-input tabular"
                    style={{ width: "100%", paddingRight: 30 }}
                    autoFocus
                    value={apiKeyPrompt.keyValue}
                    placeholder={apiKeyPrompt.placeholder}
                    onChange={(e) =>
                      setApiKeyPrompt((p) =>
                        p ? { ...p, keyValue: e.target.value } : null
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleSubmitApiKey();
                    }}
                  />
                  <button
                    type="button"
                    className="icon-btn mini-btn mcp-eye-btn"
                    aria-label={apiKeyPrompt.showSecret ? "Hide API key" : "Show API key"}
                    onClick={() =>
                      setApiKeyPrompt((p) =>
                        p ? { ...p, showSecret: !p.showSecret } : null
                      )
                    }
                  >
                    {apiKeyPrompt.showSecret ? (
                      <EyeSlash size={13} aria-hidden="true" />
                    ) : (
                      <Eye size={13} aria-hidden="true" />
                    )}
                  </button>
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyServerId === apiKeyPrompt.server.id}
                  onClick={() => void handleSubmitApiKey()}
                >
                  <PlugsConnected size={13} style={{ marginRight: 5 }} />
                  {busyServerId === apiKeyPrompt.server.id ? "Connecting…" : "Connect"}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setApiKeyPrompt(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Explicit Opt-In Scan & Import from Other Local AI Apps */}
          <div className="mcp-autodiscover-card">
            <div className="mcp-autodiscover-head">
              <div>
                <strong>
                  <DownloadSimple
                    size={14}
                    weight="bold"
                    style={{ marginRight: 5, verticalAlign: "-2px" }}
                    aria-hidden="true"
                  />
                  {unimportedLocal.length > 0
                    ? `Found ${unimportedLocal.length} MCP server${unimportedLocal.length === 1 ? "" : "s"} in local AI apps`
                    : "Import MCP Servers from Local AI Apps"}
                </strong>
                <p className="mcp-field-help">
                  {unimportedLocal.length > 0
                    ? `Detected from ${Array.from(new Set(unimportedLocal.map((d) => d.sourceApp))).join(", ")} — imported stdio commands are never run until you review and click Connect.`
                    : hasScannedLocal
                      ? "No new external MCP configs found. Click Rescan anytime to check Claude Desktop, Cursor, Windsurf, Antigravity, Claude Code, or VS Code."
                      : "NeuralChroma never reads other AI tools' config files automatically. Click Scan to check Claude Desktop, Cursor, Windsurf, Antigravity, Claude Code, or VS Code."}
                </p>
              </div>
              <div className="btn-group">
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={scanningLocal || importingLocal}
                  onClick={() => void handleScanLocalApps()}
                >
                  {scanningLocal ? "Scanning…" : hasScannedLocal ? "Rescan" : "Scan Local AI Apps"}
                </button>
                {unimportedLocal.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    disabled={importingLocal}
                    onClick={() => void handleImportDiscovered(unimportedLocal)}
                  >
                    {importingLocal ? "Importing…" : `Import All (${unimportedLocal.length})`}
                  </button>
                )}
              </div>
            </div>
            {unimportedLocal.length > 0 && (
              <div className="mcp-autodiscover-pills">
                {unimportedLocal.map((item) => (
                  <button
                    key={`${item.configPath}:${item.serverId}`}
                    type="button"
                    className="mcp-discovered-pill"
                    disabled={importingLocal}
                    onClick={() => void handleImportDiscovered([item])}
                    title={`Import ${item.name} (${item.transport}: ${item.endpointPreview}) from ${item.sourceApp}`}
                  >
                    <Plus size={11} weight="bold" aria-hidden="true" />
                    <span>{item.name}</span>
                    <span className="mcp-source-tag">{item.sourceApp}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Curated MCP Provider Marketplace */}
          <div className="mcp-section-block">
            <div className="mcp-rail-head">
              <span>Curated MCP Provider Marketplace ({filteredMarketplace.length})</span>
              <span className="meta-dim">Verified creative AI studios — 1-click OAuth, API key, or Free Local GPU</span>
            </div>
            <div className="mcp-market-toolbar">
              <button type="button" className="btn btn-xs" onClick={async () => {
                try {
                  const report = await invokeHub<{state:string;summary?:Record<string,number>}>("hub_inventory");
                  setHubReport(report.state === "valid"
                    ? Object.entries(report.summary ?? {}).map(([k,v]) => v+" "+k).join(" · ") || "No saved connections."
                    : "Source file " + report.state + ". No changes made.");
                } catch (error) { setHubReport(String(error)); }
              }}>Check Neural Hub compatibility</button>
              <span role="status">{hubReport}</span>
            </div>
            <div className="mcp-market-toolbar">
              <div className="mcp-market-pills" role="tablist" aria-label="Filter marketplace by capability">
                {MARKETPLACE_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    role="tab"
                    aria-selected={marketCategory === cat.id}
                    className={`pill-toggle ${marketCategory === cat.id ? "is-active" : ""}`}
                    onClick={() => setMarketCategory(cat.id)}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
              <div className="mcp-market-search">
                <MagnifyingGlass size={12} aria-hidden="true" />
                <input
                  type="search"
                  value={marketSearch}
                  placeholder="Filter providers or capabilities…"
                  aria-label="Filter MCP marketplace providers"
                  onChange={(e) => setMarketSearch(e.target.value)}
                />
              </div>
            </div>
            <div className="mcp-hero-grid">
              {filteredMarketplace.map((preset) => {
                const existing = servers.find(
                  (s) =>
                    s.id === preset.id ||
                    (s.url && s.url.replace(/\/$/, "") === preset.url.replace(/\/$/, ""))
                );
                const isConnected = Boolean(existing && existing.cachedTools.length > 0);
                const isBusy = busyServerId === preset.id || oauthSession?.serverId === preset.id;

                return (
                  <div
                    key={preset.id}
                    className={`mcp-hero-card ${isConnected ? "is-connected" : ""}`}
                  >
                    <div className="mcp-hero-card-top">
                      <div
                        className="mcp-provider-avatar"
                        style={{
                          background: `linear-gradient(135deg, ${preset.accent}33, ${preset.accent}18)`,
                          borderColor: `${preset.accent}55`,
                          color: preset.accent,
                        }}
                      >
                        {preset.monogram}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="mcp-tool-title-row">
                          <strong>{preset.name}</strong>
                          {isConnected ? (
                            <span className="mcp-connected-pill">
                              <CheckCircle size={11} weight="fill" aria-hidden="true" />
                              {existing!.cachedTools.length} tool
                              {existing!.cachedTools.length === 1 ? "" : "s"}
                            </span>
                          ) : preset.pricingTier === "free-local" ? (
                            <span className="mcp-cost-pill is-free">Free · Local</span>
                          ) : preset.authMode === "oauth" ? (
                            <span className="mcp-oauth-tag">
                              <Globe size={10} aria-hidden="true" /> OAuth 2.1
                            </span>
                          ) : (
                            <span className="mcp-oauth-tag">
                              <Key size={10} aria-hidden="true" /> API Key
                            </span>
                          )}
                        </div>
                        <p className="mcp-preset-desc">{preset.tagline}</p>
                      </div>
                    </div>

                    <div className="mcp-market-meta">
                      <div className="mcp-cap-chips">
                        {preset.capabilities.slice(0, 4).map((cap) => (
                          <span key={cap} className="mcp-cap-chip">{cap}</span>
                        ))}
                      </div>
                      <div className="mcp-price-line">
                        <CurrencyDollar size={10} aria-hidden="true" />
                        <span>{preset.pricingSummary}</span>
                      </div>
                    </div>

                    <div className="mcp-hero-card-foot">
                      {isConnected ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-primary btn-xs"
                            style={{ flex: 1 }}
                            onClick={() => {
                              setSelectedServerId(existing!.id);
                              setSelectedToolName(pickDefaultToolForServer(existing!.cachedTools));
                              setTab("run");
                            }}
                          >
                            <Sparkle size={12} style={{ marginRight: 4 }} />
                            Use Tools
                          </button>
                          <button
                            type="button"
                            className="icon-btn mini-btn"
                            aria-label={`Refresh ${preset.name} tools`}
                            title="Refresh tools"
                            disabled={isBusy}
                            onClick={() => existing && void handleConnectExisting(existing)}
                          >
                            <ArrowClockwise size={12} aria-hidden="true" />
                          </button>
                          {existing?.oauth?.accessToken && (
                            <button
                              type="button"
                              className="icon-btn mini-btn"
                              aria-label={`Sign out of ${preset.name}`}
                              title="Sign out"
                              onClick={() => void handleSignOut(existing)}
                            >
                              <SignOut size={12} aria-hidden="true" />
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-btn mini-btn"
                            aria-label={`Remove ${preset.name}`}
                            title="Remove"
                            onClick={() => existing && void handleDelete(existing.id)}
                          >
                            <Trash size={12} aria-hidden="true" />
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn btn-primary btn-xs mcp-signin-btn"
                            style={{ flex: 1 }}
                            disabled={isBusy}
                            onClick={() => void handleOneClickProvider(preset)}
                          >
                            <SignIn size={12} style={{ marginRight: 5 }} />
                            {isBusy ? "Waiting for Browser…" : `Connect ${preset.name}`}
                          </button>
                          <button
                            type="button"
                            className="icon-btn mini-btn"
                            aria-label={`Use API key for ${preset.name}`}
                            title="Connect with API key instead"
                            onClick={() => {
                              const srv: McpServerConfig = existing ?? {
                                id: preset.id,
                                name: preset.name,
                                providerHint: preset.providerHint,
                                transport: preset.transport,
                                enabled: true,
                                command: "",
                                args: [],
                                env: {},
                                url: preset.url,
                                headers: {},
                                oauth: null,
                                timeoutSeconds: 180,
                                cachedTools: [],
                              };
                              openApiKeyFallback(srv);
                            }}
                          >
                            <Key size={12} aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Universal 1-Bar "Connect Any MCP" Input */}
          <div className="mcp-magic-bar-card">
            <div className="mcp-rail-head" style={{ marginBottom: 4 }}>
              <span>Connect Any Other MCP Server</span>
              <span className="meta-dim">Paste a URL, claude mcp add, or npx command</span>
            </div>
            <div className="mcp-magic-bar-row">
              <input
                type="text"
                className="text-input"
                style={{ flex: 1 }}
                placeholder="https://mcp.example.ai/mcp  or  claude mcp add --transport http …  or  npx -y …"
                value={quickInput}
                onChange={(e) => setQuickInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleQuickConnect();
                }}
              />
              <button
                type="button"
                className="btn btn-primary"
                disabled={quickBusy || !quickInput.trim()}
                onClick={() => void handleQuickConnect()}
              >
                <PlugsConnected size={13} style={{ marginRight: 5 }} />
                {quickBusy ? "Connecting…" : "Connect"}
              </button>
            </div>
          </div>

          {/* Custom / Additional Connected Servers (outside the 6 hero presets) */}
          {servers.filter((s) => !findPresetForServer(s)).length > 0 && (
            <div className="mcp-section-block">
              <div className="mcp-rail-head">
                <span>Custom MCP Servers</span>
              </div>
              <div className="mcp-configured-list">
                {servers
                  .filter((s) => !findPresetForServer(s))
                  .map((srv) => (
                    <div key={srv.id} className="mcp-configured-row">
                      <div className="mcp-configured-meta">
                        <div className="mcp-tool-title-row">
                          <strong>{srv.name}</strong>
                          <span className="mcp-transport-badge">
                            {srv.transport === "stdio" ? (
                              <>
                                <TerminalWindow size={10} aria-hidden="true" /> stdio
                              </>
                            ) : (
                              <>
                                <LinkSimple size={10} aria-hidden="true" /> HTTP
                              </>
                            )}
                          </span>
                          <span className="meta-dim tabular">
                            {srv.cachedTools.length} tool
                            {srv.cachedTools.length === 1 ? "" : "s"}
                          </span>
                        </div>
                        <span className="meta-dim truncate">
                          {srv.transport === "stdio"
                            ? `${srv.command} ${srv.args.join(" ")}`
                            : srv.url}
                        </span>
                      </div>
                      <div className="btn-group">
                        {srv.transport !== "stdio" && !srv.cachedTools.length && (
                          <button
                            type="button"
                            className="btn btn-primary btn-xs"
                            onClick={() => void beginBrowserSignIn(srv)}
                          >
                            Sign In
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          disabled={busyServerId === srv.id}
                          onClick={() => void handleConnectExisting(srv)}
                        >
                          {busyServerId === srv.id ? "Connecting…" : "Connect"}
                        </button>
                        <button
                          type="button"
                          className="icon-btn mini-btn"
                          aria-label={`Edit ${srv.name}`}
                          onClick={() => openEditorForServer(srv)}
                        >
                          <GearSix size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="icon-btn mini-btn"
                          aria-label={`Delete ${srv.name}`}
                          onClick={() => void handleDelete(srv.id)}
                        >
                          <Trash size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* Quiet Power-User Footer (hidden unless clicked!) */}
          <div className="mcp-power-footer">
            <div className="btn-group">
              <button
                type="button"
                className="text-btn"
                onClick={() => {
                  setEditingServer(null);
                  setShowJsonPaste((v) => !v);
                }}
              >
                <Code size={12} style={{ marginRight: 4, verticalAlign: "-2px" }} />
                {showJsonPaste ? "Hide JSON Import" : "Paste mcpServers JSON"}
              </button>
              <span className="meta-dim">·</span>
              <button
                type="button"
                className="text-btn"
                onClick={() => {
                  setShowJsonPaste(false);
                  setEditingServer((prev) =>
                    prev
                      ? null
                      : {
                          id: "",
                          name: "",
                          providerHint: "custom",
                          transport: "http",
                          url: "",
                          command: "",
                          argsText: "",
                          headersText: "",
                          envText: "",
                          timeoutSeconds: 120,
                          allowPrivateNetwork: false,
                        }
                  );
                }}
              >
                <GearSix size={12} style={{ marginRight: 4, verticalAlign: "-2px" }} />
                {editingServer ? "Hide Advanced Config" : "Advanced Manual Setup"}
              </button>
            </div>
            {onOpenLocalComfy && (
              <button
                type="button"
                className="text-btn"
                onClick={() => {
                  onClose();
                  onOpenLocalComfy();
                }}
              >
                Offline Local ComfyUI Bridge →
              </button>
            )}
          </div>

          {/* Optional Paste mcpServers JSON Box */}
          {showJsonPaste && (
            <div className="mcp-paste-box">
              <div className="mcp-rail-head">
                <span>Paste standard Claude Desktop / Cursor / Vendor MCP JSON</span>
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => setJsonPasteText(JSON_PASTE_PLACEHOLDER)}
                >
                  Insert Example
                </button>
              </div>
              <textarea
                className="text-area-input mcp-json-editor tabular"
                rows={7}
                placeholder={JSON_PASTE_PLACEHOLDER}
                value={jsonPasteText}
                onChange={(e) => setJsonPasteText(e.target.value)}
              />
              <div className="btn-group" style={{ justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowJsonPaste(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!jsonPasteText.trim()}
                  onClick={() => void handleImportJson()}
                >
                  Import MCP Servers
                </button>
              </div>
            </div>
          )}

          {/* Optional Power-User Manual Config Editor */}
          {editingServer && (
            <div className="mcp-editor-box">
              <div className="mcp-rail-head">
                <span>Advanced Server Configuration</span>
                <div className="segmented-mini">
                  <button
                    type="button"
                    className={editingServer.transport === "http" ? "is-active" : ""}
                    onClick={() =>
                      setEditingServer((s) => (s ? { ...s, transport: "http" } : s))
                    }
                  >
                    Remote HTTP / SSE
                  </button>
                  <button
                    type="button"
                    className={editingServer.transport === "stdio" ? "is-active" : ""}
                    onClick={() =>
                      setEditingServer((s) => (s ? { ...s, transport: "stdio" } : s))
                    }
                  >
                    Local Stdio CLI
                  </button>
                </div>
              </div>

              <div className="form-grid">
                <label className="field-label" htmlFor="mcp-ed-name">
                  Name
                </label>
                <input
                  id="mcp-ed-name"
                  className="text-input"
                  value={editingServer.name}
                  placeholder="My Image MCP"
                  onChange={(e) =>
                    setEditingServer((s) => (s ? { ...s, name: e.target.value } : s))
                  }
                />

                {editingServer.transport === "http" ? (
                  <>
                    <label className="field-label" htmlFor="mcp-ed-url">
                      URL
                    </label>
                    <input
                      id="mcp-ed-url"
                      className="text-input tabular"
                      value={editingServer.url}
                      placeholder="https://mcp.example.ai/mcp"
                      onChange={(e) =>
                        setEditingServer((s) => (s ? { ...s, url: e.target.value } : s))
                      }
                    />
                    <label className="field-label" htmlFor="mcp-ed-hdrs">
                      Headers
                    </label>
                    <textarea
                      id="mcp-ed-hdrs"
                      className="text-area-input tabular"
                      rows={2}
                      placeholder="Authorization=Bearer YOUR_TOKEN"
                      value={editingServer.headersText}
                      onChange={(e) =>
                        setEditingServer((s) =>
                          s ? { ...s, headersText: e.target.value } : s
                        )
                      }
                    />
                    <span className="field-label">Network</span>
                    <label className="checkbox-label" style={{ fontSize: 11.5 }}>
                      <input
                        type="checkbox"
                        checked={editingServer.allowPrivateNetwork}
                        onChange={(e) =>
                          setEditingServer((s) =>
                            s ? { ...s, allowPrivateNetwork: e.target.checked } : s
                          )
                        }
                      />
                      <span>Allow private / corporate network (internal DNS, VPN, LAN OAuth)</span>
                    </label>
                  </>
                ) : (
                  <>
                    <label className="field-label" htmlFor="mcp-ed-cmd">
                      Command
                    </label>
                    <input
                      id="mcp-ed-cmd"
                      className="text-input tabular"
                      value={editingServer.command}
                      placeholder="npx / uvx / python3"
                      onChange={(e) =>
                        setEditingServer((s) => (s ? { ...s, command: e.target.value } : s))
                      }
                    />
                    <label className="field-label" htmlFor="mcp-ed-args">
                      Args
                    </label>
                    <input
                      id="mcp-ed-args"
                      className="text-input tabular"
                      value={editingServer.argsText}
                      placeholder="-y @vendor/mcp-server"
                      onChange={(e) =>
                        setEditingServer((s) =>
                          s ? { ...s, argsText: e.target.value } : s
                        )
                      }
                    />
                    <label className="field-label" htmlFor="mcp-ed-env">
                      Env Vars
                    </label>
                    <textarea
                      id="mcp-ed-env"
                      className="text-area-input tabular"
                      rows={2}
                      placeholder="API_KEY=..."
                      value={editingServer.envText}
                      onChange={(e) =>
                        setEditingServer((s) => (s ? { ...s, envText: e.target.value } : s))
                      }
                    />
                  </>
                )}

                <label className="field-label">Timeout</label>
                <StudioSlider
                  label=""
                  min={15}
                  max={600}
                  step={15}
                  unit="s"
                  compact
                  value={editingServer.timeoutSeconds}
                  onChange={(v) =>
                    setEditingServer((s) =>
                      s ? { ...s, timeoutSeconds: Math.round(v) } : s
                    )
                  }
                />
              </div>

              <div className="btn-group" style={{ justifyContent: "flex-end", marginTop: 6 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setEditingServer(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleSaveAdvancedServer(true)}
                >
                  <PlugsConnected size={13} style={{ marginRight: 5 }} />
                  Save &amp; Connect
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: RUN TOOLS (CANVAS-TO-MCP STUDIO) */}
      {tab === "run" && (
        <div className="mcp-run-layout">
          {/* Left Rail: Connected Servers + Tools */}
          <aside className="mcp-rail scroller">
            <div className="mcp-rail-head">
              <span>Connected MCPs</span>
              <button
                type="button"
                className="text-btn"
                onClick={() => setTab("connect")}
              >
                + Add
              </button>
            </div>

            {servers.length === 0 ? (
              <div className="mcp-empty-rail">
                <p>No MCP studios connected yet.</p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setTab("connect")}
                >
                  Connect a Studio
                </button>
              </div>
            ) : (
              <div className="mcp-server-pills">
                {servers.map((srv) => (
                  <button
                    key={srv.id}
                    type="button"
                    className={`mcp-server-pill ${
                      activeServer?.id === srv.id ? "is-active" : ""
                    }`}
                    onClick={() => {
                      setSelectedServerId(srv.id);
                      setToolSearch("");
                    }}
                  >
                    <span
                      className={`mcp-dot ${
                        srv.cachedTools.length > 0
                          ? "is-ready"
                          : srv.lastError
                          ? "is-err"
                          : "is-idle"
                      }`}
                    />
                    <span className="truncate">{srv.name}</span>
                    <span className="mcp-count tabular">{srv.cachedTools.length}</span>
                  </button>
                ))}
              </div>
            )}

            {activeServer && (
              <div className="mcp-tools-section">
                <div className="mcp-tools-bar">
                  <div className="layer-search-input-wrap" style={{ flex: 1 }}>
                    <MagnifyingGlass size={12} aria-hidden="true" />
                    <input
                      type="text"
                      className="layer-search-input"
                      placeholder="Filter tools…"
                      value={toolSearch}
                      onChange={(e) => setToolSearch(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="icon-btn mini-btn"
                    aria-label="Reconnect and refresh tool schemas"
                    title="Reconnect & refresh tool schemas"
                    disabled={busyServerId === activeServer.id}
                    onClick={() => void handleConnectExisting(activeServer)}
                  >
                    <ArrowClockwise size={13} aria-hidden="true" />
                  </button>
                </div>

                {activeTools.length === 0 ? (
                  <div className="mcp-empty-rail">
                    <p>
                      {activeServer.lastError
                        ? <StudioError message={activeServer.lastError} />
                        : `Sign in to ${activeServer.name} to load its AI tools.`}
                    </p>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busyServerId === activeServer.id}
                      onClick={() => {
                        setTab("connect");
                        if (activeServer.transport !== "stdio") {
                          void beginBrowserSignIn(activeServer);
                        } else {
                          void handleConnectExisting(activeServer);
                        }
                      }}
                    >
                      <SignIn size={13} style={{ marginRight: 5 }} />
                      {activeServer.transport !== "stdio" ? "Sign in in Browser" : "Connect"}
                    </button>
                  </div>
                ) : (
                  <div className="mcp-tool-list">
                    {supportsGuided && !toolSearch.trim() && (
                      <button
                        type="button"
                        className={`mcp-tool-item is-guided-item ${
                          isGuidedSelected ? "is-active" : ""
                        }`}
                        onClick={() => setSelectedToolName(GUIDED_TOOL_ID)}
                      >
                        <strong className="truncate">
                          <Sparkle
                            size={12}
                            weight="fill"
                            style={{ marginRight: 5, verticalAlign: "-1px", color: "#a78bfa" }}
                            aria-hidden="true"
                          />
                          Generate &amp; Edit (Guided)
                        </strong>
                        <span className="meta-dim">
                          Auto-pick workspace, models &amp; canvas upload
                        </span>
                      </button>
                    )}

                    {primaryTools.map((tool) => (
                      <button
                        key={tool.name}
                        type="button"
                        className={`mcp-tool-item ${
                          !isGuidedSelected && activeTool?.name === tool.name
                            ? "is-active"
                            : ""
                        }`}
                        onClick={() => setSelectedToolName(tool.name)}
                      >
                        <strong className="truncate">{tool.title || tool.name}</strong>
                        {tool.description && (
                          <span className="meta-dim">
                            {summarizeDescription(tool.description).summary}
                          </span>
                        )}
                      </button>
                    ))}

                    {metaTools.length > 0 && (
                      <div className="mcp-meta-tools-group">
                        <button
                          type="button"
                          className="mcp-meta-toggle"
                          onClick={() => setShowMetaTools((v) => !v)}
                        >
                          {showMetaTools || toolSearch.trim() ? (
                            <CaretDown size={11} aria-hidden="true" />
                          ) : (
                            <CaretRight size={11} aria-hidden="true" />
                          )}
                          <span>Utility &amp; Meta Tools ({metaTools.length})</span>
                        </button>
                        {(showMetaTools || toolSearch.trim()) &&
                          metaTools.map((tool) => (
                            <button
                              key={tool.name}
                              type="button"
                              className={`mcp-tool-item ${
                                !isGuidedSelected && activeTool?.name === tool.name
                                  ? "is-active"
                                  : ""
                              }`}
                              onClick={() => setSelectedToolName(tool.name)}
                            >
                              <strong className="truncate">{tool.title || tool.name}</strong>
                              {tool.description && (
                                <span className="meta-dim">
                                  {summarizeDescription(tool.description).summary}
                                </span>
                              )}
                            </button>
                          ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </aside>

          {/* Right Stage: Context-Aware Suggestions + Guided Studio OR Unified Dynamic Form */}
          <div className="mcp-stage scroller">
            {/* Context-Aware Recommendations Ribbon based on live layer, selection & document */}
            {contextRecs.length > 0 && (
              <div className="mcp-ctx-ribbon" aria-label="Context-aware AI suggestions for your canvas">
                <div className="mcp-ctx-head">
                  <span className="mcp-ctx-kicker">
                    <Sparkle size={11} weight="fill" aria-hidden="true" />
                    Recommended for Your Canvas
                  </span>
                  <span className="meta-dim">
                    {hasSelection
                      ? `Selection active (${Math.round(doc?.selection?.width ?? 0)}×${Math.round(doc?.selection?.height ?? 0)}px)`
                      : activeLayer
                      ? `Layer: ${activeLayer.name} (${activeLayer.width}×${activeLayer.height})`
                      : "Start from prompt"}
                  </span>
                </div>
                <div className="mcp-ctx-cards">
                  {contextRecs.map((rec) => (
                    <button
                      key={rec.id}
                      type="button"
                      className="mcp-ctx-card"
                      onClick={() => {
                        if (rec.matchedServerId && rec.matchedToolName) {
                          setSelectedServerId(rec.matchedServerId);
                          setSelectedToolName(rec.matchedToolName);
                          setRecommendation(rec);
                          setStatusMsg({
                            tone: "info",
                            text: `Configured ${rec.matchedServerName} → ${rec.matchedToolName} for ${rec.badge.toLowerCase()}.`,
                          });
                        } else {
                          setMarketSearch(rec.suggestedMarketplaceId);
                          setMarketCategory("all");
                          setTab("connect");
                        }
                      }}
                    >
                      <div className="mcp-ctx-card-top">
                        <span className="mcp-ctx-badge">{rec.badge}</span>
                        <span className="mcp-cost-pill">{rec.estimatedLabel}</span>
                      </div>
                      <strong>{rec.title}</strong>
                      <span className="mcp-ctx-reason">{rec.reason}</span>
                      <span className="mcp-ctx-target">
                        {rec.matchedServerName
                          ? `Ready via ${rec.matchedServerName}`
                          : "Connect provider in Marketplace →"}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {!activeServer || (!isGuidedSelected && !activeTool) ? (
              <div className="mcp-empty-stage">
                <PlugsConnected size={28} weight="duotone" aria-hidden="true" />
                <h3>Connect any AI image studio in 1 click</h3>
                <p>
                  Sign in to Magnific, Hedra, Higgsfield, Scenario, fal.ai, or Replicate in
                  your browser — NeuralChroma automatically discovers every tool and binds your live
                  canvas, layer, or selection.
                </p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setTab("connect")}
                >
                  Choose a Provider
                </button>
              </div>
            ) : isGuidedSelected ? (
              <>
                <ScenarioGuidedStudio
                  server={activeServer}
                  doc={doc}
                  activeLayer={activeLayer}
                  hasSelection={hasSelection}
                  onJobStarted={(job) =>
                    setJobs((prev) => [job, ...prev.filter((j) => j.jobId !== job.jobId)])
                  }
                  onSpendUpdated={() => setSessionSpend(getSessionSpend())}
                  onStatus={(tone, text) => setStatusMsg({ tone, text })}
                />
                {jobs.filter((j) => j.serverId === activeServer.id).slice(0, 2).length > 0 && (
                  <div className="mcp-inline-results">
                    <div className="mcp-rail-head">
                      <span>Recent Output</span>
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() => setTab("jobs")}
                      >
                        All Results ({jobs.length})
                      </button>
                    </div>
                    {jobs
                      .filter((j) => j.serverId === activeServer.id)
                      .slice(0, 2)
                      .map((job) => (
                        <div key={job.jobId} className="mcp-job-card">
                          <div className="mcp-job-head">
                            <strong>{job.toolName}</strong>
                            <div className="btn-group">
                              <span className={`mcp-job-badge is-${job.state}`}>
                                {job.state === "running"
                                  ? job.stage || "Running…"
                                  : job.state === "completed"
                                  ? `${job.assets.length} image${
                                      job.assets.length === 1 ? "" : "s"
                                    }`
                                  : job.state}
                              </span>
                              {job.state === "running" && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-xs"
                                  onClick={() => void handleCancelRunningJob(job.jobId)}
                                >
                                  <Stop size={10} weight="fill" aria-hidden="true" /> Cancel
                                </button>
                              )}
                            </div>
                          </div>
                          {job.state === "running" && (
                            <div className="mcp-unified-progress">
                              <div className="mcp-unified-progress-bar" />
                            </div>
                          )}
                          <JobMessages job={job} />
                          {job.assets.length > 0 && (
                            <div className="mcp-asset-grid">
                              {job.assets.map((asset) => (
                                <div key={asset.path} className="mcp-asset-card">
                                  <AssetPreviewThumb asset={asset} />
                                  <div className="mcp-asset-actions">
                                    {doc && (
                                      <button
                                        type="button"
                                        className="btn btn-primary btn-xs"
                                        onClick={() => {
                                          onInsertAssetAsLayer(
                                            job,
                                            asset,
                                            Boolean(job.capturedRegion?.maskPath),
                                            lastRunParamsByJob[job.jobId]
                                          );
                                          onClose();
                                        }}
                                      >
                                        <Stack size={11} style={{ marginRight: 3 }} />
                                        {job.capturedRegion?.maskPath
                                          ? "Insert Masked"
                                          : "Insert Layer"}
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-xs"
                                      onClick={() => {
                                        onOpenAssetAsDocument(asset);
                                        onClose();
                                      }}
                                    >
                                      <FolderOpen size={11} style={{ marginRight: 3 }} />
                                      New Doc
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                  </div>
                )}
              </>
            ) : activeTool ? (
              <>
                <div className="mcp-tool-header">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="mcp-tool-title-row">
                      <h3>{activeTool.title || activeTool.name}</h3>
                      <code className="mcp-tool-code">{activeTool.name}</code>
                    </div>
                    {activeTool.description &&
                      (() => {
                        const { summary, hasMore } = summarizeDescription(activeTool.description);
                        return (
                          <div>
                            <p className="mcp-tool-desc">
                              {showFullDocs ? activeTool.description : summary}
                            </p>
                            {hasMore && (
                              <button
                                type="button"
                                className="text-btn"
                                style={{ marginTop: 3, fontSize: 11 }}
                                onClick={() => setShowFullDocs((v) => !v)}
                              >
                                {showFullDocs ? "Show less ▴" : "Full tool docs ▾"}
                              </button>
                            )}
                          </div>
                        );
                      })()}
                  </div>
                  <button
                    type="button"
                    className={`pill-toggle ${rawJsonMode ? "is-active" : ""}`}
                    onClick={() => {
                      if (!rawJsonMode) {
                        setRawArgsText(rawFormArguments(formValues));
                      }
                      setRawJsonMode((v) => !v);
                    }}
                    title="Edit raw JSON arguments directly"
                  >
                    <Code size={12} aria-hidden="true" />
                    <span>JSON</span>
                  </button>
                </div>

                {rawJsonMode ? (
                  <div className="mcp-form-fields">
                    <label className="field-label" htmlFor="mcp-raw-args">
                      Raw JSON Arguments (canvas bindings still override bound keys)
                    </label>
                    <textarea
                      id="mcp-raw-args"
                      className="text-area-input mcp-json-editor tabular"
                      rows={10}
                      value={rawArgsText}
                      onChange={(e) => setRawArgsText(e.target.value)}
                    />
                  </div>
                ) : (
                  <div className="mcp-form-fields">
                    {schemaProps.length === 0 && (
                      <p className="field-hint">
                        This tool takes no input parameters — click Run to invoke it directly.
                      </p>
                    )}

                    {schemaProps.map((prop) => {
                      if (prop.isImageLike || prop.isMaskLike) {
                        const bound = bindings[prop.key];
                        const sourceOpts: Array<{
                          id: McpCanvasSource;
                          label: string;
                          disabled?: boolean;
                        }> = [
                          { id: "full-canvas", label: "Full Canvas", disabled: !doc },
                          {
                            id: "active-layer",
                            label: "Active Layer",
                            disabled: !doc || !activeLayer,
                          },
                          {
                            id: "selection-crop",
                            label: "Selection Crop",
                            disabled: !doc || !hasSelection,
                          },
                          {
                            id: "selection-mask",
                            label: "Selection Mask",
                            disabled: !doc || !hasSelection,
                          },
                        ];
                        return (
                          <div key={prop.key} className="mcp-field-card is-image-binder">
                            <div className="mcp-field-head">
                              <span className="mcp-field-label">
                                <ImageIcon size={13} weight="duotone" aria-hidden="true" />
                                {prop.title}
                                {prop.required && <span className="mcp-req">*</span>}
                              </span>
                              {bound && (
                                <div className="mcp-bind-format">
                                  <span>Send as:</span>
                                  <select
                                    aria-label={`Format for ${prop.title}`}
                                    className="select-input mcp-mini-select"
                                    value={bound.format}
                                    onChange={(e) =>
                                      setBindings((prev) => ({
                                        ...prev,
                                        [prop.key]: {
                                          ...bound,
                                          format: e.target.value as McpImageFormat,
                                        },
                                      }))
                                    }
                                  >
                                    <option value={prop.isArray ? "data-uri-array" : "data-uri"}>Data URI</option>
                                    <option value={prop.isArray ? "base64-array" : "base64"}>Raw Base64</option>
                                    <option value={prop.isArray ? "file-path-array" : "file-path"}>Local File Path</option>
                                    {supportsPreparedUpload && (
                                      <option value={prop.isArray ? "prepared-upload-url-array" : "prepared-upload-url"}>
                                        Prepared Upload URL
                                      </option>
                                    )}
                                  </select>
                                </div>
                              )}
                            </div>

                            <div className="mcp-source-chips">
                              {sourceOpts.map((opt) => {
                                const isSel = bound?.source === opt.id;
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    disabled={opt.disabled}
                                    className={`mcp-src-chip ${isSel ? "is-active" : ""}`}
                                    onClick={() =>
                                      setBindings((prev) => ({
                                        ...prev,
                                        [prop.key]: {
                                          source: opt.id,
                                          format: prev[prop.key]?.format ?? defaultMcpImageFormat(prop, supportsPreparedUpload),
                                        },
                                      }))
                                    }
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                              <button
                                type="button"
                                className={`mcp-src-chip ${
                                  bound?.source === "disk-file" ? "is-active" : ""
                                }`}
                                onClick={() => void handleBindDiskFile(prop)}
                              >
                                <FileImage size={11} aria-hidden="true" />
                                File…
                              </button>
                              <button
                                type="button"
                                className={`mcp-src-chip ${!bound ? "is-active" : ""}`}
                                onClick={() =>
                                  setBindings((prev) => {
                                    const next = { ...prev };
                                    delete next[prop.key];
                                    return next;
                                  })
                                }
                              >
                                URL / Manual
                              </button>
                            </div>

                            {bound ? (
                              <div className="mcp-bound-note">
                                <Sparkle size={12} weight="fill" aria-hidden="true" />
                                <span>
                                  {bound.source === "full-canvas" &&
                                    `Captures full composited canvas (${doc?.width}×${doc?.height} PNG)`}
                                  {bound.source === "active-layer" &&
                                    `Captures active layer "${activeLayer?.name}" with transparency`}
                                  {bound.source === "selection-crop" &&
                                    "Captures active selection bounding box (auto-aligned for masked insert)"}
                                  {bound.source === "selection-mask" &&
                                    "Captures white-on-black inpaint selection mask"}
                                  {bound.source === "disk-file" &&
                                    `Bound file: ${bound.diskPath ?? "none"}`}
                                </span>
                              </div>
                            ) : (
                              <input
                                type="text"
                                className="text-input"
                                placeholder="https://… or data:image/png;base64,…"
                                value={String(formValues[prop.key] ?? "")}
                                onChange={(e) =>
                                  setFormValues((prev) => ({
                                    ...prev,
                                    [prop.key]: e.target.value,
                                  }))
                                }
                              />
                            )}
                            {prop.description && (
                              <p className="mcp-field-help">{prop.description}</p>
                            )}
                          </div>
                        );
                      }

                      if (prop.enumValues && prop.enumValues.length > 0) {
                        const choices = prop.enumValues;
                        const cur = formValues[prop.key] ?? "";
                        return (
                          <div key={prop.key} className="mcp-field-row">
                            <label className="mcp-field-label" htmlFor={`mcp-f-${prop.key}`}>
                              {prop.title}
                              {prop.required && <span className="mcp-req">*</span>}
                            </label>
                            {choices.length <= 5 ? (
                              <div className="segmented-mini">
                                {choices.map((v) => (
                                  <button
                                    key={String(v)}
                                    type="button"
                                    className={cur === v ? "is-active" : ""}
                                    onClick={() =>
                                      setFormValues((prev) => ({ ...prev, [prop.key]: v }))
                                    }
                                  >
                                    {String(v)}
                                  </button>
                                ))}
                              </div>
                            ) : (
                              <select
                                id={`mcp-f-${prop.key}`}
                                className="select-input"
                                value={String(cur)}
                                onChange={(e) =>
                                  setFormValues((prev) => ({
                                    ...prev,
                                    [prop.key]: choices.find((v) => String(v) === e.target.value) ?? "",
                                  }))
                                }
                              >
                                {!prop.required && <option value="">Default</option>}
                                {choices.map((v) => (
                                  <option key={String(v)} value={String(v)}>
                                    {String(v)}
                                  </option>
                                ))}
                              </select>
                            )}
                            {prop.description && (
                              <p className="mcp-field-help">{prop.description}</p>
                            )}
                          </div>
                        );
                      }

                      if (prop.type === "boolean") {
                        return (
                          <div key={prop.key} className="mcp-field-bool">
                            <label className="checkbox-label">
                              <input
                                type="checkbox"
                                checked={Boolean(formValues[prop.key])}
                                onChange={(e) =>
                                  setFormValues((prev) => ({
                                    ...prev,
                                    [prop.key]: e.target.checked,
                                  }))
                                }
                              />
                              <span>{prop.title}</span>
                            </label>
                            {prop.description && (
                              <span className="meta-dim">{prop.description}</span>
                            )}
                          </div>
                        );
                      }

                      if (prop.type === "number" || prop.type === "integer") {
                        const numVal = Number(formValues[prop.key] ?? prop.minimum ?? 0);
                        const hasRange =
                          prop.minimum !== undefined &&
                          prop.maximum !== undefined &&
                          prop.maximum > prop.minimum;
                        return (
                          <div key={prop.key} className="mcp-field-row">
                            {hasRange ? (
                              <StudioSlider
                                label={prop.title}
                                min={prop.minimum!}
                                max={prop.maximum!}
                                step={
                                  prop.type === "integer"
                                    ? 1
                                    : (prop.maximum! - prop.minimum!) / 100
                                }
                                value={numVal}
                                onChange={(v) =>
                                  setFormValues((prev) => ({
                                    ...prev,
                                    [prop.key]:
                                      prop.type === "integer"
                                        ? Math.round(v)
                                        : Number(v.toFixed(3)),
                                  }))
                                }
                              />
                            ) : (
                              <>
                                <label
                                  className="mcp-field-label"
                                  htmlFor={`mcp-f-${prop.key}`}
                                >
                                  {prop.title}
                                  {prop.required && <span className="mcp-req">*</span>}
                                </label>
                                <input
                                  id={`mcp-f-${prop.key}`}
                                  type="number"
                                  className="text-input tabular"
                                  min={prop.minimum}
                                  max={prop.maximum}
                                  step={prop.type === "integer" ? 1 : "any"}
                                  value={formValues[prop.key] === "" ? "" : numVal}
                                  onChange={(e) =>
                                    setFormValues((prev) => ({
                                      ...prev,
                                      [prop.key]: e.target.value === "" ? "" :
                                        prop.type === "integer"
                                          ? Math.round(Number(e.target.value) || 0)
                                          : Number(e.target.value) || 0,
                                    }))
                                  }
                                />
                              </>
                            )}
                            {prop.description && (
                              <p className="mcp-field-help">{prop.description}</p>
                            )}
                          </div>
                        );
                      }

                      if (prop.type === "object" || prop.type === "array") {
                        const err = fieldErrors[prop.key];
                        return (
                          <div
                            key={prop.key}
                            className={`mcp-field-row ${err ? "has-field-error" : ""}`}
                          >
                            <label className="mcp-field-label" htmlFor={`mcp-f-${prop.key}`}>
                              {prop.title}
                              {prop.required && <span className="mcp-req">*</span>}
                              <span className="mcp-tool-code" style={{ marginLeft: 4 }}>
                                {prop.type === "object" ? "JSON Object" : "JSON List"}
                              </span>
                            </label>
                            <textarea
                              id={`mcp-f-${prop.key}`}
                              className="text-area-input tabular"
                              rows={prop.type === "object" ? 3 : 2}
                              placeholder={
                                prop.type === "object"
                                  ? '{ "prompt": "…" }'
                                  : '["item1", "item2"] or comma-separated'
                              }
                              value={String(formValues[prop.key] ?? "")}
                              onChange={(e) => {
                                setFieldErrors((fe) => {
                                  if (!fe[prop.key]) return fe;
                                  const next = { ...fe };
                                  delete next[prop.key];
                                  return next;
                                });
                                setFormValues((prev) => ({
                                  ...prev,
                                  [prop.key]: e.target.value,
                                }));
                              }}
                            />
                            {err ? (
                              <span className="mcp-err-inline"><StudioError message={err} /></span>
                            ) : (
                              prop.description && (
                                <p className="mcp-field-help">
                                  {summarizeDescription(prop.description).summary}
                                </p>
                              )
                            )}
                          </div>
                        );
                      }

                      if (prop.isPromptLike) {
                        const err = fieldErrors[prop.key];
                        return (
                          <div
                            key={prop.key}
                            className={`mcp-field-row ${err ? "has-field-error" : ""}`}
                          >
                            <label className="mcp-field-label" htmlFor={`mcp-f-${prop.key}`}>
                              {prop.title}
                              {prop.required && <span className="mcp-req">*</span>}
                            </label>
                            <textarea
                              id={`mcp-f-${prop.key}`}
                              className="text-area-input"
                              rows={3}
                              placeholder={
                                summarizeDescription(prop.description).summary ||
                                `Enter ${prop.title.toLowerCase()}…`
                              }
                              value={String(formValues[prop.key] ?? "")}
                              onChange={(e) => {
                                setFieldErrors((fe) => {
                                  if (!fe[prop.key]) return fe;
                                  const next = { ...fe };
                                  delete next[prop.key];
                                  return next;
                                });
                                setFormValues((prev) => ({
                                  ...prev,
                                  [prop.key]: e.target.value,
                                }));
                              }}
                            />
                            {err && <span className="mcp-err-inline"><StudioError message={err} /></span>}
                          </div>
                        );
                      }

                      const err = fieldErrors[prop.key];
                      return (
                        <div
                          key={prop.key}
                          className={`mcp-field-row ${err ? "has-field-error" : ""}`}
                        >
                          <label className="mcp-field-label" htmlFor={`mcp-f-${prop.key}`}>
                            {prop.title}
                            {prop.required && <span className="mcp-req">*</span>}
                          </label>
                          <input
                            id={`mcp-f-${prop.key}`}
                            type="text"
                            className="text-input"
                            placeholder={summarizeDescription(prop.description).summary || ""}
                            value={String(formValues[prop.key] ?? "")}
                            onChange={(e) => {
                              setFieldErrors((fe) => {
                                if (!fe[prop.key]) return fe;
                                const next = { ...fe };
                                delete next[prop.key];
                                return next;
                              });
                              setFormValues((prev) => ({
                                ...prev,
                                [prop.key]: e.target.value,
                              }));
                            }}
                          />
                          {err && <span className="mcp-err-inline"><StudioError message={err} /></span>}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Inline Recent Outputs for this Server */}
                {jobs.filter((j) => j.serverId === activeServer.id).slice(0, 2).length > 0 && (
                  <div className="mcp-inline-results">
                    <div className="mcp-rail-head">
                      <span>Recent Output</span>
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() => setTab("jobs")}
                      >
                        All Results ({jobs.length})
                      </button>
                    </div>
                    {jobs
                      .filter((j) => j.serverId === activeServer.id)
                      .slice(0, 2)
                      .map((job) => (
                        <div key={job.jobId} className="mcp-job-card">
                          <div className="mcp-job-head">
                            <strong>{job.toolName}</strong>
                            <div className="btn-group">
                              <span className={`mcp-job-badge is-${job.state}`}>
                                {job.state === "running"
                                  ? job.stage || "Running…"
                                  : job.state === "completed"
                                  ? `${job.assets.length} image${
                                      job.assets.length === 1 ? "" : "s"
                                    }`
                                  : job.state}
                              </span>
                              {job.state === "running" && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-xs"
                                  onClick={() => void handleCancelRunningJob(job.jobId)}
                                >
                                  <Stop size={10} weight="fill" aria-hidden="true" /> Cancel
                                </button>
                              )}
                            </div>
                          </div>
                          {job.state === "running" && (
                            <div className="mcp-unified-progress">
                              <div className="mcp-unified-progress-bar" />
                            </div>
                          )}
                          <JobMessages job={job} />
                          {job.assets.length > 0 && (
                            <div className="mcp-asset-grid">
                              {job.assets.map((asset) => (
                                <div key={asset.path} className="mcp-asset-card">
                                  <AssetPreviewThumb asset={asset} />
                                  <div className="mcp-asset-actions">
                                    {doc && (
                                      <button
                                        type="button"
                                        className="btn btn-primary btn-xs"
                                        onClick={() => {
                                          onInsertAssetAsLayer(
                                            job,
                                            asset,
                                            Boolean(job.capturedRegion?.maskPath),
                                            lastRunParamsByJob[job.jobId]
                                          );
                                          onClose();
                                        }}
                                      >
                                        <Stack size={11} style={{ marginRight: 3 }} />
                                        {job.capturedRegion?.maskPath
                                          ? "Insert Masked"
                                          : "Insert Layer"}
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-xs"
                                      onClick={() => {
                                        onOpenAssetAsDocument(asset);
                                        onClose();
                                      }}
                                    >
                                      <FolderOpen size={11} style={{ marginRight: 3 }} />
                                      New Doc
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                          {job.textOutput && job.assets.length === 0 && (
                            <pre className="diag-pre">{job.state === "failed" ? <StudioError message={job.textOutput} /> : job.textOutput}</pre>
                          )}
                        </div>
                      ))}
                  </div>
                )}

                {/* Sticky Frosted Run Footer with Cost Transparency & Unified Seed Control */}
                <div className="mcp-run-footer">
                  <div className="mcp-run-footer-meta">
                    <span
                      className={`mcp-cost-pill ${activeCostEst.source === "free" ? "is-free" : ""}`}
                      title={activeCostEst.detail}
                    >
                      <CurrencyDollar size={10} aria-hidden="true" />
                      {activeCostEst.label}
                    </span>
                    {unifiedSchema.seedKey && (
                      <button
                        type="button"
                        className="pill-toggle"
                        title="Roll a reproducible random seed for this run"
                        onClick={() =>
                          setFormValues((prev) => ({
                            ...prev,
                            [unifiedSchema.seedKey!]: Math.floor(Math.random() * 2147483647),
                          }))
                        }
                      >
                        <DiceFive size={12} aria-hidden="true" />
                        <span>
                          Seed:{" "}
                          {formValues[unifiedSchema.seedKey] !== undefined &&
                          formValues[unifiedSchema.seedKey] !== ""
                            ? String(formValues[unifiedSchema.seedKey])
                            : "Auto"}
                        </span>
                      </button>
                    )}
                    <span className="meta-dim">
                      {doc
                        ? `Target: ${doc.name} (${doc.width}×${doc.height})`
                        : "Opens as new document"}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary mcp-run-btn"
                    disabled={submitting}
                    title={activeCostEst.detail}
                    onClick={() => void handleRunTool()}
                  >
                    <Play size={13} weight="fill" aria-hidden="true" />
                    <span>
                      {submitting
                        ? "Launching…"
                        : `Run ${activeTool.title || activeTool.name} · ${activeCostEst.label}`}
                    </span>
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}

      {/* TAB 3: MULTI-PROVIDER WORKFLOW CHAINING (kept mounted while dialog is open so tab switches never orphan paid runs) */}
      <div style={{ display: tab === "chains" ? "contents" : "none" }}>
        <McpWorkflowChainsTab
          workerSession={doc?.session}
          onProtocolFailure={onProtocolFailure}
          doc={doc}
          activeLayer={activeLayer}
          servers={servers}
          onInsertAssetAsLayer={async (job, asset, masked, closeAfter = true) => {
            const layerId = await onInsertAssetAsLayer(job, asset, masked, {
              prompt: `${job.serverName}: ${job.toolName}`,
              costLabel: estimateToolCost(
                servers.find((s) => s.id === job.serverId),
                servers
                  .find((s) => s.id === job.serverId)
                  ?.cachedTools.find((t) => t.name === job.toolName)
              ).label,
            });
            if (closeAfter && layerId) {
              onClose();
            }
            return layerId;
          }}
          onApplySnapshot={onApplySnapshot}
          onOpenAssetAsDocument={(asset) => {
            onOpenAssetAsDocument(asset);
            onClose();
          }}
          onSpendUpdated={() => setSessionSpend(getSessionSpend())}
          onSwitchToConnect={() => setTab("connect")}
        />
      </div>

      {/* TAB 3: BACKGROUND JOBS & NON-DESTRUCTIVE CANDIDATE GALLERY */}
      {tab === "jobs" && (
        <div className="mcp-jobs-pane scroller">
          {jobs.length === 0 ? (
            <div className="mcp-empty-stage">
              <Stack size={26} weight="duotone" aria-hidden="true" />
              <h3>No generations yet</h3>
              <p>
                Run any tool from a connected MCP studio — results appear here so you can
                compare and insert them non-destructively onto a new layer or document.
              </p>
            </div>
          ) : (
            <div className="mcp-jobs-list">
              {jobs.map((job) => (
                <div key={job.jobId} className="mcp-job-card">
                  <div className="mcp-job-head">
                    <div>
                      <strong>
                        {job.serverName} → {job.toolName}
                      </strong>
                      <span className="meta-dim tabular" style={{ marginLeft: 8 }}>
                        {job.durationMs ? `${(job.durationMs / 1000).toFixed(1)}s` : "Running…"}
                      </span>
                    </div>
                    <div className="btn-group">
                      <span className={`mcp-job-badge is-${job.state}`}>{job.state}</span>
                      {job.state === "running" && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          onClick={() => void handleCancelRunningJob(job.jobId)}
                        >
                          <Stop size={10} weight="fill" aria-hidden="true" /> Cancel
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn mini-btn"
                        aria-label={`Discard job ${job.toolName}`}
                        title="Discard job"
                        onClick={() => {
                          if (isTauri) {
                            void discardMcpJob(job.jobId)
                              .then(() =>
                                setJobs((prev) =>
                                  prev.filter((j) => j.jobId !== job.jobId)
                                )
                              )
                              .catch(() => {});
                          } else {
                            setJobs((prev) => prev.filter((j) => j.jobId !== job.jobId));
                          }
                        }}
                      >
                        <Trash size={12} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <JobMessages job={job} />
                  {job.assets.length > 0 && (
                    <div className="mcp-asset-grid">
                      {job.assets.map((asset) => (
                        <div key={asset.path} className="mcp-asset-card">
                          <AssetPreviewThumb asset={asset} />
                          <div className="mcp-asset-actions">
                            {doc && (
                              <button
                                type="button"
                                className="btn btn-primary btn-xs"
                                onClick={() => {
                                  onInsertAssetAsLayer(
                                    job,
                                    asset,
                                    Boolean(job.capturedRegion?.maskPath)
                                  );
                                  onClose();
                                }}
                              >
                                <Stack size={11} style={{ marginRight: 3 }} />
                                {job.capturedRegion?.maskPath
                                  ? "Insert Masked Layer"
                                  : "Insert as Layer"}
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-secondary btn-xs"
                              onClick={() => {
                                onOpenAssetAsDocument(asset);
                                onClose();
                              }}
                            >
                              <FolderOpen size={11} style={{ marginRight: 3 }} />
                              Open as New Doc
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {job.textOutput && (
                    <pre className="diag-pre" style={{ marginTop: 6 }}>
                      {job.state === "failed" ? <StudioError message={job.textOutput} /> : job.textOutput}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </dialog>
  );
};
