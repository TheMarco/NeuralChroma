import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle,
  Crosshair,
  Eye,
  GearSix,
  MagicWand,
  Palette,
  Play,
  Sparkle,
  Tag,
  X,
  XCircle,
} from "@phosphor-icons/react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { LutPresetId } from "./LutAndRangePopover";
import {
  DocumentSnapshot,
  LlmConfigPublic,
  LlmPlanStep,
  llmArtDirectorPlan,
  llmAutoNameLayers,
  llmExecuteAndVerify,
  llmGetConfig,
  llmReverseEngineerLook,
  llmSaveConfig,
  llmSemanticSelect,
  llmTestConnection,
} from "../protocol";
import { getActiveBrandStylePrompt } from "./BrandKitDialog";

export interface CopilotStep {
  id: string;
  label: string;
  detail: string;
  action:
    | { kind: "filter"; op: string; name: string; properties: Record<string, unknown> }
    | { kind: "lut"; preset: LutPresetId; strength: number }
    | { kind: "vision"; action: "lift-subject" | "select-sky" | "auto-enhance" | "super-res"; scale?: 2 | 4 }
    | { kind: "freq-sep"; radius: number }
    | { kind: "style"; patch: Record<string, unknown> }
    | { kind: "crop-aspect"; ratioW: number; ratioH: number }
    | { kind: "precision"; precision: "u8" | "u16" | "f32" }
    | { kind: "profile"; preset: "srgb" | "display-p3" | "adobe-rgb" }
    | { kind: "align-center" }
    | { kind: "flip"; direction: "horizontal" | "vertical" }
    | { kind: "flatten" };
}

