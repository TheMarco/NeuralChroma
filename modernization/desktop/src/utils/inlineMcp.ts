import {
  McpCanvasBinding,
  McpRunJob,
  McpServerConfig,
  McpToolSpec,
  queryMcpTool,
  runMcpTool,
} from "../protocol";
import { classifyMcpField, defaultMcpImageFormat, effectiveMcpFieldSchema } from "./mcpIntelligence";

export type InlineAiScope = "selection" | "canvas" | "layer" | "generate";

export interface InlineAiTarget {
  key: string;
  kind: "scenario-model" | "direct-tool";
  serverId: string;
  serverName: string;
  label: string;
  shortLabel: string;
  description: string;
  /** For direct-tool targets */
  tool?: McpToolSpec;
  supportsPreparedUpload?: boolean;
  /** Promptless tools may require an explicit model with no schema default. */
  modelInputKey?: string;
  /** For scenario-model targets */
  modelId?: string;
  teamId?: string;
  projectId?: string;
  /** True if the target can run even without a prompt (e.g., 4x upscaler or bg remover) */
  promptOptional: boolean;
  /** True if the target accepts an image input */
  acceptsImage: boolean;
}

interface CachedScenarioCatalog {
  teamId: string;
  projectId: string;
  models: Array<{ id: string; name: string; description: string }>;
}

interface CachedModelMapping {
  promptKey: string | null;
  imageKey: string | null;
  imageIsArray: boolean;
  maskKey: string | null;
  maskIsArray: boolean;
  maskNeedsAlpha: boolean;
  supportsWidthHeight: boolean;
  defaults: Record<string, unknown>;
}

const scenarioCatalogCache = new Map<string, CachedScenarioCatalog>();
const scenarioModelSchemaCache = new Map<string, CachedModelMapping>();

export function isCatalogModelServer(server: McpServerConfig): boolean {
  const names = new Set(server.cachedTools.map((t) => t.name));
  return names.has("models_list") && names.has("model_schema_get") && names.has("model_run");
}

function isCreativeDirectTool(tool: McpToolSpec): boolean {
  // Only the inline image picker is filtered. Studio retains the full catalog.
  const name = tool.name.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().replace(/[.:-]+/g, "_");
  const [verb] = name.split("_");
  if (["list", "get", "set", "query", "prepare", "show", "estimate", "cancel", "delete",
    "check", "poll", "fetch", "search", "recommend", "diagnostics", "feedback", "memory",
    "skill", "team", "teams", "project", "projects", "job", "jobs", "asset"].includes(verb)) {
    return false;
  }
  const management = /(?:^|_)(?:usage|billing|account|balance|credits|pricing|quota|workspace|status|upload|list|get|delete|cancel|estimate|poll|tools_search|tool_execute|prompt_spark)(?:_|$)/;
  const otherMedia = /(?:^|_)(?:videos?|speech|music|sounds?|audio|voices?|tts|3d)(?:_|$)/;
  return !management.test(name) && !otherMedia.test(name);
}

function inspectDirectToolSchema(tool: McpToolSpec, supportsPreparedUpload = false): {
  promptKey: string | null;
  promptRequired: boolean;
  modelInputKey?: string;
  imageKey: string | null;
  imageFormat: McpCanvasBinding["format"];
  maskKey: string | null;
  maskFormat: McpCanvasBinding["format"];
  defaults: Record<string, unknown>;
} {
  const schema = tool.inputSchema ?? {};
  const propsObj =
    schema && typeof schema.properties === "object" && schema.properties !== null
      ? (schema.properties as Record<string, Record<string, unknown>>)
      : {};
  const requiredSet = new Set(
    Array.isArray(schema.required)
      ? (schema.required as unknown[]).filter((x): x is string => typeof x === "string")
      : []
  );

  let promptKey: string | null = null;
  let promptPrio = -1;
  let imageKey: string | null = null;
  let imageFormat: McpCanvasBinding["format"] = "data-uri";
  let imagePrio = -1;
  let maskKey: string | null = null;
  let maskFormat: McpCanvasBinding["format"] = "data-uri";
  let maskPrio = -1;
  const defaults: Record<string, unknown> = {};

  for (const [key, schema] of Object.entries(propsObj)) {
    const def = effectiveMcpFieldSchema(schema ?? {});
    const cls = classifyMcpField(key, def);
    if (cls.role === "mask" && cls.priority > maskPrio) {
      maskKey = key;
      maskFormat = defaultMcpImageFormat({ ...def, key, isArray: cls.isArray }, supportsPreparedUpload);
      maskPrio = cls.priority;
      continue;
    }
    if (cls.role === "image" && cls.priority > imagePrio) {
      imageKey = key;
      imageFormat = defaultMcpImageFormat({ ...def, key, isArray: cls.isArray }, supportsPreparedUpload);
      imagePrio = cls.priority;
      continue;
    }
    if (cls.role === "prompt" && cls.priority > promptPrio) {
      promptKey = key;
      promptPrio = cls.priority;
      continue;
    }
    if (cls.role !== "other" || def.default === null) {
      continue;
    }

    if (def.default !== undefined) {
      defaults[key] = def.default;
    } else if (Array.isArray(def.enum) && def.enum.length > 0 && requiredSet.has(key)) {
      const choice = def.enum.find((value) => value !== null);
      if (choice !== undefined) defaults[key] = choice;
    }
  }

  return {
    promptKey,
    promptRequired: promptKey ? requiredSet.has(promptKey) : false,
    modelInputKey: promptKey ? undefined : ["model", "model_id"].find((key) =>
      requiredSet.has(key) && propsObj[key]?.type === "string" && defaults[key] === undefined
    ),
    imageKey,
    imageFormat,
    maskKey,
    maskFormat,
    defaults,
  };
}

