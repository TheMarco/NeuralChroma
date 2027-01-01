import React, { useEffect, useRef, useState } from "react";
import { SplitHorizontal } from "@phosphor-icons/react";
import {
  FilterNode,
  FilterProperties,
  HistogramResult,
  LayerNode,
  LevelsSettings,
  RgbChannel,
  SupportedFilterOp,
} from "../protocol";
import { StudioSlider } from "./StudioSlider";

interface EffectsInspectorProps {
  onGuideEffect?: (op: string) => void;
  layer: LayerNode | null;
  selectedFilter: FilterNode | null;
  activePreviewId: string | null;
  previewLayerId: string | null;
  previewLayerName?: string | null;
  previewOperation?: SupportedFilterOp | null;
  previewProperties?: FilterProperties | null;
  splitCompareActive?: boolean;
  histogram: HistogramResult | null;
  busy: boolean;
  onRefreshHistogram: () => void;
  onToggleSplitCompare?: () => void;
  onStartPreview: (
    layerId: string,
    operation: SupportedFilterOp,
    name: string,
    properties: FilterProperties
  ) => void;
  onUpdatePreview: (properties: FilterProperties) => void;
  onCommitPreview: () => void;
  onAbortPreview: () => void;
  onReviseFilter: (
    layerId: string,
    filterId: string,
    properties: FilterProperties
  ) => void;
  onClearSelectedFilter: () => void;
}

const DEFAULT_CURVE: Array<[number, number]> = [
  [0, 0],
  [0.5, 0.58],
  [1, 1],
];

type EffectCategory = "color" | "optics" | "stylize";

const OP_META: Record<
  SupportedFilterOp,
  { label: string; shortLabel: string; category: EffectCategory; defaults: FilterProperties }
> = {
  "gegl:exposure": {
    label: "Exposure",
    shortLabel: "Exposure",
    category: "color",
    defaults: { exposure: 0.4, blackLevel: 0.0 },
  },
  "gegl:brightness-contrast": {
    label: "Brightness & Contrast",
    shortLabel: "Bright",
    category: "color",
    defaults: { brightness: 0.1, contrast: 1.15 },
  },
  "gegl:color-temperature": {
    label: "White Balance",
    shortLabel: "Temp",
    category: "color",
    defaults: { originalTemperature: 6500, intendedTemperature: 7600 },
  },
  "gegl:hue-chroma": {
    label: "Hue & Chroma",
    shortLabel: "HSL",
    category: "color",
    defaults: { hue: 0, chroma: 18, lightness: 0 },
  },
  "gegl:saturation": {
    label: "Vibrance / Desaturate",
    shortLabel: "Sat",
    category: "color",
    defaults: { scale: 1.25 },
  },
  "gegl:shadows-highlights": {
    label: "Shadows & Highlights",
    shortLabel: "Tone",
    category: "color",
    defaults: { shadows: 24, highlights: -18, whitepoint: 0, radius: 100 },
  },
  "gimp:curves": {
    label: "Tone Curve",
    shortLabel: "Curves",
    category: "color",
    defaults: { channel: "value", points: DEFAULT_CURVE },
  },
  "gimp:color-balance": {
    label: "Color Balance",
    shortLabel: "Balance",
    category: "color",
    defaults: {
      range: "midtones",
      cyanRed: 0,
      magentaGreen: 0,
      yellowBlue: 0,
      preserveLuminosity: true,
      ranges: {
        shadows: { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 },
        midtones: { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 },
        highlights: { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 },
      },
    },
  },
  "gimp:levels": {
    label: "Levels",
    shortLabel: "Levels",
    category: "color",
    defaults: { inLow: 0, inHigh: 1, gamma: 1, outLow: 0, outHigh: 1, levelChannels: {} },
  },
  "gegl:levels": {
    label: "Levels",
    shortLabel: "Levels",
    category: "color",
    defaults: { inLow: 0.0, inHigh: 1.0, outLow: 0.0, outHigh: 1.0 },
  },
  "gegl:mono-mixer": {
    label: "Black & White",
    shortLabel: "B&W",
    category: "color",
    defaults: { red: 0.35, green: 0.5, blue: 0.15 },
  },
  "gegl:invert-gamma": {
    label: "Invert Colors",
    shortLabel: "Invert",
    category: "color",
    defaults: {},
  },
  "gimp:posterize": {
    label: "Posterize",
    shortLabel: "Poster",
    category: "stylize",
    defaults: { levels: 6 },
  },
  "gimp:threshold": {
    label: "Threshold",
    shortLabel: "Thresh",
    category: "stylize",
    defaults: { low: 0.5, high: 1.0 },
  },
  "gegl:gaussian-blur": {
    label: "Gaussian Blur",
    shortLabel: "Blur",
    category: "optics",
    defaults: { stdDevX: 4.5, stdDevY: 4.5 },
  },
  "gegl:motion-blur-linear": {
    label: "Motion Blur",
    shortLabel: "Motion",
    category: "optics",
    defaults: { length: 16, angle: 0 },
  },
  "gegl:unsharp-mask": {
    label: "Sharpen",
    shortLabel: "Sharpen",
    category: "optics",
    defaults: { stdDev: 3.0, scale: 0.8, threshold: 0.0 },
  },
  "gegl:high-pass": {
    label: "High Pass",
    shortLabel: "Hi-Pass",
    category: "optics",
    defaults: { stdDev: 4.0, contrast: 1.2 },
  },
  "gegl:median-blur": {
    label: "Denoise / Median",
    shortLabel: "Denoise",
    category: "optics",
    defaults: { radius: 2, percentile: 50 },
  },
  "gegl:lens-distortion": {
    label: "Lens Distortion",
    shortLabel: "Lens",
    category: "optics",
    defaults: { main: 12, edge: 0, zoom: 0, brighten: 0 },
  },
  "gegl:dropshadow": {
    label: "Drop Shadow",
    shortLabel: "Shadow",
    category: "stylize",
    defaults: { x: 8, y: 10, radius: 16, opacity: 0.55 },
  },
  "gegl:vignette": {
    label: "Lens Vignette",
    shortLabel: "Vignette",
    category: "stylize",
    defaults: { radius: 1.05, softness: 0.72, gamma: 2.0, proportion: 1.0 },
  },
  "gegl:noise-rgb": {
    label: "Film Grain / Noise",
    shortLabel: "Grain",
    category: "stylize",
    defaults: { red: 0.08, green: 0.08, blue: 0.08, alpha: 0.0 },
  },
  "gegl:pixelize": {
    label: "Pixelate / Mosaic",
    shortLabel: "Pixel",
    category: "stylize",
    defaults: { sizeX: 12, sizeY: 12 },
  },
  "gegl:bloom": {
    label: "Bloom / Soft Glow",
    shortLabel: "Bloom",
    category: "stylize",
    defaults: { threshold: 50, softness: 25, radius: 18, strength: 45 },
  },
  "gegl:noise-reduction": {
    label: "Smart Denoise",
    shortLabel: "NR Pro",
    category: "optics",
    defaults: { iterations: 4 },
  },
  "gegl:focus-blur": {
    label: "Optical Focus Blur",
    shortLabel: "Tilt/DOF",
    category: "optics",
    defaults: { blurRadius: 14, radius: 0.45, focus: 0.3, x: 0.5, y: 0.5 },
  },
};

const COLOR_OPS: SupportedFilterOp[] = [
  "gegl:exposure",
  "gegl:brightness-contrast",
  "gegl:color-temperature",
  "gegl:hue-chroma",
  "gegl:saturation",
  "gegl:shadows-highlights",
  "gimp:curves",
  "gimp:color-balance",
  "gimp:levels",
  "gegl:mono-mixer",
  "gegl:invert-gamma",
];

const OPTICS_OPS: SupportedFilterOp[] = [
  "gegl:gaussian-blur",
  "gegl:motion-blur-linear",
  "gegl:focus-blur",
  "gegl:unsharp-mask",
  "gegl:high-pass",
  "gegl:noise-reduction",
  "gegl:median-blur",
  "gegl:lens-distortion",
];

const STYLIZE_OPS: SupportedFilterOp[] = [
  "gegl:dropshadow",
  "gegl:bloom",
  "gegl:vignette",
  "gegl:noise-rgb",
  "gegl:pixelize",
  "gimp:posterize",
  "gimp:threshold",
];

