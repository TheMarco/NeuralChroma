import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowClockwise,
  Check,
  Eye,
  EyeSlash,
  FolderOpen,
  Image as ImageIcon,
  PencilSimple,
  PlugsConnected,
  SlidersHorizontal,
  Sparkle,
  Trash,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import {
  DocumentSnapshot,
  LayerNode,
  McpOutputAsset,
  McpRunJob,
  McpServerConfig,
  cancelMcpJob,
  listMcpJobs,
  readMcpAsset,
} from "../protocol";
import { getActiveBrandStylePrompt } from "./BrandKitDialog";
import {
  InlineAiScope,
  InlineAiTarget,
  buildDirectInlineTargets,
  executeInlineAiTarget,
  isCatalogModelServer,
  loadScenarioInlineCatalog,
  resolveInlineSourceLayerId,
} from "../utils/inlineMcp";
import { sanitizeInlineError } from "../utils/inlineError";
import { estimateToolCost, recordSessionSpend } from "../utils/mcpIntelligence";

export interface InlineAiLiveProgress {
  jobId: string | null;
  targetLabel: string;
  prompt: string;
  stage: string;
  step: number;
  total: number;
  elapsedSec: number;
  scope: InlineAiScope;
  bounds: { x: number; y: number; width: number; height: number } | null;
  onCancel: () => void;
}

interface InlineAiBarProps {
  open: boolean;
  hideCollapsedLauncher?: boolean;
  doc: DocumentSnapshot;
  activeLayer: LayerNode | null;
  servers: McpServerConfig[];
  initialScope?: InlineAiScope | null;
  onToggleOpen: (open: boolean) => void;
  onOpenFullStudio: (serverId?: string) => void;
  /** Inserts the generated asset as a non-destructive layer and returns the new layerId. */
  onInsertAssetAsLayer: (
    job: McpRunJob,
    asset: McpOutputAsset,
    masked: boolean,
    recipeHint?: {
      prompt?: string;
      modelId?: string | null;
      seed?: number | null;
      params?: Record<string, unknown>;
      costLabel?: string;
    }
  ) => Promise<string | null>;
  onDiscardLayer: (layerId: string) => Promise<void>;
  onTogglePreviewVisibility?: (layerId: string, visible: boolean) => Promise<void> | void;
  /** Clears the canvas selection after Keep for masked generations. */
  onClearSelection?: () => Promise<void> | void;
  onOpenAssetAsDocument: (asset: McpOutputAsset) => void;
  onLiveProgressChange?: (progress: InlineAiLiveProgress | null) => void;
}

const LAST_TARGET_KEY = "neuralchroma:inline-ai-target:v1";

const DEMO_PREVIEW_DATA_URI =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="64" viewBox="0 0 96 64">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0%" stop-color="#6d28d9"/><stop offset="55%" stop-color="#2563eb"/>' +
      '<stop offset="100%" stop-color="#10b981"/></linearGradient></defs>' +
      '<rect width="96" height="64" rx="8" fill="url(#g)"/>' +
      '<circle cx="34" cy="32" r="10" fill="#34d399" opacity="0.9"/>' +
      '<circle cx="62" cy="32" r="10" fill="#34d399" opacity="0.9"/>' +
      '<circle cx="34" cy="32" r="4" fill="#0f172a"/>' +
      '<circle cx="62" cy="32" r="4" fill="#0f172a"/></svg>'
  );

const InlineAssetThumb: React.FC<{ asset: McpOutputAsset }> = ({ asset }) => {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri || asset.path.startsWith("data:")) {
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
        objUrl = URL.createObjectURL(
          new Blob([copy], { type: asset.mimeType || "image/png" })
        );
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
      <span className="inline-ai-thumb-ph">
        <ImageIcon size={14} weight="duotone" aria-hidden="true" />
      </span>
    );
  }
  return <img src={url} alt={asset.sourceLabel} className="inline-ai-thumb-img" />;
};

export const InlineAiStatusPill: React.FC<{
  kind: "error" | "info";
  message: string;
  onDismiss: () => void;
}> = ({ kind, message, onDismiss }) => {
  const { visible, full } = useMemo(() => sanitizeInlineError(message), [message]);
  const error = kind === "error";
  return (
    <div
      className={`inline-ai-status-pill is-${kind}`}
      role={error ? "alert" : "status"}
      title={full}
    >
      {error
        ? <WarningCircle size={14} weight="fill" aria-hidden="true" />
        : <Sparkle size={13} weight="fill" aria-hidden="true" />}
      <span className="truncate">{visible}</span>
      <button
        type="button"
        className="icon-btn mini-btn"
        aria-label={error ? "Dismiss AI notice" : "Dismiss AI output"}
        onClick={onDismiss}
      >
        <X size={11} aria-hidden="true" />
      </button>
    </div>
  );
};