function asObjArray(v: unknown): Record<string, unknown>[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
}

function pickStr(o: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

/** Loads cached or live Scenario workspace + public image models for instant inline picking. */
export async function loadScenarioInlineCatalog(
  server: McpServerConfig,
  isTauri: boolean
): Promise<CachedScenarioCatalog | null> {
  const cached = scenarioCatalogCache.get(server.id);
  if (cached) return cached;

  if (!isTauri) {
    const demo: CachedScenarioCatalog = {
      teamId: "team_demo",
      projectId: "proj_demo",
      models: [
        {
          id: "model_google-gemini-3-1-flash",
          name: "Nano Banana (Gemini Image)",
          description: "Fast image generation & canvas editing",
        },
        {
          id: "model_flux-pro-1-1",
          name: "FLUX 1.1 Pro",
          description: "Photorealistic studio generation",
        },
      ],
    };
    scenarioCatalogCache.set(server.id, demo);
    return demo;
  }

  const teamsResp = await queryMcpTool({
    serverId: server.id,
    toolName: "teams_list",
    arguments: { response_format: "json" },
  });
  const teamArr = asObjArray(
    teamsResp.teams ??
      (teamsResp.data && typeof teamsResp.data === "object"
        ? (teamsResp.data as Record<string, unknown>).teams
        : null) ??
      teamsResp.items
  );
  const firstTeam = teamArr[0];
  if (!firstTeam) return null;
  const teamId = pickStr(firstTeam, "id", "team_id", "teamId");
  if (!teamId) return null;

  let projectId = "";
  const nestedProjects = asObjArray(firstTeam.projects);
  if (nestedProjects.length > 0) {
    projectId = pickStr(nestedProjects[0], "id", "project_id", "projectId");
  }
  if (!projectId) {
    const projResp = await queryMcpTool({
      serverId: server.id,
      toolName: "projects_list",
      arguments: { team_id: teamId, response_format: "json", limit: 25 },
    });
    const projArr = asObjArray(
      projResp.projects ??
        (projResp.data && typeof projResp.data === "object"
          ? (projResp.data as Record<string, unknown>).projects
          : null) ??
        projResp.items
    );
    if (projArr[0]) {
      projectId = pickStr(projArr[0], "id", "project_id", "projectId");
    }
  }
  if (!projectId) return null;

  const modelsResp = await queryMcpTool({
    serverId: server.id,
    toolName: "models_list",
    arguments: {
      team_id: teamId,
      project_id: projectId,
      filters: { modality: "image", privacy: "public", status: "trained" },
      limit: 30,
      response_format: "json",
    },
  });
  const modelArr = asObjArray(
    modelsResp.models ??
      (modelsResp.data && typeof modelsResp.data === "object"
        ? (modelsResp.data as Record<string, unknown>).models
        : null) ??
      modelsResp.items
  );

  const models = modelArr
    .map((m) => ({
      id: pickStr(m, "id", "model_id", "modelId"),
      name: pickStr(m, "name", "displayName", "title"),
      description: pickStr(m, "shortDescription", "short_description", "description"),
    }))
    .filter((m) => m.id)
    .map((m) => ({ ...m, name: m.name || m.id }));

  const entry: CachedScenarioCatalog = { teamId, projectId, models };
  scenarioCatalogCache.set(server.id, entry);
  return entry;
}

async function resolveScenarioModelMapping(
  serverId: string,
  modelId: string,
  teamId: string,
  projectId: string
): Promise<CachedModelMapping> {
  const cacheKey = `${serverId}:${modelId}`;
  const cached = scenarioModelSchemaCache.get(cacheKey);
  if (cached) return cached;

  const resp = await queryMcpTool({
    serverId,
    toolName: "model_schema_get",
    arguments: {
      model_id: modelId,
      team_id: teamId,
      project_id: projectId,
      response_format: "json",
    },
  });

  const rawParams =
    resp.parameters ??
    (resp.model && typeof resp.model === "object"
      ? (resp.model as Record<string, unknown>).parameters
      : null) ??
    (resp.schema && typeof resp.schema === "object"
      ? (resp.schema as Record<string, unknown>).properties
      : null);

  const entries: Array<{ name: string; def: Record<string, unknown> }> = [];
  if (Array.isArray(rawParams)) {
    for (const item of rawParams) {
      if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const name = pickStr(rec, "name", "key", "id");
        if (name) entries.push({ name, def: rec });
      }
    }
  } else if (rawParams && typeof rawParams === "object") {
    for (const [name, v] of Object.entries(rawParams as Record<string, unknown>)) {
      if (v && typeof v === "object") {
        entries.push({ name, def: v as Record<string, unknown> });
      }
    }
  }

  let promptKey: string | null = null;
  let promptPrio = -1;
  let imageKey: string | null = null;
  let imagePrio = -1;
  let imageIsArray = false;
  let maskKey: string | null = null;
  let maskPrio = -1;
  let maskIsArray = false;
  let maskNeedsAlpha = false;
  let hasWidth = false;
  let hasHeight = false;
  const defaults: Record<string, unknown> = {};

  for (const { name, def } of entries) {
    const rawType = String(def.type ?? "string").toLowerCase();
    const k = name.toLowerCase();

    if (k === "width" && (rawType === "number" || rawType === "integer")) {
      hasWidth = true;
    }
    if (k === "height" && (rawType === "number" || rawType === "integer")) {
      hasHeight = true;
    }

    const cls = classifyMcpField(name, def);
    if (cls.role === "mask" && cls.priority > maskPrio) {
      maskKey = name;
      maskPrio = cls.priority;
      maskIsArray = cls.isArray;
      maskNeedsAlpha = cls.maskNeedsAlpha;
      continue;
    }
    if (cls.role === "image" && cls.priority > imagePrio) {
      imageKey = name;
      imagePrio = cls.priority;
      imageIsArray = cls.isArray;
      continue;
    }
    if (cls.role === "prompt" && cls.priority > promptPrio) {
      promptKey = name;
      promptPrio = cls.priority;
      continue;
    }
    if (cls.role === "negative-prompt") {
      continue;
    }
    if (def.default !== undefined) {
      defaults[name] = def.default;
    }
  }

  const mapping: CachedModelMapping = {
    promptKey: promptKey ?? "prompt",
    imageKey,
    imageIsArray,
    maskKey,
    maskIsArray,
    maskNeedsAlpha,
    supportsWidthHeight: hasWidth && hasHeight,
    defaults,
  };
  scenarioModelSchemaCache.set(cacheKey, mapping);
  return mapping;
}

