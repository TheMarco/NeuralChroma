import React, { useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Sparkle, Trash, X } from "@phosphor-icons/react";
import { type BlendRangePair, type RgbChannel, ImportedLayerStyle, LayerNode, LayerStylesConfig, importAdobeStyles } from "../protocol";

interface LayerStylesDialogProps {
  open: boolean;
  layer: LayerNode | null;
  busy: boolean;
  onClose: () => void;
  onApply: (layerId: string, styles: LayerStylesConfig) => Promise<void>;
}

type StyleTab =
  | "dropShadow"
  | "outerGlow"
  | "stroke"
  | "innerShadow"
  | "innerGlow"
  | "bevel"
  | "colorOverlay"
  | "gradientOverlay";

type BlendIfChannelKey = "gray" | RgbChannel;
type DraftStyles = Required<LayerStylesConfig>;
type BlendIfValue = DraftStyles["blendIf"];

const DEFAULT_BLEND_IF: BlendIfValue = { enabled: false, thisLayer: [0, 0, 255, 255], underlying: [0, 0, 255, 255] };

const BLEND_IF_CHANNEL_OPTIONS: Array<{ value: BlendIfChannelKey; label: string }> = [
  { value: "gray", label: "Gray" },
  { value: "red", label: "Red" },
  { value: "green", label: "Green" },
  { value: "blue", label: "Blue" },
];

const BLEND_IF_RAMPS: Record<BlendIfChannelKey, string> = {
  gray: "linear-gradient(to right,#000,#fff)",
  red: "linear-gradient(to right,#000,#ff0000)",
  green: "linear-gradient(to right,#000,#00ff00)",
  blue: "linear-gradient(to right,#000,#0000ff)",
};

const BLEND_IF_ROW_TITLES: Record<BlendIfChannelKey, { thisLayer: string; underlying: string }> = {
  gray: { thisLayer: "This Layer — Gray luminance", underlying: "Underlying Layer — Gray luminance" },
  red: { thisLayer: "This Layer — Red channel", underlying: "Underlying Layer — Red channel" },
  green: { thisLayer: "This Layer — Green channel", underlying: "Underlying Layer — Green channel" },
  blue: { thisLayer: "This Layer — Blue channel", underlying: "Underlying Layer — Blue channel" },
};

const DEFAULT_STYLES: DraftStyles = {
  globalLightAngle: 135,
  dropShadow: { enabled: false, blur: 18, distance: 10, opacity: 0.55, color: "#000000" },
  outerGlow: { enabled: false, radius: 16, opacity: 0.7, color: "#5EA3FF" },
  stroke: { enabled: false, size: 4, position: "outside", opacity: 1.0, color: "#FFFFFF" },
  innerShadow: { enabled: false, blur: 10, distance: 6, opacity: 0.55, color: "#000000" },
  innerGlow: { enabled: false, radius: 12, opacity: 0.6, color: "#FFFFFF" },
  bevel: { enabled: false, size: 6, opacity: 0.55 },
  colorOverlay: { enabled: false, opacity: 0.5, color: "#3B82F6" },
  gradientOverlay: { enabled: false, opacity: 0.65, angle: 90, startColor: "#3B82F6", endColor: "#A855F7" },
  blendIf: { ...DEFAULT_BLEND_IF, thisLayer: [...DEFAULT_BLEND_IF.thisLayer], underlying: [...DEFAULT_BLEND_IF.underlying] },
};

const BLEND_IF_LABELS = ["Black start", "Black end", "White start", "White end"];
const PRESETS_STORAGE_KEY = "nc-fx.layerStyles.presets.v1";
const PRESET_NAME_MAX = 64;

interface StylePreset {
  name: string;
  styles: DraftStyles;
}

const clampChannel = (v: unknown, fallback: number): number => {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(255, Math.max(0, Math.round(n)));
};

