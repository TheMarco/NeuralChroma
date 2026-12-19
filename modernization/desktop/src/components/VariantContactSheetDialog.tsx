import React, { useEffect, useRef, useState } from "react";
import { ArrowsClockwise, CheckCircle, Sparkle, SquaresFour, X } from "@phosphor-icons/react";
import { layerExportPngBytes } from "../protocol";
import { CopilotStep } from "./AiCopilotDialog";

export interface VisualVariantSpec {
  id: string;
  name: string;
  subtitle: string;
  cssFilter: string;
  vignette: number;
  steps: CopilotStep[];
}

const VARIANT_SETS: Array<{ title: string; variants: VisualVariantSpec[] }> = [
  {
    title: "Cinema & Editorial Grades",
    variants: [
      {
        id: "editorial-warm",
        name: "A · Editorial Warm",
        subtitle: "Kodak Portra 400 + Golden Balance + Soft Vignette",
        cssFilter: "contrast(1.08) saturate(1.14) sepia(0.18) brightness(1.03)",
        vignette: 0.38,
        steps: [
          {
            id: "v-a1",
            label: "3D LUT · Kodak Portra 400",
            detail: "Warm skin tones & golden rolloff",
            action: { kind: "lut", preset: "kodak-portra", strength: 0.85 },
          },
          {
            id: "v-a2",
            label: "Soft Lens Vignette",
            detail: "gegl:vignette",
            action: { kind: "filter", op: "gegl:vignette", name: "Editorial Vignette", properties: { radius: 1.08, softness: 0.78, gamma: 2.0, proportion: 1.0 } },
          },
        ],
      },
      {
        id: "high-key-studio",
        name: "B · High-Key Studio",
        subtitle: "+0.35 EV Lift + Shadow Recovery + Crisp Sharpen",
        cssFilter: "brightness(1.13) contrast(1.09) saturate(1.16)",
        vignette: 0.05,
        steps: [
          {
            id: "v-b1",
            label: "Exposure Lift (+0.35 EV)",
            detail: "gegl:exposure",
            action: { kind: "filter", op: "gegl:exposure", name: "Studio Lift", properties: { exposure: 0.35, blackLevel: 0 } },
          },
          {
            id: "v-b2",
            label: "Lift Shadows",
            detail: "gegl:shadows-highlights",
            action: { kind: "filter", op: "gegl:shadows-highlights", name: "Studio Shadows", properties: { shadows: 28, highlights: -14, whitepoint: 0, radius: 100 } },
          },
          {
            id: "v-b3",
            label: "Crisp Micro-Sharpen",
            detail: "gegl:unsharp-mask",
            action: { kind: "filter", op: "gegl:unsharp-mask", name: "Studio Crisp", properties: { stdDev: 2.0, scale: 0.75, threshold: 0 } },
          },
        ],
      },
      {
        id: "moody-cinema",
        name: "C · Moody Cinema",
        subtitle: "Teal & Orange Split Grade + 35mm Film Grain",
        cssFilter: "contrast(1.22) saturate(1.18) hue-rotate(-8deg) brightness(0.94)",
        vignette: 0.48,
        steps: [
          {
            id: "v-c1",
            label: "3D LUT · Teal & Orange",
            detail: "Blockbuster cinema grade",
            action: { kind: "lut", preset: "teal-orange", strength: 0.88 },
          },
          {
            id: "v-c2",
            label: "35mm Film Grain",
            detail: "gegl:noise-rgb",
            action: { kind: "filter", op: "gegl:noise-rgb", name: "35mm Grain", properties: { red: 0.055, green: 0.055, blue: 0.055, alpha: 0 } },
          },
          {
            id: "v-c3",
            label: "Cinema Vignette",
            detail: "gegl:vignette",
            action: { kind: "filter", op: "gegl:vignette", name: "Cinema Vignette", properties: { radius: 0.96, softness: 0.68, gamma: 2.0, proportion: 1.0 } },
          },
        ],
      },
      {
        id: "silver-noir",
        name: "D · Silver Gelatin Noir",
        subtitle: "High-Contrast Monochrome + Deep Edge Falloff",
        cssFilter: "grayscale(1) contrast(1.34) brightness(0.97)",
        vignette: 0.56,
        steps: [
          {
            id: "v-d1",
            label: "3D LUT · Monochrome Noir",
            detail: "Silver gelatin B&W",
            action: { kind: "lut", preset: "noir-bw", strength: 1.0 },
          },
          {
            id: "v-d2",
            label: "Contrast Punch",
            detail: "gegl:brightness-contrast",
            action: { kind: "filter", op: "gegl:brightness-contrast", name: "Noir Contrast", properties: { brightness: 0.0, contrast: 1.18 } },
          },
          {
            id: "v-d3",
            label: "Deep Noir Vignette",
            detail: "gegl:vignette",
            action: { kind: "filter", op: "gegl:vignette", name: "Noir Vignette", properties: { radius: 0.92, softness: 0.62, gamma: 2.2, proportion: 1.0 } },
          },
        ],
      },
    ],
  },
  {
    title: "Commercial, Social & Vivid Sets",
    variants: [
      {
        id: "velvia-pop",
        name: "A · Fuji Velvia Vivid",
        subtitle: "Deep Saturated Landscapes + Crisp Detail",
        cssFilter: "contrast(1.16) saturate(1.42) brightness(1.01)",
        vignette: 0.22,
        steps: [
          {
            id: "v2-a1",
            label: "3D LUT · Fuji Velvia 50",
            detail: "Saturated punchy color",
            action: { kind: "lut", preset: "fuji-velvia", strength: 0.85 },
          },
          {
            id: "v2-a2",
            label: "Unsharp Mask",
            detail: "gegl:unsharp-mask",
            action: { kind: "filter", op: "gegl:unsharp-mask", name: "Crisp Pop", properties: { stdDev: 2.2, scale: 0.85, threshold: 0 } },
          },
        ],
      },
      {
        id: "dreamy-bloom",
        name: "B · Dreamy Highlight Bloom",
        subtitle: "Warm Halation Glow + Matte Editorial Film",
        cssFilter: "brightness(1.08) contrast(0.95) saturate(1.1) sepia(0.12)",
        vignette: 0.2,
        steps: [
          {
            id: "v2-b1",
            label: "3D LUT · Matte Film",
            detail: "Lifted editorial blacks",
            action: { kind: "lut", preset: "matte-film", strength: 0.78 },
          },
          {
            id: "v2-b2",
            label: "Dreamy Bloom Glow",
            detail: "gegl:bloom",
            action: { kind: "filter", op: "gegl:bloom", name: "Soft Halation", properties: { threshold: 52, softness: 28, radius: 18, strength: 45 } },
          },
        ],
      },
      {
        id: "bleach-drama",
        name: "C · Bleach Bypass Drama",
        subtitle: "Desaturated Gritty Silver Retention + High Contrast",
        cssFilter: "contrast(1.32) saturate(0.55) brightness(0.95)",
        vignette: 0.45,
        steps: [
          {
            id: "v2-c1",
            label: "3D LUT · Bleach Bypass",
            detail: "Silver retention drama",
            action: { kind: "lut", preset: "bleach-bypass", strength: 0.9 },
          },
          {
            id: "v2-c2",
            label: "Cool Slate Balance",
            detail: "gegl:color-temperature",
            action: { kind: "filter", op: "gegl:color-temperature", name: "Cool Slate", properties: { originalTemperature: 6500, intendedTemperature: 5400 } },
          },
        ],
      },
      {
        id: "clean-ecommerce",
        name: "D · Clean Apple Enhance",
        subtitle: "Neural Auto-Enhance + Balanced Neutral Contrast",
        cssFilter: "brightness(1.06) contrast(1.12) saturate(1.12)",
        vignette: 0.0,
        steps: [
          {
            id: "v2-d1",
            label: "Apple ML Auto-Enhance",
            detail: "CoreImage tonal balance",
            action: { kind: "vision", action: "auto-enhance" },
          },
          {
            id: "v2-d2",
            label: "Vibrance Boost",
            detail: "gegl:saturation",
            action: { kind: "filter", op: "gegl:saturation", name: "Clean Color", properties: { scale: 1.14 } },
          },
        ],
      },
    ],
  },
];

