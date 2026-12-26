import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStudioEditTarget } from "./StudioEditTarget";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  Code,
  DownloadSimple,
  Lightning,
  MagicWand,
  Play,
  Plus,
  ShieldCheck,
  Sparkle,
  Trash,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import {
  LayerNode,
  PluginKind,
  PluginParamSpec,
  PluginParamType,
  RecordedSkillStep,
  UserPluginSpec,
  pluginsDelete,
  pluginsExportFile,
  pluginsImportFile,
  pluginsList,
  pluginsSave,
} from "../protocol";
import { compilePixelKernel } from "../utils/safeKernel";
import {
  StudioCommitMeta,
  float32ToRgba8,
  processCreativeFxFloat32,
  processCustomKernelFloat32,
} from "../utils/studioPixelPipeline";

type FxId =
  | "anamorphic-flare"
  | "chromatic-aberration"
  | "vhs-glitch"
  | "pixel-dither"
  | "crt-scanlines"
  | "isometric-extrude"
  | "watercolor"
  | "blueprint"
  | "kaleidoscope"
  | "aerochrome";

const PRO_FX_LIST: Array<{ id: FxId; name: string; tag: string; defaultStrength: number }> = [
  { id: "anamorphic-flare", name: "Anamorphic Cinema Flare", tag: "Optics", defaultStrength: 0.72 },
  { id: "chromatic-aberration", name: "Chromatic Aberration", tag: "Optics", defaultStrength: 0.55 },
  { id: "vhs-glitch", name: "VHS / Analog Glitch", tag: "Retro", defaultStrength: 0.58 },
  { id: "pixel-dither", name: "Pixel-Art Bayer Dither", tag: "Retro", defaultStrength: 0.65 },
  { id: "crt-scanlines", name: "CRT Phosphor Tube", tag: "Retro", defaultStrength: 0.62 },
  { id: "isometric-extrude", name: "Isometric 3D Extrude", tag: "3D FX", defaultStrength: 0.55 },
  { id: "watercolor", name: "Watercolor Pigment Paper", tag: "Artistic", defaultStrength: 0.68 },
  { id: "blueprint", name: "Technical Blueprint", tag: "Schematic", defaultStrength: 0.85 },
  { id: "kaleidoscope", name: "Optical Prism Kaleido", tag: "Optics", defaultStrength: 0.6 },
  { id: "aerochrome", name: "Infrared Aerochrome", tag: "Film", defaultStrength: 0.82 },
];

const BAYER4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

