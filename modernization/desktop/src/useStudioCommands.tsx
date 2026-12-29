import { useEveryday } from "./useEveryday";
import { readKeyBindings, shortcutOverrides, keyBindingsStorage, type KeyBindings } from "./utils/keyBindings";
import { useCallback, useMemo, useRef, useState, useEffect } from "react";
import {
  DirtyRect,
  DocumentSnapshot,
  Envelope,
  LayerNode,
  docCommand,
  flattenLayers,
  cleanupExternalImportFiles,
  stageSmartSource,
  listAssistJobs,
  pickDefaultLayer,
} from "./protocol";
import {
  boundDocument,
  requireWorkerSession,
  isInternalStagingPath,
  makeRecoveryKey,
  checkpointKey,
} from "./utils/documentEdits";
import { isRetouchTool, objectCoverage, snapTrace, type GuidedTool } from "./canvas/selectionGuide";
import { type SelectionOperation } from "./components/SelectionOptionsDialog";
import { type WebOptions } from "./components/SaveForWebDialog";
import { SymmetryMode } from "./components/RadialPaletteHud";
import { invoke } from "@tauri-apps/api/core";
import { type FillConfig } from "./components/FillLayerDialog";
import { ExportRequest } from "./components/ExportDialog";
import { PaletteCommand } from "./components/CommandPalette";
import { isInternalRecoveryPath, pruneSelectedDescendants } from "./studioDocuments";
import type { StudioWorkspace } from "./useStudioWorkspace";

export type StudioCommands = ReturnType<typeof useStudioCommands>;