interface VariantContactSheetDialogProps {
  open: boolean;
  workerSession: string;
  documentId: string | null;
  incarnation: number | null;
  activeLayerId: string | null;
  onClose: () => void;
  onPromoteVariant: (variant: VisualVariantSpec) => Promise<void>;
}

export const VariantContactSheetDialog: React.FC<VariantContactSheetDialogProps> = ({
  open,
  workerSession,
  documentId,
  incarnation,
  activeLayerId,
  onClose,
  onPromoteVariant,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [setIdx, setSetIdx] = useState(0);
  const [selectedId, setSelectedId] = useState<string>("editorial-warm");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [promoting, setPromoting] = useState(false);

  const activeSet = VARIANT_SETS[setIdx % VARIANT_SETS.length];

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (!open) {
      if (el.open) el.close();
      return;
    }
    if (!el.open) el.showModal();
    setSelectedId(activeSet.variants[0].id);

    let revoked: string | null = null;
    if (documentId && incarnation !== null && activeLayerId) {
      setLoading(true);
      void layerExportPngBytes(documentId, incarnation, workerSession, activeLayerId)
        .then((res) => {
          const blob = new Blob([res.png.slice().buffer], { type: "image/png" });
          const url = URL.createObjectURL(blob);
          revoked = url;
          setPreviewUrl(url);
        })
        .catch(() => {
          setPreviewUrl(null);
        })
        .finally(() => setLoading(false));
    } else {
      setPreviewUrl(null);
    }

    return () => {
      if (revoked) URL.revokeObjectURL(revoked);
    };
  }, [open, workerSession, documentId, incarnation, activeLayerId]);

  if (!open) return null;

  const chosen = activeSet.variants.find((v) => v.id === selectedId) ?? activeSet.variants[0];

  const handlePromote = async () => {
    setPromoting(true);
    try {
      await onPromoteVariant(chosen);
      onClose();
    } finally {
      setPromoting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 820, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="variants-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="variants-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <SquaresFour size={18} weight="duotone" aria-hidden="true" />
          A/B Visual Branching Contact Sheet · {activeSet.title}
        </h2>
        <button type="button" className="icon-btn" aria-label="Close A/B Variant Contact Sheet" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
            Compare 4 live look directions side-by-side. Promoting a winner builds real, 100% non-destructive editable GIMP layers &amp; LUTs.
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={() => {
              const next = (setIdx + 1) % VARIANT_SETS.length;
              setSetIdx(next);
              setSelectedId(VARIANT_SETS[next].variants[0].id);
            }}
          >
            <ArrowsClockwise size={13} aria-hidden="true" /> Switch Look Set
          </button>
        </div>

        <div className="variant-grid">
          {activeSet.variants.map((v) => {
            const isSel = v.id === chosen.id;
            return (
              <button
                key={v.id}
                type="button"
                className={`variant-card ${isSel ? "is-selected" : ""}`}
                onClick={() => setSelectedId(v.id)}
              >
                <div className="variant-thumb-wrap">
                  {previewUrl ? (
                    <img
                      src={previewUrl}
                      alt={v.name}
                      className="variant-thumb-img"
                      style={{ filter: v.cssFilter }}
                    />
                  ) : (
                    <div
                      className="variant-thumb-fallback"
                      style={{ filter: v.cssFilter }}
                    >
                      {loading ? "Rendering layer preview…" : "Live Look Preview"}
                    </div>
                  )}
                  {v.vignette > 0 && (
                    <div
                      className="variant-vignette"
                      style={{
                        background: `radial-gradient(circle, transparent 48%, rgba(0,0,0,${v.vignette}) 100%)`,
                      }}
                    />
                  )}
                  {isSel && (
                    <span className="variant-selected-badge">
                      <CheckCircle size={13} weight="fill" aria-hidden="true" /> Winner
                    </span>
                  )}
                </div>
                <div className="variant-meta">
                  <strong>{v.name}</strong>
                  <span>{v.subtitle}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={promoting || !documentId}
          onClick={() => void handlePromote()}
        >
          <Sparkle size={14} weight="fill" aria-hidden="true" />{" "}
          {promoting ? "Applying Non-Destructive Stack…" : `Promote "${chosen.name}" to Canvas`}
        </button>
      </div>
    </dialog>
  );
};
