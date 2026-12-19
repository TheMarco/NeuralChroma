import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle,
  DownloadSimple,
  FlowArrow,
  FolderOpen,
  Image as ImageIcon,
  Play,
  Plus,
  Sparkle,
  Stack,
  Stop,
  Trash,
  UploadSimple,
  WarningCircle,
} from "@phosphor-icons/react";
import {
  DirtyRect,
  DocumentSnapshot,
  LayerNode,
  McpCanvasBinding,
  McpCanvasSource,
  McpOutputAsset,
  McpRunJob,
  McpServerConfig,
  cancelMcpJob,
  listMcpJobs,
  localVisionAction,
  readMcpAsset,
  runMcpTool,
} from "../protocol";
import {
  McpChainStep,
  McpWorkflowChain,
  STARTER_MCP_CHAINS,
  estimateChainCost,
  estimateToolCost,
  extractUnifiedParams,
  loadSavedChains,
  recordSessionSpend,
  saveChains,
} from "../utils/mcpIntelligence";

interface McpWorkflowChainsTabProps {
  workerSession?: string;
  doc: DocumentSnapshot | null;
  activeLayer: LayerNode | null;
  servers: McpServerConfig[];
  onInsertAssetAsLayer: (
    job: McpRunJob,
    asset: McpOutputAsset,
    masked: boolean,
    closeAfter?: boolean
  ) => Promise<string | null>;
  onProtocolFailure: (command: string, env: import("../protocol").Envelope<unknown>) => void;
  onApplySnapshot?: (snapshot: DocumentSnapshot, dirtyRegions?: DirtyRect[]) => void;
  onOpenAssetAsDocument: (asset: McpOutputAsset) => void;
  onSpendUpdated?: () => void;
  onSwitchToConnect: () => void;
}

interface StepRunProgress {
  stepId: string;
  state: "pending" | "running" | "completed" | "failed" | "canceled";
  detail: string;
  jobId?: string | null;
  outputAsset?: McpOutputAsset | null;
  lastJob?: McpRunJob | null;
}

const ChainAssetThumb: React.FC<{ asset: McpOutputAsset }> = ({ asset }) => {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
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
        objUrl = URL.createObjectURL(new Blob([copy], { type: asset.mimeType || "image/png" }));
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
      <div className="mcp-chain-thumb-ph">
        <ImageIcon size={16} weight="duotone" aria-hidden="true" />
      </div>
    );
  }
  return <img src={url} alt={asset.sourceLabel} className="mcp-chain-thumb-img" />;
};

function autoBindStepTool(
  step: McpChainStep,
  servers: McpServerConfig[]
): { serverId: string; toolName: string; imageParamKey: string; promptParamKey: string } {
  if (step.kind === "local-vision") {
    return { serverId: "local", toolName: step.localAction || "lift-subject", imageParamKey: "", promptParamKey: "" };
  }
  const existingSrv = servers.find((s) => s.id === step.serverId && s.cachedTools.length > 0);
  if (existingSrv && existingSrv.cachedTools.some((t) => t.name === step.toolName)) {
    const tool = existingSrv.cachedTools.find((t) => t.name === step.toolName)!;
    const mapped = extractUnifiedParams(tool.inputSchema);
    return {
      serverId: existingSrv.id,
      toolName: tool.name,
      imageParamKey: step.imageParamKey || mapped.imageKey || "",
      promptParamKey: step.promptParamKey || mapped.promptKey || "prompt",
    };
  }
  const connected = servers.filter((s) => s.enabled && s.cachedTools.length > 0);
  if (connected.length === 0) {
    return {
      serverId: step.serverId,
      toolName: step.toolName,
      imageParamKey: step.imageParamKey,
      promptParamKey: step.promptParamKey || "prompt",
    };
  }
  const lowerLabel = step.label.toLowerCase();
  const wantsUpscale = lowerLabel.includes("upscale");
  const wantsRelight = lowerLabel.includes("relight") || lowerLabel.includes("style");
  const wantsInpaint = lowerLabel.includes("inpaint") || lowerLabel.includes("fill");

  let pickedSrv = connected[0];
  let pickedTool = pickedSrv.cachedTools[0];
  let bestScore = -1;
  for (const srv of connected) {
    for (const t of srv.cachedTools) {
      const hay = `${t.name} ${t.title || ""} ${t.description}`.toLowerCase();
      let score = 0;
      if (wantsUpscale && (hay.includes("upscale") || hay.includes("super") || srv.providerHint === "magnific")) score += 8;
      if (wantsRelight && (hay.includes("relight") || hay.includes("edit") || hay.includes("style"))) score += 7;
      if (wantsInpaint && (hay.includes("inpaint") || hay.includes("fill") || hay.includes("edit"))) score += 7;
      if (hay.includes("generate") || hay.includes("model_run") || hay.includes("image")) score += 3;
      if (t.name.includes("list") || t.name.includes("search") || t.name.includes("get")) score -= 5;
      if (score > bestScore) {
        bestScore = score;
        pickedSrv = srv;
        pickedTool = t;
      }
    }
  }
  const mapped = extractUnifiedParams(pickedTool.inputSchema);
  return {
    serverId: pickedSrv.id,
    toolName: pickedTool.name,
    imageParamKey: mapped.imageKey || step.imageParamKey || "",
    promptParamKey: mapped.promptKey || step.promptParamKey || "prompt",
  };
}