export function planNaturalLanguageEdits(prompt: string): CopilotStep[] {
  const p = prompt.toLowerCase();
  const steps: CopilotStep[] = [];
  let seq = 0;
  const add = (label: string, detail: string, action: CopilotStep["action"]) => {
    seq += 1;
    steps.push({ id: `s-${seq}`, label, detail, action });
  };

  if (/(remove|cut ?out|isolate|lift).*(bg|background|subject)/.test(p)) {
    add("Remove Background (Apple Neural Engine)", "mask.fromPng via VNGenerateForegroundInstanceMask", {
      kind: "vision",
      action: "lift-subject",
    });
  }
  if (/select sky|mask sky/.test(p)) {
    add("Isolate Sky Matte", "Local horizon & sky segmentation mask", {
      kind: "vision",
      action: "select-sky",
    });
  }
  if (/auto[- ]?enhance|fix lighting|magic enhance/.test(p)) {
    add("Apple ML Auto-Enhance", "Local CoreImage automatic exposure & balance", {
      kind: "vision",
      action: "auto-enhance",
    });
  }
  if (/upscale|super ?res|4x|2x/.test(p)) {
    const scale: 2 | 4 = /4x/.test(p) ? 4 : 2;
    add(`Metal Super-Resolution (${scale}×)`, "CoreImage Lanczos + edge sharpening", {
      kind: "vision",
      action: "super-res",
      scale,
    });
  }
  if (/frequency separation|skin retouch|portrait retouch/.test(p)) {
    add("Frequency Separation", "Split Texture (Grain Merge) & Color/Tone layers", {
      kind: "freq-sep",
      radius: 4.0,
    });
  }

  if (/teal.*orange|cinematic|blockbuster|movie/.test(p)) {
    add("3D LUT · Teal & Orange", "Non-destructive cinema grade layer (85%)", {
      kind: "lut",
      preset: "teal-orange",
      strength: 0.85,
    });
  } else if (/portra|vintage|film look|warm film/.test(p)) {
    add("3D LUT · Kodak Portra 400", "Warm skin tones & golden rolloff (85%)", {
      kind: "lut",
      preset: "kodak-portra",
      strength: 0.85,
    });
  } else if (/velvia|vivid landscape|punchy/.test(p)) {
    add("3D LUT · Fuji Velvia 50", "Deep saturated landscape grade (80%)", {
      kind: "lut",
      preset: "fuji-velvia",
      strength: 0.8,
    });
  } else if (/matte|faded|moody|editorial/.test(p)) {
    add("3D LUT · Matte Film", "Lifted blacks & editorial tone (80%)", {
      kind: "lut",
      preset: "matte-film",
      strength: 0.8,
    });
  } else if (/noir|black.?and.?white|b&w|monochrome/.test(p)) {
    add("3D LUT · Monochrome Noir", "High-contrast silver-gelatin B&W", {
      kind: "lut",
      preset: "noir-bw",
      strength: 1.0,
    });
  } else if (/bleach/.test(p)) {
    add("3D LUT · Bleach Bypass", "Gritty high-contrast silver retention", {
      kind: "lut",
      preset: "bleach-bypass",
      strength: 0.85,
    });
  }

  if (/warm|golden|sunset/.test(p) && !/portra/.test(p)) {
    add("Warm White Balance", "gegl:color-temperature 6500K → 8200K", {
      kind: "filter",
      op: "gegl:color-temperature",
      name: "Warm Tone",
      properties: { originalTemperature: 6500, intendedTemperature: 8200 },
    });
  }
  if (/cool|cold|icy|blue tint/.test(p)) {
    add("Cool White Balance", "gegl:color-temperature 6500K → 5000K", {
      kind: "filter",
      op: "gegl:color-temperature",
      name: "Cool Tone",
      properties: { originalTemperature: 6500, intendedTemperature: 5000 },
    });
  }
  if (/brighten|lift exposure|lighter/.test(p)) {
    add("Brighten Exposure (+0.45 EV)", "Live non-destructive gegl:exposure", {
      kind: "filter",
      op: "gegl:exposure",
      name: "Brighten",
      properties: { exposure: 0.45, blackLevel: 0 },
    });
  }
  if (/darken|darker|underexpose/.test(p)) {
    add("Darken Exposure (-0.45 EV)", "Live non-destructive gegl:exposure", {
      kind: "filter",
      op: "gegl:exposure",
      name: "Darken",
      properties: { exposure: -0.45, blackLevel: 0 },
    });
  }
  if (/lift shadow|recover shadow|shadow/.test(p) && !/drop shadow/.test(p)) {
    add("Lift Shadows & Recover Highlights", "gegl:shadows-highlights (+32 / -18)", {
      kind: "filter",
      op: "gegl:shadows-highlights",
      name: "Tone Recovery",
      properties: { shadows: 32, highlights: -18, whitepoint: 0, radius: 100 },
    });
  }
  if (/contrast|punch/.test(p)) {
    add("Boost Contrast", "gegl:brightness-contrast (1.22×)", {
      kind: "filter",
      op: "gegl:brightness-contrast",
      name: "Contrast Punch",
      properties: { brightness: 0.02, contrast: 1.22 },
    });
  }
  if (/vibran|saturat|pop color/.test(p)) {
    add("Boost Vibrance & Saturation", "gegl:saturation (1.28×)", {
      kind: "filter",
      op: "gegl:saturation",
      name: "Vibrance Boost",
      properties: { scale: 1.28 },
    });
  }
  if (/desaturat|muted/.test(p)) {
    add("Muted Desaturation", "gegl:saturation (0.65×)", {
      kind: "filter",
      op: "gegl:saturation",
      name: "Muted Color",
      properties: { scale: 0.65 },
    });
  }
  if (/invert/.test(p)) {
    add("Invert Colors", "gegl:invert-gamma", {
      kind: "filter",
      op: "gegl:invert-gamma",
      name: "Invert",
      properties: {},
    });
  }
  if (/sharpen|crisp|clarity/.test(p)) {
    add("Unsharp Mask (Sharpen)", "gegl:unsharp-mask (stdDev 2.4, scale 0.9)", {
      kind: "filter",
      op: "gegl:unsharp-mask",
      name: "Crisp Sharpen",
      properties: { stdDev: 2.4, scale: 0.9, threshold: 0 },
    });
  }
  if (/denoise|smooth noise|clean grain/.test(p)) {
    add("Smart Denoise", "gegl:noise-reduction (4 iterations)", {
      kind: "filter",
      op: "gegl:noise-reduction",
      name: "Smart Denoise",
      properties: { iterations: 4 },
    });
  }
  if (/grain|film texture/.test(p)) {
    add("Subtle Film Grain", "gegl:noise-rgb (0.06)", {
      kind: "filter",
      op: "gegl:noise-rgb",
      name: "Film Grain",
      properties: { red: 0.06, green: 0.06, blue: 0.06, alpha: 0 },
    });
  }
  if (/vignette/.test(p)) {
    add("Lens Vignette", "gegl:vignette soft edge falloff", {
      kind: "filter",
      op: "gegl:vignette",
      name: "Vignette",
      properties: { radius: 1.0, softness: 0.72, gamma: 2.0, proportion: 1.0 },
    });
  }
  if (/bloom|dreamy|soft glow/.test(p)) {
    add("Dreamy Bloom Glow", "gegl:bloom highlight halation", {
      kind: "filter",
      op: "gegl:bloom",
      name: "Bloom Glow",
      properties: { threshold: 52, softness: 28, radius: 18, strength: 48 },
    });
  }
  if (/\bblur\b|gaussian/.test(p)) {
    add("Gaussian Blur", "gegl:gaussian-blur (6 px)", {
      kind: "filter",
      op: "gegl:gaussian-blur",
      name: "Gaussian Blur",
      properties: { stdDevX: 6, stdDevY: 6 },
    });
  }
  if (/drop shadow|white stroke|outline|outer glow/.test(p)) {
    const patch: Record<string, unknown> = { globalLightAngle: 135 };
    if (/drop shadow/.test(p)) {
      patch.dropShadow = { enabled: true, blur: 18, distance: 12, opacity: 0.55, color: "#000000" };
    }
    if (/stroke|outline/.test(p)) {
      patch.stroke = { enabled: true, size: 5, position: "outside", opacity: 1.0, color: "#FFFFFF" };
    }
    if (/outer glow/.test(p)) {
      patch.outerGlow = { enabled: true, radius: 16, opacity: 0.7, color: "#5EA3FF" };
    }
    add("Apply Layer Styles (fx)", "Non-destructive shadow / stroke / glow", { kind: "style", patch });
  }
  if (/center/.test(p)) {
    add("Center Active Layer", "layer.alignCenter", { kind: "align-center" });
  }
  if (/flip horizontal|mirror/.test(p)) {
    add("Flip Horizontal", "image.flip horizontal", { kind: "flip", direction: "horizontal" });
  }
  if (/4:5|instagram portrait/.test(p)) {
    add("Crop to 4:5 (Instagram)", "Center-weighted 4:5 aspect crop", { kind: "crop-aspect", ratioW: 4, ratioH: 5 });
  } else if (/16:9|youtube|widescreen/.test(p)) {
    add("Crop to 16:9 (Widescreen)", "Center-weighted 16:9 aspect crop", { kind: "crop-aspect", ratioW: 16, ratioH: 9 });
  } else if (/9:16|story|reel|tiktok/.test(p)) {
    add("Crop to 9:16 (Story / Reel)", "Center-weighted 9:16 aspect crop", { kind: "crop-aspect", ratioW: 9, ratioH: 16 });
  } else if (/1:1|square/.test(p)) {
    add("Crop to 1:1 (Square)", "Center-weighted 1:1 aspect crop", { kind: "crop-aspect", ratioW: 1, ratioH: 1 });
  }
  if (/16-?bit/.test(p)) {
    add("Convert to 16-bit/Channel", "image.convertPrecision u16", { kind: "precision", precision: "u16" });
  } else if (/32-?bit/.test(p)) {
    add("Convert to 32-bit Float", "image.convertPrecision f32", { kind: "precision", precision: "f32" });
  }
  if (/display p3|\bp3\b/.test(p)) {
    add("Convert Profile → Display P3", "image.colorProfile display-p3", { kind: "profile", preset: "display-p3" });
  } else if (/adobe rgb/.test(p)) {
    add("Convert Profile → Adobe RGB", "image.colorProfile adobe-rgb", { kind: "profile", preset: "adobe-rgb" });
  }
  if (/flatten/.test(p)) {
    add("Flatten Image", "image.flatten", { kind: "flatten" });
  }

  return steps;
}

