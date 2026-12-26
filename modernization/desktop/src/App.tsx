import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { closedDialogs, updateDialogs } from "./studioDialogs";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  AlignBottomSimple,
  AlignCenterHorizontalSimple,
  AlignCenterVerticalSimple,
  AlignLeftSimple,
  AlignRightSimple,
  AlignTopSimple,
  ArrowUUpLeft,
  ArrowUUpRight,
  ArrowUpRight,
  ArrowsHorizontal,
  ArrowsOut,
  ArrowsVertical,
  Bandaids,
  BookOpenText,
  ChartBar,
  Checkerboard,
  Circle,
  CircleHalf,
  Copy,
  CornersIn,
  CornersOut,
  Crop,
  Cursor,
  Desktop,
  DotsThree,
  Drop,
  Eraser,
  Export,
  Eye,
  EyeSlash,
  Eyedropper,
  Fingerprint,
  FloppyDisk,
  FolderSimplePlus,
  GitMerge,
  Gradient,
  Hand,
  Info,
  Lasso,
  Layout,
  LineSegment,
  LockSimple,
  LockSimpleOpen,
  MagicWand,
  MagnifyingGlass,
  Microphone,
  Minus,
  Moon,
  PaintBrush,
  PaintBucket,
  PenNib,
  PencilSimple,
  PlugsConnected,
  Plus,
  Question,
  Rectangle,
  Robot,
  Selection,
  Shapes,
  Sliders,
  Sparkle,
  SplitHorizontal,
  SquareHalf,
  SquaresFour,
  Stamp,
  StopCircle,
  Sun,
  TextT,
  Trash,
  X,
} from "@phosphor-icons/react";
import appIconUrl from "./assets/app-icon.png";
import {
  AbrBrushTip,
  ActiveTarget,
  ActiveWorkerRequestInfo,
  AlignMode,
  AssistConfig,
  AssistJob,
  BLEND_MODES,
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
  ImportedGradient,
  ImportedPattern,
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
  SavedAgentSkill,
  ShapeKind,
  SupportedFilterOp,
  TelemetryStats,
  UiDensity,
  WorkerStatus,
  WorkspacePrefs,
  WorkspacePreset,
  pluginsRunPipeline,
  runInteractiveActionPipeline,
  agentServerStart,
  agentSetActiveDoc,
  captureMacosLayeredWindows,
  checkForUpdates,
  clipboardImageSize,
  clipboardReadPng,
  clipboardReleasePng,
  clipboardTempPngPath,
  clipboardTextAction,
  clipboardWritePng,
  deleteExportRecipe,
  discardRecovery, settleDiscardedDocument,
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
  getPlatformCapabilities,
  getSafeModeStatus,
  getStartupOpenPaths,
  getWorkerActiveRequest,
  getWorkerStatus,
  getWorkspacePrefs,
  importAbrBrushes,
  cleanupExternalImportFiles, stageSmartSource,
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
  resetSafeMode,
  restartWorker,
  confirmAppExit,
  saveExportRecipe,
  saveRecoveryCheckpoint,
  saveWorkspacePrefs,
  setDirtyDocsCount,
} from "./protocol";
import {
  BlendPreviewQueue, SessionCheckpoints, type CompactState, type OpenResponse, openedSnapshot, mergeCompactState, assistMatchesDocument, boundDocument, requireWorkerSession, type UncertaintyStamp, isInternalStagingPath, makeRecoveryKey,
  placementAttributes, type PlacementResult, rasterPlacementSummary,
  finishRasterImport, rasterImportWarning, nextBannerOnTabSwitch, type ImportWarning, openMultiplePaths, openPsdLayers, stagedImportFiles,
  PendingTextUpdates, allowGroupModes, checkpointKey, latestDocument, needsSave, placementSummary,
  type HistoryAction, runHistoryCommand, runOpacityCommand, runLiveFilterCommand,
  textHistoryAction, type VoiceTarget, voiceResultHandler,
  placePsdLayer, ownedCheckpoint, restartDecision, restartSource, suggestedXcfPath,
} from "./utils/documentEdits";
import { resolveLocale, t } from "./i18n";
import {
  classifyEscapeTarget,
  isEditableField,
  isRangeInput,
} from "./canvas/keyboardGuards";
import { computeUnmaskedPlacement } from "./utils/aiPlacement";
import { buildStrokeReplicas } from "./canvas/strokeReplicas";
import {
  ActiveTool,
  ArtboardFrame,
  CanvasLayerBox,
  CropRect,
  DraftPathPoint,
  InspectionBackdrop,
  MoveTargetMode,
  SelectionMode,
  ShapeDraftConfig,
  TileCanvasController,
  ViewportSnapshot,
  ViewportState,
  ZoomToolMode,
} from "./canvas/TileCanvasController";
import { isGuidedTool, isRetouchTool, objectCoverage, readSelectionGuide, snapTrace, type GuidedTool, type SelectionGuide } from "./canvas/selectionGuide";
import {
  resolveEffectiveSelectionOp,
  resolveEffectiveZoomMode,
} from "./canvas/cursors";
import {
  computeDirtyInvalidationPlan,
  formatCommittedRenameAnnouncement,
  shouldAcceptSnapshot,
} from "./utils/snapshotOrdering";
import {
  isZoomInShortcut,
  isZoomOutShortcut,
  matchLetterShortcut,
} from "./canvas/shortcuts";
import { LayerTree } from "./components/LayerTree";
import {
  LayerContextMenu,
  LayerContextMenuState,
} from "./components/LayerContextMenu";
import { ImageSizeDialog, ScaleInterpolation } from "./components/ImageSizeDialog";
import { ColorProfileDialog, ColorModeOption, PrecisionOption, ProfilePreset, RenderingIntent } from "./components/ColorProfileDialog";
import { ColorTableDialog } from "./components/ColorTableDialog";
import { SelectionOptionsDialog, type SelectionOperation } from "./components/SelectionOptionsDialog";
import { SaveForWebDialog, type WebOptions } from "./components/SaveForWebDialog";
import { PathTypeDialog, BoardDialog } from "./components/LayoutTools";
import { PrintPlates, MixTool } from "./components/PrintTools";
import { SmartPlacement, SmartLink } from "./components/SmartPlacement";
import { TransformTools } from "./components/TransformTools";
import { BrushBuilder } from "./components/BrushBuilder";
import { reflowType } from "./utils/inlineType";
import { Movie, Slices, PhotoshopHandoff } from "./components/DeliveryTools";
import { PathEdit, FilterStacks, ExportComps } from "./components/DesignTools";
import { TypeStylesDialog } from "./components/TypeStylesDialog";
import { WorkflowDialog, type WorkflowAction } from "./components/WorkflowDialog";
import { IndexedColorDialog, type IndexedOptions } from "./components/IndexedColorDialog";
import { HistogramHud } from "./components/HistogramHud";
import { SelectionChannelsDialog, type SelectionChannelsMode } from "./components/SelectionChannelsDialog";
import type { MaskView } from "./protocol";
import { LayerStylesDialog } from "./components/LayerStylesDialog";
import {
  LutAndRangeDialog,
  LutPresetId,
  RangeMaskMode,
} from "./components/LutAndRangePopover";
import { SelectAndMaskDialog } from "./components/SelectAndMaskDialog";
import { ColorWheelsAndPresetsDialog } from "./components/ColorWheelsAndPresetsDialog";
import { LiquifyStudioDialog } from "./components/LiquifyStudioDialog";
import { MeshWarpDialog } from "./components/MeshWarpDialog";
import {
  BrushPresetSlot,
  PressureCurveMode,
  RadialPaletteHud,
  SymmetryMode,
} from "./components/RadialPaletteHud";
import { BrushLibraryDialog } from "./components/BrushLibraryDialog";
import { loadBrushLibrary, makeBrushPack, paintPreset, updateBrushLibrary, type LibraryBrush } from "./utils/brushLibrary";
import { ArtboardsDialog } from "./components/ArtboardsDialog";
import { DepthStudioDialog } from "./components/DepthStudioDialog";
import { DevelopStudioDialog } from "./components/DevelopStudioDialog";
import { AdobeEcosystemDialog } from "./components/AdobeEcosystemDialog";
import { ChannelsStudioDialog } from "./components/ChannelsStudioDialog";
import { PortraitRetouchDialog } from "./components/PortraitAndAiToolsDialog";
import { ProceduralStudioDialog } from "./components/ProceduralStudioDialog";
import { TextWarpDialog } from "./components/TextWarpDialog";
import { AiBatchFolderDialog } from "./components/AiBatchFolderDialog";
import { RelightStudioDialog } from "./components/RelightStudioDialog";
import { AutoPolishDialog } from "./components/AutoPolishDialog";
import { NodeGraphDialog } from "./components/NodeGraphDialog";
import { VectorPathfinderDialog } from "./components/VectorPathfinderDialog";
import { SmartMockupDialog } from "./components/SmartMockupDialog";
import { BrandKitDialog, getActiveBrandStylePrompt } from "./components/BrandKitDialog";
import { AnimationStudioDialog } from "./components/AnimationStudioDialog";
import { PhotoMergeDialog } from "./components/PhotoMergeDialog";
import { TetherStudioDialog } from "./components/TetherStudioDialog";
import { CreativeFxPluginDialog } from "./components/CreativeFxPluginDialog";
import { UpdateCheckDialog } from "./components/UpdateCheckDialog";
import { useSoftwareUpdates } from "./useSoftwareUpdates";
import { BugReportDialog } from "./components/BugReportDialog";
import {
  BugReportCategory,
  recordAppDiagnosticError,
} from "./utils/bugReport";
import {
  AiCopilotDialog,
  CopilotStep,
  OfflinePlanRunResult,
  planNaturalLanguageEdits,
} from "./components/AiCopilotDialog";
import { AgentHubDialog, AgentHubTab } from "./components/AgentHubDialog";
import {
  VariantContactSheetDialog,
  VisualVariantSpec,
} from "./components/VariantContactSheetDialog";
import { SmartFilterControls } from "./components/SmartFilterControls";
import { EffectsInspector } from "./components/EffectsInspector";
import { SmartObjectInspector } from "./components/SmartObjectInspector";
import { LinkLayerInspector } from "./components/LinkLayerInspector";
import { TextInspector, TextUpdatePayload } from "./components/TextInspector";
import { ShapeInspector } from "./components/ShapeInspector";
import { invoke } from "@tauri-apps/api/core";
import { LayerComps } from "./components/LayerComps";
import { ChannelBlendDialog } from "./components/ChannelBlendDialog";
import { FillLayerDialog, bytesToB64, type FillConfig } from "./components/FillLayerDialog";
import { HistorySnapshots } from "./components/HistorySnapshots";
import { ContentScaleDialog } from "./components/ContentScaleDialog";
import { HistoryTimeline } from "./components/HistoryTimeline";
import { BlendModePicker } from "./components/BlendModePicker";
import { CanvasTextEditor } from "./components/CanvasTextEditor";
import { ExportDialog, ExportRequest } from "./components/ExportDialog";
import { ExportRecipesDialog } from "./components/ExportRecipesDialog";
import { CanvasSizeDialog } from "./components/CanvasSizeDialog";
import { CompatibilityDialog } from "./components/CompatibilityDialog";
import { DiagnosticsDialog } from "./components/DiagnosticsDialog";
import { AboutDialog } from "./components/AboutDialog";
import { AssistDialog } from "./components/AssistDialog";
import { McpStudioDialog } from "./components/McpStudioDialog";
import { InlineAiBar, InlineAiLiveProgress } from "./components/InlineAiBar";
import { AiLayerInspectorCard } from "./components/AiLayerInspectorCard";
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
import { AutomationDialog } from "./components/AutomationDialog";
import { readQuickKeys, saveQuickKeys, quickKeySlot } from "./utils/quickKeys";
import { SavedLayouts, layoutPrefs } from "./components/SavedLayouts";
import { DescribeEdit } from "./components/DescribeEdit";
import { LocalVersions, AssetLibrary } from "./components/ProjectTools";
import { KeyboardHelpDialog } from "./components/KeyboardHelpDialog";
import { releaseVersion, workdayVersion } from "./appVersion";
import { ManualDialog } from "./components/ManualDialog";
import { SelectionToolOptions } from "./components/SelectionToolOptions";
import { StudioSlider } from "./components/StudioSlider";
import { ColorPickerPopover } from "./components/ColorPickerPopover";
import { WelcomeStudio } from "./components/WelcomeStudio";
import { TelemetryStrip } from "./components/TelemetryStrip";
import { CommandPalette, PaletteCommand } from "./components/CommandPalette";
import {
  CanvasUnstuckBanner,
  UnstuckNotice,
} from "./components/CanvasUnstuckBanner";
import {
  CanvasContextMenu,
  CanvasContextMenuState,
} from "./components/CanvasContextMenu";
import {
  CloseDocumentDialog,
  ExportRecord,
} from "./components/CloseDocumentDialog";
import {
  PanelVisibility,
  WorkspacePopover,
} from "./components/WorkspacePopover";
import { ToolDockTooltip } from "./components/ToolDockTooltip";
import {
  CreateDocumentRequest,
  NewDocumentDialog,
} from "./components/NewDocumentDialog";

type MaskEditor = MaskView & { white: boolean };

interface OpenTab {
  historySourceId?: string;
  maskEditor?: MaskEditor;
  smartParent?: { key: string; id: string; version: string; name: string; mask?: boolean };
  snapshot: DocumentSnapshot;
  importWarning?: ImportWarning;
  target: ActiveTarget | null;
  selectedIds: string[];
  /** Shift-click range anchor preserved across repeated Shift+Click operations. */
  selectionAnchorId?: string | null;
  selectedFilterId: string | null;
  /** Unique to this tab until save, or inherited from the exact checkpoint opened. */
  recoveryKey?: string;
  /** True when opened from a crash-recovery checkpoint — forces Save As so Cmd+S never overwrites recovery/. */
  recoveredFromCheckpoint?: boolean;
  recoveredRevision?: number;
  openedCheckpoint?: RecoveryEntry;
  /** Original source path suggested in Save As when saving a recovered document. */
  suggestedSavePath?: string;
  /** Friendly document title preserved across worker snapshots for recovered checkpoints. */
  displayNameOverride?: string;
  /** Per-tab camera state so switching tabs never resets zoom, pan, rotation, or backdrop! */
  viewport?: ViewportSnapshot;
  backdrop?: InspectionBackdrop;
  /** H10: true when a post-dispatch uncertain error (e.g. FRAME_TOO_LARGE) may have mutated this doc. */
  uncertainDirty?: boolean;
  uncertainAt?: UncertaintyStamp;
}

// Contents tabs are appended after their parents. Save inside out on quit.
function dirtySmartContents(tabs: OpenTab[]) {
  return [...tabs].reverse().find((tab) => tab.smartParent && needsSave(tab));
}

function pruneSelectedDescendants(layers: LayerNode[], ids: string[]): string[] {
  const selected = new Set(ids);
  const kept: string[] = [];
  const walk = (nodes: LayerNode[], ancestorSelected: boolean) => {
    for (const n of nodes) {
      const isSel = selected.has(n.id);
      if (isSel && !ancestorSelected) {
        kept.push(n.id);
      }
      if (n.children && n.children.length > 0) {
        walk(n.children, ancestorSelected || isSel);
      }
    }
  };
  walk(layers, false);
  return kept.length > 0 ? kept : ids;
}

function isInternalRecoveryPath(path: string): boolean {
  if (!path) return false;
  const norm = path.replace(/\\/g, "/").toLowerCase();
  return norm.includes("/recovery/") && /-gen\d+(?:-\d+)*\.xcf$/.test(norm);
}

// Local AI recipes for a saved XCF are indexed by its durable path, independently
// of the checkpoint UUID that rotates on each save.
function recipeDocumentId(tab: OpenTab): string {
  const { path, imported, document } = tab.snapshot;
  return path && !imported && !isInternalRecoveryPath(path) ? path : tab.recoveryKey ?? document;
}

interface ActionBanner {
  severity: "info" | "warning" | "error";
  importWarnings?: ImportWarning[];
  code?: string;
  message: string;
  details?: string;
  unlockTarget?: {
    layerId: string;
    component: "layer" | "mask";
    label: string;
  };
  addAlphaLayerId?: string;
  offerSaveCopy?: boolean;
  openDocId?: string;
  visionConflict?: VisionStaleConflict & { sourceClosed?: boolean };
  mcpStalePlacement?: {
    job: McpRunJob;
    asset: McpOutputAsset;
    masked: boolean;
    recipeHint?: {
      prompt?: string;
      modelId?: string | null;
      seed?: number | null;
      params?: Record<string, unknown>;
      costLabel?: string;
      sourceBinding?: AiLayerSourceBinding | null;
    };
    baseRevision?: number | null;
    currentRevision: number;
  };
}

interface OpacityGestureState {
  gestureId: string;
  layerId: string;
  baseline: number;
  pendingValue: number | null;
  inFlight: boolean;
  flushPromise: Promise<void> | null;
  canceling: boolean;
  origin: {
    document: string;
    incarnation: number;
    session?: string;
  };
}

interface EffectPreviewState {
  previewId: string;
  layerId: string;
  operation: SupportedFilterOp;
  name: string;
  properties: FilterProperties;
  pending: FilterProperties | null;
  inFlight: boolean;
  flushPromise: Promise<void> | null;
  origin: {
    document: string;
    incarnation: number;
    session?: string;
  };
}

function exportRecordKey(
  snap: Pick<DocumentSnapshot, "session" | "document" | "incarnation">
): string {
  return `${snap.session ?? ""}:${snap.document}:${snap.incarnation}`;
}

const BROWSER_PREVIEW_MCP_SERVERS: McpServerConfig[] = [
  {
    id: "magnific",
    name: "Magnific",
    providerHint: "magnific",
    transport: "http",
    url: "https://mcp.magnific.com",
    command: "",
    args: [],
    headers: {},
    env: {},
    oauth: { accessToken: "demo-oauth-token" },
    enabled: true,
    timeoutSeconds: 180,
    cachedTools: [
      {
        name: "creative_upscale",
        title: "Magnific Creative Upscaler",
        description:
          "4× AI detail hallucination & texture enhancement tailored for photography, editorial art, and 3D renders.",
        inputSchema: {
          type: "object",
          required: ["image"],
          properties: {
            image: {
              type: "string",
              description: "Source canvas, active layer, or selection crop to upscale.",
            },
            prompt: {
              type: "string",
              description: "Optional creative guidance for fine surface textures and lighting.",
            },
            scale_factor: {
              type: "string",
              enum: ["2x", "4x", "8x"],
              default: "4x",
              description: "Output upscale multiplier.",
            },
            creativity: {
              type: "number",
              minimum: -10,
              maximum: 10,
              default: 2,
              description: "Balance between faithful sharpening and generative micro-detail.",
            },
            hdr_detail: {
              type: "number",
              minimum: -10,
              maximum: 10,
              default: 1,
              description: "Local micro-contrast and crispness.",
            },
            preserve_transparency: {
              type: "boolean",
              default: true,
              description: "Keep original alpha channel edges intact.",
            },
          },
        },
      },
      {
        name: "relight_scene",
        title: "Relight Studio",
        description: "Re-illuminate a subject or layer using custom studio lighting prompts.",
        inputSchema: {
          type: "object",
          required: ["image", "prompt"],
          properties: {
            image: { type: "string", description: "Subject layer or canvas image." },
            mask_image: { type: "string", description: "Optional selection mask for localized relighting." },
            prompt: { type: "string", description: "Lighting direction, color temperature, and mood." },
            light_transfer_strength: { type: "number", minimum: 0, maximum: 100, default: 65 },
          },
        },
      },
    ],
    lastConnectedMs: Date.now() - 120000,
  },
  {
    id: "hedra",
    name: "Hedra",
    providerHint: "hedra",
    transport: "http",
    url: "https://mcp.hedra.com",
    command: "",
    args: [],
    headers: {},
    env: {},
    oauth: { accessToken: "demo-oauth-token" },
    enabled: true,
    timeoutSeconds: 180,
    cachedTools: [
      {
        name: "generate_portrait",
        title: "Character Portrait Studio",
        description: "Generate or restyle expressive high-resolution portraits with consistent identity.",
        inputSchema: {
          type: "object",
          required: ["prompt"],
          properties: {
            reference_image: { type: "string", description: "Optional character reference from canvas." },
            prompt: { type: "string", description: "Portrait styling, lens, and studio background." },
            aspect_ratio: { type: "string", enum: ["1:1", "3:4", "4:5", "16:9"], default: "3:4" },
          },
        },
      },
    ],
    lastConnectedMs: Date.now() - 240000,
  },
  {
    id: "higgsfield",
    name: "Higgsfield",
    providerHint: "higgsfield",
    transport: "http",
    url: "https://mcp.higgsfield.ai/mcp",
    command: "",
    args: [],
    headers: {},
    env: {},
    oauth: { accessToken: "demo-oauth-token" },
    enabled: true,
    timeoutSeconds: 180,
    cachedTools: [
      {
        name: "cinema_inpaint",
        title: "Cinema Inpaint & Object Edit",
        description: "Edit or replace masked canvas regions with cinematic color & lens coherence.",
        inputSchema: {
          type: "object",
          required: ["image", "mask", "prompt"],
          properties: {
            image: { type: "string", description: "Source canvas region." },
            mask: { type: "string", description: "White-on-black selection mask." },
            prompt: { type: "string", description: "What to generate inside the masked region." },
            guidance: { type: "number", minimum: 1, maximum: 20, default: 7.5 },
          },
        },
      },
    ],
    lastConnectedMs: Date.now() - 360000,
  },
];

