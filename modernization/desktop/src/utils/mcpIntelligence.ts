import {
  DocumentSnapshot,
  LayerNode,
  McpCanvasSource,
  McpImageFormat,
  McpServerConfig,
  McpToolSpec,
} from "../protocol";

/* ============================================================================
   1. Curated MCP Provider Marketplace Catalog
   ============================================================================ */

export type MarketplaceCategory =
  | "all"
  | "image-gen"
  | "edit-inpaint"
  | "upscale-relight"
  | "3d-motion"
  | "local";

export type PricingTier = "free-local" | "pay-per-run" | "credits" | "freemium";

export interface MarketplaceProvider {
  id: string;
  name: string;
  providerHint: string;
  tagline: string;
  description: string;
  category: Exclude<MarketplaceCategory, "all">;
  capabilities: string[];
  pricingTier: PricingTier;
  pricingSummary: string;
  typicalUsdPerRun: number | null;
  transport: "http" | "stdio";
  url: string;
  authMode: "oauth" | "apikey" | "none";
  keysUrl: string;
  headerKey: string;
  headerPrefix: string;
  placeholderKey: string;
  accent: string;
  monogram: string;
  featured?: boolean;
  isLocalComfy?: boolean;
}

export const MARKETPLACE_CATEGORIES: { id: MarketplaceCategory; label: string }[] = [
  { id: "all", label: "All Providers" },
  { id: "image-gen", label: "Image Gen" },
  { id: "edit-inpaint", label: "Inpaint & Edit" },
  { id: "upscale-relight", label: "Upscale & Relight" },
  { id: "3d-motion", label: "Motion & 3D" },
  { id: "local", label: "Free / Local" },
];

export const MARKETPLACE_PROVIDERS: MarketplaceProvider[] = [
  {
    id: "fal",
    name: "fal.ai",
    providerHint: "fal",
    tagline: "Flux Pro, Kontext Edit, Recraft & Upscalers",
    description:
      "Official fal.ai MCP Relay with Streamable HTTP & OAuth 2.1 — run Flux 1.1 Pro, Flux Kontext, Recraft V3, Clarity Upscaler, BiRefNet background removal, and 600+ fast endpoints.",
    category: "image-gen",
    capabilities: ["Text-to-Image", "Inpaint", "Upscale", "Remove BG", "OAuth 2.1"],
    pricingTier: "pay-per-run",
    pricingSummary: "Pay-per-run · ~$0.01–$0.06 / img",
    typicalUsdPerRun: 0.035,
    transport: "http",
    url: "https://mcp.fal.ai/mcp-relay",
    authMode: "oauth",
    keysUrl: "https://fal.ai/dashboard/keys",
    headerKey: "Authorization",
    headerPrefix: "Key ",
    placeholderKey: "fal_...",
    accent: "#06b6d4",
    monogram: "f",
    featured: true,
  },
  {
    id: "scenario",
    name: "Scenario",
    providerHint: "scenario",
    tagline: "Custom Trained Models, GPT Image, Flux & Game Art",
    description:
      "Full Guided Studio catalog with schema-aware model discovery, multipart canvas uploads, style-consistent fine-tuned checkpoints, inpainting, and background removal.",
    category: "edit-inpaint",
    capabilities: ["Guided Catalog", "Inpaint", "Style Models", "Remove BG", "OAuth 2.1"],
    pricingTier: "credits",
    pricingSummary: "Credits · ~$0.03–$0.08 / run",
    typicalUsdPerRun: 0.05,
    transport: "http",
    url: "https://mcp.scenario.com/mcp",
    authMode: "oauth",
    keysUrl: "https://app.scenario.com/settings/api-keys",
    headerKey: "Authorization",
    headerPrefix: "Bearer ",
    placeholderKey: "api_...",
    accent: "#3b82f6",
    monogram: "S",
    featured: true,
  },
  {
    id: "magnific",
    name: "Magnific",
    providerHint: "magnific",
    tagline: "4× Creative Upscaler, Relight & Mystic Gen",
    description:
      "Industry-leading creative hallucination upscaler, precision studio relighting, skin detail recovery, and Mystic photoreal generation.",
    category: "upscale-relight",
    capabilities: ["4× Upscale", "Relight", "Mystic Gen", "OAuth 2.1"],
    pricingTier: "credits",
    pricingSummary: "Credits · ~$0.08–$0.25 / upscale",
    typicalUsdPerRun: 0.12,
    transport: "http",
    url: "https://mcp.magnific.com",
    authMode: "oauth",
    keysUrl: "https://www.magnific.com",
    headerKey: "x-magnific-api-key",
    headerPrefix: "",
    placeholderKey: "FPSX...",
    accent: "#f59e0b",
    monogram: "M",
    featured: true,
  },
  {
    id: "replicate",
    name: "Replicate",
    providerHint: "replicate",
    tagline: "Thousands of Open-Source Vision & Image Models",
    description:
      "Official Replicate MCP endpoint connecting Flux, SDXL, Real-ESRGAN, IC-Light, ControlNet, and community open-weights vision pipelines.",
    category: "image-gen",
    capabilities: ["Open Weights", "Upscale", "Inpaint", "ControlNet", "OAuth 2.1"],
    pricingTier: "pay-per-run",
    pricingSummary: "Pay-per-second · ~$0.01–$0.05 / run",
    typicalUsdPerRun: 0.03,
    transport: "http",
    url: "https://mcp.replicate.com/sse",
    authMode: "oauth",
    keysUrl: "https://replicate.com/account/api-tokens",
    headerKey: "Authorization",
    headerPrefix: "Bearer ",
    placeholderKey: "r8_...",
    accent: "#10b981",
    monogram: "R",
    featured: true,
  },
  {
    id: "hedra",
    name: "Hedra",
    providerHint: "hedra",
    tagline: "Character Portraits, Relighting & Motion",
    description:
      "Consistent character generation, expressive editorial portraits, scene relighting, and animated character shots.",
    category: "3d-motion",
    capabilities: ["Portraits", "Relight", "Motion", "OAuth 2.1"],
    pricingTier: "credits",
    pricingSummary: "Credits · ~$0.05–$0.15 / run",
    typicalUsdPerRun: 0.08,
    transport: "http",
    url: "https://mcp.hedra.com",
    authMode: "oauth",
    keysUrl: "https://www.hedra.com/app/settings",
    headerKey: "X-API-Key",
    headerPrefix: "",
    placeholderKey: "sk-hedra-...",
    accent: "#ec4899",
    monogram: "H",
  },
  {
    id: "higgsfield",
    name: "Higgsfield",
    providerHint: "higgsfield",
    tagline: "Editorial Photo & Cinematic Motion Studio",
    description:
      "Editorial fashion aesthetics, camera-directed cinema shots, look-consistent product staging, and generative motion.",
    category: "3d-motion",
    capabilities: ["Editorial Gen", "Camera Control", "Motion", "OAuth 2.1"],
    pricingTier: "credits",
    pricingSummary: "Credits · ~$0.06–$0.18 / run",
    typicalUsdPerRun: 0.09,
    transport: "http",
    url: "https://mcp.higgsfield.ai/mcp",
    authMode: "oauth",
    keysUrl: "https://higgsfield.ai",
    headerKey: "Authorization",
    headerPrefix: "Bearer ",
    placeholderKey: "hf_live_...",
    accent: "#a855f7",
    monogram: "Hf",
  },
  {
    id: "huggingface",
    name: "Hugging Face Spaces",
    providerHint: "custom",
    tagline: "Open-Source Gradio & Diffusers MCP Endpoints",
    description:
      "Connect directly to the Hugging Face MCP hub for open-source Flux, Qwen-Image, depth estimators, background removers, and community Gradio Spaces.",
    category: "local",
    capabilities: ["Open Source", "Spaces MCP", "Free Tier", "OAuth 2.1"],
    pricingTier: "freemium",
    pricingSummary: "Free ZeroGPU tier · Pro optional",
    typicalUsdPerRun: 0.0,
    transport: "http",
    url: "https://huggingface.co/mcp",
    authMode: "oauth",
    keysUrl: "https://huggingface.co/settings/tokens",
    headerKey: "Authorization",
    headerPrefix: "Bearer ",
    placeholderKey: "hf_...",
    accent: "#eab308",
    monogram: "HF",
  },
  {
    id: "bfl",
    name: "Black Forest Labs",
    providerHint: "custom",
    tagline: "FLUX.1 Pro, Kontext & Fill Inpainting",
    description:
      "Direct high-fidelity FLUX Pro, FLUX Fill masked inpainting, and FLUX Kontext instruction editing via MCP gateway or API key.",
    category: "edit-inpaint",
    capabilities: ["FLUX Fill", "Kontext Edit", "Photoreal", "API Key"],
    pricingTier: "pay-per-run",
    pricingSummary: "Pay-per-run · ~$0.04–$0.06 / img",
    typicalUsdPerRun: 0.05,
    transport: "http",
    url: "https://mcp.bfl.ai/mcp",
    authMode: "apikey",
    keysUrl: "https://api.bfl.ai/",
    headerKey: "x-key",
    headerPrefix: "",
    placeholderKey: "bfl_...",
    accent: "#f97316",
    monogram: "BF",
  },
  {
    id: "comfyui-local",
    name: "Local ComfyUI",
    providerHint: "comfyui",
    tagline: "100% Free, Offline Local GPU Workflows",
    description:
      "Run Flux, SDXL, ControlNet, IP-Adapter, and custom node pipelines locally on Apple Silicon or NVIDIA with zero cloud fees and full privacy.",
    category: "local",
    capabilities: ["Free Forever", "100% Offline", "Custom Nodes", "Inpaint"],
    pricingTier: "free-local",
    pricingSummary: "Free · Runs on your own hardware",
    typicalUsdPerRun: 0,
    transport: "http",
    url: "http://127.0.0.1:8188",
    authMode: "none",
    keysUrl: "https://github.com/comfyanonymous/ComfyUI",
    headerKey: "",
    headerPrefix: "",
    placeholderKey: "",
    accent: "#22c55e",
    monogram: "C",
    featured: true,
    isLocalComfy: true,
  },
];

