import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  CheckCircle,
  DownloadSimple,
  FolderOpen,
  PaintBrush,
  Palette,
  Play,
  Sliders,
  Sparkle,
  Swatches,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import {
  AbrBrushTip,
  CompiledPhotoshopAction,
  ImportedGradient,
  ImportedLayerStyle,
  ImportedPattern,
  ImportedSwatchPalette,
  ImportedXmpPreset,
  LayerNode,
  LayerStylesConfig,
  SavedAgentSkill,
  agentSaveSkill,
  exportAdobeSwatches,
  importAbrBrushes,
  importAdobeActions,
  importAdobeGradients,
  importAdobePatterns,
  importAdobeStyles,
  importAdobeSwatches,
  importXmpPresets,
} from "../protocol";

type AssetTab = "swatches" | "xmp" | "brushes" | "gradients" | "patterns" | "styles" | "actions";

interface AdobeEcosystemDialogProps {
  open: boolean;
  activeLayer: LayerNode | null;
  busy: boolean;
  onClose: () => void;
  onOpenHubImage: (path: string) => Promise<boolean>;
  onAddSwatchesToPicker: (hexes: string[], label: string) => void;
  onApplyXmpInDevelop: (preset: ImportedXmpPreset) => void;
  onAddBrushes: (tips: AbrBrushTip[], path: string) => Promise<void>;
  onOpenBrushLibrary: () => void;
  onApplyStyleToActiveLayer: (styles: LayerStylesConfig, label: string) => Promise<void>;
  onApplyPatternLayer: (pattern: ImportedPattern) => Promise<void>;
  onApplyGradientFill: (grad: ImportedGradient) => Promise<void>;
  onRunCompiledSkill: (skill: SavedAgentSkill) => Promise<void>;
  onAnnounce: (msg: string) => void;
}

