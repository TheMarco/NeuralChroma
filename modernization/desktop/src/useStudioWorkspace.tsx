import { useToolSettings } from "./useToolSettings";
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { closedDialogs, updateDialogs } from "./studioDialogs";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  AbrBrushTip,
  ActiveTarget,
  ActiveWorkerRequestInfo,
  AlignMode,
  AssistConfig,
  AssistJob,
  ColorSampleResult,
  DEFAULT_PREFS,
  DefaultFixtures,
  DirtyRect,
  DocumentSnapshot,
  EMPTY_TELEMETRY,
  Envelope,
  ExportRecipe,
  ExternalImportResult,
  FilterNode,
  FilterProperties,
  HistogramResult,
  HistoryTimeline as HistoryTimelineData,
  ImportedXmpPreset,
  LayerNode,
  LayerShapeInfo,
  LayerStylesConfig,
  McpCanvasBinding,
  McpOutputAsset,
  McpRunJob,
  McpServerConfig,
  PaintCoord,
  PlatformCapabilities,
  RecordedSkillStep,
  RecoveryEntry,
  SafeModeStatus,
  ShapeKind,
  SupportedFilterOp,
  TelemetryStats,
  WorkerStatus,
  WorkspacePrefs,
  WorkspacePreset,
  agentSetActiveDoc,
  captureMacosLayeredWindows,
  checkForUpdates,
  clipboardImageSize,
  clipboardReadPng,
  clipboardReleasePng,
  clipboardTempPngPath,
  clipboardWritePng,
  discardRecovery,
  settleDiscardedDocument,
  docCommand,
  exportArtboardsBatch,
  exportExternalFormat,
  findLayerById,
  findLayerLocation,
  fitMcpCandidate,
  fitMcpCandidateInfo,
  flattenLayers,
  getAssistConfig,
  getDefaultFixtures,
  getSafeModeStatus,
  getWorkerActiveRequest,
  getWorkerStatus,
  getWorkspacePrefs,
  importAbrBrushes,
  cleanupExternalImportFiles,
  importExternalImage,
  layerCommitRgbaBytes,
  listAssistJobs,
  listExportRecipes,
  listMcpJobs,
  runMcpTool,
  listMcpServers,
  setSkillRecorderHook,
  listRecoverable,
  localContentAwareFill,
  localExplodeToLayers,
  localGenerativeExpand,
  localMatchColor,
  localOcrDerasterizeText,
  localPortraitRetouch,
  localRefineMask,
  localVisionAction,
  localVisionResolveConflict,
  VisionStaleConflict,
  markStartupHealthy,
  pickDefaultLayer,
  preparePrintPng,
  restartWorker,
  confirmAppExit,
  saveRecoveryCheckpoint,
  saveWorkspacePrefs,
  setDirtyDocsCount,
} from "./protocol";
import {
  BlendPreviewQueue,
  SessionCheckpoints,
  type CompactState,
  type OpenResponse,
  openedSnapshot,
  mergeCompactState,
  assistMatchesDocument,
  boundDocument,
  requireWorkerSession,
  isInternalStagingPath,
  sourceExportFormat,
  outputPathKey,
  makeRecoveryKey,
  placementAttributes,
  type PlacementResult,
  rasterPlacementSummary,
  finishRasterImport,
  rasterImportWarning,
  nextBannerOnTabSwitch,
  type ImportWarning,
  imageOpenRoute,
  openMultiplePaths,
  openPsdLayers,
  stagedImportFiles,
  PendingTextUpdates,
  checkpointKey,
  latestDocument,
  needsSave,
  placementSummary,
  type HistoryAction,
  runHistoryCommand,
  runOpacityCommand,
  runLiveFilterCommand,
  textHistoryAction,
  type VoiceTarget,
  voiceResultHandler,
  placePsdLayer,
  ownedCheckpoint,
  restartDecision,
  restartSource,
  suggestedXcfPath,
} from "./utils/documentEdits";
import { resolveLocale } from "./i18n";
import { computeUnmaskedPlacement } from "./utils/aiPlacement";
import { buildStrokeReplicas } from "./canvas/strokeReplicas";
import {
  ActiveTool,
  ArtboardFrame,
  CanvasLayerBox,
  InspectionBackdrop,
  SelectionMode,
  TileCanvasController,
  ViewportState,
} from "./canvas/TileCanvasController";
import { readSelectionGuide, type GuidedTool, type SelectionGuide } from "./canvas/selectionGuide";
import {
  computeDirtyInvalidationPlan,
  formatCommittedRenameAnnouncement,
  shouldAcceptSnapshot,
} from "./utils/snapshotOrdering";
import { LayerContextMenuState } from "./components/LayerContextMenu";
import { ScaleInterpolation } from "./components/ImageSizeDialog";
import { ColorModeOption, PrecisionOption, ProfilePreset, RenderingIntent } from "./components/ColorProfileDialog";
import { type SelectionOperation } from "./components/SelectionOptionsDialog";
import { reflowType } from "./utils/inlineType";
import { type WorkflowAction } from "./components/WorkflowDialog";
import { type IndexedOptions } from "./components/IndexedColorDialog";
import { type SelectionChannelsMode } from "./components/SelectionChannelsDialog";
import { LutPresetId, RangeMaskMode } from "./components/LutAndRangePopover";
import { BrushPresetSlot } from "./components/RadialPaletteHud";
import {
  loadBrushLibrary,
  makeBrushPack,
  paintPreset,
  updateBrushLibrary,
  type LibraryBrush,
} from "./utils/brushLibrary";
import { getActiveBrandStylePrompt } from "./components/BrandKitDialog";
import { useSoftwareUpdates } from "./useSoftwareUpdates";
import { BugReportCategory, recordAppDiagnosticError } from "./utils/bugReport";
import { CopilotStep, OfflinePlanRunResult, planNaturalLanguageEdits } from "./components/AiCopilotDialog";
import { AgentHubTab } from "./components/AgentHubDialog";
import { VisualVariantSpec } from "./components/VariantContactSheetDialog";
import { TextUpdatePayload } from "./components/TextInspector";
import { invoke } from "@tauri-apps/api/core";
import { type FillConfig } from "./components/FillLayerDialog";
import { ExportRequest } from "./components/ExportDialog";
import { InlineAiLiveProgress } from "./components/InlineAiBar";
import {
  AiLayerRecipe,
  AiLayerSourceBinding,
  AiLayerVariation,
  estimateToolCost,
  extractUnifiedParams,
  getAiLayerIdsForDocument,
  getAiLayerRecipe,
  parseAiRecipeFromParasite,
  recordSessionSpend,
  saveAiLayerRecipe,
} from "./utils/mcpIntelligence";
import { InlineAiScope } from "./utils/inlineMcp";
import type { StudioCommitMeta } from "./utils/studioPixelPipeline";
import { readQuickKeys } from "./utils/quickKeys";
import { releaseVersion, workdayVersion } from "./appVersion";
import { UnstuckNotice } from "./components/CanvasUnstuckBanner";
import { CanvasContextMenuState } from "./components/CanvasContextMenu";
import { ExportRecord } from "./components/CloseDocumentDialog";
import { PanelVisibility } from "./components/WorkspacePopover";
import { CreateDocumentRequest } from "./components/NewDocumentDialog";
import { OpenTab, EffectPreviewState, ActionBanner, OpacityGestureState, MaskEditor, pruneSelectedDescendants, BROWSER_PREVIEW_MCP_SERVERS, isInternalRecoveryPath, dirtySmartContents, exportRecordKey, recipeDocumentId } from "./studioDocuments";

export type StudioWorkspace = ReturnType<typeof useStudioWorkspace>;

export function useStudioWorkspace() {
  const [prefs, setPrefs] = useState<WorkspacePrefs>(DEFAULT_PREFS);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [worker, setWorker] = useState<WorkerStatus | null>(null);
  const [fixtures, setFixtures] = useState<DefaultFixtures | null>(null);
  const [tabs, renderTabs] = useState<OpenTab[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const tabsRef = useRef(tabs);
  const activeDocIdRef = useRef(activeDocId);
  activeDocIdRef.current = activeDocId;
  const latestSnapshotByDocRef = useRef<Map<string, DocumentSnapshot>>(new Map());
  const checkpointsRef = useRef(new SessionCheckpoints());
  // Publish every tab transition synchronously. IPC can deliver another event
  // before React renders, including between opening a tab and its first edit.
  const setTabs = useCallback((update: React.SetStateAction<OpenTab[]>) => {
    const next = typeof update === "function" ? update(tabsRef.current) : update;
    tabsRef.current = next.map((tab) => checkpointsRef.current.protect(tab));
    renderTabs(tabsRef.current);
  }, []);
  useEffect(() => {
    const openIds = new Set(tabs.map((t) => t.snapshot.document));
    for (const id of latestSnapshotByDocRef.current.keys()) {
      if (!openIds.has(id)) {
        latestSnapshotByDocRef.current.delete(id);
      }
    }
  }, [tabs]);

  const toolSettings = useToolSettings();
  const {
    sampling, chosenTool, setTool, moveTargetMode, shapeConfig, garmentHex,
    edgeSize, edgeRadius, wandThreshold, wandSampleMerged, sampleScope, setSampledColor, cropRect,
    setCropRect, cropDeletePixels, cloneSource, setCloneSource, cloneAligned,
    dodgeRange, dodgeExposure, mixerLoad, rgbChannel, setRgbChannel, mixerFlow, smudgeRate,
    draftPathPoints, setDraftPathPoints, bucketTolerance, bucketSampleMerged, gradientShape,
    gradientMode, gradientReverse, brushOpacity, setBrushOpacity, symmetryMode, wrapAroundMode,
    activeBrushPresetId, setActiveBrushPresetId, brushSize, setBrushSize, brushHardness,
    setBrushHardness, pressureToOpacity, setPressureToOpacity, brushColor, setBrushColor,
    secondaryColor, setSecondaryColor,
  } = toolSettings;
  const [channelsDialog, setChannelsDialog] = useState<{ key: string; mode: SelectionChannelsMode } | null>(null);
  const [availableFonts, setAvailableFonts] = useState<string[]>([]);
  const [unstuckNotice, setUnstuckNotice] = useState<UnstuckNotice | null>(null);
  const [contextMenu, setContextMenu] = useState<CanvasContextMenuState | null>(null);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [panelVisibility, setPanelVisibility] = useState<PanelVisibility>({
    toolDock: true,
    inspector: true,
    toolHud: true,
    zoomPill: true,
  });
  const [exportRecords, setExportRecords] = useState<Record<string, ExportRecord>>({});
  const [pendingCloseKey, setPendingCloseKey] = useState<string | null>(null);
  const [hoveredTool, setHoveredTool] = useState<{ tool: ActiveTool; topPx: number } | null>(null);
  const [backdrop, setBackdrop] = useState<InspectionBackdrop>("checker");
  const [guideStatus, setGuideStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const guideRef = useRef<Promise<SelectionGuide | null> | null>(null);
  const guidedSelectRef = useRef<(tool: GuidedTool, points: {x: number; y: number}[], mode: SelectionMode) => void>(() => {});
  const [reducedGlass, setReducedGlass] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("neuralchroma:reducedGlass") === "1";
    } catch {
      return false;
    }
  });
  const lastCursorClientRef = useRef<{ x: number; y: number }>({ x: 640, y: 420 });
  const spaceHeldRef = useRef(false);
  const tempZoomUsedRef = useRef(false);
  const workspaceTriggerRef = useRef<HTMLButtonElement | null>(null);
  const colorTriggerRef = useRef<HTMLButtonElement | null>(null);
  const adjMenuRef = useRef<HTMLDivElement | null>(null);
  const adjTriggerRef = useRef<HTMLButtonElement | null>(null);
  const opacityDigitBufRef = useRef<{ digit: string; ts: number } | null>(null);
  const quickOpacityInFlightRef = useRef(false);
  const [bottomTab, setBottomTab] = useState<"layers" | "paths" | "history" | "comps">("layers");
  const [historyTimeline, setHistoryTimeline] = useState<HistoryTimelineData>({
    undo: [],
    redo: [],
  });
  const [splitCompareActive, setSplitCompareActive] = useState(false);
  const [inlineTextEditId, setInlineTextEditId] = useState<string | null>(null);
  const [histogram, setHistogram] = useState<HistogramResult | null>(null);
  const [recipes, setRecipes] = useState<ExportRecipe[]>([]);
  const [{
    recipesOpen, assistOpen, mcpOpen, imageSizeOpen,
    colorProfileOpen, selectMaskOpen, liquifyOpen, meshWarpOpen,
    brushLibraryOpen, artboardsOpen, depthStudioOpen, developStudioOpen,
    adobeAssetsOpen, portraitRetouchOpen, textWarpOpen, aiBatchOpen,
    relightOpen, autoPolishOpen, nodeGraphOpen, vectorPathfinderOpen,
    smartMockupOpen, brandKitOpen, animationOpen, photoMergeOpen,
    tetherOpen, creativeFxOpen, copilotOpen, agentHubOpen,
    variantSheetOpen, automationOpen, diagnosticsOpen, aboutOpen,
    newDocOpen, exportOpen, canvasSizeOpen, compatOpen,
  }, setDialogs] = useReducer(updateDialogs, closedDialogs);
  const [assistConfig, setAssistConfig] = useState<AssistConfig>({
    enabled: false,
    endpointUrl: "http://127.0.0.1:8188",
    workflowTemplate: "comfyui-inpaint-v1",
    maxOutputCount: 2,
    timeoutSeconds: 60,
    maxBytes: 16 * 1024 * 1024,
  });
  const [assistJobs, setAssistJobs] = useState<AssistJob[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([]);
  const [mcpInitialTarget, setMcpInitialTarget] = useState<{
    serverId: string;
    toolName?: string;
  } | null>(null);
  const [inlineAiOpen, setInlineAiOpen] = useState(false);
  const [inlineAiScope, setInlineAiScope] = useState<InlineAiScope | null>(null);
  const [inlineAiProgress, setInlineAiProgress] = useState<InlineAiLiveProgress | null>(null);
  const [studioTool,setStudioTool] = useState("");
  const closeStudio = () => setStudioTool("");
  const [fillDialog, setFillDialog] = useState<{key: string; layerId?: string; initial: FillConfig; revision: number} | null>(null);
  const [channelBlend, setChannelBlend] = useState<{key: string; mode: "apply" | "calculate"} | null>(null);
  const [workflow, setWorkflow] = useState<{ key: string; action: WorkflowAction | SelectionOperation | "web" | "table" | "contentScale" } | null>(null);
  const [copiedStyle, setCopiedStyle] = useState<LayerStylesConfig | null>(null);
  const [lastFilter, setLastFilter] = useState<Pick<EffectPreviewState, "name" | "operation" | "properties"> | null>(null);
  const [lastExport, setLastExport] = useState<ExportRequest | null>(null);
  const [indexedTarget, setIndexedTarget] = useState<string | null>(null);
  const printRequestRef = useRef(0);
  const [printBlobUrl, setPrintBlobUrl] = useState<string | null>(null);
  const [layerContextMenu, setLayerContextMenu] = useState<LayerContextMenuState | null>(null);
  const [layerRenameReq, setLayerRenameReq] = useState<{ layerId: string; seq: number } | null>(null);
  const [altHeld, setAltHeld] = useState(false);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [showRulers, setShowRulers] = useState(false);
  const [histogramOpen, setHistogramOpen] = useState(false);
  const [clippingOverlay, setClippingOverlay] = useState(false);
  const [layerStylesTargetId, setLayerStylesTargetId] = useState<string | null>(null);
  const [lutRangeOpen, setLutRangeOpen] = useState<false | "lut" | "range">(false);
  const [adjMenuOpen, setAdjMenuOpen] = useState(false);
  const [colorStudioOpen, setColorStudioOpen] = useState<false | "presets" | "wheels" | "enhance">(false);
  const [viewRotationDeg, setViewRotationDeg] = useState(0);
  const [viewMirroredX, setViewMirroredX] = useState(false);
  const [radialPalettePos, setRadialPalettePos] = useState<{ x: number; y: number } | null>(null);
  const [abrTips, setAbrTips] = useState<LibraryBrush[]>([]);
  const [brushLibraryBusy, setBrushLibraryBusy] = useState(false);
  const [brushLibraryNotice, setBrushLibraryNotice] = useState("");
  const lastStrokeArgsRef = useRef<Record<string, unknown> | null>(null);
  const [artboardsByDoc, setArtboardsByDoc] = useState<Record<string, ArtboardFrame[]>>({});
  const [platformCaps, setPlatformCaps] = useState<PlatformCapabilities | null>(null);
  const [pendingXmpPreset, setPendingXmpPreset] = useState<ImportedXmpPreset | null>(null);
  const [bugReportOpen, setBugReportOpen] = useState(false);
  const [bugReportSeed, setBugReportSeed] = useState<{
    category?: BugReportCategory;
    title?: string;
    summary?: string;
  }>({});

  const openBugReport = useCallback(
    (seed?: { category?: BugReportCategory; title?: string; summary?: string }) => {
      setBugReportSeed(seed ?? {});
      setBugReportOpen(true);
    },
    []
  );

  // Capture runtime errors & error banners into the sanitized in-memory diagnostic ring buffer
  useEffect(() => {
    const onWinErr = (ev: ErrorEvent) => {
      recordAppDiagnosticError("runtime", ev.message || "Unhandled UI error");
    };
    const onRej = (ev: PromiseRejectionEvent) => {
      const reason = ev.reason instanceof Error ? ev.reason.message : String(ev.reason ?? "Promise rejected");
      recordAppDiagnosticError("promise", reason);
    };
    window.addEventListener("error", onWinErr);
    window.addEventListener("unhandledrejection", onRej);
    return () => {
      window.removeEventListener("error", onWinErr);
      window.removeEventListener("unhandledrejection", onRej);
    };
  }, []);

  const [channelsStudioOpen, setChannelsStudioOpen] = useState<false | "channels" | "blendif">(false);
  const [proceduralStudioOpen, setProceduralStudioOpen] = useState<false | "mesh" | "halftone">(false);
  const [brandStyleLockPrompt, setBrandStyleLockPrompt] = useState<string | null>(() =>
    getActiveBrandStylePrompt()
  );
  const creativePipelineRef = useRef<symbol | null>(null);
  const [hdrExposureEv, setHdrExposureEv] = useState(0);
  const [hdrHudOpen, setHdrHudOpen] = useState(false);
  const [hdrHudDismissed, setHdrHudDismissed] = useState(false);
  const [gamutWarning, setGamutWarning] = useState(false);
  const [pendingDropPaths, setPendingDropPaths] = useState<string[] | null>(null);
  const [agentMode, setAgentMode] = useState(false);
  const [agentHubTab, setAgentHubTab] = useState<AgentHubTab>("mcp");
  const [isRecordingSkill, setIsRecordingSkill] = useState(false);
  const [recordedSteps, setRecordedSteps] = useState<RecordedSkillStep[]>([]);
  const [voiceListening, setVoiceListening] = useState(false);
  const [voiceTranscript, setVoiceTranscript] = useState<string | null>(null);
  const voiceRecRef = useRef<{ stop?: () => void } | null>(null);
  const [liveSketch, setLiveSketch] = useState<{
    enabled: boolean;
    layerId: string;
    prompt: string;
    autoRefresh: boolean;
  } | null>(null);
  const liveSketchRef = useRef<{
    enabled: boolean;
    layerId: string;
    prompt: string;
    autoRefresh: boolean;
  } | null>(null);
  liveSketchRef.current = liveSketch;
  const soloRestoreRef = useRef<{ layerId: string; prevVis: Record<string, boolean> } | null>(null);
  const lastClipboardRef = useRef<{
    path: string; x: number; y: number; width: number; height: number; source: string; localOnly: boolean;
  } | null>(null);
  // A quick Paste after Cut must wait for the write and the cut snapshot.
  const clipboardQueue = useRef(Promise.resolve());
  const runClipboardTask = useCallback((task: () => Promise<void>) => {
    const result = clipboardQueue.current.then(task);
    clipboardQueue.current = result.catch(() => {});
    return result;
  }, []);
  const readClipboardSize = useCallback(async () => {
    // Match the next Paste, including a cut whose system clipboard write failed.
    await clipboardQueue.current;
    const saved = lastClipboardRef.current;
    if (saved?.localOnly) return { width: saved.width, height: saved.height };
    return clipboardImageSize();
  }, []);
  const [quickKeys, setQuickKeys] = useState(readQuickKeys);
  const [keyboardHelpOpen, setKeyboardHelpOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [safeMode, setSafeMode] = useState<SafeModeStatus | null>(null);
  const workday = safeMode?.channel === "workday";
  const appVersion = workday ? workdayVersion : releaseVersion;
  const {
    updateDialogOpen, setUpdateDialogOpen, updateChecking, updateResult, updateError,
    install: updateInstall, handleCheckForUpdates: checkStandaloneUpdates, cancelPending, installOnQuit,
  } = useSoftwareUpdates(prefs, !workday && !safeMode?.managedByHub && prefsLoaded && safeMode?.active === false && prefs.autoCheckUpdates !== false, checkForUpdates);
  const activeLocale = useMemo(
    () => resolveLocale(prefs.locale ?? "system"),
    [prefs.locale]
  );
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [dragHover, setDragHover] = useState(false);


  const resetColorsBW = useCallback(() => {
    const editingMask = stateRef.current.activeTarget?.component === "mask";
    if (editingMask) {
      // On layer masks, White reveals (default FG) and Black hides (BG).
      setBrushColor("#ffffff");
      setSecondaryColor("#000000");
    } else {
      // Photoshop parity on regular layers: Black FG, White BG.
      setBrushColor("#000000");
      setSecondaryColor("#ffffff");
    }
  }, [setBrushColor, setSecondaryColor]);

  const [viewport, setViewport] = useState<ViewportState>({
    zoom: 1,
    panX: 0,
    panY: 0,
    cursorDocX: null,
    cursorDocY: null,
  });
  const [telemetry, setTelemetry] = useState<TelemetryStats>(EMPTY_TELEMETRY);
  const [showTelemetry, setShowTelemetry] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [recoverable, setRecoverable] = useState<RecoveryEntry[]>([]);
  const [lastCheckpointNote, setLastCheckpointNote] = useState<string | null>(null);
  const [banner, setBanner] = useState<ActionBanner | null>(null);
  const handleCheckForUpdates = useCallback(async (openDialog: boolean) => {
    if (!safeMode || safeMode.managedByHub) {
      if (openDialog) setBanner({
        severity: "info",
        message: safeMode ? "In Neural Hub, open Apps and choose Check for Updates." : "Still checking this installation. Try again in a moment.",
      });
      return;
    }
    await checkStandaloneUpdates(openDialog);
  }, [safeMode, checkStandaloneUpdates]);
  const [restartConfirmOpen, setRestartConfirmOpen] = useState(false);
  const restartSessionRef = useRef<string | undefined>(undefined);
  const restartCancelOnlyRef = useRef(false);
  const restartOperationRef = useRef<number | undefined>(undefined);
  const [restartReason, setRestartReason] = useState<string | null>(null);
  const restartConfirmRef = useRef<HTMLDialogElement | null>(null);
  const [commandRunning, setBusyCmd] = useState(false);
  const [restartRunning, setRestartRunning] = useState(false);
  const busyCmd = commandRunning || restartRunning;
  const [slowWorkerReq, setSlowWorkerReq] = useState<ActiveWorkerRequestInfo | null>(null);
  const [politeAnnouncement, setPoliteAnnouncement] = useState("");
  const [opacityDraft, setOpacityDraft] = useState<number | null>(null);
  const [blurPreview, setBlurPreview] = useState<{
    previewId: string;
    layerId: string;
    operation: SupportedFilterOp;
    name: string;
    properties: FilterProperties;
  } | null>(null);

  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const controllerRef = useRef<TileCanvasController | null>(null);
  const inspectorDockRef = useRef<HTMLElement | null>(null);

  // Landmarks for F6 / Shift+F6 region cycling (Section 5)
  const regionRefs = useRef<Array<HTMLElement | null>>([null, null, null, null, null]);

  const activeStrokeIdRef = useRef<string | null>(null);
  const activeStrokeOriginRef = useRef<{
    document: string;
    incarnation: number;
    session?: string;
  } | null>(null);
  const tabSwitchGenRef = useRef<number>(0);
  const pendingInteractionCountRef = useRef<number>(0);
  const opacityGestureRef = useRef<OpacityGestureState | null>(null);
  const opacityBeginPromiseRef = useRef<Promise<OpacityGestureState | null> | null>(null);
  const opacityPendingPreBeginRef = useRef<number | null>(null);
  const blurPreviewRef = useRef<EffectPreviewState | null>(null);
  const flushBlurUpdateRef = useRef<() => Promise<void>>(async () => {});
  const blendPreviewsRef = useRef(new BlendPreviewQueue());
  const visibilityQueueRef = useRef<Promise<void>>(Promise.resolve());
  const switchActiveTabRef = useRef<(nextDocId: string | null) => void>(() => {});
  const lastViewportDocKeyRef = useRef<string | null>(null);
  const freshTextLayerIdRef = useRef<string | null>(null);
  const preMaskColorsRef = useRef<{ fg: string; bg: string } | null>(null);
  const restorePreMaskColorsIfNeeded = useCallback(() => {
    if (!preMaskColorsRef.current) return;
    const saved = preMaskColorsRef.current;
    preMaskColorsRef.current = null;
    setBrushColor(saved.fg);
    setSecondaryColor(saved.bg);
  }, [setBrushColor, setSecondaryColor]);
  const nudgeQueueRef = useRef<{
    items: Array<{
      dx: number;
      dy: number;
      kind: "layer" | "selection";
      docId: string;
      incarnation: number;
      session?: string;
      layerIds: string[];
    }>;
    inFlight: boolean;
  }>({ items: [], inFlight: false });

  const activeTab = useMemo(
    () => tabs.find((t) => t.snapshot.document === activeDocId) ?? null,
    [tabs, activeDocId]
  );
  const doc = activeTab?.snapshot ?? null;
  const maskEditor = activeTab?.maskEditor;
  const tool = maskEditor && !["brush", "pencil", "eraser", "hand", "zoom"].includes(chosenTool)
    ? "brush" : chosenTool;
  const setMaskEditor = useCallback((next?: MaskEditor) => {
    if (!doc || controllerRef.current?.isGestureActive() || activeStrokeIdRef.current) return;
    setTabs((tabs) => tabs.map((tab) => checkpointKey(tab.snapshot) === checkpointKey(doc)
      ? { ...tab, maskEditor: next } : tab));
  }, [doc, setTabs]);
  const editMask = (channelId: string) => {
    if (chosenTool === "hand" || chosenTool === "zoom" || chosenTool === "eraser" || chosenTool === "refine-edge") setTool("brush");
    setMaskEditor({ channelId, opacity: 0.5, grayscale: channelId !== "selection",
      white: channelId !== "selection" || !doc?.selection || doc.selection.empty });
  };
  const showChannels = (mode: SelectionChannelsMode) => {
    if (doc && !controllerRef.current?.isGestureActive()) setChannelsDialog({ mode, key: checkpointKey(doc) });
  };
  const contentsParent = activeTab?.smartParent && tabs.find((tab) => checkpointKey(tab.snapshot) === activeTab.smartParent?.key);
  const indexedOpen = !!doc && indexedTarget === checkpointKey(doc);
  const activeTarget = activeTab?.target ?? null;
  useEffect(() => { setRgbChannel("rgb"); },
    [
      setRgbChannel,
    activeDocId, doc?.incarnation, activeTarget?.layerId, activeTarget?.component, doc?.colorProfile?.baseType]);
  const selectedIds = activeTab?.selectedIds ?? [];
  const activeLayer: LayerNode | null = useMemo(
    () => (doc && activeTarget ? findLayerById(doc.layers, activeTarget.layerId) : null),
    [doc, activeTarget]
  );
  const selectedLayers: LayerNode[] = useMemo(() => {
    if (!doc) return [];
    const list = selectedIds
      .map((id) => findLayerById(doc.layers, id))
      .filter((x): x is LayerNode => x !== null);
    if (list.length === 0 && activeLayer) return [activeLayer];
    return list;
  }, [activeLayer, doc, selectedIds]);

  const isMultiSelect = selectedLayers.length > 1;
  const mixedOpacity = useMemo(() => {
    if (selectedLayers.length <= 1) return false;
    const first = Math.round(selectedLayers[0].opacity * 100);
    return selectedLayers.some((l) => Math.round(l.opacity * 100) !== first);
  }, [selectedLayers]);
  const mixedMode = useMemo(() => {
    if (selectedLayers.length <= 1) return false;
    const first = selectedLayers[0].mode ?? "normal";
    return selectedLayers.some((l) => (l.mode ?? "normal") !== first);
  }, [selectedLayers]);

  const selectedFilter: FilterNode | null = useMemo(() => {
    if (!activeLayer || !activeTab?.selectedFilterId) return null;
    return (
      activeLayer.filters.find((f) => f.id === activeTab.selectedFilterId) ??
      null
    );
  }, [activeLayer, activeTab?.selectedFilterId]);

  const updatePrefs = useCallback((updater: (prev: WorkspacePrefs) => WorkspacePrefs) => {
    setPrefs((prev) => {
      const next = updater(prev);
      void saveWorkspacePrefs(next).catch(() => {});
      return next;
    });
  }, []);

  const toggleLayerBoundary = useCallback(() => {
    updatePrefs((p) => ({ ...p, showLayerBoundary: !p.showLayerBoundary }));
  }, [updatePrefs]);

  // Apply theme & UI density to root element and notify WebGL surround
  useEffect(() => {
    const root = document.documentElement;
    if (prefs.theme === "system") {
      delete root.dataset.theme;
      root.style.colorScheme = "dark light";
    } else {
      root.dataset.theme = prefs.theme;
      root.style.colorScheme = prefs.theme;
    }
    root.dataset.density = prefs.density ?? "comfortable";
    controllerRef.current?.requestRedraw();
  }, [prefs.theme, prefs.density]);

  const announce = useCallback((text: string) => {
    setPoliteAnnouncement("");
    requestAnimationFrame(() => setPoliteAnnouncement(text));
  }, []);

  const currentBrush = useMemo(
    () => abrTips.find((b) => b.id === activeBrushPresetId) ?? null, [abrTips, activeBrushPresetId]
  );
  const activateBrush = useCallback((tip: LibraryBrush) => {
    setActiveBrushPresetId(tip.id);
    setBrushSize(tip.diameter);
    setBrushHardness(tip.sampled ? 1 : tip.hardness / 100);
    setBrushOpacity(tip.opacity);
    setPressureToOpacity(tip.pressureOpacity);
  }, [setActiveBrushPresetId, setBrushHardness, setBrushOpacity, setBrushSize, setPressureToOpacity]);

  useEffect(() => {
    if (typeof indexedDB === "undefined") return;
    let disposed = false;
    void loadBrushLibrary().then(({ brushes, activeId }) => {
      if (disposed) return;
      setAbrTips(brushes);
      const selected = brushes.find((b) => b.id === activeId);
      if (selected) activateBrush(selected);
    }).catch((err) => {
      if (!disposed) setBanner({ severity: "warning", message: "Could not open Brush Library. " + String(err) });
    });
    return () => { disposed = true; };
  }, [activateBrush]);

  const openBrushLibrary = useCallback(() => {
    setRadialPalettePos(null);
    setBrushLibraryNotice("");
    setDialogs({ brushLibraryOpen: true });
  }, []);

  const addBrushes = useCallback(async (tips: AbrBrushTip[], path: string) => {
    const pack = makeBrushPack(path, tips);
    if (!pack.length) throw new Error("No usable brush tips were found in this pack.");
    await updateBrushLibrary({ put: pack });
    setAbrTips((prev) => [...pack, ...prev]);
    announce("Added " + pack.length + " brushes to the library");
  }, [announce]);

  const importBrushPack = useCallback(async () => {
    setBrushLibraryBusy(true);
    setBrushLibraryNotice("");
    try {
      const path = await openDialog({
        multiple: false,
        title: "Import Photoshop Brushes",
        filters: [{ name: "Photoshop Brushes", extensions: ["abr"] }],
      });
      if (typeof path !== "string" || !path) return;
      const result = await importAbrBrushes(path);
      await addBrushes(result.brushes, path);
      setRadialPalettePos(null);
      setDialogs({ brushLibraryOpen: true });
      setBrushLibraryNotice(result.warning || ("Added " + result.brushes.length + " brushes."));
    } catch (error) {
      setDialogs({ brushLibraryOpen: true });
      setBrushLibraryNotice("Import failed. " + String(error));
    } finally {
      setBrushLibraryBusy(false);
    }
  }, [addBrushes]);

  const chooseLibraryBrush = async (tip: LibraryBrush) => {
    await updateBrushLibrary({ put: [tip], activeId: tip.id });
    setAbrTips((prev) => prev.map((b) => b.id === tip.id ? tip : b));
    activateBrush(tip);
    if (tool !== "eraser") setTool("brush");
    setDialogs({ brushLibraryOpen: false });
    announce("Selected " + tip.name);
  };

  const removeLibraryBrush = async (id: string) => {
    const current = activeBrushPresetId === id;
    await updateBrushLibrary({ remove: id, ...(current ? { activeId: null } : {}) });
    setAbrTips((prev) => prev.filter((b) => b.id !== id));
    if (current) setActiveBrushPresetId("soft-round");
    setBrushLibraryNotice("");
  };

  const selectRadialBrush = (slot: BrushPresetSlot) => {
    if (slot.abrTip) activateBrush(slot.abrTip);
    else {
      setActiveBrushPresetId(slot.id);
      setBrushSize(slot.size);
      setBrushHardness(slot.hardness);
      setBrushOpacity(slot.opacity);
      setPressureToOpacity(true);
    }
    if (abrTips.length) void updateBrushLibrary({ activeId: slot.abrTip?.id ?? null }).catch((err) =>
      setBanner({ severity: "warning", message: "Could not remember the brush selection. " + String(err) }));
    setTool(slot.tool);
    setRadialPalettePos(null);
    announce("Selected " + (slot.abrTip?.name ?? slot.label));
  };

  const recordCommandTiming = useCallback(
    (command: string, env: Envelope<unknown>) => {
      setTelemetry((prev) => ({
        ...prev,
        lastCommand: command,
        lastCommandWorkerMs: env.workerMs ?? 0,
        lastCommandHostMs: env.hostMs ?? 0,
      }));
    },
    []
  );

  const refreshWorkerStatus = useCallback(async () => {
    try {
      const st = await getWorkerStatus();
      setWorker(st);
    } catch (err) {
      setBanner({
        severity: "error",
        message: `Unable to query worker host: ${String(err)}`,
      });
    }
  }, []);

  const failedCheckpointBackoffRef = useRef<Record<string, { rev: number; retryAfterMs: number }>>({});
  // State has no layer tree. Only advance an existing, matching tab, retaining
  // its last renderable layers and the independent uncertainty protection.
  const syncDocumentState = useCallback(async (target: Pick<DocumentSnapshot, "session" | "document" | "incarnation">) => {
    const env = await docCommand<CompactState>("document.state", boundDocument(target));
    const tab = tabsRef.current.find((t) => checkpointKey(t.snapshot) === checkpointKey(target));
    if (!tab || !env.ok || !env.data || env.session !== target.session) return;
    const merged = mergeCompactState(latestDocument(tab.snapshot, latestSnapshotByDocRef.current), env.data, env.exchangeSeq);
    if (!merged) return;
    latestSnapshotByDocRef.current.set(target.document, merged);
    controllerRef.current?.invalidateAll(target);
    setTabs((prev) => prev.map((t) => checkpointKey(t.snapshot) === checkpointKey(target)
      ? { ...t, snapshot: merged } : t));
    return merged;
  }, [setTabs]);

  const checkpointTab = useCallback((tab: OpenTab) => {
    const s = latestDocument(tab.snapshot, latestSnapshotByDocRef.current);
    const cpKey = checkpointKey(s);
    const checkpoints = checkpointsRef.current;
    const failInfo = failedCheckpointBackoffRef.current[cpKey];
    if (failInfo && failInfo.rev === s.revision && Date.now() < failInfo.retryAfterMs) {
      return;
    }
    void checkpoints.publish({ ...tab, snapshot: s }, (previous) => {
      let docKey = tab.recoveryKey;
      if (!docKey) {
        docKey = makeRecoveryKey();
        setTabs((prev) =>
          prev.map((t) =>
            checkpointKey(t.snapshot) === cpKey && !t.recoveryKey
              ? { ...t, recoveryKey: docKey }
              : t
          )
        );
      }
      const write = async (state: DocumentSnapshot) => saveRecoveryCheckpoint({
        expectedPrevious: previous?.docKey === docKey ? previous : undefined,
        expectedSession: requireWorkerSession(state),
        document: state.document,
        incarnation: state.incarnation,
        docKey,
        displayName: tab.displayNameOverride || state.name,
        sourcePath: tab.recoveredFromCheckpoint
          ? (tab.openedCheckpoint?.sourcePath ?? tab.suggestedSavePath ?? "")
          : state.path || (state.importedPath && !isInternalStagingPath(state.importedPath) ? state.importedPath : ""),
        currentPath: state.path,
        revision: state.revision,
        width: state.width,
        height: state.height,
      });
      return write(s).catch(async (err) => {
        if (!String(err).includes("STALE_REVISION") || !checkpoints.isUncertain(cpKey)) throw err;
        const current = await syncDocumentState(s);
        if (current && checkpoints.isUncertain(cpKey)) return write(current);
      })
        .then((entry) => {
          delete failedCheckpointBackoffRef.current[cpKey];
          if (entry && typeof entry.revision === "number") {
            setLastCheckpointNote(`Recovery · ${tab.displayNameOverride || s.name} · rev ${entry.revision} · ${new Date().toLocaleTimeString()}`);
          }
          return entry;
        })
        .catch((err) => {
          // A newer edit won the worker lock. Let the next autosave use it.
          if (String(err).startsWith("STALE_REVISION:")) return undefined;
          failedCheckpointBackoffRef.current[cpKey] = {
            rev: s.revision,
            retryAfterMs: Date.now() + 30_000,
          };
          setBanner({
            severity: "warning",
            message: `Autosave recovery checkpoint failed for ${tab.displayNameOverride || s.name}: ${String(err)}`,
          });
          return undefined;
        });
    });
  }, [syncDocumentState]);

  const discardTabCheckpoint = useCallback(async (tab: OpenTab, explicit: boolean | "saved" = false) => {
    const key = checkpointKey(tab.snapshot);
    try {
      const checkpoints = checkpointsRef.current;
      let replaced = false;
      const cleanup = await checkpoints.discard(tab, async (entry) => {
        const status = await discardRecovery(entry.docKey, entry);
        if (status === "replaced") {
          replaced = true;
          setBanner({ severity: "warning", message: "A newer recovery checkpoint was preserved. Review it before closing." });
          void listRecoverable().then(setRecoverable).catch(() => {});
          return status;
        }
        setRecoverable((entries) => entries.filter((e) =>
          e.docKey !== entry.docKey || e.generation !== entry.generation || e.checkpointPath !== entry.checkpointPath
        ));
        return status;
      }, explicit);
      if (replaced && !explicit && checkpoints === checkpointsRef.current) {
        const current = tabsRef.current.find((t) => checkpointKey(t.snapshot) === key);
        if (current && current.recoveryKey === tab.recoveryKey) {
          const detached = { ...current, openedCheckpoint: undefined, recoveryKey: makeRecoveryKey() };
          setTabs((prev) => prev.map((t) => t === current ? detached : t));
          delete failedCheckpointBackoffRef.current[key];
          if (needsSave(detached)) checkpointTab(detached);
        }
      }
      return cleanup;
    } catch (error) {
      setBanner({ severity: "warning", message: `Could not clear recovery checkpoint: ${error}` });
    } finally {
      delete failedCheckpointBackoffRef.current[key];
    }
    return { retired: false, cleared: false };
  }, [checkpointTab, setTabs]);

  const applySnapshot = useCallback(
    (
      snap: DocumentSnapshot,
      dirtyRegions?: DirtyRect[],
      explicitTarget?: ActiveTarget | null,
      saving = false
    ) => {
      const existingTab =
        tabsRef.current.find((t) => t.snapshot.document === snap.document) ??
        null;
      const latestHeld =
        latestSnapshotByDocRef.current.get(snap.document) ??
        existingTab?.snapshot ??
        null;
      const decision = shouldAcceptSnapshot(latestHeld, snap);
      const activeTabNow =
        tabsRef.current.find((t) => t.snapshot.document === activeDocIdRef.current) ??
        null;
      const invalidation = computeDirtyInvalidationPlan({
        activeDocId: activeDocIdRef.current,
        activeIncarnation: activeTabNow?.snapshot.incarnation ?? null,
        activeSession: activeTabNow?.snapshot.session ?? null,
        prevSnapshot: latestHeld,
        incomingSnapshot: snap,
        dirtyRegions,
        decision,
      });

      const targetDoc = {
        document: snap.document,
        incarnation: snap.incarnation,
      };
      if (!decision.accept) {
        // H4: Even when a delayed edit loses the snapshot race, still flush
        // its dirty rectangles or full refresh onto the active canvas!
        if (invalidation.kind === "all") {
          controllerRef.current?.invalidateAll(targetDoc);
        } else if (invalidation.kind === "regions") {
          controllerRef.current?.invalidateDirtyRegions(
            invalidation.regions,
            targetDoc
          );
        }
        return;
      }
      latestSnapshotByDocRef.current.set(snap.document, snap);
      if (existingTab && !saving) {
        checkpointsRef.current.reconcileClean(existingTab, snap, checkpointTab, discardTabCheckpoint);
      }

      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.snapshot.document !== snap.document) return tab;
          if (!shouldAcceptSnapshot(tab.snapshot, snap).accept) return tab;
          let nextTarget =
            explicitTarget !== undefined ? explicitTarget : tab.target;
          if (!nextTarget || !findLayerById(snap.layers, nextTarget.layerId)) {
            const def = pickDefaultLayer(snap.layers);
            nextTarget = def ? { layerId: def.id, component: "layer" } : null;
          } else {
            const matched = findLayerById(snap.layers, nextTarget.layerId);
            if (matched && nextTarget.component === "mask" && !matched.hasMask) {
              nextTarget = { layerId: matched.id, component: "layer" };
            }
          }
          const validSelected = tab.selectedIds.filter(
            (id) => findLayerById(snap.layers, id) !== null
          );
          const nextSelected =
            explicitTarget && explicitTarget.layerId
              ? [explicitTarget.layerId]
              : validSelected.length > 0
              ? validSelected
              : nextTarget
              ? [nextTarget.layerId]
              : [];

          return {
            ...tab,
            maskEditor: tab.maskEditor && checkpointKey(tab.snapshot) === checkpointKey(snap) &&
              (tab.maskEditor.channelId === "selection" ||
                snap.alphaChannels?.some(c => c.id === tab.maskEditor?.channelId && !c.locked))
              ? tab.maskEditor : undefined,
            snapshot: tab.displayNameOverride
              ? { ...snap, name: tab.displayNameOverride }
              : snap,
            target: nextTarget,
            selectedIds: nextSelected,
            // The synchronous tab publisher reattaches any uncertainty
            // belonging to this exact worker/document incarnation.
            uncertainDirty: checkpointKey(tab.snapshot) === checkpointKey(snap) && tab.uncertainDirty,
            uncertainAt: checkpointKey(tab.snapshot) === checkpointKey(snap) ? tab.uncertainAt : undefined,
          };
        })
      );

      if (activeDocIdRef.current === snap.document) {
        controllerRef.current?.syncDocumentSnapshot(snap);
      }

      if (invalidation.kind === "all") {
        controllerRef.current?.invalidateAll(targetDoc);
      } else if (invalidation.kind === "regions") {
        controllerRef.current?.invalidateDirtyRegions(
          invalidation.regions,
          targetDoc
        );
      }
    },
    [checkpointTab, discardTabCheckpoint]
  );

  const drainBlendModeHoverQueue = useCallback(() => {
    const queue = blendPreviewsRef.current;
    return queue.drain(async (req) => {
      if (queue !== blendPreviewsRef.current) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.setMode", {
        expectedSession: requireWorkerSession(req),
        document: req.document,
        incarnation: req.incarnation,
        arguments: req.preview,
      }).catch(() => null);
      if (!env || queue !== blendPreviewsRef.current) return;
      const restoring = "restorePreview" in req.preview;
      if (!restoring && !queue.isHovering(req)) return;
      if (env.ok && env.data?.snapshot) {
        if (restoring) {
          applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        } else {
          const previewSnap = env.data.snapshot;
          applySnapshot(queue.committedSnapshot(previewSnap, true), env.data.dirtyRegions);
          return previewSnap;
        }
      }
    }, (snapshot) => {
      // Replacing an equal exchange is intentional here. Only the transient
      // blend projection changed. applySnapshot rejects any older revision.
      if (queue === blendPreviewsRef.current) applySnapshot(snapshot);
    });
  }, [applySnapshot]);

  const restartingWorkerRef = useRef(false);

  const markDocumentUncertain = useCallback((
    target: Pick<DocumentSnapshot, "session" | "document" | "incarnation">, exchangeSeq?: number
  ) => {
    checkpointsRef.current.markUncertain(target, exchangeSeq);
    setTabs(tabsRef.current);
  }, [setTabs]);

  const refreshBoundDocument = useCallback(async (target: Pick<DocumentSnapshot, "session" | "document" | "incarnation">) => {
    if (!target.session) return;
    const fresh = await docCommand<{ snapshot: DocumentSnapshot }>("document.snapshot", boundDocument(target));
    if (fresh.ok && fresh.data?.snapshot && checkpointKey(fresh.data.snapshot) === checkpointKey(target)) {
      applySnapshot(blendPreviewsRef.current.committedSnapshot(fresh.data.snapshot));
    } else if (fresh.error?.code === "FRAME_TOO_LARGE") {
      await syncDocumentState(target);
    }
  }, [applySnapshot, syncDocumentState]);

  const handleProtocolFailure = useCallback(
    (command: string, env: Envelope<unknown>) => {
      const code = env.error?.code ?? "FAILED";
      const message = env.error?.message ?? `${command} failed`;

      if (
        restartingWorkerRef.current &&
        (code === "ENGINE_EXITED" ||
          code === "WORKER_CRASHED" ||
          code === "WORKER_NOT_RUNNING" ||
          code === "WORKER_UNAVAILABLE")
      ) {
        return;
      }

      const uncertain = Boolean(env.uncertainOutcome || env.error?.uncertainOutcome);
      if (uncertain && env.requestDocument) markDocumentUncertain(env.requestDocument, env.exchangeSeq);

      // A rejected edit can still have restored the committed projection.
      // Use the request identity even when the user has switched tabs.
      const details = env.error?.details;
      const target = env.requestDocument ?? (details ? { ...details, session: env.session } : undefined);
      if (target && (details?.restoredPreview || details?.restoredPreviewAt)) {
        blendPreviewsRef.current.reconcileRestoration({
          ...target, revision: details.revision, exchangeSeq: env.exchangeSeq, ...details.restoredPreviewAt,
        });
      }
      if (target && tabsRef.current.some((t) => checkpointKey(t.snapshot) === checkpointKey(target)) &&
          (uncertain || details?.restoredPreview || details?.restoredPreviewAt || details?.dirtyRegions || blendPreviewsRef.current.has(target))) {
        if (details?.dirtyRegions?.length) {
          controllerRef.current?.invalidateDirtyRegions(details.dirtyRegions, target);
        } else {
          controllerRef.current?.invalidateAll(target);
        }
        // A late restore is a worker no-op when already restored. Its snapshot
        // synchronizes the revision and covers a hover still in flight.
        if (blendPreviewsRef.current.has(target) && !details?.restoredPreview && !details?.restoredPreviewAt) {
          blendPreviewsRef.current.restore(target);
          void drainBlendModeHoverQueue().then(() => {
            if (uncertain) return refreshBoundDocument(target);
          }).catch(() => {});
        } else {
          void refreshBoundDocument(target).catch(() => {});
        }
      }

      if (uncertain) {
        setBanner({
          severity: "warning",
          code,
          message: `${message}. The edit may have been applied. Check the document before retrying.`,
        });
        return;
      }

      if (code === "STALE_REVISION") {
        const cur = env.requestDocument ?? stateRef.current.doc;
        if (cur) void refreshBoundDocument(cur).catch(() => {});
        setBanner({
          severity: "warning",
          code,
          message: `The document changed before ${command} ran — refreshed to the latest state.`,
        });
        announce("Document changed; refreshed to latest state.");
        return;
      }

      if (code === "ENGINE_EXITED") {
        void refreshWorkerStatus();
        setBanner({
          severity: "error",
          code,
          message: `Engine worker stopped (${message}). Use Restart Engine to recover cleanly.`,
        });
        return;
      }

      if (code === "TARGET_LOCKED") {
        const st = stateRef.current;
        const layerName = st.activeLayer?.name ?? "Target";
        const comp = st.activeTarget?.component ?? "layer";
        const label =
          comp === "mask" ? `${layerName} / Mask` : `${layerName} / Pixels`;
        setBanner({
          severity: "warning",
          code,
          message: `${label} is locked. ${message}`,
          unlockTarget: st.activeTarget
            ? {
                layerId: st.activeTarget.layerId,
                component: comp,
                label,
              }
            : undefined,
        });
        announce(`${label} is locked.`);
        return;
      }

      if (code === "NO_ALPHA_CHANNEL") {
        const st = stateRef.current;
        setBanner({
          severity: "warning",
          code,
          message:
            message ||
            "This layer has no alpha channel. Add an alpha channel before erasing to transparency.",
          addAlphaLayerId: st.activeLayer?.id,
        });
        announce("Layer requires an alpha channel to erase to transparency");
        return;
      }

      if (code === "PROTECTED_DOCUMENT") {
        setBanner({
          severity: "warning",
          code,
          message:
            "This project opened protected due to compatibility warnings. Save a Converted Copy instead of overwriting the original.",
          offerSaveCopy: true,
        });
        announce("Protected document cannot overwrite original");
        return;
      }

      setBanner({
        severity: "error",
        code,
        message: `[${code}] ${message}`,
      });
    },
    [announce, applySnapshot, drainBlendModeHoverQueue, markDocumentUncertain, refreshBoundDocument, refreshWorkerStatus]
  );

  // Move / translate active or multi-selected layers (Move tool drag & Arrow key nudges)
  const translateActiveLayer = useCallback(
    async (
      dx: number,
      dy: number,
      explicitLayerId?: string,
      pinnedTarget?: { docId: string; incarnation: number; session?: string; layerIds?: string[] }
    ) => {
      const st = stateRef.current;
      const targetDocId = pinnedTarget?.docId ?? st.doc?.document ?? null;
      if (!targetDocId || (dx === 0 && dy === 0)) return;
      const initialDoc =
        latestSnapshotByDocRef.current.get(targetDocId) ??
        tabsRef.current.find((t) => t.snapshot.document === targetDocId)?.snapshot ??
        st.doc;
      if (!initialDoc || (pinnedTarget && initialDoc.incarnation !== pinnedTarget.incarnation)) return;
      let curDoc: DocumentSnapshot = initialDoc;
      const primaryId = explicitLayerId ?? st.activeTarget?.layerId ?? null;
      const hasSelectedAncestor = (
        nodes: LayerNode[],
        targetId: string,
        selectedSet: Set<string>,
        ancestorSelected = false
      ): boolean => {
        for (const n of nodes) {
          if (n.id === targetId) return ancestorSelected;
          if (n.children.length > 0) {
            const found = hasSelectedAncestor(
              n.children,
              targetId,
              selectedSet,
              ancestorSelected || selectedSet.has(n.id)
            );
            if (found) return true;
          }
        }
        return false;
      };
      const ids =
        pinnedTarget?.layerIds && pinnedTarget.layerIds.length > 0
          ? pinnedTarget.layerIds
          : !primaryId
          ? []
          : st.selectedIds.length > 1 && (!explicitLayerId || st.selectedIds.includes(explicitLayerId))
          ? (() => {
              const selSet = new Set(st.selectedIds);
              return st.selectedIds.filter(
                (id) =>
                  Boolean(findLayerById(curDoc.layers, id)) &&
                  !hasSelectedAncestor(curDoc.layers, id, selSet)
              );
            })()
          : [primaryId];
      if (ids.length === 0) return;

      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.translate", {
        expectedSession: requireWorkerSession(pinnedTarget ?? curDoc),
        document: curDoc.document,
        incarnation: curDoc.incarnation,
        baseRevision: curDoc.revision,
        arguments:
          ids.length > 1
            ? { layerId: ids[0], layerIds: ids, dx, dy }
            : { layerId: ids[0], dx, dy },
      });
      recordCommandTiming("layer.translate", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
      } else {
        handleProtocolFailure("layer.translate", env);
        return;
      }
      announce(
        ids.length > 1
          ? `Moved ${ids.length} layers by ${dx}, ${dy} pixels`
          : `Moved layer by ${dx}, ${dy} pixels`
      );
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  // Photoshop-style ⌥+Drag on Move tool: duplicate + translate ALL selected layers in ONE atomic undo step!
  const duplicateAndTranslateActiveLayer = useCallback(
    async (dx: number, dy: number, explicitLayerId?: string) => {
      const st = stateRef.current;
      if (!st.doc || (dx === 0 && dy === 0)) return;
      const primaryId = explicitLayerId ?? st.activeTarget?.layerId ?? null;
      if (!primaryId) return;
      const rawTargets =
        st.selectedIds.length > 1 && (!explicitLayerId || st.selectedIds.includes(explicitLayerId))
          ? st.selectedIds
          : [primaryId];
      const targetIds = pruneSelectedDescendants(st.doc.layers, rawTargets).filter((id) =>
        Boolean(findLayerById(st.doc!.layers, id))
      );
      if (targetIds.length === 0) return;
      const dupEnv = await docCommand<{
        layerId: string;
        layerIds?: string[];
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.duplicate", {
        ...boundDocument(st.doc),
        baseRevision: st.doc.revision,
        arguments:
          targetIds.length > 1
            ? { layerId: targetIds[0], layerIds: targetIds, dx, dy }
            : { layerId: targetIds[0], dx, dy },
      });
      recordCommandTiming("layer.duplicate", dupEnv);
      if (!dupEnv.ok || !dupEnv.data?.snapshot || !dupEnv.data.layerId) {
        handleProtocolFailure("layer.duplicate", dupEnv);
        return;
      }
      const createdIds =
        dupEnv.data.layerIds && dupEnv.data.layerIds.length > 0
          ? dupEnv.data.layerIds
          : [dupEnv.data.layerId];
      const targetDocId = dupEnv.data.snapshot.document;
      applySnapshot(dupEnv.data.snapshot, dupEnv.data.dirtyRegions, {
        layerId: createdIds[createdIds.length - 1],
        component: "layer",
      });
      if (createdIds.length > 1) {
        setTabs((prev) =>
          prev.map((tab) =>
            tab.snapshot.document === targetDocId
              ? { ...tab, selectedIds: createdIds }
              : tab
          )
        );
      }
      announce(
        createdIds.length > 1
          ? `Duplicated & moved ${createdIds.length} layers by ${dx}, ${dy} pixels`
          : `Duplicated & moved layer by ${dx}, ${dy} pixels`
      );
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  const handleRotateLayerCommit = useCallback(
    async (layerId: string, angleDeg: number) => {
      const st = stateRef.current;
      if (!st.doc) return;
      if (findLayerById(st.doc.layers, layerId)?.smartObject) {
        setBanner({ severity: "warning", message: "Rotate artwork inside Edit Contents, or rasterize this instance to rotate it." });
        return;
      }
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.rotate", {
        ...boundDocument(st.doc),
        baseRevision: st.doc.revision,
        arguments: { layerId, angleDeg, autoResize: true },
      });
      recordCommandTiming("layer.rotate", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(`Rotated layer by ${angleDeg.toFixed(1)}°`);
      } else {
        handleProtocolFailure("layer.rotate", env);
      }
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  const handlePickLayerAt = useCallback(
    async (x: number, y: number): Promise<string | null> => {
      const st = stateRef.current;
      if (!st.doc) return null;
      const isTauri =
        typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
      if (!isTauri) return null;
      const env = await docCommand<{ layerId: string | null }>("layer.pickAt", {
        ...boundDocument(st.doc),
        arguments: { x, y },
      });
      recordCommandTiming("layer.pickAt", env);
      return env.ok ? env.data?.layerId ?? null : null;
    },
    [recordCommandTiming]
  );

  const handleLassoSelect = useCallback(
    async (points: Array<{ x: number; y: number }>, mode?: SelectionMode) => {
      const st = stateRef.current;
      if (!st.doc || points.length < 3) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("select.lasso", {
        ...boundDocument(st.doc),
        arguments: { points, mode: mode ?? "replace", feather: 0, antialias: true },
      });
      recordCommandTiming("select.lasso", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce("Lasso selection updated");
      } else {
        handleProtocolFailure("select.lasso", env);
      }
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  const handleEllipseSelect = useCallback(
    async (
      x: number,
      y: number,
      width: number,
      height: number,
      mode?: SelectionMode
    ) => {
      const st = stateRef.current;
      if (!st.doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("select.ellipse", {
        ...boundDocument(st.doc),
        arguments: { x, y, width, height, mode: mode ?? "replace", feather: 0 },
      });
      recordCommandTiming("select.ellipse", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(`Elliptical selection ${width} by ${height} px`);
      } else {
        handleProtocolFailure("select.ellipse", env);
      }
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  const guardRasterOrMaskTarget = useCallback(
    (actionLabel: string): { layer: LayerNode; component: "layer" | "mask" } | null => {
      const st = stateRef.current;
      if (!st.doc || !st.activeLayer || !st.activeTarget) {
        setUnstuckNotice({
          id: "no-layer-for-fill",
          tone: "info",
          title: `Select a layer to use ${actionLabel}.`,
          detail: "Choose a raster layer or layer mask in the Layers panel first.",
          actions: [
            {
              label: "New Paint Layer",
              primary: true,
              onClick: () => {
                setUnstuckNotice(null);
                void stateRef.current.createPaintLayer();
              },
            },
          ],
        });
        return null;
      }
      const layer = st.activeLayer;
      const comp = st.activeTarget.component;
      if (!layer.visible) {
        setUnstuckNotice({
          id: "hidden-fill-layer",
          tone: "warning",
          title: `Layer “${layer.name}” is hidden.`,
          detail: `Make the layer visible to see ${actionLabel}.`,
          actions: [
            {
              label: "Show Layer",
              primary: true,
              onClick: () => {
                setUnstuckNotice(null);
                void stateRef.current.toggleVisibility(layer.id, true);
              },
            },
          ],
        });
        return null;
      }
      if (comp === "layer" && layer.adjustment) {
        setBanner({ severity: "warning", message: "Select the adjustment mask to fill it, or choose Layer → Rasterize Layer first." });
        return null;
      }
      if (comp === "layer" && layer.fillSource) {
        setBanner({severity:"warning", message:"Use Edit Fill Layer to change this fill, or rasterize it before editing pixels."});
        return null;
      }
      if (comp === "layer" && layer.smartObject) {
        setBanner({ severity: "warning", message: "Choose Edit Contents to fill this Smart Object, or rasterize the instance first." });
        return null;
      }
      if ((comp === "mask" && layer.maskLockContent) || (comp === "layer" && layer.lockContent)) {
        setUnstuckNotice({
          id: "locked-fill-layer",
          tone: "warning",
          title: `${comp === "mask" ? "Mask" : "Layer"} “${layer.name}” is locked.`,
          detail: `Unlock it before applying ${actionLabel}.`,
          actions: [
            {
              label: comp === "mask" ? "Unlock Mask" : "Unlock Layer",
              primary: true,
              onClick: () => {
                setUnstuckNotice(null);
                void stateRef.current.setLock(layer.id, comp, false);
              },
            },
          ],
        });
        return null;
      }
      if (comp === "layer" && layer.kind !== "layer") {
        setUnstuckNotice({
          id: "non-raster-fill-layer",
          tone: "warning",
          title: `“${layer.name}” is a ${layer.kind} layer.`,
          detail: `${actionLabel} works on raster layers or layer masks. Create a fresh paint layer above it.`,
          actions: [
            {
              label: "New Paint Layer",
              primary: true,
              onClick: () => {
                setUnstuckNotice(null);
                void stateRef.current.createPaintLayer();
              },
            },
          ],
        });
        return null;
      }
      return { layer, component: comp };
    },
    []
  );

  const handleBucketFill = useCallback(
    async (x: number, y: number) => {
      const st = stateRef.current;
      if (!st.doc) return;
      const guarded = guardRasterOrMaskTarget("Paint Bucket");
      if (!guarded) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("paint.bucketFill", {
        ...boundDocument(st.doc),
        baseRevision: st.doc.revision,
        arguments: {
          layerId: guarded.layer.id,
          component: guarded.component,
          x,
          y,
          colorHex: st.brushColor,
          threshold: st.bucketTolerance, gap: st.sampling.gap, grow: st.sampling.grow,
          sampleMerged: guarded.component === "mask" ? false : st.bucketSampleMerged,
          fillTransparent: true,
        },
      });
      recordCommandTiming("paint.bucketFill", env);
      if (env.ok && env.data?.snapshot) {
        setUnstuckNotice(null);
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(
          guarded.component === "mask"
            ? "Bucket filled layer mask"
            : "Bucket filled region"
        );
      } else {
        handleProtocolFailure("paint.bucketFill", env);
      }
    },
    [announce, applySnapshot, guardRasterOrMaskTarget, handleProtocolFailure, recordCommandTiming]
  );

  const handleGradientCommit = useCallback(
    async (startX: number, startY: number, endX: number, endY: number) => {
      const st = stateRef.current;
      if (!st.doc) return;
      const guarded = guardRasterOrMaskTarget("Gradient");
      if (!guarded) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("paint.gradient", {
        ...boundDocument(st.doc),
        baseRevision: st.doc.revision,
        arguments: {
          layerId: guarded.layer.id,
          component: guarded.component,
          target: guarded.component,
          startX,
          startY,
          endX,
          endY,
          fgHex: st.brushColor,
          bgHex: st.secondaryColor,
          shape: st.gradientShape,
          mode: st.gradientMode,
          opacity: 1.0,
          reverse: st.gradientReverse,
        },
      });
      recordCommandTiming("paint.gradient", env);
      if (env.ok && env.data?.snapshot) {
        setUnstuckNotice(null);
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(
          guarded.component === "mask"
            ? `Applied ${st.gradientShape} gradient to mask`
            : `Applied ${st.gradientShape} gradient`
        );
      } else {
        handleProtocolFailure("paint.gradient", env);
      }
    },
    [announce, applySnapshot, guardRasterOrMaskTarget, handleProtocolFailure, recordCommandTiming]
  );

  const handleUpdateShape = useCallback(
    async (layerId: string, patch: Partial<LayerShapeInfo>) => {
      const st = stateRef.current;
      if (!st.doc) return;
      const layer = findLayerById(st.doc.layers, layerId);
      if (!layer?.shape) return;
      const isTauri =
        typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
      if (!isTauri) {
        const merged: LayerShapeInfo = { ...layer.shape, ...patch };
        setTabs((prev) =>
          prev.map((tab) => {
            if (tab.snapshot.document !== st.doc!.document) return tab;
            const updateLayers = (nodes: LayerNode[]): LayerNode[] =>
              nodes.map((n) =>
                n.id === layerId
                  ? { ...n, shape: merged }
                  : { ...n, children: updateLayers(n.children) }
              );
            return {
              ...tab,
              snapshot: {
                ...tab.snapshot,
                revision: tab.snapshot.revision + 1,
                layers: updateLayers(tab.snapshot.layers),
              },
            };
          })
        );
        return;
      }
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("shape.update", {
        ...boundDocument(st.doc),
        baseRevision: st.doc.revision,
        // Snapshot geometry is layer-relative. Only explicit geometry edits
        // are in the document coordinates expected by the worker.
        arguments: { layerId, ...patch },
      });
      recordCommandTiming("shape.update", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce("Updated parametric shape");
      } else {
        handleProtocolFailure("shape.update", env);
      }
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  // Selection & Type canvas interactions (M3)
  const handleRectSelect = useCallback(
    async (
      x: number,
      y: number,
      width: number,
      height: number,
      mode?: SelectionMode
    ) => {
      const st = stateRef.current;
      if (!st.doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("select.rect", {
        ...boundDocument(st.doc),
        arguments: { x, y, width, height, mode: mode ?? "replace", feather: 0 },
      });
      recordCommandTiming("select.rect", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(`Selected ${width} by ${height} pixels`);
      } else {
        handleProtocolFailure("select.rect", env);
      }
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  const handleWandSelect = useCallback(
    async (x: number, y: number, mode?: SelectionMode) => {
      const st = stateRef.current;
      if (!st.doc) return;
      const wandArgs: Record<string, unknown> = {
        x,
        y,
        threshold: st.wandThreshold,
        sampleMerged: st.wandSampleMerged, global: st.sampling.global,
        antialias: true,
        mode: mode ?? "replace",
      };
      if (!st.wandSampleMerged && st.activeTarget?.layerId) {
        wandArgs.layerId = st.activeTarget.layerId;
      }
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("select.contiguous", {
        ...boundDocument(st.doc),
        arguments: wandArgs,
      });
      recordCommandTiming("select.contiguous", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(st.sampling.global ? "Matching colors selected" : "Contiguous region selected");
      } else {
        handleProtocolFailure("select.contiguous", env);
      }
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  const handlePlaceText = useCallback(
    async (x: number, y: number) => {
      const st = stateRef.current;
      if (!st.doc) return;
      const env = await docCommand<{
        layerId: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("text.create", {
        ...boundDocument(st.doc),
        arguments: {
          content: "New Title",
          fontSize: 48,
          colorHex: st.brushColor,
          x,
          y,
          name: "Title",
        },
      });
      recordCommandTiming("text.create", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
          layerId: env.data.layerId,
          component: "layer",
        });
        // Immediately enter inline on-canvas typing mode (Photoshop parity!)
        freshTextLayerIdRef.current = env.data.layerId;
        setInlineTextEditId(env.data.layerId);
        announce("Created live text layer — start typing");
      } else {
        handleProtocolFailure("text.create", env);
      }
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  // Authoritative Eyedropper sample (excludes overlays & inspection backdrops)
  const handleSampleColor = useCallback(
    async (
      x: number,
      y: number,
      opts?: { background?: boolean; previewOnly?: boolean }
    ): Promise<string | void> => {
      const st = stateRef.current;
      if (!st.doc) return;
      const args: Record<string, unknown> = {
        x,
        y,
        scope: st.sampleScope,
        radius: st.sampling.radius,
      };
      if (st.sampleScope === "layer" && st.activeTarget?.layerId) {
        args.layerId = st.activeTarget.layerId;
      }
      const env = await docCommand<ColorSampleResult>("color.sample", {
        ...boundDocument(st.doc),
        arguments: args,
      });
      recordCommandTiming("color.sample", env);
      if (env.ok && env.data) {
        setSampledColor(env.data);
        if (!opts?.previewOnly) {
          if (opts?.background) {
            setSecondaryColor(env.data.srgbHex);
            announce(`Sampled background ${env.data.srgbHex}`);
          } else {
            setBrushColor(env.data.srgbHex);
            announce(`Sampled ${env.data.srgbHex}`);
          }
        }
        return env.data.srgbHex;
      } else if (!opts?.previewOnly) {
        handleProtocolFailure("color.sample", env);
      }
    },
    [setBrushColor, setSampledColor, setSecondaryColor, announce, handleProtocolFailure, recordCommandTiming]
  );

  // Expand raster layer to match canvas dimensions ("Layer to Image Size" in plain English)
  const handleExpandLayerToCanvas = useCallback(
    async (layerId?: string, preserveOutside = false) => {
      const st = stateRef.current;
      const targetId = layerId ?? st.activeTarget?.layerId;
      if (!st.doc || !targetId) return false;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.resizeToImage", {
        ...boundDocument(st.doc),
        baseRevision: st.doc.revision,
        arguments: { layerId: targetId, preserveOutside },
      });
      recordCommandTiming("layer.resizeToImage", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        setUnstuckNotice(null);
        announce("Expanded layer to full canvas");
        return true;
      }
      handleProtocolFailure("layer.resizeToImage", env);
      return false;
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  // Align or distribute active or multi-selected layers
  const handleAlignLayers = useCallback(
    async (alignment: AlignMode) => {
      const st = stateRef.current;
      if (!st.doc || !st.activeLayer) return;
      const ids =
        st.selectedIds.length > 1 ? st.selectedIds : [st.activeLayer.id];
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.align", {
        ...boundDocument(st.doc),
        baseRevision: st.doc.revision,
        arguments: { layerIds: ids, alignment },
      });
      recordCommandTiming("layer.align", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(`Aligned (${alignment})`);
      } else {
        handleProtocolFailure("layer.align", env);
      }
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  // Direct manipulation of selected pixels or selection outline (no confusing floating selection!)
  const handleMoveSelectionContent = useCallback(
    async (dx: number, dy: number, outlineOnly: boolean, detach = false) => {
      const st = stateRef.current;
      if (!st.doc || !st.activeLayer) return;
      const args: Record<string, unknown> = {
        dx,
        dy,
        translateOutlineOnly: outlineOnly,
        detach,
      };
      if (!outlineOnly) {
        args.layerId = st.activeLayer.id;
      }
      const liveDoc = latestSnapshotByDocRef.current.get(st.doc.document) ?? st.doc;
      const env = await docCommand<{
        layerId?: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("select.moveContent", {
        expectedSession: requireWorkerSession(liveDoc),
        document: liveDoc.document,
        incarnation: liveDoc.incarnation,
        baseRevision: liveDoc.revision,
        arguments: args,
      });
      recordCommandTiming("select.moveContent", env);
      if (env.ok && env.data?.snapshot) {
        const nextTarget =
          detach && env.data.layerId
            ? { layerId: env.data.layerId, component: "layer" as const }
            : undefined;
        applySnapshot(env.data.snapshot, env.data.dirtyRegions, nextTarget);
        setUnstuckNotice(null);
        announce(
          detach
            ? "Lifted selected pixels to a new layer"
            : outlineOnly
            ? `Moved selection outline by ${dx}, ${dy} px`
            : `Moved selected pixels by ${dx}, ${dy} px`
        );
      } else {
        handleProtocolFailure("select.moveContent", env);
      }
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  // One-click Outline Selection ("Stroke Selection" in plain English)
  const handleStrokeSelection = useCallback(async () => {
    const st = stateRef.current;
    if (!st.doc || !st.activeLayer) return;
    const env = await docCommand<{
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[];
    }>("select.stroke", {
      ...boundDocument(st.doc),
      baseRevision: st.doc.revision,
      arguments: {
        layerId: st.activeLayer.id,
        colorHex: st.brushColor,
        lineWidth: 3,
      },
    });
    recordCommandTiming("select.stroke", env);
    if (env.ok && env.data?.snapshot) {
      applySnapshot(env.data.snapshot, env.data.dirtyRegions);
      announce("Outlined selection");
    } else {
      handleProtocolFailure("select.stroke", env);
    }
  }, [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]);

  // First-class Shape creation (rect, rounded-rect, ellipse, line, arrow)
  const handleCreateShape = useCallback(
    async (spec: {
      kind: ShapeKind;
      x: number;
      y: number;
      width: number;
      height: number;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }) => {
      const st = stateRef.current;
      if (!st.doc) return;
      const cfg = st.shapeConfig;
      const env = await docCommand<{
        layerId: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("shape.create", {
        ...boundDocument(st.doc),
        baseRevision: st.doc.revision,
        arguments: {
          kind: spec.kind,
          x: spec.x,
          y: spec.y,
          width: spec.width,
          height: spec.height,
          x1: spec.x1,
          y1: spec.y1,
          x2: spec.x2,
          y2: spec.y2,
          cornerRadius: cfg.cornerRadius,
          fillEnabled: cfg.fillEnabled,
          fillHex: cfg.fillHex,
          strokeEnabled: cfg.strokeEnabled,
          strokeHex: cfg.strokeHex,
          strokeWidth: cfg.strokeWidth,
        },
      });
      recordCommandTiming("shape.create", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
          layerId: env.data.layerId,
          component: "layer",
        });
        announce(`Created ${spec.kind} shape layer`);
      } else {
        handleProtocolFailure("shape.create", env);
      }
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  // Direct canvas bounding-box handle resize (scale + origin shift in ONE atomic undo step!)
  const handleResizeLayerCommit = useCallback(
    async (
      layerId: string,
      scaleX: number,
      scaleY: number,
      dx: number,
      dy: number
    ) => {
      const st = stateRef.current;
      if (!st.doc) return;
      const layer = findLayerById(st.doc.layers, layerId);
      const transformArgs: Record<string, unknown> = {
        layerId,
        scaleX,
        scaleY,
        allowResample: true,
      };
      if (layer && (dx !== 0 || dy !== 0)) {
        transformArgs.offsetX = layer.offsetX + dx;
        transformArgs.offsetY = layer.offsetY + dy;
      }
      const command = layer?.smartObject ? "smart.resize" : "layer.setTransform";
      if (layer?.smartObject) {
        transformArgs.width = Math.max(1, Math.round(layer.width * scaleX));
        transformArgs.height = Math.max(1, Math.round(layer.height * scaleY));
        delete transformArgs.scaleX;
        delete transformArgs.scaleY;
        delete transformArgs.allowResample;
      }
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>(command, {
        ...boundDocument(st.doc),
        baseRevision: st.doc.revision,
        arguments: transformArgs,
      });
      recordCommandTiming(command, env);
      if (!env.ok || !env.data?.snapshot) {
        handleProtocolFailure(command, env);
        return;
      }
      applySnapshot(env.data.snapshot, env.data.dirtyRegions);
      announce("Resized layer");
    },
    [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]
  );

  const stateRef = useRef({
    doc,
    maskEditor,
    tool,
    activeTarget,
    aboutOpen,
    activeLayer,
    selectedIds,
    prefs,
    shapeConfig,
    currentBrush,
    brushSize,
    brushHardness,
    brushOpacity,
    dodgeRange,
    dodgeExposure,
    smudgeRate, mixerLoad, mixerFlow, rgbChannel,
    cloneAligned,
    symmetryMode,
    wrapAroundMode,
    pressureToOpacity,
    brushColor,
    secondaryColor,
    bucketTolerance,
    bucketSampleMerged,
    gradientShape,
    gradientMode,
    gradientReverse,
    wandThreshold,
    wandSampleMerged, sampling,
    sampleScope,
    cloneSource,
    translateActiveLayer,
    duplicateAndTranslateActiveLayer,
    handleRectSelect,
    handleEllipseSelect,
    handleWandSelect,
    handleBucketFill,
    handleGradientCommit,
    handlePlaceText,
    handleSampleColor,
    handleExpandLayerToCanvas,
    handleMoveSelectionContent,
    handleCreateShape,
    handleResizeLayerCommit,
    handleRotateLayerCommit,
    handlePickLayerAt,
    handleLassoSelect,
    setLayerSelected: (
      _layerId: string,
      _mods?: { shift?: boolean; toggle?: boolean; preserveMultiIfSelected?: boolean }
    ) => {},
    clearLayerSelection: () => {},
    toggleVisibility: (
      _id: string,
      _vis: boolean,
      _origin?: { document: string; incarnation: number; session?: string }
    ) => Promise.resolve(),
    setLock: (_id: string, _comp: "layer" | "mask", _locked: boolean) =>
      Promise.resolve(),
    addAlpha: (_id: string) => Promise.resolve(),
    createPaintLayer: () => Promise.resolve(),
    selectAction: (_cmd: "select.all" | "select.clear" | "select.invert") =>
      Promise.resolve(),
    setOpacityFull: (_layer: LayerNode) => Promise.resolve(),
    commitCrop: () => Promise.resolve(),
    commitPath: (_closed: boolean) => Promise.resolve(),
    syncDirectHandleProps: (_op: string, _props: Record<string, number>) => {},
  });
  stateRef.current = {
    ...stateRef.current,
    doc,
    maskEditor,
    tool,
    activeTarget,
    aboutOpen,
    activeLayer,
    selectedIds,
    prefs,
    shapeConfig,
    currentBrush,
    brushSize,
    brushHardness,
    brushOpacity,
    dodgeRange,
    dodgeExposure,
    smudgeRate, mixerLoad, mixerFlow, rgbChannel,
    cloneAligned,
    symmetryMode,
    wrapAroundMode,
    pressureToOpacity,
    brushColor,
    secondaryColor,
    bucketTolerance,
    bucketSampleMerged,
    gradientShape,
    gradientMode,
    gradientReverse,
    wandThreshold,
    wandSampleMerged, sampling,
    sampleScope,
    cloneSource,
    translateActiveLayer,
    duplicateAndTranslateActiveLayer,
    handleRectSelect,
    handleEllipseSelect,
    handleWandSelect,
    handleBucketFill,
    handleGradientCommit,
    handlePlaceText,
    handleSampleColor,
    handleExpandLayerToCanvas,
    handleMoveSelectionContent,
    handleCreateShape,
    handleResizeLayerCommit,
    handleRotateLayerCommit,
    handlePickLayerAt,
    handleLassoSelect,
  };

  // Mount imperative WebGL2 canvas controller once
  useEffect(() => {
    const host = canvasHostRef.current;
    const glCanvas = glCanvasRef.current;
    const overlayCanvas = overlayCanvasRef.current;
    if (!host || !glCanvas || !overlayCanvas) return;

    const ctrl = new TileCanvasController(host, glCanvas, overlayCanvas, {
      onViewportChange: (vp) => setViewport(vp),
      onTileMetrics: (m) =>
        setTelemetry((prev) => ({
          ...prev,
          lastTileWorkerMs: m.workerMs,
          lastTileHostMs: m.hostMs,
          lastTileUploadMs: m.uploadMs,
          lastTileBytes: m.bytes,
          cachedTiles: m.cachedTiles,
          totalTilesFetched: m.totalTilesFetched,
          activeScale: m.activeScale,
        })),
      onFrameInterval: (ms) =>
        setTelemetry((prev) => ({ ...prev, lastFrameIntervalMs: ms })),
      onInvalidated: (rects, tiles) =>
        setTelemetry((prev) => ({
          ...prev,
          lastDirtyRects: rects,
          lastInvalidatedTiles: tiles,
        })),
      onMoveCommit: async (dx, dy, targetLayerId) => {
        await stateRef.current.translateActiveLayer(dx, dy, targetLayerId);
      },
      onDuplicateMoveCommit: async (dx, dy, targetLayerId) => {
        await stateRef.current.duplicateAndTranslateActiveLayer(dx, dy, targetLayerId);
      },
      onBlockedLockedLayer: (layerName, lockedLayerId) => {
        const st = stateRef.current;
        const lockedLayer =
          (lockedLayerId && st.doc ? findLayerById(st.doc.layers, lockedLayerId) : null) ??
          st.activeLayer;
        setUnstuckNotice({
          id: "move-locked-layer",
          tone: "warning",
          title: `Layer “${layerName}” is locked.`,
          detail: "Unlock the layer to move, resize, or rotate it on the canvas.",
          actions: lockedLayer
            ? [
                {
                  label: "Unlock Layer",
                  primary: true,
                  onClick: () => {
                    setUnstuckNotice(null);
                    void stateRef.current.setLock(lockedLayer.id, "layer", false);
                  },
                },
              ]
            : [],
        });
      },
      onSelectLayerByHit: (layerId, modifiers) => {
        stateRef.current.setLayerSelected(layerId, modifiers);
        setUnstuckNotice(null);
      },
      onClearLayerSelection: () => {
        stateRef.current.clearLayerSelection();
      },
      onDoubleClickLayer: (layerId) => {
        const st = stateRef.current;
        if (!st.doc) return;
        const hit = findLayerById(st.doc.layers, layerId);
        if (hit) {
          st.setLayerSelected(hit.id);
          if (hit.kind === "text") {
            setInlineTextEditId(hit.id);
          }
        }
      },
      onResizeLayerCommit: async (layerId, sx, sy, dx, dy) => {
        await stateRef.current.handleResizeLayerCommit(layerId, sx, sy, dx, dy);
      },
      onRotateLayerCommit: async (layerId, angleDeg) => {
        await stateRef.current.handleRotateLayerCommit(layerId, angleDeg);
      },
      onPickLayerAt: async (x, y) => {
        return await stateRef.current.handlePickLayerAt(x, y);
      },
      onGuidedSelect: (tool, points, mode) => guidedSelectRef.current(tool, points, mode),
      onLassoSelect: async (points, mode) => {
        await stateRef.current.handleLassoSelect(points, mode);
      },
      onEllipseSelect: async (x, y, w, h, mode) => {
        await stateRef.current.handleEllipseSelect(x, y, w, h, mode);
      },
      onBucketFill: async (x, y) => {
        await stateRef.current.handleBucketFill(x, y);
      },
      onGradientCommit: async (sx, sy, ex, ey) => {
        await stateRef.current.handleGradientCommit(sx, sy, ex, ey);
      },
      onMoveSelectionCommit: async (dx, dy, outlineOnly) => {
        await stateRef.current.handleMoveSelectionContent(dx, dy, outlineOnly, false);
      },
      onShapeCommit: async (spec) => {
        await stateRef.current.handleCreateShape(spec);
      },
      onContextMenu: (info) => {
        setContextMenu(info);
        const current = stateRef.current.doc;
        if (current) void docCommand<{layerIds:string[]}>("layer.pickAt", {
          ...boundDocument(current), arguments: {x:info.docX,y:info.docY,all:true}
        }).then(env=>{
          if (env.ok && env.data) setContextMenu(old=>old===info?{...old,layerIds:env.data!.layerIds}:old);
        }).catch(()=>{});
      },
      onRectSelect: async (x, y, w, h, mode) => {
        await stateRef.current.handleRectSelect(x, y, w, h, mode);
      },
      onWandSelect: async (x, y, mode) => {
        await stateRef.current.handleWandSelect(x, y, mode);
      },
      onClearSelection: async () => {
        setUnstuckNotice(null);
        await stateRef.current.selectAction("select.clear");
      },
      onPlaceText: async (x, y) => {
        await stateRef.current.handlePlaceText(x, y);
      },
      onSampleColor: async (x, y, opts) => {
        return await stateRef.current.handleSampleColor(x, y, opts);
      },
      onCropRectChange: (rect) => {
        setCropRect(rect);
      },
      onCommitCrop: () => {
        void stateRef.current.commitCrop();
      },
      onSetCloneSource: (pt) => {
        setCloneSource(pt);
        setUnstuckNotice(null);
        announce(`Clone/Heal source set to ${pt.x}, ${pt.y}`);
      },
      onAddPathPoint: (pt) => {
        setDraftPathPoints((prev) => {
          const next = [...prev, pt];
          controllerRef.current?.setDraftPathPoints(next);
          return next;
        });
      },
      onUpdateLastPathPoint: (pt) => {
        setDraftPathPoints((prev) => {
          if (prev.length === 0) return prev;
          const next = [...prev.slice(0, -1), pt];
          controllerRef.current?.setDraftPathPoints(next);
          return next;
        });
      },
      onClosePath: () => {
        void stateRef.current.commitPath(true);
      },
      onBrushScrubChange: (nextSize, nextHardness) => {
        setBrushSize(nextSize);
        setBrushHardness(nextHardness);
      },
      onDirectHandleMove: (kind, docX, docY) => {
        const bp = blurPreviewRef.current;
        const curDoc = stateRef.current.doc;
        if (!bp || !curDoc) return;
        if (kind === "shadow" && bp.operation === "gegl:dropshadow") {
          const layer = findLayerById(curDoc.layers, bp.layerId);
          const cx = layer ? layer.offsetX + layer.width * 0.5 : curDoc.width * 0.5;
          const cy = layer ? layer.offsetY + layer.height * 0.5 : curDoc.height * 0.5;
          const nx = Math.max(-120, Math.min(120, Math.round(docX - cx)));
          const ny = Math.max(-120, Math.min(120, Math.round(docY - cy)));
          bp.pending = {
            ...(bp.pending ?? {}),
            x: nx,
            y: ny,
          };
          stateRef.current.syncDirectHandleProps("gegl:dropshadow", { x: nx, y: ny });
          void flushBlurUpdateRef.current();
        } else if (kind === "focus" && bp.operation === "gegl:focus-blur") {
          const nx = Math.max(0, Math.min(1, docX / Math.max(1, curDoc.width)));
          const ny = Math.max(0, Math.min(1, docY / Math.max(1, curDoc.height)));
          bp.pending = {
            ...(bp.pending ?? {}),
            x: nx,
            y: ny,
          };
          stateRef.current.syncDirectHandleProps("gegl:focus-blur", { x: nx, y: ny });
          void flushBlurUpdateRef.current();
        }
      },
      onOpenRadialPalette: (clientX, clientY) => {
        setRadialPalettePos({ x: clientX, y: clientY });
      },
      onStrokeBegin: async (coord: PaintCoord, opts) => {
        const st = stateRef.current;
        if (!st.doc) return false;
        const layer = st.activeLayer ?? (st.maskEditor ? st.doc.layers[0] : null);
        if (!layer || (!st.activeTarget && !st.maskEditor)) {
          const topLayer = pickDefaultLayer(st.doc.layers);
          setUnstuckNotice({
            id: "no-layer-selected",
            tone: "info",
            title: "No layer is currently selected.",
            detail: "Pick a layer to paint on or create a fresh transparent paint layer.",
            actions: [
              ...(topLayer
                ? [
                    {
                      label: `Select “${topLayer.name}”`,
                      primary: true,
                      onClick: () => {
                        setUnstuckNotice(null);
                        stateRef.current.setLayerSelected(topLayer.id);
                      },
                    },
                  ]
                : []),
              {
                label: "New Paint Layer",
                primary: !topLayer,
                onClick: () => {
                  setUnstuckNotice(null);
                  void stateRef.current.createPaintLayer();
                },
              },
            ],
          });
          return false;
        }
        const isMask = !!st.maskEditor || st.activeTarget?.component === "mask";
        const activeToolChoice = opts?.paintTool ?? st.tool;
        const paintTool =
          activeToolChoice === "eraser"
            ? "eraser"
            : activeToolChoice === "pencil"
            ? "pencil"
            : activeToolChoice === "clone"
            ? "clone"
            : activeToolChoice === "heal"
            ? "heal"
            : activeToolChoice === "dodge"
            ? opts?.altInverted
              ? "burn"
              : "dodge"
            : activeToolChoice === "burn"
            ? opts?.altInverted
              ? "dodge"
              : "burn"
            : activeToolChoice === "smudge"
            ? "smudge"
            : "brush";

        // Actionable On-Canvas Unstuck Coach — ZERO silent failures!
        if (!st.maskEditor && !layer.visible) {
          setUnstuckNotice({
            id: "hidden-layer",
            tone: "warning",
            title: `Layer “${layer.name}” is hidden.`,
            detail: "Your strokes won't appear until the layer is visible.",
            actions: [
              {
                label: "Show Layer",
                primary: true,
                onClick: () => {
                  setUnstuckNotice(null);
                  void stateRef.current.toggleVisibility(layer.id, true);
                },
              },
            ],
          });
          return false;
        }

        if (!st.maskEditor && layer.opacity <= 0.005) {
          setUnstuckNotice({
            id: "zero-opacity",
            tone: "warning",
            title: `Layer “${layer.name}” opacity is 0%.`,
            detail: "Increase opacity to see your brush strokes.",
            actions: [
              {
                label: "Set Opacity to 100%",
                primary: true,
                onClick: () => {
                  setUnstuckNotice(null);
                  void stateRef.current.setOpacityFull(layer);
                },
              },
            ],
          });
          return false;
        }

        if (!isMask && layer.adjustment) {
          setBanner({ severity: "warning", message: "Select the adjustment mask to paint on it, or choose Layer → Rasterize Layer first." });
          return false;
        }
        if (!isMask && !st.maskEditor && layer.fillSource) {
          setBanner({severity:"warning",message:"Paint on the fill mask, or use Layer → Rasterize Fill Layer first."});
          return false;
        }
        if (!isMask && layer.smartObject) {
          setBanner({ severity: "warning", message: "Choose Edit Contents to paint on this Smart Object, or rasterize the instance first." });
          return false;
        }
        const targetLocked = isMask ? layer.maskLockContent : layer.lockContent;
        if (!st.maskEditor && targetLocked) {
          setUnstuckNotice({
            id: "locked-layer",
            tone: "warning",
            title: `${isMask ? "Mask" : "Layer"} “${layer.name}” is locked.`,
            detail: "Unlock it to resume painting.",
            actions: [
              {
                label: `Unlock ${isMask ? "Mask" : "Layer"}`,
                primary: true,
                onClick: () => {
                  setUnstuckNotice(null);
                  void stateRef.current.setLock(
                    layer.id,
                    isMask ? "mask" : "layer",
                    false
                  );
                },
              },
            ],
          });
          return false;
        }

        if (!st.maskEditor && layer.kind === "group") {
          const firstChild = layer.children[0];
          setUnstuckNotice({
            id: "group-target",
            tone: "warning",
            title: `You can't paint directly on group “${layer.name}”.`,
            detail: "Select a child layer inside the group or create a new paint layer.",
            actions: [
              ...(firstChild
                ? [
                    {
                      label: `Select “${firstChild.name}”`,
                      primary: true,
                      onClick: () => {
                        setUnstuckNotice(null);
                        stateRef.current.setLayerSelected(firstChild.id);
                      },
                    },
                  ]
                : []),
              {
                label: "New Paint Layer",
                primary: !firstChild,
                onClick: () => {
                  setUnstuckNotice(null);
                  void stateRef.current.createPaintLayer();
                },
              },
            ],
          });
          return false;
        }

        if (!isMask && (layer.kind === "text" || layer.kind === "link")) {
          setUnstuckNotice({
            id: "non-raster-target",
            tone: "info",
            title: `${
              layer.kind === "text" ? "Text" : "Linked"
            } layer “${layer.name}” stays live and editable.`,
            detail: "Create a transparent paint layer above it to paint without losing editability.",
            actions: [
              {
                label: "New Paint Layer Above",
                primary: true,
                onClick: () => {
                  setUnstuckNotice(null);
                  void stateRef.current.createPaintLayer();
                },
              },
            ],
          });
          return false;
        }

        if (paintTool === "eraser" && !isMask && layer.lockAlpha) {
          setBanner({ severity: "warning", message: "Unlock transparency in Layers before erasing pixels." });
          return false;
        }

        if (paintTool === "eraser" && !isMask && layer.hasAlpha === false) {
          setUnstuckNotice({
            id: "no-alpha",
            tone: "warning",
            title: `Layer “${layer.name}” doesn't have transparency enabled.`,
            detail: "Enable transparency to erase cleanly to transparent pixels.",
            actions: [
              {
                label: "Enable Transparency",
                primary: true,
                onClick: () => {
                  setUnstuckNotice(null);
                  void stateRef.current.addAlpha(layer.id);
                },
              },
            ],
          });
          return false;
        }

        const resolvedCloneSource =
          opts?.cloneSource !== undefined ? opts.cloneSource : st.cloneSource;
        if ((paintTool === "clone" || paintTool === "heal") && !resolvedCloneSource) {
          setUnstuckNotice({
            id: "need-clone-source",
            tone: "info",
            title: `Set a ${paintTool} source first.`,
            detail: "Hold Option (⌥) and click the area you want to sample from.",
            actions: [],
          });
          return false;
        }

        // Allow painting to start outside a selection so artists can sweep a soft feathered
        // brush INTO the selection naturally (Photoshop parity). We only show the outside-selection
        // coach on commit if the ENTIRE stroke never touched the selection bounds.

        // Painting outside layer boundaries: auto-expand by default (or coach with 1-click fix!)
        const liveDoc = latestSnapshotByDocRef.current.get(st.doc.document) ?? st.doc;
        let activeDocRev = liveDoc.revision;
        const strokeOrigin = {
          document: liveDoc.document,
          incarnation: liveDoc.incarnation,
          session: liveDoc.session,
        };
        const beginEpoch = tabSwitchGenRef.current;
        if (!isMask && layer.kind === "layer") {
          const outsideLayer =
            coord.x < layer.offsetX ||
            coord.x >= layer.offsetX + layer.width ||
            coord.y < layer.offsetY ||
            coord.y >= layer.offsetY + layer.height;
          if (outsideLayer) {
            if (st.prefs.autoExpandLayer !== false) {
              const expandEnv = await docCommand<{
                snapshot: DocumentSnapshot;
                dirtyRegions?: DirtyRect[];
              }>("layer.resizeToImage", {
                expectedSession: requireWorkerSession(strokeOrigin),
                document: strokeOrigin.document,
                incarnation: strokeOrigin.incarnation,
                baseRevision: activeDocRev,
                arguments: { layerId: layer.id, preserveOutside: true },
              });
              recordCommandTiming("layer.resizeToImage", expandEnv);
              if (!expandEnv.ok || !expandEnv.data?.snapshot) {
                handleProtocolFailure("layer.resizeToImage", expandEnv);
                return false;
              }
              applySnapshot(expandEnv.data.snapshot, expandEnv.data.dirtyRegions);
              activeDocRev = expandEnv.data.snapshot.revision;
              announce(`Auto-expanded ${layer.name} to canvas`);
              if (
                tabSwitchGenRef.current !== beginEpoch ||
                activeDocIdRef.current !== strokeOrigin.document
              ) {
                return false;
              }
            } else {
              setUnstuckNotice({
                id: "outside-layer-bounds",
                tone: "warning",
                title: `You're painting outside “${layer.name}” boundaries (${layer.width}×${layer.height}).`,
                detail: "Expand the layer to the canvas so strokes appear anywhere.",
                actions: [
                  {
                    label: "Expand Layer to Canvas",
                    primary: true,
                    onClick: () => {
                      void stateRef.current.handleExpandLayerToCanvas(layer.id, true);
                    },
                  },
                  {
                    label: "Enable Auto-Expand",
                    onClick: () => {
                      updatePrefs((p) => ({ ...p, autoExpandLayer: true }));
                      void stateRef.current.handleExpandLayerToCanvas(layer.id, true);
                    },
                  },
                ],
              });
              return false;
            }
          }
        }

        const strokeArgs: Record<string, unknown> = {
          tool: paintTool,
          layerId: layer.id,
          component: st.activeTarget?.component ?? "layer",
          maskTarget: st.maskEditor?.channelId,
          brushSize: opts?.brushSize ?? st.brushSize,
          hardness: paintTool === "pencil" ? 1.0 : st.brushHardness,
          opacity: st.brushOpacity,
          pressureToOpacity: paintTool === "pencil" ? false : st.pressureToOpacity,
          colorHex: st.maskEditor ? (st.maskEditor.white ? "#ffffff" : "#000000") : opts?.colorHex ?? st.brushColor,
          coords: {
            x: coord.x,
            y: coord.y,
            pressure: coord.pressure,
            xtilt: coord.xtilt ?? 0,
            ytilt: coord.ytilt ?? 0,
          },
        };
        if (!isMask && st.rgbChannel !== "rgb" && st.doc?.colorProfile?.isRgb &&
            (paintTool === "brush" || paintTool === "pencil") && (st.tool === "brush" || st.tool === "pencil")) {
          strokeArgs.rgbChannel = st.rgbChannel;
        }
        if (st.currentBrush && (paintTool === "brush" || paintTool === "eraser" || paintTool === "smudge")) {
          strokeArgs.brushPreset = paintPreset(st.currentBrush);
        }
        if (paintTool === "dodge" || paintTool === "burn") {
          strokeArgs.dodgeRange = st.dodgeRange;
          strokeArgs.exposure = st.dodgeExposure;
        }
        if (paintTool === "smudge") {
          strokeArgs.rate = st.smudgeRate;
          strokeArgs.flow = st.mixerFlow;
          if(st.mixerLoad)strokeArgs.loadLength=st.mixerLoad;
        }
        const effectiveCloneSource =
          opts?.cloneSource !== undefined ? opts.cloneSource : st.cloneSource;
        const effectiveCloneAligned =
          opts?.cloneAligned !== undefined ? opts.cloneAligned : st.cloneAligned;
        if ((paintTool === "clone" || paintTool === "heal") && effectiveCloneSource) {
          strokeArgs.sourceX = effectiveCloneSource.x;
          strokeArgs.sourceY = effectiveCloneSource.y;
          strokeArgs.aligned = effectiveCloneAligned;
          strokeArgs.sampleMerged = st.sampling.merged && !isMask;
        }
        lastStrokeArgsRef.current = strokeArgs;
        pendingInteractionCountRef.current += 1;
        let env: Envelope<{ strokeId: string; dirtyRegions?: DirtyRect[] }>;
        try {
          env = await docCommand<{
            strokeId: string;
            dirtyRegions?: DirtyRect[];
          }>("paint.begin", {
            expectedSession: requireWorkerSession(strokeOrigin),
            document: strokeOrigin.document,
            incarnation: strokeOrigin.incarnation,
            baseRevision: activeDocRev,
            arguments: strokeArgs,
          });
        } finally {
          pendingInteractionCountRef.current = Math.max(0, pendingInteractionCountRef.current - 1);
        }
        recordCommandTiming("paint.begin", env);
        if (!env.ok || !env.data?.strokeId) {
          handleProtocolFailure("paint.begin", env);
          return false;
        }
        if (
          tabSwitchGenRef.current !== beginEpoch ||
          activeDocIdRef.current !== strokeOrigin.document
        ) {
          // Tab switched or worker restarted while paint.begin was in flight — immediately cancel so
          // the originating document is never orphaned in BUSY_INTERACTION!
          void docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
            "paint.cancel",
            {
              expectedSession: requireWorkerSession(strokeOrigin),
              document: strokeOrigin.document,
              incarnation: strokeOrigin.incarnation,
              arguments: { strokeId: env.data.strokeId },
            }
          )
            .then((cancelEnv) => {
              if (cancelEnv.ok && cancelEnv.data?.snapshot) {
                applySnapshot(cancelEnv.data.snapshot, cancelEnv.data.dirtyRegions);
              }
            })
            .catch(() => {});
          return false;
        }
        setBanner(null);
        setUnstuckNotice(null);
        activeStrokeIdRef.current = env.data.strokeId;
        activeStrokeOriginRef.current = strokeOrigin;
        if (st.maskEditor) controllerRef.current?.invalidateAll(strokeOrigin);
        else if (env.data.dirtyRegions) {
          controllerRef.current?.invalidateDirtyRegions(env.data.dirtyRegions, {
            document: strokeOrigin.document,
            incarnation: strokeOrigin.incarnation,
          });
        }
        return true;
      },
      onStrokeAppend: async (points: PaintCoord[]) => {
        const st = stateRef.current;
        const strokeId = activeStrokeIdRef.current;
        const origin =
          activeStrokeOriginRef.current ??
          (st.doc
            ? {
                document: st.doc.document,
                incarnation: st.doc.incarnation,
                session: st.doc.session,
              }
            : null);
        if (!origin || !strokeId || points.length === 0) return;
        const env = await docCommand<{
          strokeId: string;
          dirtyRegions?: DirtyRect[];
        }>("paint.append", {
          expectedSession: requireWorkerSession(origin),
          document: origin.document,
          incarnation: origin.incarnation,
          arguments: {
            strokeId,
            points: points.map((p) => ({
              x: p.x,
              y: p.y,
              pressure: p.pressure,
              xtilt: p.xtilt ?? 0,
              ytilt: p.ytilt ?? 0,
              timeMs: p.timeMs ?? 0,
            })),
          },
        });
        recordCommandTiming("paint.append", env);
        if (env.ok && stateRef.current.maskEditor) controllerRef.current?.invalidateAll(origin);
        else if (env.ok && env.data?.dirtyRegions) {
          controllerRef.current?.invalidateDirtyRegions(env.data.dirtyRegions, {
            document: origin.document,
            incarnation: origin.incarnation,
          });
        }
      },
      onStrokeCommit: async (recordedPoints?: PaintCoord[]) => {
        const st = stateRef.current;
        const strokeId = activeStrokeIdRef.current;
        const origin =
          activeStrokeOriginRef.current ??
          (st.doc
            ? {
                document: st.doc.document,
                incarnation: st.doc.incarnation,
                session: st.doc.session,
              }
            : null);
        activeStrokeIdRef.current = null;
        activeStrokeOriginRef.current = null;
        if (!origin || !strokeId) return;
        const originDoc =
          latestSnapshotByDocRef.current.get(origin.document) ??
          tabsRef.current.find((t) => t.snapshot.document === origin.document)?.snapshot ??
          st.doc;

        const replicas = originDoc && recordedPoints
          ? buildStrokeReplicas(recordedPoints, originDoc, st)
          : [];

        const commitArgs: Record<string, unknown> = { strokeId };
        if (replicas.length > 0) {
          commitArgs.replicas = replicas;
        }
        const env = await docCommand<{
          snapshot: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("paint.commit", {
          expectedSession: requireWorkerSession(origin),
          document: origin.document,
          incarnation: origin.incarnation,
          arguments: commitArgs,
        }).catch((err) => ({
          ok: false as const,
          error: { code: "IPC_ERROR", message: String(err) },
        }));
        recordCommandTiming("paint.commit", env as Envelope<unknown>);
        if (!env.ok || !env.data?.snapshot) {
          // If commit failed before the worker closed the active stroke (e.g. FRAME_TOO_LARGE
          // or transport error), send paint.cancel so the document is never stuck in BUSY_INTERACTION.
          if (env.error?.code !== "STALE_INTERACTION") {
            void docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
              "paint.cancel",
              {
                expectedSession: requireWorkerSession(origin),
                document: origin.document,
                incarnation: origin.incarnation,
                arguments: { strokeId },
              }
            )
              .then((cEnv) => {
                if (cEnv.ok && cEnv.data?.snapshot) {
                  applySnapshot(cEnv.data.snapshot, cEnv.data.dirtyRegions);
                }
              })
              .catch(() => {});
          }
          handleProtocolFailure("paint.commit", env as Envelope<unknown>);
          return;
        }
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);

        // If an active selection exists and the ENTIRE committed stroke never intersected it,
        // give a helpful coach banner with 1-click Deselect / Invert!
        const sel = st.maskEditor?.channelId === "selection" ? undefined : originDoc?.selection;
        if (sel && !sel.empty && recordedPoints && recordedPoints.length > 0) {
          const margin = st.brushSize * 0.5;
          const touched = recordedPoints.some(
            (pt) =>
              pt.x + margin >= sel.x &&
              pt.x - margin <= sel.x + sel.width &&
              pt.y + margin >= sel.y &&
              pt.y - margin <= sel.y + sel.height
          );
          if (!touched) {
            setUnstuckNotice({
              id: "outside-selection",
              tone: "warning",
              title: "Your stroke fell outside the active selection.",
              detail: "Only pixels inside the marching-ants outline can be painted right now.",
              actions: [
                {
                  label: "Deselect",
                  primary: true,
                  onClick: () => {
                    setUnstuckNotice(null);
                    void stateRef.current.selectAction("select.clear");
                  },
                },
                {
                  label: "Invert Selection",
                  onClick: () => {
                    setUnstuckNotice(null);
                    void stateRef.current.selectAction("select.invert");
                  },
                },
              ],
            });
          }
        }
        announce("Brush stroke committed");
        // Pillar 6: Live AI Sketch / ControlNet auto-trigger when painting on the marked Sketch Guide layer
        const sk = liveSketchRef.current;
        if (sk?.enabled && sk.autoRefresh && st.activeTarget?.layerId === sk.layerId) {
          setInlineAiScope("layer");
          setInlineAiOpen(true);
          announce("Sketch updated — ready for Live AI render");
        }
      },
      onStrokeCancel: async () => {
        const st = stateRef.current;
        const strokeId = activeStrokeIdRef.current;
        const origin =
          activeStrokeOriginRef.current ??
          (st.doc
            ? {
                document: st.doc.document,
                incarnation: st.doc.incarnation,
                session: st.doc.session,
              }
            : null);
        activeStrokeIdRef.current = null;
        activeStrokeOriginRef.current = null;
        if (!origin || !strokeId) return;
        const env = await docCommand<{
          snapshot: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("paint.cancel", {
          expectedSession: requireWorkerSession(origin),
          document: origin.document,
          incarnation: origin.incarnation,
          arguments: { strokeId },
        });
        recordCommandTiming("paint.cancel", env);
        if (env.ok && env.data?.snapshot) {
          applySnapshot(env.data.snapshot, env.data.dirtyRegions);
          if (st.maskEditor) controllerRef.current?.invalidateAll(origin);
          announce("Brush stroke canceled");
        }
      },
    });

    controllerRef.current = ctrl;
    ctrl.setShowLayerBoundary(stateRef.current.prefs.showLayerBoundary);
    return () => {
      ctrl.destroy();
      controllerRef.current = null;
    };
  }, [
    setBrushHardness,
    setBrushSize,
    setCloneSource,
    setCropRect,
    setDraftPathPoints,
    announce, applySnapshot, handleProtocolFailure, recordCommandTiming]);

  useEffect(() => {
    controllerRef.current?.setTool(tool);
  }, [tool]);

  useEffect(() => {
    controllerRef.current?.setBackdrop(backdrop, garmentHex);
  }, [backdrop, garmentHex]);

  useEffect(() => {
    if (tool !== "refine-edge" && maskEditor?.channelId !== "selection" && doc?.selection && !doc.selection.empty) {
      controllerRef.current?.setSelectionRect({
        x: doc.selection.x,
        y: doc.selection.y,
        width: doc.selection.width,
        height: doc.selection.height,
        contours: doc.selection.contours,
      });
    } else {
      controllerRef.current?.setSelectionRect(null);
    }
  }, [doc?.selection, maskEditor?.channelId, tool]);

  useEffect(() => {
    controllerRef.current?.setBrushSize(brushSize);
  }, [brushSize]);

  useEffect(() => {
    controllerRef.current?.setBrushHardness(brushHardness, false);
  }, [brushHardness]);

  useEffect(() => {
    controllerRef.current?.setCloneAligned(cloneAligned);
  }, [cloneAligned]);

  useEffect(() => {
    controllerRef.current?.setSamplePrevColor(brushColor);
  }, [brushColor]);

  useEffect(() => {
    document.documentElement.dataset.reducedGlass = reducedGlass ? "1" : "0";
    try {
      window.localStorage.setItem("neuralchroma:reducedGlass", reducedGlass ? "1" : "0");
    } catch {
      // ignore
    }
  }, [reducedGlass]);

  useEffect(() => {
    const onTrackPointer = (e: PointerEvent) => {
      lastCursorClientRef.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener("pointermove", onTrackPointer, { passive: true });
    return () => window.removeEventListener("pointermove", onTrackPointer);
  }, []);

  // Keep canvas not-allowed cursor synchronized when active layer/mask cannot be painted/filled
  useEffect(() => {
    if (maskEditor || !doc || !activeLayer || !activeTarget) {
      controllerRef.current?.setPaintBlocked(false);
      return;
    }
    const isMask = activeTarget.component === "mask";
    const blocked =
      !activeLayer.visible ||
      (isMask ? activeLayer.maskLockContent : activeLayer.lockContent) ||
      (!isMask && (activeLayer.kind !== "layer" || !!activeLayer.adjustment)) ||
      (!isMask && tool === "eraser" && activeLayer.hasAlpha === false);
    controllerRef.current?.setPaintBlocked(blocked);
  }, [
    maskEditor,
    doc,
    activeLayer?.id,
    activeLayer?.visible,
    activeLayer?.lockContent,
    activeLayer?.maskLockContent,
    activeLayer?.kind,
    activeLayer?.adjustment,
    activeLayer?.hasAlpha,
    activeTarget?.component,
    tool,
  ]);

  useEffect(() => {
    controllerRef.current?.setViewportInsets(
      focusMode
        ? { left: 24, right: 24, top: 62, bottom: 72 }
        : {
            left: panelVisibility.toolDock ? 78 : 24,
            right: panelVisibility.inspector ? prefs.inspectorWidth + 28 : 24,
            top: 64,
            bottom: panelVisibility.toolHud ? 74 : 28,
          }
    );
  }, [focusMode, panelVisibility, prefs.inspectorWidth]);

  useEffect(() => {
    controllerRef.current?.setMoveTargetMode(moveTargetMode);
  }, [moveTargetMode]);

  useEffect(() => {
    controllerRef.current?.setShapeConfig(shapeConfig);
  }, [shapeConfig]);

  useEffect(() => {
    if (!doc) {
      controllerRef.current?.setLayerBoxes([]);
      return;
    }
    const boxes: CanvasLayerBox[] = flattenLayers(doc.layers).map(({ layer }) => ({
      id: layer.id,
      name: layer.name,
      kind: layer.kind,
      x: layer.offsetX,
      y: layer.offsetY,
      width: layer.width,
      height: layer.height,
      locked: layer.lockContent && !layer.smartObject && !layer.fillSource,
      visible: layer.visible,
    }));
    controllerRef.current?.setLayerBoxes(boxes);
  }, [doc?.layers]);

  useEffect(() => {
    const curKey = doc ? checkpointKey(doc) : null;
    const isSameDocResize = curKey !== null && curKey === lastViewportDocKeyRef.current;
    lastViewportDocKeyRef.current = curKey;

    if (isSameDocResize && doc) {
      // Crop or canvas resize on the SAME open document: fit cleanly to new canvas dimensions
      // and clear any stale pre-crop saved viewport so camera never snaps back!
      controllerRef.current?.setDocument(doc, true);
      setTabs((prev) =>
        prev.map((tab) =>
          tab.snapshot.document === doc.document && tab.viewport
            ? { ...tab, viewport: undefined }
            : tab
        )
      );
      return;
    }

    const savedVp = activeTab?.viewport;
    controllerRef.current?.setDocument(doc, !savedVp);
    if (savedVp && doc) {
      controllerRef.current?.setViewportSnapshot(savedVp);
    }
  }, [doc?.session, doc?.document, doc?.incarnation, doc?.width, doc?.height]);

  useEffect(() => {
    controllerRef.current?.syncDocumentSnapshot(doc);
    controllerRef.current?.setMaskView(maskEditor ?? (tool === "refine-edge" && !doc?.selection?.empty
      ? { channelId: "selection", grayscale: false, opacity: 0.48 } : undefined));
    if (channelsDialog && (!doc || channelsDialog.key !== checkpointKey(doc))) setChannelsDialog(null);
  }, [doc, maskEditor, channelsDialog, tool]);

  useEffect(() => {
    controllerRef.current?.setSelectionBrush(edgeSize, edgeRadius);
  }, [edgeSize, edgeRadius]);

  useEffect(() => {
    controllerRef.current?.setSelectionGuide(null);
    guideRef.current = null;
    if (!doc || (tool !== "magnetic-lasso" && tool !== "object-select")) return;
    let stale = false;
    setGuideStatus("loading");
    const pending = readSelectionGuide(doc, tool).catch(() => null);
    guideRef.current = pending;
    void pending.then(guide => {
      if (stale) return;
      controllerRef.current?.setSelectionGuide(guide);
      setGuideStatus(guide ? "ready" : "unavailable");
    });
    return () => { stale = true; };
  }, [tool, doc?.session, doc?.incarnation, doc?.document, doc?.revision]);

  useEffect(() => {
    if (activeLayer) {
      controllerRef.current?.setActiveLayerMeta(
        activeLayer.id,
        {
          x: activeLayer.offsetX,
          y: activeLayer.offsetY,
          width: activeLayer.width,
          height: activeLayer.height,
        },
        activeLayer.kind === "layer" || activeLayer.kind === "link" || activeLayer.kind === "text"
      );
    } else {
      controllerRef.current?.setActiveLayerMeta(null, null, false);
    }
  }, [
    activeLayer?.id,
    activeLayer?.kind,
    activeLayer?.offsetX,
    activeLayer?.offsetY,
    activeLayer?.width,
    activeLayer?.height,
  ]);

  // Recovery discovery verifies every checkpoint and its source on disk.
  // Only the welcome screen needs this list. Never rescan it per autosave.
  const showingWelcome = !doc;
  useEffect(() => {
    if (!showingWelcome || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    let cancelled = false;
    void listRecoverable()
      .then((entries) => { if (!cancelled) setRecoverable(entries); })
      .catch((err) => {
        if (!cancelled) setBanner({ severity: "warning", message: `Could not check for unsaved projects. ${err}` });
      });
    return () => { cancelled = true; };
  }, [showingWelcome]);

  // Initial host + workspace prefs + Safe Mode
  useEffect(() => {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) {
      setMcpServers(BROWSER_PREVIEW_MCP_SERVERS);
      return;
    }
    void getSafeModeStatus()
      .then((sm) => setSafeMode(sm))
      .catch(() => {});
    void refreshWorkerStatus().then(() => {
      void markStartupHealthy()
        .then((sm) => setSafeMode(sm))
        .catch(() => {});
    });
    void getDefaultFixtures()
      .then((fx) => setFixtures(fx))
      .catch(() => {});
    void getWorkspacePrefs()
      .then((loaded) =>
        setPrefs({
          ...loaded,
          recentFiles: loaded.recentFiles.filter((r) => !isInternalRecoveryPath(r.path)),
        })
      )
      .then(() => setPrefsLoaded(true))
      .catch(() => {});
    void listExportRecipes()
      .then((list) => setRecipes(list))
      .catch(() => {});
    void getAssistConfig()
      .then((cfg) => setAssistConfig(cfg))
      .catch(() => {});
    void listMcpServers()
      .then((srvs) => setMcpServers(srvs))
      .catch(() => {});
    void docCommand<{ fonts: string[] }>("text.listFonts")
      .then((res) => {
        if (res.ok && res.data?.fonts) {
          setAvailableFonts(res.data.fonts);
        }
      })
      .catch(() => {});
  }, [refreshWorkerStatus]);

  useEffect(() => {
    document.documentElement.lang = activeLocale;
  }, [activeLocale]);

  // Keep History Timeline synchronized only when History tab is active
  useEffect(() => {
    if (!doc || bottomTab !== "history") {
      if (!doc) setHistoryTimeline({ undo: [], redo: [] });
      return;
    }
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) {
      setHistoryTimeline({
        undo: [
          { steps: 1, label: "Drop Shadow" },
          { steps: 2, label: "Accent Badge Shape" },
          { steps: 3, label: "Studio Headline Type" },
          { steps: 4, label: "Color Balance +0.4 EV" },
        ],
        redo: [{ steps: 1, label: "Lens Vignette" }],
      });
      return;
    }
    let cancelled = false;
    void docCommand<HistoryTimelineData>("history.list", {
      ...boundDocument(doc),
    })
      .then((res) => {
        if (!cancelled && res.ok && res.data) {
          setHistoryTimeline(res.data);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [doc?.document, doc?.incarnation, doc?.revision, bottomTab]);

  // Auto-dismiss transient non-blocking info notices without action buttons
  useEffect(() => {
    if (
      !banner ||
      banner.severity !== "info" ||
      banner.unlockTarget ||
      banner.addAlphaLayerId ||
      banner.offerSaveCopy ||
      banner.openDocId ||
      banner.visionConflict ||
      banner.mcpStalePlacement
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      setBanner((cur) => (cur === banner ? null : cur));
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [banner]);

  // Close Adjustment Layer popover on outside pointerdown or Escape (capture-phase, no canvas leak)
  useEffect(() => {
    if (!adjMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (adjMenuRef.current?.contains(target)) return;
      if (adjTriggerRef.current?.contains(target)) return;
      setAdjMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.hasAttribute("data-neural-guide")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setAdjMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [adjMenuOpen]);

  // Ensure ToolDockTooltip never sticks open on window blur or outside pointerdown
  useEffect(() => {
    if (!hoveredTool) return;
    const clear = () => setHoveredTool(null);
    window.addEventListener("blur", clear);
    window.addEventListener("pointerdown", clear, true);
    return () => {
      window.removeEventListener("blur", clear);
      window.removeEventListener("pointerdown", clear, true);
    };
  }, [hoveredTool]);

  // Reset HDR HUD dismissal when switching documents
  useEffect(() => {
    setHdrHudDismissed(false);
  }, [activeDocId]);

  // Poll background local assistance jobs only while one is running (zero background probes when idle/disabled)
  useEffect(() => {
    if (!assistConfig.enabled) return;
    const hasRunning = assistJobs.some(
      (j) => j.state === "running" || j.state === "queued"
    );
    if (!hasRunning && !assistOpen) return;
    const id = window.setInterval(() => {
      void listAssistJobs()
        .then(setAssistJobs)
        .catch(() => {});
    }, 600);
    return () => window.clearInterval(id);
  }, [assistConfig.enabled, assistJobs, assistOpen]);

  // D1 fix: sync dirty tab count to native Tauri quit/close guard + browser beforeunload + handle app-close-requested
  const pendingAppExitRef = useRef(false);

  useEffect(() => {
    const dirtyCount = tabs.filter(
      (t) => t.snapshot.dirty || t.recoveredFromCheckpoint || t.uncertainDirty
    ).length;
    void setDirtyDocsCount(dirtyCount);
    const onBeforeUnload = (ev: BeforeUnloadEvent) => {
      if (dirtyCount > 0) {
        ev.preventDefault();
        ev.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [tabs]);

  useEffect(() => {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) return;
    let unlisten: (() => void) | null = null;
    type PendingDocument = Pick<DocumentSnapshot, "session" | "document" | "incarnation" | "exchangeSeq">;
    void listen<PendingDocument[]>("app-close-requested", ({ payload }) => {
      for (const target of payload) markDocumentUncertain(target, target.exchangeSeq);
      const firstDirty = dirtySmartContents(tabsRef.current) ?? tabsRef.current.find(
        (t) => t.snapshot.dirty || t.recoveredFromCheckpoint || t.uncertainDirty
      );
      if (!firstDirty) {
        if (!payload.length) void confirmAppExit();
        return;
      }
      pendingAppExitRef.current = true;
      switchActiveTabRef.current(firstDirty.snapshot.document);
      setPendingCloseKey(checkpointKey(firstDirty.snapshot));
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      if (unlisten) unlisten();
    };
  }, [markDocumentUncertain]);

  // D6 / M7 fix: continuous 15-second max-interval checkpointing across ALL dirty tabs,
  // keyed by (session, document, incarnation) with bounded retry backoff on transient errors.
  useEffect(() => {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) return;
    const publishDirty = () => {
      if (restartingWorkerRef.current) return;
      const dirtyTabs = tabsRef.current.filter((t) =>
        checkpointsRef.current.shouldPublish(t) && !checkpointsRef.current.pending.has(checkpointKey(t.snapshot))
      );
      for (const tab of dirtyTabs) {
        const s = tab.snapshot;
        if (blendPreviewsRef.current.has(s)) continue;
        // Skip autosave for the active document while an interactive stroke, slider gesture,
        // or live filter preview is open so 15s checkpointing never collides with BUSY_INTERACTION!
        if (
          s.document === activeDocIdRef.current &&
          (activeStrokeIdRef.current !== null ||
            controllerRef.current?.hasActivePaintInteraction() ||
            opacityGestureRef.current !== null ||
            blurPreviewRef.current !== null ||
            pendingInteractionCountRef.current > 0)
        ) {
          continue;
        }
        checkpointTab(tab);
      }
    };
    const interval = window.setInterval(publishDirty, 15000);
    // Also protect a recent edit before the next tick when switching apps.
    // The existing per-document guards skip gestures and coalesce repeats.
    const onHidden = () => { if (document.hidden) publishDirty(); };
    window.addEventListener("blur", publishDirty);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("blur", publishDirty);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [checkpointTab]);

  const closeAllPopovers = useCallback(
    (
      except?:
        | "color"
        | "workspace"
        | "histogram"
        | "adj"
        | "layerMenu"
        | "canvasMenu"
        | "radial"
    ) => {
      if (except !== "color") setColorPickerOpen(false);
      if (except !== "workspace") setWorkspaceMenuOpen(false);
      if (except !== "histogram") setHistogramOpen(false);
      if (except !== "adj") setAdjMenuOpen(false);
      if (except !== "layerMenu") setLayerContextMenu(null);
      if (except !== "canvasMenu") setContextMenu(null);
      if (except !== "radial") setRadialPalettePos(null);
    },
    []
  );

  const switchActiveTab = useCallback(
    (nextDocId: string | null) => {
      const curDocId = activeDocIdRef.current ?? stateRef.current.doc?.document ?? null;
      if (curDocId === nextDocId) return;
      tabSwitchGenRef.current += 1;
      nudgeQueueRef.current.items = [];
      restorePreMaskColorsIfNeeded();

      // Save outgoing tab's camera & backdrop state so switching tabs never resets zoom/pan!
      if (curDocId) {
        const vpSnap = controllerRef.current?.getViewportSnapshot();
        const curBackdrop = backdrop;
        setTabs((prev) =>
          prev.map((tab) =>
            tab.snapshot.document === curDocId
              ? { ...tab, viewport: vpSnap ?? tab.viewport, backdrop: curBackdrop }
              : tab
          )
        );
      }

      // Abort/clear document-scoped ephemeral state so nothing leaks across tabs
      controllerRef.current?.cancelActiveGesture();
      if (activeStrokeIdRef.current || controllerRef.current?.hasActivePaintInteraction()) {
        const oldStrokeId = activeStrokeIdRef.current;
        const oldOrigin = activeStrokeOriginRef.current;
        activeStrokeIdRef.current = null;
        activeStrokeOriginRef.current = null;
        void controllerRef.current?.cancelActiveStroke();
        const oldTab = curDocId
          ? tabsRef.current.find((t) => t.snapshot.document === curDocId)
          : null;
        const cancelTarget =
          oldOrigin ??
          (oldTab
            ? {
                document: oldTab.snapshot.document,
                incarnation: oldTab.snapshot.incarnation,
                session: oldTab.snapshot.session,
              }
            : null);
        if (cancelTarget && oldStrokeId) {
          void docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
            "paint.cancel",
            {
              expectedSession: requireWorkerSession(cancelTarget),
              document: cancelTarget.document,
              incarnation: cancelTarget.incarnation,
              arguments: { strokeId: oldStrokeId },
            }
          )
            .then((env) => {
              if (env.ok && env.data?.snapshot) {
                applySnapshot(env.data.snapshot, env.data.dirtyRegions);
              }
            })
            .catch(() => {});
        }
      }
      const outgoing = tabsRef.current.find((t) => t.snapshot.document === curDocId)?.snapshot;
      if (outgoing && blendPreviewsRef.current.has(outgoing)) {
        blendPreviewsRef.current.restore(outgoing);
        void drainBlendModeHoverQueue();
      }
      if (blurPreviewRef.current) {
        const prevBp = blurPreviewRef.current;
        prevBp.pending = null;
        blurPreviewRef.current = null;
        setBlurPreview(null);
        controllerRef.current?.setDirectHandle(null);
        void docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
          "filter.previewAbort",
          {
            expectedSession: requireWorkerSession(prevBp.origin),
            document: prevBp.origin.document,
            incarnation: prevBp.origin.incarnation,
            arguments: { previewId: prevBp.previewId },
          }
        )
          .then((env) => {
            if (env.ok && env.data?.snapshot) {
              applySnapshot(env.data.snapshot, env.data.dirtyRegions);
            }
          })
          .catch(() => {});
      }
      if (opacityGestureRef.current) {
        const prevOp = opacityGestureRef.current;
        // BLOCKER fix: mark canceling & clear pendingValue BEFORE nulling the ref so any
        // in-flight commitOpacityGesture loop exits cleanly instead of spinning forever!
        prevOp.canceling = true;
        prevOp.pendingValue = null;
        opacityGestureRef.current = null;
        opacityPendingPreBeginRef.current = null;
        setOpacityDraft(null);
        void docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
          "opacity.cancel",
          {
            expectedSession: requireWorkerSession(prevOp.origin),
            document: prevOp.origin.document,
            incarnation: prevOp.origin.incarnation,
            arguments: { gestureId: prevOp.gestureId },
          }
        )
          .then((env) => {
            if (env.ok && env.data?.snapshot) {
              applySnapshot(env.data.snapshot, env.data.dirtyRegions);
            }
          })
          .catch(() => {});
      } else {
        opacityPendingPreBeginRef.current = null;
      }
      setCropRect(null);
      controllerRef.current?.setCropRect(null);
      setDraftPathPoints([]);
      controllerRef.current?.setDraftPathPoints([]);
      setInlineTextEditId(null);
      freshTextLayerIdRef.current = null;
      setSplitCompareActive(false);
      controllerRef.current?.setSplitCompare(false);
      setCloneSource(null);
      controllerRef.current?.setCloneSource(null);
      setUnstuckNotice(null);
      setSampledColor(null);
      setLayerStylesTargetId(null);
      setPendingDropPaths([]);
      soloRestoreRef.current = null;
      closeAllPopovers();

      // Restore incoming tab's rotation/mirror & backdrop
      const nextTab = nextDocId
        ? tabsRef.current.find((t) => t.snapshot.document === nextDocId)
        : null;
      if (nextTab?.importWarning) setBanner((current) => nextBannerOnTabSwitch(current, nextTab.importWarning));
      if (nextTab?.viewport) {
        setViewRotationDeg(nextTab.viewport.viewRotationDeg);
        setViewMirroredX(nextTab.viewport.viewMirroredX);
      } else {
        setViewRotationDeg(0);
        setViewMirroredX(false);
      }
      if (nextTab?.backdrop) {
        setBackdrop(nextTab.backdrop);
      }
      activeDocIdRef.current = nextDocId;
      const workerSession = nextTab?.snapshot.session ?? outgoing?.session;
      if (workerSession && (nextTab || !nextDocId)) void agentSetActiveDoc(
        workerSession,
        nextTab?.snapshot.document ?? null,
        nextTab?.snapshot.incarnation ?? null,
        nextTab?.target?.layerId ?? null
      ).catch(() => {});
      setActiveDocId(nextDocId);
    },
    [
      setCloneSource,
      setCropRect,
      setDraftPathPoints,
      setSampledColor,
    applySnapshot, backdrop, closeAllPopovers, drainBlendModeHoverQueue, restorePreMaskColorsIfNeeded]
  );
  switchActiveTabRef.current = switchActiveTab;

  // Document lifecycle
  const addRecentFile = useCallback(
    (path: string, name: string) => {
      if (!path || isInternalRecoveryPath(path)) return;
      updatePrefs((prev) => {
        if (!prev.recentEnabled) return prev;
        const filtered = prev.recentFiles.filter(
          (r) => r.path !== path && !isInternalRecoveryPath(r.path)
        );
        return {
          ...prev,
          recentFiles: [
            { path, name, lastOpenedMs: Date.now() },
            ...filtered,
          ].slice(0, 12),
        };
      });
    },
    [updatePrefs]
  );

  const openAnyPath = useCallback(
    async (path: string, opts?: {
      preserveBusy?: boolean;
      smartParent?: OpenTab["smartParent"];
      reopening?: boolean;
      fromClipboard?: boolean;
      versionLabel?: string;
      onImportWarning?: (warning: ImportWarning) => void;
      recovery?: { entry: RecoveryEntry; suggestedSavePath?: string; displayName?: string };
    }): Promise<boolean> => {
      if (!opts?.onImportWarning) setBanner((current) => nextBannerOnTabSwitch(current, null));
      // A raster or layered import has no project path until its first Save As.
      const existingTab = path && !opts?.reopening && !opts?.versionLabel && !opts?.fromClipboard && !opts?.recovery && !isInternalRecoveryPath(path)
        ? tabsRef.current.find(({ snapshot }) => {
            const current = latestDocument(snapshot, latestSnapshotByDocRef.current);
            return current.path ? current.path === path
              : current.imported && current.importedPath === path && !isInternalStagingPath(path);
          })
        : undefined;
      if (existingTab) {
        switchActiveTab(existingTab.snapshot.document);
        if (existingTab.importWarning) {
          if (opts?.onImportWarning) opts.onImportWarning(existingTab.importWarning);
          else setBanner((current) => nextBannerOnTabSwitch(current, existingTab.importWarning));
        }
        announce(`Switched to open document ${existingTab.snapshot.name}`);
        return true;
      }

      const route = opts?.recovery || opts?.versionLabel ? "project" : imageOpenRoute(path);
      const isExternal = route === "external";
      const isRaster = route !== "project";

      setBusyCmd(true);
      let stagedPaths: string[] = [];
      try {
        let importPath = path;
        let importedFormatLabel = "";
        let externalWarnings: string[] = [];
        let importWarning: ImportWarning | undefined;
        let extResForRaster: ExternalImportResult | null = null;

        if (isExternal) {
          const extRes = await importExternalImage(path);
          stagedPaths = stagedImportFiles(extRes, path);
          extResForRaster = extRes;
          importedFormatLabel = extRes.formatLabel;
          externalWarnings = extRes.warnings ?? [];
          if (extRes.kind === "psd-layers" && extRes.layers.length > 0) {
            const createArgs: Record<string, unknown> = {
              name: extRes.name,
              width: Math.max(1, extRes.width),
              height: Math.max(1, extRes.height),
              background: "transparent",
              precision:
                extRes.bitDepth === 16
                  ? "u16-non-linear"
                  : extRes.bitDepth === 32
                  ? "float-linear"
                  : "u8-non-linear",
            };
            if (typeof extRes.dpiX === "number" && extRes.dpiX >= 1 && extRes.dpiX <= 2400) {
              createArgs.resolutionX = extRes.dpiX;
            }
            if (typeof extRes.dpiY === "number" && extRes.dpiY >= 1 && extRes.dpiY <= 2400) {
              createArgs.resolutionY = extRes.dpiY;
            }
            const created = await docCommand<{
              document: string;
              incarnation: number;
              snapshot: DocumentSnapshot;
            }>("document.create", {
              arguments: createArgs,
            });
            if (!created.ok || !created.data?.snapshot) {
              handleProtocolFailure("document.create", created);
              return false;
            }
            const { document, incarnation, snapshot } = created.data;
            const { snapshot: latestSnap, banner } = await openPsdLayers(
              (command, args) => docCommand<PlacementResult>(command, {
                expectedSession: requireWorkerSession(snapshot), document, incarnation, arguments: args,
              }),
              snapshot, path, extRes
            );
            const defaultLayer = pickDefaultLayer(latestSnap.layers);
            const initialTarget: ActiveTarget | null = defaultLayer
              ? { layerId: defaultLayer.id, component: "layer" }
              : null;
            setTabs((prev) => [
              ...prev,
              {
                snapshot: opts?.smartParent ? { ...latestSnap, name: opts.smartParent.name } : latestSnap,
                smartParent: opts?.smartParent,
                displayNameOverride: opts?.smartParent?.name,
                importWarning: banner.severity === "warning" ? banner : undefined,
                target: initialTarget,
                selectedIds: initialTarget ? [initialTarget.layerId] : [],
                selectedFilterId: null,
                recoveryKey: makeRecoveryKey(),
              },
            ]);
            switchActiveTab(latestSnap.document);
            if (!opts?.smartParent && !isInternalRecoveryPath(path)) {
              addRecentFile(path, latestSnap.name);
            }
            if (!opts?.onImportWarning) setBanner((current) => nextBannerOnTabSwitch(current, banner));
            else if (banner.severity === "warning") opts.onImportWarning(banner);
            announce(`Imported multi-layer PSD ${latestSnap.name} with ${extRes.layers.length} layers`);
            return true;
          }
          if (extRes.rasterPath) {
            importPath = extRes.rasterPath;
          }
        }

        const cmd = isRaster ? "document.importImage" : "document.open";
        const env = await docCommand<OpenResponse>(cmd, {
          arguments: { path: importPath, ...(opts?.versionLabel?{asCopy:true}:{}) },
        });
        recordCommandTiming(cmd, env);
        await refreshWorkerStatus();
        const opened = openedSnapshot(env, importPath);
        if (!opened) {
          handleProtocolFailure(cmd, env);
          return false;
        }
        let snap = opened;
        if (extResForRaster) {
          const imported = await finishRasterImport(
            (command, args) => docCommand<PlacementResult>(command, {
              expectedSession: requireWorkerSession(snap), document: snap.document, incarnation: snap.incarnation, arguments: args,
            }),
            snap, path, extResForRaster, externalWarnings
          );
          snap = imported.snapshot;
          importWarning = imported.importWarning;
        } else if (opts?.fromClipboard) {
          const target = boundDocument(snap);
          const detached = await docCommand<{ snapshot: DocumentSnapshot }>("document.finalizeImport", {
            ...target, arguments: { sourcePath: "" },
          });
          if (!detached.ok || !detached.data?.snapshot?.dirty) {
            await docCommand("document.close", target).catch(() => {});
            handleProtocolFailure("document.finalizeImport", detached);
            return false;
          }
          snap = detached.data.snapshot;
        }
        if (isRaster && !extResForRaster) importWarning = rasterImportWarning(snap);
        if (snap.oversizedSnapshot) {
          const compatibility = snap.compatibility;
          const warning = compatibility?.protectedOpen || compatibility?.canDisplayFaithfully === false
            ? ["Compatibility warning.", compatibility.protectedOpen ? "Protected document. Save a converted copy." : "",
               !compatibility.canDisplayFaithfully ? "Appearance may differ." : "",
               ...compatibility.issues.map((issue) => issue.summary)].filter(Boolean).join(" ")
            : snap.warnings[0] ?? "Layer metadata exceeds the response limit. Canvas, save, export and recovery remain available.";
          importWarning = { severity: "warning", message: warning };
        }
        const defaultLayer = pickDefaultLayer(snap.layers);
        const initialTarget: ActiveTarget | null = defaultLayer
          ? { layerId: defaultLayer.id, component: "layer" }
          : null;

        const recovery = opts?.recovery;
        const openedFromRecovery = !!recovery || isInternalRecoveryPath(snap.path);
        const displayName = opts?.versionLabel || opts?.smartParent?.name || recovery?.entry.displayName || recovery?.displayName || undefined;
        if (recovery || opts?.versionLabel) snap = { ...snap, name: displayName || snap.name, dirty: true };
        const newTab: OpenTab = {
          smartParent: opts?.smartParent,
          snapshot: opts?.smartParent ? { ...snap, name: opts.smartParent.name } : snap,
          importWarning,
          target: initialTarget,
          selectedIds: initialTarget ? [initialTarget.layerId] : [],
          selectedFilterId: null,
          recoveryKey: recovery?.entry.docKey ?? makeRecoveryKey(),
          openedCheckpoint: recovery?.entry,
          suggestedSavePath: recovery?.suggestedSavePath ?? recovery?.entry.sourcePath,
          displayNameOverride: displayName,
          recoveredFromCheckpoint: openedFromRecovery,
          recoveredRevision: openedFromRecovery ? snap.revision : undefined,
        };
        setTabs((prev) => [...prev, newTab]);
        if (opts?.fromClipboard || opts?.versionLabel) {
          latestSnapshotByDocRef.current.set(snap.document, snap);
          checkpointTab(newTab);
        }
        switchActiveTab(snap.document);
        if (!openedFromRecovery && !opts?.fromClipboard && !opts?.versionLabel && !opts?.smartParent) {
          addRecentFile(path, snap.name);
        }
        if (!isRaster && !snap.oversizedSnapshot && snap.warnings.length > 0) {
          setDialogs({ compatOpen: true });
        }
        if (importWarning) {
          if (opts?.onImportWarning) opts.onImportWarning(importWarning);
          else setBanner((current) => nextBannerOnTabSwitch(current, importWarning));
        }
        announce(
          `${isRaster ? "Imported" : "Opened"} ${snap.name}${
            importedFormatLabel ? ` (${importedFormatLabel})` : ""
          }`
        );
        return true;
      } catch (err) {
        setBanner({ severity: "error", message: String(err) });
        return false;
      } finally {
        if (stagedPaths.length) void cleanupExternalImportFiles(stagedPaths);
        if (!opts?.preserveBusy) {
          setBusyCmd(false);
        }
      }
    },
    [
      addRecentFile,
      announce,
      checkpointTab,
      handleProtocolFailure,
      recordCommandTiming,
      refreshWorkerStatus,
      switchActiveTab,
    ]
  );

  const openPaths = useCallback(async (paths: string[]) => {
    if (paths.length > 1) setBanner((current) => nextBannerOnTabSwitch(current, null));
    const summary = await openMultiplePaths(paths, openAnyPath);
    if (summary) {
      setBanner((current) => nextBannerOnTabSwitch(current, current?.severity === "error" ? {
        ...current,
        message: `${current.message} · ${summary.message}`,
        details: [current.details ?? current.message, summary.details].join("\n\n"),
        importWarnings: summary.importWarnings,
      } : summary));
    }
  }, [openAnyPath]);


  const handleCreateDocument = useCallback(
    async (req: CreateDocumentRequest) => {
      const isTauri =
        typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
      if (!isTauri) {
        // Clean UI preview snapshot when viewed outside native Tauri desktop shell
        const previewDocId = `preview-${Date.now()}`;
        const previewSnap: DocumentSnapshot = {
          document: previewDocId,
          incarnation: 1,
          revision: 1,
          path: "",
          name: req.name || "Untitled Studio",
          width: req.width,
          height: req.height,
          resolutionX: req.resolutionX,
          resolutionY: req.resolutionY,
          precision: req.precision,
          colorProfile: {
            name: "GIMP built-in sRGB",
            isRgb: true,
            isLinear: false,
            isBuiltin: true,
          },
          dirty: false,
          dirtyCount: 0,
          warnings: [],
          history: {
            canUndo: true,
            undoLabel: "Paintbrush",
            canRedo: false,
            redoLabel: null,
            undoDepth: 3,
            redoDepth: 0,
          },
          layers: [
            {
              id: "preview-title",
              name: "Headline",
              kind: "text",
              visible: true,
              opacity: 1,
              mode: "normal",
              width: Math.round(req.width * 0.42),
              height: Math.round(req.height * 0.14),
              offsetX: Math.round(req.width * 0.1),
              offsetY: Math.round(req.height * 0.12),
              hasAlpha: true,
              hasMask: false,
              maskId: null,
              maskApplied: false,
              showMask: false,
              lockContent: false,
              maskLockContent: false,
              text: {
                content: "Studio Edition",
                font: "Helvetica Neue",
                fontSize: 72,
                colorHex: "#ffffff",
                lineSpacing: 4,
                letterSpacing: 1.5,
                justify: "left",
                boxMode: "dynamic",
                boxWidth: 0,
                boxHeight: 0,
                hasMarkup: false,
              },
              filters: [
                {
                  id: "preview-ds-1",
                  name: "Drop Shadow",
                  operation: "gegl:dropshadow",
                  visible: true,
                  properties: { x: 8, y: 12, radius: 18, opacity: 0.55 },
                },
              ],
              children: [],
            },
            {
              id: "preview-badge",
              name: "Accent Badge",
              kind: "layer",
              visible: true,
              opacity: 1,
              mode: "normal",
              width: Math.round(req.width * 0.24),
              height: Math.round(req.height * 0.16),
              offsetX: Math.round(req.width * 0.64),
              offsetY: Math.round(req.height * 0.14),
              hasAlpha: true,
              hasMask: false,
              maskId: null,
              maskApplied: false,
              showMask: false,
              lockContent: false,
              maskLockContent: false,
              shape: {
                kind: "rounded-rect",
                x: Math.round(req.width * 0.64),
                y: Math.round(req.height * 0.14),
                width: Math.round(req.width * 0.24),
                height: Math.round(req.height * 0.16),
                x1: Math.round(req.width * 0.64),
                y1: Math.round(req.height * 0.14),
                x2: Math.round(req.width * 0.88),
                y2: Math.round(req.height * 0.3),
                cornerRadius: 24,
                fillEnabled: true,
                fillHex: "#5ea3ff",
                strokeEnabled: true,
                strokeHex: "#ffffff",
                strokeWidth: 3,
              },
              filters: [],
              children: [],
            },
            {
              id: "preview-subject",
              name: "Subject",
              kind: "layer",
              visible: true,
              opacity: 0.92,
              mode: "normal",
              width: Math.round(req.width * 0.6),
              height: Math.round(req.height * 0.65),
              offsetX: Math.round(req.width * 0.2),
              offsetY: Math.round(req.height * 0.2),
              hasAlpha: true,
              hasMask: true,
              maskId: "preview-mask-1",
              maskApplied: true,
              showMask: false,
              lockContent: false,
              maskLockContent: false,
              filters: [
                {
                  id: "preview-fx-1",
                  name: "Gaussian Blur",
                  operation: "gegl:gaussian-blur",
                  visible: true,
                  properties: { stdDevX: 4.5, stdDevY: 4.5 },
                },
              ],
              children: [],
            },
            {
              id: "preview-bg",
              name: "Background",
              kind: "layer",
              visible: true,
              opacity: 1,
              mode: "normal",
              width: req.width,
              height: req.height,
              offsetX: 0,
              offsetY: 0,
              hasAlpha: false,
              hasMask: false,
              maskId: null,
              maskApplied: false,
              showMask: false,
              lockContent: false,
              maskLockContent: false,
              filters: [],
              children: [],
            },
          ],
          paths: [],
        };
        setTabs((prev) => [
          ...prev,
          {
            snapshot: previewSnap,
            target: { layerId: "preview-subject", component: "layer" },
            selectedIds: ["preview-subject"],
            selectedFilterId: null,
            recoveryKey: makeRecoveryKey(),
          },
        ]);
        switchActiveTab(previewDocId);
        return;
      }
      setBusyCmd(true);
      setBanner(null);
      try {
        const env = await docCommand<{ snapshot: DocumentSnapshot }>(
          "document.create",
          {
            arguments: {
              name: req.name,
              width: req.width,
              height: req.height,
              resolutionX: req.resolutionX,
              resolutionY: req.resolutionY,
              precision: req.precision,
              background: req.background,
            },
          }
        );
        recordCommandTiming("document.create", env);
        await refreshWorkerStatus();
        if (!env.ok || !env.data?.snapshot) {
          handleProtocolFailure("document.create", env);
          return;
        }
        updatePrefs((prev) => ({
          ...prev,
          lastNewDoc: {
            width: req.width,
            height: req.height,
            unit: req.unit,
            resolution: req.resolutionX,
            precision: req.precision,
            background: req.background,
          },
        }));
        let snap = env.data.snapshot;
        let colorWarning: string | undefined;
        // Apply requested color space / CMYK proof / grayscale immediately on creation
        if (req.colorSpace && req.colorSpace !== "srgb") {
          const isMode = req.colorSpace === "cmyk-proof" || req.colorSpace === "grayscale";
          const color = await docCommand<{ snapshot?: DocumentSnapshot }>(
            isMode ? "image.convertMode" : "image.colorProfile",
            {
              ...boundDocument(snap),
              arguments: isMode ? { mode: req.colorSpace } : { action: "assign", preset: req.colorSpace },
            }
          );
          if (color.ok && color.data?.snapshot) {
            snap = color.data.snapshot;
          } else {
            colorWarning = color.error?.message || `Could not apply ${req.colorSpace}.`;
          }
        }
        const def = pickDefaultLayer(snap.layers);
        const target = def ? { layerId: def.id, component: "layer" as const } : null;
        setTabs((prev) => [
          ...prev,
          {
            snapshot: snap,
            target,
            selectedIds: target ? [target.layerId] : [],
            selectedFilterId: null,
            recoveryKey: makeRecoveryKey(),
          },
        ]);
        switchActiveTab(snap.document);
        if (colorWarning) {
          const message = `Created ${snap.name} with ${snap.colorProfile?.name || "the default color profile"}. ${colorWarning}`;
          setBanner({ severity: "warning", message });
          announce(message);
        } else {
          announce(`Created ${snap.name} (${snap.width} by ${snap.height})`);
        }
      } finally {
        setBusyCmd(false);
      }
    },
    [
      announce,
      handleProtocolFailure,
      recordCommandTiming,
      refreshWorkerStatus,
      switchActiveTab,
      updatePrefs,
    ]
  );

  const handleBrowseOpen = useCallback(async () => {
    const selected = await openDialog({
      multiple: true,
      title: "Open Project or Import Image (XCF, PSD, PSB, HEIC, AVIF, SVG, PDF, RAW)",
      filters: [
        {
          name: "All Supported Formats",
          extensions: [
            "xcf", "psd", "psb", "png", "jpg", "jpeg", "webp", "tif", "tiff",
            "heic", "heif", "avif", "svg", "pdf", "gif", "bmp", "hdr", "exr",
            "dng", "cr2", "cr3", "nef", "arw", "orf", "raf",
          ],
        },
        { name: "Layered Projects (XCF / PSD / PSB)", extensions: ["xcf", "psd", "psb"] },
        { name: "Photos & Web", extensions: ["png", "jpg", "jpeg", "webp", "tif", "tiff", "heic", "heif", "avif"] },
        { name: "Vector & Print (SVG / PDF)", extensions: ["svg", "pdf"] },
        { name: "Camera RAW", extensions: ["dng", "cr2", "cr3", "nef", "arw", "orf", "raf"] },
      ],
    });
    if (selected) await openPaths(Array.isArray(selected) ? selected : [selected]);
  }, [openPaths]);

  const handleBlendModeHover = useCallback(
    (mode: string | null) => {
      const currentDoc = stateRef.current.doc ?? doc;
      if (!currentDoc) return;
      const isTauri =
        typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
      if (!isTauri) return;
      if (mode !== null) {
        if (!activeLayer) return;
        blendPreviewsRef.current.hover(currentDoc, activeLayer, mode);
      } else {
        blendPreviewsRef.current.restore(currentDoc);
      }
      void drainBlendModeHoverQueue();
    },
    [activeLayer, doc, drainBlendModeHoverQueue]
  );

  // A queued restore may still be behind a hover IPC even after pointer leave.
  const cancelBlendModePreview = useCallback(async (
    target: Pick<DocumentSnapshot, "document" | "incarnation" | "session"> | null = stateRef.current.doc
  ) => {
    if (target) blendPreviewsRef.current.restore(target);
    await drainBlendModeHoverQueue();
  }, [drainBlendModeHoverQueue]);

  const handleExportImage = useCallback(
    async (req: ExportRequest, confirmedPath?: string): Promise<boolean> => {
      if (!doc) return false;
      const stem = doc.name.replace(/\.(xcf|ps[db]|png|jpe?g|webp|tiff?|heic|pdf|hdr)$/i, "");
      const ext =
        req.format === "png8" ? "png" : req.format === "jpeg" || req.format === "cmyk-jpeg"
          ? "jpg"
          : req.format === "cmyk-tiff"
          ? "tif"
          : req.format;
      const suggested = fixtures
        ? `${fixtures.defaultSaveDir}/${stem}${req.format.startsWith("cmyk-") ? "-CMYK" : ""}.${ext}`
        : `${stem}${req.format.startsWith("cmyk-") ? "-CMYK" : ""}.${ext}`;

      const dest = confirmedPath ?? await saveDialog({
        title: `Export ${req.format.toUpperCase()} — ${doc.name}`,
        defaultPath: suggested,
        filters: [{ name: req.format.toUpperCase(), extensions: [ext] }],
      });
      if (!dest) return false;

      setBusyCmd(true);
      try {
        await cancelBlendModePreview();
        const exportRevision = latestDocument(doc, latestSnapshotByDocRef.current).revision;
        if (
          req.format === "psd" ||
          req.format === "psb" ||
          req.format === "heic" ||
          req.format === "pdf" ||
          req.format === "cmyk-tiff" ||
          req.format === "cmyk-jpeg"
        ) {
          const out = await exportExternalFormat({
            ...boundDocument(doc),
            destPath: dest,
            format: req.format,
            quality: req.quality,
            bitDepth: req.format === "psd" || req.format === "psb" ? req.bitDepth : undefined,
          });
          setExportRecords((prev) => ({
            ...prev,
            [exportRecordKey(doc)]: {
              revision: exportRevision, request: req,
              format: out.format,
              path: out.path,
            },
          }));
          const layerSuffix =
            (req.format === "psd" || req.format === "psb") && typeof out.layerCount === "number"
              ? ` · ${out.bitDepth ?? 8}-bit · ${out.layerCount} layers${out.groupCount ? `, ${out.groupCount} groups` : ""}${out.maskCount ? `, ${out.maskCount} masks` : ""}`
              : "";
          setBanner({
            severity: "info",
            message: `Exported ${out.format.toUpperCase()} (${(out.bytes / 1024).toFixed(1)} KiB${layerSuffix}) to ${out.path.split(/[\\/]/).pop()}.`,
          });
          setLastExport(req);
          announce(`Exported ${out.format.toUpperCase()}`);
          return true;
        }

        const exportArgs: Record<string, unknown> = {
          destPath: dest,
          format: req.format,
          quality: req.quality,
          matteHex: req.matteHex,
          ...req.web,
        };
        if (req.format === "png") {
          exportArgs.bitDepth = req.bitDepth === 32 ? 16 : req.bitDepth;
        } else if (req.format === "tiff") {
          exportArgs.bitDepth = req.bitDepth;
        } else if (req.format === "hdr") {
          exportArgs.bitDepth = 32;
        }
        const env = await docCommand<{
          destPath: string;
          format: string;
          width: number;
          height: number;
          bytes: number;
        }>("document.exportImage", {
          ...boundDocument(doc),
          arguments: exportArgs,
        });
        recordCommandTiming("document.exportImage", env);
        if (!env.ok || !env.data) {
          handleProtocolFailure("document.exportImage", env);
          return false;
        }
        setExportRecords((prev) => ({
          ...prev,
          [exportRecordKey(doc)]: {
            revision: exportRevision, request: req,
            format: env.data!.format,
            path: env.data!.destPath,
          },
        }));
        setBanner({
          severity: "info",
          message: `Exported ${env.data.format.toUpperCase()} (${env.data.width}×${env.data.height}, ${(
            env.data.bytes / 1024
          ).toFixed(1)} KiB) to ${env.data.destPath.split(/[\\/]/).pop()}. Save .xcf anytime to preserve layers.`,
        });
        setLastExport(req);
        announce(`Exported ${env.data.format.toUpperCase()}`);
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setBanner({
          severity: "error",
          message: `Export ${req.format.toUpperCase()} failed: ${msg}`,
        });
        announce(`Export failed: ${msg}`);
        return false;
      } finally {
        setBusyCmd(false);
      }
    },
    [cancelBlendModePreview, announce, doc, fixtures, handleProtocolFailure, recordCommandTiming]
  );

  const handleEstimateExportSize = useCallback(
    async (req: ExportRequest): Promise<number | null> => {
      if (!doc) return null;
      const isTauri =
        typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
      if (!isTauri) {
        const px = doc.width * doc.height;
        const factor =
          req.format === "png"
            ? req.bitDepth === 16
              ? 1.9
              : 0.72
            : req.format === "tiff"
            ? req.bitDepth === 16
              ? 4.2
              : 2.1
            : (req.quality / 100) * 0.24;
        return Math.max(4096, Math.round(px * factor));
      }
      const args: Record<string, unknown> = {
        format: req.format,
        quality: req.quality,
        matteHex: req.matteHex,
        ...req.web,
      };
      if (req.format === "png") {
        args.bitDepth = req.bitDepth === 32 ? 16 : req.bitDepth;
      } else if (req.format === "tiff") {
        args.bitDepth = req.bitDepth;
      } else if (req.format === "hdr") {
        args.bitDepth = 32;
      }
      const env = await docCommand<{ bytes: number }>("export.estimateSize", {
        ...boundDocument(doc),
        arguments: args,
      });
      return env.ok && env.data ? env.data.bytes : null;
    },
    [doc]
  );

  const handleOverwriteOriginal = useCallback(
    async (req: ExportRequest): Promise<boolean> => {
      const sourcePath = doc?.importedPath || (doc?.imported ? doc.path : "");
      const inferredFormat = sourceExportFormat(sourcePath);
      if (!doc?.imported || !inferredFormat) return false;
      setBusyCmd(true);
      try {
        await cancelBlendModePreview();
        const exportRevision = latestDocument(doc, latestSnapshotByDocRef.current).revision;
        const exportArgs: Record<string, unknown> = {
          destPath: sourcePath,
          format: inferredFormat,
          quality: req.quality,
          matteHex: req.matteHex,
          allowOverwriteSource: true,
        };
        if (inferredFormat === "png") {
          exportArgs.bitDepth = req.bitDepth === 32 ? 16 : req.bitDepth;
        } else if (inferredFormat === "tiff") {
          exportArgs.bitDepth = req.bitDepth;
        } else if (inferredFormat === "hdr") {
          exportArgs.bitDepth = 32;
        }
        const env = await docCommand<{
          destPath: string;
          format: string;
          width: number;
          height: number;
          bytes: number;
        }>("document.exportImage", {
          ...boundDocument(doc),
          arguments: exportArgs,
        });
        recordCommandTiming("document.exportImage", env);
        if (!env.ok || !env.data) {
          handleProtocolFailure("document.exportImage", env);
          return false;
        }
        setExportRecords((prev) => ({
          ...prev,
          [exportRecordKey(doc)]: {
            revision: exportRevision, request: req,
            format: env.data!.format,
            path: env.data!.destPath,
          },
        }));
        setBanner({
          severity: "info",
          message: `Updated ${env.data.destPath.split(/[\\/]/).pop()} (${(
            env.data.bytes / 1024
          ).toFixed(1)} KiB).`,
        });
        announce("Overwrote source image");
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setBanner({
          severity: "error",
          message: `Overwrite source failed: ${msg}`,
        });
        announce(`Overwrite failed: ${msg}`);
        return false;
      } finally {
        setBusyCmd(false);
      }
    },
    [cancelBlendModePreview, announce, doc, handleProtocolFailure, recordCommandTiming]
  );

  // Coalesced text update queue so dragging color wells or scrubbing typography sliders
  // never races stale document revisions or floods the undo stack.
  const textUpdateInFlightRef = useRef(false);
  const textUpdatePendingRef = useRef(new PendingTextUpdates());

  // M3/UX6 Unified Typography, Selection, Canvas Size & Align handlers
  const handleUpdateText = useCallback(
    async (params: TextUpdatePayload) => {
      const initialDoc = stateRef.current.doc ?? doc;
      if (!initialDoc) return;
      textUpdatePendingRef.current.enqueue(initialDoc, params);
      if (textUpdateInFlightRef.current) return;
      textUpdateInFlightRef.current = true;
      try {
        while (true) {
          const job = textUpdatePendingRef.current.take();
          if (!job) break;
          const liveDoc =
            latestSnapshotByDocRef.current.get(job.docId) ??
            tabsRef.current.find((t) => t.snapshot.document === job.docId)?.snapshot ??
            null;
          if (!liveDoc || liveDoc.incarnation !== job.incarnation || liveDoc.session !== job.session) continue;
          const p = job.params;
          const args: Record<string, unknown> = { layerId: p.layerId };
          if (p.content !== undefined) args.content = p.content;
          const previous = findLayerById(liveDoc.layers,p.layerId)?.text;
          if (p.styleRuns || previous?.styleRuns?.length) {
            const next=p.content??previous?.content??"";
            args.content=next;
            args.styleRuns=p.styleRuns??reflowType(previous?.content??"",next,previous?.styleRuns??[]);
          }
          if (p.font !== undefined) args.font = p.font;
          if (p.fontSize !== undefined) args.fontSize = p.fontSize;
          if (p.colorHex !== undefined) args.colorHex = p.colorHex;
          if (p.lineSpacing !== undefined) args.lineSpacing = p.lineSpacing;
          if (p.letterSpacing !== undefined) args.letterSpacing = p.letterSpacing;
          if (p.justify !== undefined) args.justify = p.justify;
          if (p.boxMode !== undefined) args.boxMode = p.boxMode;
          if (p.boxWidth !== undefined) args.boxWidth = p.boxWidth;
          if (p.boxHeight !== undefined) args.boxHeight = p.boxHeight;
          const env = await docCommand<{
            snapshot: DocumentSnapshot;
            dirtyRegions?: DirtyRect[];
          }>("text.update", {
            expectedSession: requireWorkerSession(liveDoc),
            document: liveDoc.document,
            incarnation: liveDoc.incarnation,
            baseRevision: liveDoc.revision,
            arguments: args,
          }).catch((error) => {
            setBanner({ severity: "error", message: `Text update failed: ${error}` });
            return null;
          });
          if (!env) continue;
          recordCommandTiming("text.update", env);
          if (env.ok && env.data?.snapshot) {
            applySnapshot(env.data.snapshot, env.data.dirtyRegions);
            announce("Updated typography");
          } else {
            handleProtocolFailure("text.update", env);
          }
        }
      } finally {
        textUpdateInFlightRef.current = false;
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleSelectAction = useCallback(
    async (cmd: "select.all" | "select.clear" | "select.invert") => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>(cmd, {
        ...boundDocument(doc),
      });
      recordCommandTiming(cmd, env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(
          cmd === "select.all"
            ? "Selected all"
            : cmd === "select.clear"
            ? "Selection cleared"
            : "Selection inverted"
        );
      } else {
        handleProtocolFailure(cmd, env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleMaskBackground = useCallback(async () => {
    if (!doc || !activeLayer) return;
    const env = await docCommand<{
      maskId: string;
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[];
    }>("select.maskBackground", {
      ...boundDocument(doc),
      baseRevision: doc.revision,
      arguments: { layerId: activeLayer.id },
    });
    recordCommandTiming("select.maskBackground", env);
    if (env.ok && env.data?.snapshot) {
      applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
        layerId: activeLayer.id,
        component: "mask",
      });
      setBrushColor("#ffffff");
      announce(`Masked background on ${activeLayer.name}`);
    } else {
      handleProtocolFailure("select.maskBackground", env);
    }
  }, [setBrushColor, activeLayer, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]);

  const handleAlignCenter = useCallback(async () => {
    if (!doc || !activeLayer) return;
    const env = await docCommand<{
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[];
    }>("layer.alignCenter", {
      ...boundDocument(doc),
      baseRevision: doc.revision,
      arguments: { layerId: activeLayer.id },
    });
    recordCommandTiming("layer.alignCenter", env);
    if (env.ok && env.data?.snapshot) {
      applySnapshot(env.data.snapshot, env.data.dirtyRegions);
      announce(`Centered ${activeLayer.name}`);
    } else {
      handleProtocolFailure("layer.alignCenter", env);
    }
  }, [activeLayer, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]);

  const handleApplyCanvasAndResolution = useCallback(
    async (opts: {
      canvas?: { width: number; height: number; offsetX?: number; offsetY?: number };
      ppi?: number;
    }) => {
      if (!doc || (!opts.canvas && opts.ppi === undefined)) return "No canvas change to apply.";
      const command = opts.canvas ? "image.resizeCanvas" : "image.setResolution";
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>(command, {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: {
          ...opts.canvas,
          ...(opts.ppi !== undefined ? { resolutionX: opts.ppi, resolutionY: opts.ppi } : {}),
        },
      });
      recordCommandTiming(command, env);
      if (!env.ok || !env.data?.snapshot) {
        handleProtocolFailure(command, env);
        return env.error?.message || "Could not update the canvas.";
      }
      applySnapshot(env.data.snapshot, env.data.dirtyRegions);
      const summary = [
        opts.canvas && `Resized canvas to ${opts.canvas.width} by ${opts.canvas.height} pixels`,
        opts.ppi !== undefined && `Print resolution set to ${opts.ppi} ppi`,
      ];
      announce(summary.filter(Boolean).join(". "));
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleSaveCopy = useCallback(async () => {
    if (!doc) return;
    const stem = doc.name.replace(/\.xcf$/i, "");
    const suggested = fixtures
      ? `${fixtures.defaultSaveDir}/${stem}-copy.xcf`
      : `${stem}-copy.xcf`;

    const dest = await saveDialog({
      title: `Save a Copy of ${doc.name}`,
      defaultPath: suggested,
      filters: [{ name: "GIMP XCF", extensions: ["xcf"] }],
    });
    if (!dest) return;

    setBusyCmd(true);
    try {
      await cancelBlendModePreview();
      const env = await docCommand<{
        destPath: string;
        snapshot?: DocumentSnapshot;
      }>("document.saveCopy", {
        expectedSession: requireWorkerSession(doc),
        document: doc.document,
        incarnation: doc.incarnation,
        arguments: { destPath: dest, ...(doc.oversizedSnapshot ? { compact: true } : {}) },
      });
      recordCommandTiming("document.saveCopy", env);
      if (!env.ok || !env.data) {
        handleProtocolFailure("document.saveCopy", env);
        return;
      }
      if (env.data.snapshot) {
        applySnapshot(env.data.snapshot);
      }
      setBanner({
        severity: "info",
        message: `Saved copy to ${env.data.destPath} (original file untouched).`,
      });
      announce(`Saved copy of ${doc.name}`);
    } finally {
      setBusyCmd(false);
    }
  }, [cancelBlendModePreview, announce, applySnapshot, doc, fixtures, handleProtocolFailure, recordCommandTiming]);

  const handleSaveProject = useCallback(
    async (
      targetDocId?: string, saveAs = false
    ): Promise<{
      ok: boolean;
      session?: string;
      revision?: number;
      parentUpdate?: { key: string; baseRevision: number; revision: number };
    }> => {
      // D2 / B2 fix: save the exact requested tab and return the committed session+revision!
      const targetTab = targetDocId
        ? tabsRef.current.find((t) => t.snapshot.document === targetDocId) ?? null
        : tabsRef.current.find((t) => t.snapshot.document === activeDocId) ?? null;
      const requested = targetTab?.snapshot ?? doc;
      if (!requested) return { ok: false };
      // Restoring a hover advances the revision. Bind Save As to that revision
      // before showing the picker so later edits still trigger STALE_REVISION.
      await cancelBlendModePreview();
      const targetDoc = latestDocument(requested, latestSnapshotByDocRef.current);
      if (targetDoc.compatibility?.protectedOpen) {
        setBanner({
          severity: "warning",
          code: "PROTECTED_DOCUMENT",
          message:
            "This project opened protected due to missing operations. Use Save Converted Copy instead of overwriting the original.",
          offerSaveCopy: true,
        });
        setDialogs({ compatOpen: true });
        return { ok: false };
      }
      const binding = targetTab?.smartParent;
      const parentTab = binding && tabsRef.current.find((tab) => checkpointKey(tab.snapshot) === binding.key);
      if (binding && parentTab) {
        const parent = latestDocument(parentTab.snapshot, latestSnapshotByDocRef.current);
        const instances = flattenLayers(parent.layers).filter(({ layer }) =>
          binding.mask ? layer.id === binding.id : layer.smartObject?.id === binding.id);
        const command = binding.mask ? "filter.mask" : "smart.apply";
        if (instances.length && instances.every(({ layer }) =>
          (binding.mask ? layer.filterMaskVersion ?? "none" : layer.smartObject?.version) === binding.version)) {
          setBusyCmd(true);
          try {
            const env = await docCommand<{
              snapshot: DocumentSnapshot; instances: number; version: string; dirtyRegions?: DirtyRect[];
            }>(command, {
              ...boundDocument(parent), baseRevision: parent.revision,
              arguments: {
                sourceDocument: targetDoc.document, sourceIncarnation: targetDoc.incarnation,
                sourceRevision: targetDoc.revision, version: binding.version,
                ...(binding.mask ? { layerId: binding.id, action: "contents" } : { objectId: binding.id }),
              },
            });
            if (!env.ok || !env.data?.snapshot) {
              handleProtocolFailure(command, env);
              return { ok: false };
            }
            const { snapshot, dirtyRegions, version, instances: count } = env.data;
            applySnapshot(snapshot, dirtyRegions);
            setTabs((prev) => prev.map((tab) => checkpointKey(tab.snapshot) === checkpointKey(targetDoc)
              ? { ...tab, smartParent: { ...binding, version } } : tab));
            const fresh = await syncDocumentState(targetDoc);
            if (fresh && !fresh.dirty && fresh.revision === targetDoc.revision) {
              await discardTabCheckpoint({ ...targetTab, snapshot: fresh }, "saved");
            }
            const message = binding.mask ? `Updated the filter mask. Save “${parent.name}” to keep the changes on disk.`
              : `Updated ${count} Smart Object instance${count === 1 ? "" : "s"}. Save “${parent.name}” to keep the changes on disk.`;
            setBanner({ severity: "info", message });
            announce(message);
            return {
              ok: true, session: targetDoc.session, revision: targetDoc.revision,
              parentUpdate: { key: checkpointKey(snapshot), baseRevision: parent.revision, revision: snapshot.revision },
            };
          } catch (error) {
            setBanner({ severity: "error", message: String(error) });
            return { ok: false };
          } finally {
            setBusyCmd(false);
          }
        }
      }
      // A closed parent or an undone source must never receive a stale edit.
      if (binding) setBanner({ severity: "warning", message: "The parent changed or closed. Save the contents as a separate project." });
      let destPath: string | undefined;
      // D5 fix: recovered checkpoints MUST prompt Save As (defaulting to original sourcePath), never write back into recovery/!
      const mustChooseDest =
        saveAs || !!binding || !targetDoc.path ||
        targetDoc.imported ||
        Boolean(targetTab?.recoveredFromCheckpoint) ||
        isInternalRecoveryPath(targetDoc.path);
      if (mustChooseDest) {
        const stem = targetDoc.name.replace(/\.(xcf|png|jpe?g|webp|tiff?|hdr|exr|ps[db])$/i, "");
        const safeTabSuggested =
          targetTab?.suggestedSavePath && !isInternalRecoveryPath(targetTab.suggestedSavePath)
            ? suggestedXcfPath(targetTab.suggestedSavePath)
            : "";
        const suggested = safeTabSuggested
          ? safeTabSuggested
          : fixtures
          ? `${fixtures.defaultSaveDir}/${stem}.xcf`
          : `${stem}.xcf`;
        const picked = await saveDialog({
          title: binding?.mask ? "Save Filter Mask as Separate Project" : binding ? "Save Smart Object as Separate Project" : `Save Project — ${targetDoc.name}`,
          defaultPath: suggested,
          filters: [{ name: "GIMP XCF", extensions: ["xcf"] }],
        });
        if (!picked) return { ok: false };
        if (isInternalRecoveryPath(picked)) {
          setBanner({
            severity: "warning",
            message:
              "Choose a destination outside NeuralChroma's internal recovery folder so your saved project is never removed by recovery cleanup.",
          });
          return { ok: false };
        }
        const destination = outputPathKey(picked);
        if (tabsRef.current.some(t => t.snapshot.document !== targetDoc.document &&
            [t.snapshot.path, t.snapshot.importedPath].some(path => path && outputPathKey(path) === destination))) {
          setBanner({ severity: "warning", message: "This file is open in another tab. Choose a different destination." });
          return { ok: false };
        }
        destPath = picked;
      }
      setBusyCmd(true);
      try {
        const checkpoints = checkpointsRef.current;
        const saveStarted = checkpoints.beginSave();
        const save = (state: DocumentSnapshot) => docCommand<{
          destPath: string;
          savedRevision: number;
          snapshot?: DocumentSnapshot;
          state?: CompactState;
        }>("document.save", {
          expectedSession: requireWorkerSession(targetDoc),
          document: targetDoc.document,
          incarnation: targetDoc.incarnation,
          arguments: { expectedRevision: state.revision, ...(destPath ? { destPath } : {}),
            ...(state.oversizedSnapshot || checkpoints.isUncertain(checkpointKey(targetDoc)) ? { compact: true } : {}) },
        });
        let base = targetDoc;
        let env = await save(base);
        if (env.error?.code === "STALE_REVISION" && checkpoints.isUncertain(checkpointKey(targetDoc))) {
          const current = await syncDocumentState(targetDoc);
          if (current && checkpoints.isUncertain(checkpointKey(targetDoc))) {
            base = current;
            env = await save(base);
          }
        }
        recordCommandTiming("document.save", env);
        const saved = env.data?.snapshot ?? (env.data?.state && env.session === targetDoc.session
          ? mergeCompactState(base, env.data.state, env.exchangeSeq, env.data.destPath) : undefined);
        if (!env.ok || !env.data || !saved || saved.revision !== env.data.savedRevision) {
          handleProtocolFailure("document.save", env);
          return { ok: false };
        }
        const key = checkpointKey(saved);
        if (key !== checkpointKey(targetDoc) ||
            !tabsRef.current.some((tab) => checkpointKey(tab.snapshot) === key)) return { ok: false };
        applySnapshot(saved, undefined, undefined, true);
        if (!checkpointsRef.current.acceptSave(saved, saveStarted, latestSnapshotByDocRef.current.get(saved.document))) {
          setBanner({ severity: "warning", message: "Saved an earlier state. Review newer changes before closing." });
          return { ok: false };
        }
        if (!targetTab) return { ok: false };
        const cleanup = await discardTabCheckpoint({ ...targetTab, snapshot: saved }, "saved");
        const current = tabsRef.current.find((tab) => checkpointKey(tab.snapshot) === key);
        if (!cleanup.retired || !current || checkpoints !== checkpointsRef.current ||
            current.recoveryKey !== targetTab.recoveryKey) return { ok: false };

        const uncertainDirty = checkpoints.isUncertain(key);
        const retired = {
          ...current, smartParent: undefined, recoveredFromCheckpoint: false, recoveredRevision: undefined, openedCheckpoint: undefined,
          uncertainDirty, uncertainAt: uncertainDirty ? current.uncertainAt : undefined,
          suggestedSavePath: undefined, displayNameOverride: undefined, recoveryKey: makeRecoveryKey(),
        };
        setTabs((prev) => prev.map((t) => t === current ? retired : t));
        if (needsSave(retired)) checkpointTab(retired);
        if (!cleanup.cleared || needsSave(retired) || current.snapshot.revision !== saved.revision) {
          return { ok: false };
        }
        setBanner({
          severity: "info",
          message: `Saved project (rev ${env.data.savedRevision}) to ${env.data.destPath}.`,
        });
        if (destPath) addRecentFile(destPath, saved.name);
        announce(`Saved ${saved.name}`);
        return { ok: true, session: saved.session, revision: saved.revision };
      } finally {
        setBusyCmd(false);
      }
    },
    [
      activeDocId, addRecentFile,
      announce,
      applySnapshot,
      cancelBlendModePreview,
      discardTabCheckpoint,
      checkpointTab,
      syncDocumentState,
      doc,
      fixtures,
      handleProtocolFailure,
      recordCommandTiming,
    ]
  );

  const handleAddAlphaChannel = useCallback(
    async (layerId: string) => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.addAlpha", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId },
      });
      recordCommandTiming("layer.addAlpha", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        setBanner(null);
        announce("Added alpha channel");
      } else {
        handleProtocolFailure("layer.addAlpha", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleCommitCrop = useCallback(async () => {
    if (!doc || !cropRect) return;
    const isExpand =
      cropRect.x < 0 ||
      cropRect.y < 0 ||
      cropRect.x + cropRect.width > doc.width ||
      cropRect.y + cropRect.height > doc.height;

    if (isExpand) {
      // Pillar 6: Generative Expand directly inside Crop Tool!
      setBusyCmd(true);
      try {
        const resEnv = await docCommand<{
          snapshot: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("image.resizeCanvas", {
          ...boundDocument(doc),
          arguments: {
            width: cropRect.width,
            height: cropRect.height,
            offsetX: -cropRect.x,
            offsetY: -cropRect.y,
            background: "transparent",
          },
        });
        recordCommandTiming("image.resizeCanvas", resEnv);
        if (!resEnv.ok || !resEnv.data?.snapshot) {
          handleProtocolFailure("image.resizeCanvas", resEnv);
          return;
        }
        let snap = resEnv.data.snapshot;
        applySnapshot(snap, resEnv.data.dirtyRegions);
        // Select original core with slight overlap, then invert so ONLY the newly expanded outpaint zone is selected
        const inset = Math.min(12, Math.floor(Math.min(doc.width, doc.height) * 0.04));
        await docCommand("select.rect", {
          ...boundDocument(snap),
          arguments: {
            x: -cropRect.x + inset,
            y: -cropRect.y + inset,
            width: Math.max(4, doc.width - inset * 2),
            height: Math.max(4, doc.height - inset * 2),
            mode: "replace",
          },
        });
        const invEnv = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
          "select.invert",
          { expectedSession: requireWorkerSession(snap), document: snap.document, incarnation: snap.incarnation, arguments: {} }
        );
        if (invEnv.ok && invEnv.data?.snapshot) {
          applySnapshot(invEnv.data.snapshot, invEnv.data.dirtyRegions);
        }
        setCropRect(null);
        controllerRef.current?.setCropRect(null);
        setInlineAiScope("selection");
        setInlineAiOpen(true);
        announce(
          `Expanded canvas to ${cropRect.width}×${cropRect.height} — outpaint zone selected for Generative Expand`
        );
      } finally {
        setBusyCmd(false);
      }
      return;
    }

    const env = await docCommand<{
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[];
    }>("image.crop", {
      ...boundDocument(doc),
      baseRevision: doc.revision,
      arguments: {
        x: cropRect.x,
        y: cropRect.y,
        width: cropRect.width,
        height: cropRect.height,
        deletePixels: cropDeletePixels,
      },
    });
    recordCommandTiming("image.crop", env);
    if (env.ok && env.data?.snapshot) {
      setCropRect(null);
      controllerRef.current?.setCropRect(null);
      applySnapshot(env.data.snapshot, env.data.dirtyRegions);
      announce(
        cropDeletePixels
          ? `Cropped and trimmed pixels to ${cropRect.width} by ${cropRect.height}`
          : `Cropped canvas non-destructively to ${cropRect.width} by ${cropRect.height}`
      );
    } else {
      handleProtocolFailure("image.crop", env);
    }
  }, [
    setCropRect,
    announce,
    applySnapshot,
    cropDeletePixels,
    cropRect,
    doc,
    handleProtocolFailure,
    recordCommandTiming,
  ]);

  const handleCancelCrop = useCallback(() => {
    setCropRect(null);
    controllerRef.current?.setCropRect(null);
  }, [setCropRect]);

  // M5: Histogram, Retained Links (A04), Export Recipes (W3/A06), Vector Paths
  const handleRefreshHistogram = useCallback(async () => {
    if (!doc) return;
    const env = await docCommand<HistogramResult>("image.histogram", {
      ...boundDocument(doc),
      arguments: { scope: "merged", bins: 256 },
    });
    recordCommandTiming("image.histogram", env);
    if (env.ok && env.data) {
      setHistogram(env.data);
    }
  }, [doc, recordCommandTiming]);

  const handlePlaceLinked = useCallback(async () => {
    if (!doc) return;
    const picked = await openDialog({
      title: "Place Linked Asset (Retained Transform)",
      multiple: false,
      filters: [
        { name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "tif", "tiff"] },
      ],
    });
    if (!picked || Array.isArray(picked)) return;
    setBusyCmd(true);
    try {
      const env = await docCommand<{
        layerId: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.placeLinked", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { path: picked, x: 0, y: 0 },
      });
      recordCommandTiming("layer.placeLinked", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
          layerId: env.data.layerId,
          component: "layer",
        });
        announce("Placed retained linked asset");
      } else {
        handleProtocolFailure("layer.placeLinked", env);
      }
    } finally {
      setBusyCmd(false);
    }
  }, [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]);

  const handleSetTransform = useCallback(
    async (
      layerId: string,
      scaleX: number,
      scaleY: number,
      allowResample: boolean
    ) => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.setTransform", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId, scaleX, scaleY, allowResample },
      });
      recordCommandTiming("layer.setTransform", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(`Scaled layer to ${Math.round(scaleX * 100)}%`);
      } else {
        handleProtocolFailure("layer.setTransform", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleRepairLink = useCallback(
    async (layerId: string) => {
      if (!doc) return;
      const picked = await openDialog({
        title: "Locate Replacement Asset for Linked Layer",
        multiple: false,
        filters: [
          { name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "tif", "tiff"] },
        ],
      });
      if (!picked || Array.isArray(picked)) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.repairLink", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId, path: picked },
      });
      recordCommandTiming("layer.repairLink", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce("Repaired linked layer source");
      } else {
        handleProtocolFailure("layer.repairLink", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleRunRecipe = useCallback(
    async (recipe: ExportRecipe) => {
      if (!doc) return;
      const destDir = await openDialog({
        title: `Choose Output Folder for Recipe "${recipe.name}"`,
        directory: true,
        multiple: false,
      });
      if (!destDir || Array.isArray(destDir)) return;
      setBusyCmd(true);
      try {
        await cancelBlendModePreview();
        const sep = destDir.endsWith("/") || destDir.endsWith("\\") ? "" : "/";
        const env = await docCommand<{
          revision: number;
          outputs: Array<{
            destPath: string;
            scale: number;
            width: number;
            height: number;
            bytes: number;
          }>;
        }>("export.recipeRun", {
          ...boundDocument(doc),
          arguments: {
            source: {
              kind: recipe.sourceKind,
              ...(recipe.sourceKind !== "document" && recipe.sourceLayerId
                ? { layerId: recipe.sourceLayerId }
                : {}),
            },
            bounds:
              recipe.boundsMode === "fixed"
                ? {
                    mode: "fixed",
                    x: recipe.boundsX,
                    y: recipe.boundsY,
                    width: recipe.boundsWidth,
                    height: recipe.boundsHeight,
                  }
                : { mode: recipe.boundsMode },
            sampling: recipe.sampling,
            trim: recipe.trim,
            outputs: recipe.outputs.map((o) => ({
              scale: o.scale,
              destPath: `${destDir}${sep}${o.filename}`,
              format: recipe.format,
              quality: recipe.quality,
              matteHex: recipe.matteHex,
              ...(recipe.format === "png" || recipe.format === "tiff"
                ? { bitDepth: recipe.bitDepth }
                : {}),
            })),
          },
        });
        recordCommandTiming("export.recipeRun", env);
        if (!env.ok || !env.data) {
          handleProtocolFailure("export.recipeRun", env);
          return;
        }
        setBanner({
          severity: "info",
          message: `Exported ${env.data.outputs.length} recipe output(s) (${env.data.outputs
            .map((o) => `${o.width}×${o.height}`)
            .join(", ")}) to ${destDir}.`,
        });
        announce(`Exported ${env.data.outputs.length} recipe outputs`);
      } finally {
        setBusyCmd(false);
      }
    },
    [cancelBlendModePreview, announce, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleCommitPath = useCallback(
    async (closed: boolean) => {
      if (!doc || draftPathPoints.length < 2) return;
      const env = await docCommand<{
        pathId: string;
        snapshot: DocumentSnapshot;
      }>("path.create", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: {
          name: `Path ${(doc.paths?.length ?? 0) + 1}`,
          points: draftPathPoints,
          closed,
        },
      });
      recordCommandTiming("path.create", env);
      if (env.ok && env.data?.snapshot) {
        setDraftPathPoints([]);
        controllerRef.current?.setDraftPathPoints([]);
        setBottomTab("paths");
        applySnapshot(env.data.snapshot);
        announce("Created vector path");
      } else {
        handleProtocolFailure("path.create", env);
      }
    },
    [
      setDraftPathPoints,
    announce, applySnapshot, doc, draftPathPoints, handleProtocolFailure, recordCommandTiming]
  );

  const handlePathToSelection = useCallback(
    async (pathId: string) => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("path.toSelection", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { pathId, mode: "replace" },
      });
      recordCommandTiming("path.toSelection", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce("Converted path to selection");
      } else {
        handleProtocolFailure("path.toSelection", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleStrokePath = useCallback(
    async (pathId: string) => {
      if (!doc || !activeLayer) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("path.stroke", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: {
          pathId,
          layerId: activeLayer.id,
          colorHex: brushColor,
          lineWidth: Math.max(1, Math.min(200, Math.round(brushSize / 4))),
        },
      });
      recordCommandTiming("path.stroke", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce("Stroked path onto active layer");
      } else {
        handleProtocolFailure("path.stroke", env);
      }
    },
    [activeLayer, announce, applySnapshot, brushColor, brushSize, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleDeletePath = useCallback(
    async (pathId: string) => {
      if (!doc) return;
      const env = await docCommand<{ snapshot: DocumentSnapshot }>("path.delete", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { pathId },
      });
      recordCommandTiming("path.delete", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot);
        announce("Deleted path");
      } else {
        handleProtocolFailure("path.delete", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleAcceptAssistCandidate = useCallback(
    async (
      job: AssistJob,
      candidatePath: string,
      allowStalePlacement: boolean
    ) => {
      if (!doc) return;
      if (!assistMatchesDocument(job, doc)) {
        announce("This repair belongs to a different document or worker session. Capture a new repair.");
        return;
      }
      const env = await docCommand<{
        layerId: string;
        maskId: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("assist.insertCandidate", {
        ...boundDocument(doc),
        arguments: {
          candidatePath,
          maskPath: job.maskPath,
          x: job.bounds.x,
          y: job.bounds.y,
          width: job.bounds.width,
          height: job.bounds.height,
          name: `Repair (${job.promptPreview || "Candidate"})`.slice(0, 48),
          ...(job.sourceLayerId ? { sourceLayerId: job.sourceLayerId } : {}),
          expectedRevision: job.sourceRevision,
          allowStalePlacement,
        },
      });
      recordCommandTiming("assist.insertCandidate", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
          layerId: env.data.layerId,
          component: "layer",
        });
        announce("Inserted repaired area as new masked layer");
      } else {
        handleProtocolFailure("assist.insertCandidate", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const [aiRecipesRev, setAiRecipesRev] = useState(0);

  const handleInsertMcpAssetAsLayer = useCallback(
    async (
      job: McpRunJob,
      asset: McpOutputAsset,
      masked: boolean,
      recipeHint?: {
        prompt?: string;
        modelId?: string | null;
        seed?: number | null;
        params?: Record<string, unknown>;
        costLabel?: string;
        sourceBinding?: AiLayerSourceBinding | null;
      },
      forceStalePlacement = false
    ): Promise<string | null> => {
      // P1: Target the exact document tab that originated the MCP job — never silently drop into an unrelated tab!
      const allTabs = tabsRef.current;
      let targetTab = job.documentId
        ? allTabs.find((t) => t.snapshot.document === job.documentId) ?? null
        : activeTab;
      if (job.documentId && !targetTab) {
        const msg =
          "The document that started this AI job was closed — use 'Open as New Document' instead.";
        setBanner({ severity: "warning", message: msg });
        announce(msg);
        return null;
      }
      if (!targetTab) return null;
      const targetDoc = targetTab.snapshot;
      // H3: Reject cross-restart placement when a new worker reused the same doc-1 ID.
      if ((job.session && job.session !== targetDoc.session) ||
          (job.incarnation != null && job.incarnation !== targetDoc.incarnation)) {
        const msg =
          "The engine restarted after this AI job began — use 'Open as New Document' instead so you do not overwrite a different project.";
        setBanner({ severity: "warning", code: "STALE_SESSION", message: msg });
        announce(msg);
        return null;
      }
      const recipeDocKey = recipeDocumentId(targetTab);
      setBusyCmd(true);
      const persistRecipe = async (layerId: string) => {
        const now = Date.now();
        const varId = `var-${now}`;
        const srv = mcpServers.find((s) => s.id === job.serverId);
        const tool = srv?.cachedTools.find((t) => t.name === job.toolName);
        const costLabel =
          recipeHint?.costLabel || estimateToolCost(srv, tool, recipeHint?.params).label;
        const prompt = recipeHint?.prompt?.trim() || `${job.serverName}: ${job.toolName}`;
        const recipeObj: AiLayerRecipe = {
          documentId: recipeDocKey,
          layerId,
          serverId: job.serverId,
          serverName: job.serverName,
          toolName: job.toolName,
          modelId: recipeHint?.modelId ?? null,
          prompt,
          seed: recipeHint?.seed ?? null,
          params: recipeHint?.params ?? {},
          masked,
          bounds: job.capturedRegion
            ? {
                x: job.capturedRegion.x,
                y: job.capturedRegion.y,
                width: job.capturedRegion.width,
                height: job.capturedRegion.height,
              }
            : null,
          maskPath: job.capturedRegion?.maskPath ?? null,
          sourceLayerId: job.capturedRegion?.sourceLayerId ?? null,
          sourceBinding: recipeHint?.sourceBinding ?? null,
          costLabel,
          createdAtMs: now,
          updatedAtMs: now,
          activeVariationId: varId,
          variations: [
            {
              id: varId,
              assetPath: asset.path,
              mimeType: asset.mimeType || "image/png",
              prompt,
              seed: recipeHint?.seed ?? null,
              createdAtMs: now,
              costLabel,
            },
          ],
        };
        saveAiLayerRecipe(recipeObj);
        setAiRecipesRev((n) => n + 1);
        // Embed directly inside the .xcf layer parasite so the recipe travels with the document!
        try {
          const pEnv = await docCommand<{
            snapshot: DocumentSnapshot;
            dirtyRegions?: DirtyRect[];
          }>("layer.setAiRecipe", {
            ...boundDocument(targetDoc),
            arguments: { layerId, recipe: recipeObj },
          });
          if (pEnv.ok && pEnv.data?.snapshot) {
            applySnapshot(pEnv.data.snapshot, pEnv.data.dirtyRegions, {
              layerId,
              component: "layer",
            });
          }
        } catch {
          // Local storage fallback already persisted cleanly
        }
      };
      try {
        if (masked && job.capturedRegion?.maskPath) {
          const region = job.capturedRegion;
          // Keep the captured bounds even when the model snaps to a different aspect ratio.
          const fittedPath = await fitMcpCandidate({
            assetPath: asset.path,
            width: Math.max(1, region.width),
            height: Math.max(1, region.height),
            mode: "smart-mask",
          });
          const env = await docCommand<{
            layerId: string;
            maskId: string;
            snapshot: DocumentSnapshot;
            dirtyRegions?: DirtyRect[];
          }>("assist.insertCandidate", {
            expectedSession: requireWorkerSession(targetDoc),
            document: targetDoc.document,
            incarnation: targetDoc.incarnation,
            arguments: {
              candidatePath: fittedPath,
              maskPath: region.maskPath,
              x: region.x,
              y: region.y,
              width: region.width,
              height: region.height,
              name: `${job.serverName}: ${job.toolName}`.slice(0, 48),
              ...(region.sourceLayerId ? { sourceLayerId: region.sourceLayerId } : {}),
              expectedRevision: region.sourceRevision ?? targetDoc.revision,
              allowStalePlacement: forceStalePlacement,
            },
          });
          recordCommandTiming("assist.insertCandidate", env);
          if (env.ok && env.data?.snapshot) {
            applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
              layerId: env.data.layerId,
              component: "layer",
            });
            await persistRecipe(env.data.layerId);
            setBanner((cur) => (cur?.mcpStalePlacement ? null : cur));
            announce(`Inserted ${job.toolName} result as non-destructive masked AI layer`);
            return env.data.layerId;
          } else if (
            (env.error?.code === "STALE_ALIGNMENT" ||
              env.error?.code === "STALE_REVISION") &&
            !forceStalePlacement
          ) {
            const msg = `The canvas changed while ${job.toolName} was running. Place the masked AI result onto the latest revision anyway, or discard it?`;
            setBanner({
              severity: "warning",
              code: "STALE_REVISION",
              message: msg,
              mcpStalePlacement: {
                job,
                asset,
                masked,
                recipeHint,
                baseRevision: region.sourceRevision ?? null,
                currentRevision: targetDoc.revision,
              },
            });
            announce(`${msg} Actions available.`);
            return null;
          } else {
            handleProtocolFailure("assist.insertCandidate", env);
            return null;
          }
        }

        // Round 2 Blocking #3: Preserve aspect ratio (contain, NEVER stretch!) for unmasked
        // Full Canvas and Active Layer MCP/Inline AI inserts, centered at the captured target's offset.
        const targetX = job.capturedRegion ? job.capturedRegion.x : 0;
        const targetY = job.capturedRegion ? job.capturedRegion.y : 0;
        const fitW = Math.max(1, job.capturedRegion ? job.capturedRegion.width : targetDoc.width);
        const fitH = Math.max(1, job.capturedRegion ? job.capturedRegion.height : targetDoc.height);
        const fittedInfo = await fitMcpCandidateInfo({
          assetPath: asset.path,
          width: fitW,
          height: fitH,
          mode: "contain",
        });
        const placed = computeUnmaskedPlacement({
          targetX,
          targetY,
          targetWidth: fitW,
          targetHeight: fitH,
          imageWidth: fittedInfo.width,
          imageHeight: fittedInfo.height,
        });

        const env = await docCommand<{
          layerId: string;
          snapshot: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("layer.placeLinked", {
          expectedSession: requireWorkerSession(targetDoc),
          document: targetDoc.document,
          incarnation: targetDoc.incarnation,
          arguments: { path: fittedInfo.path, x: placed.x, y: placed.y },
        });
        recordCommandTiming("layer.placeLinked", env);
        if (env.ok && env.data?.snapshot) {
          applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
            layerId: env.data.layerId,
            component: "layer",
          });
          await persistRecipe(env.data.layerId);
          announce(`Inserted ${job.toolName} output as non-destructive AI layer`);
          return env.data.layerId;
        } else {
          handleProtocolFailure("layer.placeLinked", env);
          return null;
        }
      } catch (err) {
        setBanner({
          severity: "error",
          message: `Failed to place AI result: ${String(err)}`,
        });
        return null;
      } finally {
        setBusyCmd(false);
      }
    },
    [activeTab, announce, applySnapshot, handleProtocolFailure, mcpServers, recordCommandTiming]
  );

  const swapAiLayerAssetInPlace = useCallback(
    async (
      recipe: AiLayerRecipe,
      assetPath: string,
      nextRecipe: AiLayerRecipe,
      originTarget?: { document: string; incarnation: number; session?: string }
    ): Promise<boolean> => {
      const targetTab = originTarget
        ? tabsRef.current.find(
            (t) =>
              t.snapshot.document === originTarget.document &&
              t.snapshot.incarnation === originTarget.incarnation &&
              (!originTarget.session ||
                !t.snapshot.session ||
                t.snapshot.session === originTarget.session)
          ) ?? null
        : activeTab;
      const targetDoc = targetTab?.snapshot ?? null;
      if (!targetDoc || !targetTab) {
        setBanner({
          severity: "warning",
          code: "STALE_SESSION",
          message:
            "The original document is no longer open or the engine restarted. Open the regenerated asset as a new document instead.",
        });
        return false;
      }
      const expectedSession = requireWorkerSession(originTarget ?? targetDoc);
      const targetLayer = findLayerById(targetDoc.layers, recipe.layerId);
      setBusyCmd(true);
      try {
        // True in-place replacement: preserves exact layerId, z-order, opacity, blend mode,
        // clipping mask, layer mask, layer styles (fx), and live GEGL filters!
        if (targetLayer?.kind === "link") {
          const env = await docCommand<{
            snapshot: DocumentSnapshot;
            dirtyRegions?: DirtyRect[];
          }>("layer.repairLink", {
            expectedSession,
            document: targetDoc.document,
            incarnation: targetDoc.incarnation,
            arguments: { layerId: recipe.layerId, path: assetPath },
          });
          if (!env.ok || !env.data?.snapshot) {
            handleProtocolFailure("layer.repairLink", env);
            return false;
          }
          applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
            layerId: recipe.layerId,
            component: "layer",
          });
        } else {
          const targetW = Math.max(1, targetLayer?.width ?? recipe.bounds?.width ?? targetDoc.width);
          const targetH = Math.max(1, targetLayer?.height ?? recipe.bounds?.height ?? targetDoc.height);
          const fitted = await fitMcpCandidate({
            assetPath,
            width: targetW,
            height: targetH,
          });
          const env = await docCommand<{
            snapshot: DocumentSnapshot;
            dirtyRegions?: DirtyRect[];
          }>("layer.replacePixels", {
            expectedSession,
            document: targetDoc.document,
            incarnation: targetDoc.incarnation,
            arguments: { layerId: recipe.layerId, path: fitted },
          });
          if (!env.ok || !env.data?.snapshot) {
            handleProtocolFailure("layer.replacePixels", env);
            return false;
          }
          applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
            layerId: recipe.layerId,
            component: "layer",
          });
        }

        // Persist updated recipe ONLY after the pixel/link replacement actually succeeded!
        const normalizedRecipe: AiLayerRecipe = {
          ...nextRecipe,
          documentId: recipeDocumentId(targetTab),
        };
        saveAiLayerRecipe(normalizedRecipe);
        setAiRecipesRev((n) => n + 1);
        const pEnv = await docCommand<{
          snapshot: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("layer.setAiRecipe", {
          expectedSession,
          document: targetDoc.document,
          incarnation: targetDoc.incarnation,
          arguments: { layerId: recipe.layerId, recipe: normalizedRecipe },
        });
        if (pEnv.ok && pEnv.data?.snapshot) {
          applySnapshot(pEnv.data.snapshot, pEnv.data.dirtyRegions, {
            layerId: recipe.layerId,
            component: "layer",
          });
        }
        return true;
      } catch (err) {
        setBanner({ severity: "error", message: String(err) });
        return false;
      } finally {
        setBusyCmd(false);
      }
    },
    [activeTab, applySnapshot, doc, handleProtocolFailure]
  );

  const handleRegenerateAiLayer = useCallback(
    async (opts: {
      recipe: AiLayerRecipe;
      prompt: string;
      seed: number | null;
      asNewVariation: boolean;
    }) => {
      if (!doc || !activeTab) return;
      const originTarget = {
        document: doc.document,
        incarnation: doc.incarnation,
        session: doc.session,
      };
      const srv = mcpServers.find((s) => s.id === opts.recipe.serverId);
      const tool = srv?.cachedTools.find((t) => t.name === opts.recipe.toolName);
      if (!srv || !tool) {
        announce(`Reconnect ${opts.recipe.serverName} in MCP Studio to regenerate.`);
        return;
      }
      const uMap = extractUnifiedParams(tool.inputSchema);
      const args: Record<string, unknown> = { ...opts.recipe.params };
      if (uMap.promptKey) {
        args[uMap.promptKey] = opts.prompt;
      } else {
        args.prompt = opts.prompt;
      }
      if (opts.seed !== null) {
        args[uMap.seedKey || "seed"] = opts.seed;
      }
      // P4: Re-bind the original canvas/layer/selection source image so img2img & inpaint layers don't degrade into blind text2img!
      const bindings: Record<string, McpCanvasBinding> = {};
      if (opts.recipe.sourceBinding) {
        const sb = opts.recipe.sourceBinding;
        bindings[sb.paramKey] = { source: sb.source, format: sb.format };
        if (sb.maskParamKey) {
          bindings[sb.maskParamKey] = {
            source: "selection-mask",
            format: sb.maskFormat || sb.format,
          };
        }
      } else if (uMap.imageKey && (opts.recipe.sourceLayerId || opts.recipe.masked)) {
        bindings[uMap.imageKey] = {
          source: opts.recipe.masked ? "selection-crop" : "active-layer",
          format: "data-uri",
        };
        if (opts.recipe.masked && uMap.maskKey) {
          bindings[uMap.maskKey] = { source: "selection-mask", format: "data-uri" };
        }
      }

      const costEst = estimateToolCost(srv, tool, args);
      announce(`Regenerating AI layer via ${srv.name} (${costEst.label})…`);
      const started = await runMcpTool({
        workerSession: doc.session,
        serverId: srv.id,
        toolName: tool.name,
        arguments: args,
        bindings: Object.keys(bindings).length > 0 ? bindings : undefined,
        document: doc.document,
        incarnation: doc.incarnation,
        activeLayerId: opts.recipe.sourceLayerId ?? opts.recipe.layerId,
      });
      recordSessionSpend(costEst);
      let latest: McpRunJob = started;
      while (latest.state === "running") {
        await new Promise((r) => setTimeout(r, 650));
        const jobs = await listMcpJobs().catch(() => [] as McpRunJob[]);
        const hit = jobs.find((j) => j.jobId === latest.jobId);
        if (hit) latest = hit;
      }
      if (latest.state !== "completed" || latest.assets.length === 0) {
        announce(`AI regeneration failed: ${latest.error || "no image returned"}`);
        return;
      }
      const asset = latest.assets[0];
      const varId = `var-${Date.now()}`;
      const newVar: AiLayerVariation = {
        id: varId,
        assetPath: asset.path,
        mimeType: asset.mimeType || "image/png",
        prompt: opts.prompt,
        seed: opts.seed,
        createdAtMs: Date.now(),
        costLabel: costEst.label,
      };
      // Build candidate updated recipe WITHOUT mutating storage until pixel replacement succeeds (P8)
      const tabRecipeKey = recipeDocumentId(activeTab);
      const baseRecipe: AiLayerRecipe = {
        ...opts.recipe,
        documentId: tabRecipeKey,
      };
      const candidateRecipe: AiLayerRecipe = {
        ...baseRecipe,
        prompt: opts.prompt,
        seed: opts.seed,
        updatedAtMs: Date.now(),
        activeVariationId: varId,
        variations: [...baseRecipe.variations, newVar].slice(-8),
      };
      const swapped = await swapAiLayerAssetInPlace(
        baseRecipe,
        asset.path,
        candidateRecipe,
        originTarget
      );
      if (swapped) {
        announce(`Updated AI layer (${opts.asNewVariation ? "new variation" : "regenerated"})`);
      }
    },
    [activeTab, announce, doc, mcpServers, swapAiLayerAssetInPlace]
  );

  const handleSelectAiVariation = useCallback(
    async (recipe: AiLayerRecipe, variation: AiLayerVariation) => {
      if (!doc || !activeTab || variation.id === recipe.activeVariationId) return;
      const candidate: AiLayerRecipe = {
        ...recipe,
        documentId: recipeDocumentId(activeTab),
        prompt: variation.prompt,
        seed: variation.seed,
        activeVariationId: variation.id,
        updatedAtMs: Date.now(),
      };
      const swapped = await swapAiLayerAssetInPlace(recipe, variation.assetPath, candidate);
      if (swapped) {
        announce(`Switched AI layer to take (seed ${variation.seed ?? "auto"})`);
      }
    },
    [activeTab, announce, doc, swapAiLayerAssetInPlace]
  );

  const activeAiLayerRecipe = useMemo(() => {
    void aiRecipesRev;
    if (!doc || !activeTab || !activeLayer) return null;
    const tabKey = recipeDocumentId(activeTab);
    const fromXcf = parseAiRecipeFromParasite(tabKey, activeLayer.id, activeLayer.aiRecipe);
    const fromLocal = getAiLayerRecipe(tabKey, activeLayer.id);
    if (fromXcf && fromLocal) {
      return (fromLocal.updatedAtMs ?? 0) >= (fromXcf.updatedAtMs ?? 0) ? fromLocal : fromXcf;
    }
    return fromXcf ?? fromLocal;
  }, [activeLayer, activeTab, aiRecipesRev, doc]);

  const docAiLayerIds = useMemo(() => {
    void aiRecipesRev;
    if (!doc || !activeTab) return new Set<string>();
    const ids = getAiLayerIdsForDocument(recipeDocumentId(activeTab));
    const walk = (nodes: LayerNode[]) => {
      for (const n of nodes) {
        if (n.aiRecipe) ids.add(n.id);
        if (n.children?.length) walk(n.children);
      }
    };
    walk(doc.layers);
    return ids;
  }, [activeTab, aiRecipesRev, doc]);

  const handleOpenMcpAssetAsDocument = useCallback(
    async (asset: McpOutputAsset) => {
      await openAnyPath(asset.path);
    },
    [openAnyPath]
  );

  const handleCloseDoc = useCallback(
    async (
      targetDocId: string,
      guard?: {
        expectedSession?: string;
        baseRevision?: number;
        forceDiscard?: boolean;
        reverting?: boolean;
        origKey?: string;
      }
    ): Promise<boolean> => {
      const targetTab = tabsRef.current.find((t) => t.snapshot.document === targetDocId);
      if (!targetTab) {
        if (guard) pendingAppExitRef.current = false;
        return !guard;
      }
      const origKey = checkpointKey(targetTab.snapshot);
      if ((guard?.origKey && guard.origKey !== origKey) ||
          (guard?.expectedSession && guard.expectedSession !== targetTab.snapshot.session)) {
        pendingAppExitRef.current = false;
        return false;
      }
      const stillOpen = () => {
        const valid = !restartingWorkerRef.current &&
          tabsRef.current.some((t) => checkpointKey(t.snapshot) === origKey);
        if (!valid) pendingAppExitRef.current = false;
        return valid;
      };
      if (!stillOpen()) return false;
      const expectedSession = guard?.expectedSession ?? requireWorkerSession(targetTab.snapshot);
      // Batch discards are scoped to the reviewed revision. Only an explicit
      // unversioned discard can close an uncertain or stale single tab.
      const baseRevision = guard?.baseRevision ??
        (guard?.forceDiscard ? undefined : targetTab.snapshot.revision);
      const env = await docCommand("document.close", {
        expectedSession,
        document: targetTab.snapshot.document,
        incarnation: targetTab.snapshot.incarnation,
        ...(typeof baseRevision === "number" ? { baseRevision } : {}),
      }).catch((err) => ({
        ok: false as const,
        error: { code: "ENGINE_EXITED", message: String(err) },
      }));
      if (!stillOpen()) return false;
      recordCommandTiming("document.close", env as Envelope<unknown>);
      // B2: Only remove the tab after worker close succeeds (or doc vanished / engine crashed).
      // If a post-save or intervening edit bumped revision (STALE_REVISION), refresh & abort close!
      if (!env.ok) {
        const code = env.error?.code;
        const workerDead =
          code === "ENGINE_EXITED" ||
          code === "WORKER_CRASHED" ||
          code === "WORKER_UNAVAILABLE" ||
          code === "WORKER_NOT_RUNNING";
        if (code === "STALE_REVISION") {
          pendingAppExitRef.current = false;
          void docCommand<{ snapshot?: DocumentSnapshot }>("document.snapshot", {
            expectedSession,
            document: targetTab.snapshot.document,
            incarnation: targetTab.snapshot.incarnation,
          }).then((snapEnv) => {
            if (stillOpen() && snapEnv.ok && snapEnv.data?.snapshot && checkpointKey(snapEnv.data.snapshot) === origKey) {
              applySnapshot(snapEnv.data.snapshot);
            }
          });
          switchActiveTab(targetDocId);
          setPendingCloseKey(origKey);
          setBanner({
            severity: "warning",
            code,
            message: `New edits arrived on "${targetTab.snapshot.name}" before closing. Review and save before closing.`,
          });
          announce("Document changed before closing; close cancelled.");
          return false;
        }
        if (code === "STALE_SESSION" && !guard?.forceDiscard) {
          pendingAppExitRef.current = false;
          void refreshWorkerStatus();
          handleProtocolFailure("document.close", env as Envelope<unknown>);
          return false;
        }
        if (
          code !== "UNKNOWN_DOCUMENT" &&
          !(code === "STALE_SESSION" && guard?.forceDiscard) &&
          !(workerDead && (guard?.forceDiscard || !needsSave(targetTab)))
        ) {
          handleProtocolFailure("document.close", env as Envelope<unknown>);
          return false;
        }
      }
      if (guard?.forceDiscard || guard?.reverting) {
        try {
          await settleDiscardedDocument(requireWorkerSession(targetTab.snapshot),
            targetTab.snapshot.document, targetTab.snapshot.incarnation);
        } catch (error) {
          setBanner({ severity: "error", message: `Could not confirm discard. Retry closing the tab. ${error}` });
          return false;
        }
        if (!stillOpen()) return false;
        // An explicit discard also acknowledges the recovery file the user opened.
        await discardTabCheckpoint(targetTab, true);
      } else if (!needsSave(targetTab)) {
        await discardTabCheckpoint(targetTab);
      }
      if (!stillOpen()) return false;
      const remaining = tabsRef.current.filter((t) => checkpointKey(t.snapshot) !== origKey);
      const closingActiveNow = activeDocIdRef.current === targetDocId;
      const nextDoc = closingActiveNow ? (remaining[0]?.snapshot.document ?? null) : null;
      // Preserve any pending local-AI stale-revision candidate when its source tab closes
      // so the user can still open it as a new document instead of losing it silently.
      setBanner((prev) => {
        if (prev?.visionConflict?.document === targetDocId) {
          return {
            ...prev,
            severity: "warning",
            message:
              "Source document closed while a local AI result was still pending. Open the result as a new document or discard it.",
            visionConflict: { ...prev.visionConflict, sourceClosed: true },
          };
        }
        return prev;
      });
      if (closingActiveNow) {
        switchActiveTab(nextDoc);
        setDialogs({ compatOpen: false });
      }
      setTabs((prev) => prev.filter((t) => checkpointKey(t.snapshot) !== origKey));
      announce(`Closed ${targetTab.snapshot.name}`);
      return true;
    },
    [announce, applySnapshot, discardTabCheckpoint, handleProtocolFailure, recordCommandTiming, refreshWorkerStatus, switchActiveTab]
  );

  const handleRequestCloseDoc = useCallback(
    (targetDocId: string) => {
      const targetTab = tabsRef.current.find((t) => t.snapshot.document === targetDocId);
      if (!targetTab) return;
      if (
        targetTab.snapshot.dirty ||
        targetTab.recoveredFromCheckpoint ||
        targetTab.uncertainDirty
      ) {
        setPendingCloseKey(checkpointKey(targetTab.snapshot));
        return;
      }
      void handleCloseDoc(targetDocId);
    },
    [handleCloseDoc]
  );

  useEffect(() => {
    const dlg = restartConfirmRef.current;
    if (!dlg) return;
    if (restartConfirmOpen) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [restartConfirmOpen]);

  const handleRestartWorker = useCallback(async (confirmedDiscard = false, cancelActiveOnly?: boolean, operationId?: number) => {
    if (restartingWorkerRef.current) return;
    // Capture currently open tabs so Restart Engine automatically reopens their latest
    // recovery checkpoints (or clean source files) without ever suggesting an internal recovery path!
    const safeUserPath = (p?: string) => (p && !isInternalRecoveryPath(p) ? p : "");
    const prevTabs = tabsRef.current.map((t) => {
      const snap = latestDocument(t.snapshot, latestSnapshotByDocRef.current);
      const projectPath = safeUserPath(snap.path);
      return {
        recoveryKey: t.recoveryKey,
        openedCheckpoint: t.openedCheckpoint,
        name: snap.name,
        suggestedSavePath: safeUserPath(t.suggestedSavePath),
        projectPath,
        reopenPath: projectPath || safeUserPath(snap.importedPath),
        dirty: snap.dirty,
        recoveredFromCheckpoint: t.recoveredFromCheckpoint,
        uncertainDirty: t.uncertainDirty,
        revision: snap.revision,
        checkpointKey: checkpointKey(snap),
        recoveredPath: t.recoveredFromCheckpoint && t.recoveredRevision === snap.revision ? snap.path : undefined,
      };
    });
    // Only a cancellation that interrupts a worker exchange needs recovery.
    // Keep the original operation identity through any confirmation.
    if (!confirmedDiscard) {
      restartSessionRef.current = tabsRef.current[0]?.snapshot.session ?? worker?.session ?? undefined;
      restartCancelOnlyRef.current = Boolean(cancelActiveOnly);
      restartOperationRef.current = operationId;
      setRestartReason(null);
    }
    if (await restartDecision(prevTabs.some(needsSave), confirmedDiscard) === "confirm") {
      setRestartConfirmOpen(true);
      return;
    }
    setRestartConfirmOpen(false);
    restartingWorkerRef.current = true;
    // Recovery has its own busy lifetime. A failed cancel must leave the
    // original command and its retry control alone until that command settles.
    setRestartRunning(true);
    setBanner(null);
    try {
      const status = await restartWorker(confirmedDiscard, restartSessionRef.current, restartCancelOnlyRef.current, restartOperationRef.current);
      // Only a completed restart retires the old session's dialogs and print.
      setSlowWorkerReq(null);
      setBusyCmd(false);
      setDialogs({ creativeFxOpen: false });
      printRequestRef.current += 1;
      creativePipelineRef.current = null;
      restartCancelOnlyRef.current = false;
      pendingAppExitRef.current = false;
      setPendingCloseKey(null);
      setWorker(status);
      tabSwitchGenRef.current += 1;
      nudgeQueueRef.current.items = [];
      restorePreMaskColorsIfNeeded();
      // A checkpoint may finish while cancellation is in progress. Count it
      // only once the host has verified the file and published the manifest.
      await Promise.allSettled(prevTabs.map((tab) => checkpointsRef.current.pending.get(tab.checkpointKey)));
      const completed = checkpointsRef.current.written;
      checkpointsRef.current = new SessionCheckpoints();
      failedCheckpointBackoffRef.current = {};
      latestSnapshotByDocRef.current.clear();
      setExportRecords({});
      controllerRef.current?.cancelActiveGesture();
      activeStrokeIdRef.current = null;
      activeStrokeOriginRef.current = null;
      void controllerRef.current?.cancelActiveStroke();
      blendPreviewsRef.current = new BlendPreviewQueue();
      setTabs([]);
      activeDocIdRef.current = null;
      setActiveDocId(null);
      if (blurPreviewRef.current) {
        blurPreviewRef.current.pending = null;
      }
      setBlurPreview(null);
      blurPreviewRef.current = null;
      controllerRef.current?.setDirectHandle(null);
      if (opacityGestureRef.current) {
        opacityGestureRef.current.canceling = true;
        opacityGestureRef.current.pendingValue = null;
      }
      opacityGestureRef.current = null;
      opacityPendingPreBeginRef.current = null;
      setOpacityDraft(null);
      setCropRect(null);
      controllerRef.current?.setCropRect(null);
      setDraftPathPoints([]);
      controllerRef.current?.setDraftPathPoints([]);
      setInlineTextEditId(null);
      freshTextLayerIdRef.current = null;
      setSplitCompareActive(false);
      controllerRef.current?.setSplitCompare(false);

      // Reopen previously open documents from their latest verified recovery checkpoint (or clean disk file).
      let reopenedCount = 0;
      let recoveredCount = 0;
      let failedCount = 0;
      let lostCount = 0;
      const isTauriEnv = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
      if (isTauriEnv && prevTabs.length > 0) {
        const checkpoints = await listRecoverable().catch((): RecoveryEntry[] => []);
        const byKey = new Map(checkpoints.map((cp) => [cp.docKey, cp]));
        for (const prev of prevTabs) {
          const source = restartSource(
            { ...prev, checkpointRevision: completed.get(prev.checkpointKey)?.revision },
            ownedCheckpoint(prev.recoveryKey ? byKey.get(prev.recoveryKey) : undefined,
              completed.get(prev.checkpointKey) ?? prev.openedCheckpoint)
          );
          const cp = source.recovery;
          if (source.lostEdits) lostCount += 1;
          if (cp) {
            const suggested = safeUserPath(cp.sourcePath) || prev.suggestedSavePath || prev.projectPath || prev.reopenPath;
            const ok = await openAnyPath(cp.checkpointPath, {
              preserveBusy: true,
              recovery: { entry: cp, suggestedSavePath: suggestedXcfPath(suggested), displayName: prev.name },
            });
            if (ok) {
              reopenedCount += 1;
              recoveredCount += 1;
            } else {
              failedCount += 1;
            }
          } else if (source.path) {
            const ok = await openAnyPath(source.path, { preserveBusy: true });
            if (ok) {
              reopenedCount += 1;
            } else {
              failedCount += 1;
            }
          } else {
            failedCount += 1;
          }
        }
      }

      const report = [
        `Engine restarted (PID ${status.pid}). Reopened ${reopenedCount} of ${prevTabs.length} tabs.`,
        recoveredCount ? `${recoveredCount} restored from checkpoints.` : "",
        failedCount ? `${failedCount} could not be reopened.` : "",
        lostCount ? `Uncheckpointed edits were lost in ${lostCount} tab${lostCount === 1 ? "" : "s"}.` : "",
      ].filter(Boolean).join(" ");
      setBanner({ severity: failedCount || lostCount ? "warning" : "info", message: report });
      announce(report);
    } catch (err) {
      const code = (err instanceof Error ? err.message : String(err)).split(":", 1)[0];
      if (code === "CANCEL_FAILED" || code === "CANCEL_IN_PROGRESS") {
        restartCancelOnlyRef.current = false;
        const failed = code === "CANCEL_FAILED";
        const message = failed
          ? "Could not cancel the operation. It may still be running. Try again."
          : "Cancellation is still in progress. Wait a moment before retrying.";
        setBanner({ severity: failed ? "error" : "info", message });
        announce(message);
        return;
      }
      if (code === "NO_ACTIVE_REQUEST" || code === "OPERATION_CANCELLED") {
        restartCancelOnlyRef.current = false;
        setSlowWorkerReq(null);
        setRestartConfirmOpen(false);
        const msg = code === "OPERATION_CANCELLED"
          ? "Operation cancelled." : "Engine operation already finished. Worker left running.";
        setBanner({ severity: "info", message: msg });
        announce(msg);
        return;
      }
      const prefix = "PENDING_UNCERTAINTY: ";
      if (String(err).startsWith(prefix)) {
        const blocked = JSON.parse(String(err).slice(prefix.length)) as {
          session?: string; busy: boolean; pending: Pick<DocumentSnapshot, "session" | "document" | "incarnation" | "exchangeSeq">[];
        };
        restartSessionRef.current = blocked.session ?? undefined;
        setRestartReason(blocked.pending.length
          ? "The engine reported edits whose results could not be verified. Restarting may discard those edits."
          : blocked.busy ? "An engine operation is still in progress. Restarting will interrupt it."
          : "The engine session changed. Review the open documents before restarting.");
        for (const target of blocked.pending) markDocumentUncertain(target, target.exchangeSeq);
        setRestartConfirmOpen(true);
        return;
      }
      restartCancelOnlyRef.current = false;
      setBanner({
        severity: "error",
        message: `Restart failed: ${String(err)}`,
      });
    } finally {
      restartingWorkerRef.current = false;
      setRestartRunning(false);
    }
  }, [
    setCropRect,
    setDraftPathPoints,
    announce, markDocumentUncertain, openAnyPath, restorePreMaskColorsIfNeeded, worker?.session]);

  // Poll lock-free worker progress while a command is busy so a >6s hung operation surfaces a non-blocking Cancel & Recover control!
  useEffect(() => {
    const isTauriEnv = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!busyCmd || !isTauriEnv) {
      setSlowWorkerReq(null);
      return;
    }
    let cancelled = false;
    const poll = () => {
      void getWorkerActiveRequest()
        .then((info) => {
          if (cancelled) return;
          if (info && info.elapsedMs >= 6000) {
            setSlowWorkerReq(info);
          } else {
            setSlowWorkerReq(null);
          }
        })
        .catch(() => {});
    };
    const timer = window.setInterval(poll, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      setSlowWorkerReq(null);
    };
  }, [busyCmd]);

  // Layer selection (with stable Shift-range anchor & Cmd/Ctrl multi-toggle including primary deselect)
  const handleSelectTarget = useCallback(
    (
      nextTarget: ActiveTarget,
      modifiers?: { shift?: boolean; toggle?: boolean; preserveMultiIfSelected?: boolean }
    ) => {
      if (!doc) return;
      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.snapshot.document !== doc.document) return tab;
          let nextSelected = [nextTarget.layerId];
          let resolvedTarget: ActiveTarget = nextTarget;
          let nextAnchor = tab.selectionAnchorId ?? tab.target?.layerId ?? nextTarget.layerId;

          if (modifiers?.toggle) {
            const exists = tab.selectedIds.includes(nextTarget.layerId);
            if (exists && tab.selectedIds.length > 1) {
              nextSelected = tab.selectedIds.filter((id) => id !== nextTarget.layerId);
              if (tab.target?.layerId === nextTarget.layerId) {
                resolvedTarget = { layerId: nextSelected[0], component: "layer" };
              }
            } else if (!exists) {
              nextSelected = [...tab.selectedIds, nextTarget.layerId];
            } else {
              nextSelected = [nextTarget.layerId];
            }
            nextAnchor = resolvedTarget.layerId;
          } else if (modifiers?.shift && (tab.selectionAnchorId || tab.target)) {
            const flat = flattenLayers(tab.snapshot.layers).map((e) => e.layer.id);
            const anchorId = tab.selectionAnchorId ?? tab.target!.layerId;
            const a = flat.indexOf(anchorId);
            const b = flat.indexOf(nextTarget.layerId);
            if (a >= 0 && b >= 0) {
              const lo = Math.min(a, b);
              const hi = Math.max(a, b);
              nextSelected = flat.slice(lo, hi + 1);
            }
            nextAnchor = anchorId;
          } else if (
            modifiers?.preserveMultiIfSelected &&
            tab.selectedIds.length > 1 &&
            tab.selectedIds.includes(nextTarget.layerId)
          ) {
            nextSelected = tab.selectedIds;
            nextAnchor = tab.selectionAnchorId ?? nextTarget.layerId;
          } else {
            nextAnchor = nextTarget.layerId;
          }
          return {
            ...tab,
            target: resolvedTarget,
            selectedIds: nextSelected,
            selectionAnchorId: nextAnchor,
          };
        })
      );
      if (nextTarget.component === "mask") {
        if (!preMaskColorsRef.current) {
          preMaskColorsRef.current = {
            fg: stateRef.current.brushColor,
            bg: stateRef.current.secondaryColor,
          };
        }
        setBrushColor("#ffffff");
        setSecondaryColor("#000000");
      } else if (preMaskColorsRef.current) {
        const saved = preMaskColorsRef.current;
        preMaskColorsRef.current = null;
        setBrushColor(saved.fg);
        setSecondaryColor(saved.bg);
      }
      setBanner((prev) => (prev?.code === "TARGET_LOCKED" ? null : prev));
    },
    [setBrushColor, setSecondaryColor, doc]
  );

  // Layer CRUD & properties
  const handleCreateLayer = useCallback(
    async (kind: "layer" | "group") => {
      if (!doc) return;
      const loc = activeTarget
        ? findLayerLocation(doc.layers, activeTarget.layerId)
        : null;
      const parentId =
        activeLayer?.kind === "group"
          ? activeLayer.id
          : loc?.parentId ?? null;
      const position = activeLayer?.kind === "group" ? 0 : loc?.index ?? 0;

      const env = await docCommand<{
        layerId: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.create", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: {
          kind,
          name: kind === "group" ? "Group" : "New Layer",
          fill: "transparent",
          parentId,
          position,
        },
      });
      recordCommandTiming("layer.create", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
          layerId: env.data.layerId,
          component: "layer",
        });
        announce(kind === "group" ? "Created layer group" : "Created layer");
      } else {
        handleProtocolFailure("layer.create", env);
      }
    },
    [activeLayer, activeTarget, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleDuplicateLayer = useCallback(
    async (layerId: string) => {
      if (!doc) return;
      const rawTargets =
        selectedIds.length > 1 && selectedIds.includes(layerId)
          ? [...selectedIds]
          : [layerId];
      const targetIds = pruneSelectedDescendants(doc.layers, rawTargets);
      if (targetIds.length === 0) return;
      const env = await docCommand<{
        layerId: string;
        layerIds?: string[];
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.duplicate", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments:
          targetIds.length > 1
            ? { layerId: targetIds[0], layerIds: targetIds }
            : { layerId: targetIds[0] },
      });
      recordCommandTiming("layer.duplicate", env);
      if (env.ok && env.data?.snapshot) {
        const createdIds =
          env.data.layerIds && env.data.layerIds.length > 0
            ? env.data.layerIds
            : [env.data.layerId];
        const targetDocId = env.data.snapshot.document;
        applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
          layerId: createdIds[createdIds.length - 1],
          component: "layer",
        });
        if (createdIds.length > 1) {
          setTabs((prev) =>
            prev.map((tab) =>
              tab.snapshot.document === targetDocId
                ? { ...tab, selectedIds: createdIds }
                : tab
            )
          );
        }
        announce(createdIds.length > 1 ? `Duplicated ${createdIds.length} layers` : "Duplicated layer");
      } else {
        handleProtocolFailure("layer.duplicate", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming, selectedIds]
  );

  const handleDeleteLayer = useCallback(
    async (layerId: string, singleOnly = false) => {
      if (!doc) return;
      const rawTargets =
        !singleOnly && selectedIds.length > 1 && selectedIds.includes(layerId)
          ? [...selectedIds]
          : [layerId];
      const targetIds = pruneSelectedDescendants(doc.layers, rawTargets).filter((lid) =>
        Boolean(findLayerById(doc.layers, lid))
      );
      if (targetIds.length === 0) return;
      // Section 6: choose nearest surviving sibling, then parent
      const targetSet = new Set(targetIds);
      const loc = findLayerLocation(doc.layers, layerId);
      let fallbackId: string | null = null;
      if (loc) {
        const after = loc.siblings.slice(loc.index + 1).find((s) => !targetSet.has(s.id));
        const before = loc.siblings
          .slice(0, loc.index)
          .reverse()
          .find((s) => !targetSet.has(s.id));
        fallbackId = after?.id ?? before?.id ?? (loc.parentId && !targetSet.has(loc.parentId) ? loc.parentId : null);
      }

      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.delete", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments:
          targetIds.length > 1
            ? { layerId: targetIds[0], layerIds: targetIds }
            : { layerId: targetIds[0] },
      });
      recordCommandTiming("layer.delete", env);
      if (env.ok && env.data?.snapshot) {
        const curDoc = env.data.snapshot;
        const survivingFallback =
          fallbackId && findLayerById(curDoc.layers, fallbackId)
            ? fallbackId
            : curDoc.layers[0]?.id ?? null;
        applySnapshot(
          curDoc,
          env.data.dirtyRegions,
          survivingFallback ? { layerId: survivingFallback, component: "layer" } : null
        );
        announce(targetIds.length > 1 ? `Deleted ${targetIds.length} layers` : "Deleted layer");
      } else {
        handleProtocolFailure("layer.delete", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming, selectedIds]
  );

  const handleRenameLayer = useCallback(
    async (layerId: string, name: string) => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.rename", {
        expectedSession: requireWorkerSession(doc),
        document: doc.document,
        incarnation: doc.incarnation,
        baseRevision: doc.revision,
        arguments: { layerId, name },
      });
      recordCommandTiming("layer.rename", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(formatCommittedRenameAnnouncement(env.data.snapshot, layerId, name));
      } else {
        handleProtocolFailure("layer.rename", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleReorderLayer = useCallback(
    async (layerId: string, direction: "up" | "down") => {
      if (!doc) return;
      const loc = findLayerLocation(doc.layers, layerId);
      if (!loc) return;
      const nextPos = direction === "up" ? loc.index - 1 : loc.index + 1;
      if (nextPos < 0 || nextPos >= loc.siblings.length) return;

      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.reorder", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: {
          layerId,
          parentId: loc.parentId,
          position: nextPos,
        },
      });
      recordCommandTiming("layer.reorder", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
          layerId,
          component: activeTarget?.component ?? "layer",
        });
        announce(`Moved ${loc.layer.name} ${direction}`);
      } else {
        handleProtocolFailure("layer.reorder", env);
      }
    },
    [activeTarget?.component, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleMoveLayerTo = useCallback(
    async (layerId: string, parentId: string | null, position: number) => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.reorder", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: {
          layerId,
          ...(selectedIds.includes(layerId) && selectedIds.length > 1 ? {layerIds:selectedIds} : {}),
          parentId,
          position: Math.max(0, position),
        },
      });
      recordCommandTiming("layer.reorder", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
          layerId,
          component: activeTarget?.component ?? "layer",
        });
        if (selectedIds.length > 1 && selectedIds.includes(layerId)) {
          setTabs(prev=>prev.map(tab=>tab.snapshot.document===doc.document ? {...tab,selectedIds} : tab));
        }
        announce("Reordered layer");
      } else {
        handleProtocolFailure("layer.reorder", env);
      }
    },
    [activeTarget?.component, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming, selectedIds, setTabs]
  );

  const handleGroupSelected = useCallback(async () => {
    if (!doc) return;
    const prunedIds = pruneSelectedDescendants(doc.layers, selectedIds);
    if (prunedIds.length >= 2) {
      const env = await docCommand<{
        groupId: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.groupSelected", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerIds: prunedIds, name: "Group" },
      });
      recordCommandTiming("layer.groupSelected", env);
      if (env.ok && env.data?.snapshot) {
        const nextGroupId =
          (env.data as { layerId?: string; groupId?: string }).layerId ?? env.data.groupId;
        applySnapshot(
          env.data.snapshot,
          env.data.dirtyRegions,
          nextGroupId ? { layerId: nextGroupId, component: "layer" } : undefined
        );
        announce(`Grouped ${selectedIds.length} layers`);
      } else {
        handleProtocolFailure("layer.groupSelected", env);
      }
    } else {
      await handleCreateLayer("group");
    }
  }, [
    announce,
    applySnapshot,
    doc,
    handleCreateLayer,
    handleProtocolFailure,
    recordCommandTiming,
    selectedIds,
  ]);

  // --- Tier 1 Photoshop Core Layer, Clipboard, Transform & Image Handlers ---
  const handleMergeDown = useCallback(
    async (layerId?: string) => {
      if (!doc) return;
      const targetId = layerId ?? activeLayer?.id;
      if (!targetId) return;
      const env = await docCommand<{
        layerId?: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.mergeDown", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId: targetId },
      });
      recordCommandTiming("layer.mergeDown", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(
          env.data.snapshot,
          env.data.dirtyRegions,
          env.data.layerId ? { layerId: env.data.layerId, component: "layer" } : undefined
        );
        announce("Merged layer down");
      } else {
        handleProtocolFailure("layer.mergeDown", env);
      }
    },
    [activeLayer?.id, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleMergeSelected = useCallback(async () => {
    if (!doc) return;
    if (selectedIds.length <= 1) {
      if (activeLayer) await handleMergeDown(activeLayer.id);
      return;
    }
    const env = await docCommand<{
      layerId?: string;
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[];
    }>("layer.mergeSelected", {
      ...boundDocument(doc),
      baseRevision: doc.revision,
      arguments: { layerIds: selectedIds },
    });
    recordCommandTiming("layer.mergeSelected", env);
    if (env.ok && env.data?.snapshot) {
      applySnapshot(
        env.data.snapshot,
        env.data.dirtyRegions,
        env.data.layerId ? { layerId: env.data.layerId, component: "layer" } : undefined
      );
      announce(`Merged ${selectedIds.length} layers`);
    } else {
      handleProtocolFailure("layer.mergeSelected", env);
    }
  }, [
    activeLayer,
    announce,
    applySnapshot,
    doc,
    handleMergeDown,
    handleProtocolFailure,
    recordCommandTiming,
    selectedIds,
  ]);

  const handleMergeVisible = useCallback(async () => {
    if (!doc) return;
    const env = await docCommand<{
      layerId?: string;
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[];
    }>("layer.mergeVisible", {
      ...boundDocument(doc),
      baseRevision: doc.revision,
      arguments: { discardInvisible: false },
    });
    recordCommandTiming("layer.mergeVisible", env);
    if (env.ok && env.data?.snapshot) {
      applySnapshot(
        env.data.snapshot,
        env.data.dirtyRegions,
        env.data.layerId ? { layerId: env.data.layerId, component: "layer" } : undefined
      );
      announce("Merged all visible layers");
    } else {
      handleProtocolFailure("layer.mergeVisible", env);
    }
  }, [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]);

  const handleStampVisible = useCallback(async () => {
    if (!doc) return;
    await cancelBlendModePreview();
    const env = await docCommand<{
      layerId?: string;
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[];
    }>("layer.stampVisible", {
      ...boundDocument(doc),
      baseRevision: latestDocument(doc, latestSnapshotByDocRef.current).revision,
      arguments: { name: "Stamped Visible" },
    });
    recordCommandTiming("layer.stampVisible", env);
    if (env.ok && env.data?.snapshot) {
      applySnapshot(
        env.data.snapshot,
        env.data.dirtyRegions,
        env.data.layerId ? { layerId: env.data.layerId, component: "layer" } : undefined
      );
      announce("Stamped visible composite to new top layer");
    } else {
      handleProtocolFailure("layer.stampVisible", env);
    }
  }, [cancelBlendModePreview, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]);

  const handleFlattenImage = useCallback(async () => {
    if (!doc) return;
    const env = await docCommand<{
      layerId?: string;
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[];
    }>("image.flatten", {
      ...boundDocument(doc),
      baseRevision: doc.revision,
      arguments: {},
    });
    recordCommandTiming("image.flatten", env);
    if (env.ok && env.data?.snapshot) {
      applySnapshot(
        env.data.snapshot,
        env.data.dirtyRegions,
        env.data.layerId ? { layerId: env.data.layerId, component: "layer" } : undefined
      );
      announce("Flattened image");
    } else {
      handleProtocolFailure("image.flatten", env);
    }
  }, [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]);

  const handleUngroupLayer = useCallback(
    async (layerId?: string) => {
      if (!doc) return;
      const targetId = layerId ?? activeLayer?.id;
      if (!targetId) return;
      const env = await docCommand<{
        layerId?: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.ungroup", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId: targetId },
      });
      recordCommandTiming("layer.ungroup", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(
          env.data.snapshot,
          env.data.dirtyRegions,
          env.data.layerId ? { layerId: env.data.layerId, component: "layer" } : undefined
        );
        announce("Ungrouped layers");
      } else {
        handleProtocolFailure("layer.ungroup", env);
      }
    },
    [activeLayer?.id, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleRasterizeLayer = useCallback(
    async (layerId?: string) => {
      if (!doc) return;
      const targetId = layerId ?? activeLayer?.id;
      if (!targetId) return;
      const env = await docCommand<{
        layerId?: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.rasterize", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId: targetId },
      });
      recordCommandTiming("layer.rasterize", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(
          env.data.snapshot,
          env.data.dirtyRegions,
          env.data.layerId ? { layerId: env.data.layerId, component: "layer" } : undefined
        );
        announce("Rasterized layer");
      } else {
        handleProtocolFailure("layer.rasterize", env);
      }
    },
    [activeLayer?.id, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleApplyMask = useCallback(
    async (layerId?: string) => {
      if (!doc) return;
      const targetId = layerId ?? activeLayer?.id;
      if (!targetId) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("mask.delete", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId: targetId, apply: true },
      });
      recordCommandTiming("mask.delete", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
          layerId: targetId,
          component: "layer",
        });
        announce("Applied layer mask permanently");
      } else {
        handleProtocolFailure("mask.delete", env);
      }
    },
    [activeLayer?.id, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleInvertMask = useCallback(
    async (layerId?: string) => {
      if (!doc) return;
      const targetId = layerId ?? activeLayer?.id;
      if (!targetId) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("mask.invert", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId: targetId },
      });
      recordCommandTiming("mask.invert", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce("Inverted layer mask");
      } else {
        handleProtocolFailure("mask.invert", env);
      }
    },
    [activeLayer?.id, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleSelectLayerAlpha = useCallback(
    async (
      layerId: string,
      mode: SelectionMode = "replace",
      fromMask = false
    ) => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("select.fromLayerAlpha", {
        ...boundDocument(doc),
        arguments: fromMask ? { layerId, mode, fromMask: true } : { layerId, mode },
      });
      recordCommandTiming("select.fromLayerAlpha", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(
          fromMask
            ? "Loaded selection from layer mask"
            : "Loaded selection from layer transparency"
        );
      } else {
        handleProtocolFailure("select.fromLayerAlpha", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleSoloLayer = useCallback(
    async (layerId: string) => {
      if (!doc) return;
      // Collect every node in the nested layer tree plus ancestor IDs of target layer
      const allLayers: LayerNode[] = [];
      const walk = (nodes: LayerNode[]) => {
        for (const n of nodes) {
          allLayers.push(n);
          if (n.children && n.children.length > 0) walk(n.children);
        }
      };
      walk(doc.layers);

      const origin = {
        document: doc.document,
        incarnation: doc.incarnation,
        session: doc.session,
      };
      const saved = soloRestoreRef.current;
      if (saved && saved.layerId === layerId) {
        soloRestoreRef.current = null;
        for (const l of allLayers) {
          const want = saved.prevVis[l.id] ?? true;
          if (l.visible !== want) {
            await stateRef.current.toggleVisibility(l.id, want, origin);
          }
        }
        announce("Restored layer visibility");
        return;
      }

      // Compute ancestor group chain + descendants of layerId so soloing inside a group stays visible!
      const keepVisible = new Set<string>([layerId]);
      const collectAncestors = (nodes: LayerNode[], target: string, trail: string[]): boolean => {
        for (const n of nodes) {
          if (n.id === target) {
            for (const aid of trail) keepVisible.add(aid);
            return true;
          }
          if (n.children && collectAncestors(n.children, target, [...trail, n.id])) {
            return true;
          }
        }
        return false;
      };
      collectAncestors(doc.layers, layerId, []);
      const targetNode = findLayerById(doc.layers, layerId);
      if (targetNode?.children) {
        const addDescendants = (nodes: LayerNode[]) => {
          for (const c of nodes) {
            keepVisible.add(c.id);
            if (c.children) addDescendants(c.children);
          }
        };
        addDescendants(targetNode.children);
      }

      const prevVis: Record<string, boolean> = {};
      for (const l of allLayers) prevVis[l.id] = l.visible;
      soloRestoreRef.current = { layerId, prevVis };
      for (const l of allLayers) {
        const want = keepVisible.has(l.id);
        if (l.visible !== want) {
          await stateRef.current.toggleVisibility(l.id, want, origin);
        }
      }
      announce("Soloed layer (⌥-click eye again to restore)");
    },
    [announce, doc]
  );

  const handleFlipLayer = useCallback(
    async (layerId: string, direction: "horizontal" | "vertical") => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.flip", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId, direction },
      });
      recordCommandTiming("layer.flip", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(`Flipped layer ${direction}`);
      } else {
        handleProtocolFailure("layer.flip", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleRotateLayer90 = useCallback(
    async (layerId: string, direction: "cw" | "ccw" | "180") => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.rotate90", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId, direction },
      });
      recordCommandTiming("layer.rotate90", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(`Rotated layer ${direction.toUpperCase()}`);
      } else {
        handleProtocolFailure("layer.rotate90", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleFlipImage = useCallback(
    async (direction: "horizontal" | "vertical") => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("image.flip", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { direction },
      });
      recordCommandTiming("image.flip", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(`Flipped canvas ${direction}`);
      } else {
        handleProtocolFailure("image.flip", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleRotateImage90 = useCallback(
    async (direction: "cw" | "ccw" | "180") => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("image.rotate90", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { direction },
      });
      recordCommandTiming("image.rotate90", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        controllerRef.current?.fitToViewport();
        announce(`Rotated canvas ${direction.toUpperCase()}`);
      } else {
        handleProtocolFailure("image.rotate90", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleScaleImage = useCallback(
    async (width: number, height: number, interpolation: ScaleInterpolation, confirmScale = false) => {
      if (!doc) return;
      setBusyCmd(true);
      try {
        const env = await docCommand<{
          snapshot: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("image.scale", {
          ...boundDocument(doc),
          baseRevision: doc.revision,
          arguments: { width, height, interpolation, ...(confirmScale ? { confirmScale } : {}) },
        });
        recordCommandTiming("image.scale", env);
        if (env.ok && env.data?.snapshot) {
          applySnapshot(env.data.snapshot, env.data.dirtyRegions);
          controllerRef.current?.fitToViewport();
          announce(`Resized image to ${width} × ${height} px (${interpolation})`);
        } else {
          const confirm = env.error?.code === "SCALE_REQUIRES_CONFIRMATION";
          if (!confirm) handleProtocolFailure("image.scale", env);
          return { message: env.error?.message || "Could not resize the image.", confirm };
        }
      } finally {
        setBusyCmd(false);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  // --- Tier 3 Color Mode, Bit Depth, ICC Profiles & Native Print (⌘P) ---
  const handleConvertMode = useCallback(
    async (mode: ColorModeOption, options?: IndexedOptions) => {
      if (!doc) return;
      if (mode === "indexed" && !options) {
        setIndexedTarget(checkpointKey(doc));
        return;
      }
      setBusyCmd(true);
      try {
        const env = await docCommand<{
          snapshot: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("image.convertMode", {
          ...boundDocument(doc),
          baseRevision: doc.revision,
          arguments: { mode, ...options },
        });
        recordCommandTiming("image.convertMode", env);
        if (env.ok && env.data?.snapshot) {
          applySnapshot(env.data.snapshot, [
            { x: 0, y: 0, width: env.data.snapshot.width, height: env.data.snapshot.height },
          ]);
          if (mode === "indexed") setIndexedTarget(null);
          const count = env.data.snapshot.colorProfile?.indexedColors?.length;
          const modeName =
            mode === "cmyk-proof"
              ? "CMYK Print (Live ICC Proof)"
              : mode === "indexed"
              ? "Indexed Color" + (count ? ` (${count} ${count === 1 ? "color" : "colors"})` : "")
              : mode === "grayscale"
              ? "Grayscale"
              : "RGB Color";
          announce(`Converted image to ${modeName}`);
        } else {
          handleProtocolFailure("image.convertMode", env);
          if (options) throw new Error(env.error?.message || "Indexed conversion failed.");
        }
      } finally {
        setBusyCmd(false);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleConvertPrecision = useCallback(
    async (precision: PrecisionOption) => {
      if (!doc) return;
      setBusyCmd(true);
      try {
        const env = await docCommand<{
          snapshot: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("image.convertPrecision", {
          ...boundDocument(doc),
          baseRevision: doc.revision,
          arguments: { precision },
        });
        recordCommandTiming("image.convertPrecision", env);
        if (env.ok && env.data?.snapshot) {
          applySnapshot(env.data.snapshot, [
            { x: 0, y: 0, width: env.data.snapshot.width, height: env.data.snapshot.height },
          ]);
          const precLabel: Record<PrecisionOption, string> = {
            u8: "8-bit Integer",
            u16: "16-bit Integer",
            "u16-linear": "16-bit Linear",
            f16: "16-bit Half-Float HDR",
            f32: "32-bit Float Linear HDR",
            "f32-non-linear": "32-bit Float Perceptual",
          };
          announce(`Converted bit depth to ${precLabel[precision]}`);
        } else {
          handleProtocolFailure("image.convertPrecision", env);
        }
      } finally {
        setBusyCmd(false);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleColorProfileAction = useCallback(
    async (params: {
      action: "convert" | "assign" | "softProof";
      preset?: ProfilePreset;
      iccPath?: string;
      intent?: RenderingIntent;
      bpc?: boolean;
    }) => {
      if (!doc) return;
      setBusyCmd(true);
      try {
        const env = await docCommand<{
          profileLabel?: string;
          simulationLabel?: string;
          snapshot: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("image.colorProfile", {
          ...boundDocument(doc),
          arguments: params,
        });
        recordCommandTiming("image.colorProfile", env);
        if (env.ok && env.data) {
          if (env.data.snapshot) {
            applySnapshot(env.data.snapshot, [
              { x: 0, y: 0, width: env.data.snapshot.width, height: env.data.snapshot.height },
            ]);
          }
          announce(
            params.action === "softProof"
              ? env.data.simulationLabel
                ? `Soft proofing: ${env.data.simulationLabel}`
                : "Soft proofing disabled"
              : `Active ICC profile: ${env.data.profileLabel ?? "Updated"}`
          );
        } else {
          handleProtocolFailure("image.colorProfile", env);
        }
      } finally {
        setBusyCmd(false);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  // Pillar 1: Clipping Masks, Adjustment Layers, Layer Styles (fx), 3D LUTs, Range Masks & Frequency Separation
  const handleToggleClipping = useCallback(
    async (layerId: string, clipped: boolean) => {
      if (!doc) return;
      setBusyCmd(true);
      try {
        const env = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
          "layer.setClipping",
          {
            ...boundDocument(doc),
            arguments: { layerId, clipped },
          }
        );
        recordCommandTiming("layer.setClipping", env);
        if (env.ok && env.data) {
          if (env.data.snapshot) applySnapshot(env.data.snapshot, env.data.dirtyRegions);
          announce(clipped ? "Created Clipping Mask" : "Released Clipping Mask");
        } else {
          handleProtocolFailure("layer.setClipping", env);
        }
      } finally {
        setBusyCmd(false);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleAddAdjustmentLayer = useCallback(
    async (kind: string, clipToBelow = false) => {
      if (!doc) return;
      setAdjMenuOpen(false);
      setBusyCmd(true);
      try {
        const env = await docCommand<{
          layerId?: string;
          filterId?: string;
          snapshot?: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("layer.addAdjustment", {
          ...boundDocument(doc),
          arguments: {
            kind,
            clipToBelow,
            ...(activeLayer ? { afterLayerId: activeLayer.id } : {}),
          },
        });
        recordCommandTiming("layer.addAdjustment", env);
        if (env.ok && env.data) {
          if (env.data.snapshot) applySnapshot(env.data.snapshot, env.data.dirtyRegions);
          if (env.data.layerId) {
            setTabs((prev) =>
              prev.map((t) =>
                t.snapshot.document === doc.document
                  ? {
                      ...t,
                      target: { layerId: env.data!.layerId!, component: "layer" },
                      selectedIds: [env.data!.layerId!],
                      selectedFilterId: env.data!.filterId ?? null,
                    }
                  : t
              )
            );
          }
          announce(`Added ${kind} adjustment layer with mask`);
        } else {
          handleProtocolFailure("layer.addAdjustment", env);
        }
      } finally {
        setBusyCmd(false);
      }
    },
    [activeLayer, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleApplyLayerStyles = useCallback(
    async (layerId: string, styles: LayerStylesConfig) => {
      if (!doc) return;
      setBusyCmd(true);
      try {
        const env = await docCommand<{
          fxLayerId?: string;
          snapshot?: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("layer.applyStyle", {
          ...boundDocument(doc),
          arguments: { layerId, styles },
        });
        recordCommandTiming("layer.applyStyle", env);
        if (env.ok && env.data) {
          if (env.data.snapshot) applySnapshot(env.data.snapshot, env.data.dirtyRegions);
          announce("Updated Layer Styles (fx)");
        } else {
          handleProtocolFailure("layer.applyStyle", env);
        }
      } finally {
        setBusyCmd(false);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleApplyLut = useCallback(
    async (opts: { preset?: LutPresetId; cubePath?: string; strength: number; asNewLayer: boolean }, meta?: StudioCommitMeta) => {
      if (!doc || !activeLayer) return;
      const targetComp: "layer" | "mask" =
        !opts.asNewLayer && activeTarget?.component === "mask" && activeLayer.hasMask ? "mask" : "layer";
      setBusyCmd(true);
      try {
        const env = await docCommand<{
          layerId?: string;
          snapshot?: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("layer.applyLut", {
          ...boundDocument(doc),
          ...(meta && { expectedSession: meta.expectedSession, baseRevision: meta.baseRevision }),
          arguments: {
            layerId: activeLayer.id,
            component: targetComp,
            ...(opts.preset ? { preset: opts.preset } : {}),
            ...(opts.cubePath ? { cubePath: opts.cubePath } : {}),
            strength: opts.strength,
            asNewLayer: opts.asNewLayer,
          },
        });
        recordCommandTiming("layer.applyLut", env);
        if (env.ok && env.data) {
          if (env.data.snapshot) applySnapshot(env.data.snapshot, env.data.dirtyRegions);
          announce(
            `Applied 3D LUT (${opts.cubePath ? opts.cubePath.split("/").pop() : opts.preset})` +
              (targetComp === "mask" && !opts.asNewLayer ? " to mask" : "")
          );
        } else {
          handleProtocolFailure("layer.applyLut", env);
          if (meta) throw new Error(env.error?.message ?? "Failed to apply preset");
        }
      } finally {
        setBusyCmd(false);
      }
    },
    [activeLayer, activeTarget, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleApplyRangeMask = useCallback(
    async (opts: {
      mode: RangeMaskMode;
      min: number;
      max: number;
      feather: number;
      invert: boolean;
      target: "selection" | "mask";
    }) => {
      if (!doc) return;
      setBusyCmd(true);
      try {
        const env = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
          "select.byRange",
          {
            ...boundDocument(doc),
            arguments: {
              ...opts,
              ...(activeLayer ? { layerId: activeLayer.id } : {}),
            },
          }
        );
        recordCommandTiming("select.byRange", env);
        if (env.ok && env.data) {
          if (env.data.snapshot) applySnapshot(env.data.snapshot, env.data.dirtyRegions);
          announce(
            opts.target === "mask"
              ? `Applied ${opts.mode} range mask to layer`
              : `Loaded ${opts.mode} range into selection`
          );
        } else {
          handleProtocolFailure("select.byRange", env);
        }
      } finally {
        setBusyCmd(false);
      }
    },
    [activeLayer, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleFrequencySeparation = useCallback(
    async (layerId?: string, radius = 4.0) => {
      if (!doc) return;
      setBusyCmd(true);
      try {
        const env = await docCommand<{
          groupId?: string;
          snapshot?: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("image.frequencySeparation", {
          ...boundDocument(doc),
          arguments: {
            radius,
            ...(layerId ? { layerId } : activeLayer ? { layerId: activeLayer.id } : {}),
          },
        });
        recordCommandTiming("image.frequencySeparation", env);
        if (env.ok && env.data) {
          if (env.data.snapshot) applySnapshot(env.data.snapshot, env.data.dirtyRegions);
          announce("Created Frequency Separation group (High Texture + Low Color)");
        } else {
          handleProtocolFailure("image.frequencySeparation", env);
        }
      } finally {
        setBusyCmd(false);
      }
    },
    [activeLayer, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  // Pillar 2: Apple Neural Engine Lift Subject, Select Sky, Refine Edge, Metal Super-Res, Auto-Enhance & Match Color
  const runLocalVisionOnTarget = useCallback(
    async (
      target: {
        document: string;
        incarnation: number;
        session?: string;
        layerId: string;
      },
      action: "lift-subject" | "select-sky" | "auto-enhance" | "super-res",
      opts?: { scale?: 2 | 4; denoise?: number; invertMask?: boolean }
    ): Promise<"applied" | "conflict" | "error"> => {
      setBusyCmd(true);
      try {
        const res = await localVisionAction({
          document: target.document,
          incarnation: target.incarnation,
          expectedSession: requireWorkerSession(target),
          layerId: target.layerId,
          action,
          scale: opts?.scale,
          denoise: opts?.denoise,
          invertMask: opts?.invertMask,
        });
        if (res.staleConflict) {
          const conflict = res.staleConflict;
          void docCommand<{ snapshot?: DocumentSnapshot }>("document.snapshot", {
            expectedSession: conflict.session,
            document: conflict.document,
            incarnation: conflict.incarnation,
          }).then((snapEnv) => {
            if (snapEnv.ok && snapEnv.data?.snapshot) {
              applySnapshot(snapEnv.data.snapshot);
            }
          });
          setBanner({
            severity: "warning",
            code: "STALE_REVISION",
            message: conflict.message,
            visionConflict: conflict,
          });
          announce(`${conflict.message} Actions available.`);
          return "conflict";
        }
        if (res.envelope?.ok && res.envelope.data?.snapshot) {
          applySnapshot(res.envelope.data.snapshot, res.envelope.data.dirtyRegions);
        }
        if (res.envelope && !res.envelope.ok) {
          handleProtocolFailure(`vision.${action}`, res.envelope);
          return "error";
        }
        const engineLabel = platformCaps?.engineLabel ?? "Local Engine";
        const msg =
          action === "lift-subject"
            ? opts?.invertMask
              ? `Masked subject via ${engineLabel}`
              : `Isolated subject matte via ${engineLabel}`
            : action === "select-sky"
            ? `Isolated sky matte via ${engineLabel}`
            : action === "auto-enhance"
            ? `Applied Auto-Enhance via ${engineLabel}`
            : `Upscaled layer ${opts?.scale ?? 2}× via ${engineLabel}`;
        announce(msg);
        return "applied";
      } catch (err) {
        setBanner({ severity: "error", message: String(err) });
        return "error";
      } finally {
        setBusyCmd(false);
      }
    },
    [announce, applySnapshot, handleProtocolFailure, platformCaps?.engineLabel]
  );

  const handleLocalVision = useCallback(
    async (
      action: "lift-subject" | "select-sky" | "auto-enhance" | "super-res",
      opts?: { scale?: 2 | 4; denoise?: number; invertMask?: boolean },
      reportFailure = false
    ) => {
      if (!doc || !activeLayer) return;
      const outcome = await runLocalVisionOnTarget(
        {
          document: doc.document,
          incarnation: doc.incarnation,
          session: doc.session,
          layerId: activeLayer.id,
        },
        action,
        opts
      );
      if (reportFailure && outcome === "error") throw new Error("Local enhancement failed. See the engine error for details.");
    },
    [activeLayer, doc, runLocalVisionOnTarget]
  );

  const handleResolveVisionConflict = useCallback(
    async (
      choice: "place-as-layer" | "open-as-document" | "rerun" | "discard",
      conflict: VisionStaleConflict & { sourceClosed?: boolean }
    ) => {
      if (choice === "rerun") {
        // H2: Validate and target the EXACT originating tab & layer, and keep
        // the prior candidate on disk until the rerun actually succeeds!
        const originTab = tabsRef.current.find(
          (t) =>
            t.snapshot.document === conflict.document &&
            t.snapshot.incarnation === conflict.incarnation &&
            (!t.snapshot.session || t.snapshot.session === conflict.session)
        );
        if (!originTab || !findLayerById(originTab.snapshot.layers, conflict.layerId)) {
          setBanner({
            severity: "warning",
            message:
              "The original document or layer is no longer open. Use 'Open as New Document' or 'Discard'.",
            visionConflict: { ...conflict, sourceClosed: true },
          });
          return;
        }
        announce("Re-running local AI on latest revision of the original layer");
        const outcome = await runLocalVisionOnTarget(
          {
            document: originTab.snapshot.document,
            incarnation: originTab.snapshot.incarnation,
            session: originTab.snapshot.session ?? conflict.session,
            layerId: conflict.layerId,
          },
          conflict.action,
          {
            scale: conflict.scale === 4 ? 4 : conflict.scale === 2 ? 2 : undefined,
            denoise: conflict.denoise ?? undefined,
            invertMask: conflict.invertMask,
          }
        );
        if (outcome === "applied") {
          setBanner(null);
          void localVisionResolveConflict({
            resolution: "discard",
            document: conflict.document,
            incarnation: conflict.incarnation,
            expectedSession: conflict.session,
            layerId: conflict.layerId,
            action: conflict.action,
            candidatePath: conflict.candidatePath,
            invertMask: conflict.invertMask,
          }).catch(() => {});
        }
        return;
      }

      setBusyCmd(true);
      try {
        if (choice === "open-as-document") {
          const res = await localVisionResolveConflict({
            resolution: "open-as-document",
            document: conflict.document,
            incarnation: conflict.incarnation,
            expectedSession: conflict.session,
            layerId: conflict.layerId,
            action: conflict.action,
            candidatePath: conflict.candidatePath,
            invertMask: conflict.invertMask,
          });
          const detached = res.envelope?.ok ? res.envelope.data?.snapshot : undefined;
          if (detached) {
            const importedSnap = { ...detached, dirty: true };
            const firstL = pickDefaultLayer(importedSnap.layers);
            const newTab: OpenTab = {
              snapshot: importedSnap,
              target: firstL ? { layerId: firstL.id, component: "layer" } : null,
              selectedIds: firstL ? [firstL.id] : [],
              selectedFilterId: null,
              recoveryKey: makeRecoveryKey(),
            };
            latestSnapshotByDocRef.current.set(importedSnap.document, importedSnap);
            setTabs((prev) => [...prev, newTab]);
            // The staged image is gone. Start the first autosave now.
            checkpointTab(newTab);
            await switchActiveTab(importedSnap.document);
            setBanner(null);
            announce("Opened pending local AI result as a new document");
            return;
          }
          setBanner({
            severity: "error",
            message: res.envelope?.error?.message ?? "Could not open pending AI result as a new document.",
            visionConflict: conflict,
          });
          return;
        }
        if (choice === "place-as-layer") {
          const originOpen = tabsRef.current.some(
            (t) =>
              t.snapshot.document === conflict.document &&
              t.snapshot.incarnation === conflict.incarnation
          );
          if (!originOpen) {
            setBanner({
              severity: "warning",
              message:
                "The original document was closed. Open the pending AI result as a new document or discard it.",
              visionConflict: { ...conflict, sourceClosed: true },
            });
            return;
          }
          const res = await localVisionResolveConflict({
            resolution: "place-as-layer",
            document: conflict.document,
            incarnation: conflict.incarnation,
            expectedSession: conflict.session,
            layerId: conflict.layerId,
            action: conflict.action,
            candidatePath: conflict.candidatePath,
            invertMask: conflict.invertMask,
          });
          if (res.envelope?.ok && res.envelope.data?.snapshot) {
            applySnapshot(res.envelope.data.snapshot, res.envelope.data.dirtyRegions);
          }
          setBanner(null);
          announce("Placed local AI result as a new layer");
          return;
        }
        await localVisionResolveConflict({
          resolution: "discard",
          document: conflict.document,
          incarnation: conflict.incarnation,
          expectedSession: conflict.session,
          layerId: conflict.layerId,
          action: conflict.action,
          candidatePath: conflict.candidatePath,
          invertMask: conflict.invertMask,
        });
        setBanner(null);
        announce("Discarded stale local AI result");
      } catch (err) {
        setBanner({ severity: "error", message: String(err), visionConflict: conflict });
      } finally {
        setBusyCmd(false);
      }
    },
    [announce, applySnapshot, checkpointTab, runLocalVisionOnTarget, switchActiveTab]
  );

  const handleLocalRefineMask = useCallback(
    async (params: {
      selection: boolean;
      asCopy: boolean;
      smooth: number;
      feather: number;
      contrast: number;
      shiftEdge: number;
      decontaminate: number;
    }) => {
      if (!doc || !activeLayer) return;
      setBusyCmd(true);
      try {
        const env = await localRefineMask({
          document: doc.document,
          incarnation: doc.incarnation,
          expectedSession: requireWorkerSession(doc),
          layerId: activeLayer.id,
          expectedRevision: doc.revision,
          ...params,
        });
        if (!env.ok || !env.data?.snapshot) throw new Error(env.error?.message ?? "Mask was not applied");
        {
          applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        }
        announce(params.asCopy ? "Created a masked layer" : "Applied refined mask");
      } finally {
        setBusyCmd(false);
      }
    },
    [activeLayer, announce, applySnapshot, doc]
  );

  const handleLocalMatchColor = useCallback(
    async (referencePath: string, strength: number) => {
      if (!doc || !activeLayer) return;
      setBusyCmd(true);
      try {
        const env = await localMatchColor({
          document: doc.document,
          incarnation: doc.incarnation,
          expectedSession: requireWorkerSession(doc),
          layerId: activeLayer.id,
          referencePath,
          strength,
        });
        if (!env.ok) throw new Error(env.error?.message ?? "Color matching failed");
        if (env.data?.snapshot) {
          applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        }
        announce("Matched CIE L*a*b* color mood from reference photo");
      } catch (err) {
        setBanner({ severity: "error", message: String(err) });
        throw err;
      } finally {
        setBusyCmd(false);
      }
    },
    [activeLayer, announce, applySnapshot, doc]
  );

  const handleCommitColorWheels = useCallback(
    async (
      rgba: Uint8Array | Float32Array,
      width: number,
      height: number,
      asNewLayer: boolean,
      meta?: StudioCommitMeta
    ) => {
      if (!doc || !activeLayer) return;
      const targetComp: "layer" | "mask" =
        meta?.component ?? (activeTarget?.component === "mask" && activeLayer.hasMask ? "mask" : "layer");
      setBusyCmd(true);
      try {
        const env = await layerCommitRgbaBytes({
          document: doc.document,
          incarnation: doc.incarnation,
          expectedSession: meta?.expectedSession ?? requireWorkerSession(doc),
          baseRevision: meta?.baseRevision,
          layerId: activeLayer.id,
          component: asNewLayer ? undefined : targetComp,
          width,
          height,
          rgba,
          bitDepth: rgba instanceof Float32Array ? 32 : 8,
          asNewLayerName: asNewLayer ? `${activeLayer.name} · Color Grade` : undefined,
        });
        if (env.ok && env.data?.snapshot) {
          applySnapshot(env.data.snapshot, env.data.dirtyRegions);
          announce("Applied 3-Way Color Wheels grade");
        } else {
          handleProtocolFailure(asNewLayer ? "layer.pastePng" : "layer.replacePixels", env);
          throw new Error(env.error?.message ?? "Failed to apply Color Wheels grade");
        }
      } catch (err) {
        setBanner({ severity: "error", message: String(err) });
        throw err;
      } finally {
        setBusyCmd(false);
      }
    },
    [activeLayer, activeTarget?.component, announce, applySnapshot, doc, handleProtocolFailure]
  );

  const handleOfflineGenerativeExpand = useCallback(async () => {
    if (!doc || !activeLayer || !cropRect) return;
    setBusyCmd(true);
    try {
      const res = await localGenerativeExpand({
        document: doc.document,
        incarnation: doc.incarnation,
        expectedSession: requireWorkerSession(doc),
        layerId: activeLayer.id,
        x: cropRect.x,
        y: cropRect.y,
        width: cropRect.width,
        height: cropRect.height,
      });
      if (res.envelope?.ok && res.envelope.data?.snapshot) {
        applySnapshot(res.envelope.data.snapshot, res.envelope.data.dirtyRegions);
      }
      setCropRect(null);
      controllerRef.current?.setCropRect(null);
      announce(`Offline Generative Expand complete (${res.width}×${res.height} · ${res.engine})`);
    } catch (err) {
      setBanner({ severity: "error", message: String(err) });
    } finally {
      setBusyCmd(false);
    }
  }, [setCropRect, activeLayer, announce, applySnapshot, cropRect, doc]);

  const handleNewFromClipboard = useCallback(() => runClipboardTask(async () => {
    setBusyCmd(true);
    let clipPath: string | null = null;
    try {
      clipPath = await clipboardReadPng();
      if (!clipPath) {
        setBanner({
          severity: "info",
          message: "No image found on the system clipboard. Copy any image or screenshot first, then press ⌥⌘V.",
        });
        return;
      }
      if (await openAnyPath(clipPath, { fromClipboard: true })) {
        announce("Created new document directly from system clipboard");
      }
    } catch (err) {
      setBanner({ severity: "error", message: String(err) });
    } finally {
      if (clipPath) void clipboardReleasePng(clipPath);
      setBusyCmd(false);
    }
  }), [announce, openAnyPath, runClipboardTask]);

  const handlePlacePathAsLayer = useCallback(
    async (filePath: string) => {
      const active = tabsRef.current.find((t) => t.snapshot.document === activeDocIdRef.current)?.snapshot ?? doc;
      if (!active) return;
      const currentDoc = latestDocument(active, latestSnapshotByDocRef.current);
      setBusyCmd(true);
      try {
        const isExternal = imageOpenRoute(filePath) === "external";
        if (isExternal) {
          const imp = await importExternalImage(filePath);
          const stagedPaths = stagedImportFiles(imp, filePath);
          try {
            if (imp.kind === "psd-layers" && imp.layers.length > 0) {
              const docId = currentDoc.document;
              const inc = currentDoc.incarnation;
              let latestSnap = currentDoc;
              const rootGrp = await docCommand<{ layerId?: string; snapshot: DocumentSnapshot }>(
                "layer.create",
                {
                  expectedSession: requireWorkerSession(currentDoc),
                  document: docId,
                  incarnation: inc,
                  baseRevision: latestDocument(currentDoc, latestSnapshotByDocRef.current).revision,
                  arguments: { kind: "group", name: imp.name || "Imported PSD", position: 0 },
                }
              );
              if (!rootGrp.ok || !rootGrp.data?.snapshot || !rootGrp.data.layerId) {
                handleProtocolFailure("layer.create", rootGrp);
                return;
              }
              latestSnap = rootGrp.data.snapshot;
              const rootGroupId = rootGrp.data.layerId;
              const failed: string[] = [];
              const warnings = [...(imp.warnings ?? [])];
              const idMap = new Map<string, string>();
              const attributes = placementAttributes(
                (command, args) => docCommand<PlacementResult>(command, {
                  expectedSession: requireWorkerSession(currentDoc), document: docId, incarnation: inc, arguments: args,
                }),
                (snap) => { latestSnap = snap; },
                warnings
              );
              for (const pl of imp.layers) {
                const parentId = pl.parentId ? idMap.get(pl.parentId) ?? rootGroupId : rootGroupId;
                const result = await placePsdLayer(
                  (command, args) => docCommand<PlacementResult>(command, {
                    expectedSession: requireWorkerSession(currentDoc), document: docId, incarnation: inc, arguments: args,
                  }), pl, warnings, parentId, imp.iccPath,
                );
                if (!result.ok || !result.data?.snapshot || !result.data.layerId) {
                  failed.push(`${pl.name || "Layer"}: ${result.error?.message ?? "missing layer result"}`);
                  continue;
                }
                latestSnap = result.data.snapshot;
                const lid = result.data.layerId;
                if (pl.id) idMap.set(pl.id, lid);
                await attributes.apply(pl, lid);
              }
              await attributes.finish();
              applySnapshot(latestSnap, undefined, { layerId: rootGroupId, component: "layer" });
              const summary = placementSummary(imp.name, imp.layers.length, failed, warnings);
              if (summary.warning) setBanner({ severity: "warning", message: summary.message });
              announce(summary.message);
              return;
            }
            const embedPath = imp.rasterPath ?? imp.layers[0]?.pngPath;
            if (!embedPath) {
              setBanner({ severity: "error", message: `Could not decode dropped file ${filePath}` });
              return;
            }
            const pasted = await docCommand<{
              layerId: string;
              snapshot: DocumentSnapshot;
              dirtyRegions?: DirtyRect[];
            }>("layer.pastePng", {
              document: currentDoc.document,
              incarnation: currentDoc.incarnation,
              expectedSession: requireWorkerSession(currentDoc),
              baseRevision: latestDocument(currentDoc, latestSnapshotByDocRef.current).revision,
              arguments: { path: embedPath, x: 0, y: 0, name: imp.name || "Dropped Layer", position: 0,
                ...(imp.iccPath ? { iccPath: imp.iccPath } : {}) },
            });
            recordCommandTiming("layer.pastePng", pasted);
            if (pasted.ok && pasted.data?.snapshot) {
              applySnapshot(pasted.data.snapshot, pasted.data.dirtyRegions, {
                layerId: pasted.data.layerId,
                component: "layer",
              });
              const summary = rasterPlacementSummary(imp.name, imp.warnings);
              if (summary.warning) setBanner({ severity: "warning", message: summary.message });
              announce(summary.message);
            } else {
              handleProtocolFailure("layer.pastePng", pasted);
            }
          } finally {
            if (stagedPaths.length > 0) void cleanupExternalImportFiles(stagedPaths);
          }
          return;
        }
        const env = await docCommand<{
          layerId: string;
          snapshot: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("layer.placeLinked", {
          document: currentDoc.document,
          incarnation: currentDoc.incarnation,
          expectedSession: requireWorkerSession(currentDoc),
          baseRevision: currentDoc.revision,
          arguments: { path: filePath, x: 0, y: 0 },
        });
        recordCommandTiming("layer.placeLinked", env);
        if (env.ok && env.data?.snapshot) {
          applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
            layerId: env.data.layerId,
            component: "layer",
          });
          announce("Placed dropped image as new layer");
        } else {
          handleProtocolFailure("layer.placeLinked", env);
        }
      } catch (err) {
        setBanner({ severity: "error", message: String(err) });
      } finally {
        setBusyCmd(false);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleContentAwareFill = useCallback(async () => {
    if (!doc || !activeLayer) return;
    const sel = doc.selection;
    if (!sel || sel.empty || sel.width < 2 || sel.height < 2) {
      setBanner({
        severity: "info",
        message: "Draw a selection over the object or blemish you want to erase, then press ⇧⌫ for Offline Content-Aware Fill.",
      });
      return;
    }
    setBusyCmd(true);
    try {
      const res = await localContentAwareFill({
        document: doc.document,
        incarnation: doc.incarnation,
        expectedSession: requireWorkerSession(doc),
        layerId: activeLayer.id,
        x: sel.x,
        y: sel.y,
        width: sel.width,
        height: sel.height,
      });
      if (res.envelope?.ok && res.envelope.data?.snapshot) {
        applySnapshot(res.envelope.data.snapshot, res.envelope.data.dirtyRegions);
      }
      announce(`Content-Aware Fill complete (${res.engine})`);
    } catch (err) {
      setBanner({ severity: "error", message: String(err) });
    } finally {
      setBusyCmd(false);
    }
  }, [activeLayer, announce, applySnapshot, doc]);

  const handleOcrDerasterizeText = useCallback(async () => {
    if (!doc || !activeLayer) return;
    setBusyCmd(true);
    try {
      const res = await localOcrDerasterizeText({
        document: doc.document,
        incarnation: doc.incarnation,
        expectedSession: requireWorkerSession(doc),
        layerId: activeLayer.id,
        inpaintBackground: true,
      });
      if (res.snapshot) {
        applySnapshot(res.snapshot, [
          { x: 0, y: 0, width: res.snapshot.width, height: res.snapshot.height },
        ]);
      }
      announce(
        res.createdLayers > 0
          ? `De-rasterized ${res.createdLayers} editable text layer${res.createdLayers === 1 ? "" : "s"} (${res.engine})`
          : `No text regions detected (${res.engine})`
      );
      if (res.createdLayers === 0) {
        setBanner({
          severity: "info",
          message: `OCR scanned the layer via ${res.engine} but detected no text blocks.`,
        });
      }
    } catch (err) {
      setBanner({ severity: "error", message: String(err) });
    } finally {
      setBusyCmd(false);
    }
  }, [activeLayer, announce, applySnapshot, doc]);

  const handleExplodeToLayers = useCallback(async () => {
    if (!doc || !activeLayer) return;
    setBusyCmd(true);
    try {
      const res = await localExplodeToLayers({
        document: doc.document,
        incarnation: doc.incarnation,
        expectedSession: requireWorkerSession(doc),
        layerId: activeLayer.id,
      });
      if (res.snapshot) {
        applySnapshot(res.snapshot, [
          { x: 0, y: 0, width: res.snapshot.width, height: res.snapshot.height },
        ]);
      }
      announce(`Exploded image into ${res.createdLayers.length} editable layers (${res.engine})`);
    } catch (err) {
      setBanner({ severity: "error", message: String(err) });
    } finally {
      setBusyCmd(false);
    }
  }, [activeLayer, announce, applySnapshot, doc]);

  const handlePortraitRetouch = useCallback(
    async (opts: { skinSmooth: number; eyeBrighten: number; lipVibrance: number }) => {
      if (!doc || !activeLayer) return;
      setBusyCmd(true);
      try {
        const res = await localPortraitRetouch({
          document: doc.document,
          incarnation: doc.incarnation,
          expectedSession: requireWorkerSession(doc),
          layerId: activeLayer.id,
          skinSmooth: opts.skinSmooth,
          eyeBrighten: opts.eyeBrighten,
          lipVibrance: opts.lipVibrance,
        });
        if (res.envelope?.ok && res.envelope.data?.snapshot) {
          applySnapshot(res.envelope.data.snapshot, res.envelope.data.dirtyRegions);
        }
        announce(`Portrait retouch applied (${res.faceCount} face${res.faceCount === 1 ? "" : "s"} · ${res.engine})`);
        setDialogs({ portraitRetouchOpen: false });
      } catch (err) {
        setBanner({ severity: "error", message: String(err) });
      } finally {
        setBusyCmd(false);
      }
    },
    [activeLayer, announce, applySnapshot, doc]
  );

  // Pillar 3: Commit full-resolution WebGL2 Liquify, Mesh/Perspective Warp, or Studio pixels cleanly back to layer (8-bit or 32-bit float!)
  const handleCommitWebglLayerPixels = useCallback(
    async (
      rgba: Uint8Array | Float32Array,
      width: number,
      height: number,
      label: string,
      asNewLayerName?: string,
      opts?: {
        placeAtOrigin?: boolean;
        warpRig?: LayerNode["warpRig"];
        offsetX?: number;
        offsetY?: number;
        blendMode?: string;
        expectedSession?: string;
        baseRevision?: number;
        component?: "layer" | "mask";
      }
    ) => {
      if (!doc) return;
      if (!asNewLayerName && !activeLayer) return;
      const targetComp: "layer" | "mask" =
        opts?.component ?? (activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer");
      setBusyCmd(true);
      try {
        const isFloat32 = rgba instanceof Float32Array;
        const env = await layerCommitRgbaBytes({
          document: doc.document,
          incarnation: doc.incarnation,
          expectedSession: opts?.expectedSession ?? requireWorkerSession(doc),
          baseRevision: opts?.baseRevision,
          layerId: activeLayer?.id,
          component: asNewLayerName ? undefined : targetComp,
          width,
          height,
          rgba,
          bitDepth: isFloat32 ? 32 : 8,
          asNewLayerName,
          offsetX: opts?.offsetX,
          offsetY: opts?.offsetY,
          placeAtOrigin: opts?.placeAtOrigin,
          warpRig: opts?.warpRig,
        });
        if (!env.ok || !env.data?.snapshot) {
          handleProtocolFailure(asNewLayerName ? "layer.pastePng" : "layer.replacePixels", env);
          const msg = env.error?.message ?? `Failed to commit ${label}`;
          setBanner({ severity: "error", message: msg });
          throw new Error(msg);
        }
        let finalSnap = env.data.snapshot;
        let finalDirty = env.data.dirtyRegions;
        if (opts?.blendMode && opts.blendMode !== "normal" && env.data.layerId) {
          const mEnv = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
            "layer.setMode",
            {
              expectedSession: requireWorkerSession(finalSnap),
              document: finalSnap.document,
              incarnation: finalSnap.incarnation,
              arguments: { layerId: env.data.layerId, mode: opts.blendMode },
            }
          );
          if (mEnv.ok && mEnv.data?.snapshot) {
            finalSnap = mEnv.data.snapshot;
            finalDirty = mEnv.data.dirtyRegions ?? finalDirty;
          } else if (!mEnv.ok) {
            applySnapshot(finalSnap, finalDirty);
            handleProtocolFailure("layer.setMode", mEnv);
            return;
          }
        }
        applySnapshot(finalSnap, finalDirty);
        if (!isFloat32 && doc.precision !== "u8-non-linear") {
          setBanner({
            severity: "info",
            message: `Committed ${label} via 8-bit generator buffer on ${doc.precision} document.`,
          });
        }
        announce(`Committed ${label} to layer`);
      } catch (err) {
        setBanner({ severity: "error", message: String(err) });
        throw err;
      } finally {
        setBusyCmd(false);
      }
    },
    [activeLayer, activeTarget?.component, announce, applySnapshot, doc, handleProtocolFailure]
  );

  // Pillar 5: Multi-Artboards & Acorn-Style Layered macOS Window Screenshot Capture
  const activeArtboards = useMemo(
    () => {
      if (!doc) return [];
      const boards = doc.layers.flatMap(l=>l.artboard?[{...l.artboard,name:l.name,id:"group-"+l.id}]:[]);
      const frames = (artboardsByDoc[checkpointKey(doc)] ?? []).filter(f =>
        !boards.some(b => b.x === f.x && b.y === f.y && b.width === f.width && b.height === f.height));
      return [...boards,...frames];
    },
    [artboardsByDoc, doc]
  );

  const handleChangeArtboards = useCallback(
    async (next: ArtboardFrame[], resizeCanvasTo?: { width: number; height: number }) => {
      if (!doc) return;
      if (resizeCanvasTo) {
        setBusyCmd(true);
        try {
          const env = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
            "image.resizeCanvas",
            {
              ...boundDocument(doc),
              baseRevision: doc.revision,
              arguments: {
                width: resizeCanvasTo.width,
                height: resizeCanvasTo.height,
                offsetX: 0,
                offsetY: 0,
                fill: "transparent",
              },
            }
          );
          if (!env.ok || !env.data?.snapshot) {
            throw new Error(env.error?.message || "Could not expand the canvas for these artboards.");
          }
          applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        } finally {
          setBusyCmd(false);
        }
      }
      setArtboardsByDoc(prev => ({ ...prev, [checkpointKey(doc)]: next.filter(f => !f.id.startsWith("group-")) }));
      announce(`Updated artboards (${next.length})`);
    },
    [announce, applySnapshot, doc]
  );

  const handleBatchExportArtboards = useCallback(
    async (destDir: string, format: "png" | "jpeg" | "webp") => {
      if (!doc || activeArtboards.length === 0) return;
      const offCanvas = activeArtboards.find(b =>
        b.x >= doc.width || b.y >= doc.height || b.x + b.width <= 0 || b.y + b.height <= 0);
      if (offCanvas) throw new Error(`Artboard ${offCanvas.name} is outside the canvas. Expand the canvas before exporting.`);
      setBusyCmd(true);
      try {
        const groups=activeArtboards.filter(board=>board.id.startsWith("group-"));
        const loose=activeArtboards.filter(board=>!board.id.startsWith("group-"));
        const files=groups.length?await invoke<string[]>("web_regions",{
          ...boundDocument(doc),baseRevision:doc.revision,destDir,
          regions:groups.map(b=>({...b,layerId:b.id.slice(6),format,quality:95})),
        }):[];
        if(loose.length)files.push(...await exportArtboardsBatch({
          ...boundDocument(doc),
          destDir,
          format,
          artboards: loose.map(({ name, x, y, width, height }) => ({
            name,
            x,
            y,
            width,
            height,
          })),
        }));
        announce(`Batch exported ${files.length} artboard${files.length === 1 ? "" : "s"} to ${destDir}`);
      } finally {
        setBusyCmd(false);
      }
    },
    [activeArtboards, announce, doc]
  );

  const handleCaptureLayeredWindows = useCallback(async () => {
    setBusyCmd(true);
    try {
      const cap = await captureMacosLayeredWindows();
      if (!cap.layers.length) {
        setBanner({
          severity: "warning",
          message:
            "No capturable macOS windows returned. Grant Screen Recording permission to NeuralChroma in System Settings → Privacy & Security.",
        });
        return;
      }
      const createEnv = await docCommand<{ document: string; incarnation: number; snapshot: DocumentSnapshot }>(
        "document.create",
        {
          arguments: {
            name: "Layered Desktop Capture",
            width: Math.max(640, Math.min(8192, cap.width)),
            height: Math.max(480, Math.min(8192, cap.height)),
            background: "transparent",
          },
        }
      );
      if (!createEnv.ok || !createEnv.data?.snapshot) {
        handleProtocolFailure("document.create", createEnv);
        return;
      }
      let snap = createEnv.data.snapshot;
      for (const win of [...cap.layers].reverse()) {
        const pEnv = await docCommand<{ snapshot?: DocumentSnapshot }>("layer.pastePng", {
          ...boundDocument(snap),
          arguments: {
            path: win.path,
            name: win.name.slice(0, 64),
            x: win.x,
            y: win.y,
          },
        });
        if (pEnv.ok && pEnv.data?.snapshot) snap = pEnv.data.snapshot;
      }
      const firstL = pickDefaultLayer(snap.layers);
      setTabs((prev) => [
        ...prev,
        {
          snapshot: snap,
          target: firstL ? { layerId: firstL.id, component: "layer" } : null,
          selectedIds: firstL ? [firstL.id] : [],
          selectedFilterId: null,
          recoveryKey: makeRecoveryKey(),
        },
      ]);
      switchActiveTab(snap.document);
      announce(`Captured ${cap.layers.length} macOS desktop windows as separate editable layers`);
    } catch (err) {
      setBanner({ severity: "error", message: String(err) });
    } finally {
      setBusyCmd(false);
    }
  }, [announce, handleProtocolFailure, switchActiveTab]);

  // Pillar 6: Natural-Language Action Copilot Executor (runs real GIMP C worker + local vision steps)
  const handleRunCopilotPlan = useCallback(
    async (
      steps: CopilotStep[],
      onStepDone: (idx: number) => void,
      target = stateRef.current.doc,
      layerId = stateRef.current.activeLayer?.id ?? null
    ): Promise<OfflinePlanRunResult & { snapshot?: DocumentSnapshot; layerId?: string | null }> => {
      if (!target) return { completed: 0, failedIdx: 0, error: "No active document." };
      setBusyCmd(true);
      try {
        await cancelBlendModePreview(target);
        const identity = {
          expectedSession: requireWorkerSession(target), document: target.document, incarnation: target.incarnation,
        };
        let curSnap = target;
        let curLayerId = layerId ?? pickDefaultLayer(target.layers)?.id ?? null;

        let completedSteps = 0;
        for (let i = 0; i < steps.length; i++) {
          const a = steps[i].action;
          let stepOk = false;
          let failedCmd: string = a.kind;
          let failedEnv: Envelope<unknown> | null = null;
          if (a.kind === "filter" && curLayerId) {
            let failure: string | undefined;
            const next = await runLiveFilterCommand(curSnap, {
              layerId: curLayerId, operation: a.op, name: a.name, properties: a.properties,
            }, {
              applySnapshot,
              reconcileRestoration: (snapshot) => blendPreviewsRef.current.reconcileRestoration(snapshot),
              handleProtocolFailure: (command, env) => {
                failure = env.error?.message ?? command + " failed";
                handleProtocolFailure(command, env);
              },
            });
            if (!next) {
              announce(`Copilot stopped at step ${i + 1} after completing ${completedSteps} of ${steps.length} steps`);
              return { completed: completedSteps, failedIdx: i, error: failure };
            }
            curSnap = next;
            stepOk = true;
          } else if (a.kind === "lut" && curLayerId) {
            const env = await docCommand<{ layerId?: string; snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
              "layer.applyLut",
              {
                ...identity,
                arguments: { layerId: curLayerId, preset: a.preset, strength: a.strength, asNewLayer: true },
              }
            );
            if (env.ok && env.data?.snapshot) {
              curSnap = env.data.snapshot;
              // H19: Adopt the newly created LUT layer so subsequent filters apply to it instead of the hidden original!
              if (env.data.layerId) {
                curLayerId = env.data.layerId;
              }
              applySnapshot(curSnap, env.data.dirtyRegions);
              stepOk = true;
            } else {
              failedCmd = "layer.applyLut";
              failedEnv = env;
            }
          } else if (a.kind === "vision" && curLayerId) {
            const res = await localVisionAction({
              ...identity,
              layerId: curLayerId,
              action: a.action,
              scale: a.scale,
            });
            if (res.staleConflict) {
              setBanner({
                severity: "warning",
                code: "STALE_REVISION",
                message: res.staleConflict.message,
                visionConflict: res.staleConflict,
              });
              announce(`${res.staleConflict.message} Actions available.`);
              return {
                completed: completedSteps,
                failedIdx: i,
                error: res.staleConflict.message,
              };
            }
            if (res.envelope?.ok && res.envelope.data?.snapshot) {
              curSnap = res.envelope.data.snapshot;
              applySnapshot(curSnap, res.envelope.data.dirtyRegions);
              stepOk = true;
            } else {
              failedCmd = `vision.${a.action}`;
              failedEnv = res.envelope ?? null;
            }
          } else if (a.kind === "freq-sep") {
            const env = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
              "image.frequencySeparation",
              {
                ...identity,
                arguments: { radius: a.radius, ...(curLayerId ? { layerId: curLayerId } : {}) },
              }
            );
            if (env.ok && env.data?.snapshot) {
              curSnap = env.data.snapshot;
              applySnapshot(curSnap, env.data.dirtyRegions);
              stepOk = true;
            } else {
              failedCmd = "image.frequencySeparation";
              failedEnv = env;
            }
          } else if (a.kind === "style" && curLayerId) {
            const env = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
              "layer.applyStyle",
              {
                ...identity,
                arguments: { layerId: curLayerId, styles: a.patch },
              }
            );
            if (env.ok && env.data?.snapshot) {
              curSnap = env.data.snapshot;
              applySnapshot(curSnap, env.data.dirtyRegions);
              stepOk = true;
            } else {
              failedCmd = "layer.applyStyle";
              failedEnv = env;
            }
          } else if (a.kind === "crop-aspect") {
            const targetRatio = a.ratioW / a.ratioH;
            const curRatio = curSnap.width / Math.max(1, curSnap.height);
            let cw = curSnap.width;
            let ch = curSnap.height;
            if (curRatio > targetRatio) cw = Math.max(16, Math.round(ch * targetRatio));
            else ch = Math.max(16, Math.round(cw / targetRatio));
            const cx = Math.floor((curSnap.width - cw) / 2);
            const cy = Math.floor((curSnap.height - ch) / 2);
            const env = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
              "image.crop",
              {
                ...identity,
                arguments: { x: cx, y: cy, width: cw, height: ch, deletePixels: false },
              }
            );
            if (env.ok && env.data?.snapshot) {
              curSnap = env.data.snapshot;
              applySnapshot(curSnap, env.data.dirtyRegions);
              stepOk = true;
            } else {
              failedCmd = "image.crop";
              failedEnv = env;
            }
          } else if (a.kind === "precision") {
            const env = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
              "image.convertPrecision",
              { ...identity, arguments: { precision: a.precision } }
            );
            if (env.ok && env.data?.snapshot) {
              curSnap = env.data.snapshot;
              applySnapshot(curSnap, env.data.dirtyRegions);
              stepOk = true;
            } else {
              failedCmd = "image.convertPrecision";
              failedEnv = env;
            }
          } else if (a.kind === "profile") {
            const env = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
              "image.colorProfile",
              {
                ...identity,
                arguments: { action: "convert", preset: a.preset, intent: "relative", bpc: true },
              }
            );
            if (env.ok && env.data?.snapshot) {
              curSnap = env.data.snapshot;
              applySnapshot(curSnap, env.data.dirtyRegions);
              stepOk = true;
            } else {
              failedCmd = "image.colorProfile";
              failedEnv = env;
            }
          } else if (a.kind === "align-center" && curLayerId) {
            const env = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
              "layer.alignCenter",
              { ...identity, arguments: { layerId: curLayerId } }
            );
            if (env.ok && env.data?.snapshot) {
              curSnap = env.data.snapshot;
              applySnapshot(curSnap, env.data.dirtyRegions);
              stepOk = true;
            } else {
              failedCmd = "layer.alignCenter";
              failedEnv = env;
            }
          } else if (a.kind === "flip") {
            const env = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
              "image.flip",
              { ...identity, arguments: { direction: a.direction } }
            );
            if (env.ok && env.data?.snapshot) {
              curSnap = env.data.snapshot;
              applySnapshot(curSnap, env.data.dirtyRegions);
              stepOk = true;
            } else {
              failedCmd = "image.flip";
              failedEnv = env;
            }
          } else if (a.kind === "flatten") {
            const env = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
              "image.flatten",
              { ...identity, arguments: {} }
            );
            if (env.ok && env.data?.snapshot) {
              curSnap = env.data.snapshot;
              curLayerId = pickDefaultLayer(curSnap.layers)?.id ?? curLayerId;
              applySnapshot(curSnap, env.data.dirtyRegions);
              stepOk = true;
            } else {
              failedCmd = "image.flatten";
              failedEnv = env;
            }
          }
          if (!stepOk) {
            const failMsg =
              failedEnv?.error?.message ??
              `Copilot stopped at step ${i + 1} (${steps[i].label}): no eligible active layer or command failed.`;
            if (failedEnv) {
              handleProtocolFailure(failedCmd, failedEnv);
            } else {
              setBanner({
                severity: "warning",
                message: failMsg,
              });
            }
            announce(`Copilot stopped at step ${i + 1} after completing ${completedSteps} of ${steps.length} steps`);
            return { completed: completedSteps, failedIdx: i, error: failMsg };
          }
          completedSteps += 1;
          onStepDone(i);
        }
        announce(`Copilot executed ${completedSteps} non-destructive editing steps`);
        return { completed: completedSteps, failedIdx: null, snapshot: curSnap, layerId: curLayerId };
      } finally {
        setBusyCmd(false);
      }
    },
    [announce, applySnapshot, cancelBlendModePreview, handleProtocolFailure]
  );

  // Sync Computer-Use Agent Mode (⇧⌘A) into WebGL/Overlay Canvas Controller
  useEffect(() => {
    controllerRef.current?.setAgentMode(agentMode);
  }, [agentMode]);

  // Keep Rust Local MCP Server synced with the active document & active layer pointer
  useEffect(() => {
    if (!doc?.session) return;
    void agentSetActiveDoc(
      doc.session,
      doc?.document ?? null,
      doc?.incarnation ?? null,
      activeLayer?.id ?? null
    ).catch(() => {});
  }, [doc?.session, doc?.document, doc?.incarnation, activeLayer?.id]);

  // Record error banners automatically into the anonymized diagnostic buffer
  useEffect(() => {
    if (banner && (banner.severity === "error" || banner.code === "ENGINE_EXITED")) {
      recordAppDiagnosticError(banner.code || "banner", banner.message);
    }
  }, [banner]);

  // Hook Macro Skill Recorder directly into protocol docCommand pipeline
  useEffect(() => {
    if (!isRecordingSkill) {
      setSkillRecorderHook(null);
      return;
    }
    setSkillRecorderHook((step) => {
      setRecordedSteps((prev) => [...prev, step]);
    });
    return () => setSkillRecorderHook(null);
  }, [isRecordingSkill]);

  // Live co-editing sync: when an external MCP agent creates or mutates a document, update canvas & tabs instantly!
  useEffect(() => {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) return;
    let disposed = false;
    let unlistenUpdate: (() => void) | null = null;
    let unlistenOpened: (() => void) | null = null;
    let unlistenClosed: (() => void) | null = null;
    let unlistenUncertain: (() => void) | null = null;
    void listen<{
      document: string;
      incarnation: number;
      session?: string;
      exchangeSeq?: number;
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[] | null;
      actor?: string;
      stepCount?: number;
      restoredPreview?: boolean;
      restoredPreviewAt?: { revision: number; exchangeSeq: number } | null;
    }>("agent-doc-updated", (event) => {
      if (disposed) return;
      const p = event.payload;
      if (p?.snapshot) {
        const snap: DocumentSnapshot = {
          ...p.snapshot,
          ...(p.session ? { session: p.session } : {}),
          ...(typeof p.exchangeSeq === "number" ? { exchangeSeq: p.exchangeSeq } : {}),
        };
        const previews = blendPreviewsRef.current;
        if (p.restoredPreview || p.restoredPreviewAt) {
          previews.reconcileRestoration(p.restoredPreviewAt ? { ...snap, ...p.restoredPreviewAt } : snap, snap);
        }
        applySnapshot(previews.committedSnapshot(snap), p.dirtyRegions ?? undefined);
        announce(`Agent (${p.actor ?? "mcp"}) updated canvas (${p.stepCount ?? 1} step${(p.stepCount ?? 1) === 1 ? "" : "s"})`);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlistenUpdate = fn;
    });
    void listen<{
      document: string;
      incarnation: number;
      session?: string;
      exchangeSeq?: number;
      snapshot: DocumentSnapshot;
      actor?: string;
    }>("agent-doc-opened", (event) => {
      if (disposed) return;
      const rawSnap = event.payload?.snapshot;
      if (!rawSnap) return;
      const snap: DocumentSnapshot = {
        ...rawSnap,
        ...(event.payload?.session ? { session: event.payload.session } : {}),
        ...(typeof event.payload?.exchangeSeq === "number"
          ? { exchangeSeq: event.payload.exchangeSeq }
          : {}),
      };
      // M2: Preserve any newer already-cached snapshot for this doc; route
      // existing tabs through ordered applySnapshot so tiles refresh properly.
      const existing = tabsRef.current.find(
        (t) => t.snapshot.document === snap.document
      );
      if (existing) {
        applySnapshot(snap, undefined);
      } else {
        const cached = latestSnapshotByDocRef.current.get(snap.document) ?? null;
        const effectiveSnap =
          cached && !shouldAcceptSnapshot(cached, snap).accept ? cached : snap;
        latestSnapshotByDocRef.current.set(snap.document, effectiveSnap);
        const def = pickDefaultLayer(effectiveSnap.layers);
        const target = def ? { layerId: def.id, component: "layer" as const } : null;
        setTabs((prev) => {
          if (prev.some((t) => t.snapshot.document === effectiveSnap.document)) {
            return prev.map((t) =>
              t.snapshot.document === effectiveSnap.document &&
              shouldAcceptSnapshot(t.snapshot, effectiveSnap).accept
                ? { ...t, snapshot: effectiveSnap }
                : t
            );
          }
          return [
            ...prev,
            {
              snapshot: effectiveSnap,
              target,
              selectedIds: target ? [target.layerId] : [],
              selectedFilterId: null,
              recoveryKey: makeRecoveryKey(),
            },
          ];
        });
      }
      const userInteracting = Boolean(
        pendingInteractionCountRef.current > 0 ||
          activeStrokeIdRef.current ||
          opacityGestureRef.current ||
          blurPreviewRef.current ||
          blendPreviewsRef.current.hovering
      );
      if (userInteracting) {
        setBanner({
          severity: "info",
          message: `Agent opened "${snap.name}" (${snap.width}×${snap.height}) in a background tab.`,
          openDocId: snap.document,
        });
        announce(`Agent opened "${snap.name}" in a background tab. Actions available.`);
      } else {
        switchActiveTab(snap.document);
        announce(`Agent created "${snap.name}" (${snap.width}×${snap.height})`);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlistenOpened = fn;
    });
    void listen<{
      document: string;
      incarnation?: number;
      session?: string;
      actor?: string;
    }>("agent-doc-closed", (event) => {
      if (disposed) return;
      const p = event.payload;
      if (!p?.document) return;
      const matchesClosed = (t: OpenTab) =>
        t.snapshot.document === p.document &&
        (typeof p.incarnation !== "number" ||
          t.snapshot.incarnation === p.incarnation) &&
        (!p.session || !t.snapshot.session || t.snapshot.session === p.session);
      const matchedTab = tabsRef.current.find(matchesClosed);
      if (!matchedTab) return;
      const closingActive = activeDocIdRef.current === matchedTab.snapshot.document;
      const remaining = tabsRef.current.filter((t) => !matchesClosed(t));
      if (closingActive) {
        switchActiveTabRef.current(remaining[0]?.snapshot.document ?? null);
      }
      setTabs((prev) => prev.filter((t) => !matchesClosed(t)));
      latestSnapshotByDocRef.current.delete(p.document);
      announce(`Agent (${p.actor ?? "mcp"}) closed document ${matchedTab.snapshot.name}`);
    }).then((fn) => {
      if (disposed) fn();
      else unlistenClosed = fn;
    });
    void listen<{
      document: string;
      incarnation: number;
      session: string;
      exchangeSeq?: number;
      restoredPreview?: boolean;
      restoredPreviewAt?: { revision: number; exchangeSeq: number };
      actor?: string;
      code?: string;
      message?: string;
    }>("agent-doc-uncertain", (event) => {
      if (disposed) return;
      const p = event.payload;
      if (!p?.document) return;
      markDocumentUncertain(p, p.exchangeSeq);
      void refreshBoundDocument(p).catch(() => {});
      if (p.restoredPreview || p.restoredPreviewAt) {
        const tab = tabsRef.current.find((t) => checkpointKey(t.snapshot) === checkpointKey(p));
        const stamp = p.restoredPreviewAt ?? (tab && { revision: tab.snapshot.revision, exchangeSeq: p.exchangeSeq });
        if (stamp) blendPreviewsRef.current.reconcileRestoration({ ...p, ...stamp });
        if (tab) controllerRef.current?.invalidateAll(p);
      }
      setBanner({
        severity: "warning",
        code: p.code ?? "UNCERTAIN_OUTCOME",
        message:
          p.message ||
          `An edit from ${p.actor ?? "agent"} returned an uncertain outcome. Inspect the document before closing.`,
      });
    }).then((fn) => {
      if (disposed) fn();
      else unlistenUncertain = fn;
    });
    return () => {
      disposed = true;
      if (unlistenUpdate) unlistenUpdate();
      if (unlistenOpened) unlistenOpened();
      if (unlistenClosed) unlistenClosed();
      if (unlistenUncertain) unlistenUncertain();
    };
  }, [announce, applySnapshot, markDocumentUncertain, refreshBoundDocument, switchActiveTab]);

  const runHistory = useCallback(
    (target: DocumentSnapshot, action: HistoryAction, prepare?: () => Promise<boolean>) =>
      runHistoryCommand(target, action, {
        cancelBlendModePreview, prepare, recordCommandTiming, handleProtocolFailure,
        applyHistorySnapshot: applySnapshot,
      }),
    [applySnapshot, cancelBlendModePreview, handleProtocolFailure, recordCommandTiming]
  );

  const runOpacity = useCallback(
    (target: DocumentSnapshot, layerId: string, ids: string[], opacity: number) =>
      runOpacityCommand(target, layerId, ids, opacity, {
        cancelBlendModePreview, applySnapshot, handleProtocolFailure,
        reconcileRestoration: (snapshot) => blendPreviewsRef.current.reconcileRestoration(snapshot),
      }),
    [applySnapshot, cancelBlendModePreview, handleProtocolFailure]
  );

  // ⌘K `>` Deterministic Command-Line Script Power Strip executor
  const handleRunCliScript = useCallback(
    async (script: string): Promise<{ ok: boolean; summary: string }> => {
      const { doc: target, activeLayer: layer } = stateRef.current;
      if (!target) {
        return { ok: false, summary: "Open or create a document before running CLI scripts." };
      }
      const clauses = script
        .split(";")
        .map((c) => c.trim())
        .filter(Boolean);
      if (clauses.length === 0) {
        return { ok: false, summary: "No commands found in script." };
      }
      setBusyCmd(true);
      try {
        let curSnap: DocumentSnapshot = target;
        let curLayerId = layer?.id ?? pickDefaultLayer(target.layers)?.id ?? null;
        const identity = { expectedSession: requireWorkerSession(target), document: target.document, incarnation: target.incarnation };
        const edit = async (command: string, args: Record<string, unknown>) => {
          await cancelBlendModePreview(curSnap);
          const env = await docCommand<{
            snapshot?: DocumentSnapshot;
            dirtyRegions?: DirtyRect[];
            layerId?: string;
            restoredPreview?: boolean;
          }>(
            command, { ...identity, arguments: args }
          );
          if (!env.ok || !env.data?.snapshot) {
            handleProtocolFailure(command, env);
            throw new Error(env.error?.message ?? "Could not run " + command);
          }
          curSnap = env.data.snapshot;
          curLayerId = env.data.layerId ?? curLayerId;
          if (!curLayerId || !findLayerById(curSnap.layers, curLayerId)) {
            curLayerId = pickDefaultLayer(curSnap.layers)?.id ?? null;
          }
          if (env.data.restoredPreview) blendPreviewsRef.current.reconcileRestoration(curSnap);
          applySnapshot(curSnap, env.data.dirtyRegions);
        };
        const runPlan = async (steps: CopilotStep[]) => {
          const result = await handleRunCopilotPlan(steps, () => {}, curSnap, curLayerId);
          if (result.failedIdx !== null || !result.snapshot) throw new Error(result.error ?? "Copilot stopped.");
          curSnap = result.snapshot;
          curLayerId = result.layerId ?? null;
        };
        let ran = 0;

        for (const clause of clauses) {
          if (checkpointKey(curSnap) !== checkpointKey(target)) {
            return { ok: false, summary: "The script target changed. Run the script again." };
          }
          const lower = clause.toLowerCase();
          const selectMatch = clause.match(/^select\s+layer\s+["']?(.+?)["']?$/i);
          if (selectMatch) {
            const needle = selectMatch[1].toLowerCase();
            const flat = flattenLayers(curSnap.layers);
            const found = flat.find((entry) => entry.layer.name.toLowerCase().includes(needle));
            if (!found) {
              return { ok: false, summary: `No layer matching "${selectMatch[1]}"` };
            }
            curLayerId = found.layer.id;
            if (activeDocIdRef.current === curSnap.document) {
              handleSelectTarget({ layerId: found.layer.id, component: "layer" });
            }
            ran += 1;
            continue;
          }

          const moveMatch = clause.match(/^move\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)$/i);
          if (moveMatch && curLayerId) {
            await edit("layer.translate", { layerId: curLayerId, dx: Math.round(Number(moveMatch[1])), dy: Math.round(Number(moveMatch[2])) });
            ran += 1;
            continue;
          }

          const opMatch = clause.match(/^opacity\s+(\d+(?:\.\d+)?)\s*%?$/i);
          if (opMatch && curLayerId) {
            const raw = Number(opMatch[1]);
            const opVal = Math.max(0, Math.min(1, raw > 1 ? raw / 100 : raw));
            const next = await runOpacity(curSnap, curLayerId, [curLayerId], opVal);
            if (!next) return { ok: false, summary: "Could not set opacity." };
            curSnap = next;
            ran += 1;
            continue;
          }

          const modeMatch = clause.match(/^mode\s+([a-z0-9-]+)$/i);
          if (modeMatch && curLayerId) {
            await edit("layer.setMode", { layerId: curLayerId, mode: modeMatch[1].toLowerCase() });
            ran += 1;
            continue;
          }

          const renameMatch = clause.match(/^rename\s+["']?(.+?)["']?$/i);
          if (renameMatch && curLayerId) {
            await edit("layer.rename", { layerId: curLayerId, name: renameMatch[1] });
            ran += 1;
            continue;
          }

          const lutMatch = clause.match(/^lut\s+([a-z0-9-]+)(?:\s+([0-9.]+))?$/i);
          if (lutMatch && curLayerId) {
            const presetRaw = lutMatch[1].toLowerCase();
            const presetMap: Record<string, string> = {
              "teal-orange": "teal-orange",
              "kodak-portra": "kodak-portra",
              "kodak-2383": "kodak-portra",
              "fuji-velvia": "fuji-velvia",
              "matte-film": "matte-film",
              "noir-bw": "noir-bw",
              "noir-silver": "noir-bw",
              "bleach-bypass": "bleach-bypass",
            };
            const preset = presetMap[presetRaw] ?? "teal-orange";
            const strength = lutMatch[2] ? Math.max(0.05, Math.min(1, Number(lutMatch[2]))) : 0.85;
            await edit("layer.applyLut", { layerId: curLayerId, preset, strength, asNewLayer: true });
            ran += 1;
            continue;
          }

          const visionMatch = clause.match(/^vision\s+(lift-subject|select-sky|auto-enhance|super-res)$/i);
          if (visionMatch && curLayerId) {
            await cancelBlendModePreview(curSnap);
            const res = await localVisionAction({
              ...identity,
              layerId: curLayerId,
              action: visionMatch[1].toLowerCase() as "lift-subject" | "select-sky" | "auto-enhance" | "super-res",
            });
            if (res.staleConflict) {
              setBanner({
                severity: "warning",
                code: "STALE_REVISION",
                message: res.staleConflict.message,
                visionConflict: res.staleConflict,
              });
              announce(`${res.staleConflict.message} Actions available.`);
              return { ok: false, summary: res.staleConflict.message };
            }
            if (res.envelope?.ok && res.envelope.data?.snapshot) {
              curSnap = res.envelope.data.snapshot;
              applySnapshot(curSnap, res.envelope.data.dirtyRegions);
            } else {
              if (res.envelope) handleProtocolFailure(`vision.${visionMatch[1]}`, res.envelope);
              return { ok: false, summary: res.envelope?.error?.message ?? "Vision action failed." };
            }
            ran += 1;
            continue;
          }

          const filterMatch = clause.match(/^filter\s+([a-z0-9-]+)$/i);
          if (filterMatch && curLayerId) {
            const steps = planNaturalLanguageEdits(filterMatch[1].replace("dropshadow", "drop shadow"));
            if (steps.length > 0) {
              await runPlan(steps);
              ran += 1;
              continue;
            }
          }

          const cropMatch = clause.match(/^crop\s+(\d+):(\d+)$/i);
          if (cropMatch) {
            const rw = Math.max(1, Number(cropMatch[1]));
            const rh = Math.max(1, Number(cropMatch[2]));
            const tr = rw / rh;
            const cr = curSnap.width / Math.max(1, curSnap.height);
            let cw = curSnap.width;
            let ch = curSnap.height;
            if (cr > tr) cw = Math.max(16, Math.round(ch * tr));
            else ch = Math.max(16, Math.round(cw / tr));
            await edit("image.crop", {
              x: Math.floor((curSnap.width - cw) / 2),
              y: Math.floor((curSnap.height - ch) / 2),
              width: cw,
              height: ch,
              deletePixels: false,
            });
            ran += 1;
            continue;
          }

          if (lower === "align center" && curLayerId) {
            await edit("layer.alignCenter", { layerId: curLayerId });
            ran += 1;
            continue;
          }
          if (lower === "duplicate" && curLayerId) {
            await edit("layer.duplicate", { layerId: curLayerId });
            ran += 1;
            continue;
          }
          if (lower === "flatten") {
            await edit("image.flatten", {});
            ran += 1;
            continue;
          }
          const history = textHistoryAction(lower, "palette");
          if (history) {
            const next = await runHistory(curSnap, history);
            if (!next) return { ok: false, summary: "Could not " + history.kind + "." };
            curSnap = next;
            if (!findLayerById(next.layers, curLayerId)) curLayerId = pickDefaultLayer(next.layers)?.id ?? null;
            ran += 1;
            continue;
          }

          // Fallback: natural language copilot clause
          const nlSteps = planNaturalLanguageEdits(clause);
          if (nlSteps.length > 0) {
            await runPlan(nlSteps);
            ran += 1;
          } else {
            return { ok: false, summary: `Unrecognized CLI clause: "${clause}"` };
          }
        }

        announce(`CLI script executed ${ran} command${ran === 1 ? "" : "s"}`);
        return { ok: true, summary: `Executed ${ran} command(s)` };
      } catch (error) {
        return { ok: false, summary: String(error) };
      } finally {
        setBusyCmd(false);
      }
    },
    [announce, applySnapshot, cancelBlendModePreview, handleProtocolFailure, handleRunCopilotPlan, handleSelectTarget, runHistory, runOpacity]
  );

  // Push-to-Talk Voice Studio (⇧⌘V) using Web Speech API (macOS dictation / speech recognition)
  const captureVoiceTarget = useCallback((): VoiceTarget | null => {
    const { doc, activeLayer } = stateRef.current;
    return doc ? {
      document: doc.document, incarnation: doc.incarnation, session: doc.session,
      layerId: activeLayer?.id ?? null,
    } : null;
  }, []);

  const handleVoicePhrase = useCallback(
    async (raw: string, target = captureVoiceTarget()) => {
      const tab = target && tabsRef.current.find((t) => checkpointKey(t.snapshot) === checkpointKey(target));
      if (target && !tab) {
        announce("Voice command skipped because the original document was closed or the worker restarted.");
        return;
      }
      const liveDoc = tab && latestDocument(tab.snapshot, latestSnapshotByDocRef.current);
      const p = raw.trim().toLowerCase();
      if (!p) return;
      setVoiceTranscript(raw.trim());
      const sizeM = p.match(/(?:brush\s+)?size\s+(\d+)/);
      if (sizeM) {
        const sz = Math.max(1, Math.min(1000, Number(sizeM[1])));
        setBrushSize(sz);
        announce(`Voice: brush size ${sz} px`);
        return;
      }
      const hardM = p.match(/hardness\s+(\d+)/);
      if (hardM) {
        const hv = Math.max(0, Math.min(1, Number(hardM[1]) / 100));
        setBrushHardness(hv);
        announce(`Voice: hardness ${Math.round(hv * 100)}%`);
        return;
      }
      if (/zoom\s+fit|fit\s+canvas/.test(p)) {
        controllerRef.current?.fitToViewport();
        announce("Voice: zoom to fit");
        return;
      }
      if (/zoom\s+in/.test(p)) {
        controllerRef.current?.stepZoom(1);
        announce("Voice: zoom in");
        return;
      }
      if (/zoom\s+out/.test(p)) {
        controllerRef.current?.stepZoom(-1);
        announce("Voice: zoom out");
        return;
      }
      const history = textHistoryAction(p, "voice");
      if (history && liveDoc) {
        await runHistory(liveDoc, history);
        return;
      }
      if (/mirror\s+view|flip\s+view/.test(p)) {
        setViewMirroredX((m) => !m);
        announce("Voice: toggled canvas mirror");
        return;
      }
      if (/agent\s+mode/.test(p)) {
        setAgentMode((v) => !v);
        announce("Voice: toggled Agent Set-of-Mark mode");
        return;
      }
      const steps = planNaturalLanguageEdits(p);
      if (steps.length > 0 && liveDoc) {
        await handleRunCopilotPlan(steps, () => {}, liveDoc, target?.layerId ?? null);
      } else {
        announce(`Voice heard: "${raw.trim()}"`);
      }
    },
    [setBrushHardness, setBrushSize, announce, captureVoiceTarget, handleRunCopilotPlan, runHistory]
  );

  const handleVoicePhraseRef = useRef(handleVoicePhrase);
  handleVoicePhraseRef.current = handleVoicePhrase;

  const handleToggleVoiceStudio = useCallback(() => {
    if (voiceListening) {
      voiceRecRef.current?.stop?.();
      voiceRecRef.current = null;
      setVoiceListening(false);
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        onresult: ((ev: { resultIndex?: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
        onerror: ((ev: { error: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        onresult: ((ev: { resultIndex?: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
        onerror: ((ev: { error: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) {
      // Even if WKWebView doesn't expose Web Speech API, still open the Voice Studio pill with direct quick-phrase bar!
      setVoiceListening(true);
      setVoiceTranscript("");
      return;
    }
    try {
      const rec = new SR();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = "en-US";
      rec.onresult = voiceResultHandler(handleVoicePhraseRef, setVoiceTranscript, captureVoiceTarget);
      rec.onerror = () => {
        setVoiceTranscript("Mic unavailable — type or dictate a command below");
      };
      rec.onend = () => {
        voiceRecRef.current = null;
      };
      rec.start();
      voiceRecRef.current = rec;
      setVoiceListening(true);
      setVoiceTranscript("");
    } catch {
      setVoiceListening(true);
      setVoiceTranscript("");
    }
  }, [captureVoiceTarget, voiceListening]);

  const handlePromoteVariant = useCallback(
    async (variant: VisualVariantSpec) => {
      await handleRunCopilotPlan(variant.steps, () => {});
      announce(`Promoted visual variant "${variant.name}" as non-destructive layers`);
    },
    [announce, handleRunCopilotPlan]
  );

  const handlePrintDocument = useCallback(async () => {
    if (!doc) return;
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) {
      window.print();
      return;
    }
    const request = ++printRequestRef.current;
    setBusyCmd(true);
    try {
      await cancelBlendModePreview();
      if (request !== printRequestRef.current) return;
      const pngBytes = await preparePrintPng(requireWorkerSession(doc), doc.document, doc.incarnation);
      if (request !== printRequestRef.current) return;
      const copy = new Uint8Array(pngBytes.byteLength);
      copy.set(pngBytes);
      const blobUrl = URL.createObjectURL(new Blob([copy], { type: "image/png" }));
      setPrintBlobUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return blobUrl;
      });
      await new Promise((resolve) => window.setTimeout(resolve, 140));
      if (request === printRequestRef.current) window.print();
    } catch (err) {
      if (request === printRequestRef.current) {
        setBanner({ severity: "error", message: `Print failed: ${String(err)}` });
      }
    } finally {
      setBusyCmd(false);
    }
  }, [cancelBlendModePreview, doc]);

  const handleLayerViaCopy = useCallback(
    async (cut: boolean) => {
      if (!doc || !activeLayer) return;
      if (cut && (activeTarget?.component === "mask" || stateRef.current.maskEditor)) {
        setBanner({ severity: "info", message: "Select the layer pixels before using Layer via Cut." });
        return;
      }
      const hasSel = Boolean(doc.selection && !doc.selection.empty);
      if (!hasSel && !cut) {
        await handleDuplicateLayer(activeLayer.id);
        return;
      }
      const env = await docCommand<{
        layerId?: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.viaCopy", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId: activeLayer.id, cut },
      });
      recordCommandTiming("layer.viaCopy", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(
          env.data.snapshot,
          env.data.dirtyRegions,
          env.data.layerId ? { layerId: env.data.layerId, component: "layer" } : undefined
        );
        announce(cut ? "Lifted selection via Cut" : "Copied selection to new layer");
      } else {
        handleProtocolFailure("layer.viaCopy", env);
      }
    },
    [
      activeLayer,
      activeTarget?.component,
      announce,
      applySnapshot,
      doc,
      handleDuplicateLayer,
      handleProtocolFailure,
      recordCommandTiming,
    ]
  );

  const blockMaskPixelEdit = () => {
    if (!stateRef.current.maskEditor) return false;
    setBanner({ severity: "info", message: "Press Q to finish mask editing before changing layer pixels." });
    return true;
  };

  const handleClearSelectedPixels = useCallback(async () => {
    if (blockMaskPixelEdit()) return;
    if (!doc || !activeLayer) return;
    const env = await docCommand<{
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[];
    }>("select.clearPixels", {
      ...boundDocument(doc),
      baseRevision: doc.revision,
      arguments: { layerId: activeLayer.id, component: activeTarget?.component ?? "layer" },
    });
    recordCommandTiming("select.clearPixels", env);
    if (env.ok && env.data?.snapshot) {
      applySnapshot(env.data.snapshot, env.data.dirtyRegions);
      announce(activeTarget?.component === "mask" ? "Cleared selected mask pixels" : "Cleared selected pixels");
    } else {
      handleProtocolFailure("select.clearPixels", env);
    }
  }, [activeLayer, activeTarget?.component, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]);

  const handleFillLayer = useCallback(
    async (colorHex: string) => {
      if (!doc || !activeLayer || blockMaskPixelEdit()) return;
      const comp = activeTarget?.component ?? "layer";
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.fill", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId: activeLayer.id, component: comp, colorHex, opacity: 1.0 },
      });
      recordCommandTiming("layer.fill", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(
          comp === "mask"
            ? `Filled mask with ${colorHex.toUpperCase()}`
            : `Filled with ${colorHex.toUpperCase()}`
        );
      } else {
        handleProtocolFailure("layer.fill", env);
      }
    },
    [activeLayer, activeTarget?.component, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleCopyPixels = useCallback(
    (merged: boolean, cut: boolean) => runClipboardTask(async () => {
      if (!doc || (cut && blockMaskPixelEdit())) return;
      const isTauri =
        typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
      if (!isTauri) {
        announce(merged ? "Copy Merged (preview mode)" : cut ? "Cut (preview mode)" : "Copied (preview mode)");
        return;
      }
      let tmpPath: string | undefined;
      try {
        tmpPath = await clipboardTempPngPath();
        const args: Record<string, unknown> = { path: tmpPath, merged, cut, preserveDepth: true };
        if (!merged && activeLayer) {
          args.layerId = activeLayer.id;
          args.component = activeTarget?.component ?? "layer";
        }
        const env = await docCommand<{
          x: number;
          y: number;
          width: number;
          height: number;
          path: string;
          snapshot?: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("edit.copyToPng", {
          ...boundDocument(doc),
          baseRevision: doc.revision,
          arguments: args,
        });
        recordCommandTiming("edit.copyToPng", env);
        if (env.ok && env.data) {
          const previous = lastClipboardRef.current;
          lastClipboardRef.current = {
            path: env.data.path,
            x: env.data.x,
            y: env.data.y,
            width: env.data.width,
            height: env.data.height,
            source: checkpointKey(doc),
            localOnly: true,
          };
          if (previous && previous.path !== env.data.path) void clipboardReleasePng(previous.path);
          if (cut && env.data.snapshot) {
            applySnapshot(env.data.snapshot, env.data.dirtyRegions);
          }
          if (!await clipboardWritePng(env.data.path).catch(() => false)) {
            setBanner({
              severity: "warning",
              message: "Couldn’t update the system clipboard. Your next Paste in NeuralChroma will use the saved pixels.",
            });
            return;
          }
          lastClipboardRef.current.localOnly = false;
          announce(
            cut
              ? `Cut ${env.data.width}×${env.data.height} px to clipboard`
              : merged
              ? `Copied merged ${env.data.width}×${env.data.height} px to clipboard`
              : `Copied ${env.data.width}×${env.data.height} px to clipboard`
          );
        } else {
          handleProtocolFailure("edit.copyToPng", env);
        }
      } catch (err) {
        setBanner({ severity: "error", message: String(err) });
      } finally {
        if (tmpPath && tmpPath !== lastClipboardRef.current?.path) void clipboardReleasePng(tmpPath);
      }
    }),
    [activeLayer, activeTarget?.component, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming, runClipboardTask]
  );

  const handlePastePixels = useCallback((mode: "normal" | "place" | "inside" | "outside" = "normal") => runClipboardTask(async () => {
    if (!doc) return;
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) {
      announce("Paste (preview mode)");
      return;
    }
    let pastePath: string | null = null;
    try {
      const internal = lastClipboardRef.current;
      pastePath = internal?.localOnly ? internal.path : await clipboardReadPng(internal?.path);
      if (!pastePath) {
        announce("Clipboard does not contain an image");
        return;
      }
      const args: Record<string, unknown> = {
        path: pastePath,
        name: internal?.path === pastePath ? "Pasted Layer" : "Pasted Image",
      };
      // The host reuses the path only for an exact match. Center unrelated
      // images and copies from other canvases, regardless of elapsed time.
      if (mode === "inside" || mode === "outside") {
        args.maskMode = mode;
      } else if (mode === "place") {
        args.x = internal?.path === pastePath ? internal.x : 0;
        args.y = internal?.path === pastePath ? internal.y : 0;
      } else if (internal?.path === pastePath && internal.source === checkpointKey(doc)) {
        args.x = internal.x;
        args.y = internal.y;
      }
      const env = await docCommand<{
        layerId?: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.pastePng", {
        ...boundDocument(doc),
        baseRevision: latestDocument(doc, latestSnapshotByDocRef.current).revision,
        arguments: args,
      });
      recordCommandTiming("layer.pastePng", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(
          env.data.snapshot,
          env.data.dirtyRegions,
          env.data.layerId ? { layerId: env.data.layerId, component: "layer" } : undefined
        );
        announce("Pasted clipboard image as new layer");
        if (internal?.localOnly) lastClipboardRef.current = null;
      } else {
        handleProtocolFailure("layer.pastePng", env);
      }
    } catch (err) {
      setBanner({ severity: "error", message: String(err) });
    } finally {
      if (pastePath && pastePath !== lastClipboardRef.current?.path) void clipboardReleasePng(pastePath);
    }
  }), [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming, runClipboardTask]);

  const handleSetBlendMode = useCallback(
    async (mode: string) => {
      if (!doc || !activeLayer) return;
      const prevOrig = blendPreviewsRef.current.takeForCommit(doc);
      await drainBlendModeHoverQueue();
      const targetIds =
        selectedIds.length > 1 && selectedIds.includes(activeLayer.id)
          ? selectedIds
          : [activeLayer.id];
      const isTauri =
        typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
      if (!isTauri) {
        const idSet = new Set(targetIds);
        setTabs((prev) =>
          prev.map((tab) => {
            if (tab.snapshot.document !== doc.document) return tab;
            const patchMode = (nodes: LayerNode[]): LayerNode[] =>
              nodes.map((n) =>
                idSet.has(n.id)
                  ? { ...n, mode }
                  : { ...n, children: patchMode(n.children) }
              );
            return {
              ...tab,
              snapshot: { ...tab.snapshot, layers: patchMode(tab.snapshot.layers) },
            };
          })
        );
        return;
      }
      const currentDoc = doc;
      const primaryId =
        prevOrig && targetIds.includes(prevOrig.layerId)
          ? prevOrig.layerId
          : activeLayer.id;
      const cmdArgs: Record<string, unknown> =
        targetIds.length > 1
          ? { layerId: primaryId, layerIds: targetIds, mode }
          : { layerId: primaryId, mode };
      if (prevOrig && prevOrig.layerId === primaryId) {
        cmdArgs.baselineMode = prevOrig.mode;
      }
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.setMode", {
        expectedSession: requireWorkerSession(currentDoc),
        document: currentDoc.document,
        incarnation: currentDoc.incarnation,
        arguments: cmdArgs,
      });
      recordCommandTiming("layer.setMode", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(
          targetIds.length > 1
            ? `Set blend mode to ${mode} on ${targetIds.length} layers`
            : `Set blend mode to ${mode}`
        );
      } else {
        handleProtocolFailure("layer.setMode", env);
        // A rejected commit may have rolled back a non-undoable hover preview.
        const fresh = await docCommand<{ snapshot: DocumentSnapshot }>("document.snapshot", {
          expectedSession: requireWorkerSession(currentDoc),
          document: currentDoc.document,
          incarnation: currentDoc.incarnation,
        }).catch(() => null);
        if (fresh?.ok && fresh.data?.snapshot) {
          applySnapshot(fresh.data.snapshot);
          controllerRef.current?.invalidateAll({ document: currentDoc.document, incarnation: currentDoc.incarnation });
        }
      }
    },
    [activeLayer, announce, applySnapshot, doc, drainBlendModeHoverQueue, handleProtocolFailure, recordCommandTiming, selectedIds]
  );

  const handleToggleVisibility = useCallback(
    (
      layerId: string,
      visible: boolean,
      explicitOrigin?: { document: string; incarnation: number; session?: string }
    ): Promise<void> => {
      const initialDoc = stateRef.current.doc ?? doc;
      const targetDocId = explicitOrigin?.document ?? initialDoc?.document;
      const targetIncarnation = explicitOrigin?.incarnation ?? initialDoc?.incarnation;
      if (!targetDocId || targetIncarnation === undefined) return Promise.resolve();
      // H23: Serialize sequential eye-sweep & Alt+click solo calls and always read the
      // live latest revision from latestSnapshotByDocRef so toggles never collide with STALE_REVISION!
      const next = visibilityQueueRef.current.then(async () => {
        const liveSnap =
          latestSnapshotByDocRef.current.get(targetDocId) ??
          tabsRef.current.find((t) => t.snapshot.document === targetDocId)?.snapshot ??
          null;
        if (!liveSnap || liveSnap.incarnation !== targetIncarnation) return;
        const env = await docCommand<{
          snapshot: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("layer.setVisibility", {
          expectedSession: requireWorkerSession(explicitOrigin ?? liveSnap),
          document: liveSnap.document,
          incarnation: liveSnap.incarnation,
          baseRevision: liveSnap.revision,
          arguments: { layerId, visible },
        });
        recordCommandTiming("layer.setVisibility", env);
        if (env.ok && env.data?.snapshot) {
          applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        } else {
          handleProtocolFailure("layer.setVisibility", env);
        }
      });
      visibilityQueueRef.current = next.catch(() => {});
      return next;
    },
    [applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleSetLockContent = useCallback(
    async (layerId: string, component: "layer" | "mask", locked: boolean) => {
      if (!doc) return;
      const targetIds =
        component === "layer" && selectedIds.length > 1 && selectedIds.includes(layerId)
          ? [...selectedIds]
          : [layerId];
      let curDoc = doc;
      let updated = 0;
      for (const lid of targetIds) {
        const env = await docCommand<{ snapshot: DocumentSnapshot }>(
          "layer.setLockContent",
          {
            ...boundDocument(curDoc),
            arguments: { layerId: lid, component, locked },
          }
        );
        recordCommandTiming("layer.setLockContent", env);
        if (env.ok && env.data?.snapshot) {
          curDoc = env.data.snapshot;
          updated++;
        } else {
          handleProtocolFailure("layer.setLockContent", env);
          break;
        }
      }
      if (updated > 0) {
        applySnapshot(curDoc);
        setBanner(null);
        announce(
          updated > 1
            ? `${updated} layers ${locked ? "locked" : "unlocked"}`
            : `${component === "mask" ? "Mask" : "Layer"} ${
                locked ? "locked" : "unlocked"
              }`
        );
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming, selectedIds]
  );

  // Mask lifecycle
  const handleAddMask = useCallback(
    async (init: "white" | "black" | "alpha" = "white", explicitLayerId?: string) => {
      if (!doc) return;
      const targetLayer = explicitLayerId
        ? findLayerById(doc.layers, explicitLayerId)
        : activeLayer;
      if (!targetLayer || targetLayer.hasMask) return;
      const env = await docCommand<{
        maskId: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("mask.add", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId: targetLayer.id, init },
      });
      recordCommandTiming("mask.add", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
          layerId: targetLayer.id,
          component: "mask",
        });
        setBrushColor("#ffffff");
        setSecondaryColor("#000000");
        announce(`Added ${init} mask to ${targetLayer.name}`);
      } else {
        handleProtocolFailure("mask.add", env);
      }
    },
    [
      setBrushColor,
      setSecondaryColor,
    activeLayer, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleToggleShowMask = useCallback(
    async (layerId: string, show: boolean) => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("mask.setShow", {
        ...boundDocument(doc),
        arguments: { layerId, show },
      });
      recordCommandTiming("mask.setShow", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(show ? "Inspecting mask only" : "Exited mask isolation");
      } else {
        handleProtocolFailure("mask.setShow", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleToggleDisableMask = useCallback(
    async (layerId: string, disabled: boolean) => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("mask.setDisabled", {
        ...boundDocument(doc),
        arguments: { layerId, disabled },
      });
      recordCommandTiming("mask.setDisabled", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce(disabled ? "Mask disabled" : "Mask enabled");
      } else {
        handleProtocolFailure("mask.setDisabled", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleDeleteMask = useCallback(
    async (layerId: string, apply: boolean) => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("mask.delete", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId, apply },
      });
      recordCommandTiming("mask.delete", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions, {
          layerId,
          component: "layer",
        });
        announce(apply ? "Applied mask to layer" : "Deleted layer mask");
      } else {
        handleProtocolFailure("mask.delete", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  // Opacity scrub gesture (A02) — serialized single-flight begin/update/commit so typed values & fast resets never leak BUSY_INTERACTION
  const flushOpacityUpdate = useCallback(async () => {
    const g = opacityGestureRef.current;
    if (!g || g.canceling) return;
    if (g.flushPromise) {
      await g.flushPromise;
      return;
    }
    if (g.pendingValue === null) return;

    const run = (async () => {
      g.inFlight = true;
      try {
        while (
          opacityGestureRef.current === g &&
          !g.canceling &&
          g.pendingValue !== null
        ) {
          const nextVal = g.pendingValue;
          g.pendingValue = null;
          const env = await docCommand<{ dirtyRegions?: DirtyRect[] }>(
            "opacity.update",
            {
              expectedSession: requireWorkerSession(g.origin),
              document: g.origin.document,
              incarnation: g.origin.incarnation,
              arguments: { gestureId: g.gestureId, opacity: nextVal },
            }
          );
          recordCommandTiming("opacity.update", env);
          if (env.ok && env.data?.dirtyRegions) {
            controllerRef.current?.invalidateDirtyRegions(env.data.dirtyRegions, {
              document: g.origin.document,
              incarnation: g.origin.incarnation,
            });
          }
        }
      } finally {
        g.inFlight = false;
        g.flushPromise = null;
      }
    })();
    g.flushPromise = run;
    await run;
  }, [recordCommandTiming]);

  const beginOpacityGesture = useCallback(
    async (layer: LayerNode): Promise<OpacityGestureState | null> => {
      const currentDoc = stateRef.current.doc ?? doc;
      if (!currentDoc) return null;
      if (opacityGestureRef.current) return opacityGestureRef.current;
      if (opacityBeginPromiseRef.current) return opacityBeginPromiseRef.current;
      const origin = {
        document: currentDoc.document,
        incarnation: currentDoc.incarnation,
        session: currentDoc.session,
      };
      const beginEpoch = tabSwitchGenRef.current;

      const selIds = stateRef.current.selectedIds;
      const opacityTargetIds =
        selIds.length > 1 && selIds.includes(layer.id) ? selIds : [layer.id];
      const p = (async (): Promise<OpacityGestureState | null> => {
        pendingInteractionCountRef.current += 1;
        let env: Envelope<{ gestureId: string; baseline: number }>;
        try {
          env = await docCommand<{ gestureId: string; baseline: number }>(
            "opacity.begin",
            {
              expectedSession: requireWorkerSession(origin),
              document: origin.document,
              incarnation: origin.incarnation,
              arguments:
                opacityTargetIds.length > 1
                  ? { layerId: layer.id, layerIds: opacityTargetIds }
                  : { layerId: layer.id },
            }
          );
        } finally {
          pendingInteractionCountRef.current = Math.max(0, pendingInteractionCountRef.current - 1);
        }
        recordCommandTiming("opacity.begin", env);
        if (!env.ok || !env.data?.gestureId) {
          handleProtocolFailure("opacity.begin", env);
          opacityPendingPreBeginRef.current = null;
          return null;
        }
        if (
          tabSwitchGenRef.current !== beginEpoch ||
          activeDocIdRef.current !== origin.document
        ) {
          opacityPendingPreBeginRef.current = null;
          void docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
            "opacity.cancel",
            {
              expectedSession: requireWorkerSession(origin),
              document: origin.document,
              incarnation: origin.incarnation,
              arguments: { gestureId: env.data.gestureId },
            }
          )
            .then((cEnv) => {
              if (cEnv.ok && cEnv.data?.snapshot) {
                applySnapshot(cEnv.data.snapshot, cEnv.data.dirtyRegions);
              }
            })
            .catch(() => {});
          return null;
        }
        const preVal = opacityPendingPreBeginRef.current;
        opacityPendingPreBeginRef.current = null;
        const g: OpacityGestureState = {
          gestureId: env.data.gestureId,
          layerId: layer.id,
          baseline: env.data.baseline,
          pendingValue: preVal,
          inFlight: false,
          flushPromise: null,
          canceling: false,
          origin,
        };
        opacityGestureRef.current = g;
        setOpacityDraft(preVal ?? env.data.baseline);
        return g;
      })().finally(() => {
        opacityBeginPromiseRef.current = null;
      });
      opacityBeginPromiseRef.current = p;
      return p;
    },
    [applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleOpacityChange = useCallback(
    async (nextOpacity: number) => {
      if (!doc || !activeLayer) return;
      setOpacityDraft(nextOpacity);
      let g = opacityGestureRef.current;
      if (!g) {
        opacityPendingPreBeginRef.current = nextOpacity;
        g = await beginOpacityGesture(activeLayer);
      }
      if (!g || g.canceling || opacityGestureRef.current !== g) return;
      g.pendingValue = nextOpacity;
      void flushOpacityUpdate();
    },
    [activeLayer, beginOpacityGesture, doc, flushOpacityUpdate]
  );

  const commitOpacityGesture = useCallback(async () => {
    if (opacityBeginPromiseRef.current) {
      await opacityBeginPromiseRef.current;
    }
    const g = opacityGestureRef.current;
    if (!g || g.canceling) {
      setOpacityDraft(null);
      opacityPendingPreBeginRef.current = null;
      return;
    }
    while (
      opacityGestureRef.current === g &&
      !g.canceling &&
      (g.flushPromise || g.pendingValue !== null)
    ) {
      if (g.flushPromise) {
        await g.flushPromise;
      } else {
        await flushOpacityUpdate();
      }
    }
    if (opacityGestureRef.current !== g || g.canceling) return;
    opacityGestureRef.current = null;
    opacityPendingPreBeginRef.current = null;
    const env = await docCommand<{
      committed: boolean;
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[];
    }>("opacity.commit", {
      expectedSession: requireWorkerSession(g.origin),
      document: g.origin.document,
      incarnation: g.origin.incarnation,
      arguments: { gestureId: g.gestureId },
    });
    recordCommandTiming("opacity.commit", env);
    setOpacityDraft(null);
    if (env.ok && env.data?.snapshot) {
      applySnapshot(env.data.snapshot, env.data.dirtyRegions);
      if (env.data.committed) {
        announce("Opacity change committed");
      }
    } else {
      handleProtocolFailure("opacity.commit", env);
    }
  }, [
    announce,
    applySnapshot,
    flushOpacityUpdate,
    handleProtocolFailure,
    recordCommandTiming,
  ]);

  const cancelOpacityGesture = useCallback(async (): Promise<boolean> => {
    opacityPendingPreBeginRef.current = null;
    if (opacityBeginPromiseRef.current) {
      await opacityBeginPromiseRef.current;
    }
    const g = opacityGestureRef.current;
    if (!g) return false;
    g.canceling = true;
    g.pendingValue = null;
    if (g.flushPromise) {
      await g.flushPromise;
    }
    if (opacityGestureRef.current === g) {
      opacityGestureRef.current = null;
    }
    const env = await docCommand<{
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[];
    }>("opacity.cancel", {
      expectedSession: requireWorkerSession(g.origin),
      document: g.origin.document,
      incarnation: g.origin.incarnation,
      arguments: { gestureId: g.gestureId },
    });
    recordCommandTiming("opacity.cancel", env);
    setOpacityDraft(null);
    if (env.ok && env.data?.snapshot) {
      applySnapshot(env.data.snapshot, env.data.dirtyRegions);
      announce("Opacity scrub canceled, baseline restored");
    }
    return true;
  }, [announce, applySnapshot, recordCommandTiming]);

  // Live Effects (Gaussian Blur, Exposure, Levels, Unsharp Mask)
  const flushBlurUpdate = useCallback(async () => {
    const bp = blurPreviewRef.current;
    if (!bp) return;
    if (bp.flushPromise) {
      await bp.flushPromise;
      return;
    }
    if (bp.inFlight || !bp.pending) return;

    bp.inFlight = true;
    const run = (async () => {
      try {
        while (blurPreviewRef.current === bp && bp.pending) {
          const nextProps = bp.pending;
          bp.pending = null;
          const env = await docCommand<{ dirtyRegions?: DirtyRect[] }>(
            "filter.previewUpdate",
            {
              expectedSession: requireWorkerSession(bp.origin),
              document: bp.origin.document,
              incarnation: bp.origin.incarnation,
              arguments: { previewId: bp.previewId, properties: nextProps },
            }
          );
          recordCommandTiming("filter.previewUpdate", env);
          if (env.ok) bp.properties = { ...bp.properties, ...nextProps };
          if (env.ok && env.data?.dirtyRegions) {
            controllerRef.current?.invalidateDirtyRegions(env.data.dirtyRegions, {
              document: bp.origin.document,
              incarnation: bp.origin.incarnation,
            });
            if (histogramOpen) {
              void handleRefreshHistogram();
            }
          }
        }
      } finally {
        bp.inFlight = false;
        bp.flushPromise = null;
      }
    })();
    bp.flushPromise = run;
    await run;
  }, [handleRefreshHistogram, histogramOpen, recordCommandTiming]);

  const handleQuickLayerOpacity = useCallback(
    async (layer: LayerNode, opacity: number) => {
      if (!doc || opacityGestureRef.current || quickOpacityInFlightRef.current) return;
      const clamped = Math.max(0.0, Math.min(1.0, opacity));
      const targetIds = selectedIds.length > 1 && selectedIds.includes(layer.id) ? selectedIds : [layer.id];
      quickOpacityInFlightRef.current = true;
      try {
        if (await runOpacity(doc, layer.id, targetIds, clamped)) {
          announce(
            targetIds.length > 1
              ? `Set opacity to ${Math.round(clamped * 100)}% on ${targetIds.length} layers`
              : `Layer opacity ${Math.round(clamped * 100)}%`
          );
        }
      } finally {
        quickOpacityInFlightRef.current = false;
      }
    },
    [announce, doc, runOpacity, selectedIds]
  );

  const handleApplyInstantEffect = useCallback(
    async (
      layerId: string,
      operation: SupportedFilterOp,
      name: string,
      properties: FilterProperties
    ) => {
      if (!doc || blurPreviewRef.current) return;
      const targetLayer = findLayerById(doc.layers, layerId);
      const targetComponent =
        activeTarget?.layerId === layerId &&
        activeTarget.component === "mask" &&
        targetLayer?.hasMask
          ? "mask"
          : "layer";
      const beg = await docCommand<{ previewId: string }>("filter.previewBegin", {
        expectedSession: requireWorkerSession(doc),
        document: doc.document,
        incarnation: doc.incarnation,
        arguments: { layerId, component: targetComponent, operation, name, properties },
      });
      if (!beg.ok || !beg.data?.previewId) {
        handleProtocolFailure("filter.previewBegin", beg);
        return;
      }
      const com = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("filter.commitLive", {
        expectedSession: requireWorkerSession(doc),
        document: doc.document,
        incarnation: doc.incarnation,
        arguments: { previewId: beg.data.previewId },
      });
      recordCommandTiming("filter.commitLive", com);
      if (com.ok && com.data?.snapshot) {
        applySnapshot(com.data.snapshot, com.data.dirtyRegions);
        setLastFilter({ operation, name, properties: { ...properties } });
        announce(
          targetComponent === "mask" ? `Applied ${name} to layer mask` : `Applied live ${name}`
        );
      } else {
        handleProtocolFailure("filter.commitLive", com);
      }
    },
    [activeTarget, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleStartEffectPreview = useCallback(
    async (
      layerId: string,
      operation: SupportedFilterOp,
      name: string,
      properties: FilterProperties
    ) => {
      if (!doc || blurPreviewRef.current) return;
      const targetLayer = findLayerById(doc.layers, layerId);
      const targetComponent =
        activeTarget?.layerId === layerId &&
        activeTarget.component === "mask" &&
        targetLayer?.hasMask
          ? "mask"
          : "layer";
      const origin = {
        document: doc.document,
        incarnation: doc.incarnation,
        session: doc.session,
      };
      const beginEpoch = tabSwitchGenRef.current;
      pendingInteractionCountRef.current += 1;
      let env: Envelope<{ previewId: string; dirtyRegions?: DirtyRect[] }>;
      try {
        env = await docCommand<{
          previewId: string;
          dirtyRegions?: DirtyRect[];
        }>("filter.previewBegin", {
          expectedSession: requireWorkerSession(origin),
          document: origin.document,
          incarnation: origin.incarnation,
          arguments: {
            layerId,
            component: targetComponent,
            operation,
            name,
            properties,
          },
        });
      } finally {
        pendingInteractionCountRef.current = Math.max(0, pendingInteractionCountRef.current - 1);
      }
      recordCommandTiming("filter.previewBegin", env);
      if (!env.ok || !env.data?.previewId) {
        handleProtocolFailure("filter.previewBegin", env);
        return;
      }
      if (
        tabSwitchGenRef.current !== beginEpoch ||
        activeDocIdRef.current !== origin.document
      ) {
        void docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
          "filter.previewAbort",
          {
            expectedSession: requireWorkerSession(origin),
            document: origin.document,
            incarnation: origin.incarnation,
            arguments: { previewId: env.data.previewId },
          }
        )
          .then((aEnv) => {
            if (aEnv.ok && aEnv.data?.snapshot) {
              applySnapshot(aEnv.data.snapshot, aEnv.data.dirtyRegions);
            }
          })
          .catch(() => {});
        return;
      }
      blurPreviewRef.current = {
        previewId: env.data.previewId,
        layerId,
        operation,
        name,
        properties: { ...properties },
        pending: null,
        inFlight: false,
        flushPromise: null,
        origin,
      };
      setBlurPreview({
        previewId: env.data.previewId,
        layerId,
        operation,
        name,
        properties,
      });
      if (operation === "gegl:dropshadow") {
        const l = findLayerById(doc.layers, layerId);
        const cx = l ? l.offsetX + l.width * 0.5 : doc.width * 0.5;
        const cy = l ? l.offsetY + l.height * 0.5 : doc.height * 0.5;
        controllerRef.current?.setDirectHandle({
          kind: "shadow",
          originX: cx,
          originY: cy,
          x: cx + Number(properties.x ?? 8),
          y: cy + Number(properties.y ?? 10),
          label: "Drag Shadow Offset",
        });
      } else if (operation === "gegl:focus-blur") {
        controllerRef.current?.setDirectHandle({
          kind: "focus",
          originX: doc.width * 0.5,
          originY: doc.height * 0.5,
          x: doc.width * Number(properties.x ?? 0.5),
          y: doc.height * Number(properties.y ?? 0.5),
          label: "Drag Focal Point",
        });
      }
      if (env.data.dirtyRegions) {
        controllerRef.current?.invalidateDirtyRegions(env.data.dirtyRegions, {
          document: origin.document,
          incarnation: origin.incarnation,
        });
      }
      announce(
        targetComponent === "mask"
          ? `${name} live preview started on layer mask`
          : `${name} live preview started`
      );
    },
    [activeTarget, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleUpdateEffectPreview = useCallback(
    (properties: FilterProperties) => {
      const bp = blurPreviewRef.current;
      if (!bp) return;
      bp.pending = properties;
      setBlurPreview((prev) => (prev ? { ...prev, properties } : prev));
      void flushBlurUpdate();
    },
    [flushBlurUpdate]
  );
  flushBlurUpdateRef.current = flushBlurUpdate;
  stateRef.current.syncDirectHandleProps = (_op, patch) => {
    setBlurPreview((prev) =>
      prev ? { ...prev, properties: { ...prev.properties, ...patch } } : prev
    );
  };

  const handleCommitBlurPreview = useCallback(async () => {
    const bp = blurPreviewRef.current;
    if (!bp) return;
    while (blurPreviewRef.current === bp && (bp.inFlight || bp.pending)) {
      if (bp.flushPromise) {
        await bp.flushPromise;
      } else {
        await flushBlurUpdate();
      }
    }
    if (blurPreviewRef.current !== bp) return;
    blurPreviewRef.current = null;
    setBlurPreview(null);
    controllerRef.current?.setDirectHandle(null);
    if (splitCompareActive) {
      setSplitCompareActive(false);
      controllerRef.current?.setSplitCompare(false);
    }
    const env = await docCommand<{
      filterId: string;
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[];
    }>("filter.commitLive", {
      expectedSession: requireWorkerSession(bp.origin),
      document: bp.origin.document,
      incarnation: bp.origin.incarnation,
      arguments: { previewId: bp.previewId },
    });
    recordCommandTiming("filter.commitLive", env);
    if (env.ok && env.data?.snapshot) {
      applySnapshot(env.data.snapshot, env.data.dirtyRegions);
      setTabs((prev) =>
        prev.map((tab) =>
          tab.snapshot.document === bp.origin.document
            ? { ...tab, selectedFilterId: env.data!.filterId }
            : tab
        )
      );
      setLastFilter({ operation: bp.operation, name: bp.name, properties: bp.properties });
      announce(`Applied ${bp.name}`);
    } else {
      handleProtocolFailure("filter.commitLive", env);
    }
  }, [
    announce,
    applySnapshot,
    flushBlurUpdate,
    handleProtocolFailure,
    recordCommandTiming,
    splitCompareActive,
  ]);

  const handleAbortBlurPreview = useCallback(async (): Promise<boolean> => {
    const bp = blurPreviewRef.current;
    if (!bp) return false;
    bp.pending = null;
    blurPreviewRef.current = null;
    setBlurPreview(null);
    controllerRef.current?.setDirectHandle(null);
    if (splitCompareActive) {
      setSplitCompareActive(false);
      controllerRef.current?.setSplitCompare(false);
    }
    const env = await docCommand<{
      snapshot: DocumentSnapshot;
      dirtyRegions?: DirtyRect[];
    }>("filter.previewAbort", {
      expectedSession: requireWorkerSession(bp.origin),
      document: bp.origin.document,
      incarnation: bp.origin.incarnation,
      arguments: { previewId: bp.previewId },
    });
    recordCommandTiming("filter.previewAbort", env);
    if (env.ok && env.data?.snapshot) {
      applySnapshot(env.data.snapshot, env.data.dirtyRegions);
      announce(`${bp.name} preview canceled`);
    }
    return true;
  }, [announce, applySnapshot, recordCommandTiming, splitCompareActive]);

  const handleReviseFilter = useCallback(
    async (
      layerId: string,
      filterId: string,
      properties: FilterProperties
    ) => {
      if (!doc) return;
      const env = await docCommand<{
        filterId: string;
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("filter.revise", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId, filterId, properties },
      });
      recordCommandTiming("filter.revise", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        announce("Live effect updated");
      } else {
        handleProtocolFailure("filter.revise", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleToggleFilterVisible = useCallback(
    async (layerId: string, filterId: string, visible: boolean) => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("filter.setVisible", {
        ...boundDocument(doc),
        arguments: { layerId, filterId, visible },
      });
      recordCommandTiming("filter.setVisible", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
      } else {
        handleProtocolFailure("filter.setVisible", env);
      }
    },
    [applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  const handleRemoveFilter = useCallback(
    async (layerId: string, filterId: string) => {
      if (!doc) return;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("filter.remove", {
        ...boundDocument(doc),
        baseRevision: doc.revision,
        arguments: { layerId, filterId },
      });
      recordCommandTiming("filter.remove", env);
      if (env.ok && env.data?.snapshot) {
        applySnapshot(env.data.snapshot, env.data.dirtyRegions);
        setTabs((prev) =>
          prev.map((tab) =>
            tab.snapshot.document === doc.document && tab.selectedFilterId === filterId
              ? { ...tab, selectedFilterId: null }
              : tab
          )
        );
        announce("Removed live effect");
      } else {
        handleProtocolFailure("filter.remove", env);
      }
    },
    [announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
  );

  // Undo consumes an active gesture before it consumes a history entry.
  const handleUndo = useCallback(async () => {
    if (!doc) return;
    const snapshot = await runHistory(doc, { kind: "undo" }, async () => {
      if (await controllerRef.current?.cancelActiveStroke()) return false;
      if (await cancelOpacityGesture()) return false;
      if (await handleAbortBlurPreview()) return false;
      return doc.history.canUndo;
    });
    if (snapshot) announce("Undid last action");
  }, [announce, cancelOpacityGesture, doc, handleAbortBlurPreview, runHistory]);

  const prepareHistoryNavigation = useCallback(async () => {
    if (blurPreviewRef.current) await handleAbortBlurPreview();
    if (opacityGestureRef.current) await cancelOpacityGesture();
    return true;
  }, [cancelOpacityGesture, handleAbortBlurPreview]);

  const handleRedo = useCallback(async () => {
    if (!doc?.history.canRedo) return;
    if (await runHistory(doc, { kind: "redo" }, prepareHistoryNavigation)) announce("Redid action");
  }, [announce, doc, prepareHistoryNavigation, runHistory]);

  const handleHistoryJump = useCallback(
    async (direction: "undo" | "redo", steps: number) => {
      if (!doc || steps <= 0) return;
      if (await runHistory(doc, { kind: "jump", direction, steps }, prepareHistoryNavigation)) {
        announce(`${direction === "undo" ? "Rewound" : "Redid"} ${steps} history steps`);
      }
    },
    [announce, doc, prepareHistoryNavigation, runHistory]
  );

  const handleToggleSplitCompare = useCallback(() => {
    if (!doc) return;
    setSplitCompareActive((prev) => {
      const next = !prev;
      controllerRef.current?.setSplitCompare(next);
      announce(next ? "Split-screen before/after compare enabled" : "Split compare closed");
      return next;
    });
  }, [announce, doc]);

  const handleClearLayerSelection = useCallback(() => {
    if (!doc) return;
    setTabs((prev) =>
      prev.map((tab) =>
        tab.snapshot.document === doc.document
          ? { ...tab, target: null, selectedIds: [], selectedFilterId: null }
          : tab
      )
    );
    restorePreMaskColorsIfNeeded();
    setUnstuckNotice(null);
    announce("Cleared layer selection");
  }, [announce, doc, restorePreMaskColorsIfNeeded]);

  // Keep Unstuck Coach callbacks fresh inside stateRef without re-mounting WebGL2
  stateRef.current.setLayerSelected = (layerId, mods) => {
    handleSelectTarget({ layerId, component: "layer" }, mods);
  };
  stateRef.current.clearLayerSelection = () => {
    handleClearLayerSelection();
  };
  stateRef.current.toggleVisibility = async (id, vis, origin) => {
    await handleToggleVisibility(id, vis, origin);
  };
  stateRef.current.setLock = async (id, comp, locked) => {
    await handleSetLockContent(id, comp, locked);
  };
  stateRef.current.addAlpha = async (id) => {
    await handleAddAlphaChannel(id);
  };
  stateRef.current.createPaintLayer = async () => {
    await handleCreateLayer("layer");
  };
  stateRef.current.selectAction = async (cmd) => {
    await handleSelectAction(cmd);
  };
  stateRef.current.setOpacityFull = async (layer) => {
    await beginOpacityGesture(layer);
    await handleOpacityChange(1.0);
    await commitOpacityGesture();
  };
  stateRef.current.commitCrop = async () => {
    await handleCommitCrop();
  };
  stateRef.current.commitPath = async (closed) => {
    await handleCommitPath(closed);
  };

  const handleAddDropShadow = useCallback(async () => {
    if (!activeLayer || activeLayer.kind === "group") return;
    await handleStartEffectPreview(activeLayer.id, "gegl:dropshadow", "Drop Shadow", {
      x: 8,
      y: 10,
      radius: 16,
      opacity: 0.55,
    });
  }, [activeLayer, handleStartEffectPreview]);

  const handleSelectWorkspacePreset = useCallback(
    (preset: WorkspacePreset) => {
      setFocusMode(false);
      setPanelVisibility({
        toolDock: true,
        inspector: true,
        toolHud: true,
        zoomPill: true,
      });
      if (preset === "photography") {
        setTool("crop");
        setShowTelemetry(false);
        updatePrefs((p) => ({
          ...p,
          workspacePreset: preset,
          density: "comfortable",
          inspectorWidth: 332,
          propertiesSplitPct: 62,
        }));
        void handleRefreshHistogram();
      } else if (preset === "design") {
        setTool("move");
        setShowTelemetry(false);
        updatePrefs((p) => ({
          ...p,
          workspacePreset: preset,
          density: "comfortable",
          inspectorWidth: 320,
          propertiesSplitPct: 56,
        }));
      } else if (preset === "illustration") {
        setTool("brush");
        setShowTelemetry(false);
        updatePrefs((p) => ({
          ...p,
          workspacePreset: preset,
          density: "comfortable",
          inspectorWidth: 288,
          propertiesSplitPct: 52,
        }));
      } else if (preset === "retouching") {
        setTool("heal");
        setShowTelemetry(false);
        updatePrefs((p) => ({
          ...p,
          workspacePreset: preset,
          density: "comfortable",
          inspectorWidth: 324,
          propertiesSplitPct: 58,
        }));
      } else if (preset === "advanced") {
        setShowTelemetry(true);
        updatePrefs((p) => ({
          ...p,
          workspacePreset: preset,
          density: "compact",
          inspectorWidth: 344,
          propertiesSplitPct: 58,
        }));
      } else {
        setTool("move");
        setShowTelemetry(false);
        updatePrefs((p) => ({
          ...p,
          workspacePreset: "essentials",
          density: "comfortable",
          inspectorWidth: 320,
          propertiesSplitPct: 58,
        }));
      }
      setWorkspaceMenuOpen(false);
      announce(`Switched workspace to ${preset}`);
    },
    [setTool, announce, handleRefreshHistogram, updatePrefs]
  );

  const handleResetWorkspace = useCallback(() => {
    setFocusMode(false);
    setShowTelemetry(false);
    setPanelVisibility({
      toolDock: true,
      inspector: true,
      toolHud: true,
      zoomPill: true,
    });
    updatePrefs((p) => ({
      ...p,
      workspacePreset: "essentials",
      density: "comfortable",
      layoutLocked: false,
      autoExpandLayer: true,
      inspectorWidth: 320,
      propertiesSplitPct: 58,
    }));
    setWorkspaceMenuOpen(false);
    announce("Reset workspace to Essentials defaults");
  }, [announce, updatePrefs]);

  // Accessible Workbench Splitters (Section 4)
  const startInspectorResize = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (prefs.layoutLocked) return;
    ev.preventDefault();
    const startX = ev.clientX;
    const startW = prefs.inspectorWidth;
    const onMove = (m: PointerEvent) => {
      const next = Math.max(260, Math.min(480, Math.round(startW - (m.clientX - startX))));
      setPrefs((p) => ({ ...p, inspectorWidth: next }));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setPrefs((p) => {
        void saveWorkspacePrefs(p).catch(() => {});
        return p;
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const startVerticalSplitResize = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (prefs.layoutLocked) return;
    ev.preventDefault();
    const dock = inspectorDockRef.current;
    if (!dock) return;
    const rect = dock.getBoundingClientRect();
    const onMove = (m: PointerEvent) => {
      const pct = Math.round(((m.clientY - rect.top) / Math.max(1, rect.height)) * 100);
      const clamped = Math.max(22, Math.min(72, pct));
      setPrefs((p) => ({ ...p, propertiesSplitPct: clamped }));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setPrefs((p) => {
        void saveWorkspacePrefs(p).catch(() => {});
        return p;
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return {
    toolSettings,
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
    aboutOpen, quickKeys, paletteOpen, newDocOpen, compatOpen, exportOpen, canvasSizeOpen,
    keyboardHelpOpen, mcpOpen, setPaletteOpen, manualOpen, regionRefs, setLayerRenameReq,
    inlineTextEditId, setInlineTextEditId, freshTextLayerIdRef, contextMenu, layerContextMenu,
    radialPalettePos, colorPickerOpen, workspaceMenuOpen, adjMenuOpen, closeAllPopovers,
    setSplitCompareActive, opacityGestureRef, cancelOpacityGesture, blurPreviewRef,
    handleAbortBlurPreview, activeStrokeIdRef, handleCancelCrop, activeTarget,
    handleClearLayerSelection, handleCommitBlurPreview, handleCommitCrop, handleCommitPath,
    handleRequestCloseDoc, handleLayerViaCopy, handleClearSelectedPixels, setAltHeld, spaceHeldRef,
    tempZoomUsedRef, setShiftHeld, nudgeQueueRef, activeDocIdRef, lastCursorClientRef, resetColorsBW,
    opacityDigitBufRef, handleQuickLayerOpacity, translateActiveLayer, hdrExposureEv, setPlatformCaps,
    openPaths, viewRotationDeg, activeArtboards, setHdrHudDismissed, setDragHover, setPendingDropPaths,
    opacityDraft, isMultiSelect, setHoveredTool, politeAnnouncement, dragHover, canvasHostRef,
    glCanvasRef, overlayCanvasRef, panelVisibility, viewport, handleUpdateText, inlineAiProgress,
    activeLocale, fixtures, recoverable, handleCreateDocument, setRecoverable, appVersion, updateResult,
    setUpdateDialogOpen, updateInstall, activeDocId, backdrop, agentHubOpen, isRecordingSkill,
    variantSheetOpen, workspaceTriggerRef, setWorkspaceMenuOpen, reducedGlass, setReducedGlass,
    bottomTab, safeMode, setSafeMode, setPrefs, setAssistConfig, banner, handleResolveVisionConflict,
    handleInsertMcpAssetAsLayer, handleSetLockContent, colorTriggerRef, setColorPickerOpen, hoveredTool,
    unstuckNotice, handleSelectTarget, setUnstuckNotice, shiftHeld, altHeld, inlineAiOpen, currentBrush,
    handleAlignLayers, guideStatus, handleOfflineGenerativeExpand, inlineAiScope,
    handleToggleVisibility, handleOpenMcpAssetAsDocument, setInlineAiProgress, lastCheckpointNote,
    checkpointsRef, startInspectorResize, inspectorDockRef, contentsParent, mixedMode,
    handleSetBlendMode, handleBlendModeHover, mixedOpacity, handleOpacityChange, commitOpacityGesture,
    handleToggleDisableMask, handleDeleteMask, activeAiLayerRecipe, handleRegenerateAiLayer,
    handleSelectAiVariation, availableFonts, handleUpdateShape, handleSetTransform, handleRepairLink,
    selectedFilter, histogram, handleUpdateEffectPreview, handleReviseFilter, startVerticalSplitResize,
    handleRenameLayer, handleReorderLayer, handleMoveLayerTo, handleToggleFilterVisible,
    handleRemoveFilter, setLayerContextMenu, handleSoloLayer, layerRenameReq, docAiLayerIds,
    historyTimeline, handleHistoryJump, handlePathToSelection, handleStrokePath, handleDeletePath,
    adjMenuRef, setAdjMenuOpen, adjTriggerRef, telemetry, worker, setContextMenu, pendingCloseKey,
    exportRecords, pendingAppExitRef, setPendingCloseKey, restartingWorkerRef, handleRunCliScript,
    readClipboardSize, handleEstimateExportSize, handleOverwriteOriginal, recipesOpen, recipes,
    setRecipes, handleRunRecipe, handleMergeDown, imageSizeOpen, handleScaleImage, channelsDialog,
    setChannelsDialog, layerStylesTargetId, lutRangeOpen, handleApplyLut, handleApplyRangeMask,
    selectMaskOpen, handleLocalRefineMask, colorStudioOpen, handleLocalMatchColor,
    handleCommitColorWheels, liquifyOpen, handleCommitWebglLayerPixels, meshWarpOpen, studioTool,
    abrTips, addBrushes, brushLibraryOpen, selectRadialBrush, brushLibraryNotice, brushLibraryBusy,
    chooseLibraryBrush, removeLibraryBrush, artboardsOpen, handleChangeArtboards,
    handleBatchExportArtboards, depthStudioOpen, developStudioOpen, pendingXmpPreset,
    setPendingXmpPreset, adobeAssetsOpen, channelsStudioOpen, portraitRetouchOpen,
    handlePortraitRetouch, proceduralStudioOpen, textWarpOpen, aiBatchOpen, relightOpen, autoPolishOpen,
    nodeGraphOpen, vectorPathfinderOpen, smartMockupOpen, brandKitOpen, setBrandStyleLockPrompt,
    animationOpen, photoMergeOpen, latestSnapshotByDocRef, checkpointTab, tetherOpen,
    handlePlacePathAsLayer, creativeFxOpen, slowWorkerReq, creativePipelineRef, brandStyleLockPrompt,
    hdrHudDismissed, setHdrExposureEv, pendingDropPaths, recordedSteps, setIsRecordingSkill,
    voiceTranscript, setVoiceTranscript, handleVoicePhrase, copilotOpen, handleRunCopilotPlan,
    agentHubTab, setRecordedSteps, handlePromoteVariant, channelBlend, fillDialog, indexedOpen,
    setIndexedTarget, colorProfileOpen, handleColorProfileAction, printBlobUrl,
    handleApplyCanvasAndResolution, diagnosticsOpen, bugReportOpen, bugReportSeed, setBugReportOpen,
    updateDialogOpen, updateChecking, updateError, installOnQuit, cancelPending, automationOpen,
    setQuickKeys, assistOpen, assistJobs, handleAcceptAssistCandidate, mcpInitialTarget, setMcpServers,
    restartConfirmRef, restartCancelOnlyRef, setRestartConfirmOpen, restartReason,
  };
}