function applyProFx(
  src: Uint8ClampedArray,
  w: number,
  h: number,
  fx: FxId,
  strength: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  const sample = (x: number, y: number, c: number) => {
    const cx = Math.max(0, Math.min(w - 1, x));
    const cy = Math.max(0, Math.min(h - 1, y));
    return src[(cy * w + cx) * 4 + c];
  };

  if (fx === "chromatic-aberration") {
    const shift = Math.max(1, Math.round(strength * Math.max(4, w * 0.018)));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const dx = (x - w * 0.5) / Math.max(1, w * 0.5);
        const s = Math.round(dx * shift);
        out[i] = sample(x + s, y, 0);
        out[i + 1] = src[i + 1];
        out[i + 2] = sample(x - s, y, 2);
        out[i + 3] = src[i + 3];
      }
    }
    return out;
  }

  if (fx === "anamorphic-flare") {
    out.set(src);
    // Horizontal streak accumulation from bright specular highlights
    const streakR = Math.max(12, Math.round(w * 0.22 * strength));
    for (let y = 0; y < h; y++) {
      let rowEnergy = 0;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const lum = (src[i] + src[i + 1] + src[i + 2]) / 765;
        if (lum > 0.78) rowEnergy += (lum - 0.78) * 1.6;
      }
      if (rowEnergy < 0.8) continue;
      const gain = Math.min(1.0, (rowEnergy / Math.max(1, streakR)) * strength * 1.45);
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        out[i] = Math.min(255, Math.round(out[i] + gain * 46));
        out[i + 1] = Math.min(255, Math.round(out[i + 1] + gain * 135));
        out[i + 2] = Math.min(255, Math.round(out[i + 2] + gain * 255));
      }
    }
    return out;
  }

  if (fx === "vhs-glitch") {
    const maxShift = Math.max(2, Math.round(strength * w * 0.04));
    for (let y = 0; y < h; y++) {
      const band = Math.sin(y * 0.14) * Math.sin(y * 0.037);
      const tear = band > 0.72 ? Math.round((band - 0.72) * maxShift * 4.5) : 0;
      const chroma = Math.max(1, Math.round(strength * 5));
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const scan = y % 3 === 0 ? 0.86 : 1.0;
        const grain = (((x * 1103515245 + y * 12345) >>> 16) & 31) - 16;
        out[i] = Math.max(0, Math.min(255, Math.round(sample(x + tear + chroma, y, 0) * scan + grain * strength)));
        out[i + 1] = Math.max(0, Math.min(255, Math.round(sample(x + tear, y, 1) * scan + grain * strength * 0.7)));
        out[i + 2] = Math.max(0, Math.min(255, Math.round(sample(x + tear - chroma, y, 2) * scan + grain * strength)));
        out[i + 3] = src[i + 3];
      }
    }
    return out;
  }

  if (fx === "pixel-dither") {
    const cell = Math.max(2, Math.round(2 + strength * 8));
    const levels = Math.max(3, Math.round(7 - strength * 4));
    for (let y = 0; y < h; y++) {
      const sy = Math.floor(y / cell) * cell;
      for (let x = 0; x < w; x++) {
        const sx = Math.floor(x / cell) * cell;
        const bayer = (BAYER4[(Math.floor(y / cell) & 3) * 4 + (Math.floor(x / cell) & 3)] / 16 - 0.5) * (255 / levels);
        const i = (y * w + x) * 4;
        const si = (sy * w + sx) * 4;
        for (let c = 0; c < 3; c++) {
          const v = Math.max(0, Math.min(255, src[si + c] + bayer));
          out[i + c] = Math.round((Math.round((v / 255) * (levels - 1)) / (levels - 1)) * 255);
        }
        out[i + 3] = src[si + 3];
      }
    }
    return out;
  }

  if (fx === "crt-scanlines") {
    for (let y = 0; y < h; y++) {
      const ny = (y / Math.max(1, h)) * 2 - 1;
      for (let x = 0; x < w; x++) {
        const nx = (x / Math.max(1, w)) * 2 - 1;
        const barrel = 1 + (nx * nx + ny * ny) * 0.14 * strength;
        const sx = Math.round(((nx * barrel) * 0.5 + 0.5) * w);
        const sy = Math.round(((ny * barrel) * 0.5 + 0.5) * h);
        const i = (y * w + x) * 4;
        if (sx < 0 || sx >= w || sy < 0 || sy >= h) {
          out[i] = 8; out[i + 1] = 10; out[i + 2] = 14; out[i + 3] = 255;
          continue;
        }
        const scan = y % 2 === 0 ? 1.0 - 0.38 * strength : 1.04;
        const vig = Math.max(0.25, 1.0 - (nx * nx + ny * ny) * 0.35 * strength);
        const triad = x % 3;
        out[i] = Math.min(255, Math.round(sample(sx, sy, 0) * scan * vig * (triad === 0 ? 1.12 : 0.94)));
        out[i + 1] = Math.min(255, Math.round(sample(sx, sy, 1) * scan * vig * (triad === 1 ? 1.12 : 0.94)));
        out[i + 2] = Math.min(255, Math.round(sample(sx, sy, 2) * scan * vig * (triad === 2 ? 1.12 : 0.94)));
        out[i + 3] = src[(sy * w + sx) * 4 + 3];
      }
    }
    return out;
  }

  if (fx === "isometric-extrude") {
    const depth = Math.max(4, Math.round(strength * Math.min(w, h) * 0.06));
    out.fill(0);
    // Cast dark stepped isometric shadow trail first, then stamp crisp top surface
    for (let d = depth; d >= 1; d--) {
      const shade = 0.25 + (1 - d / depth) * 0.35;
      for (let y = 0; y < h; y++) {
        const ty = y + d;
        if (ty >= h) continue;
        for (let x = 0; x < w; x++) {
          const tx = x + d;
          if (tx >= w) continue;
          const si = (y * w + x) * 4;
          if (src[si + 3] < 24) continue;
          const di = (ty * w + tx) * 4;
          out[di] = Math.round(src[si] * shade * 0.72);
          out[di + 1] = Math.round(src[si + 1] * shade * 0.8);
          out[di + 2] = Math.round(src[si + 2] * shade);
          out[di + 3] = 255;
        }
      }
    }
    for (let i = 0; i < src.length; i += 4) {
      if (src[i + 3] >= 24) {
        out[i] = src[i]; out[i + 1] = src[i + 1]; out[i + 2] = src[i + 2]; out[i + 3] = src[i + 3];
      }
    }
    return out;
  }

  if (fx === "watercolor") {
    const r = Math.max(1, Math.round(1 + strength * 3));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let ra = 0, ga = 0, ba = 0, cnt = 0;
        for (let ky = -r; ky <= r; ky += r) {
          for (let kx = -r; kx <= r; kx += r) {
            ra += sample(x + kx, y + ky, 0);
            ga += sample(x + kx, y + ky, 1);
            ba += sample(x + kx, y + ky, 2);
            cnt++;
          }
        }
        const paper = Math.sin(x * 0.35) * Math.cos(y * 0.35) * 9 * strength;
        const i = (y * w + x) * 4;
        const quant = 22;
        out[i] = Math.max(0, Math.min(255, Math.round(Math.round(ra / cnt / quant) * quant + paper)));
        out[i + 1] = Math.max(0, Math.min(255, Math.round(Math.round(ga / cnt / quant) * quant + paper)));
        out[i + 2] = Math.max(0, Math.min(255, Math.round(Math.round(ba / cnt / quant) * quant + paper)));
        out[i + 3] = src[i + 3];
      }
    }
    return out;
  }

  if (fx === "blueprint") {
    for (let y = 0; y < h; y++) {
      const gridY = y % 32 === 0 ? 18 : 0;
      for (let x = 0; x < w; x++) {
        const gridX = x % 32 === 0 ? 18 : 0;
        const lC = (sample(x, y, 0) + sample(x, y, 1) + sample(x, y, 2)) / 3;
        const lR = (sample(x + 1, y, 0) + sample(x + 1, y, 1) + sample(x + 1, y, 2)) / 3;
        const lD = (sample(x, y + 1, 0) + sample(x, y + 1, 1) + sample(x, y + 1, 2)) / 3;
        const edge = Math.min(255, Math.hypot(lR - lC, lD - lC) * (2.5 + strength * 4.5));
        const i = (y * w + x) * 4;
        out[i] = Math.min(255, Math.round(12 + edge * 0.88 + (gridX || gridY)));
        out[i + 1] = Math.min(255, Math.round(52 + edge * 0.82 + (gridX || gridY) * 1.2));
        out[i + 2] = Math.min(255, Math.round(122 + edge * 0.55 + (gridX || gridY) * 1.4));
        out[i + 3] = src[i + 3];
      }
    }
    return out;
  }

  if (fx === "kaleidoscope") {
    const segs = Math.max(4, Math.round(4 + strength * 10));
    const slice = (Math.PI * 2) / segs;
    const cx = w * 0.5;
    const cy = h * 0.5;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const rad = Math.hypot(dx, dy);
        let a = Math.atan2(dy, dx);
        if (a < 0) a += Math.PI * 2;
        let local = a % slice;
        if (local > slice * 0.5) local = slice - local;
        const sx = Math.round(cx + Math.cos(local) * rad);
        const sy = Math.round(cy + Math.sin(local) * rad);
        const i = (y * w + x) * 4;
        out[i] = sample(sx, sy, 0);
        out[i + 1] = sample(sx, sy, 1);
        out[i + 2] = sample(sx, sy, 2);
        out[i + 3] = src[i + 3];
      }
    }
    return out;
  }

  // Infrared Aerochrome Film (foliage/greens shift into luminous magenta-crimson; skies turn deep cobalt)
  for (let i = 0; i < src.length; i += 4) {
    const r = src[i];
    const g = src[i + 1];
    const b = src[i + 2];
    const nr = Math.min(255, Math.round(g * 1.18 + r * 0.2));
    const ng = Math.min(255, Math.round(r * 0.65 + b * 0.2));
    const nb = Math.min(255, Math.round(b * 0.92 + g * 0.25));
    out[i] = Math.round(r * (1 - strength) + nr * strength);
    out[i + 1] = Math.round(g * (1 - strength) + ng * strength);
    out[i + 2] = Math.round(b * (1 - strength) + nb * strength);
    out[i + 3] = src[i + 3];
  }
  return out;
}