function renderEffectThumb(op: SupportedFilterOp): React.ReactNode {
  switch (op) {
    case "gegl:exposure":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <defs>
            <linearGradient id="fxExpBg" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#141820" />
              <stop offset="100%" stopColor="#F5D99B" stopOpacity="0.48" />
            </linearGradient>
          </defs>
          <rect x="2" y="2" width="32" height="18" rx="4" fill="url(#fxExpBg)" />
          <circle cx="18" cy="11" r="4" fill="#FFD37B" />
          <g stroke="#FFE5B0" strokeWidth="1.2" strokeLinecap="round">
            <line x1="18" y1="4" x2="18" y2="5.6" />
            <line x1="18" y1="16.4" x2="18" y2="18" />
            <line x1="11" y1="11" x2="12.6" y2="11" />
            <line x1="23.4" y1="11" x2="25" y2="11" />
          </g>
        </svg>
      );
    case "gegl:color-temperature":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <defs>
            <linearGradient id="fxTempG" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#3B8BFF" />
              <stop offset="50%" stopColor="#EBF2FA" />
              <stop offset="100%" stopColor="#FF9B42" />
            </linearGradient>
          </defs>
          <rect x="2" y="2" width="32" height="18" rx="4" fill="url(#fxTempG)" fillOpacity="0.82" />
          <circle cx="22" cy="11" r="3.4" fill="#FFFFFF" stroke="#181C24" strokeWidth="1.2" />
        </svg>
      );
    case "gegl:hue-chroma":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <defs>
            <linearGradient id="fxHueG" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#FF5F7E" />
              <stop offset="35%" stopColor="#F8C54A" />
              <stop offset="68%" stopColor="#34D399" />
              <stop offset="100%" stopColor="#60A5FA" />
            </linearGradient>
          </defs>
          <rect x="2" y="2" width="32" height="18" rx="4" fill="url(#fxHueG)" fillOpacity="0.84" />
          <circle cx="13" cy="11" r="4.5" fill="rgba(255,255,255,0.28)" stroke="#FFFFFF" strokeWidth="1.1" />
          <circle cx="22" cy="11" r="4.5" fill="rgba(16,20,28,0.28)" stroke="#FFFFFF" strokeWidth="1.1" />
        </svg>
      );
    case "gegl:shadows-highlights":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="#181C24" />
          <path d="M18 2 H30 A4 4 0 0 1 34 6 V16 A4 4 0 0 1 30 20 H18 Z" fill="#DCE5F2" fillOpacity="0.86" />
          <circle cx="18" cy="11" r="5.2" fill="none" stroke="#60A5FA" strokeWidth="1.4" />
          <path d="M18 5.8 A5.2 5.2 0 0 0 18 16.2 Z" fill="#E6EEF9" />
        </svg>
      );
    case "gimp:curves":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="rgba(24, 30, 42, 0.72)" />
          <line x1="5" y1="17" x2="31" y2="5" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
          <path d="M5 17 C 13 16, 18 5, 31 5" fill="none" stroke="#64A8FF" strokeWidth="2" strokeLinecap="round" />
          <circle cx="18" cy="10.2" r="2.3" fill="#FFFFFF" stroke="#2E7CF6" strokeWidth="1.1" />
        </svg>
      );
    case "gimp:color-balance":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="rgba(20, 24, 34, 0.84)" />
          <line x1="6" y1="7" x2="30" y2="7" stroke="#EF4444" strokeWidth="2" strokeLinecap="round" />
          <line x1="6" y1="11" x2="30" y2="11" stroke="#34D399" strokeWidth="2" strokeLinecap="round" />
          <line x1="6" y1="15" x2="30" y2="15" stroke="#60A5FA" strokeWidth="2" strokeLinecap="round" />
          <circle cx="22" cy="7" r="2.1" fill="#FFFFFF" />
          <circle cx="15" cy="11" r="2.1" fill="#FFFFFF" />
          <circle cx="20" cy="15" r="2.1" fill="#FFFFFF" />
        </svg>
      );
    case "gimp:levels":
    case "gegl:levels":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="rgba(24, 30, 42, 0.72)" />
          <path d="M5 18 L9 18 L13 9 L18 5 L23 11 L28 18 L31 18 Z" fill="rgba(94,163,255,0.52)" stroke="#91BFFF" strokeWidth="1.1" />
        </svg>
      );
    case "gegl:gaussian-blur":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <defs>
            <radialGradient id="fxBlurG" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#9FD0FF" stopOpacity="1" />
              <stop offset="55%" stopColor="#4C95FF" stopOpacity="0.48" />
              <stop offset="100%" stopColor="#4C95FF" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect x="2" y="2" width="32" height="18" rx="4" fill="rgba(20, 26, 38, 0.78)" />
          <circle cx="18" cy="11" r="8.5" fill="url(#fxBlurG)" />
        </svg>
      );
    case "gegl:dropshadow":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="rgba(26, 32, 44, 0.7)" />
          <rect x="13" y="8" width="13" height="9" rx="2.5" fill="rgba(0,0,0,0.72)" />
          <rect x="10" y="5" width="13" height="9" rx="2.5" fill="#E2EEFF" stroke="#5EA3FF" strokeWidth="1.1" />
        </svg>
      );
    case "gegl:unsharp-mask":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="rgba(20, 28, 36, 0.78)" />
          <polygon points="18,4 27,17 9,17" fill="none" stroke="#6CE5B1" strokeWidth="1.7" strokeLinejoin="round" />
          <polygon points="18,8.5 22.5,15 13.5,15" fill="rgba(108,229,177,0.34)" />
        </svg>
      );
    case "gegl:vignette":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <defs>
            <radialGradient id="fxVigG" cx="50%" cy="50%" r="55%">
              <stop offset="0%" stopColor="#EAEFF8" stopOpacity="0.92" />
              <stop offset="65%" stopColor="#6E7C94" stopOpacity="0.5" />
              <stop offset="100%" stopColor="#080A0F" stopOpacity="0.96" />
            </radialGradient>
          </defs>
          <rect x="2" y="2" width="32" height="18" rx="4" fill="url(#fxVigG)" />
        </svg>
      );
    case "gegl:brightness-contrast":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="#181C24" />
          <circle cx="18" cy="11" r="6" fill="none" stroke="#E2E8F0" strokeWidth="1.4" />
          <path d="M18 5 A6 6 0 0 1 18 17 Z" fill="#E2E8F0" />
        </svg>
      );
    case "gegl:invert-gamma":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="16" height="18" rx="3" fill="#0F172A" />
          <rect x="18" y="2" width="16" height="18" rx="3" fill="#F1F5F9" />
          <circle cx="18" cy="11" r="4" fill="#60A5FA" />
        </svg>
      );
    case "gegl:saturation":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <defs>
            <linearGradient id="fxSatG" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#64748B" />
              <stop offset="100%" stopColor="#EC4899" />
            </linearGradient>
          </defs>
          <rect x="2" y="2" width="32" height="18" rx="4" fill="url(#fxSatG)" />
        </svg>
      );
    case "gegl:mono-mixer":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="10.6" height="18" rx="2" fill="#1E293B" />
          <rect x="12.6" y="2" width="10.8" height="18" fill="#64748B" />
          <rect x="23.4" y="2" width="10.6" height="18" rx="2" fill="#E2E8F0" />
        </svg>
      );
    case "gimp:posterize":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="8" height="18" rx="2" fill="#312E81" />
          <rect x="10" y="2" width="8" height="18" fill="#6D28D9" />
          <rect x="18" y="2" width="8" height="18" fill="#EC4899" />
          <rect x="26" y="2" width="8" height="18" rx="2" fill="#FBBF24" />
        </svg>
      );
    case "gimp:threshold":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="#090D16" />
          <polygon points="10,18 19,5 28,18" fill="#FFFFFF" />
        </svg>
      );
    case "gegl:motion-blur-linear":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="#18202E" />
          <line x1="6" y1="8" x2="24" y2="8" stroke="#60A5FA" strokeWidth="1.6" strokeLinecap="round" opacity="0.55" />
          <line x1="10" y1="11" x2="30" y2="11" stroke="#93C5FD" strokeWidth="2" strokeLinecap="round" />
          <line x1="7" y1="14" x2="26" y2="14" stroke="#60A5FA" strokeWidth="1.6" strokeLinecap="round" opacity="0.55" />
        </svg>
      );
    case "gegl:noise-rgb":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="#181C24" />
          {[[7,7],[12,14],[16,8],[21,15],[26,7],[29,12],[10,10],[24,11],[18,13]].map(([cx,cy], idx) => (
            <circle key={idx} cx={cx} cy={cy} r="1.3" fill={idx % 3 === 0 ? "#F87171" : idx % 3 === 1 ? "#34D399" : "#60A5FA"} />
          ))}
        </svg>
      );
    case "gegl:median-blur":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="#1E293B" />
          <circle cx="14" cy="11" r="5" fill="#38BDF8" opacity="0.65" />
          <circle cx="22" cy="11" r="5" fill="#A78BFA" opacity="0.65" />
        </svg>
      );
    case "gegl:high-pass":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="#6B7280" />
          <path d="M8 15 L15 7 L21 13 L28 6" fill="none" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case "gegl:pixelize":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="4" y="4" width="7" height="7" fill="#3B82F6" />
          <rect x="11" y="4" width="7" height="7" fill="#8B5CF6" />
          <rect x="18" y="4" width="7" height="7" fill="#EC4899" />
          <rect x="25" y="4" width="7" height="7" fill="#F59E0B" />
          <rect x="4" y="11" width="7" height="7" fill="#10B981" />
          <rect x="11" y="11" width="7" height="7" fill="#60A5FA" />
          <rect x="18" y="11" width="7" height="7" fill="#A78BFA" />
          <rect x="25" y="11" width="7" height="7" fill="#F472B6" />
        </svg>
      );
    case "gegl:lens-distortion":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="#18202E" />
          <ellipse cx="18" cy="11" rx="11" ry="7" fill="none" stroke="#60A5FA" strokeWidth="1.4" />
          <ellipse cx="18" cy="11" rx="5.5" ry="7" fill="none" stroke="#93C5FD" strokeWidth="1" opacity="0.65" />
        </svg>
      );
    case "gegl:bloom":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="#181A24" />
          <circle cx="18" cy="11" r="7.5" fill="#FDE68A" opacity="0.25" />
          <circle cx="18" cy="11" r="4" fill="#FEF3C7" opacity="0.7" />
          <circle cx="18" cy="11" r="1.8" fill="#FFFFFF" />
        </svg>
      );
    case "gegl:noise-reduction":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="#182230" />
          <rect x="18" y="2" width="16" height="18" rx="3" fill="#2563EB" opacity="0.32" />
          <circle cx="8" cy="8" r="1.2" fill="#94A3B8" />
          <circle cx="12" cy="14" r="1.2" fill="#94A3B8" />
          <circle cx="14" cy="7" r="1.2" fill="#94A3B8" />
          <line x1="18" y1="3" x2="18" y2="19" stroke="#60A5FA" strokeWidth="1.1" />
        </svg>
      );
    case "gegl:focus-blur":
      return (
        <svg viewBox="0 0 36 22" className="fx-thumb-svg" aria-hidden="true">
          <rect x="2" y="2" width="32" height="18" rx="4" fill="#1B2130" />
          <circle cx="18" cy="11" r="7" fill="none" stroke="#38BDF8" strokeWidth="1.2" strokeDasharray="2 2" />
          <circle cx="18" cy="11" r="3" fill="#E0F2FE" />
        </svg>
      );
  }
}