/** Collects all inline-runnable creative targets across connected MCP servers. */
export function buildDirectInlineTargets(servers: McpServerConfig[]): InlineAiTarget[] {
  const targets: InlineAiTarget[] = [];
  for (const srv of servers) {
    if (srv.cachedTools.length === 0) continue;
    // Catalog servers (like Scenario) contribute model targets asynchronously via loadScenarioInlineCatalog
    if (isCatalogModelServer(srv)) continue;

    const supportsPreparedUpload = srv.cachedTools.some((t) => t.name === "prepare_upload");
    for (const tool of srv.cachedTools) {
      if (!isCreativeDirectTool(tool)) continue;
      const meta = inspectDirectToolSchema(tool);
      const niceTitle = tool.title || tool.name.replace(/[_-]+/g, " ");
      targets.push({
        key: `direct:${srv.id}:${tool.name}`,
        kind: "direct-tool",
        serverId: srv.id,
        serverName: srv.name,
        label: `${srv.name} · ${niceTitle}`,
        shortLabel: niceTitle,
        description: tool.description,
        tool,
        supportsPreparedUpload,
        modelInputKey: meta.modelInputKey,
        promptOptional: !meta.promptRequired,
        acceptsImage: Boolean(meta.imageKey),
      });
    }
  }
  return targets;
}