type CopilotTab = "copilot" | "semantic" | "reference" | "autoname" | "setup";

export interface OfflinePlanRunResult {
  completed: number;
  failedIdx: number | null;
  error?: string;
}

type PlanOrigin = { workerSession: string; document: string; incarnation: number };

interface AiCopilotDialogProps {
  open: boolean;
  busy: boolean;
  workerSession: string;
  documentId: string | null;
  incarnation: number | null;
  activeLayerId: string | null;
  onClose: () => void;
  onRunPlan: (
    steps: CopilotStep[],
    onStepDone: (idx: number) => void
  ) => Promise<OfflinePlanRunResult>;
  onSnapshotUpdated?: (snapshot: DocumentSnapshot) => void;
}

const EXAMPLE_PROMPTS = [
  "Make it moody cinematic teal and orange, lift shadows, add subtle film grain, vignette, and crop 4:5",
  "Remove background, add a soft drop shadow and white stroke, and center on canvas",
  "Critique my lighting and composition, then balance skin tones and add warm editorial contrast",
  "Auto-enhance, convert to 16-bit Display P3, boost vibrance, and sharpen",
];

const PROVIDER_DEFAULTS: Record<LlmConfigPublic["provider"], { model: string; baseUrl: string; label: string }> = {
  openai: { model: "gpt-4.1-mini", baseUrl: "", label: "OpenAI" },
  anthropic: { model: "claude-sonnet-4-20250514", baseUrl: "", label: "Claude" },
  gemini: { model: "gemini-2.5-flash", baseUrl: "", label: "Gemini" },
  ollama: { model: "qwen2.5vl", baseUrl: "http://127.0.0.1:11434/v1/chat/completions", label: "Ollama / Local" },
};

