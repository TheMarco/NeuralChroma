import { useEffect, useMemo, useRef, useState } from "react";
import { FolderOpen, Palette, X } from "@phosphor-icons/react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { docCommand, importAdobeSwatches, type DocumentSnapshot } from "../protocol";
import { boundDocument } from "../utils/documentEdits";
import { PALETTE_LIBRARIES, loadSavedSwatches, type PaletteKey } from "../utils/colorPalettes";
import "./IndexedColorDialog.css";

type PaletteChoice = "adaptive" | "web" | "mono" | "gray" | "document" | "custom" | PaletteKey;
type Dither = "none" | "fs" | "fs-low-bleed" | "pattern";

export type IndexedOptions = {
  palette: "adaptive" | "web" | "mono" | "custom";
  maxColors?: number;
  colors?: string[];
  dither: Dither;
  ditherAlpha: boolean;
  ditherText: boolean;
  removeUnused: boolean;
};

type Preview = { original: string; indexed: string; colors: string[] };
type Props = {
  doc: DocumentSnapshot;
  busy: boolean;
  onClose: () => void;
  onApply: (options: IndexedOptions) => Promise<void>;
  onOpenProfiles: () => void;
};

const dithers: Record<Dither, [string, string]> = {
  none: ["None", "Map each pixel to its nearest palette color. Good for hard edges."],
  fs: ["Floyd–Steinberg", "Spread color error across neighboring pixels to smooth gradients."],
  "fs-low-bleed": ["Floyd–Steinberg · reduced bleed", "Keep diffusion closer to edges to reduce color fringes."],
  pattern: ["Pattern", "Mix colors in a regular, repeating pattern."],
};

const validHex = /^#[0-9a-f]{6}$/i;

function grayRamp(count: number): string[] {
  return Array.from({ length: count }, (_, i) =>
    "#" + Math.round(i * 255 / (count - 1)).toString(16).padStart(2, "0").repeat(3));
}

export function indexedRestriction(doc: DocumentSnapshot): string {
  if (doc.precision && doc.precision !== "u8-non-linear") {
    return "Choose 8-bit non-linear precision before converting to indexed color.";
  }
  return doc.layers.some((layer) => layer.kind === "group")
    ? "Ungroup layers before converting to indexed color." : "";
}