const SDK_TEMPLATES: UserPluginSpec[] = [
  {
    id: "cinema-colorist-v2",
    name: "Cinema Colorist (SDK 2.0)",
    description: "Multi-parameter film colorist with highlight roll-off, shadow tint, and optical vignette.",
    author: "NeuralChroma SDK",
    sdkVersion: 2,
    kind: "pixel-kernel",
    version: "2.0.0",
    category: "Color Grading",
    permissions: ["pixel:read", "pixel:write"],
    paramLabel: "Warmth",
    paramMin: -1,
    paramMax: 1,
    paramDefault: 0.35,
    params: [
      { id: "warmth", label: "Warmth", paramType: "slider", min: -1, max: 1, step: 0.05, defaultValue: 0.35 },
      { id: "contrast", label: "Contrast", paramType: "slider", min: 0.5, max: 1.8, step: 0.05, defaultValue: 1.15 },
      { id: "vignette", label: "Vignette", paramType: "slider", min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
      { id: "shadowTint", label: "Shadow Tint", paramType: "color", defaultValue: "#122645" },
      { id: "preserveHighlights", label: "Roll-Off Highlights", paramType: "toggle", defaultValue: true },
    ],
    kernelJs: `// NeuralChroma Plugin SDK 2.0 (CSP-Safe AST Kernel)
// Inputs: r,g,b,a (0..255), u,v (0..1), p (primary), params.<id> (+ _r/_g/_b for color)
const dx = u - 0.5;
const dy = v - 0.5;
const vig = 1 - Math.min(0.85, (dx * dx + dy * dy) * 2.4 * params.vignette);
const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
const shad = Math.max(0, 1 - lum * 2.2) * 0.38;
let rr = ((r - 128) * params.contrast + 128) * (1 + params.warmth * 0.18) + params.shadowTint_r * shad;
let gg = ((g - 128) * params.contrast + 128) + params.shadowTint_g * shad * 0.6;
let bb = ((b - 128) * params.contrast + 128) * (1 - params.warmth * 0.18) + params.shadowTint_b * shad;
const hi = params.preserveHighlights ? 245 : 255;
return [
  clamp(rr * vig, 0, hi),
  clamp(gg * vig, 0, hi),
  clamp(bb * vig, 0, hi),
  a
];`,
    steps: [],
  },
  {
    id: "duotone-poster-v2",
    name: "Duotone Print Lab",
    description: "Editorial two-ink duotone mapper with custom dark/light inks and gamma control.",
    author: "NeuralChroma SDK",
    sdkVersion: 2,
    kind: "pixel-kernel",
    version: "2.0.0",
    category: "Stylize",
    permissions: ["pixel:read", "pixel:write"],
    paramLabel: "Mix",
    paramMin: 0,
    paramMax: 1,
    paramDefault: 0.9,
    params: [
      { id: "darkInk", label: "Shadow Ink", paramType: "color", defaultValue: "#1a103c" },
      { id: "lightInk", label: "Highlight Ink", paramType: "color", defaultValue: "#ff8c42" },
      { id: "gamma", label: "Midtone Gamma", paramType: "slider", min: 0.4, max: 2.2, step: 0.05, defaultValue: 1.0 },
      { id: "mixAmt", label: "Blend Mix", paramType: "slider", min: 0, max: 1, step: 0.05, defaultValue: 0.92 },
    ],
    kernelJs: `// Two-ink Duotone Mapper (SDK 2.0)
const lum = clamp01((0.299 * r + 0.587 * g + 0.114 * b) / 255);
const t = Math.pow(lum, 1 / Math.max(0.2, params.gamma));
const dr = mix(params.darkInk_r, params.lightInk_r, t);
const dg = mix(params.darkInk_g, params.lightInk_g, t);
const db = mix(params.darkInk_b, params.lightInk_b, t);
return [
  mix(r, dr, params.mixAmt),
  mix(g, dg, params.mixAmt),
  mix(b, db, params.mixAmt),
  a
];`,
    steps: [],
  },
  {
    id: "editorial-glow-pipeline",
    name: "Editorial Glow Pipeline",
    description: "Non-destructive Protocol v1 pipeline: crisp micro-sharpening + warm exposure + vignette.",
    author: "NeuralChroma SDK",
    sdkVersion: 2,
    kind: "action-pipeline",
    version: "2.0.0",
    category: "Automation",
    permissions: ["document:filter", "layer:write"],
    paramLabel: "Exposure EV",
    paramMin: -2,
    paramMax: 2,
    paramDefault: 0.25,
    params: [
      { id: "exposure", label: "Exposure (EV)", paramType: "slider", min: -2, max: 2, step: 0.05, defaultValue: 0.25 },
      { id: "sharpenScale", label: "Sharpen Amount", paramType: "slider", min: 0, max: 2, step: 0.05, defaultValue: 0.65 },
      { id: "vignetteRadius", label: "Vignette Softness", paramType: "slider", min: 0.2, max: 1.2, step: 0.05, defaultValue: 0.8 },
    ],
    kernelJs: "",
    steps: [
      {
        command: "filter.commitLive",
        label: "Micro Sharpen (Unsharp Mask)",
        arguments: {
          layerId: "$activeLayer",
          operation: "gegl:unsharp-mask",
          name: "Plugin: Micro Sharpen",
          properties: { stdDev: 1.6, scale: "{{sharpenScale}}", threshold: 0.0 },
        },
      },
      {
        command: "filter.commitLive",
        label: "Editorial Exposure Lift",
        arguments: {
          layerId: "$activeLayer",
          operation: "gegl:exposure",
          name: "Plugin: Exposure Lift",
          properties: { exposure: "{{exposure}}", blackLevel: 0.0 },
        },
      },
      {
        command: "filter.commitLive",
        label: "Optical Vignette",
        arguments: {
          layerId: "$activeLayer",
          operation: "gegl:vignette",
          name: "Plugin: Vignette",
          properties: { radius: "{{vignetteRadius}}", softness: 0.75, proportion: 0.5 },
        },
      },
    ],
  },
];

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16) || 0,
      parseInt(clean[1] + clean[1], 16) || 0,
      parseInt(clean[2] + clean[2], 16) || 0,
    ];
  }
  if (clean.length >= 6) {
    return [
      parseInt(clean.slice(0, 2), 16) || 0,
      parseInt(clean.slice(2, 4), 16) || 0,
      parseInt(clean.slice(4, 6), 16) || 0,
    ];
  }
  return [128, 128, 128];
}

function buildInitialParamValues(params: PluginParamSpec[], legacyDefault: number): Record<string, number | boolean | string> {
  const vals: Record<string, number | boolean | string> = {};
  for (const p of params) {
    if (p.defaultValue !== undefined && p.defaultValue !== null) {
      vals[p.id] = p.defaultValue;
    } else if (p.paramType === "toggle") {
      vals[p.id] = false;
    } else if (p.paramType === "color") {
      vals[p.id] = "#3b82f6";
    } else if (p.paramType === "select") {
      vals[p.id] = p.options?.[0] ?? "";
    } else {
      vals[p.id] = p.min ?? legacyDefault;
    }
  }
  return vals;
}

function resolveTemplateValue(val: unknown, paramValues: Record<string, number | boolean | string>): unknown {
  if (typeof val === "string") {
    const exactMatch = val.match(/^\{\{([A-Za-z0-9_]+)\}\}$/);
    if (exactMatch && Object.prototype.hasOwnProperty.call(paramValues, exactMatch[1])) {
      return paramValues[exactMatch[1]];
    }
    return val.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (_, key: string) =>
      Object.prototype.hasOwnProperty.call(paramValues, key) ? String(paramValues[key]) : `{{${key}}}`
    );
  }
  if (Array.isArray(val)) {
    return val.map((item) => resolveTemplateValue(item, paramValues));
  }
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = resolveTemplateValue(v, paramValues);
    }
    return out;
  }
  return val;
}

