import React, { useCallback, useEffect, useMemo, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowClockwise,
  CaretDown,
  CaretRight,
  FileImage,
  Image as ImageIcon,
  MagnifyingGlass,
  Play,
  Sparkle,
  WarningCircle,
} from "@phosphor-icons/react";
import {
  DocumentSnapshot,
  LayerNode,
  McpCanvasBinding,
  McpCanvasSource,
  McpRunJob,
  McpServerConfig,
  queryMcpTool,
  runMcpTool,
} from "../protocol";
import { StudioSlider } from "./StudioSlider";
import { classifyMcpField, estimateToolCost, recordSessionSpend } from "../utils/mcpIntelligence";

interface ScenarioGuidedStudioProps {
  server: McpServerConfig;
  doc: DocumentSnapshot | null;
  activeLayer: LayerNode | null;
  hasSelection: boolean;
  onJobStarted: (job: McpRunJob) => void;
  onSpendUpdated?: () => void;
  onStatus: (tone: "info" | "ok" | "err", text: string) => void;
}

interface TeamItem {
  id: string;
  name: string;
  projects: Array<{ id: string; name: string }>;
}

interface ModelItem {
  id: string;
  name: string;
  shortDescription?: string;
  privacy?: string;
  type?: string;
}

interface ModelParamSpec {
  name: string;
  title: string;
  type: string;
  description: string;
  required: boolean;
  isArray: boolean;
  isImage: boolean;
  isMask: boolean;
  maskNeedsAlpha?: boolean;
  isPrompt: boolean;
  enumValues?: string[];
  minimum?: number;
  maximum?: number;
  defaultValue?: unknown;
}

function asArray(val: unknown): Record<string, unknown>[] {
  if (!Array.isArray(val)) return [];
  return val.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
}