export function IndexedColorDialog({ doc, busy, onClose, onApply, onOpenProfiles }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const existing = doc.colorProfile?.indexedColors;
  const [palette, setPalette] = useState<PaletteChoice>("adaptive");
  const [count, setCount] = useState(String(Math.max(2, existing?.length || 256)));
  const [dither, setDither] = useState<Dither>("fs");
  const [alpha, setAlpha] = useState(false);
  const [text, setText] = useState(false);
  const [remove, setRemove] = useState(false);
  const [saved] = useState(() => loadSavedSwatches().filter(hex => validHex.test(hex)));
  const [custom, setCustom] = useState(() => (existing?.length ? existing : saved).join(" "));
  const [original, setOriginal] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [updating, setUpdating] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [actionError, setActionError] = useState("");
  const [importing, setImporting] = useState(false);
  const restriction = indexedRestriction(doc);
  const hasText = doc.layers.some(layer => layer.kind === "text");
  const adjustable = palette === "adaptive" || palette === "gray";
  const canRemove = palette !== "adaptive" && palette !== "mono" && (!hasText || text);
  const limit = Number(count);
  const locked = busy || importing;

  const options = useMemo<IndexedOptions | null>(() => {
    if (restriction || (adjustable && (!Number.isInteger(limit) || limit < 2 || limit > 256))) return null;
    const common = { dither, ditherAlpha: alpha, ditherText: hasText && text, removeUnused: canRemove && remove };
    if (palette === "adaptive") return { ...common, palette, maxColors: limit };
    if (palette === "web" || palette === "mono") return { ...common, palette };
    const colors = palette === "gray" ? grayRamp(limit)
      : palette === "custom" ? custom.trim().split(/[\s,;]+/).map(c => c.startsWith("#") ? c : "#" + c)
      : palette === "saved" ? saved
      : palette === "document" ? existing || []
      : PALETTE_LIBRARIES[palette].colors;
    if (colors.length < 2 || colors.length > 256 || !colors.every(c => validHex.test(c))) return null;
    return { ...common, palette: "custom", colors };
  }, [restriction, adjustable, limit, palette, dither, alpha, hasText, text, canRemove, remove, custom, saved, existing]);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const countInput = el.querySelector<HTMLInputElement>("#indexed-count");
    countInput?.focus();
    countInput?.select();
    return () => el.close();
  }, []);

  useEffect(() => {
    if (!options) return;
    let current = true;
    setUpdating(true);
    setPreviewError("");
    const timer = window.setTimeout(async () => {
      try {
        const env = await docCommand<Preview>("image.previewIndexed", {
          ...boundDocument(doc), baseRevision: doc.revision, arguments: options,
        });
        if (!current) return;
        if (!env.ok || !env.data) throw new Error(env.error?.message || "Preview unavailable");
        setPreview(env.data);
      } catch (error) {
        if (current) setPreviewError(error instanceof Error ? error.message : String(error));
      } finally {
        if (current) setUpdating(false);
      }
    }, 160);
    return () => { current = false; window.clearTimeout(timer); };
  }, [doc, options]);

  function selectCustomPalette(colors: string[]) {
    setPalette("custom");
    setCustom(colors.join(" "));
    setActionError("");
  }

  async function importPalette() {
    setImporting(true);
    setActionError("");
    try {
      const path = await openDialog({ multiple: false, title: "Load color table",
        filters: [{ name: "Adobe and GIMP palettes", extensions: ["aco", "ase", "gpl"] }] });
      if (typeof path !== "string") return;
      const { swatches } = await importAdobeSwatches(path);
      if (swatches.length < 2 || swatches.length > 256) {
        throw new Error("Choose a palette containing 2–256 colors.");
      }
      selectCustomPalette(swatches.map(s => s.hex));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setImporting(false);
    }
  }

  async function apply() {
    if (!options || locked) return;
    setActionError("");
    try {
      await onApply(options);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  }

  const colors = preview?.colors ?? [];
  const error = options ? actionError : adjustable ? "Enter a whole number from 2 to 256."
    : "Enter 2–256 six-digit hex colors, separated by spaces or commas.";

  return (
    <dialog ref={dialog} className="native-dialog indexed-dialog" aria-labelledby="indexed-title"
      onCancel={e => { e.preventDefault(); if (!locked) onClose(); }}>
      <form onSubmit={e => { e.preventDefault(); void apply(); }}>
        <div className="dialog-header">
          <h2 className="dialog-title" id="indexed-title"><Palette size={18} weight="duotone" />Indexed Color</h2>
          <button type="button" className="icon-btn" aria-label="Close Indexed Color" disabled={locked} onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        {restriction ? <div className="dialog-body">{restriction}</div> :
          <div className="dialog-body indexed-body">
            <section className="indexed-preview" aria-label="Indexed preview">
              <div className="indexed-row">
                <div className="segmented-mini" role="group" aria-label="Compare preview">
                  <button type="button" aria-pressed={original} onClick={() => setOriginal(true)}>Original</button>
                  <button type="button" aria-pressed={!original} onClick={() => setOriginal(false)}>Indexed</button>
                </div>
                <small aria-live="polite">{options && updating ? "Updating…" : "Merged preview"}</small>
              </div>
              <div className="indexed-image" aria-busy={!!options && updating}>
                {options && !previewError && preview
                  ? <img src={"data:image/png;base64," + (original ? preview.original : preview.indexed)}
                      alt={original ? "Original image" : "Indexed image"} />
                  : <span>{!options ? "Check palette settings" : previewError || "Preparing preview…"}</span>}
              </div>
              <div className="indexed-row">
                <strong>Preview palette{preview && options && !previewError ? " · " + colors.length : ""}</strong>
                <button type="button" className="btn btn-xs" onClick={() => selectCustomPalette(colors)}
                  disabled={locked || !options || updating || !!previewError || colors.length < 2}>Use as custom</button>
              </div>
              {options && !previewError && colors.length > 0 &&
                <div className="indexed-swatches" style={{ gridTemplateColumns: "repeat(" + Math.min(colors.length, 32) + ", 1fr)" }}>
                  {colors.map((hex, i) => <span key={i} style={{ backgroundColor: hex }} title={hex} />)}
                </div>}
              <small>The preview samples visible layers. Full-size layers may produce a different palette.</small>
            </section>
            <fieldset className="indexed-settings" disabled={locked}>
              <div className="indexed-field">
                <label htmlFor="indexed-palette">Palette</label>
                <div className="indexed-row">
                  <select id="indexed-palette" className="select-input" value={palette}
                    onChange={e => { setPalette(e.target.value as PaletteChoice); setActionError(""); }}>
                    <option value="adaptive">Adaptive · from image</option>
                    <option value="web">Web-safe · 216 colors</option>
                    <option value="mono">Black and white · 2 colors</option>
                    <option value="gray">Grayscale ramp</option>
                    <option value="custom">Custom color table</option>
                    <optgroup label="Swatches">
                      {existing && existing.length >= 2 && <option value="document">Current image · {existing.length}</option>}
                      {saved.length >= 2 && <option value="saved">Saved swatches · {saved.length}</option>}
                      {Object.entries(PALETTE_LIBRARIES).map(([key, item]) =>
                        <option key={key} value={key}>{item.label} · {item.colors.length}</option>)}
                    </optgroup>
                  </select>
                  <button type="button" className="btn" title="Load ACO, ASE or GPL palette" onClick={() => void importPalette()}>
                    <FolderOpen size={15} />Load…
                  </button>
                </div>
              </div>
              {adjustable && <div className="indexed-field">
                <div className="indexed-row">
                  <label htmlFor="indexed-count">{palette === "gray" ? "Gray levels" : "Maximum colors"}</label>
                  <input id="indexed-count" className="text-input" type="number" min={2} max={256} step={1}
                    value={count} onChange={e => setCount(e.target.value)} />
                </div>
                <input type="range" min={2} max={256} step={1} aria-label="Palette size"
                  value={Math.min(256, Math.max(2, limit || 2))} onChange={e => setCount(e.target.value)} />
                <div className="indexed-presets">
                  {[2, 4, 8, 16, 32, 64, 128, 256].map(n => <button type="button" key={n}
                    aria-pressed={n === limit} onClick={() => setCount(String(n))}>{n}</button>)}
                </div>
              </div>}
              {palette === "custom" && <div className="indexed-field">
                <label htmlFor="indexed-custom">Hex colors{options?.colors ? " · " + options.colors.length : ""}</label>
                <textarea className="text-input" id="indexed-custom" spellCheck={false} value={custom}
                  placeholder="#16243D #E9B458 #FFF3D2" onChange={e => { setCustom(e.target.value); setActionError(""); }} />
              </div>}
              <div className="indexed-field">
                <label htmlFor="indexed-dither">Dithering</label>
                <select id="indexed-dither" className="select-input" value={dither}
                  onChange={e => setDither(e.target.value as Dither)}>
                  {Object.entries(dithers).map(([key, [name]]) => <option key={key} value={key}>{name}</option>)}
                </select>
                <small>{dithers[dither][1]}</small>
              </div>
              <div className="indexed-checks">
                <label><input type="checkbox" checked={alpha} onChange={e => setAlpha(e.target.checked)} />Dither transparency</label>
                {hasText && <label><input type="checkbox" checked={text} onChange={e => setText(e.target.checked)} />
                  Dither text layers (rasterizes text)</label>}
                {palette !== "adaptive" && palette !== "mono" && <>
                  <label><input type="checkbox" checked={canRemove && remove} disabled={!canRemove}
                    onChange={e => setRemove(e.target.checked)} />Remove unused and duplicate colors</label>
                  {!canRemove && <small>Editable text requires keeping the full palette.</small>}
                </>}
              </div>
              {error && <span role="alert">{error}</span>}
            </fieldset>
          </div>}
        <div className="dialog-footer">
          <button type="button" className="btn btn-ghost" disabled={locked} onClick={onClose}>Cancel</button>
          {restriction
            ? doc.precision && doc.precision !== "u8-non-linear" &&
              <button type="button" className="btn btn-primary" onClick={onOpenProfiles}>Open bit depth settings…</button>
            : <button type="submit" className="btn btn-primary" disabled={locked || !options}>
                {busy ? "Converting…" : "Convert"}
              </button>}
        </div>
      </form>
    </dialog>
  );
}