interface CreativeFxPluginDialogProps {
  open: boolean;
  workerSession: string;
  documentId: string | null;
  documentRevision?: number;
  incarnation: number | null;
  layer: LayerNode | null;
  targetComponent?: "layer" | "mask";
  busy: boolean;
  onClose: () => void;
  onRecover?: () => void;
  onCommit: (
    rgba: Uint8Array | Float32Array,
    w: number,
    h: number,
    asNewLayerName?: string,
    meta?: StudioCommitMeta
  ) => Promise<void>;
  onRunPipelineSteps?: (
    name: string,
    steps: RecordedSkillStep[],
    permissions: string[],
    pluginId: string | null,
    paramValues?: Record<string, unknown>
  ) => Promise<void>;
}

export const CreativeFxPluginDialog: React.FC<CreativeFxPluginDialogProps> = ({
  open,
  workerSession,
  documentId,
  documentRevision,
  incarnation,
  layer,
  targetComponent = "layer",
  busy,
  onClose,
  onRecover,
  onCommit,
  onRunPipelineSteps,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [tab, setTab] = useState<"fx" | "plugins">("fx");
  const [activeFx, setActiveFx] = useState<FxId>("anamorphic-flare");
  const [strength, setStrength] = useState(0.72);

  // Modern Plugin SDK 2.0 state
  const [plugins, setPlugins] = useState<UserPluginSpec[]>([]);
  const [pack, showPack] = useState<{items:UserPluginSpec[];mode:"install"|"export"}|null>(null);
  const [chosen, choose] = useState<string[]>([]);
  const [packing, setPacking] = useState(false);
  const [installedPluginId, setInstalledPluginId] = useState<string | null>(null);
  const [pluginName, setPluginName] = useState(SDK_TEMPLATES[0].name);
  const [pluginDesc, setPluginDesc] = useState(SDK_TEMPLATES[0].description);
  const [pluginAuthor, setPluginAuthor] = useState("Local Studio");
  const [pluginVersion, setPluginVersion] = useState("2.0.0");
  const [pluginCategory, setPluginCategory] = useState("Color Grading");
  const [pluginKind, setPluginKind] = useState<PluginKind>("pixel-kernel");
  const pipelineMode = tab === "plugins" && pluginKind === "action-pipeline";
  const target = useStudioEditTarget(
    open, workerSession, documentId, incarnation, layer?.id, pipelineMode ? "layer" : targetComponent, 500, busy, documentRevision
  );
  const { source: src } = target;

  const [pluginPermissions, setPluginPermissions] = useState<string[]>(
    SDK_TEMPLATES[0].permissions ?? ["pixel:read", "pixel:write"]
  );
  const [pluginParam, setPluginParam] = useState(0.35);
  const [pluginParams, setPluginParams] = useState<PluginParamSpec[]>(SDK_TEMPLATES[0].params ?? []);
  const [paramValues, setParamValues] = useState<Record<string, number | boolean | string>>(() =>
    buildInitialParamValues(SDK_TEMPLATES[0].params ?? [], 0.35)
  );
  const [pluginKernel, setPluginKernel] = useState(SDK_TEMPLATES[0].kernelJs);
  const [pipelineJson, setPipelineJson] = useState(JSON.stringify(SDK_TEMPLATES[2].steps ?? [], null, 2));
  const [pluginErr, setPluginErr] = useState<string | null>(null);
  const [pluginNotice, setPluginNotice] = useState<string | null>(null);

  // Quick param builder state
  const [addingParam, setAddingParam] = useState(false);
  const [newParamId, setNewParamId] = useState("amount");
  const [newParamLabel, setNewParamLabel] = useState("Amount");
  const [newParamType, setNewParamType] = useState<PluginParamType>("slider");

  const loadPluginIntoEditor = (pl: UserPluginSpec, installedId: string | null) => {
    setInstalledPluginId(installedId);
    const kind: PluginKind = (pl.kind as PluginKind) || (pl.steps && pl.steps.length > 0 && !pl.kernelJs ? "action-pipeline" : "pixel-kernel");
    const params = pl.params ?? [];
    setPluginName(pl.name);
    setPluginDesc(pl.description || "");
    setPluginAuthor(pl.author || "Local Studio");
    setPluginVersion(pl.version || "1.0.0");
    setPluginCategory(pl.category || "Effects");
    setPluginKind(kind);
    setPluginPermissions(
      pl.permissions && pl.permissions.length > 0
        ? [...pl.permissions]
        : kind === "pixel-kernel"
          ? ["pixel:read", "pixel:write"]
          : ["document:filter", "layer:write"]
    );
    setPluginParam(pl.paramDefault ?? 0.5);
    setPluginParams(params);
    setParamValues(buildInitialParamValues(params, pl.paramDefault ?? 0.5));
    if (pl.kernelJs) setPluginKernel(pl.kernelJs);
    if (pl.steps && pl.steps.length > 0) setPipelineJson(JSON.stringify(pl.steps, null, 2));
    setPluginErr(null);
    setPluginNotice(null);
  };

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!open || !dlg) return;
    if (!dlg.open) dlg.showModal();
    void pluginsList().then(setPlugins).catch(() => {});
    return () => { if (dlg.open) dlg.close(); };
  }, [open]);

  // Flatten typed params into numeric dictionary for safeKernel AST
  const numericKernelParams = useMemo(() => {
    const map: Record<string, number> = {};
    for (const spec of pluginParams) {
      const raw = paramValues[spec.id] ?? spec.defaultValue;
      if (spec.paramType === "toggle") {
        map[spec.id] = raw ? 1 : 0;
      } else if (spec.paramType === "color") {
        const [cr, cg, cb] = hexToRgbTuple(typeof raw === "string" ? raw : "#3b82f6");
        map[`${spec.id}_r`] = cr;
        map[`${spec.id}_g`] = cg;
        map[`${spec.id}_b`] = cb;
        map[`${spec.id}_luma`] = 0.299 * cr + 0.587 * cg + 0.114 * cb;
        map[spec.id] = map[`${spec.id}_luma`] / 255;
      } else if (spec.paramType === "select") {
        const idx = spec.options ? Math.max(0, spec.options.indexOf(String(raw))) : 0;
        map[spec.id] = idx;
      } else {
        const n = Number(raw);
        map[spec.id] = Number.isFinite(n) ? n : 0;
      }
    }
    return map;
  }, [pluginParams, paramValues]);

  const primarySliderValue = useMemo(() => {
    const firstSlider = pluginParams.find((p) => p.paramType === "slider");
    if (firstSlider) {
      const v = Number(paramValues[firstSlider.id] ?? firstSlider.defaultValue);
      return Number.isFinite(v) ? v : pluginParam;
    }
    return pluginParam;
  }, [pluginParams, paramValues, pluginParam]);

  const runCustomKernel = (rgba: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray | null => {
    try {
      const compiled = compilePixelKernel(pluginKernel);
      const out = new Uint8ClampedArray(rgba.length);
      const invW = 1 / Math.max(1, w - 1);
      const invH = 1 / Math.max(1, h - 1);
      for (let y = 0; y < h; y++) {
        const v = y * invH;
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const res = compiled.evalPixel({
            r: rgba[i],
            g: rgba[i + 1],
            b: rgba[i + 2],
            a: rgba[i + 3],
            u: x * invW,
            v,
            p: primarySliderValue,
            params: numericKernelParams,
          });
          out[i] = Math.max(0, Math.min(255, Math.round(res[0])));
          out[i + 1] = Math.max(0, Math.min(255, Math.round(res[1])));
          out[i + 2] = Math.max(0, Math.min(255, Math.round(res[2])));
          out[i + 3] = Math.max(0, Math.min(255, Math.round(res[3])));
        }
      }
      setPluginErr(null);
      return out;
    } catch (err) {
      setPluginErr(String(err));
      return null;
    }
  };

  React.useLayoutEffect(() => {
    if (!open || !src || !canvasRef.current) return;
    const c = canvasRef.current;
    c.width = src.pw;
    c.height = src.ph;
    const ctx = c.getContext("2d")!;
    if (tab === "plugins" && pluginKind === "action-pipeline") {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(src.previewRgba), src.pw, src.ph), 0, 0);
      return;
    }
    let out: Uint8ClampedArray | null;
    if (src.previewRgbaF32) {
      try {
        const pixels = tab === "fx"
          ? processCreativeFxFloat32(src.previewRgbaF32, src.pw, src.ph, activeFx, strength)
          : processCustomKernelFloat32(src.previewRgbaF32, src.pw, src.ph,
              compilePixelKernel(pluginKernel), primarySliderValue, numericKernelParams);
        out = float32ToRgba8(pixels);
        setPluginErr(null);
      } catch (err) {
        setPluginErr(String(err));
        return;
      }
    } else {
      out = tab === "fx" ? applyProFx(src.previewRgba, src.pw, src.ph, activeFx, strength)
        : runCustomKernel(src.previewRgba, src.pw, src.ph);
    }
    if (out) {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(out), src.pw, src.ph), 0, 0);
    }
  }, [open, src, tab, activeFx, strength, pluginKind, pluginKernel, primarySliderValue, numericKernelParams]);

  if (!open) return null;

  const parsePipelineSteps = (): RecordedSkillStep[] | null => {
    try {
      const parsed = JSON.parse(pipelineJson);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        setPluginErr("Action Pipeline JSON must be a non-empty array of Protocol v1 steps.");
        return null;
      }
      for (const s of parsed) {
        if (!s || typeof s.command !== "string" || !s.command.trim()) {
          setPluginErr("Each pipeline step must include a valid 'command' string.");
          return null;
        }
      }
      setPluginErr(null);
      return parsed as RecordedSkillStep[];
    } catch (err) {
      setPluginErr(`Invalid pipeline JSON: ${String(err)}`);
      return null;
    }
  };

  const buildCurrentPluginSpec = (): UserPluginSpec | null => {
    const id = pluginName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || `plugin-${Date.now()}`;
    let steps: RecordedSkillStep[] = [];
    if (pluginKind === "action-pipeline") {
      const parsed = parsePipelineSteps();
      if (!parsed) return null;
      steps = parsed;
    }
    const firstSlider = pluginParams.find((p) => p.paramType === "slider");
    return {
      id,
      name: pluginName.trim() || "Custom Plugin",
      description: pluginDesc.trim() || "NeuralChroma Modern Sandboxed Plugin (SDK 2.0)",
      author: pluginAuthor.trim() || "Local Studio",
      sdkVersion: 2,
      kind: pluginKind,
      version: pluginVersion.trim() || "2.0.0",
      category: pluginCategory.trim() || "Effects",
      permissions:
        pluginKind === "pixel-kernel"
          ? ["pixel:read", "pixel:write"]
          : pluginPermissions.filter((p) => p !== "pixel:read" && p !== "pixel:write"),
      params: pluginParams,
      paramLabel: firstSlider?.label ?? "Intensity",
      paramMin: firstSlider?.min ?? 0,
      paramMax: firstSlider?.max ?? 1,
      paramDefault: primarySliderValue,
      kernelJs: pluginKind === "pixel-kernel" ? pluginKernel : "",
      steps,
    };
  };

  const handleSavePlugin = async () => {
    const spec = buildCurrentPluginSpec();
    if (!spec) return;
    try {
      const updated = await pluginsSave(spec);
      setInstalledPluginId(spec.id);
      setPlugins(updated);
      setPluginErr(null);
      setPluginNotice(`Saved "${spec.name}" (.ncplugin.json)`);
    } catch (err) {
      setPluginErr(String(err));
    }
  };

  const reviewPack = async (mode:"install"|"export") => {
    setPacking(true); setPluginErr(null); setPluginNotice(null);
    try {
      let items = plugins;
      if (mode === "install") {
        const path=await openDialog({title:"Review a local plug-in pack",filters:[{name:"NeuralChroma pack",extensions:["json"]}]});
        if(!path)return;
        items=await invoke<UserPluginSpec[]>("review_plugin_pack",{path});
      }
      showPack({items,mode});choose([]);
    } catch(err) { setPluginErr(String(err)); }
    finally { setPacking(false); }
  };

  const finishPack = async () => {
    if(!pack || packing || !chosen.length)return;
    setPacking(true); setPluginErr(null);
    try {
      const items=pack.items.filter(p=>chosen.includes(p.id));
      if(pack.mode==="install"){
        const list=await invoke<UserPluginSpec[]>("install_plugin_pack",{plugins:items});
        setPlugins(list);
        setPluginNotice("Installed "+items.length+" plug-ins. Choose one below to use it.");
      }else{
        const destPath=await saveDialog({title:"Export a local pack",defaultPath:"Studio.ncpack.json",filters:[{name:"NeuralChroma pack",extensions:["json"]}]});
        if(!destPath)return;
        await invoke("export_plugin_pack",{destPath,plugins:items});
        setPluginNotice("Exported "+items.length+" plug-ins to "+destPath);
      }
      showPack(null);
    }catch(err){ setPluginErr(String(err)); }
    finally{ setPacking(false); }
  };

  const handleImportPluginFile = async () => {
    try {
      const picked = await openDialog({
        title: "Install NeuralChroma Plugin (.ncplugin.json)",
        multiple: false,
        filters: [{ name: "NeuralChroma Plugin", extensions: ["json", "ncplugin"] }],
      });
      if (!picked || typeof picked !== "string") return;
      const updated = await pluginsImportFile(picked);
      setPlugins(updated);
      setPluginErr(null);
      setPluginNotice(`Installed plugin from ${picked.split(/[\\/]/).pop()}`);
    } catch (err) {
      setPluginErr(String(err));
    }
  };

  const handleExportPluginFile = async () => {
    const spec = buildCurrentPluginSpec();
    if (!spec) return;
    try {
      const dest = await saveDialog({
        title: "Export NeuralChroma Plugin (.ncplugin.json)",
        defaultPath: `${spec.id}.ncplugin.json`,
        filters: [{ name: "NeuralChroma Plugin", extensions: ["json"] }],
      });
      if (!dest) return;
      await pluginsExportFile(dest, spec);
      setPluginErr(null);
      setPluginNotice(`Exported "${spec.name}" to ${dest.split(/[\\/]/).pop()}`);
    } catch (err) {
      setPluginErr(String(err));
    }
  };

  const handleAddParam = () => {
    const cleanId = newParamId.trim().replace(/[^A-Za-z0-9_]/g, "");
    if (!cleanId || pluginParams.some((p) => p.id === cleanId)) {
      setPluginErr("Parameter ID must be unique alphanumeric/underscore.");
      return;
    }
    const spec: PluginParamSpec =
      newParamType === "toggle"
        ? { id: cleanId, label: newParamLabel.trim() || cleanId, paramType: "toggle", defaultValue: true }
        : newParamType === "color"
          ? { id: cleanId, label: newParamLabel.trim() || cleanId, paramType: "color", defaultValue: "#3b82f6" }
          : newParamType === "select"
            ? { id: cleanId, label: newParamLabel.trim() || cleanId, paramType: "select", defaultValue: "Soft", options: ["Soft", "Medium", "Strong"] }
            : { id: cleanId, label: newParamLabel.trim() || cleanId, paramType: "slider", min: 0, max: 1, step: 0.05, defaultValue: 0.5 };
    setPluginParams((prev) => [...prev, spec]);
    setParamValues((prev) => ({ ...prev, [cleanId]: spec.defaultValue }));
    setAddingParam(false);
    setNewParamId("param" + (pluginParams.length + 1));
    setNewParamLabel("Param " + (pluginParams.length + 1));
    setPluginErr(null);
  };

  const handleRunPipeline = async (close: () => void) => {
    const steps = parsePipelineSteps();
    if (!steps || !onRunPipelineSteps) return;
    const boundSteps: RecordedSkillStep[] = steps.map((st) => ({
      ...st,
      arguments: (resolveTemplateValue(st.arguments ?? {}, paramValues) as Record<string, unknown>) ?? {},
    }));
    const activePerms = pluginPermissions.filter((p) => p !== "pixel:read" && p !== "pixel:write");
    await onRunPipelineSteps(
      pluginName.trim() || "Plugin Pipeline",
      boundSteps,
      activePerms,
      installedPluginId,
      paramValues
    );
    close();
  };

  const handleCommit = (asNewLayer: boolean) => target.commit(async (close) => {
    if (!src || target.disabled || (asNewLayer ? src.component !== "layer" : src.component !== targetComponent)) return;
    const commitMeta: StudioCommitMeta = {
      expectedSession: src.session,
      baseRevision: src.revision,
      component: src.component,
    };
    const label =
      tab === "fx"
        ? PRO_FX_LIST.find((f) => f.id === activeFx)?.name ?? "Creative FX"
        : `Plugin: ${pluginName}`;
    if (src.rgbaF32) {
      let outF32: Float32Array | null = null;
      if (tab === "fx") {
        outF32 = processCreativeFxFloat32(src.rgbaF32, src.w, src.h, activeFx, strength);
      } else {
        try {
          const compiled = compilePixelKernel(pluginKernel);
          outF32 = processCustomKernelFloat32(
            src.rgbaF32,
            src.w,
            src.h,
            compiled,
            primarySliderValue,
            numericKernelParams
          );
          setPluginErr(null);
        } catch (err) {
          setPluginErr(String(err));
          return;
        }
      }
      await onCommit(outF32, src.w, src.h, asNewLayer ? label : undefined, commitMeta);
      close();
      return;
    }
    const out = tab === "fx" ? applyProFx(src.rgba8, src.w, src.h, activeFx, strength) : runCustomKernel(src.rgba8, src.w, src.h);
    if (!out) return;
    await onCommit(new Uint8Array(out.buffer), src.w, src.h, asNewLayer ? label : undefined, commitMeta);
    close();
  }, onClose);

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 980, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="creative-fx-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!target.committing || onRecover) onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="creative-fx-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <MagicWand size={17} weight="duotone" color="#c084fc" aria-hidden="true" />
          Pro Creative FX &amp; Modern Plugin SDK 2.0
          {target.editingMask && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 650,
                padding: "2px 7px",
                borderRadius: 999,
                background: "rgba(245, 158, 11, 0.16)",
                border: "1px solid rgba(245, 158, 11, 0.45)",
                color: "#fbbf24",
              }}
            >
              Editing Mask
            </span>
          )}
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Pro Creative FX & Plugin SDK" disabled={target.committing && !onRecover} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "grid", gridTemplateColumns: "1fr 390px", gap: 14, alignItems: "start" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ borderRadius: 10, overflow: "hidden", border: "1px solid var(--border-strong)", background: "#090c12", position: "relative" }}>
            <canvas ref={canvasRef} style={{ width: "100%", height: "auto", display: src ? "block" : "none" }} />
            {tab === "plugins" && (
              <div
                style={{
                  position: "absolute",
                  top: 8,
                  left: 8,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "3px 8px",
                  borderRadius: 999,
                  background: "rgba(9, 12, 18, 0.82)",
                  border: "1px solid rgba(52, 211, 153, 0.35)",
                  fontSize: 10.5,
                  color: "#6ee7b7",
                }}
              >
                <ShieldCheck size={12} weight="fill" aria-hidden="true" />
                {pluginKind === "pixel-kernel"
                  ? "Sandboxed Pure-Math AST · Zero eval · Zero native DLLs"
                  : "Sandboxed Protocol v1 Pipeline · Undoable & Non-Destructive"}
              </div>
            )}
          </div>
          {pluginErr && (
            <div style={{ padding: "7px 10px", borderRadius: 8, background: "rgba(239,68,68,0.14)", color: "#fca5a5", fontSize: 11.5 }}>
              {pluginErr}
            </div>
          )}
          {pluginNotice && (
            <div style={{ padding: "7px 10px", borderRadius: 8, background: "rgba(16,185,129,0.14)", color: "#6ee7b7", fontSize: 11.5 }}>
              {pluginNotice}
            </div>
          )}
        </div>

        <div className="enhance-card" style={{ gap: 9, maxHeight: "72vh", overflowY: "auto" }}>
          <div className="segmented-control" style={{ width: "100%", display: "grid", gridTemplateColumns: "1fr 1fr" }}>
            <button type="button" disabled={target.committing} className={tab === "fx" ? "is-active" : ""} style={{ justifyContent: "center" }} onClick={() => setTab("fx")}>
              <MagicWand size={12} aria-hidden="true" /> 10 Pro FX
            </button>
            <button type="button" disabled={target.committing} className={tab === "plugins" ? "is-active" : ""} style={{ justifyContent: "center" }} onClick={() => setTab("plugins")}>
              <Code size={12} aria-hidden="true" /> Plugin SDK 2.0 ({plugins.length})
            </button>
          </div>

          {tab === "fx" ? (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5, maxHeight: 260, overflowY: "auto" }}>
                {PRO_FX_LIST.map((fx) => (
                  <button
                    disabled={target.committing}
                    key={fx.id}
                    type="button"
                    className={activeFx === fx.id ? "btn-primary" : "btn-ghost"}
                    style={{ fontSize: 10.8, padding: "5px 7px", justifyContent: "flex-start" }}
                    onClick={() => {
                      setActiveFx(fx.id);
                      setStrength(fx.defaultStrength);
                    }}
                  >
                    {fx.name}
                  </button>
                ))}
              </div>
              <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Effect Intensity</span>
                  <strong>{Math.round(strength * 100)}%</strong>
                </div>
                <input type="range" min={0.05} max={1} step={0.02} value={strength} onChange={(e) => setStrength(Number(e.target.value))} />
              </label>
            </>
          ) : (
            <>
              <div style={{ display: "flex", gap: 5 }}>
                <button type="button" className="btn-ghost" style={{ flex: 1, fontSize: 11, justifyContent: "center" }} onClick={() => void handleImportPluginFile()}>
                  <UploadSimple size={12} aria-hidden="true" /> Install .ncplugin.json
                </button>
                <button type="button" className="btn-ghost" style={{ flex: 1, fontSize: 11, justifyContent: "center" }} onClick={() => void handleExportPluginFile()}>
                  <DownloadSimple size={12} aria-hidden="true" /> Export .ncplugin.json
                </button>
              </div>

              <div style={{display:"flex", gap:6}}>
                <button type="button" className="btn-ghost" disabled={packing} onClick={()=>void reviewPack("install")}>Review pack…</button>
                <button type="button" className="btn-ghost" disabled={packing||!plugins.length} onClick={()=>void reviewPack("export")}>Create pack…</button>
              </div>
              {pack&&<fieldset disabled={packing} style={{border:"1px solid var(--border-subtle)",minWidth:0}}>
                <legend>{pack.mode==="install"?"Choose plug-ins to install":"Choose plug-ins to share"}</legend>
                <div style={{maxHeight:240,overflow:"auto"}}>
                  {pack.items.map(p=>{
                    const exists=pack.mode==="install"&&plugins.some(q=>q.id.toLowerCase()===p.id.toLowerCase());
                    return <label key={p.id} style={{display:"block",padding:"6px 0",overflowWrap:"anywhere"}}>
                      <input type="checkbox" checked={chosen.includes(p.id)} disabled={exists||(chosen.length>=64&&!chosen.includes(p.id))}
                        onChange={e=>choose(e.target.checked?[...chosen,p.id]:chosen.filter(id=>id!==p.id))}/>
                      {p.name} · {p.version}{exists?" · Already installed":""}
                      <div className="meta-dim">{p.author} · {p.kind} · {(p.permissions??[]).join(", ")}</div>
                    </label>
                  })}
                </div>
                <button type="button" className="btn btn-primary" disabled={!chosen.length} onClick={()=>void finishPack()}>
                  {pack.mode==="install"?"Install selected":"Export selected"} ({chosen.length})</button>
                <button type="button" className="btn-ghost" onClick={()=>showPack(null)}>Cancel</button>
              </fieldset>}

              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 10.5, color: "var(--text-muted)", fontWeight: 600 }}>SDK 2.0 STARTER TEMPLATES</span>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                  {SDK_TEMPLATES.map((tpl) => (
                    <button
                      disabled={target.committing}
                      key={tpl.id}
                      type="button"
                      className="btn-ghost"
                      style={{ fontSize: 10.5, minHeight: 24, padding: "0 7px" }}
                      onClick={() => loadPluginIntoEditor(tpl, null)}
                    >
                      {tpl.kind === "action-pipeline" ? <Lightning size={11} aria-hidden="true" /> : <Sparkle size={11} aria-hidden="true" />}
                      {tpl.name.replace(" (SDK 2.0)", "")}
                    </button>
                  ))}
                </div>
              </div>

              {plugins.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span style={{ fontSize: 10.5, color: "var(--text-muted)", fontWeight: 600 }}>INSTALLED PLUGINS</span>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                    {plugins.map((pl) => (
                      <div key={pl.id} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                        <button
                          type="button"
                          className="btn-ghost"
                          style={{ fontSize: 10.5, minHeight: 24, padding: "0 7px" }}
                          disabled={target.committing}
                          onClick={() => loadPluginIntoEditor(pl, pl.id)}
                        >
                          {pl.name}
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={target.committing}
                          aria-label={`Delete plugin ${pl.name}`}
                          onClick={() =>
                            void pluginsDelete(pl.id).then((updated) => {
                              setPlugins(updated);
                              if (installedPluginId === pl.id) {
                                loadPluginIntoEditor(SDK_TEMPLATES[0], null);
                              }
                            })
                          }
                        >
                          <Trash size={10} aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: "grid", gridTemplateColumns: "1fr 125px", gap: 6 }}>
                <input
                  type="text"
                  className="text-input"
                  value={pluginName}
                  onChange={(e) => setPluginName(e.target.value)}
                  placeholder="Plugin name"
                  aria-label="Custom plugin name"
                />
                <select
                  className="text-input"
                  disabled={target.committing}
                  value={pluginKind}
                  onChange={(e) => {
                    const next = e.target.value as PluginKind;
                    setPluginKind(next);
                    setPluginPermissions(
                      next === "pixel-kernel"
                        ? ["pixel:read", "pixel:write"]
                        : ["document:filter", "layer:write"]
                    );
                  }}
                  aria-label="Plugin type"
                  style={{ fontSize: 11 }}
                >
                  <option value="pixel-kernel">Pixel Kernel</option>
                  <option value="action-pipeline">Action Pipeline</option>
                </select>
              </div>

              {pluginKind === "action-pipeline" && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", fontSize: 10.5, padding: "5px 8px", borderRadius: 6, background: "rgba(59,130,246,0.06)", border: "1px solid rgba(59,130,246,0.18)" }}>
                  <span style={{ color: "var(--text-muted)", fontWeight: 600 }}>SANDBOX PERMISSIONS:</span>
                  {(["document:filter", "layer:write", "document:write", "vision:local"] as const).map((perm) => {
                    const checked = pluginPermissions.includes(perm);
                    return (
                      <label key={perm} style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setPluginPermissions((prev) =>
                              e.target.checked
                                ? Array.from(new Set([...prev, perm]))
                                : prev.filter((x) => x !== perm)
                            )
                          }
                        />
                        <code>{perm}</code>
                      </label>
                    );
                  })}
                  <span style={{ color: "var(--text-muted)", marginLeft: "auto", fontSize: 9.5 }}>
                    No file I/O
                  </span>
                </div>
              )}

              {/* Dynamic Auto-Generated Typed Parameter Controls */}
              <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: "8px 9px", borderRadius: 8, background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: 10.5, color: "var(--text-muted)", fontWeight: 600 }}>
                    TYPED PARAMETERS ({pluginParams.length})
                  </span>
                  <button
                    type="button"
                    className="btn-ghost"
                    style={{ fontSize: 10, minHeight: 20, padding: "0 6px" }}
                    onClick={() => setAddingParam((v) => !v)}
                  >
                    <Plus size={10} aria-hidden="true" /> Add Param
                  </button>
                </div>

                {addingParam && (
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 82px auto", gap: 4, alignItems: "center" }}>
                    <input
                      type="text"
                      className="text-input"
                      style={{ fontSize: 10.5, padding: "3px 6px" }}
                      value={newParamId}
                      onChange={(e) => setNewParamId(e.target.value)}
                      placeholder="id"
                      aria-label="Parameter ID"
                    />
                    <input
                      type="text"
                      className="text-input"
                      style={{ fontSize: 10.5, padding: "3px 6px" }}
                      value={newParamLabel}
                      onChange={(e) => setNewParamLabel(e.target.value)}
                      placeholder="Label"
                      aria-label="Parameter label"
                    />
                    <select
                      className="text-input"
                      style={{ fontSize: 10.5, padding: "3px 4px" }}
                      value={newParamType}
                      onChange={(e) => setNewParamType(e.target.value as PluginParamType)}
                      aria-label="Parameter type"
                    >
                      <option value="slider">Slider</option>
                      <option value="toggle">Toggle</option>
                      <option value="color">Color</option>
                      <option value="select">Select</option>
                    </select>
                    <button type="button" className="btn-primary" style={{ fontSize: 10, minHeight: 24, padding: "0 7px" }} onClick={handleAddParam}>
                      Add
                    </button>
                  </div>
                )}

                {pluginParams.length === 0 ? (
                  <label style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <span>Legacy Parameter (p)</span>
                      <strong>{pluginParam.toFixed(2)}</strong>
                    </div>
                    <input type="range" min={0} max={1} step={0.02} value={pluginParam} onChange={(e) => setPluginParam(Number(e.target.value))} />
                  </label>
                ) : (
                  pluginParams.map((param) => {
                    const currentVal = paramValues[param.id] ?? param.defaultValue;
                    return (
                      <div key={param.id} style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                          <span>
                            {param.label}{" "}
                            <code style={{ fontSize: 9.5, opacity: 0.65 }}>
                              {pluginKind === "pixel-kernel" ? `params.${param.id}` : `{{${param.id}}}`}
                            </code>
                          </span>
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                            {param.paramType === "slider" && <strong>{Number(currentVal).toFixed(2)}</strong>}
                            {param.paramType === "color" && (
                              <input
                                type="color"
                                value={String(currentVal || "#3b82f6")}
                                onChange={(e) => setParamValues((prev) => ({ ...prev, [param.id]: e.target.value }))}
                                aria-label={param.label}
                                style={{ width: 26, height: 18, border: "none", background: "transparent", cursor: "pointer" }}
                              />
                            )}
                            {param.paramType === "toggle" && (
                              <input
                                type="checkbox"
                                checked={Boolean(currentVal)}
                                onChange={(e) => setParamValues((prev) => ({ ...prev, [param.id]: e.target.checked }))}
                                aria-label={param.label}
                              />
                            )}
                            {param.paramType === "select" && (
                              <select
                                className="text-input"
                                style={{ fontSize: 10.5, padding: "1px 5px" }}
                                value={String(currentVal)}
                                onChange={(e) => setParamValues((prev) => ({ ...prev, [param.id]: e.target.value }))}
                                aria-label={param.label}
                              >
                                {(param.options ?? []).map((opt) => (
                                  <option key={opt} value={opt}>
                                    {opt}
                                  </option>
                                ))}
                              </select>
                            )}
                            <button
                              type="button"
                              className="icon-btn"
                              aria-label={`Remove parameter ${param.label}`}
                              onClick={() => setPluginParams((prev) => prev.filter((x) => x.id !== param.id))}
                            >
                              <Trash size={10} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                        {param.paramType === "slider" && (
                          <input
                            type="range"
                            min={param.min ?? 0}
                            max={param.max ?? 1}
                            step={param.step ?? 0.02}
                            value={Number(currentVal)}
                            onChange={(e) => setParamValues((prev) => ({ ...prev, [param.id]: Number(e.target.value) }))}
                          />
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {pluginKind === "pixel-kernel" ? (
                <textarea
                  className="text-input"
                  rows={7}
                  style={{ fontFamily: "ui-monospace, Menlo, monospace", fontSize: 10.3 }}
                  value={pluginKernel}
                  onChange={(e) => setPluginKernel(e.target.value)}
                  aria-label="Sandboxed pixel kernel source"
                />
              ) : (
                <textarea
                  className="text-input"
                  rows={7}
                  style={{ fontFamily: "ui-monospace, Menlo, monospace", fontSize: 10.3 }}
                  value={pipelineJson}
                  onChange={(e) => setPipelineJson(e.target.value)}
                  aria-label="Declarative Protocol v1 action pipeline JSON"
                />
              )}

              <button type="button" className="btn-ghost" onClick={() => void handleSavePlugin()}>
                <Plus size={12} aria-hidden="true" /> Save to Local Plugin Library (.ncplugin.json)
              </button>
            </>
          )}
        </div>
      </div>

      <div className="dialog-footer">
        {target.controls}
        {onRecover && (
          <button type="button" className="btn btn-danger" onClick={onRecover}>
            Cancel &amp; Recover
          </button>
        )}
        <button type="button" className="btn-ghost" disabled={target.committing && !onRecover} onClick={onClose}>
          {target.committing ? "Close" : "Cancel"}
        </button>
        {pipelineMode ? (
          <button
            type="button"
            className="btn-primary"
            disabled={busy || target.loading || target.committing || !onRunPipelineSteps}
            onClick={() => void target.commit(handleRunPipeline, onClose)}
          >
            <Play size={14} weight="fill" aria-hidden="true" />
            Run Pipeline on Document
          </button>
        ) : (
          <>
            {!target.newLayer && (
              <button type="button" className="btn-ghost" disabled={target.disabled} onClick={() => void handleCommit(false)}>
                {targetComponent === "mask" ? "Apply to Mask" : "Apply to Layer"}
              </button>
            )}
            {!target.editingMask && (
              <button type="button" className="btn-primary" disabled={target.disabled} onClick={() => void handleCommit(true)}>
                <Sparkle size={14} weight="fill" aria-hidden="true" />
                Commit as New Layer
              </button>
            )}
          </>
        )}
      </div>
    </dialog>
  );
};