/**
 * Resolves the true source layer ID for Inline AI Generate / Regenerate so deleting an
 * active preview layer never submits the deleted preview's own ID as the Active Layer source.
 */
export function resolveInlineSourceLayerId(
  activeLayerId: string | null,
  previewLayerId: string | null,
  originLayerId: string | null
): string | null {
  if (previewLayerId) {
    if (activeLayerId && activeLayerId !== previewLayerId) return activeLayerId;
    if (originLayerId && originLayerId !== previewLayerId) return originLayerId;
    return null;
  }
  return activeLayerId ?? originLayerId ?? null;
}

/** Dispatches an inline prompt + live canvas context to ANY selected MCP target (Scenario model or direct tool). */
export async function executeInlineAiTarget(params: {
  target: InlineAiTarget;
  prompt: string;
  scope: InlineAiScope;
  workerSession?: string;
  documentId: string | null;
  incarnation: number | null;
  activeLayerId: string | null;
  hasSelection: boolean;
}): Promise<McpRunJob> {
  const { target, prompt, scope, documentId, incarnation, activeLayerId, hasSelection } = params;
  if (scope === "layer" && !activeLayerId) {
    throw new Error("Select a layer before running AI in Active Layer scope.");
  }
  const trimmedPrompt = prompt.trim();

  if (target.kind === "scenario-model") {
    const modelId = target.modelId!;
    const teamId = target.teamId!;
    const projectId = target.projectId!;
    const mapping = await resolveScenarioModelMapping(
      target.serverId,
      modelId,
      teamId,
      projectId
    );

    const modelParams: Record<string, unknown> = { ...mapping.defaults };
    if (trimmedPrompt && mapping.promptKey) {
      modelParams[mapping.promptKey] = trimmedPrompt;
    }

    const bindings: Record<string, McpCanvasBinding> = {};
    if (scope !== "generate" && documentId && mapping.imageKey) {
      const imgFmt = mapping.imageIsArray ? "scenario-asset-array" : "scenario-asset";
      if (scope === "selection" && hasSelection) {
        bindings[`parameters.${mapping.imageKey}`] = {
          source: "selection-crop",
          format: imgFmt,
        };
        if (mapping.maskKey) {
          bindings[`parameters.${mapping.maskKey}`] = {
            source: "selection-mask",
            format: mapping.maskNeedsAlpha
              ? "scenario-alpha-mask"
              : mapping.maskIsArray
              ? "scenario-asset-array"
              : "scenario-asset",
          };
        }
        if (mapping.supportsWidthHeight) {
          modelParams["__nc_match_aspect__"] = true;
        }
      } else if (scope === "layer") {
        bindings[`parameters.${mapping.imageKey}`] = {
          source: "active-layer",
          format: imgFmt,
        };
      } else {
        bindings[`parameters.${mapping.imageKey}`] = {
          source: "full-canvas",
          format: imgFmt,
        };
      }
    }

    return runMcpTool({
      serverId: target.serverId,
      toolName: "model_run",
      arguments: {
        model_id: modelId,
        team_id: teamId,
        project_id: projectId,
        wait: true,
        response_format: "json",
        parameters: modelParams,
      },
      bindings,
      workerSession: params.workerSession,
      document: documentId,
      incarnation,
      activeLayerId,
      scope,
    });
  }

  // Direct MCP tool (Magnific, Hedra, Higgsfield, fal.ai, Replicate, custom)
  const tool = target.tool!;
  const meta = inspectDirectToolSchema(tool, target.supportsPreparedUpload);
  const args: Record<string, unknown> = { ...meta.defaults };
  if (meta.modelInputKey && target.modelId) {
    args[meta.modelInputKey] = target.modelId;
  }
  if (trimmedPrompt && meta.promptKey) {
    args[meta.promptKey] = trimmedPrompt;
  }

  const bindings: Record<string, McpCanvasBinding> = {};
  if (scope !== "generate" && documentId && meta.imageKey) {
    const selection = scope === "selection" && hasSelection;
    bindings[meta.imageKey] = {
      source: selection ? "selection-crop" : scope === "layer" ? "active-layer" : "full-canvas",
      format: meta.imageFormat,
    };
    if (selection && meta.maskKey) {
      bindings[meta.maskKey] = { source: "selection-mask", format: meta.maskFormat };
    }
  }

  return runMcpTool({
    serverId: target.serverId,
    toolName: tool.name,
    arguments: args,
    bindings,
    workerSession: params.workerSession,
    document: documentId,
    incarnation,
    activeLayerId,
    scope,
  });
}