function isSupportedOp(op: string): op is SupportedFilterOp {
  return op in OP_META;
}

const GRADIENT_TEMP =
  "linear-gradient(90deg, #2B7FFF 0%, #86B7FF 30%, #E7EEF8 50%, #FFC978 72%, #FF7A2F 100%)";
const GRADIENT_HUE =
  "linear-gradient(90deg, #00E5FF 0%, #3B82F6 17%, #A855F7 33%, #F43F5E 50%, #F59E0B 67%, #22C55E 83%, #00E5FF 100%)";
const GRADIENT_CHROMA =
  "linear-gradient(90deg, #525866 0%, #7B8599 42%, #52A8FF 74%, #FF5E7E 100%)";
const GRADIENT_LUMA =
  "linear-gradient(90deg, #12151C 0%, #6E7685 50%, #F4F7FC 100%)";
const GRADIENT_SHADOWS =
  "linear-gradient(90deg, #0B0D12 0%, #3A4252 50%, #B8C4D8 100%)";
const GRADIENT_HIGHLIGHTS =
  "linear-gradient(90deg, #4B5568 0%, #A9B4C7 50%, #FFFFFF 100%)";

function buildMonotoneSplinePath(
  pts: Array<[number, number]>,
  W: number,
  H: number
): string {
  const n = pts.length;
  if (n === 0) return "";
  if (n === 1) return `M ${(pts[0][0] * W).toFixed(1)} ${((1 - pts[0][1]) * H).toFixed(1)}`;
  if (n === 2) {
    return `M ${(pts[0][0] * W).toFixed(1)} ${((1 - pts[0][1]) * H).toFixed(1)} L ${(pts[1][0] * W).toFixed(1)} ${((1 - pts[1][1]) * H).toFixed(1)}`;
  }
  // Fritsch-Carlson monotone cubic Hermite spline (matches Photoshop/GIMP tone curve shape)
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const dx: number[] = [];
  const dy: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = Math.max(1e-4, xs[i + 1] - xs[i]);
    dy[i] = ys[i + 1] - ys[i];
    m[i] = dy[i] / dx[i];
  }
  const tangents = new Array<number>(n).fill(0);
  tangents[0] = m[0];
  tangents[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / m[i - 1] + w2 / m[i]);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(m[i]) < 1e-6) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i] / m[i];
      const b = tangents[i + 1] / m[i];
      const hypot = Math.hypot(a, b);
      if (hypot > 3) {
        const t = 3 / hypot;
        tangents[i] = t * a * m[i];
        tangents[i + 1] = t * b * m[i];
      }
    }
  }
  const parts: string[] = [
    `M ${(xs[0] * W).toFixed(1)} ${((1 - ys[0]) * H).toFixed(1)}`,
  ];
  const samplesPerSeg = 14;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i];
    for (let s = 1; s <= samplesPerSeg; s++) {
      const t = s / samplesPerSeg;
      const t2 = t * t;
      const t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      const x = xs[i] + t * h;
      const y = Math.max(
        0,
        Math.min(1, h00 * ys[i] + h10 * h * tangents[i] + h01 * ys[i + 1] + h11 * h * tangents[i + 1])
      );
      parts.push(`L ${(x * W).toFixed(1)} ${((1 - y) * H).toFixed(1)}`);
    }
  }
  return parts.join(" ");
}