export const AdobeEcosystemDialog: React.FC<AdobeEcosystemDialogProps> = ({
  open,
  activeLayer,
  busy,
  onClose,
  onOpenHubImage,
  onAddSwatchesToPicker,
  onApplyXmpInDevelop,
  onAddBrushes,
  onOpenBrushLibrary,
  onApplyStyleToActiveLayer,
  onApplyPatternLayer,
  onApplyGradientFill,
  onRunCompiledSkill,
  onAnnounce,
}) => {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<AssetTab>("swatches");
  const [status, setStatus] = useState<{ tone: "info" | "ok" | "err"; text: string } | null>(null);
  const [working, setWorking] = useState(false);

  const [hubRoles, setHubRoles] = useState<[string, string][]>([]);
  const [hubImage, setHubImage] = useState<{path:string; width:number; height:number} | null>(null);
  async function openHubImage() {
    if (!hubImage || working || busy) return;
    setWorking(true);
    try {
      if (await onOpenHubImage(hubImage.path)) {
        setHubImage(null);
        onClose();
      } else setStatus({tone: "err", text: "Couldn’t open this image. It’s still available for review."});
    } catch (err) { setStatus({tone:"err",text:String(err)}); }
    finally { setWorking(false); }
  }
  async function createPalette() {
    setWorking(true);
    try {
      const result = await invoke<{kind:string; path?:string; width?:number; height?:number; roles?:Record<string,string>}>("hub_palette");
      if (result.kind === "image.png.v1" && result.path && result.width && result.height) {
        setHubImage({path:result.path,width:result.width,height:result.height});
        setStatus({tone:"info",text:"Review your Hub image below. Opening it creates a new document."});
        if (!ref.current?.open) onAnnounce("Image ready. Return to Swatches to open it.");
        return;
      }
      const roles = Object.entries(result.roles ?? {});
      if (!roles.length || roles.length > 128 || !roles.every(([k, v]) =>
        /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(k) && /^#[0-9a-f]{6}$/i.test(v)))
        throw new Error("Invalid palette returned by Neural Hub.");
      setHubRoles(roles);
      setStatus({tone: "info", text: "Review the colors before adding them to the picker."});
    } catch (err) { setStatus({tone: "err", text: String(err)}); }
    finally { setWorking(false); }
  }
  const [palettes, setPalettes] = useState<ImportedSwatchPalette[]>([]);
  const [xmpPresets, setXmpPresets] = useState<ImportedXmpPreset[]>([]);
  const [brushes, setBrushes] = useState<AbrBrushTip[]>([]);
  const [gradients, setGradients] = useState<ImportedGradient[]>([]);
  const [patterns, setPatterns] = useState<ImportedPattern[]>([]);
  const [styles, setStyles] = useState<ImportedLayerStyle[]>([]);
  const [actions, setActions] = useState<CompiledPhotoshopAction[]>([]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open) {
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [open]);

  if (!open) return null;

  const pickFileAndImport = async (forcedTab?: AssetTab) => {
    const target = forcedTab ?? tab;
    const filtersByTab: Record<AssetTab, Array<{ name: string; extensions: string[] }>> = {
      swatches: [{ name: "Adobe / GIMP Swatches", extensions: ["aco", "ase", "gpl"] }],
      xmp: [{ name: "Lightroom / ACR Presets", extensions: ["xmp"] }],
      brushes: [{ name: "Photoshop Brushes", extensions: ["abr"] }],
      gradients: [{ name: "Photoshop Gradients", extensions: ["grd"] }],
      patterns: [{ name: "Photoshop Patterns", extensions: ["pat"] }],
      styles: [{ name: "Photoshop Layer Styles", extensions: ["asl"] }],
      actions: [{ name: "Photoshop Actions", extensions: ["atn"] }],
    };

    try {
      const picked = await openDialog({
        multiple: false,
        filters: [
          ...filtersByTab[target],
          {
            name: "All Adobe & GIMP Creative Assets",
            extensions: ["aco", "ase", "gpl", "xmp", "abr", "grd", "pat", "asl", "atn"],
          },
        ],
      });
      if (!picked || Array.isArray(picked)) return;
      const ext = picked.split(".").pop()?.toLowerCase() ?? "";
      setWorking(true);
      setStatus(null);

      if (ext === "aco" || ext === "ase" || ext === "gpl") {
        const pal = await importAdobeSwatches(picked);
        setPalettes((prev) => [pal, ...prev]);
        setTab("swatches");
        onAddSwatchesToPicker(
          pal.swatches.map((s) => s.hex),
          pal.name
        );
        setStatus({ tone: "ok", text: `Imported ${pal.swatches.length} swatches from "${pal.name}" (.${pal.format}) into Color Picker.` });
      } else if (ext === "xmp") {
        const list = await importXmpPresets(picked);
        setXmpPresets((prev) => [...list, ...prev]);
        setTab("xmp");
        setStatus({ tone: "ok", text: `Imported ${list.length} Lightroom / ACR preset(s). Click "Apply in Develop Studio" to grade.` });
      } else if (ext === "abr") {
        const res = await importAbrBrushes(picked);
        await onAddBrushes(res.brushes, picked);
        setBrushes(res.brushes.map(({ mask: _mask, ...preview }) => preview));
        setTab("brushes");
        setStatus({
          tone: "ok",
          text: res.warning
            ? `Imported ${res.brushes.length} Photoshop brush preset(s). Note: ${res.warning}`
            : `Imported ${res.brushes.length} Photoshop brush preset(s) into Brush Library.`,
        });
      } else if (ext === "grd") {
        const list = await importAdobeGradients(picked);
        setGradients((prev) => [...list, ...prev]);
        setTab("gradients");
        setStatus({ tone: "ok", text: `Imported ${list.length} Photoshop gradient(s).` });
      } else if (ext === "pat") {
        const res = await importAdobePatterns(picked);
        setPatterns((prev) => [...res.patterns, ...prev]);
        setTab("patterns");
        setStatus({
          tone: "ok",
          text: res.warning
            ? `Imported ${res.patterns.length} seamless Photoshop pattern tile(s). Note: ${res.warning}`
            : `Imported ${res.patterns.length} seamless Photoshop pattern tile(s).`,
        });
      } else if (ext === "asl") {
        const list = await importAdobeStyles(picked);
        setStyles((prev) => [...list, ...prev]);
        setTab("styles");
        setStatus({ tone: "ok", text: `Imported ${list.length} Photoshop Layer Style(s) mapped to NeuralChroma live fx.` });
      } else if (ext === "atn") {
        const list = await importAdobeActions(picked);
        setActions((prev) => [...list, ...prev]);
        setTab("actions");
        const mapped = list.reduce((a, b) => a + b.mappedSteps, 0);
        const total = list.reduce((a, b) => a + b.totalSteps, 0);
        setStatus({
          tone: "ok",
          text: `Compiled ${list.length} Photoshop action(s) (${mapped}/${total} steps mapped natively to NeuralChroma skills).`,
        });
      } else {
        setStatus({ tone: "err", text: `Unsupported file extension ".${ext}".` });
      }
    } catch (err) {
      setStatus({ tone: "err", text: String(err) });
    } finally {
      setWorking(false);
    }
  };

  const pickXmpFolder = async () => {
    try {
      const dir = await openDialog({ directory: true, multiple: false });
      if (!dir || Array.isArray(dir)) return;
      setWorking(true);
      const list = await importXmpPresets(dir);
      setXmpPresets((prev) => [...list, ...prev]);
      setTab("xmp");
      setStatus({ tone: "ok", text: `Imported ${list.length} Lightroom .xmp preset(s) from folder.` });
    } catch (err) {
      setStatus({ tone: "err", text: String(err) });
    } finally {
      setWorking(false);
    }
  };

  const handleExportPalette = async (pal: ImportedSwatchPalette, format: "aco" | "ase" | "gpl") => {
    try {
      const dest = await saveDialog({
        defaultPath: `${pal.name}.${format}`,
        filters: [{ name: `${format.toUpperCase()} Swatches`, extensions: [format] }],
      });
      if (!dest) return;
      await exportAdobeSwatches({ destPath: dest, name: pal.name, format, swatches: pal.swatches });
      setStatus({ tone: "ok", text: `Exported ${pal.swatches.length} swatches to ${dest}.` });
      onAnnounce(`Exported ${format.toUpperCase()} swatch file`);
    } catch (err) {
      setStatus({ tone: "err", text: String(err) });
    }
  };

  const handleSaveActionSkill = async (act: CompiledPhotoshopAction) => {
    try {
      await agentSaveSkill(act.skill);
      setStatus({ tone: "ok", text: `Saved "${act.skill.name}" into Agent Hub Macro Skills.` });
      onAnnounce(`Saved Photoshop Action "${act.name}" as Macro Skill`);
    } catch (err) {
      setStatus({ tone: "err", text: String(err) });
    }
  };

  const tabs: Array<{ id: AssetTab; label: string; count: number }> = [
    { id: "swatches", label: "Swatches (.aco/.ase/.gpl)", count: palettes.length },
    { id: "xmp", label: "Lightroom (.xmp)", count: xmpPresets.length },
    { id: "brushes", label: "Brushes (.abr)", count: brushes.length },
    { id: "gradients", label: "Gradients (.grd)", count: gradients.length },
    { id: "patterns", label: "Patterns (.pat)", count: patterns.length },
    { id: "styles", label: "Styles (.asl)", count: styles.length },
    { id: "actions", label: "Actions (.atn)", count: actions.length },
  ];

  return (
    <dialog
      ref={ref}
      className="native-dialog"
      style={{ width: 920, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="adobe-hub-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="adobe-hub-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Swatches size={18} weight="duotone" aria-hidden="true" />
          Adobe Creative Assets &amp; Migration Hub
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Adobe Assets Hub" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <p style={{ margin: 0, fontSize: 12, color: "var(--ink-secondary)", lineHeight: 1.45 }}>
            Bring your Adobe library straight into NeuralChroma — pure-Rust parsers for <code>.aco</code>, <code>.ase</code>,{" "}
            <code>.gpl</code>, Lightroom <code>.xmp</code>, <code>.abr</code> v6+, <code>.grd</code>, <code>.pat</code>,{" "}
            <code>.asl</code>, and <code>.atn</code> Actions (zero legacy 1990s <code>.8bf</code> binary risk).
          </p>
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" className="btn btn-primary btn-xs" disabled={working} onClick={() => void pickFileAndImport()}>
              <FolderOpen size={13} aria-hidden="true" /> Import Adobe File…
            </button>
            <button type="button" className="btn btn-secondary btn-xs" disabled={working} onClick={() => void pickXmpFolder()}>
              <Sliders size={13} aria-hidden="true" /> Import .xmp Folder…
            </button>
          </div>
        </div>

        <div className="agent-tab-bar" role="tablist" aria-label="Adobe asset categories" style={{ flexWrap: "wrap" }}>
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`agent-tab-btn ${tab === t.id ? "is-active" : ""}`}
              onClick={() => setTab(t.id)}
            >
              {t.label} {t.count > 0 ? `(${t.count})` : ""}
            </button>
          ))}
        </div>

        {status && (
          <div
            style={{
              padding: "8px 10px",
              borderRadius: 8,
              fontSize: 12,
              background:
                status.tone === "err"
                  ? "rgba(239,68,68,0.14)"
                  : status.tone === "ok"
                  ? "rgba(34,197,94,0.14)"
                  : "rgba(96,165,250,0.12)",
              border: `1px solid ${
                status.tone === "err"
                  ? "rgba(239,68,68,0.35)"
                  : status.tone === "ok"
                  ? "rgba(34,197,94,0.35)"
                  : "rgba(96,165,250,0.3)"
              }`,
            }}
          >
            {status.text}
          </div>
        )}

        <div style={{ minHeight: 300, maxHeight: 420, overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
          {tab === "swatches" && <div className="enhance-card">
            <button type="button" className="btn btn-xs" disabled={working || busy || !!hubImage}
              onClick={() => void createPalette()}>Create in Neural Hub…</button>
            {hubImage && <div>
              {hubImage.width} × {hubImage.height} PNG
              <button className="btn btn-xs" disabled={working || busy} onClick={() => void openHubImage()}>Open as new document</button>
              <button className="btn btn-xs" disabled={working} onClick={() => {setHubImage(null);setStatus(null);}}>Discard</button>
            </div>}
            <button type="button" className="btn btn-xs" disabled={working || busy}
              onClick={() => void invoke("hub_connections").catch(error => setStatus({tone:"err", text:String(error)}))}>
              Manage Hub Connections…
            </button>
            {hubRoles.map(([role, color]) => <span key={role} style={{marginInline: 6}}>
              <span style={{background:color, display:"inline-block", width:16, height:16}} /> {role} {color}
            </span>)}
            {hubRoles.length > 0 && <button className="btn btn-primary btn-xs" type="button" onClick={() => {
              onAddSwatchesToPicker(hubRoles.map(([, v]) => v), "Neural Hub");
              setHubRoles([]);
              setStatus({tone:"ok", text:"Added Neural Hub swatches to the Color Picker."});
            }}>Add to Color Picker</button>}
          </div>}
          {tab === "swatches" && (
            palettes.length === 0 ? (
              <div className="enhance-card" style={{ textAlign: "center", padding: 28 }}>
                <Palette size={28} weight="duotone" style={{ opacity: 0.65, margin: "0 auto 8px" }} />
                <div style={{ fontWeight: 600, marginBottom: 4 }}>Import Photoshop .aco, Illustrator .ase, or GIMP .gpl Swatches</div>
                <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginBottom: 12 }}>
                  Supports RGB, HSB, CMYK, CIE Lab &amp; Grayscale palettes with groups and UTF-16 names.
                </div>
                <button type="button" className="btn btn-primary btn-xs" onClick={() => void pickFileAndImport("swatches")}>
                  Choose .aco / .ase / .gpl…
                </button>
              </div>
            ) : (
              palettes.map((pal, pi) => (
                <div key={`${pal.name}-${pi}`} className="enhance-card" style={{ gap: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <strong>{pal.name} · {pal.swatches.length} colors (.{pal.format})</strong>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button type="button" className="btn btn-secondary btn-xs" onClick={() => void handleExportPalette(pal, "aco")}>
                        <DownloadSimple size={11} /> .aco
                      </button>
                      <button type="button" className="btn btn-secondary btn-xs" onClick={() => void handleExportPalette(pal, "ase")}>
                        <DownloadSimple size={11} /> .ase
                      </button>
                      <button type="button" className="btn btn-secondary btn-xs" onClick={() => void handleExportPalette(pal, "gpl")}>
                        <DownloadSimple size={11} /> .gpl
                      </button>
                    </div>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                    {pal.swatches.slice(0, 120).map((sw, si) => (
                      <div
                        key={si}
                        title={`${sw.name} (${sw.hex} · ${sw.space}${sw.group ? ` · ${sw.group}` : ""})`}
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: 5,
                          background: sw.hex,
                          border: "1px solid rgba(255,255,255,0.18)",
                        }}
                      />
                    ))}
                  </div>
                </div>
              ))
            )
          )}

          {tab === "xmp" && (
            xmpPresets.length === 0 ? (
              <div className="enhance-card" style={{ textAlign: "center", padding: 28 }}>
                <Sliders size={28} weight="duotone" style={{ opacity: 0.65, margin: "0 auto 8px" }} />
                <div style={{ fontWeight: 600, marginBottom: 4 }}>Import Lightroom &amp; Adobe Camera Raw .xmp Presets</div>
                <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginBottom: 12 }}>
                  Maps Exposure, Contrast, Highlights/Shadows, Clarity, Dehaze, Vibrance, Temp/Tint, 8-Channel HSL, Split Toning &amp; Tone Curves into Develop Studio.
                </div>
                <div style={{ display: "flex", gap: 8, justifyContent: "center" }}>
                  <button type="button" className="btn btn-primary btn-xs" onClick={() => void pickFileAndImport("xmp")}>
                    Import .xmp File…
                  </button>
                  <button type="button" className="btn btn-secondary btn-xs" onClick={() => void pickXmpFolder()}>
                    Import Preset Folder…
                  </button>
                </div>
              </div>
            ) : (
              xmpPresets.map((pr, idx) => (
                <div key={`${pr.name}-${idx}`} className="enhance-card" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{pr.name}</div>
                    <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                      Exp {pr.exposure >= 0 ? "+" : ""}{pr.exposure.toFixed(2)} · Contrast {pr.contrast} · Clarity {pr.clarity} · Dehaze {pr.dehaze} · {pr.matchedFields} Lightroom fields mapped
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    disabled={!activeLayer || busy}
                    onClick={() => {
                      onApplyXmpInDevelop(pr);
                      onClose();
                    }}
                  >
                    <Sparkle size={12} /> Open in Develop Studio
                  </button>
                </div>
              ))
            )
          )}

          {tab === "brushes" && (
            brushes.length === 0 ? (
              <div className="enhance-card" style={{ textAlign: "center", padding: 28 }}>
                <PaintBrush size={28} weight="duotone" style={{ opacity: 0.65, margin: "0 auto 8px" }} />
                <div style={{ fontWeight: 600, marginBottom: 4 }}>Import Photoshop .abr Brushes (v1, v2 &amp; v6+ with Dynamics)</div>
                <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginBottom: 12 }}>
                  Extracts sampled tips plus <code>8BIMdesc</code> diameter, spacing, hardness, angle, roundness, and scatter.
                </div>
                <button type="button" className="btn btn-primary btn-xs" onClick={() => void pickFileAndImport("brushes")}>
                  Choose .abr Brush Pack…
                </button>
              </div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))", gap: 8 }}>
                <button type="button" className="btn btn-primary" onClick={onOpenBrushLibrary}>Open Brush Library…</button>
                {brushes.map((b, i) => (
                  <div key={`${b.name}-${i}`} className="enhance-card" style={{ alignItems: "center", gap: 6, padding: 10 }}>
                    <img src={b.dataUrl} alt={b.name} style={{ width: 52, height: 52, objectFit: "contain", background: "#0b0e14", borderRadius: 6, padding: 4 }} />
                    <div style={{ fontWeight: 600, fontSize: 12, textAlign: "center" }}>{b.name}</div>
                    <div style={{ fontSize: 10.5, color: "var(--ink-secondary)" }}>
                      {Math.round(b.diameter ?? b.width)}px · Spc {Math.round(b.spacing * 100)}% · Hrd {Math.round(b.hardness ?? 100)}%
                    </div>
                  </div>
                ))}
              </div>
            )
          )}

          {tab === "gradients" && (
            gradients.length === 0 ? (
              <div className="enhance-card" style={{ textAlign: "center", padding: 28 }}>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>Import Photoshop .grd Gradient Libraries</div>
                <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginBottom: 12 }}>
                  Reads multi-stop RGB/HSB/CMYK/Lab gradients and opacity stops for instant canvas gradient fills and Develop Gradient Maps.
                </div>
                <button type="button" className="btn btn-primary btn-xs" onClick={() => void pickFileAndImport("gradients")}>
                  Choose .grd File…
                </button>
              </div>
            ) : (
              gradients.map((g, i) => {
                const cssStops = g.stops.map((s) => `${s.hex} ${(s.position * 100).toFixed(1)}%`).join(", ");
                return (
                  <div key={`${g.name}-${i}`} className="enhance-card" style={{ gap: 6 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong>{g.name} ({g.stops.length} stops)</strong>
                      <button
                        type="button"
                        className="btn btn-primary btn-xs"
                        disabled={!activeLayer || busy}
                        onClick={() => void onApplyGradientFill(g)}
                      >
                        Apply Gradient to Layer
                      </button>
                    </div>
                    <div style={{ height: 22, borderRadius: 6, background: `linear-gradient(90deg, ${cssStops})`, border: "1px solid var(--border-subtle)" }} />
                  </div>
                );
              })
            )
          )}

          {tab === "patterns" && (
            patterns.length === 0 ? (
              <div className="enhance-card" style={{ textAlign: "center", padding: 28 }}>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>Import Photoshop .pat Seamless Pattern Libraries</div>
                <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginBottom: 12 }}>
                  Decodes RGB, Grayscale, Indexed &amp; 16-bit pattern tiles and stamps them seamlessly across a new pattern fill layer.
                </div>
                <button type="button" className="btn btn-primary btn-xs" onClick={() => void pickFileAndImport("patterns")}>
                  Choose .pat File…
                </button>
              </div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 8 }}>
                {patterns.map((p, i) => (
                  <div key={`${p.id}-${i}`} className="enhance-card" style={{ gap: 6, padding: 10 }}>
                    <div
                      style={{
                        height: 82,
                        borderRadius: 6,
                        backgroundImage: `url(${p.dataUrl})`,
                        backgroundRepeat: "repeat",
                        border: "1px solid var(--border-subtle)",
                      }}
                    />
                    <div style={{ fontWeight: 600, fontSize: 12 }}>{p.name}</div>
                    <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>{p.width}×{p.height} px</div>
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      disabled={busy}
                      onClick={() => void onApplyPatternLayer(p)}
                    >
                      Stamp Pattern Layer
                    </button>
                  </div>
                ))}
              </div>
            )
          )}

          {tab === "styles" && (
            styles.length === 0 ? (
              <div className="enhance-card" style={{ textAlign: "center", padding: 28 }}>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>Import Photoshop .asl Layer Styles</div>
                <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginBottom: 12 }}>
                  Maps Drop Shadow, Inner Shadow, Outer/Inner Glow, Stroke, Bevel, Color Overlay &amp; Gradient Overlay directly to live Layer Styles.
                </div>
                <button type="button" className="btn btn-primary btn-xs" onClick={() => void pickFileAndImport("styles")}>
                  Choose .asl File…
                </button>
              </div>
            ) : (
              styles.map((st, i) => (
                <div key={`${st.name}-${i}`} className="enhance-card" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{st.name}</div>
                    <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                      {st.mappedEffects.length > 0 ? st.mappedEffects.join(" · ") : "Base style parameters"}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    disabled={!activeLayer || busy}
                    onClick={() => void onApplyStyleToActiveLayer(st.styles, st.name)}
                  >
                    <Sparkle size={12} /> Apply to Active Layer
                  </button>
                </div>
              ))
            )
          )}

          {tab === "actions" && (
            actions.length === 0 ? (
              <div className="enhance-card" style={{ textAlign: "center", padding: 28 }}>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>Import &amp; Compile Photoshop .atn Actions → NeuralChroma Skills</div>
                <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginBottom: 12 }}>
                  Translates standard Photoshop Action steps into runnable NeuralChroma Macro Skills with an honest compatibility breakdown for every step.
                </div>
                <button type="button" className="btn btn-primary btn-xs" onClick={() => void pickFileAndImport("actions")}>
                  Choose .atn Action Set…
                </button>
              </div>
            ) : (
              actions.map((act, i) => (
                <div key={`${act.name}-${i}`} className="enhance-card" style={{ gap: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <div>
                      <strong>{act.setName} / {act.name}</strong>
                      <div style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                        {act.mappedSteps}/{act.totalSteps} steps mapped natively
                        {act.unsupportedSteps > 0 ? ` · ${act.unsupportedSteps} Photoshop-only step(s) flagged below` : " · 100% native"}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        disabled={act.skill.steps.length === 0}
                        onClick={() => void handleSaveActionSkill(act)}
                      >
                        Save as Macro Skill
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-xs"
                        disabled={!activeLayer || busy || act.skill.steps.length === 0}
                        onClick={() => void onRunCompiledSkill(act.skill)}
                      >
                        <Play size={11} weight="fill" /> Run Mapped Steps
                      </button>
                    </div>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {act.report.map((step) => (
                      <div key={step.index} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5 }}>
                        {step.mapped ? (
                          <CheckCircle size={13} color="#34d399" weight="fill" />
                        ) : (
                          <WarningCircle size={13} color="#f59e0b" weight="fill" />
                        )}
                        <span style={{ fontWeight: 600 }}>#{step.index} {step.psName}</span>
                        <span style={{ color: "var(--ink-secondary)" }}>— {step.note}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )
          )}
        </div>
      </div>

      <div className="dialog-footer" style={{ display: "flex", justifyContent: "flex-end" }}>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
};