export const InlineAiBar: React.FC<InlineAiBarProps> = ({
  open,
  hideCollapsedLauncher = false,
  doc,
  activeLayer,
  servers,
  initialScope,
  onToggleOpen,
  onOpenFullStudio,
  onInsertAssetAsLayer,
  onDiscardLayer,
  onTogglePreviewVisibility,
  onClearSelection,
  onOpenAssetAsDocument,
  onLiveProgressChange,
}) => {
  const isTauri =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const hasSelection = Boolean(doc.selection && !doc.selection.empty);

  const [scope, setScope] = useState<InlineAiScope>(
    hasSelection ? "selection" : "canvas"
  );
  const [prompt, setPrompt] = useState("");
  const [modelInput, setModelInput] = useState({ key: "", value: "" });
  const [scenarioTargets, setScenarioTargets] = useState<InlineAiTarget[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string>(() => {
    try {
      return window.localStorage.getItem(LAST_TARGET_KEY) ?? "";
    } catch {
      return "";
    }
  });

  // Active inline job & live preview layer tracking
  const [activeJob, setActiveJob] = useState<McpRunJob | null>(null);
  const [activeAssetIdx, setActiveAssetIdx] = useState<number>(0);
  const [previewLayerId, setPreviewLayerId] = useState<string | null>(null);
  const [comparingOriginal, setComparingOriginal] = useState(false);
  const [editingPrompt, setEditingPrompt] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [applyingAsset, setApplyingAsset] = useState(false);
  const [startedAtMs, setStartedAtMs] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [inlineError, setInlineError] = useState<string | null>(null);

  // Refs isolated from polling cleanup so async layer insertion ALWAYS resolves cleanly!
  const mountedRef = useRef(true);
  const runGenRef = useRef(0);
  const autoAppliedJobIdRef = useRef<string | null>(null);
  const originLayerIdRef = useRef<string | null>(null);
  const onInsertRef = useRef(onInsertAssetAsLayer);
  onInsertRef.current = onInsertAssetAsLayer;
  const lastRunRecipeRef = useRef<{
    prompt: string;
    modelId?: string | null;
    costLabel?: string;
  }>({ prompt: "" });
  const demoTimersRef = useRef<number[]>([]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      demoTimersRef.current.forEach((id) => window.clearTimeout(id));
      onLiveProgressChange?.(null);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const directTargets = useMemo(() => buildDirectInlineTargets(servers), [servers]);
  const allTargets = useMemo(
    () => [...scenarioTargets, ...directTargets],
    [directTargets, scenarioTargets]
  );

  // Sync scope smoothly when opened with an explicit scope or selection changes
  useEffect(() => {
    if (!open) return;
    if (initialScope) {
      setScope(initialScope);
    } else if (hasSelection) {
      setScope("selection");
    } else if (scope === "selection") {
      setScope("canvas");
    }
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [hasSelection, initialScope, open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Silently load models from any connected catalog MCP (like Scenario) when bar opens
  useEffect(() => {
    if (!open) return;
    const catalogServers = servers.filter(
      (s) => s.cachedTools.length > 0 && isCatalogModelServer(s)
    );
    if (catalogServers.length === 0) {
      setScenarioTargets([]);
      return;
    }

    let alive = true;
    setLoadingModels(true);
    void Promise.all(
      catalogServers.map(async (srv) => {
        try {
          const cat = await loadScenarioInlineCatalog(srv, isTauri);
          if (!cat) return [] as InlineAiTarget[];
          return cat.models.map((m) => ({
            key: `scenario:${srv.id}:${m.id}`,
            kind: "scenario-model" as const,
            serverId: srv.id,
            serverName: srv.name,
            label: `${srv.name} · ${m.name}`,
            shortLabel: m.name,
            description: m.description,
            modelId: m.id,
            teamId: cat.teamId,
            projectId: cat.projectId,
            promptOptional: false,
            acceptsImage: true,
          }));
        } catch {
          return [] as InlineAiTarget[];
        }
      })
    )
      .then((nested) => {
        if (!alive) return;
        setScenarioTargets(nested.flat());
      })
      .finally(() => {
        if (alive) setLoadingModels(false);
      });

    return () => {
      alive = false;
    };
  }, [isTauri, open, servers]);

  // Keep selectedKey valid when targets load
  const selectedTarget: InlineAiTarget | null = useMemo(() => {
    if (allTargets.length === 0) return null;
    return allTargets.find((t) => t.key === selectedKey) ?? allTargets[0];
  }, [allTargets, selectedKey]);

  const modelId = selectedTarget?.modelInputKey && modelInput.key === selectedTarget.key
    ? modelInput.value.trim() : "";

  const selectTargetKey = useCallback((k: string) => {
    setSelectedKey(k);
    try {
      window.localStorage.setItem(LAST_TARGET_KEY, k);
    } catch {
      // ignore storage failures
    }
  }, []);

  // Apply a completed job's output image cleanly onto the canvas, independent of poll interval cleanup
  const applyCompletedJobAsset = useCallback(
    async (job: McpRunJob, idx: number, genId: number) => {
      const asset = job.assets[idx];
      if (!asset) return;
      if (mountedRef.current && runGenRef.current === genId) {
        setActiveAssetIdx(idx);
        setApplyingAsset(true);
        setComparingOriginal(false);
        setEditingPrompt(false);
      }
      try {
        const masked = Boolean(job.capturedRegion?.maskPath);
        const createdLayerId = await onInsertRef.current(
          job,
          asset,
          masked,
          lastRunRecipeRef.current
        );
        if (mountedRef.current && runGenRef.current === genId) {
          setPreviewLayerId(createdLayerId);
        }
      } catch (err) {
        if (mountedRef.current && runGenRef.current === genId) {
          setInlineError(String(err));
        }
      } finally {
        if (mountedRef.current && runGenRef.current === genId) {
          setApplyingAsset(false);
          setStartedAtMs(null);
        }
      }
    },
    []
  );

  // Key polling strictly on the running jobId so state transitions never cancel in-flight layer insertion!
  const runningJobId = activeJob?.state === "running" ? activeJob.jobId : null;

  useEffect(() => {
    if (!isTauri || !runningJobId) return;
    let pollStopped = false;
    const genId = runGenRef.current;

    const pollOnce = () => {
      void listMcpJobs()
        .then((list) => {
          if (pollStopped || !mountedRef.current || runGenRef.current !== genId) return;
          const fresh = list.find((j) => j.jobId === runningJobId);
          if (!fresh) return;

          if (fresh.state === "running") {
            setActiveJob(fresh);
            return;
          }

          pollStopped = true;
          setActiveJob(fresh);

          if (fresh.state === "failed") {
            setStartedAtMs(null);
            setInlineError(fresh.error || "Generation failed.");
          } else if (
            fresh.state === "completed" &&
            fresh.assets.length > 0 &&
            autoAppliedJobIdRef.current !== fresh.jobId
          ) {
            autoAppliedJobIdRef.current = fresh.jobId;
            if (fresh.warnings && fresh.warnings.length > 0) {
              setInlineError(fresh.warnings.join(" · "));
            }
            void applyCompletedJobAsset(fresh, 0, genId);
          } else if (fresh.state === "completed" && fresh.assets.length === 0) {
            setStartedAtMs(null);
            setInlineError(
              fresh.warnings && fresh.warnings.length > 0
                ? fresh.warnings.join(" · ")
                : fresh.textOutput
                ? fresh.textOutput
                : "Tool finished but returned no image output."
            );
          }
        })
        .catch(() => {});
    };

    const timer = window.setInterval(pollOnce, 500);
    return () => {
      pollStopped = true;
      window.clearInterval(timer);
    };
  }, [applyCompletedJobAsset, isTauri, runningJobId]);

  const handleRun = useCallback(async () => {
    if (!selectedTarget) return;
    const preResolvedSourceLayerId = resolveInlineSourceLayerId(
      activeLayer?.id ?? null,
      previewLayerId,
      originLayerIdRef.current
    );
    if (scope === "layer" && !preResolvedSourceLayerId) {
      setInlineError("Select a layer before running AI in Active Layer scope.");
      return;
    }
    if (selectedTarget.modelInputKey && !modelId) {
      setInlineError("Enter a model ID to run this tool.");
      inputRef.current?.focus();
      return;
    }
    if (!selectedTarget.promptOptional && !prompt.trim()) {
      setInlineError(
        'Type a short prompt first — e.g. "make her eyes green" or "warm studio rim light".'
      );
      inputRef.current?.focus();
      return;
    }

    const genId = ++runGenRef.current;
    setInlineError(null);
    setEditingPrompt(false);
    setComparingOriginal(false);

    if (!isTauri) {
      demoTimersRef.current.forEach((id) => window.clearTimeout(id));
      demoTimersRef.current = [];
      const demoId = `demo-${Date.now()}`;
      const now = Date.now();
      setStartedAtMs(now);
      setElapsedSec(0);
      setApplyingAsset(false);
      setActiveJob({
        jobId: demoId,
        state: "running",
        stage: `Uploading ${scope === "selection" ? "selection" : "canvas"} to ${selectedTarget.serverName}…`,
        stageStep: 1,
        stageTotal: 3,
        serverId: selectedTarget.serverId,
        serverName: selectedTarget.serverName,
        toolName: selectedTarget.shortLabel,
        createdAtMs: now,
        assets: [],
        textOutput: "",
      });
      const t1 = window.setTimeout(() => {
        if (!mountedRef.current || runGenRef.current !== genId) return;
        setActiveJob((cur) =>
          cur && cur.jobId === demoId && cur.state === "running"
            ? {
                ...cur,
                stage: `Generating with ${selectedTarget.label}…`,
                stageStep: 2,
              }
            : cur
        );
      }, 1100);
      const t2 = window.setTimeout(() => {
        if (!mountedRef.current || runGenRef.current !== genId) return;
        setApplyingAsset(true);
        setActiveJob((cur) =>
          cur && cur.jobId === demoId
            ? {
                ...cur,
                state: "completed",
                stage: "Fitting & blending into canvas…",
                stageStep: 3,
                durationMs: 2400,
                assets: [
                  {
                    index: 0,
                    path: DEMO_PREVIEW_DATA_URI,
                    mimeType: "image/svg+xml",
                    bytes: 512,
                    sourceLabel: selectedTarget.shortLabel,
                  },
                ],
                textOutput: "",
              }
            : cur
        );
      }, 2300);
      const t3 = window.setTimeout(() => {
        if (!mountedRef.current || runGenRef.current !== genId) return;
        setApplyingAsset(false);
        setStartedAtMs(null);
      }, 2900);
      demoTimersRef.current = [t1, t2, t3];
      return;
    }

    setSubmitting(true);
    setStartedAtMs(Date.now());
    setElapsedSec(0);
    try {
      // Preserve the original source layer ID BEFORE deleting any previous preview layer,
      // because inserting a preview layer auto-selects it as activeLayer!
      const sourceLayerId = resolveInlineSourceLayerId(
        activeLayer?.id ?? null,
        previewLayerId,
        originLayerIdRef.current
      );
      originLayerIdRef.current = sourceLayerId;

      // Remove any unkept preview layer before regenerating so the layer stack stays clean
      if (previewLayerId) {
        const oldId = previewLayerId;
        setPreviewLayerId(null);
        await onDiscardLayer(oldId).catch(() => {});
      }
      const styleLock = getActiveBrandStylePrompt();
      const effectivePrompt = selectedTarget.modelInputKey ? "" : styleLock
        ? `${prompt.trim()}${prompt.trim() ? ". " : ""}Brand style guidelines: ${styleLock}`
        : prompt;
      const targetSrv = servers.find((s) => s.id === selectedTarget.serverId);
      const targetTool =
        selectedTarget.tool ??
        targetSrv?.cachedTools.find((t) => t.name === "model_run");
      const costEst = estimateToolCost(targetSrv, targetTool);
      lastRunRecipeRef.current = {
        prompt: effectivePrompt.trim() || selectedTarget.label,
        modelId: selectedTarget.modelId ?? (modelId || null),
        costLabel: costEst.label,
      };
      const job = await executeInlineAiTarget({
        target: modelId ? { ...selectedTarget, modelId } : selectedTarget,
        prompt: effectivePrompt,
        scope,
        workerSession: doc.session,
        documentId: doc.document,
        incarnation: doc.incarnation,
        activeLayerId: sourceLayerId,
        hasSelection,
      });
      // If user clicked Cancel during "Preparing…" or switched tabs before executeInlineAiTarget
      // resolved, immediately cancel the newly created backend job so paid generation stops!
      if (!mountedRef.current || runGenRef.current !== genId) {
        if (isTauri && job?.jobId) {
          void cancelMcpJob(job.jobId).catch(() => {});
        }
        return;
      }
      recordSessionSpend(costEst);
      autoAppliedJobIdRef.current = null;
      setActiveJob(job);
      setActiveAssetIdx(0);
    } catch (err) {
      if (!mountedRef.current || runGenRef.current !== genId) return;
      setInlineError(String(err));
      setStartedAtMs(null);
    } finally {
      if (mountedRef.current && runGenRef.current === genId) {
        setSubmitting(false);
      }
    }
  }, [
    activeLayer?.id,
    doc.document,
    doc.incarnation,
    doc.session,
    hasSelection,
    isTauri,
    onDiscardLayer,
    previewLayerId,
    prompt,
    modelId,
    scope,
    selectedTarget,
  ]);

  const handleSwapCandidate = useCallback(
    async (idx: number) => {
      if (!activeJob || !activeJob.assets[idx]) return;
      if (idx === activeAssetIdx && previewLayerId) return;
      const genId = ++runGenRef.current;
      if (previewLayerId) {
        const oldId = previewLayerId;
        setPreviewLayerId(null);
        await onDiscardLayer(oldId).catch(() => {});
      }
      await applyCompletedJobAsset(activeJob, idx, genId);
    },
    [activeAssetIdx, activeJob, applyCompletedJobAsset, onDiscardLayer, previewLayerId]
  );

  const handleToggleCompare = useCallback(async () => {
    if (!previewLayerId || !onTogglePreviewVisibility) {
      setComparingOriginal((v) => !v);
      return;
    }
    const nextOriginal = !comparingOriginal;
    setComparingOriginal(nextOriginal);
    await onTogglePreviewVisibility(previewLayerId, !nextOriginal);
  }, [comparingOriginal, onTogglePreviewVisibility, previewLayerId]);

  const handleKeep = useCallback(async () => {
    if (comparingOriginal && previewLayerId && onTogglePreviewVisibility) {
      await onTogglePreviewVisibility(previewLayerId, true);
    }
    if (activeJob?.capturedRegion?.maskPath) {
      await onClearSelection?.();
    }
    setComparingOriginal(false);
    setEditingPrompt(false);
    setPreviewLayerId(null);
    originLayerIdRef.current = null;
    setActiveJob(null);
    setPrompt("");
    onToggleOpen(false);
  }, [activeJob?.capturedRegion?.maskPath, comparingOriginal, onClearSelection, onToggleOpen, onTogglePreviewVisibility, previewLayerId]);

  const handleDiscard = useCallback(async () => {
    setComparingOriginal(false);
    setEditingPrompt(false);
    originLayerIdRef.current = null;
    if (previewLayerId) {
      const id = previewLayerId;
      setPreviewLayerId(null);
      await onDiscardLayer(id).catch(() => {});
    }
    setActiveJob(null);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [onDiscardLayer, previewLayerId]);

  const activeJobIdRef = useRef<string | null>(null);
  activeJobIdRef.current = activeJob?.state === "running" ? activeJob.jobId : null;
  useEffect(() => {
    return () => {
      runGenRef.current += 1;
      if (isTauri && activeJobIdRef.current) {
        void cancelMcpJob(activeJobIdRef.current).catch(() => {});
      }
    };
  }, [isTauri]);

  const handleCancelRunning = useCallback(() => {
    runGenRef.current += 1;
    demoTimersRef.current.forEach((id) => window.clearTimeout(id));
    demoTimersRef.current = [];
    if (isTauri && activeJob?.jobId) {
      void cancelMcpJob(activeJob.jobId).catch(() => {});
    }
    setActiveJob(null);
    setSubmitting(false);
    setApplyingAsset(false);
    setStartedAtMs(null);
  }, [activeJob?.jobId, isTauri]);

  const isRunning = submitting || applyingAsset || activeJob?.state === "running";
  const hasReadyProviders = servers.some((s) => s.cachedTools.length > 0);
  const hasCompletedAssets =
    !isRunning &&
    activeJob?.state === "completed" &&
    activeJob.assets.length > 0;
  const showReviewBar = hasCompletedAssets && !editingPrompt;

  // Live 1-second elapsed timer while generating
  useEffect(() => {
    if (!isRunning) {
      setElapsedSec(0);
      return;
    }
    const base = startedAtMs ?? activeJob?.createdAtMs ?? Date.now();
    const tick = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - base) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [activeJob?.createdAtMs, isRunning, startedAtMs]);

  const liveStageText = submitting
    ? `Preparing ${scope === "selection" ? "selection" : "canvas"}…`
    : applyingAsset
    ? "Blending into canvas…"
    : activeJob?.stage || `Generating with ${selectedTarget?.label ?? "AI Studio"}…`;
  const liveStep = submitting
    ? 1
    : applyingAsset
    ? activeJob?.stageTotal ?? 3
    : activeJob?.stageStep ?? 1;
  const liveTotal = activeJob?.stageTotal ?? 3;
  const progressPct = Math.min(
    96,
    Math.round(((liveStep - 0.35) / Math.max(1, liveTotal)) * 100)
  );
  const formattedTimer = `${Math.floor(elapsedSec / 60)}:${String(elapsedSec % 60).padStart(2, "0")}`;

  // Broadcast live progress to App.tsx for the translucent on-canvas aurora shimmer veil
  useEffect(() => {
    if (!onLiveProgressChange) return;
    if (!isRunning) {
      onLiveProgressChange(null);
      return;
    }
    const selBounds =
      scope === "selection" && doc.selection && !doc.selection.empty
        ? {
            x: doc.selection.x,
            y: doc.selection.y,
            width: doc.selection.width,
            height: doc.selection.height,
          }
        : activeJob?.capturedRegion
        ? {
            x: activeJob.capturedRegion.x,
            y: activeJob.capturedRegion.y,
            width: activeJob.capturedRegion.width,
            height: activeJob.capturedRegion.height,
          }
        : { x: 0, y: 0, width: doc.width, height: doc.height };

    onLiveProgressChange({
      jobId: activeJob?.jobId ?? null,
      targetLabel: selectedTarget?.label ?? activeJob?.serverName ?? "AI Studio",
      prompt: prompt.trim(),
      stage: liveStageText,
      step: liveStep,
      total: liveTotal,
      elapsedSec,
      scope,
      bounds: selBounds,
      onCancel: handleCancelRunning,
    });
  }, [
    activeJob?.capturedRegion,
    activeJob?.jobId,
    activeJob?.serverName,
    doc.height,
    doc.selection,
    doc.width,
    elapsedSec,
    handleCancelRunning,
    isRunning,
    liveStageText,
    liveStep,
    liveTotal,
    onLiveProgressChange,
    prompt,
    scope,
    selectedTarget?.label,
  ]);

  // Group dropdown options cleanly by server name (must stay above early return!)
  const groupedTargets = useMemo(() => {
    const map = new Map<string, InlineAiTarget[]>();
    for (const t of allTargets) {
      const arr = map.get(t.serverName) ?? [];
      arr.push(t);
      map.set(t.serverName, arr);
    }
    return Array.from(map.entries());
  }, [allTargets]);

  // Collapsed state: if Selection Contextual Bar already renders Generative Fill, hide duplicate!
  if (!open) {
    if (hideCollapsedLauncher && !isRunning) {
      return null;
    }
    return (
      <button
        type="button"
        className={`inline-ai-launcher ${isRunning ? "is-running" : ""}`}
        onClick={() => onToggleOpen(true)}
        title="Open Inline AI Generative Bar (⌘/ or ⇧⌘G)"
      >
        {isRunning ? (
          <>
            <span className="inline-ai-pulse" aria-hidden="true" />
            <span>
              {liveStep}/{liveTotal} · {formattedTimer}
            </span>
          </>
        ) : (
          <>
            <Sparkle size={13} weight="duotone" aria-hidden="true" />
            <span>AI Edit</span>
            <kbd>⌘/</kbd>
          </>
        )}
      </button>
    );
  }

  const placeholderText =
    selectedTarget?.modelInputKey
      ? "Enter the model ID for this tool… (Enter)"
      : scope === "selection"
      ? "Describe what to generate or change inside selection… (Enter)"
      : scope === "generate"
      ? "Describe an image to generate onto a new layer… (Enter)"
      : scope === "layer"
      ? `Describe how to edit "${activeLayer?.name ?? "layer"}"… (Enter)`
      : selectedTarget?.promptOptional
      ? "Optional prompt — or press Enter to run on canvas…"
      : "Describe how to edit, relight, or restyle this canvas… (Enter)";

  return (
    <div
      className="inline-ai-dock"
      role="region"
      aria-label="Inline AI Generative Bar"
    >
      {/* Inline Error Chip (only appears if a run actually fails) */}
      {inlineError !== null && !isRunning && (
        <InlineAiStatusPill
          kind="error"
          message={inlineError}
          onDismiss={() => setInlineError(null)}
        />
      )}

      {/* Non-image text notice (for non-image MCP tools) */}
      {activeJob &&
        activeJob.state === "completed" &&
        activeJob.assets.length === 0 &&
        activeJob.textOutput &&
        inlineError === null &&
        !isRunning && (
          <InlineAiStatusPill
            kind="info"
            message={activeJob.textOutput}
            onDismiss={() => setActiveJob(null)}
          />
        )}

      {/* SINGLE CONTEXTUAL BAR: morphs cleanly between Progress → Review → Prompt */}
      {isRunning ? (
        <div
          className="glass-island inline-ai-bar inline-ai-progress-bar is-busy"
          role="status"
          aria-live="polite"
        >
          <span className="inline-ai-pulse" aria-hidden="true" />
          <span className="inline-ai-step-tag tabular">
            Step {liveStep}/{liveTotal}
          </span>
          <span className="inline-ai-stage-text truncate">{liveStageText}</span>
          <div className="inline-ai-progress-track" aria-hidden="true">
            <div
              className="inline-ai-progress-fill"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <span className="inline-ai-timer tabular">{formattedTimer}</span>
          <button
            type="button"
            className="btn btn-secondary btn-xs inline-ai-cancel-btn"
            title="Stop waiting locally and send remote cancel if supported by the provider (synchronous cloud calls may still complete/bill remotely)"
            onClick={handleCancelRunning}
          >
            Cancel
          </button>
        </div>
      ) : showReviewBar && activeJob ? (
        <div
          className="glass-island inline-ai-bar inline-ai-review-bar"
          role="status"
          aria-live="polite"
        >
          <div className="inline-ai-thumbs">
            {activeJob.assets.map((asset, i) => (
              <button
                key={asset.path}
                type="button"
                className={`inline-ai-thumb-btn ${
                  i === activeAssetIdx ? "is-active" : ""
                }`}
                onClick={() => void handleSwapCandidate(i)}
                title={`Preview variation ${i + 1} live on canvas`}
              >
                <InlineAssetThumb asset={asset} />
              </button>
            ))}
          </div>

          <div className="inline-ai-result-meta">
            <strong>
              {comparingOriginal
                ? "Showing original"
                : prompt.trim()
                ? `"${prompt.trim()}"`
                : "Applied as new layer"}
            </strong>
            <span>
              {activeJob.capturedRegion?.maskPath
                ? "Masked layer · 100% undoable"
                : `${activeJob.serverName} · ${activeJob.toolName}`}
            </span>
          </div>

          <div className="inline-ai-result-actions">
            <button
              type="button"
              className={`btn btn-secondary btn-xs ${
                comparingOriginal ? "is-active" : ""
              }`}
              onClick={() => void handleToggleCompare()}
              title="Toggle before / after comparison"
            >
              {comparingOriginal ? (
                <EyeSlash size={12} style={{ marginRight: 4 }} aria-hidden="true" />
              ) : (
                <Eye size={12} style={{ marginRight: 4 }} aria-hidden="true" />
              )}
              {comparingOriginal ? "Original" : "Compare"}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => {
                setEditingPrompt(true);
                requestAnimationFrame(() => inputRef.current?.focus());
              }}
              title="Edit prompt or change model"
            >
              <PencilSimple size={12} style={{ marginRight: 4 }} aria-hidden="true" />
              Edit
            </button>
            <button
              type="button"
              className="icon-btn mini-btn"
              aria-label="Regenerate variation"
              title="Regenerate"
              onClick={() => void handleRun()}
            >
              <ArrowClockwise size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-btn mini-btn"
              aria-label="Open generated image as new document"
              title="Open as New Doc"
              onClick={() => {
                const cur = activeJob.assets[activeAssetIdx];
                if (cur) onOpenAssetAsDocument(cur);
              }}
            >
              <FolderOpen size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-btn mini-btn"
              aria-label="Discard generated layer"
              title="Discard layer"
              onClick={() => void handleDiscard()}
            >
              <Trash size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-primary btn-xs inline-ai-keep-btn"
              onClick={() => void handleKeep()}
            >
              <Check size={12} weight="bold" style={{ marginRight: 4 }} aria-hidden="true" />
              Keep
            </button>
          </div>
        </div>
      ) : (
        <div className="glass-island inline-ai-bar">
          {!hasReadyProviders ? (
            <div className="inline-ai-empty">
              <Sparkle
                size={15}
                weight="duotone"
                style={{ color: "#a78bfa", flexShrink: 0 }}
                aria-hidden="true"
              />
              <span>
                Connect Scenario, Magnific, Hedra, or any MCP to generate &amp; edit
                directly on canvas.
              </span>
              <button
                type="button"
                className="btn btn-primary btn-xs"
                onClick={() => onOpenFullStudio()}
              >
                <PlugsConnected size={12} style={{ marginRight: 4 }} aria-hidden="true" />
                Connect AI Studio
              </button>
              <button
                type="button"
                className="icon-btn mini-btn"
                aria-label="Close Inline AI bar"
                onClick={() => onToggleOpen(false)}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <>
              <div
                className="segmented-mini inline-ai-scope"
                role="group"
                aria-label="AI edit target"
              >
                {hasSelection && (
                  <button
                    type="button"
                    className={scope === "selection" ? "is-active" : ""}
                    onClick={() => setScope("selection")}
                    title="Edit inside active selection with feathered mask"
                  >
                    Selection
                  </button>
                )}
                <button
                  type="button"
                  className={scope === "canvas" ? "is-active" : ""}
                  onClick={() => setScope("canvas")}
                  title="Send full canvas to AI tool"
                >
                  Canvas
                </button>
                <button
                  type="button"
                  className={scope === "layer" ? "is-active" : ""}
                  disabled={!activeLayer}
                  onClick={() => setScope("layer")}
                  title="Send active layer with transparency"
                >
                  Layer
                </button>
                <button
                  type="button"
                  className={scope === "generate" ? "is-active" : ""}
                  onClick={() => setScope("generate")}
                  title="Generate a brand-new image onto a new layer"
                >
                  New
                </button>
              </div>

              <input
                ref={inputRef}
                type="text"
                className="inline-ai-input"
                placeholder={placeholderText}
                aria-label={selectedTarget?.modelInputKey ? "Model ID" : "AI prompt"}
                value={selectedTarget?.modelInputKey
                  ? (modelInput.key === selectedTarget.key ? modelInput.value : "")
                  : prompt}
                onChange={(e) => {
                  if (inlineError !== null) setInlineError(null);
                  if (selectedTarget?.modelInputKey) {
                    setModelInput({ key: selectedTarget.key, value: e.target.value });
                  } else {
                    setPrompt(e.target.value);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleRun();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    if (hasCompletedAssets && editingPrompt) {
                      setEditingPrompt(false);
                    } else {
                      onToggleOpen(false);
                    }
                  }
                }}
              />

              <select
                aria-label="AI studio model or tool"
                className="select-input inline-ai-select"
                disabled={allTargets.length === 0 && loadingModels}
                value={selectedTarget?.key ?? ""}
                onChange={(e) => selectTargetKey(e.target.value)}
              >
                {allTargets.length === 0 ? (
                  <option value="">
                    {loadingModels ? "Loading models…" : "No image tools"}
                  </option>
                ) : (
                  groupedTargets.map(([srvName, items]) => (
                    <optgroup key={srvName} label={srvName}>
                      {items.map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.label}
                        </option>
                      ))}
                    </optgroup>
                  ))
                )}
              </select>

              {(() => {
                const targetSrv = selectedTarget
                  ? servers.find((s) => s.id === selectedTarget.serverId)
                  : null;
                const targetTool =
                  selectedTarget?.tool ??
                  targetSrv?.cachedTools.find((t) => t.name === "model_run");
                const costEst = selectedTarget ? estimateToolCost(targetSrv, targetTool) : null;
                return (
                  <button
                    type="button"
                    className="btn btn-primary btn-xs inline-ai-go"
                    disabled={
                      !selectedTarget ||
                      (scope === "layer" &&
                        !resolveInlineSourceLayerId(
                          activeLayer?.id ?? null,
                          previewLayerId,
                          originLayerIdRef.current
                        ))
                    }
                    title={costEst ? `${costEst.label} — ${costEst.detail}` : undefined}
                    onClick={() => void handleRun()}
                  >
                    <Sparkle size={12} weight="fill" aria-hidden="true" />
                    <span>
                      {scope === "generate"
                        ? "Generate"
                        : scope === "selection"
                        ? "Fill"
                        : "Apply"}
                    </span>
                    {costEst && costEst.source !== "unknown" && (
                      <span className="inline-ai-cost-tag">{costEst.label}</span>
                    )}
                  </button>
                );
              })()}

              <button
                type="button"
                className="icon-btn mini-btn"
                aria-label="Open full AI and MCP Studio options"
                title="Open full AI & MCP Studio (all parameters & providers)"
                onClick={() => onOpenFullStudio(selectedTarget?.serverId)}
              >
                <SlidersHorizontal size={13} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="icon-btn mini-btn"
                aria-label="Close Inline AI bar"
                title="Hide bar (Esc)"
                onClick={() => {
                  if (hasCompletedAssets && editingPrompt) {
                    setEditingPrompt(false);
                  } else {
                    onToggleOpen(false);
                  }
                }}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