function pickStr(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

function parseTeamsResponse(raw: Record<string, unknown>): TeamItem[] {
  const arr = asArray(
    raw.teams ??
      (raw.data && typeof raw.data === "object"
        ? (raw.data as Record<string, unknown>).teams
        : null) ??
      raw.items ??
      raw.results
  );
  return arr
    .map((t) => {
      const id = pickStr(t, "id", "team_id", "teamId");
      const name = pickStr(t, "name", "displayName", "title") || id;
      const projects = asArray(t.projects).map((p) => {
        const pid = pickStr(p, "id", "project_id", "projectId");
        return { id: pid, name: pickStr(p, "name", "title") || pid };
      }).filter((p) => p.id);
      return { id, name, projects };
    })
    .filter((t) => t.id);
}

function parseProjectsResponse(raw: Record<string, unknown>): Array<{ id: string; name: string }> {
  const arr = asArray(
    raw.projects ??
      (raw.data && typeof raw.data === "object"
        ? (raw.data as Record<string, unknown>).projects
        : null) ??
      raw.items
  );
  return arr
    .map((p) => {
      const id = pickStr(p, "id", "project_id", "projectId");
      return { id, name: pickStr(p, "name", "title") || id };
    })
    .filter((p) => p.id);
}

function parseModelsResponse(raw: Record<string, unknown>): ModelItem[] {
  const arr = asArray(
    raw.models ??
      (raw.data && typeof raw.data === "object"
        ? (raw.data as Record<string, unknown>).models
        : null) ??
      raw.items ??
      raw.results
  );
  return arr
    .map((m) => {
      const id = pickStr(m, "id", "model_id", "modelId");
      const name = pickStr(m, "name", "displayName", "title") || id;
      return {
        id,
        name,
        shortDescription: pickStr(m, "shortDescription", "short_description", "description"),
        privacy: pickStr(m, "privacy"),
        type: pickStr(m, "type"),
      };
    })
    .filter((m) => m.id);
}

function parseModelSchemaParams(raw: Record<string, unknown>): ModelParamSpec[] {
  const listRaw = raw.parameters ??
    (raw.model && typeof raw.model === "object"
      ? (raw.model as Record<string, unknown>).parameters
      : null) ??
    (raw.schema && typeof raw.schema === "object"
      ? (raw.schema as Record<string, unknown>).properties
      : null);

  const items: Array<{ name: string; def: Record<string, unknown>; req?: boolean }> = [];
  if (Array.isArray(listRaw)) {
    for (const entry of listRaw) {
      if (entry && typeof entry === "object") {
        const rec = entry as Record<string, unknown>;
        const name = pickStr(rec, "name", "key", "id");
        if (name) {
          items.push({ name, def: rec, req: Boolean(rec.required) });
        }
      }
    }
  } else if (listRaw && typeof listRaw === "object") {
    for (const [name, v] of Object.entries(listRaw as Record<string, unknown>)) {
      if (v && typeof v === "object") {
        items.push({ name, def: v as Record<string, unknown>, req: Boolean((v as Record<string, unknown>).required) });
      }
    }
  }

  return items.map(({ name, def, req }) => {
    const rawType = String(def.type ?? "string").toLowerCase();
    const desc = pickStr(def, "description", "help");
    const cls = classifyMcpField(name, def);
    const isArray = cls.isArray;
    const isMask = cls.role === "mask";
    const maskNeedsAlpha = cls.maskNeedsAlpha;
    const isImage = cls.role === "image";
    const isPrompt = cls.role === "prompt";

    const enumRaw = def.enum ?? def.values ?? def.allowed_values ?? def.allowedValues ?? def.options;
    const enumValues = Array.isArray(enumRaw)
      ? enumRaw.map((x) => (typeof x === "object" && x !== null && "value" in x ? String((x as Record<string, unknown>).value) : String(x)))
      : undefined;

    const minVal =
      typeof def.minimum === "number"
        ? def.minimum
        : typeof def.min === "number"
        ? def.min
        : undefined;
    const maxVal =
      typeof def.maximum === "number"
        ? def.maximum
        : typeof def.max === "number"
        ? def.max
        : undefined;

    return {
      name,
      title:
        pickStr(def, "title", "label") ||
        name
          .replace(/([a-z])([A-Z])/g, "$1 $2")
          .replace(/[_-]+/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase()),
      type: rawType,
      description: desc,
      required: Boolean(req),
      isArray,
      isImage,
      isMask,
      maskNeedsAlpha,
      isPrompt,
      enumValues: enumValues && enumValues.length > 0 ? enumValues : undefined,
      minimum: minVal,
      maximum: maxVal,
      defaultValue: def.default ?? def.defaultValue,
    };
  });
}

export const ScenarioGuidedStudio: React.FC<ScenarioGuidedStudioProps> = ({
  server,
  doc,
  activeLayer,
  hasSelection,
  onJobStarted,
  onSpendUpdated,
  onStatus,
}) => {
  const isTauri =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [teams, setTeams] = useState<TeamItem[]>([]);
  const [teamId, setTeamId] = useState("");
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
  const [projectId, setProjectId] = useState("");

  const [modelScope, setModelScope] = useState<"public" | "private">("public");
  const [modelFilter, setModelFilter] = useState("");
  const [models, setModels] = useState<ModelItem[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [selectedModelId, setSelectedModelId] = useState("");

  const [paramsSpec, setParamsSpec] = useState<ModelParamSpec[]>([]);
  const [loadingSchema, setLoadingSchema] = useState(false);
  const [paramValues, setParamValues] = useState<Record<string, unknown>>({});
  const [bindings, setBindings] = useState<Record<string, McpCanvasBinding>>({});
  const [showMoreParams, setShowMoreParams] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const loadTeams = useCallback(async () => {
    if (!isTauri) {
      setTeams([
        {
          id: "team_demo",
          name: "Studio Team",
          projects: [{ id: "proj_demo", name: "Default Project" }],
        },
      ]);
      setTeamId("team_demo");
      setProjects([{ id: "proj_demo", name: "Default Project" }]);
      setProjectId("proj_demo");
      return;
    }
    setLoadingWorkspace(true);
    setWorkspaceError(null);
    try {
      const resp = await queryMcpTool({
        serverId: server.id,
        toolName: "teams_list",
        arguments: { response_format: "json" },
      });
      const parsed = parseTeamsResponse(resp);
      setTeams(parsed);
      if (parsed.length > 0) {
        const first = parsed[0];
        setTeamId(first.id);
        if (first.projects.length > 0) {
          setProjects(first.projects);
          setProjectId(first.projects[0].id);
        }
      }
    } catch (err) {
      setWorkspaceError(String(err));
    } finally {
      setLoadingWorkspace(false);
    }
  }, [isTauri, server.id]);

  useEffect(() => {
    void loadTeams();
  }, [loadTeams]);

  // Load projects for selected team if not already nested in teams_list
  useEffect(() => {
    if (!teamId || !isTauri) return;
    const matched = teams.find((t) => t.id === teamId);
    if (matched && matched.projects.length > 0) {
      setProjects(matched.projects);
      if (!matched.projects.some((p) => p.id === projectId)) {
        setProjectId(matched.projects[0].id);
      }
      return;
    }
    let alive = true;
    void queryMcpTool({
      serverId: server.id,
      toolName: "projects_list",
      arguments: { team_id: teamId, response_format: "json", limit: 50 },
    })
      .then((resp) => {
        if (!alive) return;
        const list = parseProjectsResponse(resp);
        setProjects(list);
        if (list.length > 0) setProjectId(list[0].id);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [isTauri, server.id, teamId, teams]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load image models once team & project are ready
  useEffect(() => {
    if (!teamId || !projectId) return;
    if (!isTauri) {
      const demoModels: ModelItem[] = [
        {
          id: "model_google-gemini-3-1-flash",
          name: "Nano Banana (Gemini Image)",
          shortDescription: "Fast editorial image generation & canvas editing",
          privacy: "public",
        },
        {
          id: "model_flux-pro-1-1",
          name: "FLUX 1.1 Pro",
          shortDescription: "Photorealistic studio generation with crisp lighting",
          privacy: "public",
        },
      ];
      setModels(demoModels);
      setSelectedModelId(demoModels[0].id);
      return;
    }
    let alive = true;
    setLoadingModels(true);
    void queryMcpTool({
      serverId: server.id,
      toolName: "models_list",
      arguments: {
        team_id: teamId,
        project_id: projectId,
        filters: { modality: "image", privacy: modelScope, status: "trained" },
        limit: 60,
        response_format: "json",
      },
    })
      .then((resp) => {
        if (!alive) return;
        const list = parseModelsResponse(resp);
        setModels(list);
        if (list.length > 0 && !list.some((m) => m.id === selectedModelId)) {
          setSelectedModelId(list[0].id);
        }
      })
      .catch((err) => {
        if (alive) onStatus("err", `Could not load models: ${String(err)}`);
      })
      .finally(() => {
        if (alive) setLoadingModels(false);
      });
    return () => {
      alive = false;
    };
  }, [isTauri, modelScope, projectId, server.id, teamId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch exact parameter schema whenever the selected model changes
  useEffect(() => {
    if (!selectedModelId || !teamId || !projectId) return;
    if (!isTauri) {
      const demoSpec: ModelParamSpec[] = [
        {
          name: "prompt",
          title: "Prompt",
          type: "string",
          description: "Describe what to generate or how to transform your canvas.",
          required: true,
          isArray: false,
          isImage: false,
          isMask: false,
          isPrompt: true,
        },
        {
          name: "image",
          title: "Reference Image",
          type: "file",
          description: "Optional input canvas, active layer, or selection crop.",
          required: false,
          isArray: false,
          isImage: true,
          isMask: false,
          isPrompt: false,
        },
        {
          name: "aspectRatio",
          title: "Aspect Ratio",
          type: "string",
          description: "Output frame proportions.",
          required: false,
          isArray: false,
          isImage: false,
          isMask: false,
          isPrompt: false,
          enumValues: ["1:1", "3:2", "16:9", "4:5"],
          defaultValue: "1:1",
        },
        {
          name: "numImages",
          title: "Images",
          type: "integer",
          description: "Number of candidate images to generate.",
          required: false,
          isArray: false,
          isImage: false,
          isMask: false,
          isPrompt: false,
          minimum: 1,
          maximum: 4,
          defaultValue: 1,
        },
      ];
      setParamsSpec(demoSpec);
      setParamValues({ prompt: "", aspectRatio: "1:1", numImages: 1 });
      setBindings(
        doc
          ? {
              image: {
                source: hasSelection ? "selection-crop" : "full-canvas",
                format: "scenario-asset",
              },
            }
          : {}
      );
      return;
    }

    let alive = true;
    setLoadingSchema(true);
    setValidationError(null);
    void queryMcpTool({
      serverId: server.id,
      toolName: "model_schema_get",
      arguments: {
        model_id: selectedModelId,
        team_id: teamId,
        project_id: projectId,
        response_format: "json",
      },
    })
      .then((resp) => {
        if (!alive) return;
        const parsed = parseModelSchemaParams(resp);
        setParamsSpec(parsed);
        const defs: Record<string, unknown> = {};
        const autoBind: Record<string, McpCanvasBinding> = {};
        for (const p of parsed) {
          if (p.isMask && doc && hasSelection) {
            autoBind[p.name] = {
              source: "selection-mask",
              format: p.maskNeedsAlpha
                ? "scenario-alpha-mask"
                : p.isArray
                ? "scenario-asset-array"
                : "scenario-asset",
            };
          } else if (p.isImage && doc && p.required) {
            autoBind[p.name] = {
              source: hasSelection ? "selection-crop" : "full-canvas",
              format: p.isArray ? "scenario-asset-array" : "scenario-asset",
            };
          } else if (p.defaultValue !== undefined) {
            defs[p.name] = p.defaultValue;
          } else if (p.enumValues && p.enumValues.length > 0) {
            defs[p.name] = p.enumValues[0];
          } else if (p.type === "boolean") {
            defs[p.name] = false;
          } else if (p.type === "integer" || p.type === "number") {
            if (p.minimum !== undefined) defs[p.name] = p.minimum;
          } else {
            defs[p.name] = "";
          }
        }
        setParamValues(defs);
        setBindings(autoBind);
      })
      .catch((err) => {
        if (alive) onStatus("err", `Could not inspect model parameters: ${String(err)}`);
      })
      .finally(() => {
        if (alive) setLoadingSchema(false);
      });
    return () => {
      alive = false;
    };
  }, [doc?.document, hasSelection, isTauri, projectId, selectedModelId, server.id, teamId]); // eslint-disable-line react-hooks/exhaustive-deps

  const filteredModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        (m.shortDescription ?? "").toLowerCase().includes(q)
    );
  }, [modelFilter, models]);

  const selectedModel = useMemo(
    () => models.find((m) => m.id === selectedModelId) ?? null,
    [models, selectedModelId]
  );

  // Split params into Primary (prompt, images, required, aspect ratio, count) vs More Options
  const { primaryParams, secondaryParams } = useMemo(() => {
    const prim: ModelParamSpec[] = [];
    const sec: ModelParamSpec[] = [];
    for (const p of paramsSpec) {
      const k = p.name.toLowerCase();
      if (
        p.isPrompt ||
        p.isImage ||
        p.isMask ||
        p.required ||
        k.includes("aspect") ||
        k.includes("numimages") ||
        k.includes("num_images") ||
        k === "width" ||
        k === "height" ||
        k === "resolution" ||
        k === "strength"
      ) {
        prim.push(p);
      } else {
        sec.push(p);
      }
    }
    return { primaryParams: prim, secondaryParams: sec };
  }, [paramsSpec]);

  const handleBindFile = useCallback(
    async (param: ModelParamSpec) => {
      if (!isTauri) return;
      const picked = await openDialog({
        multiple: false,
        filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
      });
      if (!picked || Array.isArray(picked)) return;
      setBindings((prev) => ({
        ...prev,
        [param.name]: {
          source: "disk-file",
          format: param.isArray ? "scenario-asset-array" : "scenario-asset",
          diskPath: picked,
        },
      }));
    },
    [isTauri]
  );

  const handleGenerate = useCallback(async () => {
    if (!selectedModelId) {
      setValidationError("Choose a model first.");
      return;
    }

    // Client-side validation of required model parameters
    for (const p of paramsSpec) {
      if (!p.required) continue;
      if (bindings[p.name]) continue;
      const v = paramValues[p.name];
      if (v === undefined || v === null || (typeof v === "string" && !v.trim())) {
        setValidationError(`"${p.title}" is required — fill it in before generating.`);
        return;
      }
    }
    setValidationError(null);

    const modelPayload: Record<string, unknown> = {};
    for (const p of paramsSpec) {
      if (bindings[p.name]) continue;
      const v = paramValues[p.name];
      if (v === undefined || v === null) continue;
      if (typeof v === "string" && !v.trim()) continue;
      modelPayload[p.name] = p.isArray && !Array.isArray(v) ? [v] : v;
    }

    // Prefix bindings with `parameters.` so Rust uploads canvas -> `asset_xxx` right into `parameters.<field>`!
    const nestedBindings: Record<string, McpCanvasBinding> = {};
    for (const [k, b] of Object.entries(bindings)) {
      nestedBindings[`parameters.${k}`] = b;
    }

    if (!isTauri) {
      onStatus(
        "info",
        `Preview mode: would generate with ${selectedModel?.name ?? selectedModelId}.`
      );
      return;
    }

    setSubmitting(true);
    onStatus(
      "info",
      `Generating with ${selectedModel?.name ?? selectedModelId} (uploading canvas if bound & running model)…`
    );
    try {
      const job = await runMcpTool({
        serverId: server.id,
        toolName: "model_run",
        arguments: {
          model_id: selectedModelId,
          team_id: teamId,
          project_id: projectId,
          wait: true,
          response_format: "json",
          parameters: modelPayload,
        },
        bindings: nestedBindings,
        workerSession: doc?.session,
        document: doc?.document ?? null,
        incarnation: doc?.incarnation ?? null,
        activeLayerId: activeLayer?.id ?? null,
      });
      const modelRunTool = server.cachedTools.find((t) => t.name === "model_run") ?? null;
      recordSessionSpend(estimateToolCost(server, modelRunTool, modelPayload));
      onSpendUpdated?.();
      onJobStarted(job);
      onStatus(
        "ok",
        `Generation started on ${selectedModel?.name ?? selectedModelId} — results will appear below automatically.`
      );
    } catch (err) {
      onStatus("err", String(err));
    } finally {
      setSubmitting(false);
    }
  }, [
    activeLayer?.id,
    bindings,
    doc?.document,
    doc?.session,
    doc?.incarnation,
    isTauri,
    onJobStarted,
    onStatus,
    paramValues,
    paramsSpec,
    projectId,
    selectedModel?.name,
    selectedModelId,
    server.id,
    teamId,
  ]);

  const renderParamControl = (p: ModelParamSpec) => {
    if (p.isImage || p.isMask) {
      const bound = bindings[p.name];
      const fmt = p.maskNeedsAlpha
        ? "scenario-alpha-mask"
        : p.isArray
        ? "scenario-asset-array"
        : "scenario-asset";
      const opts: Array<{ id: McpCanvasSource; label: string; disabled?: boolean }> = [
        { id: "full-canvas", label: "Full Canvas", disabled: !doc },
        { id: "active-layer", label: "Active Layer", disabled: !doc || !activeLayer },
        { id: "selection-crop", label: "Selection Crop", disabled: !doc || !hasSelection },
        { id: "selection-mask", label: "Selection Mask", disabled: !doc || !hasSelection },
      ];
      return (
        <div key={p.name} className="mcp-field-card is-image-binder">
          <div className="mcp-field-head">
            <span className="mcp-field-label">
              <ImageIcon size={13} weight="duotone" aria-hidden="true" />
              {p.title}
              {p.required && <span className="mcp-req">*</span>}
            </span>
            <span className="meta-dim">Auto-uploads to Scenario</span>
          </div>
          <div className="mcp-source-chips">
            {opts.map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={opt.disabled}
                className={`mcp-src-chip ${bound?.source === opt.id ? "is-active" : ""}`}
                onClick={() =>
                  setBindings((prev) => ({
                    ...prev,
                    [p.name]: { source: opt.id, format: fmt },
                  }))
                }
              >
                {opt.label}
              </button>
            ))}
            <button
              type="button"
              className={`mcp-src-chip ${bound?.source === "disk-file" ? "is-active" : ""}`}
              onClick={() => void handleBindFile(p)}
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
                  delete next[p.name];
                  return next;
                })
              }
            >
              None / Asset ID
            </button>
          </div>
          {bound ? (
            <div className="mcp-bound-note">
              <Sparkle size={12} weight="fill" aria-hidden="true" />
              <span>
                Will export {bound.source.replace("-", " ")} and upload automatically before running
              </span>
            </div>
          ) : (
            <input
              type="text"
              className="text-input"
              placeholder="Optional Scenario asset_id (leave blank to omit)"
              value={String(paramValues[p.name] ?? "")}
              onChange={(e) =>
                setParamValues((prev) => ({ ...prev, [p.name]: e.target.value }))
              }
            />
          )}
        </div>
      );
    }

    if (p.isPrompt) {
      return (
        <div key={p.name} className="mcp-field-row">
          <label className="mcp-field-label" htmlFor={`sc-p-${p.name}`}>
            {p.title}
            {p.required && <span className="mcp-req">*</span>}
          </label>
          <textarea
            id={`sc-p-${p.name}`}
            className="text-area-input"
            rows={3}
            placeholder={
              p.description || "Describe the image you want to create or edit…"
            }
            value={String(paramValues[p.name] ?? "")}
            onChange={(e) => {
              setValidationError(null);
              setParamValues((prev) => ({ ...prev, [p.name]: e.target.value }));
            }}
          />
        </div>
      );
    }

    if (p.enumValues) {
      const cur = String(paramValues[p.name] ?? p.enumValues[0]);
      return (
        <div key={p.name} className="mcp-field-row">
          <label className="mcp-field-label" htmlFor={`sc-p-${p.name}`}>
            {p.title}
          </label>
          {p.enumValues.length <= 5 ? (
            <div className="segmented-mini">
              {p.enumValues.map((v) => (
                <button
                  key={v}
                  type="button"
                  className={cur === v ? "is-active" : ""}
                  onClick={() => setParamValues((prev) => ({ ...prev, [p.name]: v }))}
                >
                  {v}
                </button>
              ))}
            </div>
          ) : (
            <select
              id={`sc-p-${p.name}`}
              className="select-input"
              value={cur}
              onChange={(e) =>
                setParamValues((prev) => ({ ...prev, [p.name]: e.target.value }))
              }
            >
              {p.enumValues.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          )}
        </div>
      );
    }

    if (p.type === "boolean") {
      return (
        <div key={p.name} className="mcp-field-bool">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={Boolean(paramValues[p.name])}
              onChange={(e) =>
                setParamValues((prev) => ({ ...prev, [p.name]: e.target.checked }))
              }
            />
            <span>{p.title}</span>
          </label>
        </div>
      );
    }

    if (p.type === "integer" || p.type === "number") {
      const val = Number(paramValues[p.name] ?? p.minimum ?? 1);
      const bounded =
        p.minimum !== undefined && p.maximum !== undefined && p.maximum > p.minimum;
      return (
        <div key={p.name} className="mcp-field-row">
          {bounded ? (
            <StudioSlider
              label={p.title}
              min={p.minimum!}
              max={p.maximum!}
              step={p.type === "integer" ? 1 : (p.maximum! - p.minimum!) / 50}
              value={val}
              onChange={(v) =>
                setParamValues((prev) => ({
                  ...prev,
                  [p.name]: p.type === "integer" ? Math.round(v) : Number(v.toFixed(2)),
                }))
              }
            />
          ) : (
            <>
              <label className="mcp-field-label" htmlFor={`sc-p-${p.name}`}>
                {p.title}
              </label>
              <input
                id={`sc-p-${p.name}`}
                type="number"
                className="text-input tabular"
                value={Number.isFinite(val) ? val : ""}
                onChange={(e) =>
                  setParamValues((prev) => ({
                    ...prev,
                    [p.name]:
                      e.target.value === ""
                        ? ""
                        : p.type === "integer"
                        ? Math.round(Number(e.target.value))
                        : Number(e.target.value),
                  }))
                }
              />
            </>
          )}
        </div>
      );
    }

    return (
      <div key={p.name} className="mcp-field-row">
        <label className="mcp-field-label" htmlFor={`sc-p-${p.name}`}>
          {p.title}
          {p.required && <span className="mcp-req">*</span>}
        </label>
        <input
          id={`sc-p-${p.name}`}
          type="text"
          className="text-input"
          placeholder={p.description || ""}
          value={String(paramValues[p.name] ?? "")}
          onChange={(e) =>
            setParamValues((prev) => ({ ...prev, [p.name]: e.target.value }))
          }
        />
      </div>
    );
  };

  return (
    <>
      <div className="mcp-tool-header">
        <div>
          <div className="mcp-tool-title-row">
            <h3>
              <Sparkle
                size={15}
                weight="duotone"
                style={{ marginRight: 6, verticalAlign: "-2px", color: "#a78bfa" }}
                aria-hidden="true"
              />
              Generate &amp; Edit Image
            </h3>
            <span className="mcp-connected-pill">Guided Mode</span>
          </div>
          <p className="mcp-tool-desc">
            Pick a model, describe your shot or bind your canvas, and click Generate — NeuralChroma
            handles uploads and downloads automatically.
          </p>
        </div>
        <button
          type="button"
          className="icon-btn mini-btn"
          aria-label="Reload workspace and models"
          title="Reload teams & models"
          disabled={loadingWorkspace || loadingModels}
          onClick={() => void loadTeams()}
        >
          <ArrowClockwise size={13} aria-hidden="true" />
        </button>
      </div>

      {workspaceError && (
        <div className="mcp-inline-warn" role="alert">
          <WarningCircle size={14} weight="fill" aria-hidden="true" />
          <span>{workspaceError}</span>
        </div>
      )}

      {/* Compact Workspace & Model Picker Bar */}
      <div className="mcp-guided-bar">
        <div className="mcp-guided-row">
          <label className="mcp-guided-cell">
            <span>Workspace</span>
            <select
              className="select-input"
              disabled={loadingWorkspace || teams.length === 0}
              value={teamId}
              onChange={(e) => setTeamId(e.target.value)}
            >
              {teams.length === 0 ? (
                <option value="">{loadingWorkspace ? "Loading…" : "No teams"}</option>
              ) : (
                teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))
              )}
            </select>
          </label>
          <label className="mcp-guided-cell">
            <span>Project</span>
            <select
              className="select-input"
              disabled={projects.length === 0}
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {projects.length === 0 ? (
                <option value="">Loading…</option>
              ) : (
                projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))
              )}
            </select>
          </label>
        </div>

        <div className="mcp-guided-model-row">
          <div className="mcp-guided-cell" style={{ flex: 1 }}>
            <div className="mcp-field-head">
              <span>AI Model</span>
              <div className="segmented-mini">
                <button
                  type="button"
                  className={modelScope === "public" ? "is-active" : ""}
                  onClick={() => setModelScope("public")}
                >
                  Public Models
                </button>
                <button
                  type="button"
                  className={modelScope === "private" ? "is-active" : ""}
                  onClick={() => setModelScope("private")}
                >
                  My Models
                </button>
              </div>
            </div>
            <div className="mcp-guided-model-select-wrap">
              <div className="layer-search-input-wrap" style={{ width: 155 }}>
                <MagnifyingGlass size={12} aria-hidden="true" />
                <input
                  type="text"
                  className="layer-search-input"
                  placeholder="Search models…"
                  value={modelFilter}
                  onChange={(e) => setModelFilter(e.target.value)}
                />
              </div>
              <select
                className="select-input"
                style={{ flex: 1 }}
                disabled={loadingModels || filteredModels.length === 0}
                value={selectedModelId}
                onChange={(e) => setSelectedModelId(e.target.value)}
              >
                {filteredModels.length === 0 ? (
                  <option value="">
                    {loadingModels ? "Loading image models…" : "No matching models"}
                  </option>
                ) : (
                  filteredModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))
                )}
              </select>
            </div>
            {selectedModel?.shortDescription && (
              <span className="mcp-field-help">{selectedModel.shortDescription}</span>
            )}
          </div>
        </div>
      </div>

      {/* Live Model Parameters */}
      {loadingSchema ? (
        <p className="field-hint">Loading parameters for {selectedModel?.name ?? "model"}…</p>
      ) : (
        <div className="mcp-form-fields">
          {primaryParams.map(renderParamControl)}

          {secondaryParams.length > 0 && (
            <div className="mcp-more-params">
              <button
                type="button"
                className="text-btn"
                onClick={() => setShowMoreParams((v) => !v)}
              >
                {showMoreParams ? (
                  <CaretDown size={11} style={{ marginRight: 4, verticalAlign: "-1px" }} />
                ) : (
                  <CaretRight size={11} style={{ marginRight: 4, verticalAlign: "-1px" }} />
                )}
                {showMoreParams
                  ? "Hide extra model options"
                  : `More model options (${secondaryParams.length})`}
              </button>
              {showMoreParams && (
                <div className="mcp-form-fields" style={{ marginTop: 8 }}>
                  {secondaryParams.map(renderParamControl)}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {validationError && (
        <div className="mcp-inline-warn" role="alert">
          <WarningCircle size={14} weight="fill" aria-hidden="true" />
          <span>{validationError}</span>
        </div>
      )}

      <div className="mcp-run-footer">
        <div className="meta-dim">
          {doc
            ? `Target: ${doc.name} (${doc.width}×${doc.height})`
            : "Results open as a new document or layer"}
        </div>
        <button
          type="button"
          className="btn btn-primary mcp-run-btn"
          disabled={submitting || !selectedModelId}
          onClick={() => void handleGenerate()}
        >
          <Play size={13} weight="fill" aria-hidden="true" />
          <span>
            {submitting
              ? "Generating…"
              : `Generate with ${selectedModel?.name ?? "Model"}`}
          </span>
        </button>
      </div>
    </>
  );
};