export const McpWorkflowChainsTab: React.FC<McpWorkflowChainsTabProps> = ({
  workerSession,
  doc,
  activeLayer,
  servers,
  onInsertAssetAsLayer,
  onProtocolFailure,
  onApplySnapshot,
  onOpenAssetAsDocument,
  onSpendUpdated,
  onSwitchToConnect,
}) => {
  const [chains, setChains] = useState<McpWorkflowChain[]>(() => loadSavedChains());
  const [selectedId, setSelectedId] = useState<string>(() => loadSavedChains()[0]?.id ?? "");
  const [running, setRunning] = useState(false);
  const [stepProgress, setStepProgress] = useState<StepRunProgress[]>([]);
  const [finalJob, setFinalJob] = useState<McpRunJob | null>(null);
  const [finalAsset, setFinalAsset] = useState<McpOutputAsset | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const cancelRef = useRef(false);
  const activeJobIdRef = useRef<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const connectedServers = useMemo(
    () => servers.filter((s) => s.enabled && s.cachedTools.length > 0),
    [servers]
  );

  const activeChain = useMemo(
    () => chains.find((c) => c.id === selectedId) ?? chains[0] ?? null,
    [chains, selectedId]
  );

  // Auto-bind unbound starter steps to whichever compatible MCP servers are connected
  useEffect(() => {
    if (connectedServers.length === 0) return;
    setChains((prev) => {
      let mutated = false;
      const next = prev.map((c) => {
        const steps = c.steps.map((st) => {
          if (st.kind === "mcp" && (!st.serverId || !st.toolName)) {
            const bound = autoBindStepTool(st, connectedServers);
            if (bound.serverId !== st.serverId || bound.toolName !== st.toolName) {
              mutated = true;
              return { ...st, ...bound };
            }
          }
          return st;
        });
        return mutated ? { ...c, steps } : c;
      });
      if (mutated) saveChains(next);
      return mutated ? next : prev;
    });
  }, [connectedServers]);

  const updateChain = useCallback((patch: Partial<McpWorkflowChain>) => {
    setChains((prev) => {
      const next = prev.map((c) => (c.id === selectedId ? { ...c, ...patch } : c));
      saveChains(next);
      return next;
    });
  }, [selectedId]);

  const updateStep = useCallback(
    (stepId: string, patch: Partial<McpChainStep>) => {
      if (!activeChain) return;
      const nextSteps = activeChain.steps.map((s) => (s.id === stepId ? { ...s, ...patch } : s));
      updateChain({ steps: nextSteps });
    },
    [activeChain, updateChain]
  );

  const handleAddStep = (kind: "mcp" | "local-vision") => {
    if (!activeChain) return;
    const defaultSrv = connectedServers[0];
    const defaultTool = defaultSrv?.cachedTools[0];
    const mapped = defaultTool ? extractUnifiedParams(defaultTool.inputSchema) : null;
    const step: McpChainStep =
      kind === "local-vision"
        ? {
            id: `st-${Date.now()}`,
            label: `Step ${activeChain.steps.length + 1} · Local AI Cutout (Free)`,
            kind: "local-vision",
            serverId: "local",
            toolName: "lift-subject",
            localAction: "lift-subject",
            prompt: "",
            imageParamKey: "",
            promptParamKey: "",
            imageFormat: "file-path",
          }
        : {
            id: `st-${Date.now()}`,
            label: `Step ${activeChain.steps.length + 1} · ${defaultSrv?.name ?? "MCP Step"}`,
            kind: "mcp",
            serverId: defaultSrv?.id ?? "",
            toolName: defaultTool?.name ?? "",
            prompt: "",
            imageParamKey: mapped?.imageKey ?? "image_url",
            promptParamKey: mapped?.promptKey ?? "prompt",
            imageFormat: "data-uri",
          };
    updateChain({ steps: [...activeChain.steps, step] });
  };

  const handleMoveStep = (idx: number, dir: -1 | 1) => {
    if (!activeChain) return;
    const target = idx + dir;
    if (target < 0 || target >= activeChain.steps.length) return;
    const copy = [...activeChain.steps];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    updateChain({ steps: copy });
  };

  const handleRemoveStep = (stepId: string) => {
    if (!activeChain || activeChain.steps.length <= 1) return;
    updateChain({ steps: activeChain.steps.filter((s) => s.id !== stepId) });
  };

  const handleCreateNewChain = () => {
    const defaultSrv = connectedServers[0];
    const defaultTool = defaultSrv?.cachedTools[0];
    const created: McpWorkflowChain = {
      id: `chain-${Date.now()}`,
      name: `Custom Chain ${chains.length + 1}`,
      description: "Multi-provider creative AI workflow",
      inputSource: doc?.selection && !doc.selection.empty ? "selection-crop" : "full-canvas",
      outputMode: doc?.selection && !doc.selection.empty ? "masked-layer" : "new-layer",
      steps: [
        {
          id: `st-${Date.now()}-1`,
          label: "Step 1 · Primary Pass",
          kind: "mcp",
          serverId: defaultSrv?.id ?? "",
          toolName: defaultTool?.name ?? "",
          prompt: "",
          imageParamKey: defaultTool ? extractUnifiedParams(defaultTool.inputSchema).imageKey ?? "" : "",
          promptParamKey: defaultTool ? extractUnifiedParams(defaultTool.inputSchema).promptKey ?? "prompt" : "prompt",
          imageFormat: "data-uri",
        },
      ],
    };
    const next = [created, ...chains];
    setChains(next);
    saveChains(next);
    setSelectedId(created.id);
  };

  const handleDeleteChain = (id: string) => {
    if (chains.length <= 1) return;
    const next = chains.filter((c) => c.id !== id);
    setChains(next);
    saveChains(next);
    if (selectedId === id) setSelectedId(next[0]?.id ?? "");
  };

  const handleExportChainJson = () => {
    if (!activeChain) return;
    const blob = new Blob([JSON.stringify(activeChain, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeChain.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.neuralchroma-chain.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusMsg(`Exported "${activeChain.name}" chain recipe.`);
  };

  const handleImportChainFile = (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    void file.text().then((txt) => {
      try {
        const parsed = JSON.parse(txt) as McpWorkflowChain;
        if (!parsed.name || !Array.isArray(parsed.steps) || parsed.steps.length === 0) {
          throw new Error("Invalid workflow chain JSON");
        }
        const imported: McpWorkflowChain = {
          ...parsed,
          id: `chain-${Date.now()}`,
          builtIn: false,
        };
        const next = [imported, ...chains];
        setChains(next);
        saveChains(next);
        setSelectedId(imported.id);
        setStatusMsg(`Imported chain "${imported.name}" (${imported.steps.length} steps).`);
      } catch (e) {
        setStatusMsg(`Import failed: ${String(e)}`);
      }
    });
    ev.target.value = "";
  };

  const handleCancelChain = async () => {
    cancelRef.current = true;
    setStatusMsg("Stopping workflow locally (remote cancel sent where supported; synchronous cloud calls may still finish remotely)…");
    if (activeJobIdRef.current) {
      await cancelMcpJob(activeJobIdRef.current).catch(() => {});
    }
  };

  // Prevent orphaned paid cloud steps if this tab unmounts mid-run
  useEffect(() => {
    return () => {
      cancelRef.current = true;
      if (activeJobIdRef.current) {
        void cancelMcpJob(activeJobIdRef.current).catch(() => {});
      }
    };
  }, []);

  const handleRunChain = async () => {
    if (!activeChain || running) return;
    const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) {
      setStatusMsg("Workflow chains execute live inside the NeuralChroma desktop app.");
      return;
    }
    cancelRef.current = false;
    activeJobIdRef.current = null;
    setRunning(true);
    setFinalJob(null);
    setFinalAsset(null);
    setStatusMsg(`Running "${activeChain.name}" (${activeChain.steps.length} steps)…`);
    setStepProgress(
      activeChain.steps.map((s) => ({
        stepId: s.id,
        state: "pending",
        detail: "Queued",
      }))
    );

    let carryAsset: McpOutputAsset | null = null;
    let lastCompletedJob: McpRunJob | null = null;

    try {
      for (let i = 0; i < activeChain.steps.length; i++) {
        const step = activeChain.steps[i];
        if (cancelRef.current) {
          setStepProgress((prev) =>
            prev.map((p, idx) => (idx >= i ? { ...p, state: "canceled", detail: "Canceled" } : p))
          );
          setStatusMsg("Workflow chain canceled.");
          return;
        }

        setStepProgress((prev) =>
          prev.map((p, idx) =>
            idx === i ? { ...p, state: "running", detail: `Running ${step.label}…` } : p
          )
        );

        if (step.kind === "local-vision") {
          if (!doc || !workerSession?.trim() || workerSession !== doc.session) {
            throw new Error(`Step ${i + 1} (${step.label}) requires an active document.`);
          }
          let targetLayerId = activeLayer?.id ?? null;
          // If a previous MCP step generated an asset, await its insertion and run local vision on that new layer!
          if (carryAsset && lastCompletedJob) {
            const insertedId = await onInsertAssetAsLayer(
              lastCompletedJob,
              carryAsset,
              activeChain.outputMode === "masked-layer" && Boolean(lastCompletedJob.capturedRegion?.maskPath),
              false
            );
            if (!insertedId) {
              throw new Error(`Step ${i + 1} could not insert previous AI output layer before running local vision.`);
            }
            targetLayerId = insertedId;
          }
          if (!targetLayerId) {
            throw new Error(`Step ${i + 1} (${step.label}) requires an active document layer.`);
          }
          const visRes = await localVisionAction({
            expectedSession: workerSession,
            document: doc.document,
            incarnation: doc.incarnation,
            layerId: targetLayerId,
            action: step.localAction || "lift-subject",
            scale: step.localAction === "super-res" ? 2 : undefined,
          });
          if (!visRes.envelope?.ok) {
            if (visRes.envelope) onProtocolFailure("local_vision_action", visRes.envelope);
            throw new Error(visRes.envelope?.error?.message || `Local vision step "${step.label}" failed.`);
          }
          if (visRes.envelope.data?.snapshot) {
            onApplySnapshot?.(visRes.envelope.data.snapshot, visRes.envelope.data.dirtyRegions);
          }
          recordSessionSpend({ usd: 0, credits: 0, source: "free", label: "Free · Local", detail: "Local Vision" });
          onSpendUpdated?.();
          setStepProgress((prev) =>
            prev.map((p, idx) =>
              idx === i ? { ...p, state: "completed", detail: "Applied locally (Free)" } : p
            )
          );
          continue;
        }

        const srv = servers.find((s) => s.id === step.serverId);
        if (!srv) {
          throw new Error(`Step ${i + 1} has no connected MCP provider selected.`);
        }
        const tool = srv.cachedTools.find((t) => t.name === step.toolName);
        if (!tool) {
          throw new Error(`Step ${i + 1}: tool "${step.toolName}" not found on ${srv.name}.`);
        }

        const args: Record<string, unknown> = { ...(step.extraArgs ?? {}) };
        if (step.prompt.trim() && step.promptParamKey) {
          args[step.promptParamKey] = step.prompt.trim();
        }
        const canvasBindings: Record<string, McpCanvasBinding> = {};
        if (step.imageParamKey) {
          if (carryAsset) {
            canvasBindings[step.imageParamKey] = {
              source: "disk-file",
              format: step.imageFormat || "data-uri",
              diskPath: carryAsset.path,
            };
          } else {
            if (!doc || !workerSession?.trim() || workerSession !== doc.session) {
              throw new Error(`Step ${i + 1} (${step.label}) requires an active document.`);
            }
            canvasBindings[step.imageParamKey] = {
              source: activeChain.inputSource,
              format: step.imageFormat || "data-uri",
            };
          }
        }

        const capturesDocument = Object.values(canvasBindings).some((binding) => binding.source !== "disk-file");
        const started = await runMcpTool({
          serverId: srv.id,
          toolName: tool.name,
          arguments: args,
          bindings: canvasBindings,
          workerSession: capturesDocument ? workerSession : undefined,
          document: capturesDocument ? doc?.document : undefined,
          incarnation: capturesDocument ? doc?.incarnation : undefined,
          activeLayerId: capturesDocument ? activeLayer?.id : undefined,
        });
        activeJobIdRef.current = started.jobId;
        recordSessionSpend(estimateToolCost(srv, tool, args));
        onSpendUpdated?.();

        let latest: McpRunJob = started;
        let missingPolls = 0;
        while (latest.state === "running") {
          if (cancelRef.current) {
            await cancelMcpJob(latest.jobId).catch(() => {});
            setStepProgress((prev) =>
              prev.map((p, idx) => (idx >= i ? { ...p, state: "canceled", detail: "Canceled" } : p))
            );
            setStatusMsg("Workflow chain canceled.");
            return;
          }
          setStepProgress((prev) =>
            prev.map((p, idx) =>
              idx === i
                ? {
                    ...p,
                    state: "running",
                    jobId: latest.jobId,
                    detail: latest.stage || `Running on ${srv.name}…`,
                  }
                : p
            )
          );
          await new Promise((r) => setTimeout(r, 650));
          const allJobs = await listMcpJobs().catch(() => [] as McpRunJob[]);
          const hit = allJobs.find((j) => j.jobId === latest.jobId);
          if (hit) {
            latest = hit;
            missingPolls = 0;
          } else if (++missingPolls >= 3) {
            throw new Error("The MCP job disappeared from the running jobs list. Check the server before retrying.");
          }
        }
        activeJobIdRef.current = null;

        if (latest.state !== "completed") {
          throw new Error(latest.error || `Step ${i + 1} ended with state "${latest.state}"`);
        }
        const firstAsset = latest.assets[0] ?? null;
        if (firstAsset) {
          carryAsset = firstAsset;
          // Placement still belongs to the original tab even when the server
          // only consumed a prompt or an earlier step's file.
          lastCompletedJob = !capturesDocument && doc ? {
            ...latest, session: doc.session, documentId: doc.document, incarnation: doc.incarnation,
          } : latest;
        }
        setStepProgress((prev) =>
          prev.map((p, idx) =>
            idx === i
              ? {
                  ...p,
                  state: "completed",
                  detail: firstAsset
                    ? `Done (${Math.round((latest.durationMs ?? 0) / 100) / 10}s)`
                    : "Completed (text output)",
                  outputAsset: firstAsset,
                  lastJob: latest,
                }
              : p
          )
        );
      }

      if (carryAsset && lastCompletedJob) {
        setFinalJob(lastCompletedJob);
        setFinalAsset(carryAsset);
        setStatusMsg(`Chain "${activeChain.name}" finished — ready to place on canvas!`);
      } else {
        setStatusMsg(`Chain "${activeChain.name}" completed.`);
      }
    } catch (err) {
      const msg = String(err);
      setStepProgress((prev) =>
        prev.map((p) => (p.state === "running" ? { ...p, state: "failed", detail: msg } : p))
      );
      setStatusMsg(`Chain stopped: ${msg}`);
    } finally {
      activeJobIdRef.current = null;
      setRunning(false);
    }
  };

  const chainCost = useMemo(
    () => (activeChain ? estimateChainCost(activeChain, servers) : null),
    [activeChain, servers]
  );

  return (
    <div className="mcp-chains-layout">
      <aside className="mcp-chains-sidebar">
        <div className="mcp-chains-side-head">
          <span className="mcp-side-kicker">Reusable AI Workflows</span>
          <div className="btn-group">
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => importInputRef.current?.click()}
              title="Import .neuralchroma-chain.json"
            >
              <UploadSimple size={12} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              onClick={handleCreateNewChain}
            >
              <Plus size={12} aria-hidden="true" /> New
            </button>
          </div>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,.neuralchroma-chain.json"
            style={{ display: "none" }}
            onChange={handleImportChainFile}
          />
        </div>

        <div className="mcp-chains-list">
          {chains.map((c) => {
            const est = estimateChainCost(c, servers);
            return (
              <button
                key={c.id}
                type="button"
                className={`mcp-chain-list-item ${activeChain?.id === c.id ? "is-active" : ""}`}
                onClick={() => setSelectedId(c.id)}
              >
                <div className="mcp-chain-item-top">
                  <strong>{c.name}</strong>
                  <span className="mcp-cost-pill">{est.label}</span>
                </div>
                <span className="mcp-chain-item-meta">
                  {c.steps.length} steps · {c.inputSource}
                </span>
              </button>
            );
          })}
        </div>

        {connectedServers.length === 0 && (
          <div className="mcp-chain-empty-hint">
            <p>Connect 1+ MCP providers to wire cloud models into multi-step chains.</p>
            <button type="button" className="btn btn-secondary btn-xs" onClick={onSwitchToConnect}>
              Browse Marketplace
            </button>
          </div>
        )}
      </aside>

      <div className="mcp-chains-editor">
        {activeChain && (
          <>
            <div className="mcp-chain-header-bar">
              <div style={{ flex: 1, minWidth: 0 }}>
                <input
                  type="text"
                  className="mcp-chain-title-input"
                  value={activeChain.name}
                  onChange={(e) => updateChain({ name: e.target.value })}
                  aria-label="Workflow chain name"
                />
                <input
                  type="text"
                  className="mcp-chain-desc-input"
                  value={activeChain.description}
                  onChange={(e) => updateChain({ description: e.target.value })}
                  aria-label="Workflow chain description"
                />
              </div>
              <div className="btn-group">
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={handleExportChainJson}
                  title="Export reusable chain JSON"
                >
                  <DownloadSimple size={12} aria-hidden="true" /> Export
                </button>
                {!activeChain.builtIn && chains.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => handleDeleteChain(activeChain.id)}
                    title="Delete chain"
                  >
                    <Trash size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            <div className="mcp-chain-io-bar">
              <label className="mcp-chain-io-field">
                <span>Initial Input</span>
                <select
                  value={activeChain.inputSource}
                  onChange={(e) => updateChain({ inputSource: e.target.value as McpCanvasSource })}
                >
                  <option value="full-canvas">Full Canvas</option>
                  <option value="active-layer">Active Layer</option>
                  <option value="selection-crop">Active Selection Crop</option>
                </select>
              </label>
              <label className="mcp-chain-io-field">
                <span>Output Placement</span>
                <select
                  value={activeChain.outputMode}
                  onChange={(e) =>
                    updateChain({
                      outputMode: e.target.value as McpWorkflowChain["outputMode"],
                    })
                  }
                >
                  <option value="new-layer">New Non-Destructive Layer</option>
                  <option value="masked-layer">Masked to Selection</option>
                  <option value="new-document">Open as New Document</option>
                </select>
              </label>
              <div className="mcp-chain-cost-box">
                <span>Total Chain Cost</span>
                <strong>{chainCost?.label ?? "—"}</strong>
              </div>
            </div>

            <div className="mcp-chain-steps">
              {activeChain.steps.map((step, idx) => {
                const srv = servers.find((s) => s.id === step.serverId);
                const tool = srv?.cachedTools.find((t) => t.name === step.toolName);
                const stepCost =
                  step.kind === "local-vision"
                    ? { label: "Free · Local", source: "free" as const }
                    : estimateToolCost(srv, tool, step.extraArgs);
                const prog = stepProgress.find((p) => p.stepId === step.id);

                return (
                  <div
                    key={step.id}
                    className={`mcp-chain-step-card ${prog ? `is-${prog.state}` : ""}`}
                  >
                    <div className="mcp-chain-step-head">
                      <span className="mcp-chain-step-num">{idx + 1}</span>
                      <input
                        type="text"
                        className="mcp-chain-step-label"
                        value={step.label}
                        onChange={(e) => updateStep(step.id, { label: e.target.value })}
                      />
                      <span
                        className={`mcp-cost-pill ${stepCost.source === "free" ? "is-free" : ""}`}
                      >
                        {stepCost.label}
                      </span>
                      <div className="btn-group">
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Move ${step.label} up`}
                          disabled={idx === 0 || running}
                          onClick={() => handleMoveStep(idx, -1)}
                          title="Move step up"
                        >
                          <ArrowUp size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Move ${step.label} down`}
                          disabled={idx === activeChain.steps.length - 1 || running}
                          onClick={() => handleMoveStep(idx, 1)}
                          title="Move step down"
                        >
                          <ArrowDown size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Remove ${step.label}`}
                          disabled={activeChain.steps.length <= 1 || running}
                          onClick={() => handleRemoveStep(step.id)}
                          title="Remove step"
                        >
                          <Trash size={12} aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <div className="mcp-chain-step-grid">
                      {step.kind === "local-vision" ? (
                        <label className="mcp-chain-field">
                          <span>Local NeuralChroma AI Action (Offline · Free)</span>
                          <select
                            value={step.localAction || "lift-subject"}
                            disabled={running}
                            onChange={(e) =>
                              updateStep(step.id, {
                                localAction: e.target.value as McpChainStep["localAction"],
                                toolName: e.target.value,
                              })
                            }
                          >
                            <option value="lift-subject">Lift Subject (Transparent Cutout)</option>
                            <option value="select-sky">Select &amp; Isolate Sky</option>
                            <option value="auto-enhance">ML Auto-Enhance Tone</option>
                            <option value="super-res">2× Local Super-Resolution</option>
                          </select>
                        </label>
                      ) : (
                        <>
                          <label className="mcp-chain-field">
                            <span>Provider</span>
                            <select
                              value={step.serverId}
                              disabled={running}
                              onChange={(e) => {
                                const nextSrv = servers.find((s) => s.id === e.target.value);
                                const firstTool = nextSrv?.cachedTools[0];
                                const mapped = firstTool
                                  ? extractUnifiedParams(firstTool.inputSchema)
                                  : null;
                                updateStep(step.id, {
                                  serverId: e.target.value,
                                  toolName: firstTool?.name ?? "",
                                  imageParamKey: mapped?.imageKey ?? step.imageParamKey,
                                  promptParamKey: mapped?.promptKey ?? "prompt",
                                });
                              }}
                            >
                              <option value="">Choose connected MCP provider…</option>
                              {connectedServers.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name} ({s.cachedTools.length} tools)
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="mcp-chain-field">
                            <span>Tool / Operation</span>
                            <select
                              value={step.toolName}
                              disabled={running || !srv}
                              onChange={(e) => {
                                const t = srv?.cachedTools.find((x) => x.name === e.target.value);
                                const mapped = t ? extractUnifiedParams(t.inputSchema) : null;
                                updateStep(step.id, {
                                  toolName: e.target.value,
                                  imageParamKey: mapped?.imageKey ?? step.imageParamKey,
                                  promptParamKey: mapped?.promptKey ?? "prompt",
                                });
                              }}
                            >
                              <option value="">Select tool…</option>
                              {(srv?.cachedTools ?? []).map((t) => (
                                <option key={t.name} value={t.name}>
                                  {t.title || t.name}
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="mcp-chain-field mcp-chain-field-wide">
                            <span>Prompt / Direction</span>
                            <input
                              type="text"
                              value={step.prompt}
                              disabled={running}
                              placeholder="Describe what this step should generate, upscale, or relight…"
                              onChange={(e) => updateStep(step.id, { prompt: e.target.value })}
                            />
                          </label>
                        </>
                      )}
                    </div>

                    {idx > 0 && step.kind === "mcp" && step.imageParamKey && (
                      <div className="mcp-chain-handoff-pill">
                        <FlowArrow size={11} aria-hidden="true" />
                        <span>
                          Automatically receives Step {idx}&apos;s output image into{" "}
                          <code>{step.imageParamKey}</code>
                        </span>
                      </div>
                    )}

                    {prog && (
                      <div className={`mcp-chain-step-status is-${prog.state}`}>
                        {prog.state === "completed" && (
                          <CheckCircle size={13} weight="fill" aria-hidden="true" />
                        )}
                        {prog.state === "failed" && (
                          <WarningCircle size={13} weight="fill" aria-hidden="true" />
                        )}
                        <span>{prog.detail}</span>
                        {prog.outputAsset && (
                          <div className="mcp-chain-step-thumb-wrap">
                            <ChainAssetThumb asset={prog.outputAsset} />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              <div className="mcp-chain-add-row">
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={running}
                  onClick={() => handleAddStep("mcp")}
                >
                  <Plus size={12} aria-hidden="true" /> Add Cloud MCP Step
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={running}
                  onClick={() => handleAddStep("local-vision")}
                >
                  <Sparkle size={12} aria-hidden="true" /> Add Free Local AI Step
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={running}
                  onClick={() => {
                    setChains(STARTER_MCP_CHAINS);
                    saveChains(STARTER_MCP_CHAINS);
                    setSelectedId(STARTER_MCP_CHAINS[0].id);
                  }}
                >
                  Reset Starters
                </button>
              </div>
            </div>

            {statusMsg && <div className="mcp-chain-banner">{statusMsg}</div>}

            {finalAsset && finalJob && (
              <div className="mcp-chain-result-card">
                <ChainAssetThumb asset={finalAsset} />
                <div className="mcp-chain-result-info">
                  <strong>Final Chain Output Ready</strong>
                  <span>
                    {finalJob.serverName} · {finalJob.toolName} · Non-destructive placement
                  </span>
                </div>
                <div className="btn-group">
                  {doc && (
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      onClick={() =>
                        onInsertAssetAsLayer(
                          finalJob,
                          finalAsset,
                          activeChain.outputMode === "masked-layer" &&
                            Boolean(finalJob.capturedRegion?.maskPath)
                        )
                      }
                    >
                      <Stack size={12} aria-hidden="true" /> Place as Layer
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => onOpenAssetAsDocument(finalAsset)}
                  >
                    <FolderOpen size={12} aria-hidden="true" /> Open Tab
                  </button>
                </div>
              </div>
            )}

            <div className="mcp-chain-footer">
              <span className="meta-dim">
                Combines multiple MCP providers &amp; local AI with per-step previews and 1-click cancel.
              </span>
              {running ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handleCancelChain()}
                >
                  <Stop size={13} weight="fill" aria-hidden="true" /> Cancel Chain
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleRunChain()}
                >
                  <Play size={13} weight="fill" aria-hidden="true" /> Run Chain ·{" "}
                  {chainCost?.label ?? "Run"}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