export const AiCopilotDialog: React.FC<AiCopilotDialogProps> = ({
  open,
  busy,
  workerSession,
  documentId,
  incarnation,
  activeLayerId,
  onClose,
  onRunPlan,
  onSnapshotUpdated,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<CopilotTab>("copilot");
  const [mode, setMode] = useState<"offline" | "vision-llm">("offline");
  const [prompt, setPrompt] = useState("");
  const [doneIdx, setDoneIdx] = useState<number>(-1);
  const [failedIdx, setFailedIdx] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  // Synchronous re-entry lock so rapid Cmd+Enter or double-clicks can never launch two plans in parallel.
  const runningRef = useRef(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Vision-LLM Config State
  const [llmCfg, setLlmCfg] = useState<LlmConfigPublic | null>(null);
  const [provider, setProvider] = useState<LlmConfigPublic["provider"]>("openai");
  const [model, setModel] = useState("gpt-4.1-mini");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [temperature, setTemperature] = useState(0.2);

  // Vision Art Director Plan + Self-Verify State
  const [seeCanvas, setSeeCanvas] = useState(true);
  const [selfVerify, setSelfVerify] = useState(true);
  const [visionCritique, setVisionCritique] = useState<string | null>(null);
  const [visionSummary, setVisionSummary] = useState<string | null>(null);
  const [visionSteps, setVisionSteps] = useState<LlmPlanStep[]>([]);
  const [verifyDiffB64, setVerifyDiffB64] = useState<string | null>(null);
  const [verifyPct, setVerifyPct] = useState<number | null>(null);
  const [verifyReport, setVerifyReport] = useState<{
    satisfied?: boolean;
    score?: number;
    feedback?: string;
    refinementSteps?: LlmPlanStep[];
  } | null>(null);

  // Semantic Object Mask State
  const [semQuery, setSemQuery] = useState("");
  const [semFeather, setSemFeather] = useState(2.5);
  const [semResult, setSemResult] = useState<string | null>(null);

  // Reference Look Reverse-Engineering State
  const [refPath, setRefPath] = useState<string | null>(null);
  const [refAnalysis, setRefAnalysis] = useState<string | null>(null);
  const [refSteps, setRefSteps] = useState<LlmPlanStep[]>([]);

  // Auto-Name Layers State
  const [renameAll, setRenameAll] = useState(false);
  const [renameLog, setRenameLog] = useState<Array<{ layerId: string; name: string; reason?: string }>>([]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      setDoneIdx(-1);
      setErrorMsg(null);
      setStatusMsg(null);
      if (!el.open) el.showModal();
      void llmGetConfig()
        .then((cfg) => {
          setLlmCfg(cfg);
          setProvider(cfg.provider);
          setModel(cfg.model || PROVIDER_DEFAULTS[cfg.provider].model);
          setBaseUrl(cfg.baseUrl || "");
          setTemperature(cfg.temperature ?? 0.2);
          if (cfg.hasApiKey || cfg.provider === "ollama") {
            setMode("vision-llm");
          }
        })
        .catch(() => {
          // running in preview/browser mode
        });
    } else if (el.open) {
      el.close();
    }
  }, [open]);

  const visionPlanOriginRef = useRef<PlanOrigin | null>(null);
  const refPlanOriginRef = useRef<PlanOrigin | null>(null);

  const target = useMemo<PlanOrigin | null>(() => documentId && incarnation !== null
    ? { workerSession, document: documentId, incarnation } : null, [workerSession, documentId, incarnation]);
  const activeTarget = useRef<PlanOrigin | null>(null);
  // Clear document-scoped Vision-LLM & Reverse-Look plans on document/tab switch so
  // a plan generated for Document A can never execute against Document B!
  React.useLayoutEffect(() => {
    activeTarget.current = target;
    visionPlanOriginRef.current = null;
    refPlanOriginRef.current = null;
    setVisionSteps([]);
    setVisionCritique(null);
    setVisionSummary(null);
    setVerifyDiffB64(null);
    setVerifyPct(null);
    setVerifyReport(null);
    setRefSteps([]);
    setRefAnalysis(null);
    return () => { activeTarget.current = null; };
  }, [target]);

  const plannedSteps = useMemo(() => planNaturalLanguageEdits(prompt), [prompt]);

  if (!open) return null;

  const hasDoc = Boolean(documentId && incarnation !== null);

  const runOfflinePlan = async () => {
    if (plannedSteps.length === 0 || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setDoneIdx(-1);
    setFailedIdx(null);
    try {
      const res = await onRunPlan(plannedSteps, (idx) => setDoneIdx(idx));
      if (res.failedIdx !== null) {
        setFailedIdx(res.failedIdx);
        setErrorMsg(
          res.error ??
            `Stopped at step ${res.failedIdx + 1} (${plannedSteps[res.failedIdx]?.label ?? "step"}) after completing ${res.completed} of ${plannedSteps.length} steps.`
        );
      } else {
        setStatusMsg(`Executed ${res.completed} real non-destructive GIMP steps.`);
      }
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  };

  const runVisionArtDirectorPlan = async () => {
    if (!target || !prompt.trim() || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setVerifyDiffB64(null);
    setVerifyReport(null);
    try {
      const styleLock = getActiveBrandStylePrompt();
      const effectivePrompt = styleLock
        ? `${prompt.trim()}\n\nFollow active Brand Style Lock: ${styleLock}`
        : prompt.trim();
      const res = await llmArtDirectorPlan({
        ...target,
        prompt: effectivePrompt,
        includeImage: seeCanvas,
      });
      if (activeTarget.current !== target) return;
      visionPlanOriginRef.current = target;
      setVisionCritique(res.plan.critique ?? null);
      setVisionSummary(res.plan.summary ?? `Plan via ${res.provider}/${res.model}`);
      setVisionSteps(Array.isArray(res.plan.steps) ? res.plan.steps : []);
      setStatusMsg(`Art Director (${res.model}) generated ${(res.plan.steps ?? []).length} steps.`);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  };

  const executeVisionSteps = async (
    stepsToRun: LlmPlanStep[],
    goalLabel: string,
    verify: boolean,
    origin: PlanOrigin | null
  ) => {
    if (!documentId || incarnation === null || stepsToRun.length === 0 || runningRef.current) return;
    if (!origin || origin !== activeTarget.current) {
      setErrorMsg("This plan was generated for another document. Re-run planning on the active document.");
      return;
    }
    runningRef.current = true;
    setRunning(true);
    setErrorMsg(null);
    try {
      const effectiveVerify = Boolean(verify && seeCanvas);
      const res = await llmExecuteAndVerify({
        ...origin,
        goal: goalLabel,
        steps: stepsToRun,
        runVerify: effectiveVerify,
      });
      if (activeTarget.current !== target) return;
      if (res.execution?.snapshot && onSnapshotUpdated) {
        onSnapshotUpdated(res.execution.snapshot);
      }
      setVerifyDiffB64(res.diffPreviewBase64 ?? null);
      setVerifyPct(res.changedPercent ?? null);
      setVerifyReport(res.verification ?? null);
      setStatusMsg(
        `Applied ${res.execution.executed} steps (${res.changedPercent.toFixed(1)}% pixels changed).`
      );
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  };

  const runSemanticMask = async () => {
    if (!documentId || incarnation === null || !activeLayerId || !semQuery.trim()) return;
    setRunning(true);
    setErrorMsg(null);
    setSemResult(null);
    try {
      const res = await llmSemanticSelect({
        workerSession,
        document: documentId,
        incarnation,
        layerId: activeLayerId,
        description: semQuery.trim(),
        feather: semFeather,
      });
      if (activeTarget.current !== target) return;
      if (res.envelope?.data?.snapshot && onSnapshotUpdated) {
        onSnapshotUpdated(res.envelope.data.snapshot);
      }
      const [x, y, w, h] = res.box;
      setSemResult(
        `Masked "${res.grounded.label ?? semQuery}" at box [${(x * 100).toFixed(0)}%, ${(y * 100).toFixed(0)}%, ${(w * 100).toFixed(0)}%×${(h * 100).toFixed(0)}%] with foreground matting.`
      );
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setRunning(false);
    }
  };

  const pickReferencePhoto = async () => {
    try {
      const picked = await openFileDialog({
        multiple: false,
        filters: [{ name: "Reference Image", extensions: ["png", "jpg", "jpeg", "webp", "heic", "tiff"] }],
      });
      if (typeof picked === "string" && picked) {
        setRefPath(picked);
        setRefAnalysis(null);
        setRefSteps([]);
      }
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const analyzeReferenceLook = async () => {
    if (!target || !activeLayerId || !refPath) return;
    setRunning(true);
    setErrorMsg(null);
    try {
      const res = await llmReverseEngineerLook({
        ...target,
        layerId: activeLayerId,
        referencePath: refPath,
      });
      if (activeTarget.current !== target) return;
      refPlanOriginRef.current = target;
      setRefAnalysis(res.look.analysis ?? null);
      setRefSteps(Array.isArray(res.look.steps) ? res.look.steps : []);
      setStatusMsg(`Reverse-engineered "${res.look.summary ?? "Reference Look"}" (${(res.look.steps ?? []).length} editable steps).`);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setRunning(false);
    }
  };

  const runAutoName = async () => {
    if (!documentId || incarnation === null) return;
    setRunning(true);
    setErrorMsg(null);
    setRenameLog([]);
    try {
      const res = await llmAutoNameLayers({
        workerSession,
        document: documentId,
        incarnation,
        renameAll,
      });
      if (activeTarget.current !== target) return;
      setRenameLog(res.renames ?? []);
      if (res.execution?.snapshot && onSnapshotUpdated) {
        onSnapshotUpdated(res.execution.snapshot);
      }
      setStatusMsg(`Renamed ${(res.renames ?? []).length} layer(s) semantically.`);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setRunning(false);
    }
  };

  const saveLlmSettings = async () => {
    setRunning(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const saved = await llmSaveConfig({
        provider,
        model,
        baseUrl,
        apiKey: apiKeyInput.trim() ? apiKeyInput.trim() : undefined,
        keepExistingKey: true,
        temperature,
      });
      setLlmCfg(saved);
      setApiKeyInput("");
      const storageLabel = saved.storedInKeychain
        ? "in OS Keychain"
        : saved.hasApiKey
        ? "locally (0600 file — OS Keychain unavailable)"
        : "saved";
      setStatusMsg(`Saved ${PROVIDER_DEFAULTS[saved.provider].label} (${saved.model}) config (${storageLabel}).`);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setRunning(false);
    }
  };

  const clearStoredLlmKey = async () => {
    setRunning(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const saved = await llmSaveConfig({
        provider,
        model,
        baseUrl,
        apiKey: "",
        keepExistingKey: false,
        temperature,
      });
      setLlmCfg(saved);
      setApiKeyInput("");
      setStatusMsg(`Removed stored API key for ${PROVIDER_DEFAULTS[saved.provider].label}.`);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setRunning(false);
    }
  };

  const testLlmSettings = async () => {
    setRunning(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await llmTestConnection();
      setStatusMsg(`Connected to ${res.provider} · ${res.model}: ${res.reply}`);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setRunning(false);
    }
  };

  const visionConfigured = Boolean(llmCfg && (llmCfg.hasApiKey || llmCfg.provider === "ollama"));

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 720, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="copilot-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="copilot-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Sparkle size={17} weight="duotone" aria-hidden="true" />
          NeuralChroma Vision-LLM Art Director &amp; Copilot
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Vision-LLM Copilot" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="agent-tab-bar" role="tablist" aria-label="Copilot capabilities">
          {[
            { id: "copilot", label: "Art Director", icon: <Sparkle size={13} aria-hidden="true" /> },
            { id: "semantic", label: "Semantic Mask", icon: <Crosshair size={13} aria-hidden="true" /> },
            { id: "reference", label: "Reverse Look", icon: <Palette size={13} aria-hidden="true" /> },
            { id: "autoname", label: "Auto-Name Layers", icon: <Tag size={13} aria-hidden="true" /> },
            { id: "setup", label: visionConfigured ? `LLM · ${llmCfg?.provider}` : "Vision-LLM Setup", icon: <GearSix size={13} aria-hidden="true" /> },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`agent-tab-btn ${tab === t.id ? "is-active" : ""}`}
              onClick={() => {
                setTab(t.id as CopilotTab);
                setErrorMsg(null);
              }}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        {errorMsg && <div className="agent-alert is-error">{errorMsg}</div>}
        {statusMsg && <div className="agent-alert is-ok">{statusMsg}</div>}

        {tab === "copilot" && (
          <>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <div className="segmented-control" role="radiogroup" aria-label="Copilot engine">
                <button
                  type="button"
                  className={mode === "offline" ? "is-active" : ""}
                  onClick={() => setMode("offline")}
                >
                  Instant Offline Planner
                </button>
                <button
                  type="button"
                  className={mode === "vision-llm" ? "is-active" : ""}
                  onClick={() => setMode("vision-llm")}
                >
                  <Eye size={13} aria-hidden="true" /> Multimodal Vision-LLM
                </button>
              </div>
              {mode === "vision-llm" && (
                <div style={{ display: "flex", gap: 12, fontSize: 11.5, color: "var(--ink-secondary)" }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                    <input type="checkbox" checked={seeCanvas} onChange={(e) => setSeeCanvas(e.target.checked)} />
                    See SoM Canvas
                  </label>
                  <label style={{ display: "flex", alignItems: "center", gap: 5, cursor: seeCanvas ? "pointer" : "not-allowed", opacity: seeCanvas ? 1 : 0.55 }}>
                    <input
                      type="checkbox"
                      checked={seeCanvas && selfVerify}
                      disabled={!seeCanvas}
                      onChange={(e) => setSelfVerify(e.target.checked)}
                    />
                    Visual Self-Verify
                  </label>
                </div>
              )}
            </div>

            <textarea
              className="text-input"
              rows={3}
              placeholder={
                mode === "vision-llm"
                  ? "Ask the Art Director to see your canvas, critique it, and plan real non-destructive edits (e.g. 'Fix flat lighting, give the portrait warm Kodak film mood, add a crisp editorial title at top-left')…"
                  : "Describe edits (e.g. 'moody teal and orange, lift shadows, subtle film grain, vignette, crop 4:5')…"
              }
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (runningRef.current || running || e.repeat) return;
                  if (mode === "offline") void runOfflinePlan();
                  else void runVisionArtDirectorPlan();
                }
              }}
              style={{ width: "100%", resize: "vertical", fontFamily: "inherit", fontSize: 13 }}
            />

            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {EXAMPLE_PROMPTS.map((ex, i) => (
                <button key={i} type="button" className="btn btn-secondary btn-xs" onClick={() => setPrompt(ex)}>
                  Idea {i + 1}
                </button>
              ))}
            </div>

            {mode === "offline" ? (
              <div className="enhance-card" style={{ gap: 6 }}>
                <div style={{ fontSize: 11, fontWeight: 650, color: "var(--ink-secondary)", textTransform: "uppercase" }}>
                  Instant Non-Destructive Execution Plan ({plannedSteps.length} real GIMP / Neural steps)
                </div>
                {plannedSteps.length === 0 ? (
                  <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                    Works 100% offline with zero API calls — or switch to <strong>Multimodal Vision-LLM</strong> above to inspect pixels, critique composition, and self-verify results.
                  </div>
                ) : (
                  plannedSteps.map((st, idx) => {
                    const isFailed = failedIdx === idx;
                    const isOk = !isFailed && doneIdx >= idx;
                    return (
                      <div
                        key={st.id}
                        className="agent-step-row"
                        style={{
                          background: isFailed
                            ? "rgba(239, 68, 68, 0.16)"
                            : isOk
                            ? "rgba(34, 197, 94, 0.14)"
                            : undefined,
                        }}
                      >
                        <div>
                          <strong>{idx + 1}. {st.label}</strong>
                          <div style={{ fontSize: 10.5, color: "var(--ink-secondary)" }}>{st.detail}</div>
                        </div>
                        {isFailed ? (
                          <XCircle size={16} weight="fill" color="#F87171" aria-label="Step failed" />
                        ) : isOk ? (
                          <CheckCircle size={16} weight="fill" color="#4ADE80" aria-hidden="true" />
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            ) : (
              <div className="enhance-card" style={{ gap: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: 11, fontWeight: 650, color: "var(--ink-secondary)", textTransform: "uppercase" }}>
                    {visionSummary ?? "Vision-LLM Art Director Loop (See → Critique → Execute → Self-Verify)"}
                  </span>
                  {!visionConfigured && (
                    <button type="button" className="btn btn-secondary btn-xs" onClick={() => setTab("setup")}>
                      Configure API Key / Ollama
                    </button>
                  )}
                </div>

                {visionCritique && (
                  <div className="agent-critique-box">
                    <strong>Art Director Critique:</strong> {visionCritique}
                  </div>
                )}

                {visionSteps.length > 0 ? (
                  visionSteps.map((st, idx) => (
                    <div key={`${st.command}-${idx}`} className="agent-step-row">
                      <div>
                        <strong>{idx + 1}. {st.label || st.command}</strong>
                        <div style={{ fontSize: 10.5, color: "var(--ink-secondary)" }}>
                          <code>{st.command}</code> · {JSON.stringify(st.arguments)}
                        </div>
                      </div>
                    </div>
                  ))
                ) : (
                  <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
                    Click <strong>See Canvas &amp; Plan</strong> to capture a Set-of-Mark annotated preview + compact scene graph and receive a tailored non-destructive plan.
                  </div>
                )}

                {verifyDiffB64 && (
                  <div className="agent-verify-card">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11.5 }}>
                      <strong>Before | After Visual Diff</strong>
                      <span>
                        {verifyPct !== null ? `${verifyPct.toFixed(1)}% pixels changed` : ""}
                        {verifyReport?.score ? ` · Critic Score ${verifyReport.score}/10` : ""}
                      </span>
                    </div>
                    <img
                      src={`data:image/png;base64,${verifyDiffB64}`}
                      alt="Side-by-side before and after visual verification diff"
                      style={{ width: "100%", maxHeight: 200, objectFit: "contain", borderRadius: 6, background: "#090b10" }}
                    />
                    {verifyReport?.feedback && (
                      <div style={{ fontSize: 12, color: verifyReport.satisfied ? "#86EFAC" : "#FDE68A" }}>
                        {verifyReport.feedback}
                      </div>
                    )}
                    {verifyReport && !verifyReport.satisfied && (verifyReport.refinementSteps?.length ?? 0) > 0 && (
                      <button
                        type="button"
                        className="btn btn-primary btn-xs"
                        disabled={running}
                        onClick={() =>
                          void executeVisionSteps(
                            verifyReport.refinementSteps ?? [],
                            `${prompt} (refinement)`,
                            false,
                            visionPlanOriginRef.current
                          )
                        }
                      >
                        Apply {verifyReport.refinementSteps?.length} Critic Refinement Step(s)
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {tab === "semantic" && (
          <div className="enhance-card" style={{ gap: 10 }}>
            <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
              Name any specific object in plain English — the Vision-LLM locates its exact bounding box, then Apple Vision neural matting cuts a razor-sharp non-destructive layer mask around <strong>only that object</strong>.
            </div>
            <input
              type="text"
              className="text-input"
              placeholder='e.g. "the red coffee mug on the left", "person in white shirt", "the sports car"'
              value={semQuery}
              onChange={(e) => setSemQuery(e.target.value)}
            />
            <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12 }}>
              <span>Edge Feather: {semFeather.toFixed(1)} px</span>
              <input
                type="range"
                min={0.5}
                max={20}
                step={0.5}
                value={semFeather}
                onChange={(e) => setSemFeather(Number(e.target.value))}
                style={{ flex: 1 }}
              />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={running || !hasDoc || !activeLayerId || !semQuery.trim()}
                onClick={() => void runSemanticMask()}
              >
                <Crosshair size={14} aria-hidden="true" /> {running ? "Locating & Masking…" : "Locate & Mask Object"}
              </button>
            </div>
            {semResult && <div className="agent-alert is-ok">{semResult}</div>}
          </div>
        )}

        {tab === "reference" && (
          <div className="enhance-card" style={{ gap: 10 }}>
            <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
              Pick any reference photograph or film still. The Vision-LLM compares your active canvas against the reference and reverse-engineers an <strong>editable non-destructive NeuralChroma filter &amp; 3D LUT recipe</strong>.
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <button type="button" className="btn btn-secondary" onClick={() => void pickReferencePhoto()}>
                Choose Reference Photo…
              </button>
              <span style={{ fontSize: 11.5, color: "var(--ink-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {refPath ? refPath.split("/").pop() : "No reference selected"}
              </span>
              <button
                type="button"
                className="btn btn-primary"
                style={{ marginLeft: "auto" }}
                disabled={running || !hasDoc || !activeLayerId || !refPath}
                onClick={() => void analyzeReferenceLook()}
              >
                <MagicWand size={14} aria-hidden="true" /> {running ? "Analyzing Look…" : "Reverse-Engineer Look"}
              </button>
            </div>
            {refAnalysis && (
              <div className="agent-critique-box">
                <strong>Colorist Breakdown:</strong> {refAnalysis}
              </div>
            )}
            {refSteps.length > 0 && (
              <>
                {refSteps.map((st, idx) => (
                  <div key={`${st.command}-${idx}`} className="agent-step-row">
                    <div>
                      <strong>{idx + 1}. {st.label || st.command}</strong>
                      <div style={{ fontSize: 10.5, color: "var(--ink-secondary)" }}>
                        <code>{st.command}</code>
                      </div>
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={running}
                  onClick={() =>
                    void executeVisionSteps(
                      refSteps,
                      "Apply reverse-engineered reference look",
                      false,
                      refPlanOriginRef.current
                    )
                  }
                >
                  <Play size={14} weight="fill" aria-hidden="true" /> Apply {refSteps.length} Non-Destructive Steps
                </button>
              </>
            )}
          </div>
        )}

        {tab === "autoname" && (
          <div className="enhance-card" style={{ gap: 10 }}>
            <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
              Visually inspects every layer on your canvas with Set-of-Mark bounding boxes and renames generic layers (<code>Layer 1</code>, <code>Pasted Layer</code>, <code>Background copy</code>) into clean studio names.
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, cursor: "pointer" }}>
              <input type="checkbox" checked={renameAll} onChange={(e) => setRenameAll(e.target.checked)} />
              Rename all layers (including layers that already have custom names)
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={running || !hasDoc}
                onClick={() => void runAutoName()}
              >
                <Tag size={14} aria-hidden="true" /> {running ? "Inspecting Layers…" : "Auto-Name Layers Now"}
              </button>
            </div>
            {renameLog.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                {renameLog.map((r, i) => (
                  <div key={`${r.layerId}-${i}`} className="agent-step-row">
                    <span>
                      <strong>{r.name}</strong>{" "}
                      <span style={{ color: "var(--ink-secondary)", fontSize: 11 }}>({r.reason ?? r.layerId})</span>
                    </span>
                    <CheckCircle size={15} weight="fill" color="#4ADE80" aria-hidden="true" />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === "setup" && (
          <div className="enhance-card" style={{ gap: 10 }}>
            <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
              Bring your own Multimodal Vision-LLM key (OpenAI, Claude, Gemini) or connect a 100% private local model via Ollama / LM Studio. Keys are stored locally with <code>0600</code> permissions and passed via stdin (never exposed in process lists).
            </div>
            <div className="segmented-control" role="radiogroup" aria-label="Vision-LLM Provider">
              {(["openai", "anthropic", "gemini", "ollama"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  className={provider === p ? "is-active" : ""}
                  onClick={() => {
                    setProvider(p);
                    setModel(PROVIDER_DEFAULTS[p].model);
                    setBaseUrl(PROVIDER_DEFAULTS[p].baseUrl);
                  }}
                >
                  {PROVIDER_DEFAULTS[p].label}
                </button>
              ))}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                <span>Model ID</span>
                <input className="text-input" value={model} onChange={(e) => setModel(e.target.value)} />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                <span>API Key {llmCfg?.hasApiKey ? `(saved: ${llmCfg.apiKeyHint})` : provider === "ollama" ? "(optional)" : ""}</span>
                <input
                  type="password"
                  className="text-input"
                  placeholder={llmCfg?.hasApiKey ? "Leave blank to keep existing key" : "Paste API key…"}
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                />
              </label>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 8 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                <span>Custom Endpoint URL (optional)</span>
                <input
                  className="text-input"
                  placeholder="Default official provider endpoint"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                <span>Temperature ({temperature.toFixed(2)})</span>
                <input
                  type="range"
                  min={0}
                  max={0.8}
                  step={0.05}
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                />
              </label>
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              {llmCfg?.hasApiKey && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={running}
                  onClick={() => void clearStoredLlmKey()}
                >
                  Remove Stored Key
                </button>
              )}
              <button type="button" className="btn btn-secondary" disabled={running} onClick={() => void testLlmSettings()}>
                Test Connection
              </button>
              <button type="button" className="btn btn-primary" disabled={running} onClick={() => void saveLlmSettings()}>
                Save Vision-LLM Config
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
        {tab === "copilot" && mode === "offline" && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || running || plannedSteps.length === 0}
            onClick={() => void runOfflinePlan()}
          >
            <Play size={14} weight="fill" aria-hidden="true" />{" "}
            {running ? "Executing Steps…" : `Run ${plannedSteps.length} Real Steps (⌘↵)`}
          </button>
        )}
        {tab === "copilot" && mode === "vision-llm" && (
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy || running || !hasDoc || !prompt.trim()}
              onClick={() => void runVisionArtDirectorPlan()}
            >
              <Eye size={14} aria-hidden="true" /> {running ? "Inspecting…" : "See Canvas & Plan (⌘↵)"}
            </button>
            {visionSteps.length > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || running || !hasDoc}
                onClick={() =>
                  void executeVisionSteps(
                    visionSteps,
                    prompt,
                    seeCanvas && selfVerify,
                    visionPlanOriginRef.current
                  )
                }
              >
                <Play size={14} weight="fill" aria-hidden="true" />{" "}
                {seeCanvas && selfVerify ? `Execute & Self-Verify (${visionSteps.length})` : `Execute ${visionSteps.length} Steps`}
              </button>
            )}
          </div>
        )}
      </div>
    </dialog>
  );
};