export const App: React.FC = () => {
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

  const [chosenTool, setTool] = useState<ActiveTool>("move");
  const [channelsDialog, setChannelsDialog] = useState<{ key: string; mode: SelectionChannelsMode } | null>(null);
  const [moveTargetMode, setMoveTargetMode] = useState<MoveTargetMode>("auto");
  const [shapeConfig, setShapeConfig] = useState<ShapeDraftConfig>({
    kind: "rounded-rect",
    fillEnabled: true,
    fillHex: "#5ea3ff",
    strokeEnabled: false,
    strokeHex: "#ffffff",
    strokeWidth: 4,
    cornerRadius: 18,
  });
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
  const [garmentHex, setGarmentHex] = useState("#2d4a3e");
  const [patchAdaptation, setPatchAdaptation] = useState(0.75);
  const [historyMerged, setHistoryMerged] = useState(false);
  const [edgeSize, setEdgeSize] = useState(36);
  const [edgeRadius, setEdgeRadius] = useState(12);
  const [edgeTolerance, setEdgeTolerance] = useState(24);
  const [guideStatus, setGuideStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const guideRef = useRef<Promise<SelectionGuide | null> | null>(null);
  const guidedSelectRef = useRef<(tool: GuidedTool, points: {x: number; y: number}[], mode: SelectionMode) => void>(() => {});
  const [wandThreshold, setWandThreshold] = useState(18);
  const [wandSampleMerged, setWandSampleMerged] = useState(false);
  const [sampleScope, setSampleScope] = useState<"merged" | "layer">("merged");
  const [sampledColor, setSampledColor] = useState<ColorSampleResult | null>(null);
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const [cropDeletePixels, setCropDeletePixels] = useState(false);
  const [cloneSource, setCloneSource] = useState<{ x: number; y: number } | null>(null);
  const [cloneAligned, setCloneAligned] = useState(true);
  const [dodgeRange, setDodgeRange] = useState<"shadows" | "midtones" | "highlights">("midtones");
  const [dodgeExposure, setDodgeExposure] = useState(50);
  const [mixerLoad,setMixerLoad] = useState(0);
  const [rgbChannel, setRgbChannel] = useState("rgb");
  const [mixerFlow,setMixerFlow] = useState(0);
  const [smudgeRate, setSmudgeRate] = useState(50);
  const [draftPathPoints, setDraftPathPoints] = useState<DraftPathPoint[]>([]);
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
  const [selectionMode, setSelectionMode] = useState<SelectionMode>("replace");
  const [zoomMode, setZoomMode] = useState<ZoomToolMode>("in");
  const [altHeld, setAltHeld] = useState(false);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [bucketTolerance, setBucketTolerance] = useState(24);
  const [bucketSampleMerged, setBucketSampleMerged] = useState(false);
  const [gradientShape, setGradientShape] = useState<"linear" | "radial" | "bilinear" | "conical">("linear");
  const [gradientMode, setGradientMode] = useState<"fg-bg" | "fg-transparent">("fg-bg");
  const [gradientReverse, setGradientReverse] = useState(false);
  const [showRulers, setShowRulers] = useState(false);
  const [histogramOpen, setHistogramOpen] = useState(false);
  const [clippingOverlay, setClippingOverlay] = useState(false);
  const [layerStylesTargetId, setLayerStylesTargetId] = useState<string | null>(null);
  const [lutRangeOpen, setLutRangeOpen] = useState<false | "lut" | "range">(false);
  const [adjMenuOpen, setAdjMenuOpen] = useState(false);
  const [colorStudioOpen, setColorStudioOpen] = useState<false | "presets" | "wheels" | "enhance">(false);
  const [viewRotationDeg, setViewRotationDeg] = useState(0);
  const [viewMirroredX, setViewMirroredX] = useState(false);
  const [brushOpacity, setBrushOpacity] = useState(1.0);
  const [stabilizer, setStabilizer] = useState(0);
  const [symmetryMode, setSymmetryMode] = useState<SymmetryMode>("off");
  const [wrapAroundMode, setWrapAroundMode] = useState(false);
  const [pressureCurve, setPressureCurve] = useState<PressureCurveMode>("linear");
  const [radialPalettePos, setRadialPalettePos] = useState<{ x: number; y: number } | null>(null);
  const [activeBrushPresetId, setActiveBrushPresetId] = useState("soft-round");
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
    install: updateInstall, handleCheckForUpdates, cancelPending, installOnQuit,
  } = useSoftwareUpdates(prefs, !workday && prefsLoaded && safeMode?.active === false && prefs.autoCheckUpdates !== false, checkForUpdates);
  const activeLocale = useMemo(
    () => resolveLocale(prefs.locale ?? "system"),
    [prefs.locale]
  );
  const [brushSize, setBrushSize] = useState(28);
  const [brushHardness, setBrushHardness] = useState(0.6);
  const [pressureToOpacity, setPressureToOpacity] = useState(true);
  const [brushColor, setBrushColor] = useState("#ffffff");
  const [secondaryColor, setSecondaryColor] = useState("#000000");
  const [recentColors, setRecentColors] = useState<string[]>([
    "#5ea3ff",
    "#f06449",
    "#38c172",
    "#f5c249",
  ]);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [cropAspect, setCropAspect] = useState<"free" | "1:1" | "4:3" | "16:9">("free");
  const [dragHover, setDragHover] = useState(false);

  const selectBrushColor = useCallback((hex: string) => {
    const clean = hex.toLowerCase();
    setBrushColor(clean);
    setRecentColors((prev) => [clean, ...prev.filter((c) => c !== clean)].slice(0, 8));
  }, []);

  const swapColors = useCallback(() => {
    setBrushColor((fg) => {
      setSecondaryColor(fg);
      return secondaryColor;
    });
  }, [secondaryColor]);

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
  }, []);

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
  }, []);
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
    [activeDocId, doc?.incarnation, activeTarget?.layerId, activeTarget?.component, doc?.colorProfile?.baseType]);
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
  }, []);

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
          threshold: st.bucketTolerance,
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
        sampleMerged: st.wandSampleMerged,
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
        announce("Contiguous region selected");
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
        radius: 0,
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
    [announce, handleProtocolFailure, recordCommandTiming]
  );

  // Expand raster layer to match canvas dimensions ("Layer to Image Size" in plain English)
  const handleExpandLayerToCanvas = useCallback(
    async (layerId?: string) => {
      const st = stateRef.current;
      const targetId = layerId ?? st.activeTarget?.layerId;
      if (!st.doc || !targetId) return false;
      const env = await docCommand<{
        snapshot: DocumentSnapshot;
        dirtyRegions?: DirtyRect[];
      }>("layer.resizeToImage", {
        ...boundDocument(st.doc),
        baseRevision: st.doc.revision,
        arguments: { layerId: targetId },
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
    wandSampleMerged,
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
    wandSampleMerged,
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
            coord.x > layer.offsetX + layer.width ||
            coord.y < layer.offsetY ||
            coord.y > layer.offsetY + layer.height;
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
                arguments: { layerId: layer.id },
              });
              recordCommandTiming("layer.resizeToImage", expandEnv);
              if (expandEnv.ok && expandEnv.data?.snapshot) {
                applySnapshot(expandEnv.data.snapshot, expandEnv.data.dirtyRegions);
                activeDocRev = expandEnv.data.snapshot.revision;
                announce(`Auto-expanded ${layer.name} to canvas`);
              }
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
                      void stateRef.current.handleExpandLayerToCanvas(layer.id);
                    },
                  },
                  {
                    label: "Enable Auto-Expand",
                    onClick: () => {
                      updatePrefs((p) => ({ ...p, autoExpandLayer: true }));
                      void stateRef.current.handleExpandLayerToCanvas(layer.id);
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
          strokeArgs.sampleMerged = false;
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
  }, [announce, applySnapshot, handleProtocolFailure, recordCommandTiming]);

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
      (!isMask && activeLayer.kind !== "layer") ||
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
    [applySnapshot, backdrop, closeAllPopovers, drainBlendModeHoverQueue, restorePreMaskColorsIfNeeded]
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

      const lower = path.toLowerCase();
      const isExternal =
        lower.endsWith(".psd") ||
        lower.endsWith(".psb") ||
        lower.endsWith(".exr") ||
        lower.endsWith(".heic") ||
        lower.endsWith(".heif") ||
        lower.endsWith(".avif") ||
        lower.endsWith(".svg") ||
        lower.endsWith(".pdf") ||
        lower.endsWith(".gif") ||
        lower.endsWith(".bmp") ||
        lower.endsWith(".dng") ||
        lower.endsWith(".cr2") ||
        lower.endsWith(".cr3") ||
        lower.endsWith(".nef") ||
        lower.endsWith(".arw") ||
        lower.endsWith(".orf") ||
        lower.endsWith(".raf");
      const isRaster =
        isExternal ||
        lower.endsWith(".hdr") ||
        lower.endsWith(".png") ||
        lower.endsWith(".jpg") ||
        lower.endsWith(".jpeg") ||
        lower.endsWith(".webp") ||
        lower.endsWith(".tif") ||
        lower.endsWith(".tiff");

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
            "heic", "heif", "avif", "svg", "pdf", "gif", "bmp",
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
    async (req: ExportRequest): Promise<boolean> => {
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

      const dest = await saveDialog({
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
              revision: exportRevision,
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
            revision: exportRevision,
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
      if (!doc?.imported || !sourcePath || isInternalStagingPath(sourcePath)) return false;
      setBusyCmd(true);
      try {
        await cancelBlendModePreview();
        const exportRevision = latestDocument(doc, latestSnapshotByDocRef.current).revision;
        const lower = sourcePath.toLowerCase();
        const inferredFormat = lower.endsWith(".jpg") || lower.endsWith(".jpeg")
          ? "jpeg"
          : lower.endsWith(".webp")
          ? "webp"
          : lower.endsWith(".tif") || lower.endsWith(".tiff")
          ? "tiff"
          : lower.endsWith(".hdr")
          ? "hdr"
          : "png";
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
            revision: exportRevision,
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
  }, [activeLayer, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]);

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
      if (!doc) return;
      let currentDoc = doc;
      if (opts.canvas) {
        const env = await docCommand<{
          snapshot: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("image.resizeCanvas", {
          ...boundDocument(currentDoc),
          baseRevision: currentDoc.revision,
          arguments: {
            width: opts.canvas.width,
            height: opts.canvas.height,
            ...(opts.canvas.offsetX !== undefined ? { offsetX: opts.canvas.offsetX } : {}),
            ...(opts.canvas.offsetY !== undefined ? { offsetY: opts.canvas.offsetY } : {}),
          },
        });
        recordCommandTiming("image.resizeCanvas", env);
        if (env.ok && env.data?.snapshot) {
          currentDoc = env.data.snapshot;
          applySnapshot(env.data.snapshot, env.data.dirtyRegions);
          announce(
            `Resized canvas to ${opts.canvas.width} by ${opts.canvas.height} pixels`
          );
        } else {
          handleProtocolFailure("image.resizeCanvas", env);
          return;
        }
      }
      if (opts.ppi !== undefined) {
        const env = await docCommand<{ snapshot: DocumentSnapshot }>(
          "image.setResolution",
          {
            ...boundDocument(currentDoc),
            arguments: { resolutionX: opts.ppi, resolutionY: opts.ppi },
          }
        );
        recordCommandTiming("image.setResolution", env);
        if (env.ok && env.data?.snapshot) {
          applySnapshot(env.data.snapshot);
          announce(`Print resolution set to ${opts.ppi} ppi`);
        } else {
          handleProtocolFailure("image.setResolution", env);
        }
      }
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
      targetDocId?: string
    ): Promise<{ ok: boolean; session?: string; revision?: number }> => {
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
            return { ok: true, session: targetDoc.session, revision: targetDoc.revision };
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
        !!binding || !targetDoc.path ||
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
        announce(`Saved ${saved.name}`);
        return { ok: true, session: saved.session, revision: saved.revision };
      } finally {
        setBusyCmd(false);
      }
    },
    [
      activeDocId,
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
  }, []);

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
    [announce, applySnapshot, doc, draftPathPoints, handleProtocolFailure, recordCommandTiming]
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
      // B2: Always enforce baseRevision unless user explicitly chose "Close Without Saving".
      const baseRevision = guard?.forceDiscard
        ? undefined
        : (guard?.baseRevision ?? targetTab.snapshot.revision);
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
  }, [announce, markDocumentUncertain, openAnyPath, restorePreMaskColorsIfNeeded, worker?.session]);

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
    [doc]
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
        announce("Reordered layer");
      } else {
        handleProtocolFailure("layer.reorder", env);
      }
    },
    [activeTarget?.component, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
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
    async (width: number, height: number, interpolation: ScaleInterpolation) => {
      if (!doc) return;
      setBusyCmd(true);
      try {
        const env = await docCommand<{
          snapshot: DocumentSnapshot;
          dirtyRegions?: DirtyRect[];
        }>("image.scale", {
          ...boundDocument(doc),
          baseRevision: doc.revision,
          arguments: { width, height, interpolation },
        });
        recordCommandTiming("image.scale", env);
        if (env.ok && env.data?.snapshot) {
          applySnapshot(env.data.snapshot, env.data.dirtyRegions);
          controllerRef.current?.fitToViewport();
          announce(`Resized image to ${width} × ${height} px (${interpolation})`);
        } else {
          handleProtocolFailure("image.scale", env);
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
    [activeLayer, announce, applySnapshot, doc, handleProtocolFailure]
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
  }, [activeLayer, announce, applySnapshot, cropRect, doc]);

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
        const isExternal = /\.(psd|psb|exr|heic|heif|avif|gif|bmp|svg|pdf|dng|cr2|cr3|nef|arw|orf|raf)$/i.test(filePath);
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
    [activeLayer, announce, applySnapshot, doc, handleProtocolFailure]
  );

  // Pillar 5: Multi-Artboards & Acorn-Style Layered macOS Window Screenshot Capture
  const activeArtboards = useMemo(
    () => {
      if (!doc) return [];
      const boards = doc.layers.flatMap(l=>l.artboard?[{...l.artboard,name:l.name,id:"group-"+l.id}]:[]);
      const frames = (artboardsByDoc[doc.document]??[]).filter(f=>!boards.some(b=>b.x===f.x&&b.y===f.y&&b.width===f.width&&b.height===f.height));
      return [...boards,...frames];
    },
    [artboardsByDoc, doc]
  );

  const handleChangeArtboards = useCallback(
    async (next: ArtboardFrame[], resizeCanvasTo?: { width: number; height: number }) => {
      if (!doc) return;
      setArtboardsByDoc((prev) => ({ ...prev, [doc.document]: next.filter(f=>!f.id.startsWith("group-")) }));
      if (resizeCanvasTo) {
        setBusyCmd(true);
        try {
          const env = await docCommand<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>(
            "image.resizeCanvas",
            {
              ...boundDocument(doc),
              arguments: {
                width: resizeCanvasTo.width,
                height: resizeCanvasTo.height,
                offsetX: 0,
                offsetY: 0,
                fill: "transparent",
              },
            }
          );
          if (env.ok && env.data?.snapshot) {
            applySnapshot(env.data.snapshot, env.data.dirtyRegions);
          }
        } finally {
          setBusyCmd(false);
        }
      }
      announce(`Updated artboards (${next.length})`);
    },
    [announce, applySnapshot, doc]
  );

  const handleBatchExportArtboards = useCallback(
    async (destDir: string, format: "png" | "jpeg" | "webp") => {
      if (!doc || activeArtboards.length === 0) return;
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
      } catch (err) {
        setBanner({ severity: "error", message: String(err) });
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

  // Auto-start Local MCP Server on launch when user enabled autoStartAgentMcp
  const autoStartMcpTriggeredRef = useRef(false);
  useEffect(() => {
    if (prefs.autoStartAgentMcp && !autoStartMcpTriggeredRef.current) {
      autoStartMcpTriggeredRef.current = true;
      void agentServerStart().catch(() => {});
    }
  }, [prefs.autoStartAgentMcp]);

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
    [announce, captureVoiceTarget, handleRunCopilotPlan, runHistory]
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
      arguments: { layerId: activeLayer.id },
    });
    recordCommandTiming("select.clearPixels", env);
    if (env.ok && env.data?.snapshot) {
      applySnapshot(env.data.snapshot, env.data.dirtyRegions);
      announce("Cleared selected pixels");
    } else {
      handleProtocolFailure("select.clearPixels", env);
    }
  }, [activeLayer, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]);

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
        if (!merged && activeLayer) args.layerId = activeLayer.id;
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
    [activeLayer, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming, runClipboardTask]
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
    [activeLayer, announce, applySnapshot, doc, handleProtocolFailure, recordCommandTiming]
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
    [announce, handleRefreshHistogram, updatePrefs]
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
  const workflowCommands: PaletteCommand[] = [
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
    command("filter.editMask", "Layer", "Paint Smart Filter Mask", !!activeLayer?.filters.length && !activeLayer.adjustment && activeLayer.kind !== "group",
      () => { if (activeLayer) void openSmartContents(activeLayer, true).catch(workflowError); }, "Select a layer with live filters"),
    command("filter.selectionMask", "Layer", "Smart Filter Mask from Selection",
      !!activeLayer?.filters.length && !activeLayer.adjustment && activeLayer.kind !== "group" && hasSelection,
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
  }, []);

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
        shortcut: "⇧⌘S",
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
        enabled: !!activeLayer && activeLayer.kind === "layer",
        disabledReason: "Select a raster layer first",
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
        label: "NeuralChroma Complete Manual (18 Chapters, 27 Screenshots & A–Z Index)…",
        category: "Help",
        synonyms: ["manual", "documentation", "docs", "guide", "handbook", "tutorial", "index", "reference", "how to", "help"],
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
        label: "Rasterize Layer (Bake Type, Shape, or Effects)",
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
        enabled: !!activeLayer && activeLayer.hasMask && activeLayer.kind !== "group",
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
          controllerRef.current?.clearGuides();
          announce("Cleared all canvas guides");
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
        shortcut: "⇧⌘G",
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

  const shortcutCommands = [...paletteCommands, ...workflowCommands];
  const shortcutRef = useRef({commands: shortcutCommands, quickKeys});
  shortcutRef.current = {commands: shortcutCommands, quickKeys};

  // Global keyboard shortcuts (Section 5 scopes)
  useEffect(() => {
    const hasOpenModal = () =>
      paletteOpen ||
      newDocOpen ||
      compatOpen ||
      exportOpen ||
      canvasSizeOpen ||
      keyboardHelpOpen ||
      aboutOpen ||
      mcpOpen ||
      Boolean(document.querySelector("dialog[open]"));

    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;

      // Sync CapsLock precision crosshair state whenever any key event arrives
      if (typeof e.getModifierState === "function") {
        controllerRef.current?.setCapsLockPrecision(e.getModifierState("CapsLock"));
      }

      if (mod && matchLetterShortcut(e, "k")) {
        // Don't stack Command Palette over other open modal studios (only toggle palette itself)
        if (!paletteOpen && hasOpenModal()) return;
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }

      if (e.key === "F1") {
        if (!manualOpen && hasOpenModal()) return;
        e.preventDefault();
        setManualOpen((v) => !v);
        return;
      }

      if (e.key === "?" && !mod && !isEditableField(e.target)) {
        if (!keyboardHelpOpen && hasOpenModal()) return;
        e.preventDefault();
        setKeyboardHelpOpen((v) => !v);
        return;
      }

      if (hasOpenModal()) {
        return;
      }

      const slot = quickKeySlot(e);
      if (slot && !isEditableField(e.target) && !e.defaultPrevented) {
        const {quickKeys,commands} = shortcutRef.current;
        const id = quickKeys[slot];
        if (id) {
          e.preventDefault();
          if (controllerRef.current?.isGestureActive() || e.repeat) return;
          const command = commands.find(c => c.id === id);
          if (command?.enabled) command.run();
          else announce(command?.disabledReason || "This command is unavailable here");
          return;
        }
      }

      // Ctrl+Tab / Ctrl+Shift+Tab cycles open documents cleanly
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === "Tab") {
        if (tabsRef.current.length > 1) {
          e.preventDefault();
          const list = tabsRef.current;
          const idx = list.findIndex((t) => t.snapshot.document === doc?.document);
          const step = e.shiftKey ? -1 : 1;
          const next = list[(Math.max(0, idx) + step + list.length) % list.length];
          if (next) switchActiveTab(next.snapshot.document);
        }
        return;
      }

      // Photoshop Tab: toggle Focus Mode (hide/show all floating studio panels!)
      if (e.key === "Tab" && !mod && !e.altKey && !e.shiftKey && !isEditableField(e.target)) {
        const inTree = e.target instanceof HTMLElement && e.target.closest(".layer-tree") !== null;
        if (!inTree && doc) {
          e.preventDefault();
          setFocusMode((v) => !v);
          return;
        }
      }

      if (e.key === "F6") {
        e.preventDefault();
        const regions = regionRefs.current.filter((r): r is HTMLElement => r !== null);
        if (regions.length > 0) {
          const active = document.activeElement;
          const curIdx = regions.findIndex((r) => r === active || r.contains(active));
          const step = e.shiftKey ? -1 : 1;
          const nextIdx = (curIdx + step + regions.length) % regions.length;
          regions[nextIdx].focus();
        }
        return;
      }

      // Global F2 renames the active layer cleanly
      if (e.key === "F2" && !mod && !e.altKey && !isEditableField(e.target)) {
        if (activeLayer) {
          e.preventDefault();
          setBottomTab("layers");
          setLayerRenameReq({ layerId: activeLayer.id, seq: Date.now() });
        }
        return;
      }

      if (e.key === "Escape") {
        const cancelInlineTextEdit = () => {
          if (!inlineTextEditId) return false;
          const cancelId = inlineTextEditId;
          setInlineTextEditId(null);
          if (freshTextLayerIdRef.current === cancelId) {
            freshTextLayerIdRef.current = null;
            void handleDeleteLayer(cancelId, true);
          }
          return true;
        };
        // Round 2 Blocking #5: Text inputs own Escape (e.g. layer rename field), whereas
        // <select>, <input type="number">, and <input type="color"> blur cleanly and still let Escape work!
        const escDisposition = classifyEscapeTarget(e.target);
        if (escDisposition === "block-text") {
          if (tool === "refine-edge" && !controllerRef.current?.isGestureActive()) {
          e.preventDefault();
          setTool("quick-select");
          return;
        }
        if (maskEditor && !controllerRef.current?.isGestureActive()) {
          e.preventDefault();
          setMaskEditor();
          return;
        }
        if (cancelInlineTextEdit()) {
            e.preventDefault();
          }
          return;
        }
        if (escDisposition === "blur-and-continue" && e.target instanceof HTMLElement) {
          e.target.blur();
        }
        // 1. Always close the top-most floating popover FIRST and STOP — never fall through
        //    to deselect selections, cancel crops, or clear active layer!
        if (
          contextMenu ||
          layerContextMenu ||
          radialPalettePos ||
          colorPickerOpen ||
          workspaceMenuOpen ||
          adjMenuOpen ||
          histogramOpen
        ) {
          e.preventDefault();
          closeAllPopovers();
          return;
        }
        if (cancelInlineTextEdit()) {
          e.preventDefault();
          return;
        }
        if (splitCompareActive) {
          e.preventDefault();
          setSplitCompareActive(false);
          controllerRef.current?.setSplitCompare(false);
          return;
        }
        if (controllerRef.current?.cancelActiveGesture()) {
          e.preventDefault();
          return;
        }
        if (opacityGestureRef.current) {
          e.preventDefault();
          void cancelOpacityGesture();
          return;
        }
        if (blurPreviewRef.current) {
          e.preventDefault();
          void handleAbortBlurPreview();
          return;
        }
        if (activeStrokeIdRef.current) {
          e.preventDefault();
          void controllerRef.current?.cancelActiveStroke();
          return;
        }
        if (cropRect && tool === "crop") {
          e.preventDefault();
          handleCancelCrop();
          return;
        }
        if (draftPathPoints.length > 0 && tool === "pen") {
          e.preventDefault();
          setDraftPathPoints([]);
          controllerRef.current?.setDraftPathPoints([]);
          return;
        }
        if (doc?.selection && !doc.selection.empty) {
          e.preventDefault();
          void handleSelectAction("select.clear");
          return;
        }
        if (activeTarget) {
          e.preventDefault();
          handleClearLayerSelection();
          return;
        }
      }

      // Enter commits active live effect preview when not typing in a field
      if (e.key === "Enter" && blurPreviewRef.current && !isEditableField(e.target)) {
        e.preventDefault();
        void handleCommitBlurPreview();
        return;
      }

      if (e.key === "Enter" && tool === "poly-lasso" && controllerRef.current?.hasDraftPolyLasso() && !isEditableField(e.target)) {
        e.preventDefault();
        controllerRef.current.commitPolyLasso();
        return;
      }
      if ((e.key === "Backspace" || e.key === "Delete") && tool === "poly-lasso" && controllerRef.current?.hasDraftPolyLasso() && !isEditableField(e.target)) {
        e.preventDefault();
        controllerRef.current.popPolyLassoPoint();
        return;
      }

      if (e.key === "Enter" && tool === "crop" && cropRect && !isEditableField(e.target)) {
        e.preventDefault();
        void handleCommitCrop();
        return;
      }
      if (e.key === "Enter" && tool === "pen" && draftPathPoints.length >= 2 && !isEditableField(e.target)) {
        e.preventDefault();
        void handleCommitPath(true);
        return;
      }
      if ((e.key === "Backspace" || e.key === "Delete") && tool === "pen" && draftPathPoints.length > 0 && !isEditableField(e.target)) {
        e.preventDefault();
        setDraftPathPoints((prev) => {
          const next = prev.slice(0, -1);
          controllerRef.current?.setDraftPathPoints(next);
          return next;
        });
        return;
      }

      if (isEditableField(e.target)) return;

      // Cmd/Ctrl+W webview close-tab fallback
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "w")) {
        if (doc) {
          e.preventDefault();
          handleRequestCloseDoc(doc.document);
        }
        return;
      }

      // Windows/Linux Ctrl+Y Redo support
      if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "y")) {
        e.preventDefault();
        void handleRedo();
        return;
      }

      if (mod && matchLetterShortcut(e, "n")) {
        e.preventDefault();
        if (e.shiftKey) {
          void handleCreateLayer("layer");
        } else {
          setDialogs({ newDocOpen: true });
        }
        return;
      }
      if (mod && matchLetterShortcut(e, "o")) {
        e.preventDefault();
        void handleBrowseOpen();
        return;
      }
      if (mod && !e.shiftKey && matchLetterShortcut(e, "s")) {
        e.preventDefault();
        void handleSaveProject();
        return;
      }
      if (mod && e.shiftKey && matchLetterShortcut(e, "s")) {
        e.preventDefault();
        void handleSaveCopy();
        return;
      }
      if (mod && e.altKey && e.shiftKey && matchLetterShortcut(e, "w")) {
        e.preventDefault();
        if (doc) setDialogs({ exportOpen: true });
        return;
      }
      if (mod && e.altKey && e.shiftKey && matchLetterShortcut(e, "e")) {
        e.preventDefault();
        if (doc) void handleStampVisible();
        return;
      }
      if (mod && e.shiftKey && !e.altKey && matchLetterShortcut(e, "e")) {
        e.preventDefault();
        if (doc) void handleMergeVisible();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "e")) {
        e.preventDefault();
        if (doc) void handleMergeSelected();
        return;
      }
      if (mod && e.shiftKey && !e.altKey && matchLetterShortcut(e, "p")) {
        e.preventDefault();
        if (doc) setDialogs({ copilotOpen: true });
        return;
      }
      if (mod && e.shiftKey && !e.altKey && matchLetterShortcut(e, "a")) {
        e.preventDefault();
        setAgentMode((v) => !v);
        return;
      }
      if (mod && e.shiftKey && !e.altKey && matchLetterShortcut(e, "v")) {
        e.preventDefault();
        handleToggleVoiceStudio();
        return;
      }
      if (mod && e.shiftKey && !e.altKey && matchLetterShortcut(e, "x")) {
        e.preventDefault();
        if (activeLayer && activeLayer.kind !== "group") setDialogs({ liquifyOpen: true });
        return;
      }
      if (!mod && e.altKey && (e.code === "BracketLeft" || e.code === "BracketRight" || e.code === "Digit0")) {
        e.preventDefault();
        const step = e.shiftKey ? 5 : 15;
        if (e.code === "BracketLeft") setViewRotationDeg((d) => d - step);
        else if (e.code === "BracketRight") setViewRotationDeg((d) => d + step);
        else {
          setViewRotationDeg(0);
          setViewMirroredX(false);
        }
        return;
      }
      if (mod && e.altKey && !e.shiftKey && matchLetterShortcut(e, "r")) {
        e.preventDefault();
        if (activeLayer && activeLayer.kind !== "group") setDialogs({ selectMaskOpen: true });
        return;
      }
      if (mod && e.altKey && !e.shiftKey && matchLetterShortcut(e, "i")) {
        e.preventDefault();
        if (doc) setDialogs({ imageSizeOpen: true });
        return;
      }
      if (mod && e.altKey && !e.shiftKey && matchLetterShortcut(e, "c")) {
        e.preventDefault();
        if (doc) setDialogs({ canvasSizeOpen: true });
        return;
      }
      if (mod && !e.altKey && matchLetterShortcut(e, "c")) {
        e.preventDefault();
        if (doc) void handleCopyPixels(e.shiftKey, false);
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && matchLetterShortcut(e, "x")) {
        e.preventDefault();
        if (doc) void handleCopyPixels(false, true);
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && matchLetterShortcut(e, "v")) {
        e.preventDefault();
        if (doc) void handlePastePixels();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "p")) {
        e.preventDefault();
        if (doc) void handlePrintDocument();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "r")) {
        e.preventDefault();
        if (doc) setShowRulers((v) => !v);
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "l")) {
        e.preventDefault();
        if (activeLayer && activeLayer.kind === "layer" && !blurPreview) {
          void handleStartEffectPreview(activeLayer.id, "gimp:levels", "Levels", { inLow: 0, inHigh: 1, outLow: 0, outHigh: 1 });
        }
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "m")) {
        e.preventDefault();
        if (activeLayer && activeLayer.kind === "layer" && !blurPreview) {
          void handleStartEffectPreview(activeLayer.id, "gimp:curves", "Curves", { channel: "value", points: [[0, 0], [0.5, 0.58], [1, 1]] });
        }
        return;
      }
      if (mod && !e.altKey && matchLetterShortcut(e, "u")) {
        e.preventDefault();
        if (activeLayer && activeLayer.kind === "layer" && !blurPreview) {
          if (e.shiftKey) {
            void handleApplyInstantEffect(activeLayer.id, "gegl:saturation", "Desaturate", { scale: 0 });
          } else {
            void handleStartEffectPreview(activeLayer.id, "gegl:hue-chroma", "Hue & Saturation", { hue: 0, chroma: 18, lightness: 0 });
          }
        }
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "i")) {
        e.preventDefault();
        if (activeLayer && activeLayer.kind === "layer" && !blurPreview) {
          void handleApplyInstantEffect(activeLayer.id, "gegl:invert-gamma", "Invert Colors", {});
        }
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "t")) {
        e.preventDefault();
        if (doc && activeLayer) {
          setTool("move");
          announce(`Free Transform ready on "${activeLayer.name}" — drag corner handles or edges`);
        }
        return;
      }
      if (mod && matchLetterShortcut(e, "a")) {
        e.preventDefault();
        void handleSelectAction("select.all");
        return;
      }
      if (mod && !e.altKey && e.shiftKey && matchLetterShortcut(e, "d")) {
        e.preventDefault();
        runWorkflowCommand("select.reselect");
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && matchLetterShortcut(e, "f")) {
        e.preventDefault();
        runWorkflowCommand("effect.repeat");
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && matchLetterShortcut(e, "d")) {
        e.preventDefault();
        void handleSelectAction("select.clear");
        return;
      }
      if (mod && e.shiftKey && !e.altKey && matchLetterShortcut(e, "i")) {
        e.preventDefault();
        void handleSelectAction("select.invert");
        return;
      }
      if (mod && matchLetterShortcut(e, "j")) {
        e.preventDefault();
        if (activeLayer) void handleLayerViaCopy(e.shiftKey);
        return;
      }
      if (mod && e.altKey && !e.shiftKey && matchLetterShortcut(e, "g")) {
        e.preventDefault();
        if (activeLayer) {
          void handleToggleClipping(activeLayer.id, !activeLayer.clipped);
        }
        return;
      }
      if (mod && !e.altKey && e.key === "/") {
        e.preventDefault();
        if (doc) {
          setInlineAiScope(
            doc.selection && !doc.selection.empty ? "selection" : "canvas"
          );
          setInlineAiOpen((v) => !v);
        }
        return;
      }
      if (mod && !e.altKey && matchLetterShortcut(e, "g")) {
        e.preventDefault();
        if (e.shiftKey) {
          if (activeLayer?.kind === "group") {
            void handleUngroupLayer(activeLayer.id);
          } else if (doc) {
            setInlineAiScope(
              doc.selection && !doc.selection.empty ? "selection" : "canvas"
            );
            setInlineAiOpen((v) => !v);
          }
        } else {
          void handleGroupSelected();
        }
        return;
      }
      if (mod && e.altKey && matchLetterShortcut(e, "v") && !isEditableField(e.target)) {
        e.preventDefault();
        void handleNewFromClipboard();
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        if (maskEditor) {
          e.preventDefault();
          setBanner({ severity: "info", message: "Paint black to remove areas from the mask. Press Q to return to the artwork." });
          return;
        }
        const inLayerTree =
          e.target instanceof HTMLElement && e.target.closest(".layer-tree") !== null;
        const hasActiveSelection = Boolean(doc?.selection && !doc.selection.empty);
        const hasFillModifier = e.shiftKey || e.altKey || mod;
        // Fill shortcuts (⌥⌫ / ⌘⌫ / ⇧⌫) and Clear Selected Pixels ALWAYS win even if layer tree had focus!
        if (doc && activeLayer && (!inLayerTree || hasActiveSelection || hasFillModifier)) {
          if (e.shiftKey && !mod && !e.altKey) {
            e.preventDefault();
            void handleContentAwareFill();
            return;
          }
          if (e.altKey && !mod) {
            e.preventDefault();
            void handleFillLayer(brushColor);
            return;
          }
          if (mod && !e.altKey) {
            e.preventDefault();
            void handleFillLayer(secondaryColor);
            return;
          }
          if (!mod && !e.altKey && hasActiveSelection) {
            e.preventDefault();
            void handleClearSelectedPixels();
            return;
          }
        }
      }

      if (e.key === "Alt" && !e.repeat) {
        setAltHeld(true);
        controllerRef.current?.setAltMeasureHeld(true);
        if (spaceHeldRef.current && (e.metaKey || e.ctrlKey)) {
          tempZoomUsedRef.current = true;
          controllerRef.current?.setTempZoomMode("out");
        }
      }
      if (e.key === "Shift" && !e.repeat) {
        setShiftHeld(true);
        controllerRef.current?.setShiftHeld(true);
      }
      if ((e.key === "Meta" || e.key === "Control") && spaceHeldRef.current) {
        tempZoomUsedRef.current = true;
        controllerRef.current?.setTempZoomMode(e.altKey ? "out" : "in");
      }
      // Spacebar Pan works reliably even after clicking dock/topbar buttons!
      // Only genuine keyboard-focused interactive controls inside popovers/trees bypass it.
      if (e.code === "Space" && doc) {
        const targetEl = e.target as HTMLElement | null;
        const allowButtonActivate =
          targetEl instanceof HTMLButtonElement &&
          targetEl.matches(":focus-visible") &&
          !targetEl.closest(".floating-tool-island, .floating-top-chrome");
        if (!allowButtonActivate) {
          e.preventDefault();
          if (!e.repeat) {
            spaceHeldRef.current = true;
            if (e.metaKey || e.ctrlKey) {
              tempZoomUsedRef.current = true;
              controllerRef.current?.setTempZoomMode(e.altKey ? "out" : "in");
            } else {
              controllerRef.current?.setSpaceHeld(true);
            }
          }
          return;
        }
      }

      if (mod && matchLetterShortcut(e, "z")) {
        e.preventDefault();
        if (e.shiftKey) void handleRedo();
        else void handleUndo();
        return;
      }
      if (mod && !e.altKey && isZoomInShortcut(e)) {
        e.preventDefault();
        controllerRef.current?.stepZoom(1);
        return;
      }
      if (mod && !e.altKey && isZoomOutShortcut(e)) {
        e.preventDefault();
        controllerRef.current?.stepZoom(-1);
        return;
      }
      if (mod && e.key === "0") {
        e.preventDefault();
        controllerRef.current?.fitToViewport();
        return;
      }
      if (mod && e.key === "1") {
        e.preventDefault();
        controllerRef.current?.setActualPixels();
        return;
      }

      // Never hijack Arrow keys when user is adjusting an <input type="range"> slider!
      if (isRangeInput(e.target)) return;

      const inTree =
        e.target instanceof HTMLElement && e.target.closest(".layer-tree") !== null;
      const isArrow = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key);
      if (!inTree && !mod && !e.altKey && isArrow) {
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        const isSelTool =
          tool === "rect-select" ||
          tool === "ellipse-select" ||
          tool === "lasso" ||
          tool === "poly-lasso" ||
          tool === "wand" || (isGuidedTool(tool) && !isRetouchTool(tool));
        const enqueueNudge = (kind: "layer" | "selection") => {
          const curSnap = stateRef.current.doc;
          if (!curSnap) return;
          const pinnedLayerIds =
            kind === "layer"
              ? (stateRef.current.selectedIds.length > 1
                  ? stateRef.current.selectedIds.filter((id) => {
                      const l = findLayerById(curSnap.layers, id);
                      return l && l.kind !== "group";
                    })
                  : stateRef.current.activeTarget?.layerId
                  ? [stateRef.current.activeTarget.layerId]
                  : [])
              : [];
          const q = nudgeQueueRef.current;
          const tail = q.items[q.items.length - 1];
          if (
            tail &&
            tail.docId === curSnap.document &&
            tail.incarnation === curSnap.incarnation &&
            tail.kind === kind &&
            tail.layerIds.join(",") === pinnedLayerIds.join(",")
          ) {
            tail.dx += dx;
            tail.dy += dy;
          } else {
            q.items.push({
              docId: curSnap.document,
              incarnation: curSnap.incarnation,
              session: curSnap.session,
              kind,
              layerIds: pinnedLayerIds,
              dx,
              dy,
            });
          }
          if (q.inFlight) return;
          q.inFlight = true;
          void (async () => {
            try {
              while (q.items.length > 0) {
                const item = q.items.shift()!;
                if (item.dx === 0 && item.dy === 0) continue;
                if (activeDocIdRef.current !== item.docId) {
                  q.items = [];
                  break;
                }
                if (item.kind === "selection") {
                  await handleMoveSelectionContent(item.dx, item.dy, true, false);
                } else {
                  await stateRef.current.translateActiveLayer(item.dx, item.dy, undefined, {
                    docId: item.docId,
                    incarnation: item.incarnation,
                    session: item.session,
                    layerIds: item.layerIds,
                  });
                }
              }
            } finally {
              q.inFlight = false;
            }
          })();
        };
        if (isSelTool && doc?.selection && !doc.selection.empty) {
          e.preventDefault();
          enqueueNudge("selection");
          return;
        }
        if (tool === "move" && activeLayer) {
          e.preventDefault();
          enqueueNudge("layer");
          return;
        }
      }

      // Single-key tool & brush shortcuts: ignore while actively dragging/painting!
      // Uses matchLetterShortcut + e.code bracket fallbacks so Cyrillic/Greek/Hebrew/Arabic & ISO keyboards work!
      if (!mod && !e.altKey && !controllerRef.current?.isGestureActive()) {
        if (matchLetterShortcut(e, "v")) setTool("move");
        else if (matchLetterShortcut(e, "u")) setTool("shape");
        else if (matchLetterShortcut(e, "m")) {
          setTool((cur) => (cur === "rect-select" ? "ellipse-select" : "rect-select"));
        } else if (matchLetterShortcut(e, "l")) {
          setTool((cur) => cur === "lasso" ? "poly-lasso" : cur === "poly-lasso" ? "magnetic-lasso" : "lasso");
        } else if (matchLetterShortcut(e, "g")) {
          setTool((cur) => (cur === "bucket" ? "gradient" : "bucket"));
        } else if (matchLetterShortcut(e, "w")) {
          setTool(cur => !e.shiftKey ? "wand" : cur === "quick-select" ? "object-select" : cur === "object-select" ? "wand" : "quick-select");
        }
        else if (e.key === "\\" || e.code === "Backslash") handleToggleSplitCompare();
        else if (matchLetterShortcut(e, "c")) setTool("crop");
        else if (matchLetterShortcut(e, "b")) setTool("brush");
        else if (matchLetterShortcut(e, "e")) setTool("eraser");
        else if (matchLetterShortcut(e, "p")) setTool("pencil");
        else if (matchLetterShortcut(e, "s")) setTool("clone");
        else if (matchLetterShortcut(e, "y")) runWorkflowCommand("tool.historyBrush");
        else if (matchLetterShortcut(e, "j")) {
          if (e.shiftKey) setClippingOverlay((v) => !v);
          else setTool("heal");
        } else if (matchLetterShortcut(e, "o")) {
          setTool((cur) => (cur === "dodge" ? "burn" : "dodge"));
        } else if (matchLetterShortcut(e, "r")) (setMixerFlow(0),setTool("smudge"));
        else if (matchLetterShortcut(e, "n")) setTool("pen");
        else if (matchLetterShortcut(e, "i")) setTool("eyedropper");
        else if (matchLetterShortcut(e, "t")) setTool("text");
        else if (matchLetterShortcut(e, "h")) setTool("hand");
        else if (matchLetterShortcut(e, "z")) setTool("zoom");
        else if (matchLetterShortcut(e, "q") && doc && !e.shiftKey) {
          e.preventDefault();
          if (!e.repeat) runWorkflowCommand("select.quickMask");
        } else if (matchLetterShortcut(e, "q") && doc && e.shiftKey) {
          const curPt = lastCursorClientRef.current;
          setRadialPalettePos((prev) =>
            prev
              ? null
              : {
                  x: curPt.x || window.innerWidth * 0.5,
                  y: curPt.y || window.innerHeight * 0.48,
                }
          );
        } else if (matchLetterShortcut(e, "x") && maskEditor) {
          if (!e.repeat) setMaskEditor({ ...maskEditor, white: !maskEditor.white });
        } else if (matchLetterShortcut(e, "x")) swapColors();
        else if (matchLetterShortcut(e, "d")) resetColorsBW();
        else if ((tool === "history-brush" || tool === "quick-select" || tool === "refine-edge") && (e.key === "[" || e.key === "]")) {
          setEdgeSize(s => Math.min(1000, Math.max(1, s + (e.key === "]" ? 1 : -1) * Math.max(1, Math.round(s / 8)))));
        }
        else if (e.key === "[" || (!e.shiftKey && e.code === "BracketLeft")) {
          setBrushSize((s) => {
            const step = s <= 10 ? 1 : s <= 30 ? 2 : s <= 100 ? 5 : Math.max(10, Math.round(s * 0.12));
            return Math.max(1, s - step);
          });
        } else if (e.key === "]" || (!e.shiftKey && e.code === "BracketRight")) {
          setBrushSize((s) => {
            const step = s < 10 ? 1 : s < 30 ? 2 : s < 100 ? 5 : Math.max(10, Math.round(s * 0.12));
            return Math.min(1000, s + step);
          });
        } else if (e.key === "{" || (e.shiftKey && e.code === "BracketLeft")) {
          setBrushHardness((h) => {
            const next = Math.max(0.0, Number((h - 0.1).toFixed(2)));
            controllerRef.current?.setBrushHardness(next, true);
            return next;
          });
        } else if (e.key === "}" || (e.shiftKey && e.code === "BracketRight")) {
          setBrushHardness((h) => {
            const next = Math.min(1.0, Number((h + 0.1).toFixed(2)));
            controllerRef.current?.setBrushHardness(next, true);
            return next;
          });
        } else if (/^[0-9]$/.test(e.key) && !e.shiftKey && !inTree) {
          // Photoshop 2-digit opacity typing buffer (e.g., "4"+"5" -> 45%, "0"+"0" -> 0%, single "0" -> 100%)
          const now = Date.now();
          const prev = opacityDigitBufRef.current;
          let pct: number;
          if (prev && now - prev.ts <= 550) {
            const twoDigit = Number(prev.digit + e.key);
            opacityDigitBufRef.current = null;
            pct = twoDigit / 100;
          } else {
            opacityDigitBufRef.current = { digit: e.key, ts: now };
            pct = e.key === "0" ? 1.0 : Number(e.key) / 10;
          }
          const isPaint =
            tool === "brush" ||
            tool === "eraser" ||
            tool === "pencil" ||
            tool === "clone" ||
            tool === "heal" ||
            tool === "dodge" ||
            tool === "burn" ||
            tool === "smudge";
          if (isPaint) {
            const clamped = Math.max(0.05, Math.min(1.0, pct));
            setBrushOpacity(clamped);
            announce(`Brush opacity ${Math.round(clamped * 100)}%`);
          } else if (activeLayer) {
            void handleQuickLayerOpacity(activeLayer, pct);
          }
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        spaceHeldRef.current = false;
        tempZoomUsedRef.current = false;
        controllerRef.current?.setSpaceHeld(false);
        controllerRef.current?.setTempZoomMode(null);
      }
      if (e.key === "Meta" || e.key === "Control") {
        controllerRef.current?.setTempZoomMode(null);
        // On macOS WKWebView, releasing Space while Cmd is held swallows Space's keyup event!
        // Clear spaceHeld when leaving a Space+Cmd temp-zoom chord so Hand never gets stuck.
        if (tempZoomUsedRef.current) {
          tempZoomUsedRef.current = false;
          spaceHeldRef.current = false;
          controllerRef.current?.setSpaceHeld(false);
        } else if (spaceHeldRef.current) {
          controllerRef.current?.setSpaceHeld(true);
        }
      }
      if (e.key === "Alt") {
        setAltHeld(false);
        controllerRef.current?.setAltMeasureHeld(false);
        if (spaceHeldRef.current && (e.metaKey || e.ctrlKey)) {
          controllerRef.current?.setTempZoomMode("in");
        }
      }
      if (e.key === "Shift") {
        setShiftHeld(false);
        controllerRef.current?.setShiftHeld(false);
      }
    };

    const clearHeldModifiers = () => {
      spaceHeldRef.current = false;
      tempZoomUsedRef.current = false;
      setAltHeld(false);
      setShiftHeld(false);
      controllerRef.current?.setSpaceHeld(false);
      controllerRef.current?.setTempZoomMode(null);
      controllerRef.current?.setAltMeasureHeld(false);
      controllerRef.current?.setShiftHeld(false);
    };

    const onVisibilityChange = () => {
      if (document.hidden) clearHeldModifiers();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", clearHeldModifiers);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", clearHeldModifiers);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [
    aboutOpen,
    activeLayer,
    activeTarget,
    adjMenuOpen,
    announce,
    blurPreview,
    brushColor,
    cancelOpacityGesture,
    canvasSizeOpen,
    closeAllPopovers,
    colorPickerOpen,
    compatOpen,
    contextMenu,
    cropRect,
    doc,
    draftPathPoints,
    exportOpen,
    handleAbortBlurPreview,
    handleApplyInstantEffect,
    handleBrowseOpen,
    handleCancelCrop,
    handleClearLayerSelection,
    handleClearSelectedPixels,
    handleCommitBlurPreview,
    handleCommitCrop,
    handleCommitPath,
    handleContentAwareFill,
    handleCopyPixels,
    handleCreateLayer,
    handleDuplicateLayer,
    handleFillLayer,
    handleGroupSelected,
    handleLayerViaCopy,
    handleMergeSelected,
    handleMergeVisible,
    handleMoveSelectionContent,
    handleNewFromClipboard,
    handlePastePixels,
    handlePrintDocument,
    handleQuickLayerOpacity,
    handleRedo,
    handleRequestCloseDoc,
    handleSaveCopy,
    handleStampVisible,
    handleStartEffectPreview,
    handleToggleVoiceStudio,
    handleUngroupLayer,
    histogramOpen,
    layerContextMenu,
    manualOpen,
    mcpOpen,
    handleSaveProject,
    handleSelectAction,
    handleToggleClipping,
    handleToggleSplitCompare,
    handleUndo,
    inlineTextEditId,
    keyboardHelpOpen,
    newDocOpen,
    paletteOpen,
    radialPalettePos,
    maskEditor,
    setMaskEditor,
    runWorkflowCommand,
    resetColorsBW,
    secondaryColor,
    splitCompareActive,
    swapColors,
    switchActiveTab,
    tool,
    translateActiveLayer,
    workspaceMenuOpen,
  ]);

  // Keep canvas selection boolean mode and zoom mode synchronized
  useEffect(() => {
    controllerRef.current?.setSelectionMode(selectionMode);
  }, [selectionMode]);

  useEffect(() => {
    controllerRef.current?.setZoomMode(zoomMode);
  }, [zoomMode]);

  // Keep canvas pixel rulers synchronized
  useEffect(() => {
    controllerRef.current?.setShowRulers(showRulers);
  }, [showRulers]);

  // Keep GPU shadow/highlight clipping warnings, HDR Display EV & CMYK gamut warning synchronized
  useEffect(() => {
    controllerRef.current?.setShowClippingOverlay(clippingOverlay);
  }, [clippingOverlay]);

  useEffect(() => {
    controllerRef.current?.setHdrExposureEv(hdrExposureEv);
  }, [hdrExposureEv]);

  useEffect(() => {
    controllerRef.current?.setGamutWarning(gamutWarning);
  }, [gamutWarning]);

  // Keep optional non-Move layer boundary overlay synchronized (Move keeps its solid box + handles)
  useEffect(() => {
    controllerRef.current?.setShowLayerBoundary(prefs.showLayerBoundary);
  }, [prefs.showLayerBoundary]);

  // Detect platform capabilities & handle OS "Open With -> NeuralChroma" / startup CLI paths
  useEffect(() => {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) return;
    void getPlatformCapabilities()
      .then((c) => setPlatformCaps(c))
      .catch(() => {});
    void getStartupOpenPaths()
      .then(openPaths)
      .catch(() => {});
    let unlistenOpen: (() => void) | null = null;
    void listen<string[]>("open-file-paths", (event) => {
      void openPaths(event.payload ?? []);
    }).then((fn) => {
      unlistenOpen = fn;
    });
    return () => {
      unlistenOpen?.();
    };
  }, [openPaths]);

  // Keep GPU Viewport Rotation & Mirror View synchronized
  useEffect(() => {
    controllerRef.current?.setViewTransform(viewRotationDeg, viewMirroredX);
  }, [viewRotationDeg, viewMirroredX]);

  // Keep Krita Painting Engine (Stabilizer, Pressure Curve, Symmetry, Wrap-Around) synchronized
  useEffect(() => {
    controllerRef.current?.setPaintingEngine({
      stabilizer,
      pressureCurve,
      symmetryMode,
      wrapAroundMode,
    });
  }, [stabilizer, pressureCurve, symmetryMode, wrapAroundMode]);

  // Keep Multi-Artboards synchronized on Canvas
  useEffect(() => {
    controllerRef.current?.setArtboards(activeArtboards);
  }, [activeArtboards]);

  useEffect(() => {
    if (!blurPreview) {
      controllerRef.current?.setDirectHandle(null);
    }
  }, [blurPreview]);

  // Keep live Histogram HUD refreshed on document edits
  useEffect(() => {
    if (histogramOpen && doc) {
      void handleRefreshHistogram();
    }
  }, [histogramOpen, doc?.document, doc?.revision, handleRefreshHistogram]);

  // Keep canvas controller crop aspect synchronized
  useEffect(() => {
    const ratio =
      cropAspect === "1:1"
        ? 1
        : cropAspect === "4:3"
        ? 4 / 3
        : cropAspect === "16:9"
        ? 16 / 9
        : null;
    controllerRef.current?.setCropAspect(ratio);
  }, [cropAspect]);

  // Native macOS Menu Bar bridge & Finder Drag-and-Drop opener
  useEffect(() => {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) return;

    let disposed = false;
    let unlistenMenu: (() => void) | null = null;
    let unlistenDrop: (() => void) | null = null;

    void listen<string>("menu-action", (event) => {
      if (disposed) return;
      const id = event.payload;
      // Native menu accelerators can consume the key before WebKit dispatches
      // keydown. Keep text selections (including those in dialogs) in WebKit.
      if ((id === "edit.copy" || id === "edit.cut") &&
          (isEditableField(document.activeElement) || window.getSelection?.()?.isCollapsed === false)) {
        void clipboardTextAction(id === "edit.cut").catch((error) =>
          setBanner({ severity: "error", message: String(error) }));
        return;
      }
      // Block menu actions behind open modal dialogs so dialogs never stack or mutate underneath
      const modalOpen = Boolean(document.querySelector("dialog[open]"));
      if (modalOpen) {
        if (id === "edit.palette" && paletteOpen) {
          setPaletteOpen(false);
        }
        return;
      }
      if (runWorkflowCommand(id)) return;
      if (id === "file.new") setDialogs({ newDocOpen: true });
      else if (id === "file.newFromClipboard") void handleNewFromClipboard();
      else if (id === "file.photoMerge") setDialogs({ photoMergeOpen: true });
      else if (id === "file.tether") setDialogs({ tetherOpen: true });
      else if (id === "file.animation" && doc) setDialogs({ animationOpen: true });
      else if (id === "file.open") void handleBrowseOpen();
      else if (id === "file.placeLinked") void handlePlaceLinked();
      else if (id === "file.adobeAssets") setDialogs({ adobeAssetsOpen: true });
      else if (id === "file.save") void handleSaveProject();
      else if (id === "file.saveCopy") void handleSaveCopy();
      else if (id === "file.export") {
        if (doc) setDialogs({ exportOpen: true });
      } else if (id === "file.recipes") {
        if (doc) setDialogs({ recipesOpen: true });
      } else if (id === "file.batch") setDialogs({ automationOpen: true });
      else if (id === "file.aiBatch") setDialogs({ aiBatchOpen: true });
      else if (id === "file.artboards" && doc) setDialogs({ artboardsOpen: true });
      else if (id === "file.captureWindows") void handleCaptureLayeredWindows();
      else if (id === "file.print") void handlePrintDocument();
      else if (id === "file.close") {
        if (doc) handleRequestCloseDoc(doc.document);
      } else if (id === "edit.undo") void handleUndo();
      else if (id === "edit.redo") void handleRedo();
      else if (id === "edit.copy" || id === "edit.cut") void handleCopyPixels(false, id === "edit.cut");
      else if (id === "edit.copyMerged") void handleCopyPixels(true, false);
      else if (id === "edit.clearPixels") void handleClearSelectedPixels();
      else if (id === "edit.contentAwareFill") void handleContentAwareFill();
      else if (id === "edit.fillFg") void handleFillLayer(brushColor);
      else if (id === "edit.fillBg") void handleFillLayer(secondaryColor);
      else if (id === "edit.freeTransform") setTool("move");
      else if (id === "edit.palette") setPaletteOpen((v) => !v);
      else if (id === "image.modeRgb") void handleConvertMode("rgb");
      else if (id === "image.modeCmyk") void handleConvertMode("cmyk-proof");
      else if (id === "image.modeGray") void handleConvertMode("grayscale");
      else if (id === "image.modeIndexed") void handleConvertMode("indexed");
      else if (id === "image.prec8") void handleConvertPrecision("u8");
      else if (id === "image.prec16") void handleConvertPrecision("u16");
      else if (id === "image.precF16") void handleConvertPrecision("f16");
      else if (id === "image.prec32") void handleConvertPrecision("f32");
      else if (id === "image.colorProfile") {
        if (doc) setDialogs({ colorProfileOpen: true });
      } else if (id === "image.imageSize") {
        if (doc) setDialogs({ imageSizeOpen: true });
      } else if (id === "image.canvasSize") {
        if (doc) setDialogs({ canvasSizeOpen: true });
      } else if (id === "image.cropTool") setTool("crop");
      else if (id === "image.rotateCW") void handleRotateImage90("cw");
      else if (id === "image.rotateCCW") void handleRotateImage90("ccw");
      else if (id === "image.rotate180") void handleRotateImage90("180");
      else if (id === "image.flipH") void handleFlipImage("horizontal");
      else if (id === "image.flipV") void handleFlipImage("vertical");
      else if (id === "image.alignCenter") void handleAlignCenter();
      else if (id === "layer.new") void handleCreateLayer("layer");
      else if (id === "layer.group") void handleGroupSelected();
      else if (id === "layer.ungroup" && activeLayer?.kind === "group") void handleUngroupLayer(activeLayer.id);
      else if (id === "layer.duplicate" && activeLayer) void handleLayerViaCopy(false);
      else if (id === "layer.viaCut" && activeLayer) void handleLayerViaCopy(true);
      else if (id === "layer.mergeDown") void handleMergeSelected();
      else if (id === "layer.mergeVisible") void handleMergeVisible();
      else if (id === "layer.stampVisible") void handleStampVisible();
      else if (id === "layer.flatten") void handleFlattenImage();
      else if (id === "layer.rasterize" && activeLayer) void handleRasterizeLayer(activeLayer.id);
      else if (id === "layer.flipH" && activeLayer) void handleFlipLayer(activeLayer.id, "horizontal");
      else if (id === "layer.flipV" && activeLayer) void handleFlipLayer(activeLayer.id, "vertical");
      else if (id === "layer.rotateCW" && activeLayer) void handleRotateLayer90(activeLayer.id, "cw");
      else if (id === "layer.rotateCCW" && activeLayer) void handleRotateLayer90(activeLayer.id, "ccw");
      else if (id === "layer.expandToCanvas" && activeLayer) void handleExpandLayerToCanvas(activeLayer.id);
      else if (id === "layer.addMask") void handleAddMask("white");
      else if (id === "layer.applyMask" && activeLayer) void handleApplyMask(activeLayer.id);
      else if (id === "layer.invertMask" && activeLayer) void handleInvertMask(activeLayer.id);
      else if (id === "layer.addAlpha" && activeLayer) void handleAddAlphaChannel(activeLayer.id);
      else if (id === "layer.delete" && activeLayer) void handleDeleteLayer(activeLayer.id);
      else if (id === "select.all") void handleSelectAction("select.all");
      else if (id === "select.clear") void handleSelectAction("select.clear");
      else if (id === "select.invert") void handleSelectAction("select.invert");
      else if (id === "select.fromAlpha" && activeLayer) void handleSelectLayerAlpha(activeLayer.id, "replace");
      else if (id === "select.liftToLayer") void handleMoveSelectionContent(0, 0, false, true);
      else if (id === "select.outline") void handleStrokeSelection();
      else if (id === "select.maskBackground") void handleMaskBackground();
      else if (id === "effect.inlineAi" && doc) {
        setInlineAiScope(doc.selection && !doc.selection.empty ? "selection" : "canvas");
        setInlineAiOpen(true);
      } else if (id === "effect.blur" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:gaussian-blur", "Gaussian Blur", { stdDevX: 4.5, stdDevY: 4.5 });
      } else if (id === "effect.dropshadow" && activeLayer) {
        void handleAddDropShadow();
      } else if (id === "effect.exposure" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:exposure", "Exposure", { exposure: 0.4, blackLevel: 0 });
      } else if (id === "effect.levels" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gimp:levels", "Levels", { inLow: 0, inHigh: 1, outLow: 0, outHigh: 1 });
      } else if (id === "effect.unsharp" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:unsharp-mask", "Sharpen", { stdDev: 3.0, scale: 0.8, threshold: 0 });
      } else if (id === "effect.curves" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gimp:curves", "Curves", { channel: "value", points: [[0, 0], [0.5, 0.58], [1, 1]] });
      } else if (id === "effect.hueSat" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:hue-chroma", "Hue & Saturation", { hue: 0, chroma: 18, lightness: 0 });
      } else if (id === "effect.brightness" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:brightness-contrast", "Brightness & Contrast", { brightness: 0.1, contrast: 1.15 });
      } else if (id === "effect.invert" && activeLayer) {
        void handleApplyInstantEffect(activeLayer.id, "gegl:invert-gamma", "Invert Colors", {});
      } else if (id === "effect.desaturate" && activeLayer) {
        void handleApplyInstantEffect(activeLayer.id, "gegl:saturation", "Desaturate", { scale: 0 });
      } else if (id === "effect.bw" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:mono-mixer", "Black & White", { red: 0.35, green: 0.5, blue: 0.15 });
      } else if (id === "effect.motionBlur" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:motion-blur-linear", "Motion Blur", { length: 16, angle: 0 });
      } else if (id === "effect.highPass" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:high-pass", "High Pass", { stdDev: 4, contrast: 1.2 });
      } else if (id === "effect.grain" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:noise-rgb", "Film Grain", { red: 0.08, green: 0.08, blue: 0.08, alpha: 0 });
      } else if (id === "effect.denoise" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:median-blur", "Denoise", { radius: 2, percentile: 50 });
      } else if (id === "effect.pixelate" && activeLayer) {
        void handleStartEffectPreview(activeLayer.id, "gegl:pixelize", "Pixelate", { sizeX: 12, sizeY: 12 });
      } else if (id === "effect.assist") setDialogs({ assistOpen: true });
      else if (id === "effect.mcp") {
        setMcpInitialTarget(null);
        setDialogs({ mcpOpen: true });
      }
      else if (id === "view.fit") controllerRef.current?.fitToViewport();
      else if (id === "view.actual") controllerRef.current?.setActualPixels();
      else if (id === "view.rulers") setShowRulers((v) => !v);
      else if (id === "view.histogram") {
        setHistogramOpen((v) => {
          if (!v) void handleRefreshHistogram();
          return !v;
        });
      } else if (id === "view.clipping") setClippingOverlay((v) => !v);
      else if (id === "view.gamutWarn") setGamutWarning((v) => !v);
      else if (id === "view.layerBoundary") toggleLayerBoundary();
      else if (id === "view.hdrHud") {
        setHdrHudDismissed(false);
        setHdrHudOpen((v) => !v);
      }
      else if (id === "view.splitCompare") handleToggleSplitCompare();
      else if (id === "view.rotateCW") setViewRotationDeg((d) => d + 15);
      else if (id === "view.rotateCCW") setViewRotationDeg((d) => d - 15);
      else if (id === "view.resetRotation") {
        setViewRotationDeg(0);
        setViewMirroredX(false);
      } else if (id === "view.mirror") setViewMirroredX((m) => !m);
      else if (id === "view.wrapAround") setWrapAroundMode((w) => !w);
      else if (id === "paint.brushLibrary") openBrushLibrary();
      else if (id === "paint.importAbr") void importBrushPack();
      else if (id === "paint.radialPalette") {
        setRadialPalettePos({ x: window.innerWidth * 0.5, y: window.innerHeight * 0.48 });
      } else if (id === "paint.symmetryOff") setSymmetryMode("off");
      else if (id === "paint.symmetryVertical") setSymmetryMode("vertical");
      else if (id === "paint.symmetryQuad") setSymmetryMode("quad");
      else if (id === "paint.symmetryRadial8") setSymmetryMode("radial-8");
      else if (id === "effect.liquify" && activeLayer) setDialogs({ liquifyOpen: true });
      else if (id === "effect.meshWarp" && activeLayer) setDialogs({ meshWarpOpen: true });
      else if (id === "effect.depthStudio" && activeLayer) setDialogs({ depthStudioOpen: true });
      else if (id === "effect.developStudio" && activeLayer) setDialogs({ developStudioOpen: true });
      else if (id === "effect.channelsStudio" && activeLayer) setChannelsStudioOpen("channels");
      else if (id === "effect.portraitRetouch" && activeLayer) setDialogs({ portraitRetouchOpen: true });
      else if (id === "effect.ocrText" && activeLayer) void handleOcrDerasterizeText();
      else if (id === "effect.explodeLayers" && activeLayer) void handleExplodeToLayers();
      else if (id === "effect.proceduralStudio" && doc) setProceduralStudioOpen("mesh");
      else if (id === "effect.textWarp" && doc) setDialogs({ textWarpOpen: true });
      else if (id === "effect.relight3d" && activeLayer) setDialogs({ relightOpen: true });
      else if (id === "effect.nodeGraph" && activeLayer) setDialogs({ nodeGraphOpen: true });
      else if (id === "effect.vectorPathfinder" && doc) setDialogs({ vectorPathfinderOpen: true });
      else if (id === "effect.smartMockup" && doc) setDialogs({ smartMockupOpen: true });
      else if (id === "effect.brandKit") setDialogs({ brandKitOpen: true });
      else if (id === "effect.creativeFx" && activeLayer) setDialogs({ creativeFxOpen: true });
      else if (id === "effect.autoPolish" && doc) setDialogs({ autoPolishOpen: true });
      else if (id === "effect.copilot" && doc) setDialogs({ copilotOpen: true });
      else if (id === "effect.agentHub") {
        setAgentHubTab("mcp");
        setDialogs({ agentHubOpen: true });
      } else if (id === "effect.provenance") {
        setAgentHubTab("provenance");
        setDialogs({ agentHubOpen: true });
      } else if (id === "effect.variants" && doc) setDialogs({ variantSheetOpen: true });
      else if (id === "effect.voiceStudio") handleToggleVoiceStudio();
      else if (id === "view.agentMode") setAgentMode((v) => !v);
      else if (id === "effect.liveSketch" && activeLayer) {
        setLiveSketch((prev) =>
          prev?.enabled
            ? null
            : {
                enabled: true,
                layerId: activeLayer.id,
                prompt: "cinematic studio illustration, detailed lighting",
                autoRefresh: true,
              }
        );
      }
      else if (id === "layer.clippingMask" && activeLayer) void handleToggleClipping(activeLayer.id, !activeLayer.clipped);
      else if (id === "layer.styles" && activeLayer) setLayerStylesTargetId(activeLayer.id);
      else if (id === "effect.lut") setLutRangeOpen("lut");
      else if (id === "effect.freqSep") void handleFrequencySeparation();
      else if (id === "select.rangeMask") setLutRangeOpen("range");
      else if (id === "select.subject") void handleLocalVision("lift-subject", { invertMask: false });
      else if (id === "select.sky") void handleLocalVision("select-sky");
      else if (id === "select.refineEdge") setDialogs({ selectMaskOpen: true });
      else if (id === "effect.autoEnhance") void handleLocalVision("auto-enhance");
      else if (id === "effect.superRes") setColorStudioOpen("enhance");
      else if (id === "effect.colorWheels") setColorStudioOpen("wheels");
      else if (id === "effect.visualPresets") setColorStudioOpen("presets");
      else if (id === "view.clearGuides") {
        controllerRef.current?.clearGuides();
        announce("Cleared all canvas guides");
      }
      else if (id === "view.resetWorkspace") handleResetWorkspace();
      else if (id === "view.toggleDensity") {
        updatePrefs((p) => ({
          ...p,
          density: p.density === "compact" ? "comfortable" : "compact",
        }));
      } else if (id === "view.focus") setFocusMode((v) => !v);
      else if (id === "view.backdrop") {
        setBackdrop((b) =>
          b === "checker" ? "white" : b === "white" ? "black" : b === "black" ? "garment" : "checker"
        );
      } else if (id === "view.theme") {
        updatePrefs((p) => ({
          ...p,
          theme: p.theme === "dark" ? "light" : p.theme === "light" ? "system" : "dark",
        }));
      } else if (id === "view.locale") {
        updatePrefs((p) => {
          const order: Array<"system" | "en" | "es" | "de"> = ["system", "en", "es", "de"];
          const idx = order.indexOf(p.locale ?? "system");
          return { ...p, locale: order[(idx + 1) % order.length] };
        });
      } else if (id === "view.metrics") setShowTelemetry((v) => !v);
      else if (id === "help.manual") setManualOpen(true);
      else if (id === "help.reportBug") openBugReport();
      else if (id === "help.checkUpdates") workday ? setDialogs({ aboutOpen: true }) : void handleCheckForUpdates(true);
      else if (id === "help.about") setDialogs({ aboutOpen: true });
      else if (id === "help.shortcuts") setKeyboardHelpOpen(true);
      else if (id === "help.diagnostics") setDialogs({ diagnosticsOpen: true });
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlistenMenu = fn;
      }
    });

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (disposed) return;
        if (event.payload.type === "over" || event.payload.type === "enter") {
          setDragHover(true);
        } else if (event.payload.type === "leave") {
          setDragHover(false);
        } else if (event.payload.type === "drop") {
          setDragHover(false);
          const supported = event.payload.paths.filter((p) =>
            /\.(xcf|psd|psb|hdr|exr|heic|heif|avif|png|jpe?g|webp|tiff?|gif|bmp|svg|pdf|dng|cr2|cr3|nef|arw|orf|raf)$/i.test(p)
          );
          if (supported.length === 0) return;
          const allProjects = supported.every((p) => /\.(xcf|psd|psb)$/i.test(p));
          if (!doc || allProjects) {
            void openPaths(supported);
          } else {
            setPendingDropPaths(supported);
          }
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenDrop = fn;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlistenMenu?.();
      unlistenDrop?.();
    };
  }, [
    workday,
    handleCheckForUpdates,
    aboutOpen,
    activeLayer,
    announce,
    brushColor,
    doc,
    handleAddAlphaChannel,
    handleAddMask,
    handleAlignCenter,
    handleApplyInstantEffect,
    handleApplyMask,
    handleBrowseOpen,
    handleClearSelectedPixels,
    handleCloseDoc,
    handleConvertMode,
    handleConvertPrecision,
    handleCopyPixels,
    handleCreateLayer,
    handleDeleteLayer,
    handleDuplicateLayer,
    handleFillLayer,
    handleFlattenImage,
    handleFlipImage,
    handleFlipLayer,
    handleGroupSelected,
    handleInvertMask,
    handleLayerViaCopy,
    handleMaskBackground,
    handleMergeSelected,
    handleMergeVisible,
    handlePlaceLinked,
    handlePrintDocument,
    handleRasterizeLayer,
    handleRedo,
    handleRotateImage90,
    handleRotateLayer90,
    handleSaveCopy,
    handleSelectLayerAlpha,
    handleStampVisible,
    handleUngroupLayer,
    mcpOpen,
    handleSaveProject,
    handleSelectAction,
    handleStartEffectPreview,
    handleUndo,
    openPaths,
    secondaryColor,
    toggleLayerBoundary,
    updatePrefs,
  ]);

  const displayedOpacity =
    opacityDraft !== null ? opacityDraft : activeLayer?.opacity ?? 1;
  const isTargetMask = activeTarget?.component === "mask";
  const isActiveLocked = activeLayer
    ? isTargetMask
      ? activeLayer.maskLockContent
      : activeLayer.lockContent
    : false;
  const targetBreadcrumb = isMultiSelect
    ? `${selectedLayers.length} layers selected (${activeLayer?.name ?? "—"} primary)`
    : activeLayer
    ? isTargetMask
      ? `${activeLayer.name} / Mask · White reveals`
      : `${activeLayer.name} / ${activeLayer.smartObject ? "Smart Object" : "Pixels"}`
    : "No target";

  const availableBlendModes = useMemo(() => {
    const allGroups = allowGroupModes(activeLayer, selectedLayers);
    return BLEND_MODES.filter((m) => !m.groupOnly || allGroups);
  }, [activeLayer, selectedLayers]);

  // Context-sensitive "Suggested Next" actions for the ⌘K Command Palette
  const suggestedPaletteIds = useMemo(() => {
    const out: string[] = [];
    if (!doc) {
      return ["file.new", "file.open", "workspace.design", "workspace.photography"];
    }
    if (doc.selection && !doc.selection.empty) {
      out.push("select.liftToLayer", "select.maskBackground", "select.outline", "select.clear");
    } else if (activeLayer?.kind === "text") {
      out.push("effect.dropshadow", "layer.alignCenter", "tool.shape");
    } else {
      if (
        activeLayer &&
        activeLayer.kind === "layer" &&
        (activeLayer.width < doc.width || activeLayer.height < doc.height)
      ) {
        out.push("layer.expandToCanvas");
      }
      if (activeLayer && activeLayer.kind === "layer" && activeLayer.hasAlpha === false) {
        out.push("layer.enableTransparency");
      }
      out.push("tool.shape", "effect.dropshadow", "file.export");
    }
    return out.slice(0, 4);
  }, [activeLayer, doc]);

  const pendingCloseTab = useMemo(
    () => (pendingCloseKey ? tabs.find((x) => checkpointKey(x.snapshot) === pendingCloseKey) ?? null : null),
    [pendingCloseKey, tabs]
  );

  const hoverToolProps = (id: ActiveTool) => ({
    onMouseDown: (e: React.MouseEvent<HTMLButtonElement>) => {
      // Prevent pointer clicks on dock buttons from stealing keyboard focus away from canvas
      // (so holding Space right after picking a tool pans instead of re-clicking the button!),
      // while preserving full Tab keyboard navigation.
      e.preventDefault();
      setHoveredTool(null);
    },
    onMouseEnter: (e: React.MouseEvent<HTMLButtonElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      setHoveredTool({ tool: id, topPx: rect.top - 8 });
    },
    onMouseLeave: () => setHoveredTool((cur) => (cur?.tool === id ? null : cur)),
  });

  const activeLayerSmaller =
    !!doc &&
    !!activeLayer &&
    activeLayer.kind === "layer" &&
    (activeLayer.width < doc.width ||
      activeLayer.height < doc.height ||
      activeLayer.offsetX !== 0 ||
      activeLayer.offsetY !== 0);

  return (
    <div className={`workbench studio-shell ${agentMode ? "agent-mode" : ""}`}>
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {politeAnnouncement}
      </div>

      {/* Full-Bleed Edge-to-Edge Studio Canvas + Floating Islands */}
      <div
        className={`workbench-body studio-stage-root ${dragHover ? "is-drag-hover" : ""} ${
          showRulers && doc ? "has-rulers" : ""
        }`}
      >
        {/* Full-bleed WebGL2 Canvas Viewport (100% of window) */}
        <main
          ref={(el) => {
            regionRefs.current[2] = el;
          }}
          tabIndex={-1}
          className="canvas-column"
          aria-label="Document workspace"
        >
          <div className="canvas-stage" ref={canvasHostRef} tabIndex={-1}>
            <canvas
              ref={glCanvasRef}
              className="gl-canvas"
              aria-label={doc ? `Canvas for ${doc.name}` : "Empty canvas"}
            />
            <canvas
              ref={overlayCanvasRef}
              className="overlay-canvas"
              aria-hidden="true"
            />

            {doc && maskEditor && (
              <div className="mask-editor-anchor"
                style={{ left: !focusMode && panelVisibility.toolDock ? 80 : 12,
                  right: !focusMode && panelVisibility.inspector ? prefs.inspectorWidth + 28 : 12 }}>
                <div className="glass-island mask-editor-bar" role="group" aria-label="Edit mask">
                  <strong>{maskEditor.channelId === "selection" ? "Quick Mask" :
                    doc.alphaChannels?.find(c => c.id === maskEditor.channelId)?.name}</strong>
                  <div className="segmented-mini" aria-label="Mask brush color">
                    {[true, false].map(white => (
                      <button type="button" key={String(white)} aria-pressed={white === maskEditor.white}
                        title={white ? "Paint white to select (X)" : "Paint black to hide (X)"}
                        onClick={() => {
                          setMaskEditor({ ...maskEditor, white });
                          if (tool !== "pencil") setTool("brush");
                        }}>
                        <span className="mask-ink" style={{ background: white ? "white" : "black" }} />
                        {white ? "Select" : "Hide"}
                      </button>
                    ))}
                  </div>
                  <button type="button" className="pill-toggle" aria-pressed={maskEditor.grayscale}
                    onClick={() => setMaskEditor({ ...maskEditor, grayscale: !maskEditor.grayscale })}>
                    Grayscale
                  </button>
                  {!maskEditor.grayscale && <label className="mask-tint">
                    <input type="range" min="0" max="100" step="5" value={Math.round(maskEditor.opacity * 100)}
                      aria-label="Red overlay opacity" onChange={e => setMaskEditor({ ...maskEditor, opacity: +e.target.value / 100 })} />
                    {Math.round(maskEditor.opacity * 100)}%
                  </label>}
                  <button type="button" className="studio-pill-btn is-accent" title="Exit mask editing (Q)"
                    onClick={() => setMaskEditor()}>Done</button>
                </div>
              </div>
            )}

            {doc &&
              inlineTextEditId &&
              (() => {
                const textLayer = findLayerById(doc.layers, inlineTextEditId);
                if (!textLayer || textLayer.kind !== "text" || !controllerRef.current) {
                  return null;
                }
                const rect = controllerRef.current.docToScreenRect({
                  x: textLayer.offsetX,
                  y: textLayer.offsetY,
                  width: textLayer.width,
                  height: textLayer.height,
                });
                return (
                  <CanvasTextEditor
                    layer={textLayer}
                    screenRect={rect}
                    zoom={viewport.zoom}
                    onCommit={(nextContent) => {
                      const wasFresh = freshTextLayerIdRef.current === textLayer.id;
                      freshTextLayerIdRef.current = null;
                      setInlineTextEditId(null);
                      if (wasFresh && !nextContent.trim()) {
                        void handleDeleteLayer(textLayer.id, true);
                        return;
                      }
                      void handleUpdateText({
                        layerId: textLayer.id,
                        content: nextContent,
                      });
                    }}
                    onCancel={() => {
                      const wasFresh = freshTextLayerIdRef.current === textLayer.id;
                      freshTextLayerIdRef.current = null;
                      setInlineTextEditId(null);
                      if (wasFresh) {
                        void handleDeleteLayer(textLayer.id, true);
                      }
                    }}
                  />
                );
              })()}

            {doc &&
              inlineAiProgress &&
              inlineAiProgress.bounds &&
              (() => {
                const screenRect = controllerRef.current
                  ? controllerRef.current.docToScreenRect(inlineAiProgress.bounds)
                  : {
                      left: 160,
                      top: 140,
                      width: 640,
                      height: 360,
                    };
                const clampedW = Math.max(24, screenRect.width);
                const clampedH = Math.max(24, screenRect.height);
                return (
                  <div
                    className="canvas-ai-shimmer-region"
                    style={{
                      left: `${screenRect.left}px`,
                      top: `${screenRect.top}px`,
                      width: `${clampedW}px`,
                      height: `${clampedH}px`,
                    }}
                    aria-hidden="true"
                  >
                    <div className="canvas-ai-shimmer-veil" />
                  </div>
                );
              })()}

            {!doc && (
              <WelcomeStudio
                locale={activeLocale}
                busy={busyCmd}
                fixtures={fixtures}
                recentFiles={prefs.recentFiles}
                recoverable={recoverable}
                onQuickCreate={(req) => void handleCreateDocument(req)}
                onOpenNewDialog={() => setDialogs({ newDocOpen: true })}
                onBrowseOpen={() => void handleBrowseOpen()}
                onOpenPath={(p) => void openAnyPath(p)}
                onOpenRecovery={(rec, alsoSource) => {
                  // D5 fix: open recovery checkpoint flagged as recoveredFromCheckpoint so Cmd+S triggers Save As to rec.sourcePath!
                  const openRec = async () => {
                    if (alsoSource && rec.sourcePath) {
                      await openAnyPath(rec.sourcePath);
                    }
                    await openAnyPath(rec.checkpointPath, { recovery: { entry: rec } });
                  };
                  void openRec();
                }}
                onDiscardRecovery={(entry) =>
                  void discardRecovery(entry.docKey, entry)
                    .then(listRecoverable)
                    .then(setRecoverable)
                    .catch((err) =>
                      setBanner({
                        severity: "warning",
                        message: `Could not discard recovery checkpoint: ${String(err)}`,
                      })
                    )
                }
                onOpenBatch={() => setDialogs({ automationOpen: true })}
                onOpenMcpStudio={() => {
                  setMcpInitialTarget(null);
                  setDialogs({ mcpOpen: true });
                }}
                mcpServerCount={mcpServers.filter((s) => s.cachedTools.length > 0).length}
                onOpenShortcuts={() => setKeyboardHelpOpen(true)}
                onOpenManual={() => setManualOpen(true)}
                onOpenAbout={() => setDialogs({ aboutOpen: true })}
                onReportBug={() => openBugReport()}
              />
            )}

            {dragHover && (
              <div className="drop-overlay" aria-hidden="true">
                <div className="drop-overlay-pill">
                  Drop XCF or image to open in NeuralChroma
                </div>
              </div>
            )}

            {/* Floating Top Header Islands (No full-width gray toolbar bar!) */}
            <header
              ref={(el) => {
                regionRefs.current[0] = el;
              }}
              tabIndex={-1}
              className="floating-top-chrome"
              aria-label="Document tabs and studio actions"
            >
              {/* Top-Left Glass Island: Brand + Document Pill Tabs */}
              <div className="glass-island island-tl">
                <button
                  type="button"
                  className="brand-lockup brand-lockup-btn"
                  title={`About NeuralChroma — The AI-Age Image Studio (v${appVersion} · GPL-3.0-or-later)`}
                  aria-label="About NeuralChroma"
                  onClick={() => setDialogs({ aboutOpen: true })}
                >
                  <img src={appIconUrl} alt="" className="brand-icon" width={22} height={22} />
                  {tabs.length === 0 && <span className="brand-mark">NeuralChroma</span>}
                </button>

                {updateResult?.updateAvailable &&
                  updateResult.latestVersion !== (prefs.skippedUpdateVersion ?? "") && (
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      style={{
                        borderRadius: 999,
                        padding: "3px 9px",
                        fontSize: 11,
                        marginRight: 4,
                        whiteSpace: "nowrap",
                      }}
                      title={`View release notes and update status for NeuralChroma v${updateResult.latestVersion}`}
                      onClick={() => setUpdateDialogOpen(true)}
                    >
                      {updateInstall.phase === "ready" ? "Update on quit" :
                        updateInstall.phase === "downloading" ? `Update ${updateInstall.percent}%` :
                        updateInstall.phase === "failed" ? "Update failed" : `✦ Update v${updateResult.latestVersion}`}
                    </button>
                  )}

                <div
                  className={`floating-tab-strip ${tabs.length === 0 ? "is-empty" : ""}`}
                  role="tablist"
                  aria-label="Open documents"
                >
                  {tabs.map((tab) => {
                    const isSelected = tab.snapshot.document === activeDocId;
                    return (
                      <div
                        key={tab.snapshot.document}
                        role="tab"
                        aria-selected={isSelected}
                        className={`doc-tab-pill ${isSelected ? "is-active" : ""}`}
                        onClick={() => switchActiveTab(tab.snapshot.document)}
                      >
                        <span className="tab-name">{tab.snapshot.name}</span>
                        {tab.smartParent && (
                          <span className="imported-pill" title="Save to update the parent document">{tab.smartParent.mask ? "Filter Mask" : "Contents"}</span>
                        )}
                        {!tab.smartParent && tab.snapshot.imported && (
                          <span
                            className="imported-pill"
                            title="Imported raster — Save Copy creates an XCF without altering the source image"
                          >
                            Imported
                          </span>
                        )}
                        {tab.snapshot.compatibility?.protectedOpen && (
                          <span
                            className="protected-pill"
                            title="Protected open — ordinary Save disabled"
                          >
                            Protected
                          </span>
                        )}
                        {tab.snapshot.dirty && (
                          <span
                            className="dirty-dot"
                            title="Unsaved changes"
                            aria-label="unsaved changes"
                          />
                        )}
                        {tab.snapshot.warnings.length > 0 && (
                          <button
                            type="button"
                            className="warn-pill"
                            title="View compatibility warnings"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              switchActiveTab(tab.snapshot.document);
                              setDialogs({ compatOpen: true });
                            }}
                          >
                            {tab.snapshot.warnings.length} warn
                          </button>
                        )}
                        <button
                          type="button"
                          className="tab-close-btn"
                          aria-label={`Close ${tab.snapshot.name}`}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            handleRequestCloseDoc(tab.snapshot.document);
                          }}
                        >
                          <X size={11} weight="bold" aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    className="icon-btn header-icon-btn"
                    aria-label="New Document"
                    title="New Document (⌘N)"
                    onClick={() => setDialogs({ newDocOpen: true })}
                  >
                    <Plus size={14} weight="bold" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Top-Right Glass Island: History, Save/Export, Search, Studio Settings */}
              <div className="glass-island island-tr">
                {doc && (
                  <>
                    <button
                      type="button"
                      className="icon-btn header-icon-btn"
                      disabled={!doc.history.canUndo}
                      aria-label={
                        doc.history.undoLabel ? `Undo ${doc.history.undoLabel}` : "Undo"
                      }
                      title={
                        doc.history.undoLabel
                          ? `Undo ${doc.history.undoLabel} (⌘Z)`
                          : "Nothing to undo"
                      }
                      onClick={() => void handleUndo()}
                    >
                      <ArrowUUpLeft size={16} weight="regular" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn header-icon-btn"
                      disabled={!doc.history.canRedo}
                      aria-label={
                        doc.history.redoLabel ? `Redo ${doc.history.redoLabel}` : "Redo"
                      }
                      title={
                        doc.history.redoLabel
                          ? `Redo ${doc.history.redoLabel} (⇧⌘Z)`
                          : "Nothing to redo"
                      }
                      onClick={() => void handleRedo()}
                    >
                      <ArrowUUpRight size={16} weight="regular" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      className={`icon-btn header-icon-btn ${histogramOpen ? "is-active" : ""}`}
                      aria-label="Toggle Live RGB Histogram & Scopes"
                      aria-pressed={histogramOpen}
                      title="Live RGB Histogram, Clipping (⇧J) & Split Wipe (\)"
                      onClick={() => {
                        closeAllPopovers("histogram");
                        setHistogramOpen((v) => {
                          if (!v) void handleRefreshHistogram();
                          return !v;
                        });
                      }}
                    >
                      <ChartBar size={16} weight={histogramOpen ? "fill" : "regular"} aria-hidden="true" />
                    </button>

                    <span className="island-sep" aria-hidden="true" />

                    <button
                      type="button"
                      className="icon-btn header-icon-btn"
                      disabled={busyCmd}
                      aria-label={t(activeLocale, "app.save")}
                      onClick={() => void handleSaveProject()}
                      title={
                        doc.compatibility?.protectedOpen
                          ? "Protected document — Save Copy instead"
                          : activeTab?.smartParent?.mask ? "Update filter mask in parent (⌘S)"
                          : activeTab?.smartParent ? "Update Smart Object in parent (⌘S)" : "Save project (⌘S)"
                      }
                    >
                      <FloppyDisk size={16} weight="regular" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="studio-pill-btn is-accent"
                      disabled={busyCmd}
                      onClick={() => setDialogs({ exportOpen: true })}
                      title="Export PNG, TIFF, JPEG, or WebP (⌥⇧⌘W)"
                    >
                      <Export size={14} weight="bold" aria-hidden="true" />
                      <span>{t(activeLocale, "app.export")}</span>
                    </button>

                    <span className="island-sep" aria-hidden="true" />

                    <button
                      type="button"
                      className={`icon-btn header-icon-btn ${backdrop !== "checker" ? "is-active" : ""}`}
                      aria-label={`Inspection backdrop: ${backdrop}`}
                      onClick={() =>
                        setBackdrop((b) =>
                          b === "checker"
                            ? "white"
                            : b === "white"
                            ? "black"
                            : b === "black"
                            ? "garment"
                            : "checker"
                        )
                      }
                      title={`Inspection backdrop: ${backdrop} (click to cycle)`}
                    >
                      <Checkerboard size={16} weight="regular" aria-hidden="true" />
                    </button>
                    {backdrop === "garment" && (
                      <input
                        type="color"
                        className="color-well"
                        aria-label="Garment inspection color"
                        value={garmentHex}
                        onChange={(e) => setGarmentHex(e.target.value)}
                      />
                    )}
                  </>
                )}

                <button
                  type="button"
                  className={`ai-mcp-trigger ${mcpOpen ? "is-active" : ""}`}
                  onClick={() => {
                    setMcpInitialTarget(null);
                    setDialogs({ mcpOpen: true });
                  }}
                  title="AI & MCP Studio — Connect Hedra, Magnific, Higgsfield, Scenario, or any MCP server"
                >
                  <Sparkle size={14} weight="duotone" aria-hidden="true" />
                  <span>AI / MCP</span>
                  {mcpServers.filter((s) => s.cachedTools.length > 0).length > 0 && (
                    <span className="mcp-count tabular">
                      {mcpServers.filter((s) => s.cachedTools.length > 0).length}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  className={`icon-btn header-icon-btn ${agentHubOpen || isRecordingSkill ? "is-active" : ""}`}
                  aria-label="Open Agent Hub (Local MCP Server, Macro Skills & Provenance)"
                  title="Agent Hub · Local MCP Server, Macro Skill Recorder & C2PA Provenance"
                  onClick={() => {
                    setAgentHubTab("mcp");
                    setDialogs({ agentHubOpen: true });
                  }}
                >
                  <PlugsConnected size={16} weight={isRecordingSkill ? "fill" : "regular"} color={isRecordingSkill ? "#F87171" : undefined} aria-hidden="true" />
                </button>

                {doc && (
                  <button
                    type="button"
                    className={`icon-btn header-icon-btn ${variantSheetOpen ? "is-active" : ""}`}
                    aria-label="Open A/B Visual Variant Contact Sheet"
                    title="A/B Visual Variant Contact Sheet (4-Way Look Branching)"
                    onClick={() => setDialogs({ variantSheetOpen: true })}
                  >
                    <SquaresFour size={16} weight={variantSheetOpen ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                )}

                <button
                  type="button"
                  className={`icon-btn header-icon-btn ${agentMode ? "is-active" : ""}`}
                  aria-label="Toggle Computer-Use Agent Mode (Set-of-Mark, ⇧⌘A)"
                  title="Computer-Use Agent Mode · Set-of-Mark Tags & Deterministic UI (⇧⌘A)"
                  onClick={() => setAgentMode((v) => !v)}
                >
                  <Robot size={16} weight={agentMode ? "fill" : "regular"} color={agentMode ? "#FACC15" : undefined} aria-hidden="true" />
                </button>

                <button
                  type="button"
                  className={`icon-btn header-icon-btn ${voiceListening ? "is-active" : ""}`}
                  aria-label="Toggle Push-to-Talk Voice Studio (⇧⌘V)"
                  title="Push-to-Talk Voice Studio (⇧⌘V)"
                  onClick={handleToggleVoiceStudio}
                >
                  <Microphone size={16} weight={voiceListening ? "fill" : "regular"} color={voiceListening ? "#38BDF8" : undefined} aria-hidden="true" />
                </button>

                <div className="workspace-trigger-wrap">
                  <button
                    ref={workspaceTriggerRef}
                    type="button"
                    className={`studio-pill-btn ws-trigger-btn ${workspaceMenuOpen ? "is-active" : ""}`}
                    aria-expanded={workspaceMenuOpen}
                    onClick={() => {
                      closeAllPopovers("workspace");
                      setWorkspaceMenuOpen((o) => !o);
                    }}
                    title="Switch curated workspace, Compact Pro mode, or reset panels"
                  >
                    <Layout size={14} weight="regular" aria-hidden="true" />
                    <span className="ws-trigger-label">
                      {(prefs.workspacePreset ?? "essentials") === "design"
                        ? "Design"
                        : (prefs.workspacePreset ?? "essentials").charAt(0).toUpperCase() +
                          (prefs.workspacePreset ?? "essentials").slice(1)}
                    </span>
                  </button>
                  <WorkspacePopover
                    open={workspaceMenuOpen}
                    preset={prefs.workspacePreset ?? "essentials"}
                    density={prefs.density ?? "comfortable"}
                    layoutLocked={prefs.layoutLocked ?? false}
                    autoExpandLayer={prefs.autoExpandLayer ?? true}
                    reducedGlass={reducedGlass}
                    panels={panelVisibility}
                    triggerRef={workspaceTriggerRef}
                    onClose={() => setWorkspaceMenuOpen(false)}
                    onSelectPreset={handleSelectWorkspacePreset}
                    onChangeDensity={(density: UiDensity) =>
                      updatePrefs((p) => ({ ...p, density }))
                    }
                    onToggleLayoutLocked={() =>
                      updatePrefs((p) => ({ ...p, layoutLocked: !p.layoutLocked }))
                    }
                    onToggleAutoExpand={() =>
                      updatePrefs((p) => ({
                        ...p,
                        autoExpandLayer: p.autoExpandLayer === false,
                      }))
                    }
                    onToggleReducedGlass={() => setReducedGlass((v) => !v)}
                    onReportGpuBug={() => openBugReport({ category: "gpu" })}
                    onTogglePanel={(key) =>
                      setPanelVisibility((prev) => ({ ...prev, [key]: !prev[key] }))
                    }
                    savedLayouts={<SavedLayouts layout={{panel:panelVisibility,tool:chosenTool,bottom:bottomTab,telemetry:showTelemetry,settings:layoutPrefs(prefs)}}
                      apply={layout=>{
                        setFocusMode(false);
                        setPanelVisibility(layout.panel);
                        setTool(layout.tool);
                        setBottomTab(layout.bottom);
                        setShowTelemetry(layout.telemetry);
                        updatePrefs(p=>({...p,...layoutPrefs(layout.settings)}));
                        setWorkspaceMenuOpen(false);
                        announce("Workspace restored");
                      }}/>}
                    onResetWorkspace={handleResetWorkspace}
                  />
                </div>

                <button
                  type="button"
                  className="search-pill-btn"
                  onClick={() => setPaletteOpen(true)}
                  title="Find any command, tool, or effect (⌘K)"
                >
                  <MagnifyingGlass size={13} weight="regular" aria-hidden="true" />
                  <span>Search</span>
                  <kbd>⌘K</kbd>
                </button>

                <button
                  type="button"
                  className={`icon-btn header-icon-btn ${focusMode ? "is-active" : ""}`}
                  aria-label="Toggle Focus Mode"
                  aria-pressed={focusMode}
                  onClick={() => setFocusMode((v) => !v)}
                  title="Toggle Focus Mode (hide/show docks)"
                >
                  {focusMode ? (
                    <CornersIn size={16} weight="regular" aria-hidden="true" />
                  ) : (
                    <CornersOut size={16} weight="regular" aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  className="icon-btn header-icon-btn"
                  aria-label={`Appearance theme: ${prefs.theme}`}
                  onClick={() =>
                    updatePrefs((p) => ({
                      ...p,
                      theme:
                        p.theme === "dark"
                          ? "light"
                          : p.theme === "light"
                          ? "system"
                          : "dark",
                    }))
                  }
                  title={`Theme: ${prefs.theme} (click to cycle)`}
                >
                  {prefs.theme === "dark" ? (
                    <Moon size={16} weight="regular" aria-hidden="true" />
                  ) : prefs.theme === "light" ? (
                    <Sun size={16} weight="regular" aria-hidden="true" />
                  ) : (
                    <Desktop size={16} weight="regular" aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  className={`icon-btn header-icon-btn ${showTelemetry ? "is-active" : ""}`}
                  aria-label="Toggle performance telemetry"
                  aria-pressed={showTelemetry}
                  onClick={() => setShowTelemetry((v) => !v)}
                  title="Live WebGL & Worker Telemetry"
                >
                  <Sliders size={16} weight="regular" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-btn header-icon-btn"
                  aria-label="Open NeuralChroma Complete Manual"
                  onClick={() => setManualOpen(true)}
                  title="NeuralChroma Complete Manual — 18 Chapters, 27 Screenshots & A–Z Index (F1)"
                >
                  <BookOpenText size={16} weight="duotone" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-btn header-icon-btn"
                  aria-label={t(activeLocale, "app.shortcuts")}
                  onClick={() => setKeyboardHelpOpen(true)}
                  title={`${t(activeLocale, "app.shortcuts")} (?)`}
                >
                  <Question size={16} weight="regular" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-btn header-icon-btn"
                  aria-label="Diagnostics and Engine Inventory"
                  onClick={() => setDialogs({ diagnosticsOpen: true })}
                  title="Diagnostics, Engine Inventory & 84 Commands"
                >
                  <Info size={16} weight="regular" aria-hidden="true" />
                </button>
              </div>
            </header>

            {/* Floating Safe Mode & Action Notifications */}
            {safeMode?.active && (
              <div className="floating-alert-stack">
                <div className="safe-mode-banner floating-pill-banner" role="status">
                  <div>
                    <strong>{t(activeLocale, "app.safeModeTitle")}</strong>{" "}
                    <span>{t(activeLocale, "app.safeModeBody")}</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      void resetSafeMode()
                        .then((sm) => {
                          setSafeMode(sm);
                          void getWorkspacePrefs().then(setPrefs).catch(() => {});
                          void getAssistConfig().then(setAssistConfig).catch(() => {});
                          announce("Exited Safe Mode and restored saved workspace preferences");
                        })
                        .catch(() => {});
                    }}
                  >
                    {t(activeLocale, "app.exitSafeMode")}
                  </button>
                </div>
              </div>
            )}

            {banner && (
              <div
                className="floating-alert-stack"
                role="region"
                aria-label="Notifications"
              >
                <div
                  role={banner.severity === "error" ? "alert" : "status"}
                  className={`action-banner floating-pill-banner is-${banner.severity}`}
                >
                  <span className="banner-msg" title={banner.details}>{banner.message}</span>
                  <div className="banner-actions">
                    {banner.visionConflict && (
                      <>
                        {!banner.visionConflict.sourceClosed ? (
                          <>
                            <button
                              type="button"
                              className="btn btn-primary"
                              onClick={() =>
                                void handleResolveVisionConflict(
                                  "place-as-layer",
                                  banner.visionConflict!
                                )
                              }
                            >
                              Place as New Layer
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              onClick={() =>
                                void handleResolveVisionConflict(
                                  "rerun",
                                  banner.visionConflict!
                                )
                              }
                            >
                              Re-run on Latest
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() =>
                              void handleResolveVisionConflict(
                                "open-as-document",
                                banner.visionConflict!
                              )
                            }
                          >
                            Open as New Document
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() =>
                            void handleResolveVisionConflict(
                              "discard",
                              banner.visionConflict!
                            )
                          }
                        >
                          Discard
                        </button>
                      </>
                    )}
                    {banner.mcpStalePlacement && (
                      <>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => {
                            const pending = banner.mcpStalePlacement!;
                            setBanner(null);
                            void handleInsertMcpAssetAsLayer(
                              pending.job,
                              pending.asset,
                              pending.masked,
                              pending.recipeHint,
                              true
                            );
                          }}
                        >
                          Place on Latest Anyway
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => {
                            setBanner(null);
                            announce("Discarded stale AI placement");
                          }}
                        >
                          Discard
                        </button>
                      </>
                    )}
                    {banner.openDocId && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => {
                          const id = banner.openDocId!;
                          setBanner(null);
                          switchActiveTab(id);
                        }}
                      >
                        Switch to Tab
                      </button>
                    )}
                    {banner.unlockTarget && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() =>
                          void handleSetLockContent(
                            banner.unlockTarget!.layerId,
                            banner.unlockTarget!.component,
                            false
                          )
                        }
                      >
                        Unlock {banner.unlockTarget.label}
                      </button>
                    )}
                    {banner.addAlphaLayerId && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() =>
                          void handleAddAlphaChannel(banner.addAlphaLayerId!)
                        }
                      >
                        Enable Transparency
                      </button>
                    )}
                    {banner.offerSaveCopy && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void handleSaveCopy()}
                      >
                        Save Converted Copy…
                      </button>
                    )}
                    {banner.code === "ENGINE_EXITED" && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void handleRestartWorker()}
                      >
                        Restart Engine
                      </button>
                    )}
                    {(banner.severity === "error" || banner.code === "ENGINE_EXITED") && (
                      <button
                        type="button"
                        className="btn btn-secondary banner-report-btn"
                        title="Report this error with anonymized system & GPU diagnostics"
                        onClick={() =>
                          openBugReport({
                            category: banner.code === "ENGINE_EXITED" ? "crash" : "ux",
                            title: banner.message.slice(0, 72),
                            summary: `Encountered error in NeuralChroma:\n\n> ${banner.message}`,
                          })
                        }
                      >
                        Report…
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-btn mini-btn"
                      aria-label="Dismiss notification"
                      onClick={() => {
                        setTabs((tabs) => tabs.map((tab) =>
                          tab.importWarning && (tab.importWarning === banner || banner.importWarnings?.includes(tab.importWarning))
                            ? { ...tab, importWarning: undefined } : tab
                        ));
                        if (banner.visionConflict) {
                          void localVisionResolveConflict({
                            resolution: "discard",
                            document: banner.visionConflict.document,
                            incarnation: banner.visionConflict.incarnation,
                            expectedSession: banner.visionConflict.session,
                            layerId: banner.visionConflict.layerId,
                            action: banner.visionConflict.action,
                            candidatePath: banner.visionConflict.candidatePath,
                            invertMask: banner.visionConflict.invertMask,
                          }).catch(() => {});
                        }
                        setBanner(null);
                      }}
                    >
                      <X size={13} weight="bold" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Floating Left Studio Tool Island (hidden on Welcome screen, Focus Mode, or when toggled off) */}
            {doc && !focusMode && panelVisibility.toolDock && (
              <nav
                ref={(el) => {
                  regionRefs.current[1] = el;
                }}
                tabIndex={-1}
                role="toolbar"
                aria-orientation="vertical"
                className="tool-rail floating-tool-island"
                aria-label="Editing tools"
              >
                <div className="tool-cluster is-group-select" role="group" aria-label="Select, transform, and shapes">
                  <button
                    type="button"
                    data-som="T1"
                    className={`tool-btn ${tool === "move" ? "is-active" : ""}`}
                    aria-label="Select and Transform tool (V)"
                    aria-pressed={tool === "move"}
                    onClick={() => setTool("move")}
                    {...hoverToolProps("move")}
                  >
                    <Cursor size={18} weight={tool === "move" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T2"
                    className={`tool-btn ${tool === "shape" ? "is-active" : ""}`}
                    aria-label="Shapes and Arrows tool (U)"
                    aria-pressed={tool === "shape"}
                    onClick={() => setTool("shape")}
                    {...hoverToolProps("shape")}
                  >
                    <Shapes size={18} weight={tool === "shape" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T3"
                    className={`tool-btn ${tool === "crop" ? "is-active" : ""}`}
                    aria-label="Crop tool (C)"
                    aria-pressed={tool === "crop"}
                    onClick={() => setTool("crop")}
                    {...hoverToolProps("crop")}
                  >
                    <Crop size={18} weight={tool === "crop" ? "bold" : "regular"} aria-hidden="true" />
                  </button>
                </div>

                <span className="rail-divider" role="separator" aria-orientation="horizontal" />

                <div className="tool-cluster is-group-select" role="group" aria-label="Selections">
                  <button
                    type="button"
                    data-som="T4"
                    className={`tool-btn ${tool === "rect-select" || tool === "ellipse-select" ? "is-active" : ""}`}
                    aria-label="Marquee Select — Rectangle / Ellipse (M)"
                    aria-pressed={tool === "rect-select" || tool === "ellipse-select"}
                    onClick={() =>
                      setTool((cur) => (cur === "rect-select" ? "ellipse-select" : "rect-select"))
                    }
                    {...hoverToolProps(tool === "ellipse-select" ? "ellipse-select" : "rect-select")}
                  >
                    {tool === "ellipse-select" ? (
                      <Circle size={18} weight="bold" aria-hidden="true" />
                    ) : (
                      <Selection size={18} weight={tool === "rect-select" ? "bold" : "regular"} aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    data-som="T5"
                    className={`tool-btn ${tool === "lasso" || tool === "poly-lasso" || tool === "magnetic-lasso" ? "is-active" : ""}`}
                    aria-label="Lasso Select — Freehand / Polygonal (L)"
                    aria-pressed={tool === "lasso" || tool === "poly-lasso" || tool === "magnetic-lasso"}
                    onClick={() =>
                      setTool(cur => cur === "lasso" ? "poly-lasso" : cur === "poly-lasso" ? "magnetic-lasso" : "lasso")
                    }
                    {...hoverToolProps(tool === "poly-lasso" || tool === "magnetic-lasso" ? tool : "lasso")}
                  >
                    <Lasso size={18} weight={tool === "lasso" || tool === "poly-lasso" || tool === "magnetic-lasso" ? "bold" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T6"
                    className={`tool-btn ${(tool === "wand" || tool === "object-select" || tool === "quick-select" || tool === "refine-edge") ? "is-active" : ""}`}
                    aria-label="Magic Wand, Quick Selection and Object Selection (W, Shift+W)"
                    aria-pressed={(tool === "wand" || tool === "object-select" || tool === "quick-select" || tool === "refine-edge")}
                    onClick={() => setTool(cur => cur === "wand" ? "quick-select" : cur === "quick-select" ? "object-select" : "wand")}
                    {...hoverToolProps(tool === "quick-select" || tool === "object-select" || tool === "refine-edge" ? tool : "wand")}
                  >
                    <MagicWand size={18} weight={(tool === "wand" || tool === "object-select" || tool === "quick-select" || tool === "refine-edge") ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                </div>

                <span className="rail-divider" role="separator" aria-orientation="horizontal" />

                <div className="tool-cluster is-group-paint" role="group" aria-label="Paint and retouch">
                  <button
                    type="button"
                    data-som="T7"
                    className={`tool-btn ${tool === "brush" ? "is-active" : ""}`}
                    aria-label="Paintbrush tool (B)"
                    aria-pressed={tool === "brush"}
                    onClick={() => setTool("brush")}
                    {...hoverToolProps("brush")}
                  >
                    <PaintBrush size={18} weight={tool === "brush" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T8"
                    className={`tool-btn ${tool === "eraser" ? "is-active" : ""}`}
                    aria-label="Eraser tool (E)"
                    aria-pressed={tool === "eraser"}
                    onClick={() => setTool("eraser")}
                    {...hoverToolProps("eraser")}
                  >
                    <Eraser size={18} weight={tool === "eraser" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T9"
                    className={`tool-btn ${tool === "pencil" ? "is-active" : ""}`}
                    aria-label="Pencil tool (P)"
                    aria-pressed={tool === "pencil"}
                    onClick={() => setTool("pencil")}
                    {...hoverToolProps("pencil")}
                  >
                    <PencilSimple size={18} weight={tool === "pencil" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T10"
                    className={`tool-btn ${tool === "clone" ? "is-active" : ""}`}
                    aria-label="Clone Stamp tool (S)"
                    aria-pressed={tool === "clone"}
                    onClick={() => setTool("clone")}
                    {...hoverToolProps("clone")}
                  >
                    <Stamp size={18} weight={tool === "clone" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T11"
                    className={`tool-btn ${tool === "heal" ? "is-active" : ""}`}
                    aria-label="Healing Brush tool (J)"
                    aria-pressed={tool === "heal"}
                    onClick={() => setTool("heal")}
                    {...hoverToolProps("heal")}
                  >
                    <Bandaids size={18} weight={tool === "heal" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T12"
                    className={`tool-btn ${tool === "dodge" || tool === "burn" ? "is-active" : ""}`}
                    aria-label="Dodge & Burn tool (O)"
                    aria-pressed={tool === "dodge" || tool === "burn"}
                    onClick={() =>
                      setTool((cur) => (cur === "dodge" ? "burn" : "dodge"))
                    }
                    {...hoverToolProps(tool === "burn" ? "burn" : "dodge")}
                  >
                    <Drop size={18} weight={tool === "dodge" || tool === "burn" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T13"
                    className={`tool-btn ${tool === "smudge" ? "is-active" : ""}`}
                    aria-label="Smudge tool (R)"
                    aria-pressed={tool === "smudge"}
                    onClick={() => (setMixerFlow(0),setTool("smudge"))}
                    {...hoverToolProps("smudge")}
                  >
                    <Fingerprint size={18} weight={tool === "smudge" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T14"
                    className={`tool-btn ${tool === "bucket" || tool === "gradient" ? "is-active" : ""}`}
                    aria-label="Paint Bucket & Gradient tool (G)"
                    aria-pressed={tool === "bucket" || tool === "gradient"}
                    onClick={() =>
                      setTool((cur) => (cur === "bucket" ? "gradient" : "bucket"))
                    }
                    {...hoverToolProps(tool === "gradient" ? "gradient" : "bucket")}
                  >
                    {tool === "gradient" ? (
                      <Gradient size={18} weight="fill" aria-hidden="true" />
                    ) : (
                      <PaintBucket size={18} weight={tool === "bucket" ? "fill" : "regular"} aria-hidden="true" />
                    )}
                  </button>
                </div>

                <span className="rail-divider" role="separator" aria-orientation="horizontal" />

                <div className="tool-cluster is-group-vector" role="group" aria-label="Vector, type, and color">
                  <button
                    type="button"
                    data-som="T15"
                    className={`tool-btn ${tool === "pen" ? "is-active" : ""}`}
                    aria-label="Pen Vector Path tool (N)"
                    aria-pressed={tool === "pen"}
                    onClick={() => setTool("pen")}
                    {...hoverToolProps("pen")}
                  >
                    <PenNib size={18} weight={tool === "pen" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T16"
                    className={`tool-btn ${tool === "text" ? "is-active" : ""}`}
                    aria-label="Live Type tool (T)"
                    aria-pressed={tool === "text"}
                    onClick={() => setTool("text")}
                    {...hoverToolProps("text")}
                  >
                    <TextT size={18} weight={tool === "text" ? "bold" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T17"
                    className={`tool-btn ${tool === "eyedropper" ? "is-active" : ""}`}
                    aria-label="Eyedropper tool (I)"
                    aria-pressed={tool === "eyedropper"}
                    onClick={() => setTool("eyedropper")}
                    {...hoverToolProps("eyedropper")}
                  >
                    <Eyedropper size={18} weight={tool === "eyedropper" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                </div>

                <span className="rail-divider" role="separator" aria-orientation="horizontal" />

                <div className="tool-cluster is-group-view" role="group" aria-label="Viewport navigation">
                  <button
                    type="button"
                    data-som="T18"
                    className={`tool-btn ${tool === "hand" ? "is-active" : ""}`}
                    aria-label="Hand pan tool (H) — double-click to Fit canvas"
                    aria-pressed={tool === "hand"}
                    onClick={() => setTool("hand")}
                    onDoubleClick={() => {
                      controllerRef.current?.fitToViewport();
                      announce("Fit canvas to window");
                    }}
                    {...hoverToolProps("hand")}
                  >
                    <Hand size={18} weight={tool === "hand" ? "fill" : "regular"} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    data-som="T19"
                    className={`tool-btn ${tool === "zoom" ? "is-active" : ""}`}
                    aria-label="Zoom tool (Z) — double-click for 100% actual pixels"
                    aria-pressed={tool === "zoom"}
                    onClick={() => setTool("zoom")}
                    onDoubleClick={() => {
                      controllerRef.current?.setActualPixels();
                      announce("Zoom 100% actual pixels");
                    }}
                    {...hoverToolProps("zoom")}
                  >
                    <MagnifyingGlass size={18} weight={tool === "zoom" ? "bold" : "regular"} aria-hidden="true" />
                  </button>
                </div>

                <span className="rail-divider" role="separator" aria-orientation="horizontal" />

                {/* Overlapping Foreground / Background Swatch Well */}
                <div className="rail-swatch-well">
                  <button
                    type="button"
                    className="rail-bg-swatch"
                    style={{ backgroundColor: secondaryColor }}
                    aria-label={`Swap with background color ${secondaryColor} (X)`}
                    title="Swap Foreground / Background (X)"
                    onClick={swapColors}
                  />
                  <button
                    ref={colorTriggerRef}
                    type="button"
                    className="rail-fg-swatch"
                    style={{ backgroundColor: brushColor }}
                    aria-label={`Open Color Studio (foreground ${brushColor})`}
                    title={`Foreground ${brushColor} · Click for Color Studio`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      closeAllPopovers("color");
                      setHoveredTool(null);
                      setColorPickerOpen((v) => !v);
                    }}
                  />
                </div>
              </nav>
            )}

            {/* Hoisted Color Studio Popover (escapes tool-island z-index: 30 stacking context!) */}
            {doc && (
              <ColorPickerPopover
                open={colorPickerOpen}
                color={brushColor}
                secondaryColor={secondaryColor}
                isMaskTarget={isTargetMask}
                recentColors={recentColors}
                triggerRef={colorTriggerRef}
                onPreview={(hex) => setBrushColor(hex.toLowerCase())}
                onChange={selectBrushColor}
                onSwap={swapColors}
                onResetBW={resetColorsBW}
                onActivateEyedropper={() => setTool("eyedropper")}
                onClose={() => setColorPickerOpen(false)}
              />
            )}

            {/* Visual Demonstration Tooltip for Left Tool Dock */}
            {doc && !focusMode && panelVisibility.toolDock && !colorPickerOpen && (
              <ToolDockTooltip
                tool={hoveredTool?.tool ?? null}
                topPx={hoveredTool?.topPx ?? 80}
              />
            )}

            {/* Actionable On-Canvas Unstuck Coach + Mask & Selection State Pills */}
            {doc && (
              <CanvasUnstuckBanner
                notice={unstuckNotice}
                maskState={
                  isTargetMask && activeLayer
                    ? {
                        layerName: activeLayer.name,
                        showingMask: !!activeLayer.showMask,
                        onSwitchToPixels: () =>
                          handleSelectTarget({
                            layerId: activeLayer.id,
                            component: "layer",
                          }),
                        onTogglePreviewMask: () =>
                          void handleToggleShowMask(
                            activeLayer.id,
                            !activeLayer.showMask
                          ),
                      }
                    : null
                }
                selectionState={
                  doc.selection && !doc.selection.empty
                    ? {
                        width: doc.selection.width,
                        height: doc.selection.height,
                        onDeselect: () => void handleSelectAction("select.clear"),
                        onInvert: () => void handleSelectAction("select.invert"),
                        onOutline: () => void handleStrokeSelection(),
                        onLiftToLayer: () =>
                          void handleMoveSelectionContent(0, 0, false, true),
                      }
                    : null
                }
                onDismissNotice={() => setUnstuckNotice(null)}
              />
            )}

            {/* Floating Bottom-Center Single Contextual Task Bar */}
            {doc && panelVisibility.toolHud && (() => {
              const hasActiveSelection = Boolean(doc.selection && !doc.selection.empty);
              const effectiveSelectionMode = resolveEffectiveSelectionOp(
                selectionMode,
                shiftHeld,
                altHeld,
                hasActiveSelection
              );
              const selectionModOverridden = effectiveSelectionMode !== selectionMode;
              const effectiveZoomMode = resolveEffectiveZoomMode(zoomMode, altHeld);
              const zoomModOverridden = effectiveZoomMode !== zoomMode;
              return (
              <div
                className={`bottom-tool-hud ${inlineAiOpen ? "has-inline-ai" : ""} ${
                  !inlineAiOpen && !maskEditor && hasActiveSelection ? "has-selection-stack" : ""
                } ${!focusMode && panelVisibility.inspector ? "with-inspector" : ""}`}
                role="region"
                aria-label="Active tool options"
              >
                {!inlineAiOpen && !maskEditor && hasActiveSelection && (
                  <div className="glass-island context-pill is-selection-pill">
                    {activeLayer && activeLayer.kind!=="group" && <button type="button" className="pill-toggle"
                      disabled={busyCmd} onClick={()=>setDialogs({ selectMaskOpen: true })} title="Preview this selection as a layer mask">Select and Mask…</button>}
                    {tool !== "refine-edge" && <button type="button" className="pill-toggle" disabled={busyCmd}
                      onClick={() => runWorkflowCommand("tool.refineEdge")}>Refine Edge Brush</button>}
                    <button type="button" className="pill-toggle" disabled={busyCmd}
                      onClick={() => runWorkflowCommand("select.quickMask")} title="Paint the selection (Q)">Quick Mask</button>
                    <button type="button" className="pill-toggle" disabled={busyCmd}
                      onClick={() => runWorkflowCommand("select.save")}>Save Selection…</button>
                    <button
                      type="button"
                      className="studio-pill-btn ai-mcp-trigger"
                      disabled={busyCmd}
                      onClick={() => {
                        setInlineAiScope("selection");
                        setInlineAiOpen(true);
                      }}
                      title="Generative Fill or Edit inside this selection using your connected MCP (⌘/)"
                    >
                      <Sparkle size={13} weight="fill" aria-hidden="true" />
                      <span>Generative Fill</span>
                    </button>
                    <button
                      type="button"
                      className="studio-pill-btn is-accent"
                      disabled={!activeLayer || activeLayer.hasMask || busyCmd}
                      onClick={() => void handleMaskBackground()}
                    >
                      Mask Background
                    </button>
                    <button
                      type="button"
                      className="pill-toggle"
                      disabled={busyCmd}
                      title="Feather selection…"
                      onClick={() => openWorkflow("feather")}
                    >
                      Feather
                    </button>
                    <button
                      type="button"
                      className="pill-toggle"
                      disabled={busyCmd}
                      title="Expand selection…"
                      onClick={() => openWorkflow("grow")}
                    >
                      Grow
                    </button>
                    <button
                      type="button"
                      className="pill-toggle"
                      disabled={busyCmd}
                      title="Contract selection…"
                      onClick={() => openWorkflow("shrink")}
                    >
                      Shrink
                    </button>
                    {assistConfig.enabled && (
                      <button
                        type="button"
                        className="studio-pill-btn"
                        disabled={busyCmd}
                        onClick={() => {
                          void listAssistJobs().then(setAssistJobs).catch(() => {});
                          setDialogs({ assistOpen: true });
                        }}
                      >
                        Repair…
                      </button>
                    )}
                    <button
                      type="button"
                      className="pill-toggle"
                      disabled={busyCmd}
                      onClick={() => void handleSelectAction("select.clear")}
                    >
                      Deselect
                    </button>
                  </div>
                )}

                <div className="bottom-tool-hud-row">
                {!inlineAiOpen && (
                  <>
                {(tool === "brush" ||
                  tool === "eraser" ||
                  tool === "pencil" ||
                  tool === "clone" ||
                  tool === "heal" ||
                  tool === "dodge" ||
                  tool === "burn" ||
                  tool === "smudge") && (
                  <div className="glass-island context-pill">
                    {tool === "dodge" || tool === "burn" ? (
                      <div className="segmented-mini" role="group" aria-label="Dodge or Burn mode">
                        <button
                          type="button"
                          className={tool === "dodge" ? "is-active" : ""}
                          onClick={() => setTool("dodge")}
                        >
                          Dodge
                        </button>
                        <button
                          type="button"
                          className={tool === "burn" ? "is-active" : ""}
                          onClick={() => setTool("burn")}
                        >
                          Burn
                        </button>
                      </div>
                    ) : (
                      <span className="context-tool-name">
                        {tool === "eraser"
                          ? "Eraser"
                          : tool === "pencil"
                          ? "Pencil"
                          : tool === "smudge"
                          ? "Smudge"
                          : tool === "clone"
                          ? cloneSource
                            ? `Clone (${cloneSource.x}, ${cloneSource.y})`
                            : "Clone · ⌥Click"
                          : tool === "heal"
                          ? cloneSource
                            ? `Heal (${cloneSource.x}, ${cloneSource.y})`
                            : "Heal · ⌥Click"
                          : "Brush"}
                      </span>
                    )}
                    {(tool === "brush" || tool === "eraser") && (
                      <button type="button" className="pill-toggle brush-library-trigger" onClick={openBrushLibrary}
                        title={currentBrush ? currentBrush.pack + " · " + currentBrush.name : "Brush Library · import Photoshop brushes"}>
                        {currentBrush && <img src={currentBrush.dataUrl} alt="" width={20} height={20} />}
                        <span>{currentBrush?.name || "Brush Library…"}</span>
                      </button>
                    )}
                    {(tool === "brush" || tool === "pencil") && !maskEditor && !isTargetMask && doc?.colorProfile?.isRgb &&
                      <select aria-label="Paint channel" className="pill-toggle" value={rgbChannel}
                        title="Paint all channels or only the selected component of existing pixels. Choose white to increase, black to decrease."
                        style={{ width: 72, color: rgbChannel === "rgb" ? undefined : "var(--ink-warning)" }}
                        onChange={event => setRgbChannel(event.target.value)}>
                        <option value="rgb">RGB</option>
                        <option value="red">Red</option>
                        <option value="green">Green</option>
                        <option value="blue">Blue</option>
                      </select>}
                    <div className="context-slider-slot">
                      <StudioSlider
                        id="opt-brush-size"
                        label="Size"
                        min={1}
                        max={1000}
                        step={1}
                        defaultValue={28}
                        unit=" px"
                        compact
                        value={brushSize}
                        onChange={(v) => setBrushSize(Math.round(v))}
                      />
                    </div>
                    {tool !== "pencil" && !(currentBrush?.sampled && (tool === "brush" || tool === "eraser")) && (
                      <div className="context-slider-slot">
                        <StudioSlider
                          id="opt-hardness"
                          label="Hard"
                          min={0.05}
                          max={1}
                          step={0.05}
                          defaultValue={0.6}
                          compact
                          value={brushHardness}
                          formatValue={(v) => `${Math.round(v * 100)}%`}
                          onChange={setBrushHardness}
                        />
                      </div>
                    )}
                    <div className="context-slider-slot">
                      <StudioSlider
                        id="opt-brush-opacity"
                        label="Opacity"
                        min={0.01}
                        max={1}
                        step={0.01}
                        defaultValue={1}
                        compact
                        value={brushOpacity}
                        formatValue={(v) => `${Math.round(v * 100)}%`}
                        onChange={setBrushOpacity}
                      />
                    </div>
                    {(tool === "dodge" || tool === "burn") && (
                      <>
                        <div className="segmented-mini" role="group" aria-label="Tonal range">
                          {(
                            [
                              ["shadows", "Shad"],
                              ["midtones", "Mid"],
                              ["highlights", "High"],
                            ] as const
                          ).map(([r, lbl]) => (
                            <button
                              key={r}
                              type="button"
                              className={dodgeRange === r ? "is-active" : ""}
                              onClick={() => setDodgeRange(r)}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                        <div className="context-slider-slot is-narrow">
                          <StudioSlider
                            id="opt-dodge-exp"
                            label="Exp"
                            min={1}
                            max={100}
                            step={1}
                            defaultValue={50}
                            unit="%"
                            compact
                            value={dodgeExposure}
                            onChange={(v) => setDodgeExposure(Math.round(v))}
                          />
                        </div>
                      </>
                    )}
                    {tool === "smudge" && (
                      <div style={{display:"flex", gap:12, alignItems:"center"}}><div className="context-slider-slot is-narrow">
                        <StudioSlider
                          id="opt-smudge-rate"
                          label="Wet"
                          min={1}
                          max={100}
                          step={1}
                          defaultValue={50}
                          unit="%"
                          compact
                          value={smudgeRate}
                          onChange={(v) => setSmudgeRate(Math.round(v))}
                        />
                        </div><div className="context-slider-slot is-narrow">
                        <StudioSlider id="mixer-flow" label="Paint mix" min={0} max={100} step={1}
                          defaultValue={0} unit="%" compact value={mixerFlow} onChange={setMixerFlow}/>
                        </div><div className="context-slider-slot is-narrow" title="Distance until the brush runs out of fresh color. Set to zero for continuous paint.">
                        <StudioSlider id="mixer-load" label="Load" min={0} max={2000} step={10}
                          defaultValue={0} unit="px" compact value={mixerLoad} onChange={setMixerLoad}/>
                      </div></div>
                    )}
                    {tool === "heal" && <div className="segmented-mini" role="group" aria-label="Repair tools">
                      <button type="button" onClick={() => runWorkflowCommand("tool.patch")}>Patch</button>
                      <button type="button" onClick={() => runWorkflowCommand("tool.contentMove")}>Content-Aware Move</button>
                    </div>}
                    {(tool === "clone" || tool === "heal") && (
                      <button
                        type="button"
                        className={`pill-toggle ${cloneAligned ? "is-active" : ""}`}
                        aria-pressed={cloneAligned}
                        onClick={() => setCloneAligned((v) => !v)}
                        title="Keep clone/heal offset aligned across strokes"
                      >
                        Aligned
                      </button>
                    )}
                    <button
                      type="button"
                      className={`pill-toggle ${pressureToOpacity ? "is-active" : ""}`}
                      aria-pressed={pressureToOpacity}
                      onClick={() => setPressureToOpacity((v) => !v)}
                      title="Map pen pressure to stroke opacity"
                    >
                      Pressure
                    </button>
                    {(tool === "brush" || tool === "pencil") && (
                      <button
                        type="button"
                        className="color-pill-trigger"
                        onClick={() => {
                          closeAllPopovers("color");
                          setColorPickerOpen((v) => !v);
                        }}
                        aria-label={`Open color studio (current ${brushColor})`}
                      >
                        <span
                          className="color-pill-dot"
                          style={{ backgroundColor: brushColor }}
                        />
                        <span className="tabular">{brushColor.toUpperCase()}</span>
                      </button>
                    )}
                  </div>
                )}

                {tool === "move" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Select</span>
                    <div className="segmented-mini" role="group" aria-label="Targeting mode">
                      <button
                        type="button"
                        className={moveTargetMode === "auto" ? "is-active" : ""}
                        title="Click any layer to select and move (drag inside selection to move pixels)"
                        onClick={() => setMoveTargetMode("auto")}
                      >
                        Auto
                      </button>
                      <button
                        type="button"
                        className={moveTargetMode === "active-layer" ? "is-active" : ""}
                        title="Always move the currently active layer"
                        onClick={() => setMoveTargetMode("active-layer")}
                      >
                        Layer
                      </button>
                      {doc.selection && !doc.selection.empty && (
                        <>
                          <button
                            type="button"
                            className={moveTargetMode === "selection-pixels" ? "is-active" : ""}
                            title="Drag inside selection to move selected pixels"
                            onClick={() => setMoveTargetMode("selection-pixels")}
                          >
                            Pixels
                          </button>
                          <button
                            type="button"
                            className={moveTargetMode === "selection-outline" ? "is-active" : ""}
                            title="Move only the dashed selection outline"
                            onClick={() => setMoveTargetMode("selection-outline")}
                          >
                            Outline
                          </button>
                        </>
                      )}
                    </div>
                    <span className="island-sep" aria-hidden="true" />
                    <div className="align-btn-bar" role="group" aria-label="Align and distribute">
                      <button
                        type="button"
                        className="icon-btn mini-btn"
                        disabled={!activeLayer || busyCmd}
                        title="Align Left"
                        aria-label="Align Left"
                        onClick={() => void handleAlignLayers("left")}
                      >
                        <AlignLeftSimple size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn mini-btn"
                        disabled={!activeLayer || busyCmd}
                        title="Align Horizontal Center"
                        aria-label="Align Horizontal Center"
                        onClick={() => void handleAlignLayers("centerH")}
                      >
                        <AlignCenterHorizontalSimple size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn mini-btn"
                        disabled={!activeLayer || busyCmd}
                        title="Align Right"
                        aria-label="Align Right"
                        onClick={() => void handleAlignLayers("right")}
                      >
                        <AlignRightSimple size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn mini-btn"
                        disabled={!activeLayer || busyCmd}
                        title="Align Top"
                        aria-label="Align Top"
                        onClick={() => void handleAlignLayers("top")}
                      >
                        <AlignTopSimple size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn mini-btn"
                        disabled={!activeLayer || busyCmd}
                        title="Align Vertical Center"
                        aria-label="Align Vertical Center"
                        onClick={() => void handleAlignLayers("centerV")}
                      >
                        <AlignCenterVerticalSimple size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn mini-btn"
                        disabled={!activeLayer || busyCmd}
                        title="Align Bottom"
                        aria-label="Align Bottom"
                        onClick={() => void handleAlignLayers("bottom")}
                      >
                        <AlignBottomSimple size={14} aria-hidden="true" />
                      </button>
                      {selectedIds.length >= 3 && (
                        <>
                          <button
                            type="button"
                            className="icon-btn mini-btn"
                            disabled={busyCmd}
                            title="Distribute Horizontally"
                            aria-label="Distribute Horizontally"
                            onClick={() => void handleAlignLayers("distributeH")}
                          >
                            <ArrowsHorizontal size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="icon-btn mini-btn"
                            disabled={busyCmd}
                            title="Distribute Vertically"
                            aria-label="Distribute Vertically"
                            onClick={() => void handleAlignLayers("distributeV")}
                          >
                            <ArrowsVertical size={14} aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {tool === "shape" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Shape</span>
                    <div className="segmented-mini" role="group" aria-label="Shape type">
                      {(
                        [
                          ["rect", "Rectangle", <Rectangle key="r" size={13} />],
                          ["rounded-rect", "Rounded Rectangle", <SquareHalf key="rr" size={13} />],
                          ["ellipse", "Ellipse", <Circle key="e" size={13} />],
                          ["line", "Line", <LineSegment key="l" size={13} />],
                          ["arrow", "Arrow", <ArrowUpRight key="a" size={13} />],
                        ] as Array<[ShapeKind, string, React.ReactNode]>
                      ).map(([k, title, icon]) => (
                        <button
                          key={k}
                          type="button"
                          className={shapeConfig.kind === k ? "is-active" : ""}
                          title={title}
                          aria-label={title}
                          onClick={() =>
                            setShapeConfig((prev) => ({
                              ...prev,
                              kind: k,
                              fillEnabled: k !== "line" && k !== "arrow",
                              strokeEnabled: k === "line" || k === "arrow" ? true : prev.strokeEnabled,
                            }))
                          }
                        >
                          {icon}
                        </button>
                      ))}
                    </div>
                    {shapeConfig.kind !== "line" && shapeConfig.kind !== "arrow" && (
                      <label className="shape-color-chip" title="Shape fill">
                        <input
                          type="checkbox"
                          checked={shapeConfig.fillEnabled}
                          disabled={shapeConfig.fillEnabled && !shapeConfig.strokeEnabled}
                          onChange={(e) =>
                            setShapeConfig((p) => {
                              const nextFill = e.target.checked;
                              if (!nextFill && !p.strokeEnabled) {
                                return { ...p, fillEnabled: false, strokeEnabled: true };
                              }
                              return { ...p, fillEnabled: nextFill };
                            })
                          }
                        />
                        <span>Fill</span>
                        <input
                          type="color"
                          className="color-well"
                          value={shapeConfig.fillHex}
                          onChange={(e) =>
                            setShapeConfig((p) => ({ ...p, fillHex: e.target.value }))
                          }
                        />
                      </label>
                    )}
                    <label className="shape-color-chip" title="Shape outline stroke">
                      <input
                        type="checkbox"
                        checked={shapeConfig.strokeEnabled}
                        disabled={
                          shapeConfig.strokeEnabled &&
                          (shapeConfig.kind === "line" ||
                            shapeConfig.kind === "arrow" ||
                            !shapeConfig.fillEnabled)
                        }
                        onChange={(e) =>
                          setShapeConfig((p) => {
                            const nextStroke = e.target.checked;
                            if (!nextStroke && !p.fillEnabled) {
                              return { ...p, strokeEnabled: false, fillEnabled: true };
                            }
                            return { ...p, strokeEnabled: nextStroke };
                          })
                        }
                      />
                      <span>Stroke</span>
                      <input
                        type="color"
                        className="color-well"
                        value={shapeConfig.strokeHex}
                        onChange={(e) =>
                          setShapeConfig((p) => ({ ...p, strokeHex: e.target.value }))
                        }
                      />
                    </label>
                    {shapeConfig.strokeEnabled && (
                      <div className="context-slider-slot is-narrow">
                        <StudioSlider
                          id="shape-stroke-w"
                          label="Width"
                          min={1}
                          max={40}
                          step={1}
                          defaultValue={4}
                          unit=" px"
                          compact
                          value={shapeConfig.strokeWidth}
                          onChange={(v) =>
                            setShapeConfig((p) => ({ ...p, strokeWidth: v }))
                          }
                        />
                      </div>
                    )}
                    {shapeConfig.kind === "rounded-rect" && (
                      <div className="context-slider-slot is-narrow">
                        <StudioSlider
                          id="shape-radius"
                          label="Radius"
                          min={0}
                          max={120}
                          step={1}
                          defaultValue={18}
                          unit=" px"
                          compact
                          value={shapeConfig.cornerRadius}
                          onChange={(v) =>
                            setShapeConfig((p) => ({ ...p, cornerRadius: v }))
                          }
                        />
                      </div>
                    )}
                  </div>
                )}

                {(tool === "patch" || tool === "content-move") && (
                  <div className="glass-island context-pill">
                    <div className="segmented-mini" role="group" aria-label="Repair tool">
                      <button type="button" onClick={() => setTool("heal")}>Heal</button>
                      <button type="button" aria-pressed={tool === "patch"} onClick={() => setTool("patch")}>Patch</button>
                      <button type="button" aria-pressed={tool === "content-move"} onClick={() => setTool("content-move")}>Content-Aware Move</button>
                    </div>
                    {tool === "patch" && <div className="context-slider-slot">
                      <StudioSlider id="patch-adaptation" label="Match tone" min={0} max={100} step={1} defaultValue={75}
                        value={Math.round(patchAdaptation*100)} onChange={v => setPatchAdaptation(v/100)} unit="%" compact />
                    </div>}
                    <span className="inline-label">{!hasSelection ? "Trace an area to select it" :
                      tool === "patch" ? "Drag the selection onto clean texture" : "Drag the selection to its new position"}</span>
                  </div>
                )}
                {tool === "history-brush" && (
                  <div className="glass-island context-pill">
                    {sourceId ? <>
                      <select aria-label="History Brush source" className="text-input" style={{maxWidth: 150}}
                        value={sourceId} onChange={e => chooseSnapshot(e.target.value)}>
                        {snapshots.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                      <label className="inline-label"><input type="checkbox" checked={historyMerged}
                        onChange={e => setHistoryMerged(e.target.checked)} /> Merged</label>
                      <div className="context-slider-slot"><StudioSlider id="history-size" label="Size" min={1} max={1000} step={1}
                        defaultValue={36} value={edgeSize} onChange={setEdgeSize} unit="px" compact /></div>
                      <div className="context-slider-slot"><StudioSlider id="history-hardness" label="Hardness" min={0} max={100} step={1}
                        defaultValue={60} value={Math.round(brushHardness*100)} onChange={v => setBrushHardness(v/100)} unit="%" compact /></div>
                      <div className="context-slider-slot"><StudioSlider id="history-opacity" label="Opacity" min={1} max={100} step={1}
                        defaultValue={100} value={Math.round(brushOpacity*100)} onChange={v => setBrushOpacity(v/100)} unit="%" compact /></div>
                    </> : <button type="button" className="pill-toggle" onClick={() => showSnapshots(true)}>Save a snapshot to paint from…</button>}
                  </div>
                )}
                {(tool === "quick-select" || tool === "object-select" || tool === "refine-edge") && (
                  <SelectionToolOptions tool={tool} onTool={setTool} operation={effectiveSelectionMode}
                    onOperation={setSelectionMode} size={edgeSize} setSize={setEdgeSize}
                    radius={edgeRadius} setRadius={setEdgeRadius} tolerance={edgeTolerance}
                    setTolerance={setEdgeTolerance} guide={guideStatus} hasSelection={hasSelection}
                    refineHair={refineHair} busy={busyCmd} />
                )}
                {tool === "wand" && (
                  <div className="glass-island context-pill">
                    <div className="segmented-mini" role="group" aria-label="Selection tool">
                      <button type="button" aria-pressed="true">Wand</button>
                      <button type="button" onClick={() => setTool("quick-select")}>Quick Selection</button>
                      <button type="button" onClick={() => setTool("object-select")}>Object</button>
                    </div>
                    <div className="segmented-mini" role="group" aria-label="Selection boolean mode">
                      {(["replace", "add", "subtract", "intersect"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={effectiveSelectionMode === m}
                          className={`${effectiveSelectionMode === m ? "is-active" : ""} ${
                            selectionModOverridden && effectiveSelectionMode === m ? "is-mod-override" : ""
                          }`}
                          title={
                            m === "replace"
                              ? "New selection"
                              : m === "add"
                              ? "Add to selection (⇧)"
                              : m === "subtract"
                              ? "Subtract from selection (⌥)"
                              : "Intersect selection (⇧⌥)"
                          }
                          onClick={() => setSelectionMode(m)}
                        >
                          {m === "replace" ? "New" : m === "add" ? "+ Add" : m === "subtract" ? "− Sub" : "∩ Int"}
                        </button>
                      ))}
                    </div>
                    <div className="context-slider-slot">
                      <StudioSlider
                        id="opt-wand-thresh"
                        label="Tolerance"
                        min={0}
                        max={120}
                        step={1}
                        defaultValue={24}
                        compact
                        value={wandThreshold}
                        onChange={(v) => setWandThreshold(Math.round(v))}
                      />
                    </div>
                    <button
                      type="button"
                      className={`pill-toggle ${wandSampleMerged ? "is-active" : ""}`}
                      aria-pressed={wandSampleMerged}
                      onClick={() => setWandSampleMerged((v) => !v)}
                    >
                      Sample Merged
                    </button>
                  </div>
                )}

                {tool === "crop" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Crop</span>
                    <div className="segmented-mini" role="group" aria-label="Crop aspect ratio">
                      {(["free", "1:1", "4:3", "16:9"] as const).map((ar) => (
                        <button
                          key={ar}
                          type="button"
                          className={cropAspect === ar ? "is-active" : ""}
                          onClick={() => setCropAspect(ar)}
                        >
                          {ar === "free" ? "Free" : ar}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className={`pill-toggle ${cropDeletePixels ? "is-warn-active" : ""}`}
                      aria-pressed={cropDeletePixels}
                      onClick={() => setCropDeletePixels((v) => !v)}
                    >
                      {cropDeletePixels ? "Trim Pixels" : "Non-Destructive"}
                    </button>
                    {cropRect && (() => {
                      const isExp =
                        cropRect.x < 0 ||
                        cropRect.y < 0 ||
                        cropRect.x + cropRect.width > doc.width ||
                        cropRect.y + cropRect.height > doc.height;
                      return (
                        <>
                          {isExp ? (
                            <>
                              <button
                                type="button"
                                className="studio-pill-btn is-accent"
                                disabled={busyCmd}
                                onClick={() => void handleOfflineGenerativeExpand()}
                                title="Instantly outpaint expanded borders offline with pure-Rust PatchMatch"
                              >
                                Expand Offline (Rust)
                              </button>
                              <button
                                type="button"
                                className="studio-pill-btn"
                                disabled={busyCmd}
                                onClick={() => void handleCommitCrop()}
                                title="Expand canvas and open Inline MCP Generative Fill for prompt-guided outpainting"
                              >
                                Expand + MCP AI…
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="studio-pill-btn is-accent"
                              disabled={busyCmd}
                              onClick={() => void handleCommitCrop()}
                            >
                              Apply
                            </button>
                          )}
                          <button
                            type="button"
                            className="pill-toggle"
                            onClick={handleCancelCrop}
                          >
                            Cancel
                          </button>
                        </>
                      );
                    })()}
                  </div>
                )}

                {tool === "pen" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name tabular">
                      Pen · {draftPathPoints.length} pts
                    </span>
                    {draftPathPoints.length >= 2 && (
                      <>
                        <button
                          type="button"
                          className="studio-pill-btn is-accent"
                          disabled={busyCmd}
                          onClick={() => void handleCommitPath(true)}
                        >
                          Closed Path
                        </button>
                        <button
                          type="button"
                          className="studio-pill-btn"
                          disabled={busyCmd}
                          onClick={() => void handleCommitPath(false)}
                        >
                          Open Path
                        </button>
                      </>
                    )}
                    {draftPathPoints.length > 0 && (
                      <button
                        type="button"
                        className="pill-toggle"
                        onClick={() => {
                          setDraftPathPoints([]);
                          controllerRef.current?.setDraftPathPoints([]);
                        }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                )}

                {tool === "eyedropper" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Eyedropper</span>
                    <div className="segmented-mini" role="group" aria-label="Sample scope">
                      <button
                        type="button"
                        className={sampleScope === "merged" ? "is-active" : ""}
                        onClick={() => setSampleScope("merged")}
                      >
                        Merged
                      </button>
                      <button
                        type="button"
                        className={sampleScope === "layer" ? "is-active" : ""}
                        onClick={() => setSampleScope("layer")}
                      >
                        Layer
                      </button>
                    </div>
                    {sampledColor ? (
                      <div className="sample-chip tabular">
                        <span
                          className="sample-swatch"
                          style={{ backgroundColor: sampledColor.srgbHex }}
                        />
                        <span>{sampledColor.srgbHex.toUpperCase()}</span>
                        {sampledColor.outOfGamut && (
                          <span className="gamut-warn">Out of sRGB</span>
                        )}
                      </div>
                    ) : (
                      <span className="inline-label">Click canvas to sample</span>
                    )}
                  </div>
                )}

                {(tool === "rect-select" || tool === "ellipse-select") && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Marquee</span>
                    <div className="segmented-mini" role="group" aria-label="Marquee shape">
                      <button
                        type="button"
                        className={tool === "rect-select" ? "is-active" : ""}
                        onClick={() => setTool("rect-select")}
                      >
                        Rect
                      </button>
                      <button
                        type="button"
                        className={tool === "ellipse-select" ? "is-active" : ""}
                        onClick={() => setTool("ellipse-select")}
                      >
                        Ellipse
                      </button>
                    </div>
                    <div className="segmented-mini" role="group" aria-label="Selection boolean mode">
                      {(["replace", "add", "subtract", "intersect"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={effectiveSelectionMode === m}
                          className={`${effectiveSelectionMode === m ? "is-active" : ""} ${
                            selectionModOverridden && effectiveSelectionMode === m ? "is-mod-override" : ""
                          }`}
                          title={
                            m === "replace"
                              ? "New selection"
                              : m === "add"
                              ? "Add to selection (⇧)"
                              : m === "subtract"
                              ? "Subtract from selection (⌥)"
                              : "Intersect selection (⇧⌥)"
                          }
                          onClick={() => setSelectionMode(m)}
                        >
                          {m === "replace" ? "New" : m === "add" ? "+ Add" : m === "subtract" ? "− Sub" : "∩ Int"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {(tool === "lasso" || tool === "poly-lasso" || tool === "magnetic-lasso") && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Lasso</span>
                    <div className="segmented-mini" role="group" aria-label="Lasso style">
                      <button
                        type="button"
                        aria-pressed={tool === "lasso"}
                        className={tool === "lasso" ? "is-active" : ""}
                        onClick={() => setTool("lasso")}
                      >
                        Freehand
                      </button>
                      <button
                        type="button"
                        aria-pressed={tool === "poly-lasso"}
                        className={tool === "poly-lasso" ? "is-active" : ""}
                        onClick={() => setTool("poly-lasso")}
                      >
                        Polygonal
                      </button>
                      <button type="button" aria-pressed={tool === "magnetic-lasso"}
                        onClick={() => setTool("magnetic-lasso")}>Magnetic</button>
                    </div>
                    {tool === "magnetic-lasso" && <>
                      <div className="context-slider-slot">
                        <StudioSlider id="opt-magnetic-radius" label="Width" min={1} max={48} step={1}
                          defaultValue={12} unit="px" compact value={Math.min(48, edgeRadius)}
                          onChange={v => setEdgeRadius(Math.round(v))} />
                      </div>
                      <span className="inline-label" role="status">{guideStatus === "ready" ?
                        "Trace an edge · Release to close" : guideStatus === "loading" ? "Reading edges…" : "Edges unavailable"}</span>
                    </>}
                    <div className="segmented-mini" role="group" aria-label="Selection boolean mode">
                      {(["replace", "add", "subtract", "intersect"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={effectiveSelectionMode === m}
                          className={`${effectiveSelectionMode === m ? "is-active" : ""} ${
                            selectionModOverridden && effectiveSelectionMode === m ? "is-mod-override" : ""
                          }`}
                          title={
                            m === "replace"
                              ? "New selection"
                              : m === "add"
                              ? "Add to selection (⇧)"
                              : m === "subtract"
                              ? "Subtract from selection (⌥)"
                              : "Intersect selection (⇧⌥)"
                          }
                          onClick={() => setSelectionMode(m)}
                        >
                          {m === "replace" ? "New" : m === "add" ? "+ Add" : m === "subtract" ? "− Sub" : "∩ Int"}
                        </button>
                      ))}
                    </div>
                    {tool === "poly-lasso" && (
                      <span className="inline-label">Click vertices · Enter or double-click closes</span>
                    )}
                  </div>
                )}

                {tool === "bucket" && (
                  <div className="glass-island context-pill">
                    <div className="segmented-mini" role="group" aria-label="Fill tool mode">
                      <button type="button" className="is-active" onClick={() => setTool("bucket")}>
                        Bucket
                      </button>
                      <button type="button" onClick={() => setTool("gradient")}>
                        Gradient
                      </button>
                    </div>
                    <div className="context-slider-slot">
                      <StudioSlider
                        id="opt-bucket-tolerance"
                        label="Tol"
                        min={0}
                        max={200}
                        step={1}
                        defaultValue={24}
                        compact
                        value={bucketTolerance}
                        onChange={(v) => setBucketTolerance(Math.round(v))}
                      />
                    </div>
                    <button
                      type="button"
                      className={`pill-toggle ${bucketSampleMerged ? "is-active" : ""}`}
                      aria-pressed={bucketSampleMerged}
                      onClick={() => setBucketSampleMerged((v) => !v)}
                    >
                      All Layers
                    </button>
                    <button
                      type="button"
                      className="color-pill-trigger"
                      onClick={() => {
                        closeAllPopovers("color");
                        setColorPickerOpen((v) => !v);
                      }}
                      aria-label={`Fill color ${brushColor}`}
                    >
                      <span className="color-pill-dot" style={{ backgroundColor: brushColor }} />
                      <span className="tabular">{brushColor.toUpperCase()}</span>
                    </button>
                  </div>
                )}

                {tool === "gradient" && (
                  <div className="glass-island context-pill">
                    <div className="segmented-mini" role="group" aria-label="Fill tool mode">
                      <button type="button" onClick={() => setTool("bucket")}>
                        Bucket
                      </button>
                      <button type="button" className="is-active" onClick={() => setTool("gradient")}>
                        Gradient
                      </button>
                    </div>
                    <div className="segmented-mini" role="group" aria-label="Gradient shape">
                      {(["linear", "radial", "bilinear", "conical"] as const).map((sh) => (
                        <button
                          key={sh}
                          type="button"
                          className={gradientShape === sh ? "is-active" : ""}
                          onClick={() => setGradientShape(sh)}
                        >
                          {sh === "linear" ? "Linear" : sh === "radial" ? "Radial" : sh === "bilinear" ? "Mirror" : "Angle"}
                        </button>
                      ))}
                    </div>
                    <div className="segmented-mini" role="group" aria-label="Gradient stops">
                      <button
                        type="button"
                        className={gradientMode === "fg-bg" ? "is-active" : ""}
                        onClick={() => setGradientMode("fg-bg")}
                      >
                        FG→BG
                      </button>
                      <button
                        type="button"
                        className={gradientMode === "fg-transparent" ? "is-active" : ""}
                        onClick={() => setGradientMode("fg-transparent")}
                      >
                        FG→Clear
                      </button>
                    </div>
                    <button
                      type="button"
                      className={`pill-toggle ${gradientReverse ? "is-active" : ""}`}
                      aria-pressed={gradientReverse}
                      onClick={() => setGradientReverse((v) => !v)}
                    >
                      Rev
                    </button>
                  </div>
                )}

                {tool === "text" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Type</span>
                    <span className="inline-label">Click canvas to place · double-click any text to edit live</span>
                  </div>
                )}

                {tool === "zoom" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Zoom</span>
                    <div className="segmented-mini" role="group" aria-label="Zoom click direction">
                      <button
                        type="button"
                        aria-pressed={effectiveZoomMode === "in"}
                        className={`${effectiveZoomMode === "in" ? "is-active" : ""} ${
                          zoomModOverridden && effectiveZoomMode === "in" ? "is-mod-override" : ""
                        }`}
                        title="Zoom In on click (hold ⌥ to flip)"
                        onClick={() => setZoomMode("in")}
                      >
                        + In
                      </button>
                      <button
                        type="button"
                        aria-pressed={effectiveZoomMode === "out"}
                        className={`${effectiveZoomMode === "out" ? "is-active" : ""} ${
                          zoomModOverridden && effectiveZoomMode === "out" ? "is-mod-override" : ""
                        }`}
                        title="Zoom Out on click (hold ⌥ to flip)"
                        onClick={() => setZoomMode("out")}
                      >
                        − Out
                      </button>
                    </div>
                    <button
                      type="button"
                      className="pill-toggle"
                      title="Fit canvas to window (⌘0)"
                      onClick={() => controllerRef.current?.fitToViewport()}
                    >
                      Fit
                    </button>
                    <button
                      type="button"
                      className="pill-toggle"
                      title="Actual 100% pixels (⌘1)"
                      onClick={() => controllerRef.current?.setActualPixels()}
                    >
                      100%
                    </button>
                    <span className="inline-label">Drag L/R to scrub · ⌥ flips +/−</span>
                  </div>
                )}

                {tool === "hand" && (
                  <div className="glass-island context-pill">
                    <span className="context-tool-name">Hand</span>
                    <button
                      type="button"
                      className="pill-toggle"
                      title="Fit canvas to window (⌘0)"
                      onClick={() => controllerRef.current?.fitToViewport()}
                    >
                      Fit
                    </button>
                    <button
                      type="button"
                      className="pill-toggle"
                      title="Actual 100% pixels (⌘1)"
                      onClick={() => controllerRef.current?.setActualPixels()}
                    >
                      100%
                    </button>
                    {(viewRotationDeg !== 0 || viewMirroredX) && (
                      <button
                        type="button"
                        className="pill-toggle is-active"
                        title="Reset canvas rotation and mirror (⌥0)"
                        onClick={() => {
                          setViewRotationDeg(0);
                          setViewMirroredX(false);
                        }}
                      >
                        Reset View
                      </button>
                    )}
                    <span className="inline-label">Drag to pan · ⌥+Scroll zooms</span>
                  </div>
                )}
                  </>
                )}
                  {/* Inline On-Canvas AI Generative Bar (keyed per document so previews cannot leak across tabs!) */}
                  <InlineAiBar
                    key={doc?.document ?? "none"}
                    open={inlineAiOpen}
                    hideCollapsedLauncher={hasActiveSelection}
                    doc={doc}
                    activeLayer={activeLayer}
                    servers={mcpServers}
                    initialScope={inlineAiScope}
                    onToggleOpen={(next) => {
                      if (!next) setInlineAiScope(null);
                      setInlineAiOpen(next);
                    }}
                    onOpenFullStudio={(srvId) => {
                      setMcpInitialTarget(srvId ? { serverId: srvId } : null);
                      setDialogs({ mcpOpen: true });
                    }}
                    onInsertAssetAsLayer={handleInsertMcpAssetAsLayer}
                    onDiscardLayer={(id) => handleDeleteLayer(id, true)}
                    onClearSelection={() => {
                      if (hasActiveSelection) return handleSelectAction("select.clear");
                    }}
                    onTogglePreviewVisibility={(layerId, visible) =>
                      handleToggleVisibility(layerId, visible)
                    }
                    onOpenAssetAsDocument={(asset) => void handleOpenMcpAssetAsDocument(asset)}
                    onLiveProgressChange={setInlineAiProgress}
                  />
                </div>
              </div>
              );
            })()}

            {/* Floating Bottom-Left Zoom & Specs Pill */}
            {doc && panelVisibility.zoomPill && (
              <div className="canvas-zoom-hud" role="group" aria-label="Canvas zoom and specs">
                <button
                  type="button"
                  className="icon-btn zoom-hud-btn"
                  aria-label="Zoom out"
                  title="Zoom out"
                  onClick={() => controllerRef.current?.stepZoom(-1)}
                >
                  <Minus size={13} weight="bold" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="zoom-hud-pct tabular"
                  title="Reset to 100% actual pixels (⌘1)"
                  onClick={() => controllerRef.current?.setActualPixels()}
                >
                  {Math.round(viewport.zoom * 100)}%
                </button>
                <button
                  type="button"
                  className="icon-btn zoom-hud-btn"
                  aria-label="Zoom in"
                  title="Zoom in"
                  onClick={() => controllerRef.current?.stepZoom(1)}
                >
                  <Plus size={13} weight="bold" aria-hidden="true" />
                </button>
                <span className="zoom-hud-sep" aria-hidden="true" />
                <button
                  type="button"
                  className="zoom-hud-fit"
                  title="Fit document to window (⌘0)"
                  onClick={() => controllerRef.current?.fitToViewport()}
                >
                  Fit
                </button>
                <button
                  type="button"
                  className={`zoom-hud-fit ${viewMirroredX ? "is-active-chip" : ""}`}
                  title="Mirror Canvas View Horizontally (View-Only)"
                  onClick={() => setViewMirroredX((m) => !m)}
                >
                  ⇄
                </button>
                {(viewRotationDeg !== 0 || viewMirroredX) && (
                  <button
                    type="button"
                    className="zoom-hud-fit is-active-chip tabular"
                    title="Reset Canvas View Rotation & Mirror (⌥0)"
                    onClick={() => {
                      setViewRotationDeg(0);
                      setViewMirroredX(false);
                    }}
                  >
                    {viewRotationDeg !== 0 ? `${Math.round(viewRotationDeg)}°` : "Mirrored"}
                  </button>
                )}
                <span className="zoom-hud-sep" aria-hidden="true" />
                <span className="zoom-hud-meta tabular" title={lastCheckpointNote ?? undefined}>
                  {doc.width}×{doc.height} ·{" "}
                  {doc.precision.startsWith("half")
                    ? "16f HDR"
                    : doc.precision.startsWith("float")
                    ? "32f HDR"
                    : doc.precision.startsWith("u32")
                    ? "32-bit"
                    : doc.precision.startsWith("u16")
                    ? "16-bit"
                    : "8-bit"}
                  {checkpointsRef.current.written.get(checkpointKey(doc))?.revision === doc.revision && doc.dirty ? " · Backed up" : ""}
                </span>
              </div>
            )}

            {doc &&
              (blurPreview ||
                activeLayer?.showMask ||
                backdrop !== "checker" ||
                doc.warnings.length > 0 ||
                focusMode) && (
                <div className="viewport-badge-stack">
                  {backdrop !== "checker" && (
                    <button
                      type="button"
                      className="view-pill"
                      onClick={() => setBackdrop("checker")}
                    >
                      Inspect edges ({backdrop}) — view-only · Reset
                    </button>
                  )}
                  {focusMode && (
                    <button
                      type="button"
                      className="view-pill"
                      onClick={() => setFocusMode(false)}
                    >
                      Focus Mode · {targetBreadcrumb} (Show Docks)
                    </button>
                  )}
                  {blurPreview && (
                    <div className="view-pill is-accent inline-pill-actions">
                      <span>Live Effect Preview</span>
                      <button
                        type="button"
                        className={`btn btn-ghost btn-xs ${splitCompareActive ? "is-active-chip" : ""}`}
                        onClick={handleToggleSplitCompare}
                        title="Toggle Before/After Split Wipe (\)"
                      >
                        <SplitHorizontal size={12} aria-hidden="true" />
                        Split
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void handleCommitBlurPreview()}
                      >
                        Apply
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => void handleAbortBlurPreview()}
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                  {activeLayer?.showMask && (
                    <button
                      type="button"
                      className="view-pill is-accent"
                      onClick={() =>
                        void handleToggleShowMask(activeLayer.id, false)
                      }
                    >
                      Mask-only view ({activeLayer.name}) · Exit
                    </button>
                  )}
                  {doc.warnings.length > 0 && (
                    <button
                      type="button"
                      className="view-pill is-warning"
                      onClick={() => setDialogs({ compatOpen: true })}
                    >
                      Compatibility ({doc.warnings.length} warning
                      {doc.warnings.length === 1 ? "" : "s"})
                    </button>
                  )}
                </div>
              )}

            {/* Floating Right Glass Inspector Island (when document open & not Focus Mode) */}
            {!focusMode && doc && panelVisibility.inspector && (
              <div
                className="floating-inspector-shell"
                style={{ width: `${prefs.inspectorWidth}px` }}
              >
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize inspector dock"
                  aria-valuemin={260}
                  aria-valuemax={480}
                  aria-valuenow={prefs.inspectorWidth}
                  tabIndex={0}
                  className="splitter-v floating-splitter-v"
                  onPointerDown={startInspectorResize}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowLeft") {
                      e.preventDefault();
                      updatePrefs((p) => ({
                        ...p,
                        inspectorWidth: Math.min(480, p.inspectorWidth + 16),
                      }));
                    } else if (e.key === "ArrowRight") {
                      e.preventDefault();
                      updatePrefs((p) => ({
                        ...p,
                        inspectorWidth: Math.max(260, p.inspectorWidth - 16),
                      }));
                    }
                  }}
                />

                <aside
                  ref={inspectorDockRef}
                  className="inspector-dock floating-inspector-island"
                  aria-label="Properties and Layers"
                >
                  <div
                    ref={(el) => {
                      regionRefs.current[3] = el;
                    }}
                    tabIndex={-1}
                    className="inspector-top scroller"
                    style={{ flexBasis: `${prefs.propertiesSplitPct}%` }}
                  >
                    {activeTab?.smartParent && (
                      <section className="inspector-section" aria-label={activeTab.smartParent.mask ? "Editing filter mask" : "Editing Smart Object contents"}>
                        <strong>{activeTab.smartParent.mask ? "Filter Mask" : "Smart Object Contents"}</strong>
                        <div className="meta-dim" style={{ margin: "6px 0" }}>
                          {contentsParent && activeTab.smartParent.mask
                            ? `Paint black to hide filters and white to reveal them. Save to update “${contentsParent.snapshot.name}”.`
                            : contentsParent ? `Save to update shared instances in “${contentsParent.snapshot.name}”.`
                            : "The parent is closed. Save these contents as a separate project."}
                        </div>
                        <div className="blur-actions">
                          <button type="button" className="btn btn-primary" disabled={busyCmd} onClick={() => void handleSaveProject()}>
                            {contentsParent ? "Update Parent" : "Save Project…"}
                          </button>
                          {contentsParent && (
                            <button type="button" className="btn btn-secondary"
                              onClick={() => switchActiveTab(contentsParent.snapshot.document)}>View Parent</button>
                          )}
                        </div>
                      </section>
                    )}
                    <section className="inspector-section" aria-label="Target properties">
                      <div className="section-header">
                        <h2 className="section-title">
                          {activeLayer ? "Properties" : "Canvas"}
                        </h2>
                        {activeLayer ? (
                          <span
                            className={`target-chip ${isTargetMask ? "is-mask" : ""}`}
                          >
                            {isMultiSelect
                              ? `${selectedLayers.length} items`
                              : isTargetMask
                              ? "Mask"
                              : activeLayer.kind === "group"
                              ? "Group"
                              : "Pixels"}
                          </span>
                        ) : (
                          <span className="target-chip">Nothing selected</span>
                        )}
                      </div>

                      {activeLayer ? (
                        <div className="breadcrumb-box" aria-live="polite">
                          {targetBreadcrumb}
                        </div>
                      ) : (
                        <div className="canvas-empty-props">
                          <div className="breadcrumb-box tabular">
                            {doc.width} × {doc.height} px · {Math.round(doc.resolutionX ?? 300)} ppi
                          </div>
                          <p className="field-hint" style={{ margin: "4px 0 8px" }}>
                            {doc.colorProfile?.name ?? "sRGB"} · Click a layer on canvas or in
                            Layers to edit, or press <kbd>Esc</kbd> anytime to clear selection.
                          </p>
                          <button
                            type="button"
                            className="pill-toggle"
                            onClick={() => setDialogs({ canvasSizeOpen: true })}
                          >
                            Canvas Size &amp; Resolution…
                          </button>
                        </div>
                      )}

                      {activeLayer && (
                        <>
                          <div className="control-row">
                            <label htmlFor="prop-blend" className="field-label">
                              Blend
                            </label>
                            <BlendModePicker
                              id="prop-blend"
                              value={activeLayer.mode ?? "normal"}
                              mixed={mixedMode}
                              options={availableBlendModes}
                              disabled={busyCmd}
                              onSelect={(mode) => void handleSetBlendMode(mode)}
                              onHoverPreview={handleBlendModeHover}
                            />
                          </div>

                          <StudioSlider
                            id="prop-opacity"
                            label="Opacity"
                            min={0}
                            max={1}
                            step={0.01}
                            defaultValue={1}
                            value={displayedOpacity}
                            formatValue={(v) =>
                              mixedOpacity && opacityDraft === null
                                ? "—"
                                : `${Math.round(v * 100)}%`
                            }
                            disabled={busyCmd}
                            requireDrag={selectedIds.length > 1}
                            onChange={(v) => void handleOpacityChange(v)}
                            onEnd={() => void commitOpacityGesture()}
                            onCancel={() => void cancelOpacityGesture()}
                          />

                          {opacityDraft !== null && (
                            <div className="scrub-hint">
                              Scrubbing live · Release to commit or <kbd>Esc</kbd> to cancel
                            </div>
                          )}

                          {/* Icon-Led Quick Property Actions (replaces raw checkboxes!) */}
                          <div className="prop-quick-strip">
                            <button
                              type="button"
                              className={`pill-toggle ${isActiveLocked ? "is-active" : ""}`}
                              aria-pressed={isActiveLocked}
                              disabled={busyCmd || (!!activeLayer.smartObject && !isTargetMask)}
                              onClick={() =>
                                void handleSetLockContent(
                                  activeLayer.id,
                                  isTargetMask ? "mask" : "layer",
                                  !isActiveLocked
                                )
                              }
                              title={`Lock ${isTargetMask ? "mask" : "layer"} pixels`}
                            >
                              {isActiveLocked ? (
                                <LockSimple size={13} weight="fill" aria-hidden="true" />
                              ) : (
                                <LockSimpleOpen size={13} weight="regular" aria-hidden="true" />
                              )}
                              <span>{isActiveLocked ? "Locked" : "Lock"}</span>
                            </button>
                            <button
                              type="button"
                              className="pill-toggle"
                              disabled={busyCmd}
                              onClick={() => void handleAlignCenter()}
                              title="Center active layer on canvas"
                            >
                              <AlignCenterHorizontalSimple size={13} weight="regular" aria-hidden="true" />
                              <span>Center</span>
                            </button>
                            <span className="prop-bounds-tag tabular">
                              {activeLayer.width}×{activeLayer.height}
                            </span>
                          </div>

                          {(activeLayerSmaller ||
                            (activeLayer.kind === "layer" &&
                              activeLayer.hasAlpha === false)) && (
                            <div className="prop-helper-strip">
                              {activeLayerSmaller && (
                                <button
                                  type="button"
                                  className="pill-toggle"
                                  disabled={busyCmd}
                                  onClick={() =>
                                    void handleExpandLayerToCanvas(activeLayer.id)
                                  }
                                  title="Expand layer boundaries to match the full canvas"
                                >
                                  <ArrowsOut size={12} aria-hidden="true" />
                                  <span>Expand to Canvas</span>
                                </button>
                              )}
                              {activeLayer.kind === "layer" &&
                                activeLayer.hasAlpha === false && (
                                  <button
                                    type="button"
                                    className="pill-toggle"
                                    disabled={busyCmd}
                                    onClick={() =>
                                      void handleAddAlphaChannel(activeLayer.id)
                                    }
                                    title="Allow transparent pixels on this layer"
                                  >
                                    <Checkerboard size={12} aria-hidden="true" />
                                    <span>Enable Transparency</span>
                                  </button>
                                )}
                            </div>
                          )}

                          {activeLayer.hasMask && (
                            <div className="mask-controls">
                              <button
                                type="button"
                                className={`pill-toggle ${activeLayer.showMask ? "is-active" : ""}`}
                                disabled={busyCmd}
                                onClick={() =>
                                  void handleToggleShowMask(
                                    activeLayer.id,
                                    !activeLayer.showMask
                                  )
                                }
                              >
                                <Eye size={13} weight="regular" aria-hidden="true" />
                                <span>{activeLayer.showMask ? "Exit Mask" : "Inspect"}</span>
                              </button>
                              <button
                                type="button"
                                className={`pill-toggle ${activeLayer.maskApplied === false ? "is-warn-active" : ""}`}
                                disabled={busyCmd}
                                onClick={() =>
                                  void handleToggleDisableMask(
                                    activeLayer.id,
                                    activeLayer.maskApplied !== false
                                  )
                                }
                              >
                                <EyeSlash size={13} weight="regular" aria-hidden="true" />
                                <span>{activeLayer.maskApplied === false ? "Enable" : "Mute"}</span>
                              </button>
                              <button
                                type="button"
                                className="icon-btn mini-btn"
                                aria-label="Discard layer mask"
                                title="Discard mask without applying"
                                disabled={busyCmd}
                                onClick={() =>
                                  void handleDeleteMask(activeLayer.id, false)
                                }
                              >
                                <Trash size={13} weight="regular" aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </section>

                    {activeLayer && activeAiLayerRecipe && (
                      <AiLayerInspectorCard
                        layer={activeLayer}
                        recipe={activeAiLayerRecipe}
                        servers={mcpServers}
                        busy={busyCmd}
                        onRegenerate={handleRegenerateAiLayer}
                        onSelectVariation={handleSelectAiVariation}
                        onOpenInStudio={(srvId, toolName) => {
                          setMcpInitialTarget({ serverId: srvId, toolName });
                          setDialogs({ mcpOpen: true });
                        }}
                      />
                    )}

                    {activeLayer?.kind === "text" && (
                      <><button className="pill-toggle" onClick={()=>setStudioTool("layer.typeStyles")}>Character &amp; paragraph styles…</button>
                      <TextInspector
                        layer={activeLayer}
                        availableFonts={availableFonts}
                        busy={busyCmd}
                        onUpdateText={(params) => void handleUpdateText(params)}
                        onAddDropShadow={() => void handleAddDropShadow()}
                      /></>
                    )}

                    {activeLayer?.shape && (
                      <ShapeInspector
                        layer={activeLayer}
                        shape={activeLayer.shape}
                        busy={busyCmd}
                        onUpdateShape={(patch) =>
                          void handleUpdateShape(activeLayer.id, patch)
                        }
                        onAddDropShadow={() => void handleAddDropShadow()}
                      />
                    )}

                    {activeLayer?.smartObject && doc && (
                      <SmartObjectInspector
                        key={activeLayer.id}
                        layer={activeLayer}
                        busy={busyCmd || !!blurPreview}
                        replacements={destinations.filter((tab) => !tab.smartParent && !tab.snapshot.compatibility?.protectedOpen)
                          .map(({ snapshot }) => ({ key: checkpointKey(snapshot), name: snapshot.name }))}
                        onReplace={(key) => {
                          const from = destinations.find((tab) => checkpointKey(tab.snapshot) === key)?.snapshot;
                          const object = activeLayer.smartObject;
                          if (from && object) void runWorkflowEdit("smart.apply", {
                            objectId: object.id, version: object.version, sourceDocument: from.document,
                            sourceIncarnation: from.incarnation, sourceRevision: from.revision, replace: true,
                          }).catch(workflowError);
                        }}
                        count={flattenLayers(doc.layers).filter(({ layer }) => layer.smartObject?.id === activeLayer.smartObject?.id).length}
                        onEdit={() => void openSmartContents(activeLayer).catch(workflowError)}
                        onCopy={(independent) => smartAction(independent ? "smart.copy" : "layer.duplicate")}
                        onResize={(width, height) => void runWorkflowEdit("smart.resize", {
                          layerId: activeLayer.id, width, height,
                        }).catch(workflowError)}
                        onRasterize={() => smartAction("smart.rasterize")}
                      />
                    )}

                    {activeLayer?.fillSource && (
                      <div className="comp-panel">
                        <strong>{activeLayer.fillSource.kind === "solid" ? "Solid Color" :
                          activeLayer.fillSource.kind === "gradient" ? "Gradient Fill" : "Pattern Fill"}</strong>
                        <div className="btn-group">
                          <button type="button" className="btn btn-secondary" disabled={busyCmd}
                            onClick={() => runWorkflowCommand("fill.edit")}>Edit fill…</button>
                          <button type="button" className="text-btn" disabled={busyCmd}
                            onClick={() => runWorkflowCommand("fill.rasterize")}>Rasterize</button>
                        </div>
                      </div>
                    )}
                    {activeLayer && !activeLayer.fillSource && !activeLayer.smartObject && (activeLayer.kind === "link" || activeLayer.kind === "layer") && !activeLayer.shape && (
                      <LinkLayerInspector
                        layer={activeLayer}
                        busy={busyCmd}
                        onSetTransform={(id, sx, sy, resample) =>
                          void handleSetTransform(id, sx, sy, resample)
                        }
                        onRepairLink={(id) => void handleRepairLink(id)}
                      />
                    )}

                    {activeLayer && (
                      <SmartFilterControls
                        layer={activeLayer}
                        selected={selectedFilter}
                        busy={busyCmd || !!blurPreview}
                        hasSelection={hasSelection}
                        onSelect={(id) => setTabs((prev) => prev.map((tab) => tab.snapshot.document === doc.document
                          ? { ...tab, selectedFilterId: id } : tab))}
                        onEditMask={() => void openSmartContents(activeLayer, true).catch(workflowError)}
                        onEdit={(command, args) => void runWorkflowEdit(command, args).catch(workflowError)}
                      />
                    )}
                    <EffectsInspector
                      layer={activeLayer}
                      selectedFilter={selectedFilter}
                      activePreviewId={blurPreview?.previewId ?? null}
                      previewLayerId={blurPreview?.layerId ?? null}
                      previewLayerName={
                        blurPreview
                          ? findLayerById(doc.layers, blurPreview.layerId)?.name ?? null
                          : null
                      }
                      previewOperation={blurPreview?.operation ?? null}
                      previewProperties={blurPreview?.properties ?? null}
                      splitCompareActive={splitCompareActive}
                      histogram={histogram}
                      busy={busyCmd}
                      onRefreshHistogram={() => void handleRefreshHistogram()}
                      onToggleSplitCompare={handleToggleSplitCompare}
                      onStartPreview={(layerId, op, name, props) =>
                        void handleStartEffectPreview(layerId, op, name, props)
                      }
                      onUpdatePreview={handleUpdateEffectPreview}
                      onCommitPreview={() => void handleCommitBlurPreview()}
                      onAbortPreview={() => void handleAbortBlurPreview()}
                      onReviseFilter={(layerId, filterId, props) =>
                        void handleReviseFilter(layerId, filterId, props)
                      }
                      onClearSelectedFilter={() => {
                        if (!doc) return;
                        setTabs((prev) =>
                          prev.map((t) =>
                            t.snapshot.document === doc.document
                              ? { ...t, selectedFilterId: null }
                              : t
                          )
                        );
                      }}
                    />
                  </div>

                  {/* Accessible Horizontal Properties / Layers Splitter */}
                  <div
                    role="separator"
                    aria-orientation="horizontal"
                    aria-label="Resize properties and layers split"
                    aria-valuemin={22}
                    aria-valuemax={72}
                    aria-valuenow={prefs.propertiesSplitPct}
                    tabIndex={0}
                    className="splitter-h"
                    onPointerDown={startVerticalSplitResize}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowUp") {
                        e.preventDefault();
                        updatePrefs((p) => ({
                          ...p,
                          propertiesSplitPct: Math.max(22, p.propertiesSplitPct - 4),
                        }));
                      } else if (e.key === "ArrowDown") {
                        e.preventDefault();
                        updatePrefs((p) => ({
                          ...p,
                          propertiesSplitPct: Math.min(72, p.propertiesSplitPct + 4),
                        }));
                      }
                    }}
                  />

                  <div
                    ref={(el) => {
                      regionRefs.current[4] = el;
                    }}
                    tabIndex={-1}
                    className="inspector-bottom"
                  >
                    <div className="layers-header">
                      <div className="segmented-mini" role="tablist" aria-label="Inspector bottom panels">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={bottomTab === "layers"}
                          className={bottomTab === "layers" ? "is-active" : ""}
                          onClick={() => setBottomTab("layers")}
                        >
                          Layers
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={bottomTab === "paths"}
                          className={bottomTab === "paths" ? "is-active" : ""}
                          onClick={() => setBottomTab("paths")}
                        >
                          Paths ({doc?.paths?.length ?? 0})
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={bottomTab === "history"}
                          className={bottomTab === "history" ? "is-active" : ""}
                          onClick={() => setBottomTab("history")}
                        >
                          History
                        </button>
                        <button type="button" role="tab" aria-selected={bottomTab === "comps"}
                          title="Layer Comps" className={bottomTab === "comps" ? "comp-tab is-active" : "comp-tab"}
                          onClick={() => setBottomTab("comps")}>Comps</button>
                      </div>
                      {prefs.inspectorWidth >= 335 && <span className="meta-dim tabular">Rev {doc.revision}</span>}
                    </div>
                    <div
                      className="layers-scroll scroller"
                      onClick={(e) => {
                        if (e.target === e.currentTarget) {
                          handleClearLayerSelection();
                        }
                      }}
                    >
                      {bottomTab === "layers" ? (
                        <LayerTree
                          onEditFill={layer => { if (layer.fillSource) void startFill(layer.fillSource.kind, layer).catch(workflowError); }}
                          onEditSmartObject={(layer) => void openSmartContents(layer).catch(workflowError)}
                          expectedSession={doc?.session ?? ""}
                          documentId={doc?.document ?? null}
                          incarnation={doc?.incarnation ?? 0}
                          revision={doc?.revision ?? 0}
                          docWidth={doc?.width}
                          docHeight={doc?.height}
                          layers={doc?.layers ?? []}
                          target={activeTarget}
                          selectedIds={selectedIds}
                          selectedFilterId={activeTab?.selectedFilterId ?? null}
                          disabled={busyCmd}
                          onSelectTarget={handleSelectTarget}
                          onToggleVisibility={(id, vis) =>
                            void handleToggleVisibility(id, vis)
                          }
                          onRenameLayer={(id, next) => void handleRenameLayer(id, next)}
                          onReorderLayer={(id, dir) => void handleReorderLayer(id, dir)}
                          onMoveLayerTo={(id, parentId, idx) =>
                            void handleMoveLayerTo(id, parentId, idx)
                          }
                          onDuplicateLayer={(id) => void handleDuplicateLayer(id)}
                          onDeleteLayer={(id) => void handleDeleteLayer(id)}
                          onExpandLayerToCanvas={(id) =>
                            void handleExpandLayerToCanvas(id)
                          }
                          onToggleFilterVisible={(layerId, filterId, vis) =>
                            void handleToggleFilterVisible(layerId, filterId, vis)
                          }
                          onRemoveFilter={(layerId, filterId) =>
                            void handleRemoveFilter(layerId, filterId)
                          }
                          onSelectFilter={(layerId, fx) => {
                            if (!doc) return;
                            setTabs((prev) =>
                              prev.map((t) =>
                                t.snapshot.document === doc.document
                                  ? {
                                      ...t,
                                      target: { layerId, component: "layer" },
                                      selectedIds: [layerId],
                                      selectedFilterId: fx.id,
                                    }
                                  : t
                              )
                            );
                          }}
                          onOpenContextMenu={(clientX, clientY, layerId) => {
                            closeAllPopovers("layerMenu");
                            setLayerContextMenu({ clientX, clientY, layerId });
                          }}
                          onSelectLayerAlpha={(layerId, mode, fromMask) =>
                            void handleSelectLayerAlpha(layerId, mode, fromMask)
                          }
                          onToggleShowMask={(layerId, show) =>
                            void handleToggleShowMask(layerId, show)
                          }
                          onToggleDisableMask={(layerId, disabled) =>
                            void handleToggleDisableMask(layerId, disabled)
                          }
                          onDeleteMask={(layerId) => void handleDeleteMask(layerId, false)}
                          onSoloLayer={(layerId) => void handleSoloLayer(layerId)}
                          onToggleClipping={(layerId, clipped) =>
                            void handleToggleClipping(layerId, clipped)
                          }
                          onOpenLayerStyles={(layerId) => setLayerStylesTargetId(layerId)}
                          renameRequest={layerRenameReq}
                          aiLayerIds={docAiLayerIds}
                          hasSelection={Boolean(doc?.selection && !doc.selection.empty)}
                        />
                      ) : bottomTab === "comps" ? (
                        <LayerComps key={checkpointKey(doc)} comps={[...(doc.layerComps ?? [])].reverse()}
                          onExport={()=>setStudioTool("file.exportComps")}
                          busy={busyCmd || !!blurPreview} onRun={args => runWorkflowEdit("document.layerComp",args)} />
                      ) : bottomTab === "history" ? (
                        <div style={{display: "flex", flexDirection: "column", height: "100%", minWidth: 0}}>
                          {doc && <div style={{maxHeight: "65%", overflowY: "auto", flexShrink: 0}}>
                            <HistorySnapshots key={checkpointKey(doc)} snapshots={snapshots} sourceId={sourceId}
                              busy={busyCmd || !!blurPreview} canPaint={canRetouch} onChoose={chooseSnapshot}
                              onManage={manageSnapshot} onBrush={() => activateGuidedTool("history-brush")}
                              onRestore={() => { if (activeLayer && sourceId) {
                                if (maskEditor) setMaskEditor();
                                void runWorkflowEdit("layer.retouch", { kind: "restore", layerId: activeLayer.id, snapshotId: sourceId }).catch(workflowError);
                              } }}
                              onOpenCopy={() => { if (sourceId) void duplicateDocument(sourceId).catch(workflowError); }} />
                          </div>}
                          <div style={{overflowY: "auto", minHeight: 0}}>
                            <HistoryTimeline timeline={historyTimeline} busy={busyCmd}
                              onJump={(dir, steps) => void handleHistoryJump(dir, steps)} />
                          </div>
                        </div>
                      ) : (
                        <div className="paths-panel">
                          {!doc || !doc.paths || doc.paths.length === 0 ? (
                            <p className="empty-hint">
                              No vector paths yet. Use the Pen tool (N) to place points.
                            </p>
                          ) : (
                            <ul className="path-list">
                              {doc.paths.map((pth) => (
                                <li key={pth.id} className="path-row">
                                  <div>
                                    <strong>{pth.name}</strong>
                                    <div style={{display:"flex",gap:4,flexWrap:"wrap"}}>
                                      <button className="pill-toggle" disabled={busyCmd||pth.strokeCount!==1} onClick={()=>setStudioTool("path:"+pth.id)}>Edit…</button>
                                      {activeLayer && <button className="pill-toggle" disabled={busyCmd||pth.strokeCount!==1}
                                        onClick={()=>void runWorkflowEdit("path.vectorMask",{action:activeLayer.vectorPathId===pth.id?"unlink":activeLayer.hasMask?"wrap":"link",layerId:activeLayer.id,pathId:pth.id}).catch(workflowError)}>
                                        {activeLayer.vectorPathId===pth.id?"Unlink mask":activeLayer.hasMask?"Add group mask":"Vector mask"}</button>}
                                      {activeLayer?.vectorPathId&&activeLayer.vectorPathId!==pth.id&&
                                        (activeLayer.vectorParts?.some(p=>p.pathId===pth.id)?
                                          <span className="meta-dim">In mask · {activeLayer.vectorParts.find(p=>p.pathId===pth.id)?.op}</span>:
                                          <select className="text-input" aria-label="Combine with vector mask" value="" disabled={busyCmd||pth.strokeCount!==1}
                                            onChange={e=>void runWorkflowEdit("path.vectorMask",{action:"combine",layerId:activeLayer.id,pathId:pth.id,operation:e.target.value}).catch(workflowError)}>
                                            <option value="" disabled>Combine…</option><option value="add">Add</option>
                                            <option value="subtract">Subtract</option><option value="intersect">Intersect</option>
                                          </select>)}
                                    </div>
                                    <div className="meta-dim tabular">
                                      {pth.strokeCount} stroke · {pth.anchorCount} anchors
                                    </div>
                                  </div>
                                  <div className="btn-group">
                                    <button
                                      type="button"
                                      className="pill-toggle"
                                      disabled={busyCmd}
                                      onClick={() => void handlePathToSelection(pth.id)}
                                    >
                                      Select
                                    </button>
                                    <button
                                      type="button"
                                      className="pill-toggle"
                                      disabled={busyCmd || !activeLayer || activeLayer.kind === "group"}
                                      onClick={() => void handleStrokePath(pth.id)}
                                    >
                                      Stroke
                                    </button>
                                    <button
                                      type="button"
                                      className="icon-btn mini-btn"
                                      aria-label={`Delete path ${pth.name}`}
                                      disabled={busyCmd}
                                      onClick={() => void handleDeletePath(pth.id)}
                                    >
                                      <Trash size={12} weight="regular" aria-hidden="true" />
                                    </button>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Icon-Led Layer Stack Action Footer */}
                    <div className="layers-footer studio-icon-footer" style={{ position: "relative" }}>
                      {adjMenuOpen && (
                        <div
                          ref={adjMenuRef}
                          className="adj-layer-popover canvas-context-menu"
                          role="menu"
                          aria-label="New Adjustment Layer"
                        >
                          <div className="ctx-label">New Adjustment Layer</div>
                          {adjustmentTypes.map(([, k, label]) => (
                            <button
                              key={k}
                              type="button"
                              className="ctx-item"
                              role="menuitem"
                              onClick={() => void handleAddAdjustmentLayer(k, false)}
                            >
                              <span>{label}</span>
                            </button>
                          ))}
                          <div className="ctx-sep" />
                          <button
                            type="button"
                            className="ctx-item is-accent"
                            role="menuitem"
                            onClick={() => {
                              setAdjMenuOpen(false);
                              setLutRangeOpen("lut");
                            }}
                          >
                            <span>3D LUT Grade (.cube)…</span>
                          </button>
                          <button
                            type="button"
                            className="ctx-item"
                            role="menuitem"
                            onClick={() => {
                              setAdjMenuOpen(false);
                              setLutRangeOpen("range");
                            }}
                          >
                            <span>Luminosity / Hue Range Mask…</span>
                          </button>
                        </div>
                      )}
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label="New Layer (⇧⌘N)"
                        title="New Layer (⇧⌘N)"
                        disabled={busyCmd}
                        onClick={() => void handleCreateLayer("layer")}
                      >
                        <Plus size={15} weight="bold" aria-hidden="true" />
                      </button>
                      <button
                        ref={adjTriggerRef}
                        type="button"
                        className={`icon-btn footer-icon-btn ${adjMenuOpen ? "is-active" : ""}`}
                        aria-label="New Adjustment Layer or 3D LUT"
                        title="New Adjustment Layer (Curves, Levels, 3D LUT, Range Mask)"
                        disabled={busyCmd}
                        onClick={() => {
                          closeAllPopovers("adj");
                          setAdjMenuOpen((v) => !v);
                        }}
                      >
                        <CircleHalf size={15} weight="duotone" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label="Layer Styles (fx)"
                        title="Layer Styles (fx): Stroke, Glow, Drop Shadow, Bevel, Overlay"
                        disabled={!activeLayer || activeLayer.kind === "group" || busyCmd}
                        onClick={() => activeLayer && setLayerStylesTargetId(activeLayer.id)}
                      >
                        <Sparkle size={15} weight="duotone" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label="Add Layer Mask (Option-click for Black hide-all mask)"
                        title="Add Layer Mask (Click: Reveal All · ⌥Click: Hide All)"
                        disabled={!activeLayer || activeLayer.hasMask || busyCmd}
                        onClick={(e) => void handleAddMask(e.altKey ? "black" : "white")}
                      >
                        <SquareHalf size={15} weight="regular" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label={
                          selectedIds.length >= 2
                            ? `Group ${selectedIds.length} Selected Layers (⌘G)`
                            : "New Layer Group (⌘G)"
                        }
                        title={
                          selectedIds.length >= 2
                            ? `Group ${selectedIds.length} Selected Layers (⌘G)`
                            : "New Layer Group (⌘G)"
                        }
                        disabled={busyCmd}
                        onClick={() => void handleGroupSelected()}
                      >
                        <FolderSimplePlus size={15} weight="regular" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label={
                          selectedIds.length > 1
                            ? `Merge ${selectedIds.length} Selected Layers (⌘E)`
                            : "Merge Layer Down (⌘E)"
                        }
                        title={
                          selectedIds.length > 1
                            ? `Merge ${selectedIds.length} Selected Layers (⌘E)`
                            : "Merge Down / Merge Group (⌘E)"
                        }
                        disabled={!activeLayer || busyCmd}
                        onClick={() => void handleMergeSelected()}
                      >
                        <GitMerge size={15} weight="regular" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label="Layer options menu (Merge, Flatten, Rasterize, Mask)"
                        title="Layer Menu — Merge Down, Merge Visible, Stamp Visible, Flatten…"
                        disabled={!activeLayer || busyCmd}
                        onClick={(ev) => {
                          if (!activeLayer) return;
                          closeAllPopovers("layerMenu");
                          const rect = ev.currentTarget.getBoundingClientRect();
                          setLayerContextMenu({
                            clientX: rect.left - 180,
                            clientY: rect.top - 420,
                            layerId: activeLayer.id,
                          });
                        }}
                      >
                        <DotsThree size={16} weight="bold" aria-hidden="true" />
                      </button>
                      <div className="footer-spacer" />
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label="Duplicate active layer (⌘J)"
                        title="Duplicate Layer (⌘J)"
                        disabled={!activeLayer || busyCmd}
                        onClick={() => activeLayer && void handleDuplicateLayer(activeLayer.id)}
                      >
                        <Copy size={15} weight="regular" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn footer-icon-btn"
                        aria-label="Delete active layer"
                        title="Delete Layer"
                        disabled={!activeLayer || busyCmd}
                        onClick={() => activeLayer && void handleDeleteLayer(activeLayer.id)}
                      >
                        <Trash size={15} weight="regular" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </aside>
              </div>
            )}
          </div>
        </main>
      </div>

      {showTelemetry && <TelemetryStrip stats={telemetry} worker={worker} />}

      {doc && (
        <CanvasContextMenu
          menu={contextMenu}
          hitLayer={
            contextMenu?.hitLayerId
              ? findLayerById(doc.layers, contextMenu.hitLayerId)
              : null
          }
          activeLayer={activeLayer}
          docWidth={doc.width}
          docHeight={doc.height}
          hasSelection={!!doc.selection && !doc.selection.empty}
          editingMask={activeTarget?.component === "mask"}
          onClose={() => setContextMenu(null)}
          onSelectLayer={(id) =>
            handleSelectTarget({ layerId: id, component: "layer" })
          }
          onCenterLayer={() => void handleAlignCenter()}
          onExpandLayerToCanvas={() =>
            activeLayer && void handleExpandLayerToCanvas(activeLayer.id)
          }
          onEnableTransparency={() =>
            activeLayer && void handleAddAlphaChannel(activeLayer.id)
          }
          onDuplicateLayer={() =>
            activeLayer && void handleDuplicateLayer(activeLayer.id)
          }
          onAddMask={() => void handleAddMask("white")}
          onAddDropShadow={() => void handleAddDropShadow()}
          onToggleLock={() =>
            activeLayer &&
            void handleSetLockContent(
              activeLayer.id,
              isTargetMask ? "mask" : "layer",
              !isActiveLocked
            )
          }
          onDeleteLayer={() =>
            activeLayer && void handleDeleteLayer(activeLayer.id)
          }
          onOutlineSelection={() => void handleStrokeSelection()}
          onLiftSelectionToLayer={() =>
            void handleMoveSelectionContent(0, 0, false, true)
          }
          onInvertSelection={() => void handleSelectAction("select.invert")}
          onDeselect={() => void handleSelectAction("select.clear")}
          onFitView={() => controllerRef.current?.fitToViewport()}
          onActualSize={() => controllerRef.current?.setActualPixels()}
          onOpenInlineAi={(sc) => {
            setInlineAiScope(sc);
            setInlineAiOpen(true);
          }}
        />
      )}

      <CloseDocumentDialog
        open={pendingCloseTab !== null}
        doc={pendingCloseTab?.snapshot ?? null}
        filterMask={pendingCloseTab?.smartParent?.mask}
        smartParent={pendingCloseTab?.smartParent && tabs.find((tab) =>
          checkpointKey(tab.snapshot) === pendingCloseTab.smartParent?.key)?.snapshot.name}
        exportRecord={
          pendingCloseTab
            ? exportRecords[exportRecordKey(pendingCloseTab.snapshot)] ?? null
            : null
        }
        onCancel={() => {
          pendingAppExitRef.current = false;
          setPendingCloseKey(null);
        }}
        onSaveProjectAndClose={() => {
          const targetId = pendingCloseTab?.snapshot.document;
          setPendingCloseKey(null);
          if (!targetId || !pendingCloseTab) { pendingAppExitRef.current = false; return; }
          const origKey = checkpointKey(pendingCloseTab.snapshot);
          if (!tabsRef.current.some((t) => checkpointKey(t.snapshot) === origKey)) {
            pendingAppExitRef.current = false;
            return;
          }
          // D2 / B2 fix: save exact closing tab and guard document.close with the saved session+revision!
          void handleSaveProject(targetId).then(async (saved) => {
            if (!saved.ok) {
              pendingAppExitRef.current = false;
              return;
            }
            const closedOk = await handleCloseDoc(targetId, {
              origKey, expectedSession: saved.session,
              baseRevision: saved.revision,
            });
            if (!closedOk || restartingWorkerRef.current || tabsRef.current.some((t) => t.snapshot.document === targetId)) {
              pendingAppExitRef.current = false;
              return;
            }
            if (pendingAppExitRef.current) {
              const nextDirty = dirtySmartContents(tabsRef.current) ?? tabsRef.current.find(
                (t) =>
                  checkpointKey(t.snapshot) !== origKey &&
                  (t.snapshot.dirty || t.recoveredFromCheckpoint || t.uncertainDirty)
              );
              if (nextDirty) {
                switchActiveTab(nextDirty.snapshot.document);
                setPendingCloseKey(checkpointKey(nextDirty.snapshot));
              } else {
                void confirmAppExit();
              }
            }
          });
        }}
        onExportInstead={() => {
          const targetId = pendingCloseTab?.snapshot.document;
          pendingAppExitRef.current = false;
          setPendingCloseKey(null);
          if (targetId && targetId !== activeDocId) {
            switchActiveTab(targetId);
          }
          setDialogs({ exportOpen: true });
        }}
        onCloseWithoutSaving={() => {
          const targetId = pendingCloseTab?.snapshot.document;
          setPendingCloseKey(null);
          if (!targetId || !pendingCloseTab) { pendingAppExitRef.current = false; return; }
          const origKey = checkpointKey(pendingCloseTab.snapshot);
          if (!tabsRef.current.some((t) => checkpointKey(t.snapshot) === origKey)) {
            pendingAppExitRef.current = false;
            return;
          }
          void handleCloseDoc(targetId, { forceDiscard: true, origKey }).then((closedOk) => {
            if (!closedOk || restartingWorkerRef.current || tabsRef.current.some((t) => t.snapshot.document === targetId)) {
              pendingAppExitRef.current = false;
              return;
            }
            if (pendingAppExitRef.current) {
              const nextDirty = dirtySmartContents(tabsRef.current) ?? tabsRef.current.find(
                (t) =>
                  checkpointKey(t.snapshot) !== origKey &&
                  (t.snapshot.dirty || t.recoveredFromCheckpoint || t.uncertainDirty)
              );
              if (nextDirty) {
                switchActiveTab(nextDirty.snapshot.document);
                setPendingCloseKey(checkpointKey(nextDirty.snapshot));
              } else {
                void confirmAppExit();
              }
            }
          });
        }}
      />

      <CommandPalette
        open={paletteOpen}
        commands={shortcutCommands}
        suggestedIds={suggestedPaletteIds}
        onClose={() => setPaletteOpen(false)}
        onRunScriptLine={handleRunCliScript}
      />

      <NewDocumentDialog
        open={newDocOpen}
        defaults={prefs.lastNewDoc}
        readClipboardSize={readClipboardSize}
        onClose={() => setDialogs({ newDocOpen: false })}
        onCreate={(req) => void handleCreateDocument(req)}
      />

      {doc && (
        <ExportDialog
          open={exportOpen}
          doc={doc}
          platformCaps={platformCaps}
          onClose={() => setDialogs({ exportOpen: false })}
          onExport={(req) => handleExportImage(req)}
          onEstimateSize={handleEstimateExportSize}
          onOverwriteOriginal={(req) => handleOverwriteOriginal(req)}
        />
      )}

      {doc && (
        <ExportRecipesDialog
          open={recipesOpen}
          doc={doc}
          recipes={recipes}
          busy={busyCmd}
          onClose={() => setDialogs({ recipesOpen: false })}
          onSaveRecipe={async (rec) => {
            const next = await saveExportRecipe(rec);
            setRecipes(next);
            announce(`Saved export recipe ${rec.name}`);
          }}
          onDeleteRecipe={async (id) => {
            const next = await deleteExportRecipe(id);
            setRecipes(next);
            announce("Deleted export recipe");
          }}
          onRunRecipe={handleRunRecipe}
        />
      )}

      {doc && (
        <LayerContextMenu
          menu={layerContextMenu}
          layer={
            layerContextMenu
              ? findLayerById(doc.layers, layerContextMenu.layerId)
              : null
          }
          selectedCount={selectedIds.length}
          canMergeDown={(() => {
            if (!layerContextMenu) return false;
            const loc = findLayerLocation(doc.layers, layerContextMenu.layerId);
            return Boolean(loc && loc.index < loc.siblings.length - 1);
          })()}
          onClose={() => setLayerContextMenu(null)}
          onNewLayer={() => void handleCreateLayer("layer")}
          onDuplicateLayer={(id) => void handleDuplicateLayer(id)}
          onGroupSelected={() => void handleGroupSelected()}
          onUngroupLayer={(id) => void handleUngroupLayer(id)}
          onMergeDown={(id) => void handleMergeDown(id)}
          onMergeSelected={() => void handleMergeSelected()}
          onMergeVisible={() => void handleMergeVisible()}
          onStampVisible={() => void handleStampVisible()}
          onFlattenImage={() => void handleFlattenImage()}
          onRasterizeLayer={(id) => void handleRasterizeLayer(id)}
          onSelectTransparency={(id) => void handleSelectLayerAlpha(id, "replace")}
          onSoloLayer={(id) => void handleSoloLayer(id)}
          onFlipLayer={(id, dir) => void handleFlipLayer(id, dir)}
          onRotateLayer90={(id, dir) => void handleRotateLayer90(id, dir)}
          onExpandToCanvas={(id) => void handleExpandLayerToCanvas(id)}
          onAddMask={(id, init) => {
            handleSelectTarget({ layerId: id, component: "layer" });
            void handleAddMask(init, id);
          }}
          onApplyMask={(id) => void handleApplyMask(id)}
          onInvertMask={(id) => void handleInvertMask(id)}
          onToggleMaskDisabled={(id, dis) => void handleToggleDisableMask(id, dis)}
          onDeleteMask={(id) => void handleDeleteMask(id, false)}
          onEnableTransparency={(id) => void handleAddAlphaChannel(id)}
          onToggleLock={(id, locked) => void handleSetLockContent(id, "layer", locked)}
          onToggleClipping={(id, clipped) => void handleToggleClipping(id, clipped)}
          onOpenLayerStyles={(id) => setLayerStylesTargetId(id)}
          onOpenLutDialog={() => setLutRangeOpen("lut")}
          onOpenRangeMaskDialog={() => setLutRangeOpen("range")}
          onFrequencySeparation={(id) => void handleFrequencySeparation(id)}
          onStartRename={(id) =>
            setLayerRenameReq((prev) => ({ layerId: id, seq: (prev?.seq ?? 0) + 1 }))
          }
          onDeleteLayer={(id) => void handleDeleteLayer(id)}
        />
      )}

      {doc && (
        <ImageSizeDialog
          open={imageSizeOpen}
          doc={doc}
          busy={busyCmd}
          onClose={() => setDialogs({ imageSizeOpen: false })}
          onApply={handleScaleImage}
        />
      )}

      {doc && (
        <HistogramHud
          visible={histogramOpen}
          histogram={histogram}
          clippingOverlay={clippingOverlay}
          splitCompare={splitCompareActive}
          onToggleClipping={() => setClippingOverlay((v) => !v)}
          onToggleSplitCompare={handleToggleSplitCompare}
          onCaptureBefore={() => {
            controllerRef.current?.captureBeforeSnapshot();
            announce("Captured current canvas as Before comparison reference");
          }}
          onClose={() => setHistogramOpen(false)}
        />
      )}

      {doc && channelsDialog?.key === checkpointKey(doc) && (
        <SelectionChannelsDialog
          key={channelsDialog.key}
          mode={channelsDialog.mode}
          channels={doc.alphaChannels ?? []}
          hasSelection={hasSelection}
          busy={busyCmd}
          onClose={() => setChannelsDialog(null)}
          onRun={runWorkflowEdit}
          onEdit={editMask}
        />
      )}

      {doc && (
        <LayerStylesDialog
          open={layerStylesTargetId !== null}
          layer={layerStylesTargetId ? findLayerById(doc.layers, layerStylesTargetId) : null}
          busy={busyCmd}
          onClose={() => setLayerStylesTargetId(null)}
          onApply={handleApplyLayerStyles}
        />
      )}

      {doc && (
        <LutAndRangeDialog
          open={lutRangeOpen !== false}
          initialTab={lutRangeOpen === "range" ? "range" : "lut"}
          busy={busyCmd}
          hasActiveLayer={!!activeLayer}
          activeLayerIsGroup={activeLayer?.kind === "group"}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          onClose={() => setLutRangeOpen(false)}
          onApplyLut={handleApplyLut}
          onApplyRangeMask={handleApplyRangeMask}
        />
      )}

      {doc?.session && (
        <SelectAndMaskDialog
          deep={!doc.precision.startsWith("u8")}
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={selectMaskOpen}
          documentId={doc.document}
          incarnation={doc.incarnation}
          docRevision={doc.revision}
          layer={activeLayer}
          busy={busyCmd}
          onClose={() => setDialogs({ selectMaskOpen: false })}
          onLiftSubject={(inv) => handleLocalVision("lift-subject", { invertMask: inv })}
          onSelectSky={() => handleLocalVision("select-sky")}
          hasSelection={hasSelection}
          onRefineEdge={() => { setDialogs({ selectMaskOpen: false }); activateGuidedTool("refine-edge"); }}
          onRefineHair={() => { setDialogs({ selectMaskOpen: false }); refineHair(); }}
          onApplyRefinedMask={handleLocalRefineMask}
        />
      )}

      {doc?.session && (
        <ColorWheelsAndPresetsDialog
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={colorStudioOpen !== false}
          initialTab={colorStudioOpen || "presets"}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          busy={busyCmd}
          onClose={() => setColorStudioOpen(false)}
          onApplyPresetLut={(preset, meta) => handleApplyLut({ preset, strength: 0.9, asNewLayer: true }, meta)}
          onAutoEnhance={() => handleLocalVision("auto-enhance", undefined, true)}
          onSuperResolution={(scale, denoise) => handleLocalVision("super-res", { scale, denoise }, true)}
          onMatchColor={handleLocalMatchColor}
          onApplyColorWheels={handleCommitColorWheels}
        />
      )}

      {doc?.session && (
        <LiquifyStudioDialog
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={liquifyOpen}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          busy={busyCmd}
          onClose={() => setDialogs({ liquifyOpen: false })}
          onCommit={(rgba, w, h, meta) => handleCommitWebglLayerPixels(rgba, w, h, "Liquify", undefined, meta)}
        />
      )}

      {doc?.session && (
        <MeshWarpDialog
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={meshWarpOpen}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          busy={busyCmd}
          onClose={() => setDialogs({ meshWarpOpen: false })}
          onCommit={(rgba, w, h, meta) =>
            handleCommitWebglLayerPixels(rgba, w, h, "Perspective / Mesh Warp", undefined, meta)
          }
        />
      )}

      {toolProps && activeLayer && ["effect.pin","effect.plane","effect.face","layer.autoAlign"].includes(studioTool) &&
        <TransformTools {...toolProps} mode={studioTool} layer={activeLayer} commit={handleCommitWebglLayerPixels} />}
      {doc && studioTool==="paint.define" && <BrushBuilder doc={doc} active={currentBrush} tips={abrTips} close={closeStudio}
        add={async(tips,path)=>{await addBrushes(tips,path);openBrushLibrary()}}/>}
      {brushLibraryOpen && (
        <BrushLibraryDialog onDefine={doc?()=>{setDialogs({ brushLibraryOpen: false });setStudioTool("paint.define")}:undefined} onRound={() => {
          selectRadialBrush({ id: "soft-round", label: "Soft Round", tool: tool === "eraser" ? "eraser" : "brush", size: 36, hardness: 0.25, opacity: 0.85 });
          setDialogs({ brushLibraryOpen: false });
        }} brushes={abrTips} activeId={currentBrush?.id ?? null} notice={brushLibraryNotice}
          busy={brushLibraryBusy} onClose={() => setDialogs({ brushLibraryOpen: false })} onImport={importBrushPack}
          onSelect={chooseLibraryBrush} onRemove={removeLibraryBrush} />
      )}

      {doc && (
        <RadialPaletteHud
          pos={radialPalettePos}
          brushColor={brushColor}
          brushSize={brushSize}
          brushOpacity={brushOpacity}
          stabilizer={stabilizer}
          symmetry={symmetryMode}
          wrapAround={wrapAroundMode}
          pressureCurve={pressureCurve}
          activePresetId={activeBrushPresetId}
          abrTips={abrTips}
          onClose={() => setRadialPalettePos(null)}
          onChangeColor={(hex) => setBrushColor(hex)}
          onSelectPreset={selectRadialBrush}
          onChangeSize={setBrushSize}
          onChangeOpacity={setBrushOpacity}
          onChangeStabilizer={setStabilizer}
          onChangeSymmetry={setSymmetryMode}
          onToggleWrapAround={() => setWrapAroundMode((w) => !w)}
          onChangePressureCurve={setPressureCurve}
          onLibrary={openBrushLibrary}
        />
      )}

      {doc && (
        <ArtboardsDialog
          open={artboardsOpen}
          artboards={activeArtboards}
          docWidth={doc.width}
          docHeight={doc.height}
          busy={busyCmd}
          onClose={() => setDialogs({ artboardsOpen: false })}
          onChangeArtboards={handleChangeArtboards}
          onBatchExportArtboards={handleBatchExportArtboards}
        />
      )}

      {doc && liveSketch?.enabled && (
        <div className="live-sketch-hud glass-island" role="region" aria-label="Live AI Sketch ControlNet Bar">
          <Sparkle size={14} weight="fill" color="#C084FC" aria-hidden="true" />
          <span style={{ fontSize: 11.5, fontWeight: 600, whiteSpace: "nowrap" }}>Live AI Sketch</span>
          <input
            type="text"
            className="text-input"
            style={{ width: 220, height: 24, fontSize: 11.5 }}
            aria-label="Live AI Sketch target prompt"
            value={liveSketch.prompt}
            onChange={(e) => setLiveSketch((p) => (p ? { ...p, prompt: e.target.value } : p))}
          />
          <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, whiteSpace: "nowrap" }}>
            <input
              type="checkbox"
              checked={liveSketch.autoRefresh}
              onChange={(e) => setLiveSketch((p) => (p ? { ...p, autoRefresh: e.target.checked } : p))}
            />
            Auto
          </label>
          <button
            type="button"
            className="btn btn-primary btn-xs"
            onClick={() => {
              setInlineAiScope("layer");
              setInlineAiOpen(true);
            }}
          >
            Render Now
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Exit Live AI Sketch mode"
            onClick={() => setLiveSketch(null)}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {doc?.session && (
        <DepthStudioDialog
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={depthStudioOpen}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          precision={doc.precision}
          layer={activeLayer}
          targetComponent="layer"
          busy={busyCmd}
          onClose={() => setDialogs({ depthStudioOpen: false })}
          onCommit={(rgba, w, h, name, meta) =>
            handleCommitWebglLayerPixels(rgba, w, h, "3D Depth FX", name, meta)
          }
        />
      )}

      {doc?.session && (
        <DevelopStudioDialog
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={developStudioOpen}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          initialXmpPreset={pendingXmpPreset}
          busy={busyCmd}
          onClose={() => {
            setDialogs({ developStudioOpen: false });
            setPendingXmpPreset(null);
          }}
          onCommit={(rgba, w, h, asNewLayerName, meta) =>
            handleCommitWebglLayerPixels(rgba, w, h, "Develop Studio", asNewLayerName, meta)
          }
        />
      )}

      <AdobeEcosystemDialog
        open={adobeAssetsOpen}
        activeLayer={activeLayer}
        busy={busyCmd}
        onClose={() => setDialogs({ adobeAssetsOpen: false })}
        onAnnounce={announce}
        onAddSwatchesToPicker={(hexes, label) => {
          try {
            const raw = localStorage.getItem("neuralchroma-saved-swatches-v1");
            const prev: string[] = raw ? JSON.parse(raw) : [];
            const merged = Array.from(new Set([...hexes.map((h) => h.toLowerCase()), ...prev])).slice(0, 64);
            localStorage.setItem("neuralchroma-saved-swatches-v1", JSON.stringify(merged));
          } catch {
            // ignore storage errors
          }
          announce(`Added ${hexes.length} swatch colors from "${label}" to Color Studio`);
        }}
        onApplyXmpInDevelop={(preset) => {
          setPendingXmpPreset(preset);
          setDialogs({ developStudioOpen: true });
        }}
        onAddBrushes={addBrushes}
        onOpenBrushLibrary={() => { setDialogs({ adobeAssetsOpen: false }); openBrushLibrary(); }}
        onApplyStyleToActiveLayer={async (st, label) => {
          if (!activeLayer) return;
          await handleApplyLayerStyles(activeLayer.id, st);
          announce(`Applied Photoshop Layer Style "${label}"`);
        }}
        onApplyPatternLayer={async (pat: ImportedPattern) => {
          if (!doc) return;
          const img = new Image();
          await new Promise<void>((res, rej) => {
            img.onload = () => res();
            img.onerror = () => rej(new Error("Failed decoding pattern image"));
            img.src = pat.dataUrl;
          });
          if (!isIndexed && img.width <= 512 && img.height <= 512) {
            const tile = document.createElement("canvas");
            tile.width = img.width;
            tile.height = img.height;
            const ctx = tile.getContext("2d");
            if (!ctx) throw new Error("Could not read pattern pixels.");
            ctx.drawImage(img,0,0);
            await createFill({...initialFill("pattern"),pattern:"image",tile:{
              name:pat.name, width:tile.width, height:tile.height,
              rgba:bytesToB64(ctx.getImageData(0,0,tile.width,tile.height).data),
            }},hasSelection,"Pattern · " + pat.name).catch(workflowError);
            return;
          }
          const c = document.createElement("canvas");
          c.width = doc.width;
          c.height = doc.height;
          const ctx = c.getContext("2d");
          if (!ctx) return;
          const ptn = ctx.createPattern(img, "repeat");
          if (ptn) {
            ctx.fillStyle = ptn;
            ctx.fillRect(0, 0, doc.width, doc.height);
          }
          const rgba = new Uint8Array(ctx.getImageData(0, 0, doc.width, doc.height).data);
          await handleCommitWebglLayerPixels(rgba, doc.width, doc.height, "Pattern Fill", `Pattern: ${pat.name}`, {
            placeAtOrigin: true,
          });
        }}
        onApplyGradientFill={async (grad: ImportedGradient) => {
          if (!doc) return;
          if (!isIndexed && grad.stops.length >= 2 && grad.stops.length <= 32 &&
              grad.stops.every(s => /^#[0-9a-f]{6}$/i.test(s.hex))) {
            const stops = grad.stops.map(s => ({hex:s.hex, position:Math.max(0,Math.min(1,s.position))}))
              .sort((a,b) => a.position - b.position);
            await createFill({...initialFill("gradient"), color:stops[0].hex,
              color2:stops[stops.length-1].hex, stops},hasSelection,"Gradient · " + grad.name).catch(workflowError);
            return;
          }
          const c = document.createElement("canvas");
          c.width = doc.width;
          c.height = doc.height;
          const ctx = c.getContext("2d");
          if (!ctx) return;
          const lg = ctx.createLinearGradient(0, 0, doc.width, 0);
          for (const st of grad.stops) {
            lg.addColorStop(Math.max(0, Math.min(1, st.position)), st.hex);
          }
          ctx.fillStyle = lg;
          ctx.fillRect(0, 0, doc.width, doc.height);
          const rgba = new Uint8Array(ctx.getImageData(0, 0, doc.width, doc.height).data);
          await handleCommitWebglLayerPixels(rgba, doc.width, doc.height, "Gradient Fill", `Gradient: ${grad.name}`, {
            placeAtOrigin: true,
          });
        }}
        onRunCompiledSkill={async (skill: SavedAgentSkill) => {
          if (!doc?.session || !activeLayer) return;
          const boundSteps = skill.steps.map((st) => ({
            ...st,
            arguments: Object.fromEntries(
              Object.entries(st.arguments ?? {}).map(([k, v]) => [
                k,
                v === "$activeLayer" ? activeLayer.id : v,
              ])
            ),
          }));
          const out = await runInteractiveActionPipeline({
            document: doc.document,
            incarnation: doc.incarnation,
            expectedSession: doc.session,
            name: skill.name,
            permissions: ["document:filter", "layer:write", "document:write"],
            steps: boundSteps,
          });
          if (out?.snapshot) applySnapshot(out.snapshot);
          const modeLabel = out?.atomic === false ? "sandboxed steps" : "atomic sandboxed steps";
          announce(`Executed Photoshop Action "${skill.name}" (${boundSteps.length} ${modeLabel})`);
        }}
      />

      {doc?.session && (
        <ChannelsStudioDialog
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={channelsStudioOpen !== false}
          initialTab={channelsStudioOpen === "blendif" ? "blendif" : "channels"}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          busy={busyCmd}
          onClose={() => setChannelsStudioOpen(false)}
          onApplyRgbaToLayer={(rgba, w, h, asNewLayerName, meta) =>
            handleCommitWebglLayerPixels(rgba, w, h, "Channels / Blend-If", asNewLayerName, meta)
          }
        />
      )}

      <PortraitRetouchDialog
        open={portraitRetouchOpen}
        busy={busyCmd}
        caps={platformCaps}
        onClose={() => setDialogs({ portraitRetouchOpen: false })}
        onApply={handlePortraitRetouch}
      />

      {doc?.session && (
        <ProceduralStudioDialog
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={proceduralStudioOpen !== false}
          initialTab={proceduralStudioOpen === "halftone" ? "halftone" : "mesh"}
          documentId={doc.document}
          incarnation={doc.incarnation}
          docWidth={doc.width}
          docHeight={doc.height}
          layer={activeLayer}
          busy={busyCmd}
          onClose={() => setProceduralStudioOpen(false)}
          onCommitLayer={(rgba, w, h, layerName) =>
            handleCommitWebglLayerPixels(rgba, w, h, layerName, layerName, { placeAtOrigin: true })
          }
        />
      )}

      {doc && (
        <TextWarpDialog
          open={textWarpOpen}
          docWidth={doc.width}
          docHeight={doc.height}
          busy={busyCmd}
          onClose={() => setDialogs({ textWarpOpen: false })}
          onCommitLayer={(rgba, w, h, layerName) =>
            handleCommitWebglLayerPixels(rgba, w, h, layerName, layerName, { placeAtOrigin: true })
          }
        />
      )}

      <AiBatchFolderDialog
        open={aiBatchOpen}
        caps={platformCaps}
        onClose={() => setDialogs({ aiBatchOpen: false })}
      />

      {doc?.session && (
        <RelightStudioDialog
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={relightOpen}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          busy={busyCmd}
          onClose={() => setDialogs({ relightOpen: false })}
          onCommit={(rgba, w, h, asNewLayerName, meta) =>
            handleCommitWebglLayerPixels(rgba, w, h, "3D Relight Rig", asNewLayerName, meta)
          }
        />
      )}

      {doc?.session && (
        <AutoPolishDialog
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={autoPolishOpen}
          documentId={doc.document}
          incarnation={doc.incarnation}
          onClose={() => setDialogs({ autoPolishOpen: false })}
          onSnapshotUpdated={(snap) =>
            applySnapshot(snap, [{ x: 0, y: 0, width: snap.width, height: snap.height }])
          }
        />
      )}

      {doc?.session && (
        <NodeGraphDialog
          onProtocolFailure={handleProtocolFailure}
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={nodeGraphOpen}
          documentId={doc.document}
          incarnation={doc.incarnation}
          layer={activeLayer}
          onClose={() => setDialogs({ nodeGraphOpen: false })}
          onSnapshotUpdated={(snap, dirty) =>
            applySnapshot(snap, dirty ?? [{ x: 0, y: 0, width: snap.width, height: snap.height }])
          }
        />
      )}

      {doc && (
        <VectorPathfinderDialog
          open={vectorPathfinderOpen}
          docWidth={doc.width}
          docHeight={doc.height}
          busy={busyCmd}
          onClose={() => setDialogs({ vectorPathfinderOpen: false })}
          onCommitLayer={(rgba, w, h, layerName) =>
            handleCommitWebglLayerPixels(rgba, w, h, layerName, layerName, { placeAtOrigin: true })
          }
        />
      )}

      {doc?.session && (
        <SmartMockupDialog
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={smartMockupOpen}
          documentId={doc.document}
          incarnation={doc.incarnation}
          docWidth={doc.width}
          docHeight={doc.height}
          layer={activeLayer}
          busy={busyCmd}
          onClose={() => setDialogs({ smartMockupOpen: false })}
          onCommitLayer={(rgba, w, h, layerName, blendMode) =>
            handleCommitWebglLayerPixels(rgba, w, h, layerName, layerName, {
              placeAtOrigin: true,
              blendMode,
            })
          }
        />
      )}

      <BrandKitDialog
        open={brandKitOpen}
        onClose={() => setDialogs({ brandKitOpen: false })}
        onPickBrushColor={(hex) => {
          setBrushColor(hex);
          announce(`Active brush color set to Brand Swatch ${hex}`);
        }}
        onStyleLockChanged={setBrandStyleLockPrompt}
      />

      {doc && (
        <AnimationStudioDialog
          key={checkpointKey(doc)}
          open={animationOpen}
          doc={doc}
          activeLayer={activeLayer}
          onClose={() => setDialogs({ animationOpen: false })}
        />
      )}

      <PhotoMergeDialog
        open={photoMergeOpen}
        onClose={() => setDialogs({ photoMergeOpen: false })}
        onMergedDocument={(snap) => {
          const defLayer = pickDefaultLayer(snap.layers);
          const initialTarget: ActiveTarget | null = defLayer
            ? { layerId: defLayer.id, component: "layer" }
            : null;
          const merged: OpenTab = {
            snapshot: snap,
            target: initialTarget,
            selectedIds: initialTarget ? [initialTarget.layerId] : [],
            selectedFilterId: null,
            recoveryKey: makeRecoveryKey(),
          };
          latestSnapshotByDocRef.current.set(snap.document, snap);
          setTabs((prev) => [...prev.filter((t) => t.snapshot.document !== snap.document), merged]);
          checkpointTab(merged);
          switchActiveTab(snap.document);
          announce(`Opened Photo Merge document (${snap.width}×${snap.height})`);
        }}
      />

      <TetherStudioDialog
        open={tetherOpen}
        hasActiveDoc={!!doc}
        onClose={() => setDialogs({ tetherOpen: false })}
        onIncomingFile={(path, mode) => {
          if (mode === "layer" && doc) void handlePlacePathAsLayer(path);
          else void openAnyPath(path);
        }}
      />

      {doc?.session && (
        <CreativeFxPluginDialog
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={creativeFxOpen}
          documentId={doc.document}
          documentRevision={doc.revision}
          incarnation={doc.incarnation}
          layer={activeLayer}
          targetComponent={activeTarget?.component === "mask" && activeLayer?.hasMask ? "mask" : "layer"}
          busy={busyCmd}
          onClose={() => setDialogs({ creativeFxOpen: false })}
          onRecover={slowWorkerReq ? () => void handleRestartWorker(false, true, slowWorkerReq.operationId) : undefined}
          onCommit={(rgba, w, h, asNewLayerName, meta) =>
            handleCommitWebglLayerPixels(rgba, w, h, asNewLayerName ?? "Pro Creative FX", asNewLayerName, meta)
          }
          onRunPipelineSteps={async (name, steps, permissions, pluginId, paramValues) => {
            if (!doc?.session || !activeLayer || creativePipelineRef.current) return;
            const run = Symbol();
            creativePipelineRef.current = run;
            setBusyCmd(true);
            try {
              const boundSteps = steps.map((st) => ({
                ...st,
                arguments: Object.fromEntries(
                  Object.entries(st.arguments ?? {}).map(([k, v]) => [
                    k,
                    v === "$activeLayer" ? activeLayer.id : v,
                  ])
                ),
              }));
              // H8: Installed plugins call plugins_run_pipeline (strictly disk manifest);
              // unsaved interactive tests call the separate run_interactive_action_pipeline.
              const out = pluginId
                ? await pluginsRunPipeline({
                    pluginId,
                    document: doc.document,
                    incarnation: doc.incarnation,
                    workerSession: doc.session,
                    name,
                    paramValues,
                    targetLayerId: activeLayer.id,
                  })
                : await runInteractiveActionPipeline({
                    document: doc.document,
                    incarnation: doc.incarnation,
                    expectedSession: doc.session,
                    name,
                    permissions,
                    steps: boundSteps,
                  });
              if (creativePipelineRef.current !== run) return;
              if (out?.snapshot) applySnapshot(out.snapshot);
              const stepMode = out?.atomic === false ? "steps" : "atomic steps";
              announce(`Executed Sandboxed Plugin Pipeline "${name}" (${out?.executed ?? boundSteps.length} ${stepMode})`);
            } finally {
              if (creativePipelineRef.current === run) {
                creativePipelineRef.current = null;
                setBusyCmd(false);
              }
            }
          }}
        />
      )}

      {brandStyleLockPrompt && (
        <button
          type="button"
          className="glass-island brand-lock-pill"
          onClick={() => setDialogs({ brandKitOpen: true })}
          title={`Brand AI Style Lock Active: ${brandStyleLockPrompt}`}
        >
          🔒 Brand Style Lock ON
        </button>
      )}

      {doc &&
        !hdrHudDismissed &&
        (hdrHudOpen ||
          doc.precision.startsWith("half-") ||
          doc.precision.startsWith("float-") ||
          Math.abs(hdrExposureEv) > 0.01 ||
          gamutWarning) && (
          <div
            className="glass-island hdr-ev-hud"
            role="region"
            aria-label="HDR Exposure & CMYK Gamut HUD"
          >
            <span className="hdr-ev-label">HDR EV</span>
            <input
              type="range"
              min={-4}
              max={4}
              step={0.1}
              value={hdrExposureEv}
              aria-label="HDR Display Exposure EV"
              onChange={(e) => setHdrExposureEv(Number(e.target.value))}
              style={{ width: 110 }}
            />
            <span className="tabular" style={{ minWidth: 44 }}>
              {hdrExposureEv > 0 ? `+${hdrExposureEv.toFixed(1)}` : hdrExposureEv.toFixed(1)} EV
            </span>
            {Math.abs(hdrExposureEv) > 0.01 && (
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setHdrExposureEv(0)}
              >
                0 EV
              </button>
            )}
            <button
              type="button"
              className={`btn btn-xs ${gamutWarning ? "btn-primary" : "btn-ghost"}`}
              onClick={() => setGamutWarning((v) => !v)}
            >
              {gamutWarning ? "CMYK Gamut: ON" : "CMYK Gamut"}
            </button>
            <button
              type="button"
              className="icon-btn mini-btn"
              aria-label="Close HDR HUD"
              onClick={() => {
                setHdrHudOpen(false);
                setHdrHudDismissed(true);
                setHdrExposureEv(0);
                setGamutWarning(false);
              }}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        )}

      {pendingDropPaths && pendingDropPaths.length > 0 && (
        <div
          className="glass-island"
          role="dialog"
          aria-label="Choose how to open dropped image"
          style={{
            position: "fixed",
            top: "50%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            zIndex: 90,
            padding: 18,
            borderRadius: 14,
            width: 390,
            display: "flex",
            flexDirection: "column",
            gap: 12,
            boxShadow: "0 24px 60px rgba(0,0,0,0.65)",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 14 }}>
              Dropped {pendingDropPaths.length} Image{pendingDropPaths.length === 1 ? "" : "s"}
            </strong>
            <button
              type="button"
              className="icon-btn"
              aria-label="Cancel dropped file choice"
              onClick={() => setPendingDropPaths(null)}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
            Place into the active document as a smart linked layer, or open in a separate tab?
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1 }}
              onClick={() => {
                const paths = pendingDropPaths;
                setPendingDropPaths(null);
                void (async () => {
                  for (const p of paths) await handlePlacePathAsLayer(p);
                })();
              }}
            >
              Place as New Layer
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ flex: 1 }}
              onClick={() => {
                const paths = pendingDropPaths;
                setPendingDropPaths(null);
                void openPaths(paths);
              }}
            >
              Open as New Tab
            </button>
          </div>
        </div>
      )}

      {slowWorkerReq && !creativeFxOpen && (
        <div
          className="skill-rec-pill glass-island"
          role="status"
          aria-label="Long-running engine operation"
          style={{ bottom: isRecordingSkill ? 66 : 20 }}
        >
          <span className="agent-dot is-rec" />
          <span className="tabular">
            Engine busy ({slowWorkerReq.command} · {Math.round(slowWorkerReq.elapsedMs / 1000)}s)
          </span>
          <button
            type="button"
            className="btn btn-danger btn-xs"
            onClick={() => void handleRestartWorker(false, true, slowWorkerReq.operationId)}
          >
            Cancel &amp; Recover
          </button>
        </div>
      )}

      {isRecordingSkill && (
        <div className="skill-rec-pill glass-island" role="status" aria-label="Recording Macro Skill">
          <span className="agent-dot is-rec" />
          <span>REC Skill · {recordedSteps.length} step{recordedSteps.length === 1 ? "" : "s"}</span>
          <button
            type="button"
            className="btn btn-primary btn-xs"
            onClick={() => {
              setIsRecordingSkill(false);
              setAgentHubTab("skills");
              setDialogs({ agentHubOpen: true });
            }}
          >
            <StopCircle size={12} weight="fill" aria-hidden="true" /> Save Skill
          </button>
        </div>
      )}

      {voiceListening && (
        <div className="voice-studio-pill glass-island" role="region" aria-label="Push-to-Talk Voice Studio">
          <Microphone size={15} weight="fill" color="#38BDF8" aria-hidden="true" />
          <input
            type="text"
            className="voice-pill-input"
            aria-label="Voice command transcript"
            value={voiceTranscript ?? ""}
            placeholder='Say or type "brush size 60", "remove background", "zoom fit"…'
            onChange={(e) => setVoiceTranscript(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && voiceTranscript?.trim()) {
                e.preventDefault();
                void handleVoicePhrase(voiceTranscript);
              }
            }}
          />
          <button
            type="button"
            className="btn btn-primary btn-xs"
            onClick={() => {
              if (voiceTranscript?.trim()) void handleVoicePhrase(voiceTranscript);
            }}
          >
            Run
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Stop Voice Studio"
            onClick={handleToggleVoiceStudio}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {doc?.session && (
        <AiCopilotDialog
          workerSession={doc.session}
          open={copilotOpen}
          busy={busyCmd}
          documentId={doc.document}
          incarnation={doc.incarnation}
          activeLayerId={activeLayer?.id ?? null}
          onClose={() => setDialogs({ copilotOpen: false })}
          onRunPlan={handleRunCopilotPlan}
          onSnapshotUpdated={(snap) => {
            applySnapshot(snap, [{ x: 0, y: 0, width: snap.width, height: snap.height }]);
          }}
        />
      )}

      <AgentHubDialog
        open={agentHubOpen}
        initialTab={agentHubTab}
        key={doc ? checkpointKey(doc) : worker?.session ?? ""}
        workerSession={doc?.session ?? worker?.session ?? ""}
        documentId={doc?.document ?? null}
        incarnation={doc?.incarnation ?? null}
        autoStartMcp={prefs.autoStartAgentMcp ?? false}
        onToggleAutoStartMcp={(enabled) => {
          updatePrefs((p) => ({ ...p, autoStartAgentMcp: enabled }));
          if (enabled) void agentServerStart().catch(() => {});
        }}
        isRecordingSkill={isRecordingSkill}
        recordedSteps={recordedSteps}
        onToggleRecording={() => setIsRecordingSkill((v) => !v)}
        onClearRecordedSteps={() => setRecordedSteps([])}
        onClose={() => setDialogs({ agentHubOpen: false })}
        onSnapshotUpdated={(snap) => {
          applySnapshot(snap, [{ x: 0, y: 0, width: snap.width, height: snap.height }]);
        }}
      />

      {doc?.session && (
        <VariantContactSheetDialog
          key={checkpointKey(doc)}
          workerSession={doc.session}
          open={variantSheetOpen}
          documentId={doc.document}
          incarnation={doc.incarnation}
          activeLayerId={activeLayer?.id ?? null}
          onClose={() => setDialogs({ variantSheetOpen: false })}
          onPromoteVariant={handlePromoteVariant}
        />
      )}

      {doc && channelBlend && channelBlend.key === checkpointKey(doc) && (
        <ChannelBlendDialog mode={channelBlend.mode} activeId={doc.document} layerId={activeLayer?.id}
          canPaint={canRetouch} targetMask={activeTarget?.component === "mask"}
          documents={tabs.filter(({snapshot:s}) => s.session === doc.session && s.width === doc.width && s.height === doc.height)
            .map(({snapshot:s}) => ({...s, layers:flattenLayers(s.layers).map(({layer}) => layer)}))}
          busy={busyCmd} onClose={() => setChannelBlend(null)}
          onApply={async args => {
            await runWorkflowEdit(channelBlend.mode === "apply" ? "image.applyImage" : "image.calculations",args);
            setChannelBlend(null);
            if (args.target === "new") announce("Created alpha channel " + args.name + ". Open Select → Alpha Channels to use it.");
          }} />
      )}
      {toolProps && studioTool==="image.plates" && <PrintPlates {...toolProps} paint={editMask}/>}
      {toolProps && ["layer.mixer","layer.selective"].includes(studioTool) && <MixTool {...toolProps} kind={studioTool==="layer.mixer"?"channel-mixer":"selective-color"}/>}
      {toolProps && activeLayer?.smartObject && studioTool==="layer.smartLink" && <SmartLink {...toolProps} source={activeLayer.smartObject}/>}
      {toolProps && activeLayer && studioTool==="layer.placement" && <SmartPlacement {...toolProps} layer={activeLayer}/>}
      {studioTool==="file.versions"&&<LocalVersions doc={doc} close={closeStudio} busy={busyCmd}
        restore={(path,versionLabel)=>openAnyPath(path,{versionLabel})}/>}
      {toolProps && studioTool==="file.assets"&&<AssetLibrary key={checkpointKey(toolProps.doc)} {...toolProps}/>}
      {toolProps && studioTool==="file.webSlices" && <Slices {...toolProps}/>}
      {toolProps && studioTool==="file.photoshop" && <PhotoshopHandoff {...toolProps} openPaths={openPaths}/>}
      {toolProps && studioTool==="file.movie" && <Movie {...toolProps}/>}
      {toolProps && studioTool==="layer.pathType" && <PathTypeDialog {...toolProps} fonts={availableFonts}/>}
      {toolProps && studioTool==="layer.board" && <BoardDialog {...toolProps} frames={activeArtboards}/>}
      {toolProps && studioTool.startsWith("path:") && <PathEdit {...toolProps} pathId={studioTool.slice(5)} />}
      {toolProps?.layer && studioTool==="effect.describe" && <DescribeEdit {...toolProps} layer={toolProps.layer}/>}
      {toolProps && studioTool==="effect.stacks" && <FilterStacks {...toolProps} />}
      {toolProps && studioTool==="file.exportComps" && <ExportComps {...toolProps} />}
      {doc && studioTool==="layer.typeStyles" && <TypeStylesDialog styles={doc.typeStyles??[]} busy={busyCmd}
        active={activeLayer?.text?{...activeLayer.text,name:activeLayer.name,id:activeLayer.id,styleId:activeLayer.typeStyleId}:undefined}
        onClose={closeStudio} onRun={args=>runWorkflowEdit("text.style",args)}/>}
      {doc && fillDialog && fillDialog.key === checkpointKey(doc) && (
        <FillLayerDialog initial={fillDialog.initial} editing={!!fillDialog.layerId} hasSelection={hasSelection}
          busy={busyCmd} onClose={() => setFillDialog(null)} onApply={async (config, useSelection) => {
            if (doc.revision !== fillDialog.revision) throw new Error("The document changed. Reopen the fill editor.");
            if (fillDialog.layerId) {
              await runWorkflowEdit("layer.fillSource", { action:"edit", layerId:fillDialog.layerId, config });
            } else await createFill(config,useSelection);
            setFillDialog(null);
          }} />
      )}
      {doc && workflowAction === "web" && (
        <SaveForWebDialog indexed={isIndexed} busy={busyCmd} onClose={closeWorkflow} onPreview={previewWeb}
          onExport={async (web) => {
            if (await handleExportImage({ format: "png8", quality: 90, matteHex: web.matteHex, bitDepth: 8, web })) closeWorkflow();
          }} />
      )}
      {doc && workflowAction === "table" && paletteColors && (
        <ColorTableDialog colors={paletteColors} busy={busyCmd} onClose={closeWorkflow}
          onApply={(colors) => runWorkflowEdit("image.setColorTable", { colors })} />
      )}
      {doc && activeLayer && workflowAction === "contentScale" && (
        <ContentScaleDialog key={checkpointKey(doc) + activeLayer.id} doc={doc} layer={activeLayer}
          busy={busyCmd} onClose={closeWorkflow} onApply={args => retargetLayer("scale", args)} />
      )}
      {doc && workflowAction && workflowAction !== "contentScale" && workflowAction !== "table" && workflowAction !== "web" && (
        workflowAction === "trim" || workflowAction === "copyLayers" || workflowAction === "revert"
          ? <WorkflowDialog action={workflowAction} documentName={doc.name} busy={busyCmd}
              destinations={destinations.map(({ snapshot }, i) => ({
                id: checkpointKey(snapshot), name: (i+1) + ". " + snapshot.name + " · " + snapshot.width + "×" + snapshot.height,
              }))} onClose={closeWorkflow} onApply={applyWorkflow} />
          : doc.selection && <SelectionOptionsDialog initial={workflowAction} selection={doc.selection}
              busy={busyCmd} onClose={closeWorkflow} onApply={(params) => runWorkflowEdit("select.refine", { ...params })} />
      )}

      {doc && indexedOpen && (
        <IndexedColorDialog
          key={checkpointKey(doc)}
          doc={doc}
          busy={busyCmd}
          onClose={() => setIndexedTarget(null)}
          onOpenProfiles={() => { setIndexedTarget(null); setDialogs({ colorProfileOpen: true }); }}
          onApply={(options) => handleConvertMode("indexed", options)}
        />
      )}

      {doc && (
        <ColorProfileDialog
          open={colorProfileOpen && !indexedOpen}
          doc={doc}
          busy={busyCmd}
          onClose={() => setDialogs({ colorProfileOpen: false })}
          onConvertMode={handleConvertMode}
          onConvertPrecision={handleConvertPrecision}
          onColorProfileAction={handleColorProfileAction}
        />
      )}

      {printBlobUrl && (
        <div className="neuralchroma-print-sheet" aria-hidden="true">
          <img src={printBlobUrl} alt="" />
        </div>
      )}

      {doc && (
        <CanvasSizeDialog
          open={canvasSizeOpen}
          doc={doc}
          onClose={() => setDialogs({ canvasSizeOpen: false })}
          onApply={(opts) => void handleApplyCanvasAndResolution(opts)}
        />
      )}

      {doc && (
        <CompatibilityDialog
          open={compatOpen}
          documentName={doc.name}
          documentPath={doc.path}
          warnings={doc.warnings}
          compatibility={doc.compatibility}
          onClose={() => setDialogs({ compatOpen: false })}
          onCloseDocument={() => void handleCloseDoc(doc.document)}
          onSaveConvertedCopy={() => void handleSaveCopy()}
          onJumpToLayer={(layerId) =>
            handleSelectTarget({ layerId, component: "layer" })
          }
        />
      )}

      <DiagnosticsDialog
        open={diagnosticsOpen}
        doc={doc}
        onClose={() => setDialogs({ diagnosticsOpen: false })}
      />

      <AboutDialog
        open={aboutOpen}
        gimpVersion={worker?.gimpVersion ?? "3.2.8"}
        onClose={() => setDialogs({ aboutOpen: false })}
        onOpenDiagnostics={() => setDialogs({ diagnosticsOpen: true })}
        onOpenShortcuts={() => setKeyboardHelpOpen(true)}
        onOpenManual={() => setManualOpen(true)}
        appVersion={appVersion}
        onCheckUpdates={workday ? undefined : () => void handleCheckForUpdates(true)}
        onReportBug={() => openBugReport()}
      />

      <BugReportDialog
        open={bugReportOpen}
        initialCategory={bugReportSeed.category}
        initialTitle={bugReportSeed.title}
        initialSummary={bugReportSeed.summary}
        diagnosticsContext={{
          appVersion,
          osLabel: platformCaps?.os,
          archLabel: platformCaps?.arch,
          reducedGlass,
          theme: prefs.theme ?? "dark",
          workerRunning: worker?.running ?? false,
          docSummary: doc
            ? `${doc.width}×${doc.height} px · ${doc.precision ?? "u8"} · ${doc.colorProfile?.name ?? "sRGB"} · ${doc.layers.length} layer(s)`
            : null,
        }}
        onClose={() => setBugReportOpen(false)}
      />

      <UpdateCheckDialog
        open={!workday && updateDialogOpen}
        checking={updateChecking}
        result={updateResult}
        error={updateError}
        install={updateInstall}
        onInstall={installOnQuit}
        autoInstallEnabled={prefs.autoInstallUpdates !== false}
        skipped={prefs.skippedUpdateVersion === updateResult?.latestVersion}
        autoCheckEnabled={prefs.autoCheckUpdates !== false}
        onToggleAutoCheck={(enabled) => {
          if (!enabled) cancelPending();
          updatePrefs((p) => ({ ...p, autoCheckUpdates: enabled }));
        }}
        onToggleAutoInstall={(enabled) => {
          if (!enabled) cancelPending();
          updatePrefs((p) => ({ ...p, autoInstallUpdates: enabled }));
        }}
        onRecheck={() => void handleCheckForUpdates(true)}
        onSkipVersion={(ver) => {
          if (ver) cancelPending();
          updatePrefs((p) => ({ ...p, skippedUpdateVersion: ver }));
        }}
        onClose={() => setUpdateDialogOpen(false)}
      />

      <ManualDialog
        appVersion={appVersion}
        open={manualOpen}
        onClose={() => setManualOpen(false)}
      />

      <AutomationDialog
        open={automationOpen}
        onClose={() => setDialogs({ automationOpen: false })}
      />

      <KeyboardHelpDialog
        bindings={quickKeys} commands={shortcutCommands}
        onBindingsChange={bindings=>{
          setQuickKeys(bindings);
          if (!saveQuickKeys(bindings)) setBanner({severity:"warning",message:"Shortcuts apply for this session only. Local storage is unavailable."});
        }}
        open={keyboardHelpOpen}
        locale={activeLocale}
        onClose={() => setKeyboardHelpOpen(false)}
      />

      <AssistDialog
        open={assistOpen}
        doc={doc}
        activeLayer={activeLayer}
        config={assistConfig}
        jobs={assistJobs}
        onClose={() => setDialogs({ assistOpen: false })}
        onConfigUpdated={(cfg) => setAssistConfig(cfg)}
        onJobsChanged={() => {
          void listAssistJobs().then(setAssistJobs).catch(() => {});
        }}
        onAcceptCandidate={handleAcceptAssistCandidate}
      />

      <McpStudioDialog
        onProtocolFailure={handleProtocolFailure}
        open={mcpOpen}
        doc={doc}
        activeLayer={activeLayer}
        servers={mcpServers}
        initialServerId={mcpInitialTarget?.serverId}
        initialToolName={mcpInitialTarget?.toolName}
        onClose={() => setDialogs({ mcpOpen: false })}
        onServersChanged={setMcpServers}
        onInsertAssetAsLayer={(job, asset, masked, recipeHint) =>
          handleInsertMcpAssetAsLayer(job, asset, masked, recipeHint)
        }
        onApplySnapshot={applySnapshot}
        onOpenAssetAsDocument={(asset) => void handleOpenMcpAssetAsDocument(asset)}
        onOpenLocalComfy={() => setDialogs({ assistOpen: true })}
      />

      <dialog
        ref={restartConfirmRef}
        className="native-dialog"
        style={{ width: 460, maxWidth: "calc(100vw - 32px)" }}
        aria-labelledby="restart-confirm-title"
        onCancel={(e) => {
          e.preventDefault();
          restartCancelOnlyRef.current = false;
          setRestartConfirmOpen(false);
        }}
      >
        <div className="dialog-header">
          <h2 id="restart-confirm-title">Restart Engine with Unsaved Documents?</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Cancel engine restart"
            onClick={() => {
              restartCancelOnlyRef.current = false;
              setRestartConfirmOpen(false);
            }}
          >
            ✕
          </button>
        </div>
        <div className="dialog-body" style={{ display: "grid", gap: 10 }}>
          {restartReason && <p role="alert" style={{ margin: 0 }}>{restartReason}</p>}
          <p style={{ margin: 0, lineHeight: 1.5 }}>
            You currently have{" "}
            <strong>
              {tabs.filter(needsSave).length} unsaved document(s)
            </strong>{" "}
            open. Restarting stops the current operation. Unsaved edits since the last verified checkpoint will be lost. Unsaved tabs without a checkpoint or source file cannot be reopened.
          </p>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, opacity: 0.85 }}>
            {tabs
              .filter(needsSave)
              .map((t) => (
                <li key={t.snapshot.document}>{t.snapshot.name}</li>
              ))}
          </ul>
        </div>
        <div className="dialog-footer" style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              restartCancelOnlyRef.current = false;
              setRestartConfirmOpen(false);
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void handleRestartWorker(true)}
          >
            Restart Engine &amp; Recover Checkpoints
          </button>
        </div>
      </dialog>
    </div>
  );
};