export function useStudioCommands(workspace: StudioWorkspace) {
  const {
    toolSettings: {
      setTool, edgeRadius, historyMerged, edgeSize, brushHardness, brushOpacity, patchAdaptation,
      edgeTolerance, brushColor, secondaryColor, setMixerFlow, setMixerLoad, setSmudgeRate,
      wrapAroundMode, setWrapAroundMode, symmetryMode, setSymmetryMode,
    },
    doc, workflow, setWorkflow, tabs, activeTab, setBanner, setBusyCmd, recordCommandTiming,
    handleProtocolFailure, applySnapshot, switchActiveTab, busyCmd, blurPreview, tabsRef, openAnyPath,
    setTabs, announce, activeLayer, selectedLayers, handleCloseDoc, lastExport, handleExportImage,
    controllerRef, maskEditor, setMaskEditor, setFocusMode, setPanelVisibility, setBottomTab,
    guidedSelectRef, tool, guideRef, stateRef, setFillDialog, setChannelBlend, closeStudio,
    setStudioTool, handleStartEffectPreview, handleAddAdjustmentLayer, handlePastePixels, editMask,
    showChannels, setCopiedStyle, copiedStyle, handleApplyLayerStyles, lastFilter,
    handleApplyInstantEffect, setDialogs, handleBrowseOpen, handleSaveCopy, handleMaskBackground,
    handleSelectAction, handleAddDropShadow, handleExpandLayerToCanvas, handleAddAlphaChannel,
    handleStrokeSelection, handleMoveSelectionContent, handleAlignCenter, handleResetWorkspace, prefs,
    updatePrefs, handleSelectWorkspacePreset, splitCompareActive, handleToggleSplitCompare,
    handleSaveProject, setManualOpen, openBugReport, workday, handleCheckForUpdates,
    setKeyboardHelpOpen, assistConfig, setAssistJobs, handlePlaceLinked, handleConvertMode,
    handleConvertPrecision, selectedIds, handleMergeSelected, handleMergeVisible, handleStampVisible,
    handleFlattenImage, handleUngroupLayer, handleRasterizeLayer, handleFlipImage, handleRotateImage90,
    handleFlipLayer, handleRotateLayer90, handleCopyPixels, handleFillLayer, handleApplyMask,
    handleInvertMask, handleSelectLayerAlpha, handlePrintDocument, showRulers, setShowRulers,
    histogramOpen, setHistogramOpen, handleRefreshHistogram, clippingOverlay, setClippingOverlay,
    gamutWarning, setGamutWarning, toggleLayerBoundary, hdrHudOpen, setHdrHudOpen,
    handleContentAwareFill, handleOcrDerasterizeText, handleExplodeToLayers, setChannelsStudioOpen,
    setProceduralStudioOpen, handleNewFromClipboard, setLayerStylesTargetId, handleToggleClipping,
    setLutRangeOpen, handleFrequencySeparation, platformCaps, handleLocalVision, setColorStudioOpen,
    setViewRotationDeg, setViewMirroredX, viewMirroredX, setRadialPalettePos, openBrushLibrary,
    importBrushPack, handleCaptureLayeredWindows, setAgentHubTab, voiceListening,
    handleToggleVoiceStudio, agentMode, setAgentMode, liveSketch, setLiveSketch, setBackdrop,
    handleUndo, handleRedo, handleCreateLayer, handleGroupSelected, handleDuplicateLayer,
    handleDeleteLayer, handleAddMask, handleToggleShowMask, setInlineAiScope, setInlineAiOpen,
    setMcpInitialTarget, mcpServers, focusMode, showTelemetry, setShowTelemetry, handleRestartWorker,
    aboutOpen, quickKeys,
  } = workspace;

  const workflowAction = doc && workflow?.key === checkpointKey(doc) ? workflow.action : null;
  const openWorkflow = (action: NonNullable<typeof workflow>["action"]) => {
    if (doc) setWorkflow({ key: checkpointKey(doc), action });
  };
  const closeWorkflow = () => setWorkflow(null);
  const paletteColors = doc?.colorProfile?.indexedColors;
  const isIndexed = !!paletteColors?.length;
  const hasSelection = !!doc?.selection && !doc.selection.empty;
  const destinations = tabs.filter(({ snapshot }) => snapshot.session === doc?.session && snapshot.document !== doc?.document);
  const savedPath = doc?.path || doc?.importedPath || "";
  const canRevert = !!savedPath && !activeTab?.smartParent && !activeTab?.recoveredFromCheckpoint && !isInternalStagingPath(savedPath)
    && !isInternalRecoveryPath(savedPath);
  const workflowError = (err: unknown) => setBanner({ severity: "error", message: err instanceof Error ? err.message : String(err) });

  const runWorkflowEdit = async (command: string, args: Record<string, unknown>, target = doc) => {
    if (!target) return;
    setBusyCmd(true);
    try {
      const env = await docCommand<{ snapshot: DocumentSnapshot; layerId?: string; missingLayers?: number; dirtyRegions?: DirtyRect[] }>(command, {
        ...boundDocument(target), baseRevision: target.revision, arguments: args,
      });
      recordCommandTiming(command, env);
      if (!env.ok || !env.data?.snapshot) {
        handleProtocolFailure(command, env);
        throw new Error(env.error?.message || "The edit could not be applied.");
      }
      const { snapshot, layerId, dirtyRegions } = env.data;
      const regions = command === "image.setColorTable" || command === "image.trim"
        ? [{ x: 0, y: 0, width: snapshot.width, height: snapshot.height }] : dirtyRegions;
      applySnapshot(snapshot, regions, layerId ? { layerId, component: "layer" } : undefined);
      if (env.data.missingLayers) setBanner({ severity: "info",
        message: `Applied the comp. Skipped ${env.data.missingLayers} missing layer(s).` });
      closeWorkflow();
      if (command === "layer.copyFromDocument") switchActiveTab(snapshot.document);
    } finally {
      setBusyCmd(false);
    }
  };

  const openSmartContents = async (layer: LayerNode, mask = false) => {
    const source = mask ? { id: layer.id, version: layer.filterMaskVersion ?? "none", format: "xcf" } : layer.smartObject;
    if (!doc || !source || busyCmd || blurPreview) return;
    const { id, version, format } = source;
    const binding = { key: checkpointKey(doc), id, version, mask, name: mask ? layer.name + " • Filter Mask" : layer.name };
    const open = tabsRef.current.find(({ smartParent }) => smartParent?.key === binding.key
      && !!smartParent.mask === mask && smartParent.id === id && smartParent.version === version);
    if (open) {
      switchActiveTab(open.snapshot.document);
      return;
    }
    setBusyCmd(true);
    try {
      if (format !== "xcf") {
        const staged = await stageSmartSource(doc, layer.id);
        try {
          await openAnyPath(staged, { smartParent: binding, preserveBusy: true, reopening: true });
        } finally {
          await cleanupExternalImportFiles([staged]);
        }
        return;
      }
      const command = mask ? "document.openFilterMask" : "document.openSmart";
      const env = await docCommand<{ snapshot: DocumentSnapshot }>(command, {
        ...boundDocument(doc), baseRevision: doc.revision, arguments: { layerId: layer.id },
      });
      if (!env.ok || !env.data?.snapshot) return handleProtocolFailure(command, env);
      const snapshot = env.data.snapshot;
      const first = pickDefaultLayer(snapshot.layers);
      setTabs((prev) => [...prev, {
        snapshot, smartParent: binding, displayNameOverride: binding.name, recoveryKey: makeRecoveryKey(),
        target: first ? { layerId: first.id, component: "layer" } : null,
        selectedIds: first ? [first.id] : [], selectedFilterId: null,
      }]);
      switchActiveTab(snapshot.document);
      announce(mask ? "Paint black to hide filters and white to reveal them. Save to update the parent."
        : "Editing " + layer.name + ". Save to update shared instances.");
    } finally {
      setBusyCmd(false);
    }
  };

  const smartAction = (action: "smart.copy" | "smart.rasterize" | "layer.duplicate") => {
    if (activeLayer?.smartObject) void runWorkflowEdit(action, { layerId: activeLayer.id }).catch(workflowError);
  };

  const duplicateDocument = async (snapshotId?: string) => {
    if (!doc) return;
    setBusyCmd(true);
    try {
      const env = await docCommand<{ snapshot: DocumentSnapshot }>("document.duplicate", {
        ...boundDocument(doc), baseRevision: doc.revision, arguments: { snapshotId },
      });
      recordCommandTiming("document.duplicate", env);
      if (!env.ok || !env.data?.snapshot) return handleProtocolFailure("document.duplicate", env);
      const snapshot = env.data.snapshot;
      const layer = pickDefaultLayer(snapshot.layers);
      setTabs((prev) => [...prev, {
        snapshot, recoveryKey: makeRecoveryKey(),
        target: layer ? { layerId: layer.id, component: "layer" } : null,
        selectedIds: layer ? [layer.id] : [], selectedFilterId: null,
      }]);
      switchActiveTab(snapshot.document);
      announce(snapshotId ? "Opened snapshot as a new document" : "Duplicated " + doc.name);
    } finally {
      setBusyCmd(false);
    }
  };

  const applyWorkflow = async (value: string) => {
    if (!doc) return;
    if (workflowAction === "trim") return runWorkflowEdit("image.trim", { mode: value });
    if (workflowAction === "copyLayers") {
      const target = destinations.find((tab) => checkpointKey(tab.snapshot) === value)?.snapshot;
      if (!target) throw new Error("The destination document is no longer open.");
      const ids = new Set(selectedLayers.map((layer) => layer.id));
      const layerIds = flattenLayers(doc.layers).filter(({ layer }) => ids.has(layer.id)).map(({ layer }) => layer.id);
      return runWorkflowEdit("layer.copyFromDocument", {
        sourceDocument: doc.document, sourceIncarnation: doc.incarnation, sourceRevision: doc.revision, layerIds,
      }, target);
    }
    if (workflowAction !== "revert" || !canRevert) return;
    setBusyCmd(true);
    try {
      if (!await openAnyPath(savedPath, { reopening: true, preserveBusy: true })) {
        throw new Error("Could not reload the file. Your current edits are still open.");
      }
      closeWorkflow();
      const closed = await handleCloseDoc(doc.document, {
        origKey: checkpointKey(doc), expectedSession: requireWorkerSession(doc), baseRevision: doc.revision, reverting: true,
      });
      if (!closed) setBanner({ severity: "warning", message: "The original tab could not be closed. Check both tabs before saving." });
      else announce("Reverted " + doc.name);
    } finally {
      setBusyCmd(false);
    }
  };

  const originalSize = useRef<{ key: string; bytes: number } | null>(null);
  const previewWeb = useCallback(async (options: WebOptions) => {
    if (!doc) throw new Error("Document closed.");
    const key = checkpointKey(doc) + "/" + doc.revision;
    const target = { ...boundDocument(doc), baseRevision: doc.revision };
    if (originalSize.current?.key !== key) {
      const env = await docCommand<{ bytes: number }>("export.estimateSize", {
        ...target, arguments: { format: "png", bitDepth: 8 },
      });
      if (!env.ok || !env.data) throw new Error(env.error?.message || "Could not measure the original PNG.");
      originalSize.current = { key, bytes: env.data.bytes };
    }
    const originalBytes = originalSize.current.bytes;
    const env = await docCommand<{ original: string; indexed: string; bytes: number; colors: number }>("export.estimateSize", {
      ...target, arguments: { format: "png8", ...options, preview: true },
    });
    if (!env.ok || !env.data) throw new Error(env.error?.message || "Could not preview this PNG.");
    return { ...env.data, originalBytes };
  }, [doc]);

  const quickExport = () => {
    const request: ExportRequest = lastExport ?? { format: isIndexed ? "png8" : "png", bitDepth: 8, quality: 90, matteHex: "#ffffff" };
    const web = request.web?.palette === "document" && !isIndexed
      ? { ...request.web, palette: "adaptive" as const } : request.web;
    void handleExportImage({ ...request, web }).catch(workflowError);
  };
  const command = (id: string, category: string, label: string, enabled: boolean, run: () => void,
    disabledReason = "Open a document first", shortcut?: string): PaletteCommand => ({
    id, label, category, enabled: !!doc && !busyCmd && !blurPreview && enabled, run, shortcut,
    synonyms: [id, category + " " + label], disabledReason: busyCmd || blurPreview ? "Finish the current edit first" : disabledReason,
  });
  const selectionCommand = (mode: SelectionOperation, label: string) => command(
    "select." + mode, "Select", label + "…", hasSelection, () => openWorkflow(mode), "Make a selection first"
  );
  const adjustmentTypes = [
    ["layer.adjCurves", "curves", "Curves"],
    ["layer.adjLevels", "levels", "Levels"],
    ["layer.adjBrightness", "brightness-contrast", "Brightness / Contrast"],
    ["layer.adjExposure", "exposure", "Exposure"],
    ["layer.adjHueSat", "hue-saturation", "Hue / Saturation"],
    ["layer.adjColorBalance", "color-balance", "Color Balance"],
    ["layer.adjTemperature", "color-temperature", "White Balance"],
    ["layer.adjVibrance", "vibrance", "Vibrance / Saturation"],
    ["layer.adjBw", "bw-mono", "Black & White"],
    ["layer.adjGradient", "gradient-map", "Gradient Map"],
    ["layer.adjPosterize", "posterize", "Posterize"],
    ["layer.adjThreshold", "threshold", "Threshold"],
    ["layer.adjInvert", "invert", "Invert"],
  ] as const;
  const activateGuidedTool = (next: GuidedTool) => {
    if (controllerRef.current?.isGestureActive()) return;
    if (maskEditor) setMaskEditor();
    setTool(next);
  };
  const snapshots = doc?.historySnapshots ?? [];
  const sourceId = snapshots.find(s => s.id === activeTab?.historySourceId)?.id ?? snapshots[0]?.id ?? null;
  const canRetouch = !!activeLayer && activeLayer.kind === "layer" && !isIndexed && !activeLayer.lockContent &&
    !activeLayer.smartObject && !activeLayer.shape && !activeLayer.adjustment;
  const pixelLayerHint = "Select an unlocked RGB or grayscale pixel layer";
  const chooseSnapshot = (id: string) => {
    if (doc) setTabs(tabs => tabs.map(tab => checkpointKey(tab.snapshot) === checkpointKey(doc)
      ? { ...tab, historySourceId: id } : tab));
  };
  const showSnapshots = (focusName = false) => {
    setFocusMode(false);
    setPanelVisibility(prev => ({ ...prev, inspector: true }));
    setBottomTab("history");
    if (focusName) requestAnimationFrame(() => document.getElementById("snapshot-name")?.focus());
  };
  const manageSnapshot = async (action: "create" | "rename" | "delete", snapshotId?: string, name?: string) => {
    if (!doc || busyCmd) return;
    setBusyCmd(true);
    try {
      const cmd = "document.historySnapshot";
      const env = await docCommand<{snapshot: DocumentSnapshot; snapshotId?: string}>(cmd, {
        ...boundDocument(doc), baseRevision: doc.revision, arguments: { action, name, snapshotId },
      });
      if (!env.ok || !env.data?.snapshot) {
        handleProtocolFailure(cmd, env);
        throw new Error(env.error?.message || "Could not update snapshots");
      }
      applySnapshot(env.data.snapshot, []);
      if (env.data.snapshotId) chooseSnapshot(env.data.snapshotId);
    } finally {
      setBusyCmd(false);
    }
  };
  const retargetLayer = async (kind: "move" | "scale", args: Record<string, unknown>) => {
    if (!doc || !activeLayer || busyCmd) return;
    if (!canRetouch) throw new Error(pixelLayerHint);
    setBusyCmd(true);
    try {
      const env = await invoke<Envelope<{snapshot: DocumentSnapshot; dirtyRegions?: DirtyRect[]}>>("local_retarget", {
        ...boundDocument(doc), revision: doc.revision, layerId: activeLayer.id, edit: { kind, ...args },
      });
      if (!env.ok || !env.data?.snapshot) {
        handleProtocolFailure("layer.applyRetarget", env);
        throw new Error(env.error?.message || "Could not apply the edit");
      }
      const { snapshot, dirtyRegions } = env.data;
      applySnapshot(snapshot, kind === "scale" ? undefined : dirtyRegions);
      closeWorkflow();
    } finally {
      setBusyCmd(false);
    }
  };
  const refineHair = () => void runWorkflowEdit("select.edge", { kind: "hair", radius: edgeRadius })
    .catch(workflowError);

  guidedSelectRef.current = async (selectedTool, points, mode) => {
    if (!doc || busyCmd || blurPreview || maskEditor || selectedTool !== tool) return;
    if (isRetouchTool(selectedTool)) {
      try {
        if (!activeLayer || !canRetouch) throw new Error(pixelLayerHint);
        const layerId = activeLayer.id;
        if (selectedTool === "history-brush") {
          if (!sourceId) { showSnapshots(true); throw new Error("Save a snapshot in History before painting."); }
          await runWorkflowEdit("layer.retouch", { layerId, kind: "history", snapshotId: sourceId,
            source: historyMerged ? "merged" : "layer", points, size: edgeSize, hardness: brushHardness, opacity: brushOpacity });
        } else if (!hasSelection) {
          if (points.length >= 3) await runWorkflowEdit("select.lasso", { mode: "replace", points });
        } else {
          const dx = Math.round(points[points.length-1].x - points[0].x);
          const dy = Math.round(points[points.length-1].y - points[0].y);
          if (!dx && !dy) return;
          if (selectedTool === "patch") {
            await runWorkflowEdit("layer.retouch", { layerId, kind: "patch", dx, dy, adaptation: patchAdaptation });
          } else await retargetLayer("move", { dx, dy });
        }
      } catch (err) { workflowError(err); }
      return;
    }
    const guide = await guideRef.current;
    const current = stateRef.current;
    if (!current.doc || checkpointKey(current.doc) !== checkpointKey(doc) ||
        current.doc.revision !== doc.revision || current.tool !== selectedTool || current.maskEditor) return;
    try {
      if (selectedTool === "magnetic-lasso") {
        if (!guide) throw new Error("Could not read image edges. Try Freehand Lasso or reopen the document.");
        if (points.length < 4) return;
        const snapped = snapTrace(guide, doc, points, Math.min(48, edgeRadius));
        await runWorkflowEdit("select.lasso", { mode, points: snapped });
      } else if (selectedTool === "object-select") {
        await runWorkflowEdit("select.edge", { kind: "object", mode, points, tolerance: edgeTolerance,
          ...objectCoverage(guide, doc, points) });
      } else if (selectedTool === "refine-edge") {
        await runWorkflowEdit("select.edge", { kind: "refine", points, size: edgeSize, radius: edgeRadius });
      } else {
        await runWorkflowEdit("select.edge", { kind: "quick", mode, points, size: edgeSize, tolerance: edgeTolerance });
      }
    } catch (error) {
      workflowError(error);
    }
  };

  const initialFill = (kind: FillConfig["kind"]): FillConfig => ({
    kind, color: brushColor, color2: secondaryColor, style: "linear", angle: 0, scale: 100, pattern: "checker",
  });
  const startFill = async (kind: FillConfig["kind"], layer?: LayerNode) => {
    if (!doc || busyCmd || blurPreview || controllerRef.current?.isGestureActive()) return;
    if (isIndexed) throw new Error("Convert to RGB or grayscale first.");
    if (maskEditor) setMaskEditor();
    let initial = layer?.fillSource ?? initialFill(kind);
    if (layer && initial.tile && initial.kind === "pattern" && initial.pattern === "image") {
      setBusyCmd(true);
      try {
        const env = await docCommand<{rgba:string}>("layer.fillTile", {
          ...boundDocument(doc), baseRevision: doc.revision, arguments: {layerId: layer.id},
        });
        if (!env.ok || !env.data?.rgba) throw new Error(env.error?.message || "Could not load the embedded tile.");
        initial = {...initial, tile: {...initial.tile, rgba: env.data.rgba}};
      } finally { setBusyCmd(false); }
    }
    setFillDialog({key: checkpointKey(doc), layerId:layer?.id, initial, revision: doc.revision});
  };
  const createFill = async (config:FillConfig, useSelection:boolean, name?:string) => {
    if (!doc) return;
    await runWorkflowEdit("layer.fillSource", {action:"create", config, useSelection, name, layerId:activeLayer?.id});
    setBottomTab("layers");
  };
  const startChannelBlend = (mode:"apply" | "calculate") => {
    if (doc) setChannelBlend({ key:checkpointKey(doc), mode });
  };
  const toolProps = doc ? { doc, layer:activeLayer??undefined, busy:busyCmd, close:closeStudio, edit:runWorkflowEdit } : null;
  const everyday=useEveryday(workspace,runWorkflowEdit,workflowError);
  const {utility,setUtility}=everyday;
  const workflowCommands: PaletteCommand[] = [
    ...everyday.commands,
    command("file.saveAs","File","Save As…",!activeTab?.smartParent && !doc?.compatibility?.protectedOpen,()=>void handleSaveProject(undefined,true),"Requires an editable project","⇧⌘S"),
    {...command("file.recents","File","Open Recent…",true,()=>setUtility("recent")), enabled: !busyCmd && !blurPreview},
    ...(prefs.recentEnabled ? prefs.recentFiles : []).map(f=>({
      ...command("recent."+f.lastOpenedMs,"Recent",f.name,true,()=>void openAnyPath(f.path)),
      hint:f.path,enabled:!busyCmd && !blurPreview,synonyms:[f.path,"open recent"]
    })),
    command("view.edges","View",workspace.toolSettings.showEdges?"Hide Selection Edges":"Show Selection Edges",true,
      ()=>workspace.toolSettings.setShowEdges(v=>!v),undefined,"⇧⌘H"),
    {...command("file.versions", "File", "Local Versions…", true, () => setStudioTool("file.versions")),
      enabled: !busyCmd && !blurPreview, synonyms:["save version","restore version","version history","checkpoint"]},
    command("file.assets", "File", "Asset Library & Project Package…", !!doc, () => setStudioTool("file.assets")),
    command("file.movie", "File", "Video Timeline…", !!doc, () => setStudioTool("file.movie")),
    command("file.photoshop", "File", "Photoshop Handoff…", !!doc, () => setStudioTool("file.photoshop")),
    command("file.webSlices", "File", "Web Slices…", !!doc, () => setStudioTool("file.webSlices")),
    command("layer.smartLink", "Layer", "Linked Smart Object…", !!activeLayer?.smartObject, () => setStudioTool("layer.smartLink")),
    command("layer.placement", "Layer", "Smart Object Perspective…", activeLayer?.smartObject?.format==="xcf", () => setStudioTool("layer.placement")),
    command("layer.selective", "Layer", "Selective Color…", !isIndexed, () => setStudioTool("layer.selective")),
    command("layer.mixer", "Layer", "Channel Mixer…", !isIndexed, () => setStudioTool("layer.mixer")),
    command("image.plates", "Image", "Color Separations & Spot Channels…", !isIndexed, () => setStudioTool("image.plates")),
    command("layer.board", "Layer", "New Artboard Group…", true, () => setStudioTool("layer.board")),
    command("layer.rasterizePathType", "Layer", "Rasterize Path Type", !!activeLayer?.pathType, () => void runWorkflowEdit("text.onPath",{action:"rasterize",layerId:activeLayer?.id}).catch(workflowError)),
    command("layer.pathType", "Layer", "Type on Path…", !!doc?.paths?.length, () => setStudioTool("layer.pathType")),
    command("layer.autoAlign", "Layer", "Auto-Align Layers…", canRetouch, () => setStudioTool("layer.autoAlign")),
    command("effect.face", "Filter", "Face-Aware Liquify…", canRetouch, () => setStudioTool("effect.face")),
    command("effect.plane", "Filter", "Vanishing Point…", canRetouch, () => setStudioTool("effect.plane")),
    command("effect.pin", "Filter", "Puppet Warp…", canRetouch, () => setStudioTool("effect.pin")),
    command("paint.mixer", "Paint", "Mixer Brush", canRetouch, () => {setTool("smudge");setMixerFlow(35);setMixerLoad(300);setSmudgeRate(70)}),
    command("paint.define", "Paint", "Define Brush & Export ABR…", true, () => setStudioTool("paint.define")),
    command("file.exportComps", "File", "Export Layer Comps…", !!doc?.layerComps?.length, () => setStudioTool("file.exportComps")),
    command("effect.describe", "Filter", "Describe an Edit…",
      !!activeLayer && !activeLayer.adjustment && (!activeLayer.lockContent || !!activeLayer.smartObject) && !isIndexed,
      () => setStudioTool("effect.describe"),"Choose an editable color layer or Smart Object"),
    command("effect.stacks", "Filter", "Filter Stacks…", !!activeLayer, () => setStudioTool("effect.stacks")),
    command("layer.unlinkVector", "Layer", "Unlink Vector Mask", !!activeLayer?.vectorMask, () => void runWorkflowEdit("path.vectorMask",{action:"unlink",layerId:activeLayer?.id}).catch(workflowError)),
    command("layer.typeStyles", "Layer", "Character & Paragraph Styles…", true, () => setStudioTool("layer.typeStyles")),
    command("image.applyImage", "Image", "Apply Image…", canRetouch || !!activeLayer?.hasMask ||
      !!doc?.alphaChannels?.some(c => !c.locked), () => startChannelBlend("apply"), "Choose an unlocked pixel layer, mask or alpha channel"),
    command("image.calculations", "Image", "Calculations…", true, () => startChannelBlend("calculate")),
    command("layer.comps", "Layer", "Layer Comps…", true, () => {
      setFocusMode(false);
      setPanelVisibility(prev => ({...prev, inspector:true}));
      setBottomTab("comps");
    }),
    ...([["solid","Solid Color"],["gradient","Gradient"],["pattern","Pattern"]] as const).map(([kind,label]) =>
      command("fill." + kind, "Layer", "New Fill Layer · " + label + "…", !isIndexed,
        () => void startFill(kind).catch(workflowError), "Convert to RGB or grayscale first")),
    command("fill.edit", "Layer", "Edit Fill Layer…", !!activeLayer?.fillSource && !isIndexed,
      () => { if (activeLayer?.fillSource) void startFill(activeLayer.fillSource.kind, activeLayer).catch(workflowError); },
      "Select a fill layer in an RGB or grayscale document"),
    command("fill.rasterize", "Layer", "Rasterize Fill Layer", !!activeLayer?.fillSource,
      () => { if (activeLayer) void runWorkflowEdit("layer.fillSource", {action:"rasterize",layerId:activeLayer.id}).catch(workflowError); },
      "Select a fill layer"),
    command("tool.patch", "Edit", "Patch Tool", canRetouch, () => activateGuidedTool("patch"), pixelLayerHint),
    command("tool.contentMove", "Edit", "Content-Aware Move", canRetouch, () => activateGuidedTool("content-move"), pixelLayerHint),
    command("edit.contentScale", "Edit", "Content-Aware Scale…", canRetouch, () => {
      if (maskEditor) setMaskEditor();
      openWorkflow("contentScale");
    }, pixelLayerHint),
    command("history.capture", "Edit", "New History Snapshot…", true, () => showSnapshots(true)),
    command("tool.historyBrush", "Edit", "History Brush", canRetouch, () => {
      showSnapshots(!sourceId);
      activateGuidedTool("history-brush");
    }, pixelLayerHint, "Y"),
    ...([["effect.minimum", "Minimum", 0], ["effect.maximum", "Maximum", 100]] as const).map(([id, name, percentile]) =>
      command(id, "Effects", name + "…", !!activeLayer && activeLayer.kind !== "group",
        () => { if (activeLayer) void handleStartEffectPreview(activeLayer.id, "gegl:median-blur", name, { radius: 2, percentile }); },
        "Select a layer")),
    ...adjustmentTypes.map(([id, kind, label]) => command(id, "Layer", "New Adjustment Layer · " + label,
      !isIndexed, () => void handleAddAdjustmentLayer(kind), "Convert to RGB first")),
    command("filter.editMask", "Layer", "Paint Smart Filter Mask", !!activeLayer?.filters?.length && !activeLayer.adjustment && activeLayer.kind !== "group",
      () => { if (activeLayer) void openSmartContents(activeLayer, true).catch(workflowError); }, "Select a layer with live filters"),
    command("filter.selectionMask", "Layer", "Smart Filter Mask from Selection",
      !!activeLayer?.filters?.length && !activeLayer.adjustment && activeLayer.kind !== "group" && hasSelection,
      () => { if (activeLayer) void runWorkflowEdit("filter.mask", { layerId: activeLayer.id, action: "selection" }).catch(workflowError); },
      "Select an area on a filtered layer"),
    command("smart.convert", "Layer", "Convert to Smart Object", !!selectedLayers.length && !isIndexed, () => {
      if (doc) void runWorkflowEdit("smart.convert", {
        layerIds: pruneSelectedDescendants(doc.layers, selectedLayers.map((layer) => layer.id)),
      }).catch(workflowError);
    }, isIndexed ? "Convert to RGB first" : "Select adjacent layers in one group"),
    command("smart.edit", "Layer", "Edit Smart Object Contents", !!activeLayer?.smartObject,
      () => { if (activeLayer) void openSmartContents(activeLayer).catch(workflowError); }, "Select a Smart Object"),
    command("smart.shared", "Layer", "Duplicate Shared Instance", !!activeLayer?.smartObject,
      () => smartAction("layer.duplicate"), "Select a Smart Object"),
    command("smart.copy", "Layer", "New Smart Object via Copy", !!activeLayer?.smartObject,
      () => smartAction("smart.copy"), "Select a Smart Object"),
    command("smart.rasterize", "Layer", "Rasterize Smart Object", !!activeLayer?.smartObject,
      () => smartAction("smart.rasterize"), "Select a Smart Object"),
    command("file.quickExport", "File", "Quick Export" + (lastExport ? " as " + lastExport.format.toUpperCase() : "") + "…", true, quickExport),
    command("file.saveWeb", "File", "Save for Web…", true, () => openWorkflow("web")),
    command("file.revert", "File", "Revert to Saved…", canRevert, () => openWorkflow("revert"), "Open a file or save this document first"),
    command("image.duplicate", "Image", "Duplicate Image", true, () => void duplicateDocument().catch(workflowError)),
    command("image.trim", "Image", "Trim…", true, () => openWorkflow("trim")),
    command("image.colorTable", "Image", "Color Table…", isIndexed, () => openWorkflow("table"), "Convert to indexed color first"),
    command("edit.pasteInPlace", "Edit", "Paste in Place", true, () => void handlePastePixels("place")),
    command("edit.pasteInside", "Edit", "Paste Into Selection", hasSelection, () => void handlePastePixels("inside"), "Make a selection first"),
    command("edit.pasteOutside", "Edit", "Paste Outside Selection", hasSelection, () => void handlePastePixels("outside"), "Make a selection first"),
    command("tool.quickSelection", "Select", "Quick Selection Tool", true, () => activateGuidedTool("quick-select")),
    command("tool.objectSelection", "Select", "Object Selection Tool", true, () => activateGuidedTool("object-select")),
    command("tool.magneticLasso", "Select", "Magnetic Lasso Tool", true, () => activateGuidedTool("magnetic-lasso")),
    command("tool.refineEdge", "Select", "Refine Edge Brush", hasSelection,
      () => activateGuidedTool("refine-edge"), "Make a selection first"),
    command("select.refineHair", "Select", "Refine Hair", hasSelection, refineHair, "Make a selection first"),
    command("select.quickMask", "Select", maskEditor ? "Exit Mask Editing" : "Quick Mask", true,
      () => maskEditor ? setMaskEditor() : editMask("selection"), undefined, "Q"),
    command("select.save", "Select", "Save Selection…", hasSelection, () => showChannels("save"), "Make a selection first"),
    command("select.load", "Select", "Load Selection…", !!doc?.alphaChannels?.length,
      () => showChannels("load"), "Save a selection or create a channel first"),
    command("channel.manage", "Select", "Alpha Channels…", true, () => showChannels("manage")),
    command("select.reselect", "Select", "Reselect", !!doc?.selection?.canReselect,
      () => void runWorkflowEdit("select.reselect", {}).catch(workflowError), "Deselect an area first", "⇧⌘D"),
    selectionCommand("grow", "Expand Selection"), selectionCommand("shrink", "Contract Selection"),
    selectionCommand("feather", "Feather Selection"), selectionCommand("smooth", "Smooth Selection"),
    selectionCommand("border", "Selection Border"), selectionCommand("transform", "Transform Selection"),
    command("layer.copyToDocument", "Layer", "Copy Layers to Document…", !!selectedLayers.length && !!destinations.length,
      () => openWorkflow("copyLayers"), "Select a layer and open another document"),
    command("layer.copyStyle", "Layer", "Copy Layer Style", !!activeLayer?.styles, () => {
      if (activeLayer?.styles) { setCopiedStyle(structuredClone(activeLayer.styles)); announce("Copied layer style"); }
    }, "Select a layer with a style"),
    command("layer.pasteStyle", "Layer", "Paste Layer Style", !!activeLayer && !!copiedStyle,
      () => { if (activeLayer && copiedStyle) void handleApplyLayerStyles(activeLayer.id, copiedStyle).catch(workflowError); }, "Copy a layer style first"),
    command("effect.repeat", "Filter", "Repeat Last Filter" + (lastFilter ? " · " + lastFilter.name : ""), !!activeLayer && !!lastFilter,
      () => { if (activeLayer && lastFilter) void handleApplyInstantEffect(activeLayer.id, lastFilter.operation, lastFilter.name, lastFilter.properties).catch(workflowError); },
      "Apply a live filter first", "⌘F"),
  ];
  const workflowCommandsRef = useRef(workflowCommands);
  workflowCommandsRef.current = workflowCommands;
  const runWorkflowCommand = useCallback((id: string) => {
    const entry = workflowCommandsRef.current.find((item) => item.id === id);
    if (!entry) return false;
    if (entry.enabled) entry.run();
    else setBanner({ severity: "info", message: entry.disabledReason || "Command unavailable" });
    return true;
  }, [setBanner]);

  // Command Search Palette entries (Section 4)
  const paletteCommands: PaletteCommand[] = useMemo(
    () => [
      {
        id: "file.new",
        label: "New Document…",
        category: "File",
        synonyms: ["create", "blank", "canvas", "preset", "clipboard size"],
        shortcut: "⌘N",
        enabled: true,
        run: () => setDialogs({ newDocOpen: true }),
      },
      {
        id: "file.open",
        label: "Open XCF Project…",
        category: "File",
        synonyms: ["load", "import", "file"],
        shortcut: "⌘O",
        enabled: true,
        run: () => void handleBrowseOpen(),
      },
      {
        id: "file.saveCopy",
        label: "Save a Copy…",
        category: "File",
        synonyms: ["save", "xcf", "backup"],
        shortcut: "⌥⇧⌘S",
        enabled: !!doc,
        disabledReason: "Open a document first",
        run: () => void handleSaveCopy(),
      },
      {
        id: "file.export",
        label: "Export Image (PNG / JPEG / WebP)…",
        category: "File",
        synonyms: ["png", "jpeg", "jpg", "webp", "render", "transparent"],
        shortcut: "⌥⇧⌘W",
        enabled: !!doc,
        disabledReason: "Open a document first",
        run: () => setDialogs({ exportOpen: true }),
      },
      {
        id: "image.canvasSize",
        label: "Canvas & Print Size…",
        category: "Image",
        synonyms: ["resize canvas", "dpi", "ppi", "print size", "resolution"],
        enabled: !!doc,
        disabledReason: "Open a document first",
        run: () => setDialogs({ canvasSizeOpen: true }),
      },
      {
        id: "select.maskBackground",
        label: "Mask Background from Selection",
        category: "Select",
        synonyms: ["cutout", "remove background", "invert selection to mask", "w1"],
        enabled:
          !!doc &&
          !!activeLayer &&
          !activeLayer.hasMask &&
          !!doc.selection &&
          !doc.selection.empty,
        disabledReason: "Make a selection on an unmasked layer first",
        run: () => void handleMaskBackground(),
      },
      {
        id: "select.all",
        label: "Select All",
        category: "Select",
        synonyms: ["all"],
        shortcut: "⌘A",
        enabled: !!doc,
        disabledReason: "Open a document first",
        run: () => void handleSelectAction("select.all"),
      },
      {
        id: "select.clear",
        label: "Deselect (Select None)",
        category: "Select",
        synonyms: ["clear selection", "select none"],
        shortcut: "⌘D",
        enabled: !!doc && !!doc.selection && !doc.selection.empty,
        disabledReason: "No active selection",
        run: () => void handleSelectAction("select.clear"),
      },
      {
        id: "select.invert",
        label: "Invert Selection",
        category: "Select",
        synonyms: ["flip selection"],
        shortcut: "⇧⌘I",
        enabled: !!doc && !!doc.selection && !doc.selection.empty,
        disabledReason: "No active selection",
        run: () => void handleSelectAction("select.invert"),
      },
      {
        id: "tool.shape",
        label: "Shapes & Arrows Tool (Rect, Rounded, Ellipse, Line, Arrow)",
        category: "Tools",
        hint: "Draw crisp vector-styled shapes in one drag",
        synonyms: [
          "draw rectangle",
          "rounded rectangle",
          "draw arrow",
          "circle",
          "ellipse",
          "line",
          "box",
          "border",
          "shape",
        ],
        shortcut: "U",
        enabled: true,
        run: () => setTool("shape"),
      },
      {
        id: "effect.dropshadow",
        label: "Add Drop Shadow (Live Effect)",
        category: "Effects & Filters",
        hint: "Non-destructive soft shadow behind any layer or text",
        synonyms: ["shadow", "drop shadow", "gegl", "gegl operation", "elevation", "glow"],
        enabled: !!activeLayer && activeLayer.kind !== "group",
        disabledReason: "Select a layer, text, or shape first",
        run: () => void handleAddDropShadow(),
      },
      {
        id: "layer.expandToCanvas",
        label: "Expand Layer to Canvas",
        category: "Layer",
        hint: "GIMP: Layer to Image Size",
        synonyms: ["layer to image size", "expand layer", "layer boundaries", "canvas size", "stuck painting"],
        enabled: activeLayer?.kind === "layer" && !activeLayer.lockPosition && !activeLayer.lockContent,
        disabledReason: "Select a raster layer with unlocked position and content",
        run: () => void handleExpandLayerToCanvas(),
      },
      {
        id: "layer.enableTransparency",
        label: "Enable Transparency on Layer",
        category: "Layer",
        hint: "GIMP: Add Alpha Channel",
        synonyms: ["add alpha channel", "alpha", "transparent", "eraser", "cutout"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && activeLayer.hasAlpha === false,
        disabledReason: activeLayer?.hasAlpha ? "Transparency already enabled" : "Select an opaque raster layer",
        run: () => activeLayer && void handleAddAlphaChannel(activeLayer.id),
      },
      {
        id: "select.outline",
        label: "Outline Selection (Add Border)",
        category: "Select",
        hint: "GIMP: Stroke Selection",
        synonyms: ["stroke selection", "border", "outline", "frame"],
        enabled: !!doc && !!activeLayer && activeLayer.kind === "layer" && !!doc.selection && !doc.selection.empty,
        disabledReason: "Make a selection on a raster layer first",
        run: () => void handleStrokeSelection(),
      },
      {
        id: "select.liftToLayer",
        label: "Lift Selected Pixels to New Layer",
        category: "Select",
        hint: "Clean alternative to floating selections",
        synonyms: ["float", "floating selection", "anchor floating selection", "cut out", "move selection", "detach"],
        enabled: !!doc && !!activeLayer && activeLayer.kind === "layer" && !!doc.selection && !doc.selection.empty,
        disabledReason: "Make a selection on a raster layer first",
        run: () => void handleMoveSelectionContent(0, 0, false, true),
      },
      {
        id: "layer.alignCenter",
        label: "Center Layer on Canvas",
        category: "Layer",
        synonyms: ["center", "align", "center object"],
        enabled: !!activeLayer,
        disabledReason: "Select a layer first",
        run: () => void handleAlignCenter(),
      },
      {
        id: "workspace.reset",
        label: "Reset Workspace & Restore Panels",
        category: "Workspace",
        hint: "Restore Essentials layout and all missing panels",
        synonyms: ["missing panels", "dockable dialogs", "lost dock", "reset layout", "panels"],
        enabled: true,
        run: () => handleResetWorkspace(),
      },
      {
        id: "workspace.density",
        label:
          prefs.density === "compact"
            ? "Switch to Comfortable Density"
            : "Switch to Compact Pro Density",
        category: "Workspace",
        synonyms: ["compact mode", "density", "spacing", "pro mode"],
        enabled: true,
        run: () =>
          updatePrefs((p) => ({
            ...p,
            density: p.density === "compact" ? "comfortable" : "compact",
          })),
      },
      {
        id: "workspace.photography",
        label: "Workspace: Photography",
        category: "Workspace",
        synonyms: ["photo", "retouch", "color grade", "workspace"],
        enabled: true,
        run: () => handleSelectWorkspacePreset("photography"),
      },
      {
        id: "workspace.design",
        label: "Workspace: Graphic Design",
        category: "Workspace",
        synonyms: ["graphic design", "layout", "typography", "shapes", "workspace"],
        enabled: true,
        run: () => handleSelectWorkspacePreset("design"),
      },
      {
        id: "workspace.illustration",
        label: "Workspace: Illustration",
        category: "Workspace",
        synonyms: ["drawing", "painting", "brush", "workspace"],
        enabled: true,
        run: () => handleSelectWorkspacePreset("illustration"),
      },
      {
        id: "tool.rectSelect",
        label: "Rectangle Select Tool",
        category: "Tools",
        synonyms: ["marquee", "selection"],
        shortcut: "M",
        enabled: true,
        run: () => setTool("rect-select"),
      },
      {
        id: "tool.lasso",
        label: "Freehand Lasso Select Tool",
        category: "Tools",
        synonyms: ["lasso", "free select", "polygon", "trace", "cutout"],
        shortcut: "L",
        enabled: true,
        run: () => setTool("lasso"),
      },
      {
        id: "view.splitWipe",
        label: splitCompareActive
          ? "Close Before/After Split Wipe"
          : "Before/After Split-Screen Wipe",
        category: "View",
        synonyms: ["before after", "compare", "split screen", "wipe", "lightroom"],
        shortcut: "\\",
        enabled: !!doc,
        disabledReason: "Open a document first",
        run: () => handleToggleSplitCompare(),
      },
      {
        id: "fx.colorTemp",
        label: "Preview White Balance / Color Temperature",
        category: "Effects & Filters",
        synonyms: ["temperature", "warmth", "cool", "kelvin", "white balance", "lightroom"],
        enabled: !!activeLayer && activeLayer.kind !== "group" && !blurPreview,
        disabledReason: "Select a non-group layer",
        run: () => {
          if (activeLayer && activeLayer.kind !== "group") {
            void handleStartEffectPreview(
              activeLayer.id,
              "gegl:color-temperature",
              "White Balance",
              { originalTemperature: 6500, intendedTemperature: 7600 }
            );
          }
        },
      },
      {
        id: "fx.hueChroma",
        label: "Preview Hue & Saturation (HSL)",
        category: "Effects & Filters",
        synonyms: ["hsl", "hue", "saturation", "chroma", "vibrance", "color grade"],
        enabled: !!activeLayer && activeLayer.kind !== "group" && !blurPreview,
        disabledReason: "Select a non-group layer",
        run: () => {
          if (activeLayer && activeLayer.kind !== "group") {
            void handleStartEffectPreview(
              activeLayer.id,
              "gegl:hue-chroma",
              "Hue & Chroma",
              { hue: 0, chroma: 18, lightness: 0 }
            );
          }
        },
      },
      {
        id: "fx.shadowsHighlights",
        label: "Preview Shadows & Highlights Recovery",
        category: "Effects & Filters",
        synonyms: ["shadows", "highlights", "hdr", "tone recovery", "dynamic range"],
        enabled: !!activeLayer && activeLayer.kind !== "group" && !blurPreview,
        disabledReason: "Select a non-group layer",
        run: () => {
          if (activeLayer && activeLayer.kind !== "group") {
            void handleStartEffectPreview(
              activeLayer.id,
              "gegl:shadows-highlights",
              "Shadows & Highlights",
              { shadows: 24, highlights: -18, whitepoint: 0, radius: 100 }
            );
          }
        },
      },
      {
        id: "fx.vignette",
        label: "Preview Lens Vignette",
        category: "Effects & Filters",
        synonyms: ["vignette", "lens", "darken edges", "portrait"],
        enabled: !!activeLayer && activeLayer.kind !== "group" && !blurPreview,
        disabledReason: "Select a non-group layer",
        run: () => {
          if (activeLayer && activeLayer.kind !== "group") {
            void handleStartEffectPreview(
              activeLayer.id,
              "gegl:vignette",
              "Lens Vignette",
              { radius: 1.05, softness: 0.72, gamma: 2.0, proportion: 1.0 }
            );
          }
        },
      },
      {
        id: "tool.wand",
        label: "Contiguous Select (Fuzzy / Magic Wand)",
        category: "Tools",
        synonyms: ["fuzzy select", "magic wand", "contiguous"],
        shortcut: "W",
        enabled: true,
        run: () => setTool("wand"),
      },
      {
        id: "tool.text",
        label: "Type (Live Text) Tool",
        category: "Tools",
        synonyms: ["text", "title", "typography", "font"],
        shortcut: "T",
        enabled: true,
        run: () => setTool("text"),
      },
      {
        id: "tool.eraser",
        label: "Eraser Tool",
        category: "Tools",
        synonyms: ["erase", "alpha", "transparency"],
        shortcut: "E",
        enabled: true,
        run: () => setTool("eraser"),
      },
      {
        id: "tool.pencil",
        label: "Pencil Tool (Hard Pixel Edge)",
        category: "Tools",
        synonyms: ["pixel", "hard brush", "draw"],
        shortcut: "P",
        enabled: true,
        run: () => setTool("pencil"),
      },
      {
        id: "tool.eyedropper",
        label: "Eyedropper / Color Picker (Authoritative Sample)",
        category: "Tools",
        synonyms: ["sample", "color picker", "pipette"],
        shortcut: "I",
        enabled: true,
        run: () => setTool("eyedropper"),
      },
      {
        id: "tool.crop",
        label: "Crop Tool (Non-destructive or Trim)",
        category: "Tools",
        synonyms: ["trim", "cut canvas"],
        shortcut: "C",
        enabled: true,
        run: () => setTool("crop"),
      },
      {
        id: "file.save",
        label: "Save Project (XCF)",
        category: "File",
        synonyms: ["write xcf", "save"],
        shortcut: "⌘S",
        enabled: !!doc && !doc.compatibility?.protectedOpen,
        disabledReason: doc?.compatibility?.protectedOpen
          ? "Protected document — use Save Copy instead"
          : "Open a document first",
        run: () => void handleSaveProject(),
      },
      {
        id: "layer.addAlpha",
        label: "Add Alpha Channel to Active Layer",
        category: "Layer",
        synonyms: ["transparency", "alpha channel", "enable erase"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && activeLayer.hasAlpha === false,
        disabledReason: "Active layer already has alpha or is not a raster layer",
        run: () => {
          if (activeLayer) void handleAddAlphaChannel(activeLayer.id);
        },
      },
      {
        id: "help.manual",
        label: "NeuralChroma Complete Manual…",
        category: "Help",
        synonyms: ["manual", "documentation", "docs", "guide", "handbook", "tutorial", "index", "reference", "how to", "help", "Workday", "Photoshop compatibility"],
        shortcut: "F1",
        enabled: true,
        run: () => setManualOpen(true),
      },
      {
        id: "help.reportBug",
        label: "Report a Bug / Send Feedback…",
        category: "Help",
        synonyms: ["bug", "report", "issue", "feedback", "github", "glitch", "flicker", "crash", "broken"],
        enabled: true,
        run: () => openBugReport(),
      },
      {
        id: "help.checkUpdates",
        label: "Check for Updates…",
        category: "Help",
        synonyms: ["update", "updates", "upgrade", "new version", "latest release", "download"],
        enabled: !workday,
        run: () => void handleCheckForUpdates(true),
      },
      {
        id: "help.about",
        label: "About NeuralChroma (The AI-Age Image Studio · GPL-3.0)",
        category: "Help",
        synonyms: ["about", "neuralchroma", "license", "gpl", "gnu", "gimp", "credits", "version"],
        enabled: true,
        run: () => setDialogs({ aboutOpen: true }),
      },
      {
        id: "help.diagnostics",
        label: "Diagnostics, Engine Inventory & Command Schema",
        category: "Help",
        synonyms: ["error report", "version", "limitations", "debug", "inventory", "commands", "codecs"],
        enabled: true,
        run: () => setDialogs({ diagnosticsOpen: true }),
      },
      {
        id: "batch.automation",
        label: "Batch Automation — Resize & Export (Dry-Run / Cancelable)…",
        category: "File",
        synonyms: ["batch", "automation", "resize", "1600", "bulk export", "dry run"],
        enabled: true,
        run: () => setDialogs({ automationOpen: true }),
      },
      {
        id: "help.shortcuts",
        label: "Keyboard Shortcuts & Accessibility Help (?)",
        category: "View",
        synonyms: ["help", "shortcuts", "keyboard", "accessibility", "safe mode", "a11y"],
        enabled: true,
        run: () => setKeyboardHelpOpen(true),
      },
      {
        id: "prefs.locale.cycle",
        label: `Cycle Language (Current: ${prefs.locale ?? "system"})`,
        category: "View",
        synonyms: ["language", "locale", "i18n", "spanish", "german", "english"],
        enabled: true,
        run: () =>
          updatePrefs((p) => {
            const order: Array<"system" | "en" | "es" | "de"> = ["system", "en", "es", "de"];
            const idx = order.indexOf(p.locale ?? "system");
            return { ...p, locale: order[(idx + 1) % order.length] };
          }),
      },
      {
        id: "assist.settings",
        label: assistConfig.enabled
          ? "Repair with Model / Local Assistance (W4)…"
          : "Local AI Assistance Settings (Optional · Disabled)…",
        category: "Effects",
        synonyms: ["ai", "repair with model", "comfyui", "inpaint", "local model"],
        enabled: true,
        run: () => {
          void listAssistJobs().then(setAssistJobs).catch(() => {});
          setDialogs({ assistOpen: true });
        },
      },
      {
        id: "file.placeLinked",
        label: "Place Linked Asset (Retained Transform A04)…",
        category: "File",
        synonyms: ["place", "smart object", "link layer", "retained"],
        enabled: !!doc,
        disabledReason: "Open a document first",
        run: () => void handlePlaceLinked(),
      },
      {
        id: "file.adobeAssets",
        label: "Import Adobe Assets (.aco, .ase, .xmp, .abr, .grd, .pat, .asl, .atn)…",
        category: "File",
        synonyms: ["photoshop", "lightroom", "swatches", "brushes", "actions", "styles", "gradients", "patterns", "adobe", "aco", "ase", "xmp", "abr", "grd", "pat", "asl", "atn"],
        enabled: true,
        run: () => setDialogs({ adobeAssetsOpen: true }),
      },
      {
        id: "image.modeCmyk",
        label: "Mode: CMYK Print (Live ICC Press Proofing)",
        category: "Image",
        synonyms: ["cmyk", "print", "press", "soft proof", "color mode", "swop", "fogra"],
        enabled: !!doc,
        run: () => void handleConvertMode("cmyk-proof"),
      },
      {
        id: "image.modeIndexed",
        label: "Mode: Indexed Color…",
        category: "Image",
        synonyms: ["indexed", "8-bit color", "256 color", "palette", "pixel art", "dither", "retro"],
        enabled: !!doc,
        run: () => void handleConvertMode("indexed"),
      },
      {
        id: "image.precF16",
        label: "Bit Depth: 16-bit Half-Float Linear (HDR / EXR)",
        category: "Image",
        synonyms: ["hdr", "16 bit", "half float", "exr", "linear", "precision"],
        enabled: !!doc,
        run: () => void handleConvertPrecision("f16"),
      },
      {
        id: "image.prec32",
        label: "Bit Depth: 32-bit Float Linear (Full Scene HDR / ACEScg)",
        category: "Image",
        synonyms: ["hdr", "32 bit", "float", "acescg", "rec2020", "vfx", "precision"],
        enabled: !!doc,
        run: () => void handleConvertPrecision("f32"),
      },
      {
        id: "image.colorStudio",
        label: "Color Mode, HDR Bit Depth & CMYK / ICC Profiles…",
        category: "Image",
        synonyms: ["color profile", "icc", "cmyk", "hdr", "acescg", "rec2020", "display p3", "prophoto", "adobe rgb", "soft proof"],
        enabled: !!doc,
        run: () => setDialogs({ colorProfileOpen: true }),
      },
      {
        id: "file.recipes",
        label: "Export Recipes & Batch Variants (W3 / A06)…",
        category: "File",
        synonyms: ["icons", "batch export", "scales", "nearest", "variants"],
        enabled: !!doc,
        disabledReason: "Open a document first",
        run: () => setDialogs({ recipesOpen: true }),
      },
      {
        id: "layer.mergeDown",
        label: selectedIds.length > 1 ? `Merge ${selectedIds.length} Selected Layers` : "Merge Down / Merge Group",
        category: "Layer",
        synonyms: ["merge", "merge layers", "combine layers", "collapse", "merge down", "photoshop"],
        shortcut: "⌘E",
        enabled: !!doc && !!activeLayer,
        run: () => void handleMergeSelected(),
      },
      {
        id: "layer.mergeVisible",
        label: "Merge Visible Layers",
        category: "Layer",
        synonyms: ["merge", "merge visible", "combine visible", "flatten visible"],
        shortcut: "⇧⌘E",
        enabled: !!doc,
        run: () => void handleMergeVisible(),
      },
      {
        id: "layer.stampVisible",
        label: "Stamp Visible (Merge Visible to New Layer)",
        category: "Layer",
        synonyms: ["stamp", "stamp visible", "merge visible copy", "new from visible", "composite layer"],
        shortcut: "⌥⇧⌘E",
        enabled: !!doc,
        run: () => void handleStampVisible(),
      },
      {
        id: "image.flatten",
        label: "Flatten Image (Merge All to Background)",
        category: "Layer",
        synonyms: ["flatten", "merge all", "collapse all layers"],
        enabled: !!doc,
        run: () => void handleFlattenImage(),
      },
      {
        id: "layer.ungroup",
        label: "Ungroup Layer Group",
        category: "Layer",
        synonyms: ["ungroup", "unfold group", "extract group"],
        shortcut: "⇧⌘G",
        enabled: !!activeLayer && activeLayer.kind === "group",
        run: () => activeLayer && void handleUngroupLayer(activeLayer.id),
      },
      {
        id: "layer.rasterize",
        label: "Rasterize Layer (Bake Type, Shape, Link, or Effects)",
        category: "Layer",
        synonyms: ["rasterize", "bake", "convert to pixels", "flatten effects"],
        enabled: !!activeLayer,
        run: () => activeLayer && void handleRasterizeLayer(activeLayer.id),
      },
      {
        id: "image.imageSize",
        label: "Image Size (Resample Dimensions)…",
        category: "Image",
        synonyms: ["image size", "resize image", "scale image", "resample", "dimensions", "resolution"],
        shortcut: "⌥⌘I",
        enabled: !!doc,
        run: () => setDialogs({ imageSizeOpen: true }),
      },
      {
        id: "image.flipH",
        label: "Flip Canvas Horizontal",
        category: "Image",
        synonyms: ["flip", "mirror", "horizontal"],
        enabled: !!doc,
        run: () => void handleFlipImage("horizontal"),
      },
      {
        id: "image.flipV",
        label: "Flip Canvas Vertical",
        category: "Image",
        synonyms: ["flip", "mirror", "vertical"],
        enabled: !!doc,
        run: () => void handleFlipImage("vertical"),
      },
      {
        id: "image.rotateCW",
        label: "Rotate Canvas 90° Clockwise",
        category: "Image",
        synonyms: ["rotate", "90", "clockwise", "orientation"],
        enabled: !!doc,
        run: () => void handleRotateImage90("cw"),
      },
      {
        id: "image.rotateCCW",
        label: "Rotate Canvas 90° Counter-Clockwise",
        category: "Image",
        synonyms: ["rotate", "90", "counter clockwise", "left"],
        enabled: !!doc,
        run: () => void handleRotateImage90("ccw"),
      },
      {
        id: "layer.flipH",
        label: "Flip Active Layer Horizontal",
        category: "Layer",
        synonyms: ["flip layer", "mirror layer", "horizontal"],
        enabled: !!activeLayer,
        run: () => activeLayer && void handleFlipLayer(activeLayer.id, "horizontal"),
      },
      {
        id: "layer.flipV",
        label: "Flip Active Layer Vertical",
        category: "Layer",
        synonyms: ["flip layer", "mirror layer", "vertical"],
        enabled: !!activeLayer,
        run: () => activeLayer && void handleFlipLayer(activeLayer.id, "vertical"),
      },
      {
        id: "layer.rotateCW",
        label: "Rotate Active Layer 90° CW",
        category: "Layer",
        synonyms: ["rotate layer", "90", "clockwise"],
        enabled: !!activeLayer,
        run: () => activeLayer && void handleRotateLayer90(activeLayer.id, "cw"),
      },
      {
        id: "edit.copy",
        label: "Copy",
        category: "Edit",
        synonyms: ["copy pixels", "copy selection", "copy image", "clipboard"],
        shortcut: "⌘C",
        enabled: !!doc,
        run: () => void handleCopyPixels(false, false),
      },
      {
        id: "edit.copyMerged",
        label: "Copy Merged (All Visible Layers)",
        category: "Edit",
        synonyms: ["copy merged", "copy visible", "clipboard"],
        shortcut: "⇧⌘C",
        enabled: !!doc,
        run: () => void handleCopyPixels(true, false),
      },
      {
        id: "edit.paste",
        label: "Paste Image from Clipboard as New Layer",
        category: "Edit",
        synonyms: ["paste", "clipboard", "screenshot"],
        shortcut: "⌘V",
        enabled: !!doc,
        run: () => void handlePastePixels(),
      },
      {
        id: "edit.fillFg",
        label: "Fill Layer or Selection with Foreground Color",
        category: "Edit",
        synonyms: ["fill", "foreground", "paint fill"],
        shortcut: "⌥⌫",
        enabled: !!activeLayer,
        run: () => void handleFillLayer(brushColor),
      },
      {
        id: "edit.fillBg",
        label: "Fill Layer or Selection with Background Color",
        category: "Edit",
        synonyms: ["fill", "background"],
        shortcut: "⌘⌫",
        enabled: !!activeLayer,
        run: () => void handleFillLayer(secondaryColor),
      },
      {
        id: "tool.ellipseSelect",
        label: "Elliptical Marquee Selection Tool",
        category: "Tools",
        synonyms: ["ellipse", "oval", "circle", "marquee", "select"],
        shortcut: "⇧M",
        enabled: true,
        run: () => setTool("ellipse-select"),
      },
      {
        id: "tool.polyLasso",
        label: "Polygonal Lasso Selection Tool",
        category: "Tools",
        synonyms: ["polygon", "polygonal lasso", "straight lasso", "select"],
        shortcut: "⇧L",
        enabled: true,
        run: () => setTool("poly-lasso"),
      },
      {
        id: "tool.bucket",
        label: "Paint Bucket Fill Tool",
        category: "Tools",
        synonyms: ["bucket", "paint bucket", "flood fill", "fill"],
        shortcut: "G",
        enabled: true,
        run: () => setTool("bucket"),
      },
      {
        id: "tool.gradient",
        label: "Gradient Tool (Linear / Radial / Conical)",
        category: "Tools",
        synonyms: ["gradient", "blend", "linear gradient", "radial gradient"],
        shortcut: "⇧G",
        enabled: true,
        run: () => setTool("gradient"),
      },
      {
        id: "mask.apply",
        label: "Apply Layer Mask Permanently",
        category: "Layer",
        synonyms: ["apply mask", "bake mask", "commit mask"],
        enabled: !!activeLayer && activeLayer.hasMask && activeLayer.kind !== "group" &&
          !activeLayer.smartObject && !activeLayer.fillSource && !activeLayer.adjustment && !activeLayer.maskLockContent && !activeLayer.lockContent,
        run: () => activeLayer && void handleApplyMask(activeLayer.id),
      },
      {
        id: "mask.invert",
        label: "Invert Layer Mask",
        category: "Layer",
        synonyms: ["invert mask", "flip mask"],
        enabled: !!activeLayer && activeLayer.hasMask,
        run: () => activeLayer && void handleInvertMask(activeLayer.id),
      },
      {
        id: "select.fromAlpha",
        label: "Select Layer Transparency (Alpha to Selection)",
        category: "Selection",
        synonyms: ["alpha to selection", "select pixels", "load selection", "cmd click thumbnail"],
        enabled: !!activeLayer,
        run: () => activeLayer && void handleSelectLayerAlpha(activeLayer.id, "replace"),
      },
      {
        id: "image.colorProfile",
        label: "Color Mode, Bit Depth & ICC Color Profiles / Soft Proofing…",
        category: "Image",
        synonyms: ["icc", "color profile", "display p3", "srgb", "adobe rgb", "soft proof", "16-bit", "32-bit", "grayscale", "mode", "bit depth"],
        enabled: !!doc,
        run: () => setDialogs({ colorProfileOpen: true }),
      },
      {
        id: "file.print",
        label: "Print Document…",
        category: "File",
        synonyms: ["print", "printer", "pdf print", "paper"],
        shortcut: "⌘P",
        enabled: !!doc,
        run: () => void handlePrintDocument(),
      },
      {
        id: "tool.dodge",
        label: "Dodge Tool — Lighten Highlights / Midtones",
        category: "Tools",
        synonyms: ["dodge", "lighten", "brighten brush", "retouch"],
        shortcut: "O",
        enabled: true,
        run: () => setTool("dodge"),
      },
      {
        id: "tool.burn",
        label: "Burn Tool — Darken Shadows / Midtones",
        category: "Tools",
        synonyms: ["burn", "darken", "shadow brush", "retouch"],
        shortcut: "⇧O",
        enabled: true,
        run: () => setTool("burn"),
      },
      {
        id: "tool.smudge",
        label: "Smudge Tool — Blend & Push Paint",
        category: "Tools",
        synonyms: ["smudge", "blur brush", "blend", "finger"],
        shortcut: "R",
        enabled: true,
        run: () => (setMixerFlow(0),setTool("smudge")),
      },
      {
        id: "view.rulers",
        label: showRulers ? "Hide Pixel Rulers & Guides" : "Show Pixel Rulers & Drag Guides",
        category: "View",
        synonyms: ["rulers", "guides", "grid", "snap", "measure"],
        shortcut: "⌘R",
        enabled: !!doc,
        run: () => setShowRulers((v) => !v),
      },
      {
        id: "view.histogram",
        label: histogramOpen ? "Hide Live RGB Histogram HUD" : "Show Live RGB Histogram & Scopes",
        category: "View",
        synonyms: ["histogram", "scopes", "exposure", "clipping", "levels", "lightroom"],
        enabled: !!doc,
        run: () => {
          setHistogramOpen((v) => {
            if (!v) void handleRefreshHistogram();
            return !v;
          });
        },
      },
      {
        id: "view.clipping",
        label: clippingOverlay ? "Hide Shadow / Highlight Clipping Overlay" : "Show Shadow / Highlight Clipping Warnings",
        category: "View",
        synonyms: ["clipping", "overexposed", "blown highlights", "crushed blacks", "zebra"],
        shortcut: "⇧J",
        enabled: !!doc,
        run: () => setClippingOverlay((v) => !v),
      },
      {
        id: "view.gamutWarn",
        label: gamutWarning ? "Hide CMYK Out-of-Gamut Warning" : "Show CMYK Out-of-Gamut Neon Warning",
        category: "View",
        synonyms: ["cmyk", "gamut", "print", "prepress", "out of gamut", "neon", "ink"],
        enabled: !!doc,
        run: () => setGamutWarning((v) => !v),
      },
      {
        id: "view.layerBoundary",
        label: prefs.showLayerBoundary ? "Hide Layer Boundary" : "Show Layer Boundary",
        category: "View",
        synonyms: ["layer boundary", "layer bounds", "layer box", "layer outline", "amber"],
        enabled: !!doc,
        run: toggleLayerBoundary,
      },
      {
        id: "view.hdrHud",
        label: hdrHudOpen ? "Hide HDR Display EV Scrubber" : "Show HDR Display EV Scrubber (-4 to +4 EV)",
        category: "View",
        synonyms: ["hdr", "exposure", "ev", "stops", "32 bit", "float", "exr"],
        enabled: !!doc,
        run: () => setHdrHudOpen((v) => !v),
      },
      {
        id: "edit.contentAwareFill",
        label: "Content-Aware Fill (Offline PatchMatch Inpaint)",
        category: "Edit",
        synonyms: ["content aware fill", "inpaint", "remove object", "erase", "patchmatch", "heal"],
        shortcut: "⇧⌫",
        enabled: !!doc && !!activeLayer,
        run: () => void handleContentAwareFill(),
      },
      {
        id: "ai.ocrText",
        label: "OCR De-Rasterize Text → Live Editable Text Layers",
        category: "Effects",
        synonyms: ["ocr", "text", "extract text", "derasterize", "screenshot", "editable text"],
        enabled: !!doc && !!activeLayer,
        run: () => void handleOcrDerasterizeText(),
      },
      {
        id: "ai.explodeLayers",
        label: "Explode Flat Image into Layers (BG + Sky + Subject + Text)",
        category: "Effects",
        synonyms: ["explode", "separate layers", "decompose", "flat image", "subject", "sky", "background"],
        enabled: !!doc && !!activeLayer,
        run: () => void handleExplodeToLayers(),
      },
      {
        id: "ai.portraitRetouch",
        label: "Smart Portrait & Face Landmarks Retouch Studio…",
        category: "Effects",
        synonyms: ["portrait", "face", "skin", "smooth", "eyes", "lips", "beauty", "retouch"],
        enabled: !!doc && !!activeLayer,
        run: () => setDialogs({ portraitRetouchOpen: true }),
      },
      {
        id: "fx.developStudio",
        label: "Camera RAW & Develop Studio (8-Channel HSL, Dehaze, Clarity, HDR)…",
        category: "Effects",
        synonyms: ["raw", "lightroom", "develop", "hsl", "dehaze", "clarity", "split toning", "gradient map", "tone mapping", "aces"],
        enabled: !!doc && !!activeLayer,
        run: () => setDialogs({ developStudioOpen: true }),
      },
      {
        id: "fx.channelsStudio",
        label: "Channels, CMYK Prepress TAC & Blend-If Luminosity Sliders…",
        category: "Effects",
        synonyms: ["channels", "cmyk", "tac", "ink limit", "prepress", "blend if", "luminosity", "plates", "photoshop"],
        enabled: !!doc && !!activeLayer,
        run: () => setChannelsStudioOpen("channels"),
      },
      {
        id: "fx.blendIf",
        label: "Photoshop Blend-If Luminosity Sliders…",
        category: "Layers",
        synonyms: ["blend if", "blending options", "luminosity", "knockout", "feather"],
        enabled: !!doc && !!activeLayer,
        run: () => setChannelsStudioOpen("blendif"),
      },
      {
        id: "fx.meshGradient",
        label: "Organic Mesh Gradient & Halftone / Risograph Print Studio…",
        category: "Effects",
        synonyms: ["mesh gradient", "aura", "halftone", "risograph", "cmyk dots", "screen print", "duotone"],
        enabled: !!doc,
        run: () => setProceduralStudioOpen("mesh"),
      },
      {
        id: "fx.halftone",
        label: "Halftone CMYK Rosette & Risograph Print Screen…",
        category: "Effects",
        synonyms: ["halftone", "risograph", "dots", "print", "comic", "pop art"],
        enabled: !!doc,
        run: () => setProceduralStudioOpen("halftone"),
      },
      {
        id: "fx.textWarp",
        label: "Text Warp & Curved Path Type Studio (Arc, Wave, Emblem)…",
        category: "Effects",
        synonyms: ["text warp", "curved text", "arc", "circle text", "path text", "logo", "emblem", "typography"],
        enabled: !!doc,
        run: () => setDialogs({ textWarpOpen: true }),
      },
      {
        id: "file.aiBatch",
        label: "AI Batch Folder Studio (Process Folder with AI Presets / Macro Skills)…",
        category: "File",
        synonyms: ["batch", "folder", "bulk", "ai batch", "macro", "convert", "upscale folder", "remove bg folder"],
        enabled: true,
        run: () => setDialogs({ aiBatchOpen: true }),
      },
      {
        id: "file.newFromClipboard",
        label: "New Document from System Clipboard",
        category: "File",
        synonyms: ["clipboard", "paste new", "screenshot", "new from clipboard"],
        shortcut: "⌥⌘V",
        enabled: true,
        run: () => void handleNewFromClipboard(),
      },
      {
        id: "file.photoMerge",
        label: "Photo Merge Studio: 32-Bit HDR Bracket, Focus Stack & Panorama…",
        category: "File",
        synonyms: ["photo merge", "hdr bracket", "exposure fusion", "focus stack", "macro", "panorama", "stitch"],
        enabled: true,
        run: () => setDialogs({ photoMergeOpen: true }),
      },
      {
        id: "file.tether",
        label: "Tethered Camera & Live Watch Folder…",
        category: "File",
        synonyms: ["tether", "camera", "watch folder", "continuity camera", "studio shoot", "auto import"],
        enabled: true,
        run: () => setDialogs({ tetherOpen: true }),
      },
      {
        id: "file.animation",
        label: "Animation & Motion Timeline Studio (Onion Skin + Animated GIF89a)…",
        category: "File",
        synonyms: ["animation", "gif", "timeline", "onion skin", "motion", "ken burns", "parallax", "keyframes"],
        enabled: !!doc,
        run: () => setDialogs({ animationOpen: true }),
      },
      {
        id: "fx.relight3d",
        label: "Real-Time 3D WebGL2 Relighting Rig & Normal Map Studio…",
        category: "Effects",
        synonyms: ["relight", "3d light", "normal map", "rim light", "key light", "neon lighting", "pbr"],
        enabled: !!doc && !!activeLayer,
        run: () => setDialogs({ relightOpen: true }),
      },
      {
        id: "fx.nodeGraph",
        label: "Visual Node-Graph Compositor & Reusable AI Pipeline…",
        category: "Effects",
        synonyms: ["node graph", "nodes", "comfyui", "blender", "compositor", "pipeline", "dag", "workflow"],
        enabled: !!doc && !!activeLayer,
        run: () => setDialogs({ nodeGraphOpen: true }),
      },
      {
        id: "ai.autoPolish",
        label: "Autonomous Iterative “Auto-Polish” Vision-LLM Agent Loop…",
        category: "Effects",
        synonyms: ["auto polish", "agent loop", "self critique", "iterative", "swarm", "polish", "ai review"],
        enabled: !!doc,
        run: () => setDialogs({ autoPolishOpen: true }),
      },
      {
        id: "fx.vectorPathfinder",
        label: "Bézier Vector Boolean Pathfinder & True SVG Export Studio…",
        category: "Effects",
        synonyms: ["vector", "bezier", "boolean", "pathfinder", "union", "subtract", "intersect", "svg", "logo"],
        enabled: !!doc,
        run: () => setDialogs({ vectorPathfinderOpen: true }),
      },
      {
        id: "fx.smartMockup",
        label: "Live Smart-Object Perspective & Packaging Mockup Studio…",
        category: "Effects",
        synonyms: ["mockup", "smart object", "perspective", "billboard", "laptop", "bottle", "packaging"],
        enabled: !!doc,
        run: () => setDialogs({ smartMockupOpen: true }),
      },
      {
        id: "design.brandKit",
        label: "Brand Kit, Design Tokens & AI Style-Lock Drawer…",
        category: "Design",
        synonyms: ["brand kit", "tokens", "swatches", "style lock", "design system", "colors", "palette"],
        enabled: true,
        run: () => setDialogs({ brandKitOpen: true }),
      },
      {
        id: "fx.creativeFx",
        label: "Pro Creative FX Suite (10 Effects) & Custom Plugin Sandbox…",
        category: "Effects",
        synonyms: ["plugin", "plugins", "flare", "anamorphic", "chromatic aberration", "vhs", "glitch", "pixel art", "dither", "crt", "isometric", "watercolor", "blueprint", "kaleidoscope", "aerochrome"],
        enabled: !!doc && !!activeLayer,
        run: () => setDialogs({ creativeFxOpen: true }),
      },
      {
        id: "layer.styles",
        label: "Layer Styles (fx): Stroke, Glow, Shadow, Bevel, Gradient…",
        category: "Layers",
        synonyms: ["layer styles", "fx", "stroke", "outline", "outer glow", "inner shadow", "bevel", "emboss", "gradient overlay"],
        enabled: !!activeLayer && activeLayer.kind !== "group",
        run: () => activeLayer && setLayerStylesTargetId(activeLayer.id),
      },
      {
        id: "layer.clippingMask",
        label: activeLayer?.clipped ? "Release Clipping Mask" : "Create Clipping Mask (Clip to Layer Below)",
        category: "Layers",
        synonyms: ["clipping mask", "clip", "mask below", "photoshop"],
        shortcut: "⌥Click Layer",
        enabled: !!activeLayer && activeLayer.kind !== "group",
        run: () => activeLayer && void handleToggleClipping(activeLayer.id, !activeLayer.clipped),
      },
      {
        id: "fx.lut",
        label: "Apply 3D LUT Color Grade (.cube / Cinema Presets)…",
        category: "Effects",
        synonyms: ["lut", "cube", "3d lut", "film", "portra", "teal orange", "velvia", "color grade"],
        enabled: !!activeLayer,
        run: () => setLutRangeOpen("lut"),
      },
      {
        id: "select.rangeMask",
        label: "Luminosity & Hue Range Mask (Highlights / Skin / Sky)…",
        category: "Selection",
        synonyms: ["luminosity mask", "hue mask", "skin tones", "sky", "highlights", "shadows", "midtones", "affinity"],
        enabled: !!doc,
        run: () => setLutRangeOpen("range"),
      },
      {
        id: "retouch.frequencySeparation",
        label: "Frequency Separation (Portrait Texture + Color Split)",
        category: "Effects",
        synonyms: ["frequency separation", "retouch", "portrait", "skin", "high frequency", "low frequency", "affinity"],
        enabled: !!doc,
        run: () => void handleFrequencySeparation(),
      },
      {
        id: "vision.liftSubject",
        label: `Mask Subject / Remove Background (${platformCaps?.engineLabel ?? "Local AI"})`,
        category: "Selection",
        synonyms: ["select subject", "mask subject", "remove background", "cutout", "matting", "apple vision", "neural", "pixelmator"],
        enabled: !!activeLayer && activeLayer.kind !== "group",
        run: () => void handleLocalVision("lift-subject", { invertMask: false }),
      },
      {
        id: "vision.selectSky",
        label: `Mask Sky (${platformCaps?.engineLabel ?? "Local AI"} Horizon Mask)`,
        category: "Selection",
        synonyms: ["select sky", "mask sky", "sky replacement", "landscape"],
        enabled: !!activeLayer && activeLayer.kind !== "group",
        run: () => void handleLocalVision("select-sky"),
      },
      {
        id: "vision.selectAndMask",
        label: "Select & Mask / Refine Edge Workspace…",
        category: "Selection",
        synonyms: ["select and mask", "refine edge", "hair", "decontaminate", "feather", "cutout"],
        shortcut: "⌥⌘R",
        enabled: !!activeLayer && activeLayer.kind !== "group",
        run: () => setDialogs({ selectMaskOpen: true }),
      },
      {
        id: "vision.autoEnhance",
        label: `ML Auto-Enhance (${platformCaps?.engineLabel ?? "Local Engine"})`,
        category: "Effects",
        synonyms: ["auto enhance", "magic enhance", "one click", "pixelmator", "lightroom"],
        enabled: !!activeLayer && activeLayer.kind !== "group",
        run: () => void handleLocalVision("auto-enhance"),
      },
      {
        id: "vision.superRes",
        label: `Local Super Resolution (2× / 4× ${platformCaps?.hasMacosHelper ? "Metal" : "Lanczos"} Upscale) & Match Color…`,
        category: "Effects",
        synonyms: ["super resolution", "upscale", "2x", "4x", "match color", "denoise", "pixelmator"],
        enabled: !!activeLayer && activeLayer.kind !== "group",
        run: () => setColorStudioOpen("enhance"),
      },
      {
        id: "color.wheelsPresets",
        label: "Color Studio: Live Visual Presets & 3-Way Color Grading Wheels…",
        category: "Effects",
        synonyms: ["color wheels", "shadows midtones highlights", "presets", "looks", "color grading", "lightroom"],
        enabled: !!activeLayer && activeLayer.kind !== "group",
        run: () => setColorStudioOpen("presets"),
      },
      {
        id: "fx.liquify",
        label: "WebGL2 Liquify Persona (Push, Bloat, Pucker, Twirl, Freeze)…",
        category: "Effects",
        synonyms: ["liquify", "push", "bloat", "pucker", "twirl", "portrait", "sculpt", "warp"],
        shortcut: "⇧⌘X",
        enabled: !!activeLayer && activeLayer.kind !== "group",
        run: () => setDialogs({ liquifyOpen: true }),
      },
      {
        id: "fx.meshWarp",
        label: "Perspective Pin & 4×4 Bézier Mesh Warp…",
        category: "Transform",
        synonyms: ["warp", "perspective", "mesh warp", "mockup", "distort", "arch", "wave"],
        enabled: !!activeLayer && activeLayer.kind !== "group",
        run: () => setDialogs({ meshWarpOpen: true }),
      },
      {
        id: "view.rotateCW",
        label: "Rotate Canvas View +15° (View-Only)",
        category: "View",
        synonyms: ["rotate canvas", "rotate view", "angle", "krita", "procreate"],
        shortcut: "⌥]",
        enabled: !!doc,
        run: () => setViewRotationDeg((d) => d + 15),
      },
      {
        id: "view.rotateCCW",
        label: "Rotate Canvas View -15° (View-Only)",
        category: "View",
        synonyms: ["rotate canvas", "rotate view", "angle"],
        shortcut: "⌥[",
        enabled: !!doc,
        run: () => setViewRotationDeg((d) => d - 15),
      },
      {
        id: "view.resetRotation",
        label: "Reset Canvas View Rotation & Mirror (0°)",
        category: "View",
        synonyms: ["reset view", "reset rotation", "upright"],
        shortcut: "⌥0",
        enabled: !!doc,
        run: () => {
          setViewRotationDeg(0);
          setViewMirroredX(false);
        },
      },
      {
        id: "view.mirror",
        label: viewMirroredX ? "Disable Mirror View" : "Mirror Canvas View Horizontally (View-Only)",
        category: "View",
        synonyms: ["mirror", "flip view", "check proportions", "krita"],
        enabled: !!doc,
        run: () => setViewMirroredX((m) => !m),
      },
      {
        id: "paint.radialPalette",
        label: "Open Krita Radial Painting Palette (Brushes, Stabilizer, Symmetry, .ABR)",
        category: "Tools",
        synonyms: ["radial palette", "pop-up palette", "krita", "brushes", "stabilizer", "lazy nezumi", "symmetry", "mandala", "abr"],
        shortcut: "⇧Q",
        enabled: !!doc,
        run: () => setRadialPalettePos({ x: window.innerWidth * 0.5, y: window.innerHeight * 0.48 }),
      },
      {
        id: "paint.wrapAround",
        label: wrapAroundMode ? "Disable Seamless 3×3 Wrap-Around Tiling" : "Enable Seamless 3×3 Wrap-Around Tiling (Textures)",
        category: "View",
        synonyms: ["wrap around", "seamless", "tile", "texture", "game art", "krita"],
        enabled: !!doc,
        run: () => setWrapAroundMode((w) => !w),
      },
      {
        id: "paint.symmetryCycle",
        label: `Cycle Symmetry / Mandala Mode (Current: ${symmetryMode})`,
        category: "Tools",
        synonyms: ["symmetry", "mirror paint", "mandala", "kaleidoscope", "krita"],
        enabled: !!doc,
        run: () => {
          const order: SymmetryMode[] = ["off", "vertical", "horizontal", "quad", "radial-6", "radial-8", "radial-12"];
          setSymmetryMode((m) => order[(order.indexOf(m) + 1) % order.length]);
        },
      },
      {
        id: "paint.brushLibrary",
        label: "Brush Library…",
        category: "Tools",
        synonyms: ["brush presets", "Photoshop brushes", "abr", "spacing", "scatter", "jitter"],
        enabled: true,
        run: openBrushLibrary,
      },
      {
        id: "paint.importAbr",
        label: "Import Photoshop Brushes (.abr)…",
        category: "File",
        synonyms: ["abr", "photoshop brushes", "import brush"],
        enabled: true,
        run: () => void importBrushPack(),
      },
      {
        id: "file.artboards",
        label: "Multi-Artboards Canvas & Batch Export…",
        category: "Document",
        synonyms: ["artboards", "carousel", "instagram", "youtube thumbnails", "figma", "pages", "batch export"],
        enabled: !!doc,
        run: () => setDialogs({ artboardsOpen: true }),
      },
      {
        id: "file.captureWindows",
        label:
          platformCaps && !platformCaps.layeredWindowCaptureAvailable
            ? "Capture Layered macOS Desktop Windows (macOS only)"
            : "Capture Layered macOS Desktop Windows (Acorn-Style)",
        category: "File",
        synonyms: ["screenshot", "capture windows", "acorn", "layered screenshot", "macos capture"],
        enabled: platformCaps ? platformCaps.layeredWindowCaptureAvailable : true,
        run: () => void handleCaptureLayeredWindows(),
      },
      {
        id: "ai.copilot",
        label: "NeuralChroma Vision-LLM Art Director & Copilot…",
        category: "AI",
        synonyms: ["copilot", "vision llm", "art director", "semantic mask", "auto name", "reference look", "natural language"],
        shortcut: "⇧⌘P",
        enabled: !!doc,
        run: () => setDialogs({ copilotOpen: true }),
      },
      {
        id: "ai.agentHub",
        label: "Agent Hub · Local MCP Server, Macro Skills & C2PA Provenance…",
        category: "AI",
        synonyms: ["mcp server", "agent hub", "claude code", "codex", "cursor", "macro skill", "recorder", "provenance", "c2pa"],
        enabled: true,
        run: () => {
          setAgentHubTab("mcp");
          setDialogs({ agentHubOpen: true });
        },
      },
      {
        id: "ai.variantSheet",
        label: "A/B Visual Variant Contact Sheet (4-Way Look Branching)…",
        category: "AI",
        synonyms: ["variants", "contact sheet", "a/b", "branch", "compare looks", "grading"],
        enabled: !!doc,
        run: () => setDialogs({ variantSheetOpen: true }),
      },
      {
        id: "ai.voiceStudio",
        label: voiceListening ? "Stop Push-to-Talk Voice Studio" : "Start Push-to-Talk Voice Studio",
        category: "AI",
        synonyms: ["voice", "microphone", "dictate", "hands free", "speech"],
        shortcut: "⇧⌘V",
        enabled: true,
        run: () => handleToggleVoiceStudio(),
      },
      {
        id: "view.agentMode",
        label: agentMode ? "Disable Computer-Use Agent Mode (Set-of-Mark)" : "Enable Computer-Use Agent Mode (Set-of-Mark)",
        category: "View",
        synonyms: ["agent mode", "set of mark", "som", "computer use", "zero animation", "hud", "bounding boxes"],
        shortcut: "⇧⌘A",
        enabled: true,
        run: () => {
          setAgentMode((v) => {
            announce(!v ? "Enabled Computer-Use Agent Mode (Set-of-Mark & deterministic UI)" : "Disabled Computer-Use Agent Mode");
            return !v;
          });
        },
      },
      {
        id: "ai.depthStudio",
        label: "3D Depth Studio (Optical Bokeh, Atmospheric Fog & 3D Relighting)…",
        category: "Effects",
        synonyms: ["depth", "bokeh", "depth of field", "fog", "relight", "3d lighting", "portrait blur"],
        enabled: !!activeLayer && activeLayer.kind !== "group",
        run: () => setDialogs({ depthStudioOpen: true }),
      },
      {
        id: "ai.liveSketch",
        label: liveSketch?.enabled ? "Disable Live AI Sketch / ControlNet Layer" : "Enable Live AI Sketch / ControlNet Layer",
        category: "AI",
        synonyms: ["sketch", "controlnet", "live ai", "scribble", "draw to image", "mcp"],
        enabled: !!activeLayer && activeLayer.kind !== "group",
        run: () => {
          if (liveSketch?.enabled) {
            setLiveSketch(null);
            announce("Disabled Live AI Sketch Guide");
          } else if (activeLayer) {
            setLiveSketch({
              enabled: true,
              layerId: activeLayer.id,
              prompt: "cinematic studio illustration, detailed lighting",
              autoRefresh: true,
            });
            setTool("brush");
            announce(`Marked "${activeLayer.name}" as Live AI Sketch Guide`);
          }
        },
      },
      {
        id: "view.clearGuides",
        label: "Clear All Canvas Guides",
        category: "View",
        synonyms: ["guides", "clear guides", "remove guides"],
        enabled: !!doc,
        run: () => {
          void runWorkflowEdit("image.guides",{guides:[]}).catch(workflowError);
        },
      },
      {
        id: "fx.brightnessContrast",
        label: "Brightness & Contrast (Live Adjustment)",
        category: "Effects",
        synonyms: ["brightness", "contrast", "tone"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        run: () =>
          activeLayer &&
          void handleStartEffectPreview(activeLayer.id, "gegl:brightness-contrast", "Brightness & Contrast", { brightness: 0.1, contrast: 1.15 }),
      },
      {
        id: "fx.invert",
        label: "Invert Colors (Non-Destructive)",
        category: "Effects",
        synonyms: ["invert", "negative", "flip colors"],
        shortcut: "⌘I",
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        run: () =>
          activeLayer &&
          void handleApplyInstantEffect(activeLayer.id, "gegl:invert-gamma", "Invert Colors", {}),
      },
      {
        id: "fx.desaturate",
        label: "Desaturate / Black & White (Non-Destructive)",
        category: "Effects",
        synonyms: ["desaturate", "black and white", "grayscale", "monochrome", "b&w"],
        shortcut: "⇧⌘U",
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        run: () =>
          activeLayer &&
          void handleApplyInstantEffect(activeLayer.id, "gegl:saturation", "Desaturate", { scale: 0 }),
      },
      {
        id: "fx.highPass",
        label: "High Pass Filter (Retouching / Sharpen)",
        category: "Effects",
        synonyms: ["high pass", "frequency separation", "detail", "sharpen"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        run: () =>
          activeLayer &&
          void handleStartEffectPreview(activeLayer.id, "gegl:high-pass", "High Pass", { stdDev: 4, contrast: 1.2 }),
      },
      {
        id: "fx.motionBlur",
        label: "Motion Blur (Directional Linear)",
        category: "Effects",
        synonyms: ["motion blur", "speed blur", "directional"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        run: () =>
          activeLayer &&
          void handleStartEffectPreview(activeLayer.id, "gegl:motion-blur-linear", "Motion Blur", { length: 16, angle: 0 }),
      },
      {
        id: "fx.filmGrain",
        label: "Film Grain / Add RGB Noise",
        category: "Effects",
        synonyms: ["noise", "grain", "film grain", "texture"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        run: () =>
          activeLayer &&
          void handleStartEffectPreview(activeLayer.id, "gegl:noise-rgb", "Film Grain", { red: 0.08, green: 0.08, blue: 0.08, alpha: 0 }),
      },
      {
        id: "fx.denoise",
        label: "Denoise / Median Blur",
        category: "Effects",
        synonyms: ["denoise", "median", "smooth", "noise reduction"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        run: () =>
          activeLayer &&
          void handleStartEffectPreview(activeLayer.id, "gegl:median-blur", "Denoise", { radius: 2, percentile: 50 }),
      },
      {
        id: "fx.pixelate",
        label: "Pixelate / Mosaic",
        category: "Effects",
        synonyms: ["pixelate", "mosaic", "censor", "8bit"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        run: () =>
          activeLayer &&
          void handleStartEffectPreview(activeLayer.id, "gegl:pixelize", "Pixelate", { sizeX: 12, sizeY: 12 }),
      },
      {
        id: "fx.posterize",
        label: "Posterize",
        category: "Effects",
        synonyms: ["posterize", "levels", "flat colors"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        run: () =>
          activeLayer &&
          void handleStartEffectPreview(activeLayer.id, "gimp:posterize", "Posterize", { levels: 6 }),
      },
      {
        id: "fx.threshold",
        label: "Threshold (High-Contrast Black & White)",
        category: "Effects",
        synonyms: ["threshold", "stencil", "ink", "b&w"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        run: () =>
          activeLayer &&
          void handleStartEffectPreview(activeLayer.id, "gimp:threshold", "Threshold", { low: 0.5, high: 1.0 }),
      },
      {
        id: "tool.clone",
        label: "Clone Tool (Alt+click sets source)",
        category: "Tools",
        synonyms: ["stamp", "clone stamp", "repair"],
        shortcut: "S",
        enabled: true,
        run: () => setTool("clone"),
      },
      {
        id: "tool.heal",
        label: "Healing Brush Tool (Alt+click sets source)",
        category: "Tools",
        synonyms: ["healing", "retouch", "spot"],
        shortcut: "J",
        enabled: true,
        run: () => setTool("heal"),
      },
      {
        id: "tool.pen",
        label: "Pen / Vector Path Tool",
        category: "Tools",
        synonyms: ["bezier", "vector", "path"],
        shortcut: "N",
        enabled: true,
        run: () => setTool("pen"),
      },
      {
        id: "fx.curves",
        label: "Preview Live Curves Adjustment (16-bit Spline)",
        category: "Effects",
        synonyms: ["gimp:curves", "tone curve", "contrast", "histogram", "w2"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        disabledReason: blurPreview
          ? "Live effect preview already active"
          : "Select a raster layer",
        run: () => {
          if (activeLayer && activeLayer.kind === "layer") {
            void handleRefreshHistogram();
            void handleStartEffectPreview(activeLayer.id, "gimp:curves", "Curves", {
              channel: "value",
              points: [
                [0, 0],
                [0.5, 0.58],
                [1, 1],
              ],
            });
          }
        },
      },
      {
        id: "view.inspectCycle",
        label: "Cycle Inspect Edges Backdrop (Checker / White / Black / Garment)",
        category: "View",
        synonyms: ["inspect edges", "backdrop", "transparency", "white", "black"],
        enabled: !!doc,
        disabledReason: "Open a document first",
        run: () =>
          setBackdrop((b) =>
            b === "checker"
              ? "white"
              : b === "white"
              ? "black"
              : b === "black"
              ? "garment"
              : "checker"
          ),
      },
      {
        id: "edit.undo",
        label: doc?.history.undoLabel ? `Undo ${doc.history.undoLabel}` : "Undo",
        category: "Edit",
        synonyms: ["revert", "back"],
        shortcut: "⌘Z",
        enabled: !!doc?.history.canUndo,
        disabledReason: "Nothing to undo",
        run: () => void handleUndo(),
      },
      {
        id: "edit.redo",
        label: doc?.history.redoLabel ? `Redo ${doc.history.redoLabel}` : "Redo",
        category: "Edit",
        synonyms: ["forward"],
        shortcut: "⇧⌘Z",
        enabled: !!doc?.history.canRedo,
        disabledReason: "Nothing to redo",
        run: () => void handleRedo(),
      },
      {
        id: "tool.move",
        label: "Move Tool",
        category: "Tools",
        synonyms: ["translate", "nudge", "offset"],
        shortcut: "V",
        enabled: true,
        run: () => setTool("move"),
      },
      {
        id: "tool.brush",
        label: "Paintbrush Tool",
        category: "Tools",
        synonyms: ["draw", "paint", "stroke"],
        shortcut: "B",
        enabled: true,
        run: () => setTool("brush"),
      },
      {
        id: "tool.hand",
        label: "Hand (Pan) Tool",
        category: "Tools",
        synonyms: ["scroll", "pan", "navigate"],
        shortcut: "H",
        enabled: true,
        run: () => setTool("hand"),
      },
      {
        id: "tool.zoom",
        label: "Zoom Tool",
        category: "Tools",
        synonyms: ["magnify", "scale"],
        shortcut: "Z",
        enabled: true,
        run: () => setTool("zoom"),
      },
      {
        id: "layer.new",
        label: "New Layer",
        category: "Layer",
        synonyms: ["add layer", "create layer"],
        shortcut: "⇧⌘N",
        enabled: !!doc,
        disabledReason: "Open a document first",
        run: () => void handleCreateLayer("layer"),
      },
      {
        id: "layer.group",
        label:
          selectedIds.length >= 2
            ? `Group ${selectedIds.length} Selected Layers`
            : "New Layer Group",
        category: "Layer",
        synonyms: ["folder", "add group", "group layers"],
        shortcut: "⌘G",
        enabled: !!doc,
        disabledReason: "Open a document first",
        run: () => void handleGroupSelected(),
      },
      {
        id: "layer.duplicate",
        label: "Duplicate Active Layer",
        category: "Layer",
        synonyms: ["copy layer", "clone"],
        shortcut: "⌘J",
        enabled: !!activeLayer,
        disabledReason: "Select a layer first",
        run: () => {
          if (activeLayer) void handleDuplicateLayer(activeLayer.id);
        },
      },
      {
        id: "layer.delete",
        label: "Delete Active Layer",
        category: "Layer",
        synonyms: ["remove layer"],
        enabled: !!activeLayer,
        disabledReason: "Select a layer first",
        run: () => {
          if (activeLayer) void handleDeleteLayer(activeLayer.id);
        },
      },
      {
        id: "mask.addWhite",
        label: "Add Layer Mask (White · Reveal All)",
        category: "Mask",
        synonyms: ["new mask", "alpha", "reveal"],
        enabled: !!activeLayer && !activeLayer.hasMask,
        disabledReason: activeLayer?.hasMask
          ? "Layer already has a mask"
          : "Select a layer first",
        run: () => void handleAddMask("white"),
      },
      {
        id: "mask.addBlack",
        label: "Add Layer Mask (Black · Hide All)",
        category: "Mask",
        synonyms: ["conceal", "hide mask"],
        enabled: !!activeLayer && !activeLayer.hasMask,
        disabledReason: activeLayer?.hasMask
          ? "Layer already has a mask"
          : "Select a layer first",
        run: () => void handleAddMask("black"),
      },
      {
        id: "mask.show",
        label: activeLayer?.showMask
          ? "Exit Mask Isolation"
          : "Inspect Mask Only",
        category: "Mask",
        synonyms: ["show mask", "alt click mask", "view mask"],
        enabled: !!activeLayer?.hasMask,
        disabledReason: "Active layer has no mask",
        run: () => {
          if (activeLayer?.hasMask) {
            void handleToggleShowMask(activeLayer.id, !activeLayer.showMask);
          }
        },
      },
      {
        id: "fx.blur",
        label: "Preview Live Gaussian Blur",
        category: "Effects",
        synonyms: ["gegl:gaussian-blur", "soften", "filter"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        disabledReason: blurPreview
          ? "Live effect preview already active"
          : "Select a raster layer",
        run: () => {
          if (activeLayer && activeLayer.kind === "layer") {
            void handleStartEffectPreview(
              activeLayer.id,
              "gegl:gaussian-blur",
              "Gaussian Blur",
              { stdDevX: 4.5, stdDevY: 4.5 }
            );
          }
        },
      },
      {
        id: "fx.exposure",
        label: "Preview Live Exposure Adjustment",
        category: "Effects",
        synonyms: ["gegl:exposure", "brightness", "ev", "stops"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        disabledReason: blurPreview
          ? "Live effect preview already active"
          : "Select a raster layer",
        run: () => {
          if (activeLayer && activeLayer.kind === "layer") {
            void handleStartEffectPreview(
              activeLayer.id,
              "gegl:exposure",
              "Exposure",
              { exposure: 0.4, blackLevel: 0.0 }
            );
          }
        },
      },
      {
        id: "fx.levels",
        label: "Preview Live Levels Adjustment",
        category: "Effects",
        synonyms: ["gimp:levels", "contrast", "shadows", "highlights"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        disabledReason: blurPreview
          ? "Live effect preview already active"
          : "Select a raster layer",
        run: () => {
          if (activeLayer && activeLayer.kind === "layer") {
            void handleStartEffectPreview(
              activeLayer.id,
              "gimp:levels",
              "Levels",
              { inLow: 0.05, inHigh: 0.95, outLow: 0.0, outHigh: 1.0 }
            );
          }
        },
      },
      {
        id: "fx.unsharp",
        label: "Preview Live Sharpen (Unsharp Mask)",
        category: "Effects",
        synonyms: ["gegl:unsharp-mask", "unsharp", "sharpen", "crisp"],
        enabled: !!activeLayer && activeLayer.kind === "layer" && !blurPreview,
        disabledReason: blurPreview
          ? "Live effect preview already active"
          : "Select a raster layer",
        run: () => {
          if (activeLayer && activeLayer.kind === "layer") {
            void handleStartEffectPreview(
              activeLayer.id,
              "gegl:unsharp-mask",
              "Sharpen (Unsharp Mask)",
              { stdDev: 3.0, scale: 0.8, threshold: 0.0 }
            );
          }
        },
      },
      {
        id: "ai.inline",
        label: "Generate or Edit Inline on Canvas…",
        category: "AI · MCP",
        shortcut: "⌘/",
        synonyms: [
          "generative fill",
          "inline ai",
          "generate",
          "inpaint",
          "edit canvas",
          "prompt",
          "scenario",
          "magnific",
          "hedra",
          "higgsfield",
        ],
        enabled: !!doc,
        disabledReason: "Open or create a canvas first",
        run: () => {
          setInlineAiScope(doc?.selection && !doc.selection.empty ? "selection" : "canvas");
          setInlineAiOpen(true);
        },
      },
      {
        id: "mcp.studio",
        label: "Open AI & MCP Studio (Hedra, Magnific, Higgsfield, Any MCP)…",
        category: "AI · MCP",
        synonyms: [
          "ai",
          "mcp",
          "hedra",
          "magnific",
          "freepik",
          "higgsfield",
          "scenario",
          "fal",
          "replicate",
          "upscale",
          "generate",
          "inpaint",
          "relight",
          "flux",
        ],
        enabled: true,
        run: () => {
          setMcpInitialTarget(null);
          setDialogs({ mcpOpen: true });
        },
      },
      ...mcpServers.flatMap((srv) =>
        srv.cachedTools.map((toolSpec) => ({
          id: `mcp.tool.${srv.id}.${toolSpec.name}`,
          label: `${srv.name}: ${toolSpec.title || toolSpec.name}`,
          category: "AI · MCP",
          hint: toolSpec.description || `Run ${toolSpec.name} via ${srv.name}`,
          synonyms: [
            "ai",
            "mcp",
            srv.name.toLowerCase(),
            srv.providerHint ?? "",
            toolSpec.name.toLowerCase(),
            ...(toolSpec.description
              ? toolSpec.description.toLowerCase().split(/\s+/).slice(0, 12)
              : []),
          ].filter(Boolean),
          enabled: true,
          run: () => {
            setMcpInitialTarget({ serverId: srv.id, toolName: toolSpec.name });
            setDialogs({ mcpOpen: true });
          },
        }))
      ),
      {
        id: "view.fit",
        label: "Zoom to Fit Window",
        category: "View",
        synonyms: ["fit canvas", "reset zoom"],
        shortcut: "⌘0",
        enabled: !!doc,
        disabledReason: "Open a document first",
        run: () => controllerRef.current?.fitToViewport(),
      },
      {
        id: "view.actual",
        label: "Actual Pixels (100%)",
        category: "View",
        synonyms: ["1:1", "native scale"],
        shortcut: "⌘1",
        enabled: !!doc,
        disabledReason: "Open a document first",
        run: () => controllerRef.current?.setActualPixels(),
      },
      {
        id: "view.focus",
        label: focusMode ? "Exit Focus Mode (Show Docks)" : "Enter Focus Mode (Hide Docks)",
        category: "View",
        synonyms: ["zen", "hide panels", "fullscreen"],
        enabled: true,
        run: () => setFocusMode((v) => !v),
      },
      {
        id: "theme.dark",
        label: "Theme: Dark (Default)",
        category: "Window",
        synonyms: ["dark mode", "appearance"],
        enabled: prefs.theme !== "dark",
        disabledReason: "Already Dark",
        run: () => updatePrefs((p) => ({ ...p, theme: "dark" })),
      },
      {
        id: "theme.light",
        label: "Theme: Light",
        category: "Window",
        synonyms: ["light mode", "appearance"],
        enabled: prefs.theme !== "light",
        disabledReason: "Already Light",
        run: () => updatePrefs((p) => ({ ...p, theme: "light" })),
      },
      {
        id: "theme.system",
        label: "Theme: Follow System",
        category: "Window",
        synonyms: ["auto theme", "os theme"],
        enabled: prefs.theme !== "system",
        disabledReason: "Already System",
        run: () => updatePrefs((p) => ({ ...p, theme: "system" })),
      },
      {
        id: "view.metrics",
        label: showTelemetry ? "Hide Engine Telemetry" : "Show Engine Telemetry",
        category: "Diagnostics",
        synonyms: ["benchmark", "fps", "ipc", "worker"],
        enabled: true,
        run: () => setShowTelemetry((v) => !v),
      },
      {
        id: "engine.restart",
        label: "Restart Native GIMP Worker",
        category: "Diagnostics",
        synonyms: ["recover", "reset worker"],
        enabled: !busyCmd,
        run: () => void handleRestartWorker(),
      },
    ],
    [
      controllerRef,
      setAgentHubTab,
      setAgentMode,
      setAssistJobs,
      setBackdrop,
      setChannelsStudioOpen,
      setClippingOverlay,
      setColorStudioOpen,
      setFocusMode,
      setGamutWarning,
      setHdrHudOpen,
      setHistogramOpen,
      setInlineAiOpen,
      setInlineAiScope,
      setKeyboardHelpOpen,
      setLayerStylesTargetId,
      setLiveSketch,
      setLutRangeOpen,
      setManualOpen,
      setMcpInitialTarget,
      setMixerFlow,
      setProceduralStudioOpen,
      setRadialPalettePos,
      setShowRulers,
      setShowTelemetry,
      setSymmetryMode,
      setTool,
      setViewMirroredX,
      setViewRotationDeg,
      setWrapAroundMode,
      workday,
      handleCheckForUpdates,
      aboutOpen,
      activeLayer,
      openBrushLibrary,
      importBrushPack,
      assistConfig.enabled,
      blurPreview,
      busyCmd,
      doc,
      focusMode,
      handleAddAlphaChannel,
      handleAddMask,
      handleAlignCenter,
      handleBrowseOpen,
      handleConvertMode,
      handleCopyPixels,
      handleCreateLayer,
      handleDeleteLayer,
      handleDuplicateLayer,
      handleGroupSelected,
      handleMaskBackground,
      handlePlaceLinked,
      handleRedo,
      handleRefreshHistogram,
      handleRestartWorker,
      handleSaveCopy,
      handleSaveProject,
      handleSelectAction,
      handleStartEffectPreview,
      handleToggleShowMask,
      handleToggleSplitCompare,
      handleUndo,
      mcpServers,
      prefs.showLayerBoundary,
      toggleLayerBoundary,
      prefs.theme,
      selectedIds.length,
      showTelemetry,
      splitCompareActive,
      updatePrefs,
    ]
  );

  const [overrides,assign]=useState(readKeyBindings);
  const previousKeys=useRef<KeyBindings>({});
  const defaults=[...paletteCommands,...workflowCommands];
  const shortcutCommands=defaults.map(c=>c.id in overrides?{...c,shortcut:overrides[c.id]}:c);
  const change=(next:KeyBindings)=>{
    assign(next);
    try{localStorage.setItem(keyBindingsStorage,JSON.stringify(next))}
    catch{setBanner({severity:"warning",message:"Shortcut changes apply to this session only."})}
  };
  useEffect(()=>{
    if(!Object.keys(overrides).length && !Object.keys(previousKeys.current).length)return;
    previousKeys.current=overrides;
    void invoke("refresh_shortcut_menu",{overrides}).catch(()=>setBanner({
      severity:"warning",message:"Could not refresh native shortcuts. Restart to retry."
    }));
  },[overrides,setBanner]);
  const shortcutEditor={defaults,overrides,change};
  const remapped=shortcutOverrides(defaults,overrides);
  const shortcutRef = useRef({commands: shortcutCommands, quickKeys, remapped});
  shortcutRef.current = {commands: shortcutCommands, quickKeys, remapped};

  return {
    everyday,utility, setUtility, shortcutEditor, shortcutRef, runWorkflowCommand, openWorkflow, hasSelection, sourceId, chooseSnapshot, snapshots,
    showSnapshots, refineHair, destinations, runWorkflowEdit, workflowError, openSmartContents,
    smartAction, startFill, canRetouch, manageSnapshot, activateGuidedTool, duplicateDocument,
    adjustmentTypes, shortcutCommands, toolProps, isIndexed, createFill, initialFill, workflowAction,
    closeWorkflow, previewWeb, paletteColors, retargetLayer, applyWorkflow,
  };
}