const normalizeBlendRow = (v: unknown): number[] => {
  const defaults = DEFAULT_BLEND_IF.thisLayer;
  if (!Array.isArray(v)) return [...defaults];
  return [0, 1, 2, 3].map((i) => clampChannel((v as unknown[])[i], defaults[i] as number)).sort((a, b) => a - b);
};

const normalizeBlendChannelRows = (v: unknown): BlendRangePair | null => {
  if (!v || typeof v !== "object") return null;
  const rec = v as { thisLayer?: unknown; underlying?: unknown };
  if (!Array.isArray(rec.thisLayer) && !Array.isArray(rec.underlying)) return null;
  return {
    thisLayer: normalizeBlendRow(rec.thisLayer),
    underlying: normalizeBlendRow(rec.underlying),
  };
};

const normalizeBlendIf = (v: unknown): BlendIfValue => {
  const obj = (v ?? {}) as Partial<BlendIfValue>;
  const out: BlendIfValue = {
    enabled: obj.enabled === true,
    thisLayer: normalizeBlendRow(obj.thisLayer),
    underlying: normalizeBlendRow(obj.underlying),
  };
  const rawChannels = obj.channels;
  if (rawChannels && typeof rawChannels === "object") {
    const next: Partial<Record<RgbChannel, BlendRangePair>> = {};
    (["red", "green", "blue"] as const).forEach((c) => {
      const rows = normalizeBlendChannelRows(rawChannels[c]);
      if (rows) next[c] = rows;
    });
    if (Object.keys(next).length > 0) out.channels = next;
  }
  return out;
};

const getBlendRows = (blendIf: BlendIfValue, channel: BlendIfChannelKey): BlendRangePair => {
  if (channel === "gray") return { thisLayer: blendIf.thisLayer, underlying: blendIf.underlying };
  return (
    blendIf.channels?.[channel] ?? {
      thisLayer: [...DEFAULT_BLEND_IF.thisLayer],
      underlying: [...DEFAULT_BLEND_IF.underlying],
    }
  );
};

const buildDraft = (s?: unknown): DraftStyles => {
  const src = (s ?? {}) as Partial<DraftStyles>;
  return {
    globalLightAngle: typeof src.globalLightAngle === "number" && Number.isFinite(src.globalLightAngle) ? src.globalLightAngle : 135,
    dropShadow: { ...DEFAULT_STYLES.dropShadow, ...src.dropShadow },
    outerGlow: { ...DEFAULT_STYLES.outerGlow, ...src.outerGlow },
    stroke: { ...DEFAULT_STYLES.stroke, ...src.stroke },
    innerShadow: { ...DEFAULT_STYLES.innerShadow, ...src.innerShadow },
    innerGlow: { ...DEFAULT_STYLES.innerGlow, ...src.innerGlow },
    bevel: { ...DEFAULT_STYLES.bevel, ...src.bevel },
    colorOverlay: { ...DEFAULT_STYLES.colorOverlay, ...src.colorOverlay },
    gradientOverlay: { ...DEFAULT_STYLES.gradientOverlay, ...src.gradientOverlay },
    blendIf: normalizeBlendIf(src.blendIf),
  };
};

const validatePresetName = (name: string): string | null => {
  const trimmed = name.trim();
  if (!trimmed) return "Enter a preset name";
  if (trimmed.length > PRESET_NAME_MAX) return `Preset name must be ${PRESET_NAME_MAX} characters or fewer`;
  return null;
};

const readStoredPresets = (): { presets: StylePreset[]; error: string | null } => {
  try {
    const raw = localStorage.getItem(PRESETS_STORAGE_KEY);
    if (!raw) return { presets: [], error: null };
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { presets: [], error: "Stored presets were invalid — starting fresh" };
    const presets: StylePreset[] = [];
    for (const entry of parsed) {
      const rec = entry as { name?: unknown; styles?: unknown };
      if (typeof rec?.name !== "string" || !rec.name.trim()) continue;
      try {
        presets.push({ name: rec.name.trim().slice(0, PRESET_NAME_MAX), styles: buildDraft(rec.styles) });
      } catch {
        continue;
      }
    }
    return { presets, error: null };
  } catch {
    return { presets: [], error: "Could not read stored presets" };
  }
};

