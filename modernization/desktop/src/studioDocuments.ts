import {
  ActiveTarget,
  DocumentSnapshot,
  FilterProperties,
  LayerNode,
  McpOutputAsset,
  McpRunJob,
  McpServerConfig,
  RecoveryEntry,
  SupportedFilterOp,
  VisionStaleConflict,
} from "./protocol";
import { type UncertaintyStamp, type ImportWarning, needsSave } from "./utils/documentEdits";
import { InspectionBackdrop, ViewportSnapshot } from "./canvas/TileCanvasController";
import type { MaskView } from "./protocol";
import { AiLayerSourceBinding } from "./utils/mcpIntelligence";

export type MaskEditor = MaskView & { white: boolean };

export interface OpenTab {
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
export function dirtySmartContents(tabs: OpenTab[]) {
  return [...tabs].reverse().find((tab) => tab.smartParent && needsSave(tab));
}

export function pruneSelectedDescendants(layers: LayerNode[], ids: string[]): string[] {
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

export function isInternalRecoveryPath(path: string): boolean {
  if (!path) return false;
  const norm = path.replace(/\\/g, "/").toLowerCase();
  return norm.includes("/recovery/") && /-gen\d+(?:-\d+)*\.xcf$/.test(norm);
}

// Local AI recipes for a saved XCF are indexed by its durable path, independently
// of the checkpoint UUID that rotates on each save.
export function recipeDocumentId(tab: OpenTab): string {
  const { path, imported, document } = tab.snapshot;
  return path && !imported && !isInternalRecoveryPath(path) ? path : tab.recoveryKey ?? document;
}

export interface ActionBanner {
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

export interface OpacityGestureState {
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

export interface EffectPreviewState {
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

export function exportRecordKey(
  snap: Pick<DocumentSnapshot, "session" | "document" | "incarnation">
): string {
  return `${snap.session ?? ""}:${snap.document}:${snap.incarnation}`;
}

export const BROWSER_PREVIEW_MCP_SERVERS: McpServerConfig[] = [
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