/* ============================================================================
   2. Cost Transparency Estimator & Session Spend Ledger
   ============================================================================ */

export interface CostEstimate {
  usd: number | null;
  credits: number | null;
  source: "provider" | "estimated" | "free" | "unknown";
  label: string;
  detail: string;
}

const SESSION_SPEND_KEY = "neuralchroma:mcp-session-spend:v1";

export interface SessionSpendSummary {
  totalUsd: number;
  runCount: number;
  freeRuns: number;
}

export function getSessionSpend(): SessionSpendSummary {
  try {
    const raw = sessionStorage.getItem(SESSION_SPEND_KEY);
    if (!raw) return { totalUsd: 0, runCount: 0, freeRuns: 0 };
    const parsed = JSON.parse(raw) as Partial<SessionSpendSummary>;
    return {
      totalUsd: Number(parsed.totalUsd) || 0,
      runCount: Number(parsed.runCount) || 0,
      freeRuns: Number(parsed.freeRuns) || 0,
    };
  } catch {
    return { totalUsd: 0, runCount: 0, freeRuns: 0 };
  }
}

export function recordSessionSpend(est: CostEstimate): SessionSpendSummary {
  const cur = getSessionSpend();
  const next: SessionSpendSummary = {
    totalUsd: cur.totalUsd + (est.usd && est.usd > 0 ? est.usd : 0),
    runCount: cur.runCount + 1,
    freeRuns: cur.freeRuns + (est.source === "free" ? 1 : 0),
  };
  try {
    sessionStorage.setItem(SESSION_SPEND_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function formatUsd(amount: number): string {
  if (amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

/**
 * Inspects live provider tool metadata (description + JSON Schema defaults/annotations)
 * for explicit USD or credit pricing, falling back cleanly to transparent estimated
 * provider ranges or "Free (Local)" without ever misrepresenting estimates as exact bills.
 */
export function estimateToolCost(
  server: McpServerConfig | null | undefined,
  tool: McpToolSpec | null | undefined,
  formValues?: Record<string, unknown>
): CostEstimate {
  if (!server) {
    return {
      usd: null,
      credits: null,
      source: "unknown",
      label: "No provider",
      detail: "Select a provider to estimate cost",
    };
  }

  const hint = (server.providerHint || "").toLowerCase();
  const url = (server.url || "").toLowerCase();
  const isLocalHttp =
    hint === "comfyui" ||
    url.includes("127.0.0.1") ||
    url.includes("localhost") ||
    url.includes("[::1]");

  if (isLocalHttp) {
    return {
      usd: 0,
      credits: 0,
      source: "free",
      label: "Free · Local",
      detail: "Runs locally on your machine with zero cloud API cost",
    };
  }

  if (server.transport === "stdio") {
    return {
      usd: null,
      credits: null,
      source: "unknown",
      label: "Local / Custom CLI",
      detail: "Runs via local stdio process — may incur API charges if configured with paid cloud keys",
    };
  }

  const count = Math.max(
    1,
    Math.min(
      8,
      Number(
        formValues?.num_images ??
          formValues?.numImages ??
          formValues?.num_outputs ??
          formValues?.batch_size ??
          formValues?.n ??
          1
      ) || 1
    )
  );

  // 1. Check if the provider explicitly exposed pricing in the tool description or schema!
  const schemaText = tool
    ? `${tool.description || ""} ${JSON.stringify(tool.inputSchema || {}).slice(0, 1200)}`
    : "";

  const usdMatch = schemaText.match(/\$\s*([0-9]+(?:\.[0-9]+)?)/);
  if (usdMatch) {
    const unit = parseFloat(usdMatch[1]);
    if (Number.isFinite(unit) && unit >= 0 && unit < 50) {
      const total = unit * count;
      return {
        usd: total,
        credits: null,
        source: "provider",
        label: `${formatUsd(total)}`,
        detail: `Provider-stated ${formatUsd(unit)}/run × ${count}`,
      };
    }
  }

  const creditMatch = schemaText.match(/([0-9]+(?:\.[0-9]+)?)\s*credits?/i);
  if (creditMatch) {
    const unitCr = parseFloat(creditMatch[1]);
    if (Number.isFinite(unitCr) && unitCr > 0 && unitCr < 10000) {
      const totalCr = Math.round(unitCr * count * 10) / 10;
      return {
        usd: null,
        credits: totalCr,
        source: "provider",
        label: `${totalCr} cr`,
        detail: `Provider-stated ${unitCr} credits/run × ${count}`,
      };
    }
  }

  // 2. Check if it's a read-only / utility / search tool (zero generation cost)
  const tname = (tool?.name || "").toLowerCase();
  if (
    tname.includes("list") ||
    tname.includes("search") ||
    tname.includes("get") ||
    tname.includes("schema") ||
    tname.includes("status") ||
    tname.includes("usage") ||
    tname.includes("diagnostics") ||
    tname.includes("upload")
  ) {
    return {
      usd: 0,
      credits: 0,
      source: "free",
      label: "Free · Metadata",
      detail: "Discovery or utility call — no generation credits consumed",
    };
  }

  // 3. Transparent estimated cost based on provider & operation class
  const preset = MARKETPLACE_PROVIDERS.find(
    (p) => p.providerHint === hint || p.id === hint
  );
  let unitEst = preset?.typicalUsdPerRun ?? null;
  if (unitEst !== null && unitEst > 0) {
    if (tname.includes("video") || tname.includes("motion")) {
      unitEst *= 3.0;
    } else if (tname.includes("upscale") || tname.includes("4x")) {
      unitEst *= 1.6;
    } else if (tname.includes("remove_bg") || tname.includes("mask") || tname.includes("segment")) {
      unitEst *= 0.35;
    }
    const total = unitEst * count;
    return {
      usd: total,
      credits: null,
      source: "estimated",
      label: `Est. ~${formatUsd(total)}`,
      detail: `Estimated ${formatUsd(unitEst)}/run × ${count} (provider did not expose exact per-call price in schema)`,
    };
  }

  return {
    usd: null,
    credits: null,
    source: "unknown",
    label: "Provider-billed",
    detail: "This MCP server did not expose pricing metadata — billed by your provider account",
  };
}

/* ============================================================================
   3. Context-Aware AI Tool Recommendations
   ============================================================================ */

export interface ContextAiRecommendation {
  id: string;
  title: string;
  reason: string;
  badge: string;
  promptHint: string;
  preferredScope: "selection" | "layer" | "canvas" | "new";
  bindingSource: McpCanvasSource;
  matchedServerId: string | null;
  matchedServerName: string | null;
  matchedToolName: string | null;
  suggestedMarketplaceId: string;
  estimatedLabel: string;
}

function findBestConnectedTool(
  servers: McpServerConfig[],
  keywords: string[]
): { server: McpServerConfig; tool: McpToolSpec } | null {
  let best: { server: McpServerConfig; tool: McpToolSpec; score: number } | null = null;
  for (const srv of servers) {
    if (!srv.enabled || srv.cachedTools.length === 0) continue;
    for (const tool of srv.cachedTools) {
      const hay = `${tool.name} ${tool.title || ""} ${tool.description}`.toLowerCase();
      let score = 0;
      for (const kw of keywords) {
        if (tool.name.toLowerCase().includes(kw)) score += 4;
        else if (hay.includes(kw)) score += 2;
      }
      if (tool.name === "model_run") score += 2;
      if (score > 0 && (!best || score > best.score)) {
        best = { server: srv, tool, score };
      }
    }
  }
  return best ? { server: best.server, tool: best.tool } : null;
}

export function getContextAwareAiRecommendations(
  doc: DocumentSnapshot | null,
  activeLayer: LayerNode | null,
  servers: McpServerConfig[]
): ContextAiRecommendation[] {
  const recs: ContextAiRecommendation[] = [];
  const hasSelection = Boolean(doc?.selection && !doc.selection.empty);
  const selW = doc?.selection?.width ?? 0;
  const selH = doc?.selection?.height ?? 0;

  if (!doc) {
    const genMatch = findBestConnectedTool(servers, ["generate", "text_to_image", "txt2img", "image", "flux", "model_run"]);
    const genEst = genMatch ? estimateToolCost(genMatch.server, genMatch.tool) : null;
    recs.push({
      id: "ctx-new-canvas",
      title: "Generate New Canvas Artwork",
      reason: "No document open — create an image directly into a fresh NeuralChroma tab",
      badge: "New Doc",
      promptHint: "Editorial studio product photograph on dark matte obsidian with dramatic cyan rim lighting",
      preferredScope: "new",
      bindingSource: "full-canvas",
      matchedServerId: genMatch?.server.id ?? null,
      matchedServerName: genMatch?.server.name ?? null,
      matchedToolName: genMatch?.tool.name ?? null,
      suggestedMarketplaceId: "fal",
      estimatedLabel: genEst?.label ?? "Est. ~$0.03",
    });
    return recs;
  }

  // 1. Active Selection -> Generative Inpaint & Object Removal
  if (hasSelection) {
    const inpMatch = findBestConnectedTool(servers, ["inpaint", "edit", "fill", "kontext", "model_run", "generate"]);
    const inpEst = inpMatch ? estimateToolCost(inpMatch.server, inpMatch.tool) : null;
    recs.push({
      id: "ctx-selection-inpaint",
      title: "Generative Fill Inside Selection",
      reason: `Active ${Math.round(selW)}×${Math.round(selH)} px selection — blends cleanly as a masked non-destructive layer`,
      badge: "Selection",
      promptHint: "Seamlessly replace selected area matching scene lighting and perspective",
      preferredScope: "selection",
      bindingSource: "selection-crop",
      matchedServerId: inpMatch?.server.id ?? null,
      matchedServerName: inpMatch?.server.name ?? null,
      matchedToolName: inpMatch?.tool.name ?? null,
      suggestedMarketplaceId: "fal",
      estimatedLabel: inpEst?.label ?? "Est. ~$0.04",
    });
  }

  // 2. Low-Resolution Layer or Document -> 2×/4× Creative Upscale
  const targetW = activeLayer ? activeLayer.width : doc.width;
  const targetH = activeLayer ? activeLayer.height : doc.height;
  if (targetW > 0 && targetH > 0 && Math.max(targetW, targetH) <= 1400) {
    const upMatch = findBestConnectedTool(servers, ["upscale", "enhance", "super_res", "esrgan", "clarity", "magnific"]);
    const upEst = upMatch ? estimateToolCost(upMatch.server, upMatch.tool) : null;
    recs.push({
      id: "ctx-upscale-layer",
      title: "4× Creative Upscale & Detail Recovery",
      reason: `Active ${activeLayer ? `layer "${activeLayer.name}"` : "canvas"} is ${targetW}×${targetH} px — ideal for high-res upscaling`,
      badge: "Low-Res",
      promptHint: "Ultra-sharp photorealistic detail preservation, natural micro-texture, 4x upscale",
      preferredScope: activeLayer ? "layer" : "canvas",
      bindingSource: activeLayer ? "active-layer" : "full-canvas",
      matchedServerId: upMatch?.server.id ?? null,
      matchedServerName: upMatch?.server.name ?? null,
      matchedToolName: upMatch?.tool.name ?? null,
      suggestedMarketplaceId: "magnific",
      estimatedLabel: upEst?.label ?? "Est. ~$0.12",
    });
  }

  // 3. Text Layer Selected -> Stylized 3D / Material Typography
  if (activeLayer?.kind === "text") {
    const txtMatch = findBestConnectedTool(servers, ["edit", "style", "render", "controlnet", "generate", "model_run"]);
    const txtEst = txtMatch ? estimateToolCost(txtMatch.server, txtMatch.tool) : null;
    recs.push({
      id: "ctx-stylize-text",
      title: "Stylize Typography into 3D / Glass Material",
      reason: `Text layer "${activeLayer.name}" is active — transform letterforms while preserving editable text underneath`,
      badge: "Text Layer",
      promptHint: "Render this typography in sculpted optical dichroic glass with studio rim lighting",
      preferredScope: "layer",
      bindingSource: "active-layer",
      matchedServerId: txtMatch?.server.id ?? null,
      matchedServerName: txtMatch?.server.name ?? null,
      matchedToolName: txtMatch?.tool.name ?? null,
      suggestedMarketplaceId: "scenario",
      estimatedLabel: txtEst?.label ?? "Est. ~$0.05",
    });
  }

  // 4. Unmasked Raster Layer -> Background Removal / Relight
  if (activeLayer && activeLayer.kind !== "group" && !activeLayer.hasMask) {
    const bgMatch = findBestConnectedTool(servers, ["remove_bg", "background", "segment", "matte", "birefnet", "relight"]);
    const bgEst = bgMatch ? estimateToolCost(bgMatch.server, bgMatch.tool) : null;
    recs.push({
      id: "ctx-subject-relight",
      title: bgMatch?.tool.name.toLowerCase().includes("relight")
        ? "AI Studio Relighting"
        : "Isolate Subject / Remove Background",
      reason: `Layer "${activeLayer.name}" has no layer mask yet — isolate cleanly or relight non-destructively`,
      badge: "No Mask",
      promptHint: "Clean studio subject isolation with crisp hair and edge alpha",
      preferredScope: "layer",
      bindingSource: "active-layer",
      matchedServerId: bgMatch?.server.id ?? null,
      matchedServerName: bgMatch?.server.name ?? null,
      matchedToolName: bgMatch?.tool.name ?? null,
      suggestedMarketplaceId: "fal",
      estimatedLabel: bgEst?.label ?? "Est. ~$0.01",
    });
  }

  // 5. Always offer Canvas Relight / Style Variation as a versatile fallback
  if (recs.length < 3) {
    const relightMatch = findBestConnectedTool(servers, ["relight", "edit", "kontext", "style", "img2img", "model_run"]);
    const relEst = relightMatch ? estimateToolCost(relightMatch.server, relightMatch.tool) : null;
    recs.push({
      id: "ctx-relight-canvas",
      title: "Relight & Restyle Active Canvas",
      reason: `Transform mood and lighting on "${doc.name}" non-destructively on a new top layer`,
      badge: "Canvas",
      promptHint: "Golden hour cinematic directional sunlight with soft atmospheric haze, preserve composition",
      preferredScope: "canvas",
      bindingSource: "full-canvas",
      matchedServerId: relightMatch?.server.id ?? null,
      matchedServerName: relightMatch?.server.name ?? null,
      matchedToolName: relightMatch?.tool.name ?? null,
      suggestedMarketplaceId: "magnific",
      estimatedLabel: relEst?.label ?? "Est. ~$0.05",
    });
  }

  return recs.slice(0, 3);
}

/* ============================================================================
   4. Unified Cross-Provider Parameter Classification & Normalization (P2)
   ============================================================================ */

export type McpFieldRole = "prompt" | "negative-prompt" | "image" | "mask" | "other";

export interface McpFieldClassification {
  role: McpFieldRole;
  priority: number; // higher = stronger exact match
  isArray: boolean;
  maskNeedsAlpha: boolean;
}

/** Nullable Pydantic fields keep annotations/defaults on the outer schema. */
export function effectiveMcpFieldSchema(def: Record<string, unknown>): Record<string, unknown> {
  const variants = def.anyOf ?? def.oneOf;
  if (!Array.isArray(variants)) return def;
  const choices = variants.filter((v) => v && typeof v === "object" && v.type !== "null");
  // A tool accepting both a single image and a list has always used list bindings.
  const branch = choices.find((v) => v.type === "array") ?? choices[0];
  if (!branch) return def;
  const { anyOf, oneOf, ...outer } = def;
  return { ...effectiveMcpFieldSchema(branch), ...outer };
}

export function defaultMcpImageFormat(
  field: { key: string; isArray: boolean; format?: unknown; items?: unknown },
  supportsPreparedUpload: boolean
): McpImageFormat {
  const { key, isArray, items } = field;
  const itemFormat = items && typeof items === "object"
    ? effectiveMcpFieldSchema(items as Record<string, unknown>).format
    : undefined;
  const expectsUrl = /ur[il]s?$/i.test(key) ||
    [field.format, itemFormat].some((format) => format === "uri" || format === "url" || format === "uri-reference");
  if (supportsPreparedUpload && expectsUrl && !/_ids?$/i.test(key)) {
    return isArray ? "prepared-upload-url-array" : "prepared-upload-url";
  }
  return isArray ? "data-uri-array" : "data-uri";
}

const NON_IMAGE_SETTING_KEYS = new Set([
  "image_size",
  "image_format",
  "image_count",
  "image_quality",
  "image_width",
  "image_height",
  "image_aspect",
  "image_ratio",
  "image_style",
  "image_guidance",
  "image_strength",
  "image_scale",
  "image_type",
  "image_mode",
  "image_encoding",
  "output_format",
  "num_images",
  "num_frames",
  "frame_rate",
  "fps",
  "aspect_ratio",
]);

const NON_IMAGE_SETTING_SUFFIX =
  /(?:_size|_format|_count|_quality|_width|_height|_ratio|_aspect|_style|_strength|_scale|_guidance|_mode|_type|_encoding|_blur|_expand|_dilation|_feather|_margin|_padding|_threshold)$/;

/**
 * Single source of truth for classifying an MCP tool or model schema field across
 * Inline AI Bar, MCP Studio, Scenario Guided Studio, and Workflow Chains.
 * Guarantees:
 * - `negative_prompt` / `neg_prompt` is NEVER classified as `prompt`.
 * - `image_size` / `image_format` / `image_count` / `image_quality` / numeric & enum
 *   settings are NEVER classified as `image` inputs.
 */
export function classifyMcpField(
  key: string,
  schema: Record<string, unknown>
): McpFieldClassification {
  const def = effectiveMcpFieldSchema(schema);
  const rawType = Array.isArray(def.type)
    ? String(def.type.find((t) => t !== "null") ?? "string").toLowerCase()
    : String(def.type ?? "string").toLowerCase();
  const kind = String(def.kind ?? "").toLowerCase();
  const desc = (
    typeof def.description === "string"
      ? def.description
      : typeof def.help === "string"
      ? def.help
      : ""
  ).toLowerCase();
  const k = key.toLowerCase();
  const isArray = Boolean(def.array) || rawType.includes("array");
  const hasEnum = Array.isArray(def.enum) && def.enum.length > 0;

  // Never confuse video/audio/3D slots with image inputs
  const isNonImageMedia =
    kind === "video" ||
    kind === "audio" ||
    kind === "3d" ||
    k.includes("video") ||
    k.includes("audio");
  if (isNonImageMedia) {
    return { role: "other", priority: 0, isArray, maskNeedsAlpha: false };
  }

  // Explicitly detect negative prompts FIRST so they never steal the primary prompt slot
  if (
    rawType === "string" &&
    (k === "negative_prompt" ||
      k === "neg_prompt" ||
      k === "negative" ||
      k.includes("negative") ||
      k.startsWith("neg_") ||
      k.includes("_neg_") ||
      k.includes("uncond"))
  ) {
    return {
      role: "negative-prompt",
      priority: k === "negative_prompt" ? 100 : 80,
      isArray: false,
      maskNeedsAlpha: false,
    };
  }

  // Non-image scalar/config settings (image_size, image_format, mask_blur, etc.)
  const explicitFileType =
    kind === "image" ||
    rawType === "file" ||
    rawType === "file_array" ||
    rawType === "image" ||
    rawType === "asset" ||
    rawType.includes("file");
  const isScalarNonString = rawType === "number" || rawType === "integer" || rawType === "boolean";
  const isSettingKey =
    !explicitFileType &&
    (NON_IMAGE_SETTING_KEYS.has(k) || NON_IMAGE_SETTING_SUFFIX.test(k) || hasEnum || isScalarNonString);

  // A reference to a server asset is a last resort, even if marked kind=image.
  // Do not promote unrelated identifiers like model_id or project_id.
  const idField = /_ids?$/.test(k);
  if (idField && !k.includes("mask") &&
      (explicitFileType || /(?:^|_)(?:image|asset|photo|img|reference|file)_ids?$/.test(k))) {
    return { role: "image", priority: 55, isArray, maskNeedsAlpha: false };
  }

  // Mask inputs
  if (!isSettingKey && (k === "mask" || k === "mask_url" || k === "mask_image" || k === "inpaint_mask" || k === "alpha_mask" || k.includes("mask") || desc.includes("inpaint mask"))) {
    const maskNeedsAlpha =
      String(def.background_behavior ?? "").toLowerCase() === "transparent" ||
      desc.includes("alpha channel") ||
      desc.includes("transparent pixels are edited");
    const prio =
      k === "mask_url" || k === "mask_image" || k === "mask" || k === "inpaint_mask" ? 100 : 75;
    return { role: "mask", priority: idField ? 55 : prio, isArray, maskNeedsAlpha };
  }

  // Image / canvas inputs
  if (!isSettingKey) {
    const exactImageKeys: Record<string, number> = {
      image_url: 100,
      image_input: 96,
      image: 98,
      input_image: 96,
      source_image: 94,
      init_image: 92,
      image_path: 90,
      image_urls: 88,
      images: 86,
      reference_image: 84,
      reference_images: 82,
    };
    if (k in exactImageKeys) {
      return { role: "image", priority: exactImageKeys[k], isArray, maskNeedsAlpha: false };
    }
    if (
      explicitFileType ||
      k.includes("image_url") ||
      k.includes("_image") ||
      k.includes("imageurl") ||
      k.includes("img_url") ||
      k.includes("photo") ||
      k.includes("init_img") ||
      k.includes("source_file") ||
      (k.includes("reference") && !k.includes("strength") && !k.includes("weight") && !k.includes("scale")) ||
      desc.includes("input image") ||
      desc.includes("asset_id") ||
      desc.includes("data uri") ||
      desc.includes("base64")
    ) {
      return {
        role: "image",
        priority: idField ? 55 : explicitFileType ? 85 : 70,
        isArray,
        maskNeedsAlpha: false,
      };
    }
  }

  // Primary prompt inputs
  if (rawType === "string" && !hasEnum) {
    const exactPromptKeys: Record<string, number> = {
      prompt: 100,
      positive_prompt: 95,
      text_prompt: 92,
      instruction: 90,
      edit_instruction: 88,
    };
    if (k in exactPromptKeys) {
      return { role: "prompt", priority: exactPromptKeys[k], isArray: false, maskNeedsAlpha: false };
    }
    if (
      k.includes("prompt") ||
      k.includes("instruction") ||
      k.includes("caption") ||
      k.includes("scene")
    ) {
      return { role: "prompt", priority: 70, isArray: false, maskNeedsAlpha: false };
    }
  }

  return { role: "other", priority: 0, isArray, maskNeedsAlpha: false };
}

export interface UnifiedSchemaMap {
  promptKey: string | null;
  negativePromptKey: string | null;
  imageKey: string | null;
  maskKey: string | null;
  seedKey: string | null;
  guidanceKey: string | null;
  strengthKey: string | null;
  stepsKey: string | null;
  countKey: string | null;
  aspectKey: string | null;
  mappedKeys: Set<string>;
}

export function extractUnifiedParams(inputSchema: Record<string, unknown> | undefined): UnifiedSchemaMap {
  const props =
    inputSchema && typeof inputSchema.properties === "object" && inputSchema.properties
      ? (inputSchema.properties as Record<string, Record<string, unknown>>)
      : {};
  const entries = Object.entries(props);
  const keys = Object.keys(props);

  let promptKey: string | null = null;
  let promptPrio = -1;
  let negativePromptKey: string | null = null;
  let negPrio = -1;
  let imageKey: string | null = null;
  let imagePrio = -1;
  let maskKey: string | null = null;
  let maskPrio = -1;

  for (const [k, def] of entries) {
    const c = classifyMcpField(k, def ?? {});
    if (c.role === "prompt" && c.priority > promptPrio) {
      promptKey = k;
      promptPrio = c.priority;
    } else if (c.role === "negative-prompt" && c.priority > negPrio) {
      negativePromptKey = k;
      negPrio = c.priority;
    } else if (c.role === "image" && c.priority > imagePrio) {
      imageKey = k;
      imagePrio = c.priority;
    } else if (c.role === "mask" && c.priority > maskPrio) {
      maskKey = k;
      maskPrio = c.priority;
    }
  }

  const pick = (candidates: string[], exclude?: Set<string>): string | null => {
    for (const c of candidates) {
      const exact = keys.find((k) => !exclude?.has(k) && k.toLowerCase() === c);
      if (exact) return exact;
    }
    for (const c of candidates) {
      const partial = keys.find((k) => !exclude?.has(k) && k.toLowerCase().includes(c));
      if (partial) return partial;
    }
    return null;
  };

  if (!promptKey) {
    const excludePrompt = new Set<string>(
      [negativePromptKey, imageKey, maskKey].filter((x): x is string => Boolean(x))
    );
    promptKey = pick(["description", "query"], excludePrompt);
  }

  const taken = new Set<string>(
    [promptKey, negativePromptKey, imageKey, maskKey].filter((x): x is string => Boolean(x))
  );
  const seedKey = pick(["seed", "random_seed"], taken);
  const guidanceKey = pick(["guidance_scale", "cfg_scale", "guidance", "cfg", "creativity"], taken);
  const strengthKey = pick(["strength", "denoising_strength", "denoise", "image_strength", "resemblance"], taken);
  const stepsKey = pick(["num_inference_steps", "inference_steps", "steps"], taken);
  const countKey = pick(["num_images", "num_outputs", "batch_size", "samples", "n"], taken);
  const aspectKey = pick(["aspect_ratio", "image_size", "size", "resolution"], taken);

  const mappedKeys = new Set<string>();
  for (const k of [
    promptKey,
    negativePromptKey,
    imageKey,
    maskKey,
    seedKey,
    guidanceKey,
    strengthKey,
    stepsKey,
    countKey,
    aspectKey,
  ]) {
    if (k) mappedKeys.add(k);
  }

  return {
    promptKey,
    negativePromptKey,
    imageKey,
    maskKey,
    seedKey,
    guidanceKey,
    strengthKey,
    stepsKey,
    countKey,
    aspectKey,
    mappedKeys,
  };
}

/* ============================================================================
   5. Multi-Provider Workflow Chaining Definitions & Persistence
   ============================================================================ */

export type ChainStepKind = "mcp" | "local-vision";

export interface McpChainStep {
  id: string;
  label: string;
  kind: ChainStepKind;
  /** For MCP steps: server ID (or provider hint fallback like "fal" / "magnific" / "any"). */
  serverId: string;
  toolName: string;
  /** For local-vision steps: "lift-subject" | "select-sky" | "auto-enhance" | "super-res" */
  localAction?: "lift-subject" | "select-sky" | "auto-enhance" | "super-res";
  prompt: string;
  imageParamKey: string;
  promptParamKey: string;
  imageFormat: McpImageFormat;
  extraArgs?: Record<string, unknown>;
}

export interface McpWorkflowChain {
  id: string;
  name: string;
  description: string;
  inputSource: McpCanvasSource;
  outputMode: "new-layer" | "masked-layer" | "new-document";
  steps: McpChainStep[];
  builtIn?: boolean;
}

export const STARTER_MCP_CHAINS: McpWorkflowChain[] = [
  {
    id: "chain-concept-upscale",
    name: "Concept → 4× Creative Upscale",
    description:
      "Generate a base artwork with your primary image model, then automatically feed its output into an upscaler for print-ready detail.",
    inputSource: "full-canvas",
    outputMode: "new-layer",
    builtIn: true,
    steps: [
      {
        id: "st-1",
        label: "Step 1 · Base Generation",
        kind: "mcp",
        serverId: "",
        toolName: "",
        prompt: "Architectural glass pavilion in Iceland at blue hour, dramatic reflections, medium format photography",
        imageParamKey: "",
        promptParamKey: "prompt",
        imageFormat: "data-uri",
      },
      {
        id: "st-2",
        label: "Step 2 · 4× Creative Upscale",
        kind: "mcp",
        serverId: "",
        toolName: "",
        prompt: "Crisp architectural texture, ultra-clean glass reflections, photoreal 4x upscale",
        imageParamKey: "image_url",
        promptParamKey: "prompt",
        imageFormat: "data-uri",
      },
    ],
  },
  {
    id: "chain-generate-cutout",
    name: "Generate → Isolate Subject (Transparent Layer)",
    description:
      "Generate an asset via any cloud MCP model and immediately strip the background using NeuralChroma's free local Subject Lift.",
    inputSource: "full-canvas",
    outputMode: "new-layer",
    builtIn: true,
    steps: [
      {
        id: "st-1",
        label: "Step 1 · Cloud Subject Generation",
        kind: "mcp",
        serverId: "",
        toolName: "",
        prompt: "Minimalist anodized titanium headphones on clean studio backdrop, soft rim light",
        imageParamKey: "",
        promptParamKey: "prompt",
        imageFormat: "data-uri",
      },
      {
        id: "st-2",
        label: "Step 2 · Local Neural Subject Cutout (Free)",
        kind: "local-vision",
        serverId: "local",
        toolName: "lift-subject",
        localAction: "lift-subject",
        prompt: "",
        imageParamKey: "",
        promptParamKey: "",
        imageFormat: "file-path",
      },
    ],
  },
  {
    id: "chain-inpaint-relight",
    name: "Selection Inpaint → Studio Relight",
    description:
      "Fill your active canvas selection using Provider A, then pass the result into Provider B for cohesive studio relighting.",
    inputSource: "selection-crop",
    outputMode: "masked-layer",
    builtIn: true,
    steps: [
      {
        id: "st-1",
        label: "Step 1 · Selection Generative Fill",
        kind: "mcp",
        serverId: "",
        toolName: "",
        prompt: "Replace with warm glowing brass lantern resting naturally on surface",
        imageParamKey: "image_url",
        promptParamKey: "prompt",
        imageFormat: "data-uri",
      },
      {
        id: "st-2",
        label: "Step 2 · Relight & Color Harmonize",
        kind: "mcp",
        serverId: "",
        toolName: "",
        prompt: "Harmonize ambient reflections and color temperature with surrounding twilight scene",
        imageParamKey: "image_url",
        promptParamKey: "prompt",
        imageFormat: "data-uri",
      },
    ],
  },
  {
    id: "chain-enhance-superres",
    name: "Canvas Photo → Local Enhance → Cloud Restyle",
    description:
      "Pre-clean contrast locally for free, then transform lighting or artistic direction via any connected MCP provider.",
    inputSource: "active-layer",
    outputMode: "new-layer",
    builtIn: true,
    steps: [
      {
        id: "st-1",
        label: "Step 1 · Local ML Auto-Enhance (Free)",
        kind: "local-vision",
        serverId: "local",
        toolName: "auto-enhance",
        localAction: "auto-enhance",
        prompt: "",
        imageParamKey: "",
        promptParamKey: "",
        imageFormat: "file-path",
      },
      {
        id: "st-2",
        label: "Step 2 · MCP Style / Relight Pass",
        kind: "mcp",
        serverId: "",
        toolName: "",
        prompt: "Cinematic editorial grade with rich shadows and subtle Kodachrome highlight roll-off",
        imageParamKey: "image_url",
        promptParamKey: "prompt",
        imageFormat: "data-uri",
      },
    ],
  },
];

const SAVED_CHAINS_KEY = "neuralchroma:mcp-workflow-chains:v1";

export function loadSavedChains(): McpWorkflowChain[] {
  try {
    const raw = localStorage.getItem(SAVED_CHAINS_KEY);
    if (!raw) return STARTER_MCP_CHAINS;
    const parsed = JSON.parse(raw) as McpWorkflowChain[];
    if (!Array.isArray(parsed) || parsed.length === 0) return STARTER_MCP_CHAINS;
    return parsed;
  } catch {
    return STARTER_MCP_CHAINS;
  }
}

export function saveChains(chains: McpWorkflowChain[]): void {
  try {
    localStorage.setItem(SAVED_CHAINS_KEY, JSON.stringify(chains));
  } catch {
    // ignore
  }
}

export function estimateChainCost(
  chain: McpWorkflowChain,
  servers: McpServerConfig[]
): { label: string; totalUsd: number; hasUnknown: boolean; freeCount: number } {
  let totalUsd = 0;
  let hasUnknown = false;
  let freeCount = 0;
  for (const step of chain.steps) {
    if (step.kind === "local-vision") {
      freeCount += 1;
      continue;
    }
    const srv = servers.find((s) => s.id === step.serverId);
    const tool = srv?.cachedTools.find((t) => t.name === step.toolName);
    const est = estimateToolCost(srv, tool, step.extraArgs);
    if (est.source === "free") {
      freeCount += 1;
    } else if (est.usd !== null) {
      totalUsd += est.usd;
    } else {
      hasUnknown = true;
    }
  }
  if (totalUsd === 0 && !hasUnknown) {
    return { label: "Free · Local", totalUsd: 0, hasUnknown: false, freeCount };
  }
  if (totalUsd > 0) {
    return {
      label: `Est. ~${formatUsd(totalUsd)}${hasUnknown ? "+" : ""}`,
      totalUsd,
      hasUnknown,
      freeCount,
    };
  }
  return { label: "Provider-billed", totalUsd: 0, hasUnknown: true, freeCount };
}

/* ============================================================================
   6. Non-Destructive AI Layer Recipe & Variation History Store
   ============================================================================ */

export interface AiLayerVariation {
  id: string;
  assetPath: string;
  mimeType: string;
  prompt: string;
  seed: number | null;
  createdAtMs: number;
  costLabel: string;
}

export interface AiLayerSourceBinding {
  paramKey: string;
  source: McpCanvasSource;
  format: McpImageFormat;
  maskParamKey?: string | null;
  maskFormat?: McpImageFormat;
}

export interface AiLayerRecipe {
  documentId: string;
  layerId: string;
  serverId: string;
  serverName: string;
  toolName: string;
  modelId?: string | null;
  prompt: string;
  negativePrompt?: string;
  seed: number | null;
  params: Record<string, unknown>;
  masked: boolean;
  bounds?: { x: number; y: number; width: number; height: number } | null;
  maskPath?: string | null;
  sourceLayerId?: string | null;
  sourceBinding?: AiLayerSourceBinding | null;
  costLabel: string;
  createdAtMs: number;
  updatedAtMs: number;
  activeVariationId: string;
  variations: AiLayerVariation[];
}

const AI_RECIPES_KEY = "neuralchroma:ai-layer-recipes:v1";

function recipeMapKey(documentId: string, layerId: string): string {
  return `${documentId}::${layerId}`;
}

export function loadAllAiRecipes(): Record<string, AiLayerRecipe> {
  try {
    const raw = localStorage.getItem(AI_RECIPES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, AiLayerRecipe>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function persistAllAiRecipes(map: Record<string, AiLayerRecipe>): void {
  try {
    const keys = Object.keys(map);
    // Bound storage cleanly to the latest 160 AI layers
    if (keys.length > 160) {
      const sorted = keys.sort((a, b) => (map[b].updatedAtMs || 0) - (map[a].updatedAtMs || 0));
      const trimmed: Record<string, AiLayerRecipe> = {};
      for (const k of sorted.slice(0, 160)) trimmed[k] = map[k];
      localStorage.setItem(AI_RECIPES_KEY, JSON.stringify(trimmed));
      return;
    }
    localStorage.setItem(AI_RECIPES_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function parseAiRecipeFromParasite(
  documentId: string,
  layerId: string,
  raw: Record<string, unknown> | null | undefined
): AiLayerRecipe | null {
  if (!raw || typeof raw !== "object") return null;
  const serverId = typeof raw.serverId === "string" ? raw.serverId : "";
  const toolName = typeof raw.toolName === "string" ? raw.toolName : "";
  if (!serverId && !toolName) return null;
  const variations = Array.isArray(raw.variations)
    ? (raw.variations as AiLayerVariation[])
    : [];
  return {
    documentId,
    layerId,
    serverId,
    serverName: typeof raw.serverName === "string" ? raw.serverName : serverId,
    toolName,
    modelId: typeof raw.modelId === "string" ? raw.modelId : null,
    prompt: typeof raw.prompt === "string" ? raw.prompt : "",
    negativePrompt:
      typeof raw.negativePrompt === "string" ? raw.negativePrompt : undefined,
    seed: typeof raw.seed === "number" ? raw.seed : null,
    params:
      raw.params && typeof raw.params === "object"
        ? (raw.params as Record<string, unknown>)
        : {},
    masked: Boolean(raw.masked),
    bounds:
      raw.bounds && typeof raw.bounds === "object"
        ? (raw.bounds as AiLayerRecipe["bounds"])
        : null,
    maskPath: typeof raw.maskPath === "string" ? raw.maskPath : null,
    sourceLayerId: typeof raw.sourceLayerId === "string" ? raw.sourceLayerId : null,
    sourceBinding:
      raw.sourceBinding && typeof raw.sourceBinding === "object"
        ? (raw.sourceBinding as AiLayerSourceBinding)
        : null,
    costLabel: typeof raw.costLabel === "string" ? raw.costLabel : "Provider-billed",
    createdAtMs: typeof raw.createdAtMs === "number" ? raw.createdAtMs : Date.now(),
    updatedAtMs: typeof raw.updatedAtMs === "number" ? raw.updatedAtMs : Date.now(),
    activeVariationId:
      typeof raw.activeVariationId === "string"
        ? raw.activeVariationId
        : variations[0]?.id ?? "",
    variations,
  };
}

export function getAiLayerRecipe(documentId: string, layerId: string): AiLayerRecipe | null {
  const map = loadAllAiRecipes();
  return map[recipeMapKey(documentId, layerId)] ?? null;
}

export function getAiLayerIdsForDocument(documentId: string): Set<string> {
  const map = loadAllAiRecipes();
  const out = new Set<string>();
  const prefix = `${documentId}::`;
  for (const k of Object.keys(map)) {
    if (k.startsWith(prefix)) {
      out.add(k.slice(prefix.length));
    }
  }
  return out;
}

export function saveAiLayerRecipe(recipe: AiLayerRecipe): void {
  const map = loadAllAiRecipes();
  map[recipeMapKey(recipe.documentId, recipe.layerId)] = recipe;
  persistAllAiRecipes(map);
}

export function removeAiLayerRecipe(documentId: string, layerId: string): void {
  const map = loadAllAiRecipes();
  delete map[recipeMapKey(documentId, layerId)];
  persistAllAiRecipes(map);
}

export function appendAiLayerVariation(
  documentId: string,
  layerId: string,
  variation: AiLayerVariation,
  promptPatch?: string,
  seedPatch?: number | null
): AiLayerRecipe | null {
  const map = loadAllAiRecipes();
  const key = recipeMapKey(documentId, layerId);
  const existing = map[key];
  if (!existing) return null;
  const updated: AiLayerRecipe = {
    ...existing,
    prompt: promptPatch !== undefined ? promptPatch : existing.prompt,
    seed: seedPatch !== undefined ? seedPatch : variation.seed,
    updatedAtMs: Date.now(),
    activeVariationId: variation.id,
    variations: [...existing.variations, variation].slice(-8),
  };
  map[key] = updated;
  persistAllAiRecipes(map);
  return updated;
}

export function setActiveAiLayerVariation(
  documentId: string,
  layerId: string,
  variationId: string
): AiLayerRecipe | null {
  const map = loadAllAiRecipes();
  const key = recipeMapKey(documentId, layerId);
  const existing = map[key];
  if (!existing) return null;
  const target = existing.variations.find((v) => v.id === variationId);
  if (!target) return null;
  const updated: AiLayerRecipe = {
    ...existing,
    prompt: target.prompt,
    seed: target.seed,
    activeVariationId: target.id,
    updatedAtMs: Date.now(),
  };
  map[key] = updated;
  persistAllAiRecipes(map);
  return updated;
}