const STYLE_LABELS: Array<{ id: StyleTab; label: string }> = [
  { id: "dropShadow", label: "Drop Shadow" },
  { id: "outerGlow", label: "Outer Glow" },
  { id: "stroke", label: "Stroke" },
  { id: "innerShadow", label: "Inner Shadow" },
  { id: "innerGlow", label: "Inner Glow" },
  { id: "bevel", label: "Bevel & Emboss" },
  { id: "colorOverlay", label: "Color Overlay" },
  { id: "gradientOverlay", label: "Gradient Overlay" },
];

export const LayerStylesDialog: React.FC<LayerStylesDialogProps> = ({
  open,
  layer,
  busy,
  onClose,
  onApply,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<StyleTab>("dropShadow");
  const [draft, setDraft] = useState<DraftStyles>(DEFAULT_STYLES);
  const [importedAsl, setImportedAsl] = useState<ImportedLayerStyle[]>([]);
  const [aslNote, setAslNote] = useState<string | null>(null);
  const [presets, setPresets] = useState<StylePreset[]>([]);
  const [presetName, setPresetName] = useState("");
  const [presetNote, setPresetNote] = useState<string | null>(null);
  const [blendChannel, setBlendChannel] = useState<BlendIfChannelKey>("gray");
  const blendTrackRefs = useRef<Partial<Record<"thisLayer" | "underlying", HTMLDivElement | null>>>({});
  const blendDragRef = useRef<{ row: "thisLayer" | "underlying"; index: number; pointerId: number } | null>(null);

  const handleImportAsl = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        filters: [{ name: "Photoshop Layer Styles (.asl)", extensions: ["asl"] }],
      });
      if (!picked || Array.isArray(picked)) return;
      const list = await importAdobeStyles(picked);
      setImportedAsl(list);
      if (list[0]) {
        setDraft((prev) => ({ ...buildDraft(list[0].styles), blendIf: prev.blendIf }));
        setAslNote(`Loaded ${list.length} .asl style(s)`);
      }
    } catch (e) {
      setAslNote(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    const { presets: stored, error } = readStoredPresets();
    setPresets(stored);
    if (error) setPresetNote(error);
  }, []);

  const persistPresets = (next: StylePreset[]): boolean => {
    try {
      localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(next));
      return true;
    } catch {
      setPresetNote("Could not save presets (browser storage unavailable or full)");
      return false;
    }
  };

  const handleSavePreset = () => {
    const nameError = validatePresetName(presetName);
    if (nameError) {
      setPresetNote(nameError);
      return;
    }
    const name = presetName.trim();
    const next = [...presets.filter((p) => p.name !== name), { name, styles: buildDraft(draft) }];
    if (!persistPresets(next)) return;
    setPresets(next);
    setPresetNote(`Saved preset “${name}”`);
    setPresetName("");
  };

  const handleDeletePreset = (name: string) => {
    const next = presets.filter((p) => p.name !== name);
    if (!persistPresets(next)) return;
    setPresets(next);
    setPresetNote(`Deleted preset “${name}”`);
  };

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      setDraft(buildDraft(layer?.styles));
      setBlendChannel("gray");
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [open, layer?.id, layer?.styles]);

  if (!open || !layer) return null;

  const updateSection = <K extends StyleTab>(key: K, patch: Partial<DraftStyles[K]>) => {
    setDraft((prev) => ({
      ...prev,
      [key]: { ...prev[key], ...patch },
    }));
  };

  const moveBlendHandle = (
    channel: BlendIfChannelKey,
    row: "thisLayer" | "underlying",
    index: number,
    value: number,
  ) => {
    setDraft((prev) => {
      const fallback = DEFAULT_BLEND_IF.thisLayer[index] as number;
      const ordered = (arr: number[]): number[] => {
        const next = [...arr];
        next[index] = clampChannel(value, fallback);
        // Carry a coincident handle along when moving either endpoint inward.
        for (let i = 0; i < next.length; i++) {
          next[i] = i < index ? Math.min(next[i]!, next[index]!) : Math.max(next[i]!, next[index]!);
        }
        return next;
      };
      if (channel === "gray") {
        return { ...prev, blendIf: { ...prev.blendIf, enabled: true, [row]: ordered(prev.blendIf[row]) } };
      }
      const current = prev.blendIf.channels?.[channel];
      const base: BlendRangePair = current ?? {
        thisLayer: [...DEFAULT_BLEND_IF.thisLayer],
        underlying: [...DEFAULT_BLEND_IF.underlying],
      };
      return {
        ...prev,
        blendIf: {
          ...prev.blendIf,
          enabled: true,
          channels: {
            ...prev.blendIf.channels,
            [channel]: { ...base, [row]: ordered(base[row]) },
          },
        },
      };
    });
  };

  const resetBlendIf = () => {
    const channel = blendChannel;
    setDraft((prev) => {
      if (channel === "gray") {
        return {
          ...prev,
          blendIf: {
            ...prev.blendIf,
            thisLayer: [...DEFAULT_BLEND_IF.thisLayer],
            underlying: [...DEFAULT_BLEND_IF.underlying],
          },
        };
      }
      if (!prev.blendIf.channels?.[channel]) return prev;
      const next = { ...prev.blendIf.channels };
      delete next[channel];
      const blendIf: BlendIfValue =
        Object.keys(next).length > 0
          ? { ...prev.blendIf, channels: next }
          : { enabled: prev.blendIf.enabled, thisLayer: prev.blendIf.thisLayer, underlying: prev.blendIf.underlying };
      return { ...prev, blendIf };
    });
  };

  const resetBlendIfAll = () => {
    setDraft((prev) => ({
      ...prev,
      blendIf: { ...DEFAULT_BLEND_IF, thisLayer: [...DEFAULT_BLEND_IF.thisLayer], underlying: [...DEFAULT_BLEND_IF.underlying] },
    }));
  };

  const blendValueFromClientX = (row: "thisLayer" | "underlying", clientX: number): number | null => {
    const el = blendTrackRefs.current[row];
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const t = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return Math.round(t * 255);
  };

  const handleClearAll = () => {
    setDraft((prev) => ({
      ...buildDraft(),
      globalLightAngle: prev.globalLightAngle,
    }));
    setAslNote("Styles cleared in draft — click Apply Layer Styles to commit");
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 704, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="layer-styles-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="layer-styles-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Sparkle size={17} weight="duotone" aria-hidden="true" />
          Layer Styles (fx) — {layer.name}
        </h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close Layer Styles dialog"
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "grid", gridTemplateColumns: "196px minmax(0, 1fr)", gap: 16, maxHeight: "calc(100vh - 160px)", overflowY: "auto" }}>
        {/* Left FX Checklist */}
        <div style={{ display: "flex", flexDirection: "column", gap: 4, borderRight: "1px solid var(--border-subtle)", paddingRight: 12 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-secondary)", textTransform: "uppercase", marginBottom: 4 }}>
            Effects Stack
          </div>
          {STYLE_LABELS.map((item) => {
            const enabled = draft[item.id].enabled;
            return (
              <div
                key={item.id}
                className={`fx-list-row ${tab === item.id ? "is-selected" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={enabled}
                  aria-label={`Enable ${item.label}`}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    updateSection(item.id, { enabled: e.target.checked } as Partial<DraftStyles[typeof item.id]>);
                    if (e.target.checked) setTab(item.id);
                  }}
                />
                <button
                  type="button"
                  className="fx-list-tab-btn"
                  aria-pressed={tab === item.id}
                  onClick={() => setTab(item.id)}
                >
                  {item.label}
                </button>
              </div>
            );
          })}

          <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--border-subtle)" }}>
            <label className="field-label" style={{ display: "flex", justifyContent: "space-between", fontSize: 11 }}>
              <span>Global Light</span>
              <span className="tabular">{Math.round(draft.globalLightAngle)}°</span>
            </label>
            <input
              type="range"
              min={0}
              max={360}
              value={draft.globalLightAngle}
              onChange={(e) => setDraft((p) => ({ ...p, globalLightAngle: Number(e.target.value) }))}
              style={{ width: "100%" }}
            />
          </div>

          <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--border-subtle)", display: "flex", flexDirection: "column", gap: 6 }}>
            <button type="button" className="btn btn-secondary btn-xs" onClick={() => void handleImportAsl()}>
              <FolderOpen size={11} /> Import .asl Styles…
            </button>
            {aslNote && <span style={{ fontSize: 10.5, color: "var(--accent-blue)" }}>{aslNote}</span>}
            {importedAsl.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 3, maxHeight: 110, overflowY: "auto" }}>
                {importedAsl.map((st, idx) => (
                  <button
                    key={`${st.name}-${idx}`}
                    type="button"
                    className="btn btn-secondary btn-xs"
                    style={{ textAlign: "left", justifyContent: "flex-start" }}
                    onClick={() => {
                      setDraft((prev) => ({ ...buildDraft(st.styles), blendIf: prev.blendIf }));
                    }}
                  >
                    {st.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--border-subtle)", display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-secondary)", textTransform: "uppercase" }}>
              Local Presets
            </div>
            <input
              className="select-input"
              value={presetName}
              maxLength={PRESET_NAME_MAX}
              placeholder="Preset name"
              aria-label="Preset name"
              onChange={(e) => setPresetName(e.target.value)}
            />
            <button type="button" className="btn btn-secondary btn-xs" onClick={handleSavePreset}>
              Save Current as Preset
            </button>
            {presetNote && <span style={{ fontSize: 10.5, color: "var(--accent-blue)" }}>{presetNote}</span>}
            {presets.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 3, maxHeight: 110, overflowY: "auto" }}>
                {presets.map((p) => (
                  <div key={p.name} style={{ display: "flex", gap: 4, alignItems: "center" }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      style={{ flex: 1, textAlign: "left", justifyContent: "flex-start" }}
                      title={`Load preset ${p.name}`}
                      onClick={() => {
                        setDraft(buildDraft(p.styles));
                        setPresetNote(`Loaded preset “${p.name}”`);
                      }}
                    >
                      {p.name}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Delete preset ${p.name}`}
                      title={`Delete preset ${p.name}`}
                      onClick={() => handleDeletePreset(p.name)}
                    >
                      <Trash size={12} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Parameter Editor */}
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <strong style={{ fontSize: 13 }}>{STYLE_LABELS.find((s) => s.id === tab)?.label}</strong>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={draft[tab].enabled}
                onChange={(e) =>
                  updateSection(tab, { enabled: e.target.checked } as Partial<DraftStyles[typeof tab]>)
                }
              />
              Enabled
            </label>
          </div>

          {tab === "dropShadow" && (
            <>
              <div className="form-row-inline">
                <span className="field-label">Color</span>
                <input type="color" value={draft.dropShadow.color} onChange={(e) => updateSection("dropShadow", { color: e.target.value, enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Opacity</span><span className="tabular">{Math.round(draft.dropShadow.opacity * 100)}%</span></label>
                <input type="range" min={0} max={1} step={0.01} value={draft.dropShadow.opacity} onChange={(e) => updateSection("dropShadow", { opacity: Number(e.target.value), enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Distance</span><span className="tabular">{draft.dropShadow.distance} px</span></label>
                <input type="range" min={0} max={100} value={draft.dropShadow.distance} onChange={(e) => updateSection("dropShadow", { distance: Number(e.target.value), enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Blur Size</span><span className="tabular">{draft.dropShadow.blur} px</span></label>
                <input type="range" min={0} max={80} value={draft.dropShadow.blur} onChange={(e) => updateSection("dropShadow", { blur: Number(e.target.value), enabled: true })} />
              </div>
            </>
          )}

          {tab === "outerGlow" && (
            <>
              <div className="form-row-inline">
                <span className="field-label">Glow Color</span>
                <input type="color" value={draft.outerGlow.color} onChange={(e) => updateSection("outerGlow", { color: e.target.value, enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Opacity</span><span className="tabular">{Math.round(draft.outerGlow.opacity * 100)}%</span></label>
                <input type="range" min={0} max={1} step={0.01} value={draft.outerGlow.opacity} onChange={(e) => updateSection("outerGlow", { opacity: Number(e.target.value), enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Spread Radius</span><span className="tabular">{draft.outerGlow.radius} px</span></label>
                <input type="range" min={1} max={80} value={draft.outerGlow.radius} onChange={(e) => updateSection("outerGlow", { radius: Number(e.target.value), enabled: true })} />
              </div>
            </>
          )}

          {tab === "stroke" && (
            <>
              <div className="form-row-inline">
                <span className="field-label">Stroke Color</span>
                <input type="color" value={draft.stroke.color} onChange={(e) => updateSection("stroke", { color: e.target.value, enabled: true })} />
              </div>
              <div className="form-row-inline">
                <span className="field-label">Position</span>
                <select
                  className="select-input"
                  value={draft.stroke.position}
                  onChange={(e) => updateSection("stroke", { position: e.target.value as "outside" | "inside" | "center", enabled: true })}
                >
                  <option value="outside">Outside</option>
                  <option value="center">Center</option>
                  <option value="inside">Inside</option>
                </select>
              </div>
              <div className="slider-field">
                <label><span>Size</span><span className="tabular">{draft.stroke.size} px</span></label>
                <input type="range" min={1} max={48} value={draft.stroke.size} onChange={(e) => updateSection("stroke", { size: Number(e.target.value), enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Opacity</span><span className="tabular">{Math.round(draft.stroke.opacity * 100)}%</span></label>
                <input type="range" min={0} max={1} step={0.01} value={draft.stroke.opacity} onChange={(e) => updateSection("stroke", { opacity: Number(e.target.value), enabled: true })} />
              </div>
            </>
          )}

          {tab === "innerShadow" && (
            <>
              <div className="form-row-inline">
                <span className="field-label">Color</span>
                <input type="color" value={draft.innerShadow.color} onChange={(e) => updateSection("innerShadow", { color: e.target.value, enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Opacity</span><span className="tabular">{Math.round(draft.innerShadow.opacity * 100)}%</span></label>
                <input type="range" min={0} max={1} step={0.01} value={draft.innerShadow.opacity} onChange={(e) => updateSection("innerShadow", { opacity: Number(e.target.value), enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Distance</span><span className="tabular">{draft.innerShadow.distance} px</span></label>
                <input type="range" min={0} max={60} value={draft.innerShadow.distance} onChange={(e) => updateSection("innerShadow", { distance: Number(e.target.value), enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Blur Size</span><span className="tabular">{draft.innerShadow.blur} px</span></label>
                <input type="range" min={0} max={60} value={draft.innerShadow.blur} onChange={(e) => updateSection("innerShadow", { blur: Number(e.target.value), enabled: true })} />
              </div>
            </>
          )}

          {tab === "innerGlow" && (
            <>
              <div className="form-row-inline">
                <span className="field-label">Glow Color</span>
                <input type="color" value={draft.innerGlow.color} onChange={(e) => updateSection("innerGlow", { color: e.target.value, enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Opacity</span><span className="tabular">{Math.round(draft.innerGlow.opacity * 100)}%</span></label>
                <input type="range" min={0} max={1} step={0.01} value={draft.innerGlow.opacity} onChange={(e) => updateSection("innerGlow", { opacity: Number(e.target.value), enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Choke / Radius</span><span className="tabular">{draft.innerGlow.radius} px</span></label>
                <input type="range" min={1} max={64} value={draft.innerGlow.radius} onChange={(e) => updateSection("innerGlow", { radius: Number(e.target.value), enabled: true })} />
              </div>
            </>
          )}

          {tab === "bevel" && (
            <>
              <div className="slider-field">
                <label><span>Depth / Size</span><span className="tabular">{draft.bevel.size} px</span></label>
                <input type="range" min={1} max={32} value={draft.bevel.size} onChange={(e) => updateSection("bevel", { size: Number(e.target.value), enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Intensity</span><span className="tabular">{Math.round(draft.bevel.opacity * 100)}%</span></label>
                <input type="range" min={0} max={1} step={0.01} value={draft.bevel.opacity} onChange={(e) => updateSection("bevel", { opacity: Number(e.target.value), enabled: true })} />
              </div>
            </>
          )}

          {tab === "colorOverlay" && (
            <>
              <div className="form-row-inline">
                <span className="field-label">Tint Color</span>
                <input type="color" value={draft.colorOverlay.color} onChange={(e) => updateSection("colorOverlay", { color: e.target.value, enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Opacity</span><span className="tabular">{Math.round(draft.colorOverlay.opacity * 100)}%</span></label>
                <input type="range" min={0} max={1} step={0.01} value={draft.colorOverlay.opacity} onChange={(e) => updateSection("colorOverlay", { opacity: Number(e.target.value), enabled: true })} />
              </div>
            </>
          )}

          {tab === "gradientOverlay" && (
            <>
              <div className="form-row-inline">
                <span className="field-label">Start → End</span>
                <div style={{ display: "flex", gap: 8 }}>
                  <input type="color" value={draft.gradientOverlay.startColor} onChange={(e) => updateSection("gradientOverlay", { startColor: e.target.value, enabled: true })} />
                  <input type="color" value={draft.gradientOverlay.endColor} onChange={(e) => updateSection("gradientOverlay", { endColor: e.target.value, enabled: true })} />
                </div>
              </div>
              <div className="slider-field">
                <label><span>Angle</span><span className="tabular">{draft.gradientOverlay.angle}°</span></label>
                <input type="range" min={0} max={360} value={draft.gradientOverlay.angle} onChange={(e) => updateSection("gradientOverlay", { angle: Number(e.target.value), enabled: true })} />
              </div>
              <div className="slider-field">
                <label><span>Opacity</span><span className="tabular">{Math.round(draft.gradientOverlay.opacity * 100)}%</span></label>
                <input type="range" min={0} max={1} step={0.01} value={draft.gradientOverlay.opacity} onChange={(e) => updateSection("gradientOverlay", { opacity: Number(e.target.value), enabled: true })} />
              </div>
            </>
          )}

          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <strong style={{ fontSize: 13 }}>Blend If</strong>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <select
                  className="select-input"
                  style={{ width: "auto", fontSize: 12, padding: "2px 6px" }}
                  aria-label="Blend If channel"
                  value={blendChannel}
                  onChange={(e) => setBlendChannel(e.target.value as BlendIfChannelKey)}
                >
                  {BLEND_IF_CHANNEL_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={draft.blendIf.enabled}
                    onChange={(e) => setDraft((p) => ({ ...p, blendIf: { ...p.blendIf, enabled: e.target.checked } }))}
                  />
                  Enabled
                </label>
                <button type="button" className="btn btn-secondary btn-xs" onClick={resetBlendIf}>
                  Reset
                </button>
                <button type="button" className="btn btn-secondary btn-xs" onClick={resetBlendIfAll}>
                  Reset all
                </button>
              </div>
            </div>
            {(["thisLayer", "underlying"] as const).map((row) => {
              const rows = getBlendRows(draft.blendIf, blendChannel);
              const values = rows[row];
              const rowTitle = BLEND_IF_ROW_TITLES[blendChannel][row];
              const rowPrefix = row === "thisLayer" ? "This Layer" : "Underlying Layer";
              const channelWord = blendChannel === "gray" ? "" : ` ${BLEND_IF_CHANNEL_OPTIONS.find((o) => o.value === blendChannel)?.label}`;
              return (
              <div key={row}>
                <div className="field-label" style={{ marginBottom: 4 }}>
                  {rowTitle}
                </div>
                <div
                  ref={(el) => { blendTrackRefs.current[row] = el; }}
                  style={{ position: "relative", height: 14, margin: "9px 5px 11px", borderRadius: 3, background: BLEND_IF_RAMPS[blendChannel] }}
                >
                  {values.map((value, i) => (
                    <div
                      key={i}
                      role="slider"
                      tabIndex={0}
                      aria-label={`${rowPrefix}${channelWord} ${BLEND_IF_LABELS[i]} handle`}
                      aria-valuemin={0}
                      aria-valuemax={255}
                      aria-valuenow={value}
                      style={{ position: "absolute", left: (value / 255 * 100) + "%", top: i % 2 ? 8 : -5,
                        width: 10, height: 11, marginLeft: -5, background: i < 2 ? "#222" : "#eee",
                        border: "1px solid var(--accent-focus)", borderRadius: 2, boxShadow: "0 0 0 1px #0006", cursor: "ew-resize", touchAction: "none" }}
                      onPointerDown={(e) => {
                        e.currentTarget.setPointerCapture?.(e.pointerId);
                        blendDragRef.current = { row, index: i, pointerId: e.pointerId };
                      }}
                      onPointerMove={(e) => {
                        const drag = blendDragRef.current;
                        if (!drag || drag.pointerId !== e.pointerId || drag.row !== row || drag.index !== i) return;
                        const next = blendValueFromClientX(row, e.clientX);
                        if (next !== null) moveBlendHandle(blendChannel, row, i, next);
                      }}
                      onPointerUp={(e) => {
                        if (blendDragRef.current?.pointerId === e.pointerId) blendDragRef.current = null;
                      }}
                      onLostPointerCapture={() => { blendDragRef.current = null; }}
                      onKeyDown={(e) => {
                        const step = e.key === "PageUp" ? 10 : e.key === "PageDown" ? -10
                          : e.key === "ArrowRight" || e.key === "ArrowUp" ? 1
                          : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
                        if (e.key === "Home") {
                          e.preventDefault();
                          moveBlendHandle(blendChannel, row, i, 0);
                        } else if (e.key === "End") {
                          e.preventDefault();
                          moveBlendHandle(blendChannel, row, i, 255);
                        } else if (step !== 0) {
                          e.preventDefault();
                          moveBlendHandle(blendChannel, row, i, value + step);
                        }
                      }}
                    />
                  ))}
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8 }}>
                  {values.map((value, i) => (
                    <label key={i} style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11 }}>
                      <span style={{ color: "var(--ink-secondary)" }}>{BLEND_IF_LABELS[i]} (0–255)</span>
                      <input
                        type="number"
                        className="select-input"
                        min={0}
                        max={255}
                        style={{ width: "100%", minWidth: 0 }}
                        step={1}
                        value={value}
                        aria-label={`${rowPrefix} ${BLEND_IF_LABELS[i]}`}
                        onChange={(e) => moveBlendHandle(blendChannel, row, i, Number(e.target.value))}
                      />
                    </label>
                  ))}
                </div>
              </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="dialog-footer" style={{ justifyContent: "space-between" }}>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={handleClearAll}>
          <Trash size={14} aria-hidden="true" /> Clear Draft
        </button>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={async () => {
              await onApply(layer.id, draft);
              onClose();
            }}
          >
            {busy ? "Rendering…" : "Apply Layer Styles"}
          </button>
        </div>
      </div>
    </dialog>
  );
};