export const EffectsInspector: React.FC<EffectsInspectorProps> = ({
  onGuideEffect,
  layer,
  selectedFilter,
  activePreviewId,
  previewLayerId,
  previewLayerName = null,
  previewOperation = null,
  previewProperties = null,
  splitCompareActive = false,
  histogram,
  busy,
  onRefreshHistogram,
  onToggleSplitCompare,
  onStartPreview,
  onUpdatePreview,
  onCommitPreview,
  onAbortPreview,
  onReviseFilter,
  onClearSelectedFilter,
}) => {
  const [category, setCategory] = useState<EffectCategory>("color");
  const [op, setOp] = useState<SupportedFilterOp>("gegl:exposure");
  const [props, setProps] = useState<FilterProperties>(
    OP_META["gegl:exposure"].defaults
  );
  const [levelsChannel, setLevelsChannel] = useState<"value" | RgbChannel>("value");
  useEffect(() => setLevelsChannel("value"), [layer?.id, selectedFilter?.id, op]);
  const [linkedBlur, setLinkedBlur] = useState(true);
  const [comparing, setComparing] = useState(false);
  const [dragPtIdx, setDragPtIdx] = useState<number | null>(null);
  const [selectedPtIdx, setSelectedPtIdx] = useState<number | null>(null);
  const onRefreshHistogramRef = useRef(onRefreshHistogram);
  onRefreshHistogramRef.current = onRefreshHistogram;
  const comparingRef = useRef(false);
  const savedComparePropsRef = useRef<FilterProperties | null>(null);

  // H21: Trigger histogram refresh ONLY when a new Curves/Levels preview starts
  // (never on inline callback identity changes!).
  useEffect(() => {
    if (
      activePreviewId &&
      (previewOperation === "gimp:curves" || previewOperation === "gegl:levels" || previewOperation === "gimp:levels")
    ) {
      onRefreshHistogramRef.current();
    }
  }, [activePreviewId, previewOperation]);

  // Sync inspector to externally started live previews (⌘L / ⌘M / ⌘U / Menu) and direct handle drags
  useEffect(() => {
    if (activePreviewId && previewOperation && isSupportedOp(previewOperation)) {
      setOp(previewOperation);
      setCategory(OP_META[previewOperation].category);
      // H22: Never overwrite the user's tuned slider props with identity props while Holding Compare!
      if (previewProperties && !comparingRef.current) {
        // Preview properties describe the current operation. Carrying fields
        // from a previously selected filter breaks strict native validation.
        setProps({ ...OP_META[previewOperation].defaults, ...previewProperties });
      }
    }
  }, [activePreviewId, previewOperation, previewProperties]);

  // Ensure Hold Compare never gets stuck ON if pointer is released outside or window blurs
  useEffect(() => {
    if (!comparing) return;
    const finish = () => {
      comparingRef.current = false;
      setComparing(false);
      const restore = savedComparePropsRef.current ?? props;
      savedComparePropsRef.current = null;
      if (activePreviewId !== null) onUpdatePreview(restore);
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("blur", finish);
    return () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", finish);
    };
  }, [comparing, activePreviewId, onUpdatePreview, props]);

  useEffect(() => {
    if (selectedFilter && isSupportedOp(selectedFilter.operation) && !activePreviewId) {
      const targetOp = selectedFilter.operation;
      setOp(targetOp);
      setCategory(OP_META[targetOp].category);
      const merged: FilterProperties = {
        ...OP_META[targetOp].defaults,
        ...selectedFilter.properties,
      };
      setProps(merged);
      if (targetOp === "gegl:gaussian-blur") {
        const sx = Number(merged.stdDevX ?? 3.0);
        const sy = Number(merged.stdDevY ?? sx);
        setLinkedBlur(Math.abs(sx - sy) < 0.01);
      }
    }
  }, [selectedFilter, activePreviewId]);

  // Only report which control is available. This keeps a skipped tile
  // from pointing a Temperature lesson at an Exposure slider.
  React.useLayoutEffect(() => {
    onGuideEffect?.(category === "color" ? op : "");
    return () => onGuideEffect?.("");
  }, [category, op, onGuideEffect]);

  const isPreviewing = activePreviewId !== null;
  const canEditLayer = layer !== null && layer.kind !== "group";

  const updateProp = (patch: FilterProperties) => {
    const next = { ...props, ...patch };
    setProps(next);
    if (isPreviewing && !comparing) {
      onUpdatePreview(next);
    }
  };

  const handleOpSelect = (nextOp: SupportedFilterOp) => {
    if (isPreviewing) return;
    setOp(nextOp);
    setProps({ ...OP_META[nextOp].defaults });
    if (selectedFilter) onClearSelectedFilter();
    if (nextOp === "gimp:curves" || nextOp === "gegl:levels" || nextOp === "gimp:levels") {
      onRefreshHistogram();
    }
  };

  const identityPropsForCompare = (): FilterProperties => {
    switch (op) {
      case "gegl:gaussian-blur":
        return { stdDevX: 0, stdDevY: 0 };
      case "gegl:exposure":
        return { exposure: 0, blackLevel: 0 };
      case "gimp:levels":
        return OP_META["gimp:levels"].defaults;
      case "gegl:levels":
        return { inLow: 0, inHigh: 1, outLow: 0, outHigh: 1 };
      case "gegl:unsharp-mask":
        return { stdDev: 0.1, scale: 0, threshold: 0 };
      case "gegl:dropshadow":
        return { x: 0, y: 0, radius: 0, opacity: 0 };
      case "gegl:hue-chroma":
        return { hue: 0, chroma: 0, lightness: 0 };
      case "gegl:color-temperature":
        return { originalTemperature: 6500, intendedTemperature: 6500 };
      case "gegl:shadows-highlights":
        return { shadows: 0, highlights: 0, whitepoint: 0, radius: 100 };
      case "gegl:vignette":
        return { radius: 3.0, softness: 1.0, gamma: 2.0, proportion: 1.0 };
      case "gegl:brightness-contrast":
        return { brightness: 0, contrast: 1 };
      case "gegl:invert-gamma":
        return {};
      case "gegl:saturation":
        return { scale: 1 };
      case "gegl:mono-mixer":
        return { red: 0.333, green: 0.334, blue: 0.333 };
      case "gimp:posterize":
        return { levels: 64 };
      case "gimp:threshold":
        return { low: 0, high: 1 };
      case "gegl:motion-blur-linear":
        return { length: 0, angle: 0 };
      case "gegl:noise-rgb":
        return { red: 0, green: 0, blue: 0, alpha: 0 };
      case "gegl:median-blur":
        return { radius: 0, percentile: 50 };
      case "gegl:high-pass":
        return { stdDev: 4, contrast: 0 };
      case "gegl:pixelize":
        return { sizeX: 1, sizeY: 1 };
      case "gegl:lens-distortion":
        return { main: 0, edge: 0, zoom: 0, brighten: 0 };
      case "gegl:bloom":
        return { threshold: 100, softness: 25, radius: 18, strength: 0 };
      case "gegl:noise-reduction":
        return { iterations: 0 };
      case "gegl:focus-blur":
        return { blurRadius: 0, radius: 0.45, focus: 0.3, x: 0.5, y: 0.5 };
      case "gimp:curves":
        return {
          channel: props.channel ?? "value",
          channels: {},
          points: [
            [0, 0],
            [1, 1],
          ],
        };
      case "gimp:color-balance":
        return {
          range: props.range ?? "midtones",
          cyanRed: 0,
          magentaGreen: 0,
          yellowBlue: 0,
          preserveLuminosity: true,
          ranges: {
            shadows: { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 },
            midtones: { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 },
            highlights: { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 },
          },
        };
    }
  };

  const holdCompareSupported =
    op !== "gegl:invert-gamma" && op !== "gegl:mono-mixer" && op !== "gegl:high-pass";

  const startCompare = () => {
    if (!isPreviewing || !holdCompareSupported) return;
    savedComparePropsRef.current = { ...props };
    comparingRef.current = true;
    setComparing(true);
    onUpdatePreview(identityPropsForCompare());
  };

  const endCompare = () => {
    if (!comparing && !comparingRef.current) return;
    comparingRef.current = false;
    setComparing(false);
    const restore = savedComparePropsRef.current ?? props;
    savedComparePropsRef.current = null;
    if (isPreviewing) onUpdatePreview(restore);
  };

  const visibleOps =
    category === "color"
      ? COLOR_OPS
      : category === "optics"
      ? OPTICS_OPS
      : STYLIZE_OPS;

  return (
    <section className="inspector-section" aria-label="Effects and Filters">
      <div className="section-header">
        <h3 className="section-title">Color &amp; Effects</h3>
        <div className="fx-cat-switch" role="tablist" aria-label="Effect categories">
          <button
            type="button"
            role="tab"
            data-guide="color" aria-selected={category === "color"}
            className={`fx-cat-btn ${category === "color" ? "is-active" : ""}`}
            disabled={isPreviewing}
            onClick={() => {
              setCategory("color");
              if (!COLOR_OPS.includes(op)) handleOpSelect("gegl:exposure");
            }}
          >
            Color
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={category === "optics"}
            className={`fx-cat-btn ${category === "optics" ? "is-active" : ""}`}
            disabled={isPreviewing}
            onClick={() => {
              setCategory("optics");
              if (!OPTICS_OPS.includes(op)) handleOpSelect("gegl:gaussian-blur");
            }}
          >
            Optics
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={category === "stylize"}
            className={`fx-cat-btn ${category === "stylize" ? "is-active" : ""}`}
            disabled={isPreviewing}
            onClick={() => {
              setCategory("stylize");
              if (!STYLIZE_OPS.includes(op)) handleOpSelect("gegl:dropshadow");
            }}
          >
            Stylize
          </button>
        </div>
      </div>

      {!canEditLayer && !isPreviewing ? (
        <p className="field-hint">
          Select a layer, text, or shape to grade color or preview live non-destructive effects.
        </p>
      ) : (
        <>
          <div
            className={`effect-visual-grid ${category === "optics" ? "is-optics" : ""}`}
            role="group"
            aria-label="Choose live effect"
          >
            {visibleOps.map((id) => (
              <button
                key={id}
                type="button"
                className={`effect-card ${op === id ? "is-active" : ""}`}
                data-guide={id === "gegl:exposure" ? "exposure" : id === "gegl:color-temperature" ? "balance" : undefined}
                aria-pressed={op === id}
                disabled={busy || isPreviewing}
                onClick={() => handleOpSelect(id)}
              >
                {renderEffectThumb(id)}
                <span>{OP_META[id].shortLabel}</span>
              </button>
            ))}
          </div>

          <div className="fx-status-row">
            <p className="field-hint">
              {isPreviewing
                ? `Live on ${previewLayerName ?? layer?.name ?? "layer"} · ${
                    comparing ? "Original" : "\\ splits · Esc cancels"
                  }`
                : selectedFilter && layer
                ? `Revising ${selectedFilter.name} on ${layer.name}`
                : `${OP_META[op].label} · Non-destructive`}
            </p>
            {selectedFilter && !isPreviewing && (
              <button
                type="button"
                className="text-btn"
                onClick={() => {
                  onClearSelectedFilter();
                  setProps({ ...OP_META[op].defaults });
                }}
              >
                New
              </button>
            )}
          </div>

          {op === "gegl:exposure" && (
            <div className="slider-stack">
              <StudioSlider
                id="exp-stops"
                label="Exposure"
                min={-3.0}
                max={3.0}
                step={0.05}
                defaultValue={0}
                trackGradient={GRADIENT_LUMA}
                value={Number(props.exposure ?? 0)}
                formatValue={(v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)} EV`}
                disabled={busy}
                onChange={(v) => updateProp({ exposure: v })}
              />
              <StudioSlider
                id="exp-black"
                label="Black Level"
                min={-0.1}
                max={0.1}
                step={0.005}
                defaultValue={0}
                trackGradient={GRADIENT_SHADOWS}
                value={Number(props.blackLevel ?? 0)}
                formatValue={(v) => v.toFixed(3)}
                disabled={busy}
                onChange={(v) => updateProp({ blackLevel: v })}
              />
            </div>
          )}

          {op === "gegl:brightness-contrast" && (
            <div className="slider-stack">
              <StudioSlider
                id="bc-bright"
                label="Brightness"
                min={-1}
                max={1}
                step={0.02}
                defaultValue={0}
                value={Number(props.brightness ?? 0)}
                formatValue={(v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}`}
                disabled={busy}
                onChange={(v) => updateProp({ brightness: v })}
              />
              <StudioSlider
                id="bc-contrast"
                label="Contrast"
                min={0}
                max={2}
                step={0.02}
                defaultValue={1}
                value={Number(props.contrast ?? 1)}
                formatValue={(v) => `${Math.round((v - 1) * 100)}%`}
                disabled={busy}
                onChange={(v) => updateProp({ contrast: v })}
              />
            </div>
          )}

          {op === "gegl:saturation" && (
            <div className="slider-stack">
              <StudioSlider
                id="sat-scale"
                label="Saturation"
                min={0}
                max={2}
                step={0.02}
                defaultValue={1}
                trackGradient={GRADIENT_CHROMA}
                value={Number(props.scale ?? 1)}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                disabled={busy}
                onChange={(v) => updateProp({ scale: v })}
              />
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" className="pill-toggle" onClick={() => updateProp({ scale: 0 })}>
                  Desaturate (0%)
                </button>
                <button type="button" className="pill-toggle" onClick={() => updateProp({ scale: 1.35 })}>
                  Vivid (135%)
                </button>
              </div>
            </div>
          )}

          {op === "gegl:mono-mixer" && (
            <div className="slider-stack">
              <StudioSlider
                id="bw-red"
                label="Red Channel"
                min={-1}
                max={2}
                step={0.02}
                defaultValue={0.35}
                value={Number(props.red ?? 0.35)}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                disabled={busy}
                onChange={(v) => updateProp({ red: v })}
              />
              <StudioSlider
                id="bw-green"
                label="Green Channel"
                min={-1}
                max={2}
                step={0.02}
                defaultValue={0.5}
                value={Number(props.green ?? 0.5)}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                disabled={busy}
                onChange={(v) => updateProp({ green: v })}
              />
              <StudioSlider
                id="bw-blue"
                label="Blue Channel"
                min={-1}
                max={2}
                step={0.02}
                defaultValue={0.15}
                value={Number(props.blue ?? 0.15)}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                disabled={busy}
                onChange={(v) => updateProp({ blue: v })}
              />
            </div>
          )}

          {op === "gegl:invert-gamma" && (
            <p className="field-hint">
              Non-destructively inverts all RGB tones on this layer (⌘I).
            </p>
          )}

          {op === "gimp:posterize" && (
            <div className="slider-stack">
              <StudioSlider
                id="post-levels"
                label="Posterize Levels"
                min={2}
                max={32}
                step={1}
                defaultValue={6}
                value={Number(props.levels ?? 6)}
                formatValue={(v) => `${Math.round(v)}`}
                disabled={busy}
                onChange={(v) => updateProp({ levels: Math.round(v) })}
              />
            </div>
          )}

          {op === "gimp:threshold" && (
            <div className="slider-stack">
              <StudioSlider
                id="thr-low"
                label="Black Cutoff"
                min={0}
                max={1}
                step={0.01}
                defaultValue={0.5}
                value={Number(props.low ?? 0.5)}
                formatValue={(v) => `${Math.round(v * 255)}`}
                disabled={busy}
                onChange={(v) => updateProp({ low: v })}
              />
              <StudioSlider
                id="thr-high"
                label="White Cutoff"
                min={0}
                max={1}
                step={0.01}
                defaultValue={1}
                value={Number(props.high ?? 1)}
                formatValue={(v) => `${Math.round(v * 255)}`}
                disabled={busy}
                onChange={(v) => updateProp({ high: v })}
              />
            </div>
          )}

          {op === "gegl:motion-blur-linear" && (
            <div className="slider-stack">
              <StudioSlider
                id="mb-len"
                label="Distance"
                min={0}
                max={200}
                step={1}
                defaultValue={16}
                unit=" px"
                value={Number(props.length ?? 16)}
                disabled={busy}
                onChange={(v) => updateProp({ length: v })}
              />
              <StudioSlider
                id="mb-angle"
                label="Angle"
                min={-180}
                max={180}
                step={1}
                defaultValue={0}
                unit="°"
                value={Number(props.angle ?? 0)}
                disabled={busy}
                onChange={(v) => updateProp({ angle: v })}
              />
            </div>
          )}

          {op === "gegl:high-pass" && (
            <div className="slider-stack">
              <StudioSlider
                id="hp-std"
                label="Radius"
                min={0.5}
                max={60}
                step={0.5}
                defaultValue={4}
                unit=" px"
                value={Number(props.stdDev ?? 4)}
                disabled={busy}
                onChange={(v) => updateProp({ stdDev: v })}
              />
              <StudioSlider
                id="hp-contrast"
                label="Contrast"
                min={0}
                max={4}
                step={0.1}
                defaultValue={1.2}
                value={Number(props.contrast ?? 1.2)}
                formatValue={(v) => `${v.toFixed(1)}×`}
                disabled={busy}
                onChange={(v) => updateProp({ contrast: v })}
              />
            </div>
          )}

          {op === "gegl:median-blur" && (
            <div className="slider-stack">
              <select className="select-input" aria-label="Neighborhood filter" disabled={busy}
                value={[0, 50, 100].includes(Number(props.percentile ?? 50)) ? String(props.percentile ?? 50) : "custom"}
                onChange={(e) => updateProp({ percentile: Number(e.target.value) })}>
                <option value="0">Minimum</option>
                <option value="50">Median</option>
                <option value="100">Maximum</option>
                <option value="custom" disabled>Custom percentile</option>
              </select>
              <StudioSlider
                id="med-rad"
                label="Radius"
                min={0}
                max={50}
                step={1}
                defaultValue={2}
                unit=" px"
                value={Number(props.radius ?? 2)}
                disabled={busy}
                onChange={(v) => updateProp({ radius: Math.round(v) })}
              />
              <StudioSlider
                id="med-pct"
                label="Percentile"
                min={0}
                max={100}
                step={1}
                defaultValue={50}
                unit="%"
                value={Number(props.percentile ?? 50)}
                disabled={busy}
                onChange={(v) => updateProp({ percentile: v })}
              />
            </div>
          )}

          {op === "gegl:noise-rgb" && (
            <div className="slider-stack">
              <StudioSlider
                id="noise-amt"
                label="Grain Amount"
                min={0}
                max={0.6}
                step={0.01}
                defaultValue={0.08}
                value={Number(props.red ?? 0.08)}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                disabled={busy}
                onChange={(v) => updateProp({ red: v, green: v, blue: v, alpha: 0 })}
              />
            </div>
          )}

          {op === "gegl:pixelize" && (
            <div className="slider-stack">
              <StudioSlider
                id="pix-size"
                label="Cell Size"
                min={1}
                max={256}
                step={1}
                defaultValue={12}
                unit=" px"
                value={Number(props.sizeX ?? 12)}
                disabled={busy}
                onChange={(v) => updateProp({ sizeX: Math.round(v), sizeY: Math.round(v) })}
              />
            </div>
          )}

          {op === "gegl:lens-distortion" && (
            <div className="slider-stack">
              <StudioSlider
                id="lens-main"
                label="Distortion"
                min={-60}
                max={60}
                step={1}
                defaultValue={12}
                value={Number(props.main ?? 12)}
                disabled={busy}
                onChange={(v) => updateProp({ main: v })}
              />
              <StudioSlider
                id="lens-zoom"
                label="Zoom"
                min={-40}
                max={40}
                step={1}
                defaultValue={0}
                value={Number(props.zoom ?? 0)}
                disabled={busy}
                onChange={(v) => updateProp({ zoom: v })}
              />
            </div>
          )}

          {op === "gegl:color-temperature" && (
            <div className="slider-stack">
              <StudioSlider
                id="wb-intended"
                label="Temperature"
                min={2000}
                max={14000}
                step={50}
                defaultValue={6500}
                trackGradient={GRADIENT_TEMP}
                value={Number(props.intendedTemperature ?? props.intendedTemp ?? 6500)}
                formatValue={(v) => `${Math.round(v)}K`}
                disabled={busy}
                onChange={(v) => updateProp({ intendedTemperature: v })}
              />
              <StudioSlider
                id="wb-original"
                label="Source White"
                min={2000}
                max={14000}
                step={50}
                defaultValue={6500}
                compact
                value={Number(props.originalTemperature ?? props.originalTemp ?? 6500)}
                formatValue={(v) => `${Math.round(v)}K`}
                disabled={busy}
                onChange={(v) => updateProp({ originalTemperature: v })}
              />
            </div>
          )}

          {op === "gegl:hue-chroma" && (
            <div className="slider-stack">
              <StudioSlider
                id="hsl-hue"
                label="Hue Shift"
                min={-180}
                max={180}
                step={1}
                defaultValue={0}
                trackGradient={GRADIENT_HUE}
                value={Number(props.hue ?? 0)}
                formatValue={(v) => `${v >= 0 ? "+" : ""}${Math.round(v)}°`}
                disabled={busy}
                onChange={(v) => updateProp({ hue: v })}
              />
              <StudioSlider
                id="hsl-chroma"
                label="Saturation"
                min={-100}
                max={100}
                step={1}
                defaultValue={0}
                trackGradient={GRADIENT_CHROMA}
                value={Number(props.chroma ?? 0)}
                formatValue={(v) => `${v >= 0 ? "+" : ""}${Math.round(v)}`}
                disabled={busy}
                onChange={(v) => updateProp({ chroma: v })}
              />
              <StudioSlider
                id="hsl-lightness"
                label="Lightness"
                min={-100}
                max={100}
                step={1}
                defaultValue={0}
                trackGradient={GRADIENT_LUMA}
                value={Number(props.lightness ?? 0)}
                formatValue={(v) => `${v >= 0 ? "+" : ""}${Math.round(v)}`}
                disabled={busy}
                onChange={(v) => updateProp({ lightness: v })}
              />
            </div>
          )}

          {op === "gegl:shadows-highlights" && (
            <div className="slider-stack">
              <StudioSlider
                id="sh-shadows"
                label="Shadows"
                min={-100}
                max={100}
                step={1}
                defaultValue={0}
                trackGradient={GRADIENT_SHADOWS}
                value={Number(props.shadows ?? 0)}
                formatValue={(v) => `${v >= 0 ? "+" : ""}${Math.round(v)}`}
                disabled={busy}
                onChange={(v) => updateProp({ shadows: v })}
              />
              <StudioSlider
                id="sh-highlights"
                label="Highlights"
                min={-100}
                max={100}
                step={1}
                defaultValue={0}
                trackGradient={GRADIENT_HIGHLIGHTS}
                value={Number(props.highlights ?? 0)}
                formatValue={(v) => `${v >= 0 ? "+" : ""}${Math.round(v)}`}
                disabled={busy}
                onChange={(v) => updateProp({ highlights: v })}
              />
              <StudioSlider
                id="sh-radius"
                label="Tone Radius"
                min={5}
                max={250}
                step={1}
                defaultValue={100}
                unit=" px"
                compact
                value={Number(props.radius ?? 100)}
                disabled={busy}
                onChange={(v) => updateProp({ radius: v })}
              />
            </div>
          )}

          {op === "gegl:gaussian-blur" && (
            <div className="slider-stack">
              <StudioSlider
                id="blur-std-x"
                label={linkedBlur ? "Radius" : "Radius X"}
                min={0}
                max={40}
                step={0.5}
                defaultValue={4.5}
                unit=" px"
                value={Number(props.stdDevX ?? 4.5)}
                disabled={busy}
                onChange={(v) =>
                  updateProp(linkedBlur ? { stdDevX: v, stdDevY: v } : { stdDevX: v })
                }
              />
              {!linkedBlur && (
                <StudioSlider
                  id="blur-std-y"
                  label="Radius Y"
                  min={0}
                  max={40}
                  step={0.5}
                  defaultValue={4.5}
                  unit=" px"
                  value={Number(props.stdDevY ?? 4.5)}
                  disabled={busy}
                  onChange={(v) => updateProp({ stdDevY: v })}
                />
              )}
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={linkedBlur}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setLinkedBlur(next);
                    if (next) updateProp({ stdDevY: Number(props.stdDevX ?? 4.5) });
                  }}
                />
                Link X / Y radius
              </label>
            </div>
          )}

          {(op === "gimp:levels" || op === "gegl:levels") && (() => {
            const advanced = op === "gimp:levels";
            const channel = advanced ? levelsChannel : "value";
            const row = channel === "value" ? props : props.levelChannels?.[channel] ?? {};
            const inLow = Math.round((row.inLow ?? 0) * 255);
            const inHigh = Math.round((row.inHigh ?? 1) * 255);
            const gamma = row.gamma ?? 1;
            const histArr = histogram?.[channel] ?? [];
            const tint = { value: "#91bfff", red: "#ff665a", green: "#43d692", blue: "#568eff" }[channel];
            const setRow = (patch: LevelsSettings) => {
              if (channel === "value") updateProp({ ...patch });
              else updateProp({ levelChannels: { ...props.levelChannels, [channel]: { ...row, ...patch } } });
            };
            const maxBin = Math.max(1, ...histArr);
            const LW = 220;
            const LH = 48;
            return (
              <div className="slider-stack">
                {advanced && (
                  <div className="control-row">
                    <label htmlFor="levels-channel" className="field-label">Channel</label>
                    <select aria-label="Levels channel" id="levels-channel" className="select-input" value={channel}
                      disabled={busy} onChange={(e) => setLevelsChannel(e.target.value as typeof levelsChannel)}>
                      <option value="value">RGB</option>
                      <option value="red">Red</option>
                      <option value="green">Green</option>
                      <option value="blue">Blue</option>
                    </select>
                    <button type="button" className="text-btn" disabled={busy} title="Reset this channel"
                      onClick={() => setRow({ inLow: 0, inHigh: 1, gamma: 1, outLow: 0, outHigh: 1 })}>Reset</button>
                  </div>
                )}
                {histArr.length > 0 && (
                  <svg
                    className="levels-hist-svg"
                    viewBox={`0 0 ${LW} ${LH}`}
                    aria-hidden="true"
                  >
                    {histArr.map((count, i) => {
                      const bw = LW / histArr.length;
                      const bh = (Math.log1p(count) / Math.log1p(maxBin)) * (LH - 4);
                      return (
                        <rect
                          key={i}
                          x={i * bw}
                          y={LH - bh}
                          width={Math.max(0.8, bw)}
                          height={bh}
                          fill={tint} fillOpacity={0.5}
                        />
                      );
                    })}
                    <line
                      x1={inLow * LW / 255}
                      y1={0}
                      x2={inLow * LW / 255}
                      y2={LH}
                      stroke="#60a5fa"
                      strokeWidth={1.5}
                    />
                    <line
                      x1={inHigh * LW / 255}
                      y1={0}
                      x2={inHigh * LW / 255}
                      y2={LH}
                      stroke="#f8fafc"
                      strokeWidth={1.5}
                    />
                    {advanced && <line x1={(inLow + (inHigh - inLow) * (0.5 ** gamma)) * LW / 255}
                      x2={(inLow + (inHigh - inLow) * (0.5 ** gamma)) * LW / 255}
                      y1={0} y2={LH} stroke="currentColor" strokeDasharray="3 2" />}
                  </svg>
                )}
                <StudioSlider id="lvl-in-low" label="In Black" min={0} max={254} step={1}
                  defaultValue={0} trackGradient={GRADIENT_SHADOWS} value={inLow} disabled={busy}
                  onChange={(v) => setRow({ inLow: Math.min(v, inHigh - 1) / 255 })} />
                {advanced && <StudioSlider id="lvl-gamma" label="Gamma" min={0.1} max={10} step={0.01}
                  defaultValue={1} value={gamma} formatValue={(v) => v.toFixed(2)} disabled={busy}
                  onChange={(v) => setRow({ gamma: v })} />}
                <StudioSlider id="lvl-in-high" label="In White" min={1} max={255} step={1}
                  defaultValue={255} trackGradient={GRADIENT_HIGHLIGHTS} value={inHigh} disabled={busy}
                  onChange={(v) => setRow({ inHigh: Math.max(v, inLow + 1) / 255 })} />
                <StudioSlider id="lvl-out-low" label="Out Black" min={0} max={255} step={1}
                  defaultValue={0} compact value={Math.round((row.outLow ?? 0) * 255)} disabled={busy}
                  onChange={(v) => setRow({ outLow: v / 255 })} />
                <StudioSlider id="lvl-out-high" label="Out White" min={0} max={255} step={1}
                  defaultValue={255} compact value={Math.round((row.outHigh ?? 1) * 255)} disabled={busy}
                  onChange={(v) => setRow({ outHigh: v / 255 })} />
              </div>
            );
          })()}

          {op === "gegl:dropshadow" && (
            <div className="slider-stack">
              <div className="typo-dual-sliders">
                <StudioSlider
                  id="ds-x"
                  label="Offset X"
                  min={-60}
                  max={60}
                  step={1}
                  defaultValue={8}
                  unit=" px"
                  compact
                  value={Number(props.x ?? 8)}
                  disabled={busy}
                  onChange={(v) => updateProp({ x: v })}
                />
                <StudioSlider
                  id="ds-y"
                  label="Offset Y"
                  min={-60}
                  max={60}
                  step={1}
                  defaultValue={10}
                  unit=" px"
                  compact
                  value={Number(props.y ?? 10)}
                  disabled={busy}
                  onChange={(v) => updateProp({ y: v })}
                />
              </div>
              <StudioSlider
                id="ds-radius"
                label="Softness"
                min={0}
                max={64}
                step={0.5}
                defaultValue={16}
                unit=" px"
                value={Number(props.radius ?? 16)}
                disabled={busy}
                onChange={(v) => updateProp({ radius: v })}
              />
              <StudioSlider
                id="ds-opacity"
                label="Opacity"
                min={0}
                max={1.5}
                step={0.02}
                defaultValue={0.55}
                value={Number(props.opacity ?? 0.55)}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                disabled={busy}
                onChange={(v) => updateProp({ opacity: v })}
              />
            </div>
          )}

          {op === "gegl:unsharp-mask" && (
            <div className="slider-stack">
              <StudioSlider
                id="usm-dev"
                label="Radius"
                min={0.1}
                max={25}
                step={0.1}
                defaultValue={3.0}
                unit=" px"
                value={Number(props.stdDev ?? 3.0)}
                disabled={busy}
                onChange={(v) => updateProp({ stdDev: v })}
              />
              <StudioSlider
                id="usm-scale"
                label="Amount"
                min={0}
                max={5}
                step={0.05}
                defaultValue={0.8}
                value={Number(props.scale ?? 0.8)}
                disabled={busy}
                onChange={(v) => updateProp({ scale: v })}
              />
              <StudioSlider
                id="usm-thresh"
                label="Threshold"
                min={0}
                max={0.5}
                step={0.01}
                defaultValue={0}
                compact
                value={Number(props.threshold ?? 0)}
                disabled={busy}
                onChange={(v) => updateProp({ threshold: v })}
              />
            </div>
          )}

          {op === "gegl:vignette" && (
            <div className="slider-stack">
              <StudioSlider
                id="vig-radius"
                label="Aperture Radius"
                min={0.2}
                max={2.4}
                step={0.02}
                defaultValue={1.05}
                trackGradient={GRADIENT_SHADOWS}
                value={Number(props.radius ?? 1.05)}
                disabled={busy}
                onChange={(v) => updateProp({ radius: v })}
              />
              <StudioSlider
                id="vig-softness"
                label="Feather"
                min={0.05}
                max={1.0}
                step={0.02}
                defaultValue={0.72}
                value={Number(props.softness ?? 0.72)}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                disabled={busy}
                onChange={(v) => updateProp({ softness: v })}
              />
              <StudioSlider
                id="vig-gamma"
                label="Falloff"
                min={0.5}
                max={4.5}
                step={0.05}
                defaultValue={2.0}
                compact
                value={Number(props.gamma ?? 2.0)}
                disabled={busy}
                onChange={(v) => updateProp({ gamma: v })}
              />
            </div>
          )}

          {op === "gimp:curves" && (() => {
            const pts: Array<[number, number]> =
              Array.isArray(props.points) && props.points.length >= 2
                ? (props.points as Array<[number, number]>)
                : DEFAULT_CURVE;
            const ch = (props.channel as "value" | "red" | "green" | "blue") ?? "value";
            const histArr =
              histogram
                ? ch === "red"
                  ? histogram.red
                  : ch === "green"
                  ? histogram.green
                  : ch === "blue"
                  ? histogram.blue
                  : histogram.value
                : [];
            const maxBin = Math.max(1, ...histArr);
            const W = 220;
            const H = 136;

            const curveChannels = {
              ...(props.channels as Partial<Record<"value" | RgbChannel, Array<[number, number]>>> | undefined),
              [ch]: pts,
            };
            const commitCurvePoints = (
              nextChannel: "value" | "red" | "green" | "blue",
              nextPts: Array<[number, number]>
            ) => {
              updateProp({ channel: nextChannel, points: nextPts, channels: { ...curveChannels, [nextChannel]: nextPts } });
            };

            const deletePointAt = (idx: number) => {
              if (idx <= 0 || idx >= pts.length - 1 || pts.length <= 2) return;
              const next = pts.filter((_, i) => i !== idx);
              setDragPtIdx(null);
              setSelectedPtIdx(null);
              commitCurvePoints(ch, next);
            };

            const handleSvgPointer = (
              ev: React.PointerEvent<SVGSVGElement>,
              isDown: boolean
            ) => {
              const rect = ev.currentTarget.getBoundingClientRect();
              const rawNx = (ev.clientX - rect.left) / rect.width;
              const rawNy = 1 - (ev.clientY - rect.top) / rect.height;
              const nx = Math.max(0, Math.min(1, rawNx));
              const ny = Math.max(0, Math.min(1, rawNy));
              if (isDown) {
                let nearest = -1;
                let bestD = 0.08;
                pts.forEach(([px, py], idx) => {
                  const d = Math.hypot(px - nx, py - ny);
                  if (d < bestD) {
                    bestD = d;
                    nearest = idx;
                  }
                });
                if (ev.button === 2) {
                  if (nearest > 0 && nearest < pts.length - 1) {
                    ev.preventDefault();
                    deletePointAt(nearest);
                  }
                  return;
                }
                if (nearest >= 0) {
                  setDragPtIdx(nearest);
                  setSelectedPtIdx(nearest);
                  ev.currentTarget.setPointerCapture(ev.pointerId);
                  return;
                }
                if (pts.length < 16) {
                  const next = [...pts, [nx, ny] as [number, number]].sort(
                    (a, b) => a[0] - b[0]
                  );
                  const addedIdx = next.findIndex((p) => p[0] === nx && p[1] === ny);
                  setDragPtIdx(addedIdx);
                  setSelectedPtIdx(addedIdx);
                  commitCurvePoints(ch, next);
                  ev.currentTarget.setPointerCapture(ev.pointerId);
                }
              } else if (dragPtIdx !== null) {
                // Dragging an interior point far outside the curve box deletes it (Photoshop parity!)
                const outsidePx = Math.max(
                  rect.left - ev.clientX,
                  ev.clientX - rect.right,
                  rect.top - ev.clientY,
                  ev.clientY - rect.bottom
                );
                if (dragPtIdx > 0 && dragPtIdx < pts.length - 1 && outsidePx > 26) {
                  deletePointAt(dragPtIdx);
                  return;
                }
                const next = pts.map((p, idx): [number, number] => {
                  if (idx !== dragPtIdx) return p;
                  const lo = idx === 0 ? 0 : pts[idx - 1][0] + 0.02;
                  const hi = idx === pts.length - 1 ? 1 : pts[idx + 1][0] - 0.02;
                  return [Math.max(lo, Math.min(hi, nx)), ny];
                });
                commitCurvePoints(ch, next);
              }
            };

            const splinePath = buildMonotoneSplinePath(pts, W, H);
            const curveStroke =
              ch === "red"
                ? "#f87171"
                : ch === "green"
                ? "#4ade80"
                : ch === "blue"
                ? "#60a5fa"
                : "#64A8FF";

            return (
              <div className="curves-editor">
                <div className="control-row" style={{ marginBottom: 6 }}>
                  <label htmlFor="curve-chan" className="field-label">
                    Channel
                  </label>
                  <select
                    id="curve-chan"
                    className="select-input"
                    value={ch}
                    onChange={(e) => {
                      const nextCh = e.target.value as "value" | "red" | "green" | "blue";
                      const savedPts = curveChannels[nextCh] ?? [
                        [0, 0],
                        [1, 1],
                      ];
                      setSelectedPtIdx(null);
                      commitCurvePoints(nextCh, savedPts);
                    }}
                  >
                    <option value="value">Value (Luma)</option>
                    <option value="red">Red</option>
                    <option value="green">Green</option>
                    <option value="blue">Blue</option>
                  </select>
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => {
                      setSelectedPtIdx(null);
                      commitCurvePoints(ch, [
                        [0, 0],
                        [1, 1],
                      ]);
                    }}
                  >
                    Reset
                  </button>
                </div>

                <svg
                  className="curves-svg"
                  viewBox={`0 0 ${W} ${H}`}
                  tabIndex={0}
                  role="application"
                  aria-label="Curves control point graph — click to add, drag outside or right-click/Backspace to delete points"
                  onContextMenu={(e) => e.preventDefault()}
                  onKeyDown={(e) => {
                    if (
                      (e.key === "Backspace" || e.key === "Delete") &&
                      selectedPtIdx !== null
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      deletePointAt(selectedPtIdx);
                    }
                  }}
                  onPointerDown={(e) => handleSvgPointer(e, true)}
                  onPointerMove={(e) => handleSvgPointer(e, false)}
                  onPointerUp={() => setDragPtIdx(null)}
                  onPointerCancel={() => setDragPtIdx(null)}
                >
                  {histArr.length > 0 &&
                    histArr.map((count, i) => {
                      const bw = W / histArr.length;
                      const bh = (Math.log1p(count) / Math.log1p(maxBin)) * (H - 4);
                      return (
                        <rect
                          key={i}
                          x={i * bw}
                          y={H - bh}
                          width={Math.max(0.8, bw)}
                          height={bh}
                          fill="rgba(145, 191, 255, 0.24)"
                        />
                      );
                    })}
                  <line
                    x1={0}
                    y1={H}
                    x2={W}
                    y2={0}
                    stroke="var(--border-default)"
                    strokeDasharray="3 3"
                  />
                  <path
                    fill="none"
                    stroke={curveStroke}
                    strokeWidth={2}
                    strokeLinecap="round"
                    d={splinePath}
                  />
                  {pts.map(([x, y], idx) => (
                    <circle
                      key={idx}
                      cx={x * W}
                      cy={(1 - y) * H}
                      r={idx === dragPtIdx || idx === selectedPtIdx ? 5.5 : 4.5}
                      fill={
                        idx === dragPtIdx || idx === selectedPtIdx
                          ? "#FFFFFF"
                          : curveStroke
                      }
                      stroke="#141820"
                      strokeWidth={1.5}
                    />
                  ))}
                </svg>
                <div className="meta-dim tabular" style={{ marginTop: 4 }}>
                  {pts.length} pts · Drag off or right-click/⌫ to remove
                </div>
              </div>
            );
          })()}

          {op === "gimp:color-balance" && (() => {
            const activeRange = (props.range ?? "midtones") as "shadows" | "midtones" | "highlights";
            const defaultRanges = {
              shadows: { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 },
              midtones: { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 },
              highlights: { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 },
            };
            const currentRanges = {
              shadows: { ...defaultRanges.shadows, ...(props.ranges?.shadows ?? {}) },
              midtones: { ...defaultRanges.midtones, ...(props.ranges?.midtones ?? {}) },
              highlights: { ...defaultRanges.highlights, ...(props.ranges?.highlights ?? {}) },
            };
            const cr = Number(props.cyanRed ?? currentRanges[activeRange].cyanRed ?? 0);
            const mg = Number(props.magentaGreen ?? currentRanges[activeRange].magentaGreen ?? 0);
            const yb = Number(props.yellowBlue ?? currentRanges[activeRange].yellowBlue ?? 0);
            const preserveLum = props.preserveLuminosity !== false;

            const setRangeValue = (
              field: "cyanRed" | "magentaGreen" | "yellowBlue",
              val: number
            ) => {
              const nextRanges = {
                ...currentRanges,
                [activeRange]: {
                  cyanRed: cr,
                  magentaGreen: mg,
                  yellowBlue: yb,
                  [field]: val,
                },
              };
              updateProp({
                range: activeRange,
                cyanRed: nextRanges[activeRange].cyanRed,
                magentaGreen: nextRanges[activeRange].magentaGreen,
                yellowBlue: nextRanges[activeRange].yellowBlue,
                preserveLuminosity: preserveLum,
                ranges: nextRanges,
              });
            };

            const selectRange = (nextRange: "shadows" | "midtones" | "highlights") => {
              const savedRanges = {
                ...currentRanges,
                [activeRange]: { cyanRed: cr, magentaGreen: mg, yellowBlue: yb },
              };
              const target = savedRanges[nextRange];
              updateProp({
                range: nextRange,
                cyanRed: target.cyanRed,
                magentaGreen: target.magentaGreen,
                yellowBlue: target.yellowBlue,
                preserveLuminosity: preserveLum,
                ranges: savedRanges,
              });
            };

            return (
              <div className="filter-sliders">
                <div className="control-row" style={{ gap: 4, marginBottom: 8 }}>
                  {(["shadows", "midtones", "highlights"] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      className={`btn btn-xs ${activeRange === r ? "btn-primary" : ""}`}
                      style={{ flex: 1, textTransform: "capitalize" }}
                      disabled={busy}
                      onClick={() => selectRange(r)}
                    >
                      {r}
                    </button>
                  ))}
                </div>
                <StudioSlider
                  label="Cyan ↔ Red"
                  min={-1}
                  max={1}
                  step={0.01}
                  formatValue={(v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}`}
                  defaultValue={0}
                  value={cr}
                  trackGradient="linear-gradient(90deg, #22D3EE 0%, #64748B 50%, #F43F5E 100%)"
                  disabled={busy}
                  onChange={(v) => setRangeValue("cyanRed", v)}
                />
                <StudioSlider
                  label="Magenta ↔ Green"
                  min={-1}
                  max={1}
                  step={0.01}
                  formatValue={(v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}`}
                  defaultValue={0}
                  value={mg}
                  trackGradient="linear-gradient(90deg, #E879F9 0%, #64748B 50%, #34D399 100%)"
                  disabled={busy}
                  onChange={(v) => setRangeValue("magentaGreen", v)}
                />
                <StudioSlider
                  label="Yellow ↔ Blue"
                  min={-1}
                  max={1}
                  step={0.01}
                  formatValue={(v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}`}
                  defaultValue={0}
                  value={yb}
                  trackGradient="linear-gradient(90deg, #FACC15 0%, #64748B 50%, #3B82F6 100%)"
                  disabled={busy}
                  onChange={(v) => setRangeValue("yellowBlue", v)}
                />
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    marginTop: 6,
                    fontSize: 11.5,
                    color: "var(--text-secondary)",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={preserveLum}
                    disabled={busy}
                    onChange={(e) =>
                      updateProp({
                        range: activeRange,
                        cyanRed: cr,
                        magentaGreen: mg,
                        yellowBlue: yb,
                        preserveLuminosity: e.target.checked,
                        ranges: currentRanges,
                      })
                    }
                  />
                  Preserve luminosity
                </label>
              </div>
            );
          })()}

          {op === "gegl:bloom" && (
            <div className="filter-sliders">
              <StudioSlider label="Strength" value={Number(props.strength ?? 45)} min={0} max={100} step={1} unit="%" onChange={(v) => updateProp({ strength: v })} />
              <StudioSlider label="Threshold" value={Number(props.threshold ?? 50)} min={0} max={100} step={1} unit="%" onChange={(v) => updateProp({ threshold: v })} />
              <StudioSlider label="Radius" value={Number(props.radius ?? 18)} min={0} max={100} step={1} unit="px" onChange={(v) => updateProp({ radius: v })} />
              <StudioSlider label="Softness" value={Number(props.softness ?? 25)} min={0} max={100} step={1} unit="%" onChange={(v) => updateProp({ softness: v })} />
            </div>
          )}

          {op === "gegl:noise-reduction" && (
            <div className="filter-sliders">
              <StudioSlider label="Strength (Iterations)" value={Number(props.iterations ?? 4)} min={0} max={32} step={1} onChange={(v) => updateProp({ iterations: Math.round(v) })} />
            </div>
          )}

          {op === "gegl:focus-blur" && (
            <div className="filter-sliders">
              <StudioSlider label="Blur Amount" value={Number(props.blurRadius ?? 14)} min={0} max={80} step={0.5} unit="px" onChange={(v) => updateProp({ blurRadius: v })} />
              <StudioSlider label="Clear Zone Radius" value={Number(props.radius ?? 0.45)} min={0.05} max={1.5} step={0.01} onChange={(v) => updateProp({ radius: v })} />
              <StudioSlider label="Focal Sharpness" value={Number(props.focus ?? 0.3)} min={0} max={1} step={0.01} onChange={(v) => updateProp({ focus: v })} />
              <StudioSlider label="Center X" value={Number(props.x ?? 0.5)} min={0} max={1} step={0.01} onChange={(v) => updateProp({ x: v })} />
              <StudioSlider label="Center Y" value={Number(props.y ?? 0.5)} min={0} max={1} step={0.01} onChange={(v) => updateProp({ y: v })} />
            </div>
          )}

          <div data-guide="effect-preview" className="blur-actions" style={{ marginTop: 8 }}>
            {isPreviewing ? (
              <>
                <div className="btn-group">
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    disabled={!holdCompareSupported}
                    title={
                      holdCompareSupported
                        ? "Hold to compare original"
                        : "Use Split (\\) to compare original for this filter"
                    }
                    onPointerDown={startCompare}
                    onPointerUp={endCompare}
                    onPointerCancel={endCompare}
                    onPointerLeave={endCompare}
                  >
                    Hold
                  </button>
                  {onToggleSplitCompare && (
                    <button
                      type="button"
                      className={`btn btn-ghost btn-xs ${splitCompareActive ? "is-active-chip" : ""}`}
                      aria-pressed={splitCompareActive}
                      title="Before/After Split Wipe (\)"
                      onClick={onToggleSplitCompare}
                    >
                      <SplitHorizontal size={13} aria-hidden="true" />
                      Split
                    </button>
                  )}
                </div>
                <div className="btn-group">
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    disabled={busy}
                    onClick={onAbortPreview}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    disabled={busy}
                    onClick={onCommitPreview}
                  >
                    Apply
                  </button>
                </div>
              </>
            ) : selectedFilter && layer && isSupportedOp(selectedFilter.operation) ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => onReviseFilter(layer.id, selectedFilter.id, props)}
              >
                Update {OP_META[op].label}
              </button>
            ) : layer ? (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy || (previewLayerId !== null && previewLayerId !== layer.id)}
                onClick={() =>
                  onStartPreview(layer.id, op, OP_META[op].label, props)
                }
              >
                Preview {OP_META[op].label}
              </button>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
};
