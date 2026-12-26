import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  MagnifyingGlass,
  Sparkle,
  TextAlignCenter,
  TextAlignJustify,
  TextAlignLeft,
  TextAlignRight,
  TextT,
} from "@phosphor-icons/react";
import { LayerNode, type InlineStyle, type TypeRun } from "../protocol";
import { changeInline, reflowType } from "../utils/inlineType";
import {
  TYPE_PRESETS,
  describeTypePresetChange,
  findMissingFonts,
  isFontListReliable,
  loadFavoriteFonts,
  persistFavoriteFonts,
  resolveTypePreset,
  substituteFontFace,
  summarizeTypePreset,
  toggleFavoriteFont,
} from "../utils/typePresets";
import { StudioSlider } from "./StudioSlider";

export interface TextUpdatePayload {
  styleRuns?:TypeRun[];
  layerId: string;
  content?: string;
  font?: string;
  fontSize?: number;
  colorHex?: string;
  lineSpacing?: number;
  letterSpacing?: number;
  justify?: "left" | "center" | "right" | "fill";
  boxMode?: "dynamic" | "fixed";
  boxWidth?: number;
  boxHeight?: number;
}

interface TextInspectorProps {
  layer: LayerNode;
  availableFonts: string[];
  busy: boolean;
  onUpdateText: (params: TextUpdatePayload) => void;
  onAddDropShadow?: () => void;
}

const FALLBACK_FONTS = [
  "Helvetica Neue",
  "Avenir Next",
  "SF Pro Display",
  "Georgia",
  "Baskerville",
  "Futura",
  "Menlo",
  "Sans-serif",
];

export const TextInspector: React.FC<TextInspectorProps> = ({
  layer,
  availableFonts,
  busy,
  onUpdateText,
  onAddDropShadow,
}) => {
  const t = layer.text;
  const [content, setContent] = useState(t?.content ?? "");
  const [[start,end], setRange] = useState([0,0]);
  const [inlineError, setInlineError] = useState("");
  const runs = reflowType(t?.content??"",content,t?.styleRuns??[]);
  const selected = runs.find(r=>start>=r.start&&start<r.end);
  const [font, setFont] = useState(t?.font ?? "");
  const [fontQuery, setFontQuery] = useState("");
  const [fontListOpen, setFontListOpen] = useState(false);
  const [fontDropdownStyle, setFontDropdownStyle] = useState<React.CSSProperties>({});
  const fontTriggerRef = useRef<HTMLButtonElement | null>(null);
  const fontDropdownRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!fontListOpen || !fontTriggerRef.current) return;
    const rect = fontTriggerRef.current.getBoundingClientRect();
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const width = Math.max(rect.width, 220);
    const left = Math.max(8, Math.min(rect.left, vw - width - 8));
    if (spaceBelow >= 200 || spaceBelow >= spaceAbove) {
      setFontDropdownStyle({
        position: "fixed",
        top: rect.bottom + 4,
        left,
        width,
        maxHeight: Math.min(280, Math.max(150, spaceBelow)),
        zIndex: 85,
      });
    } else {
      setFontDropdownStyle({
        position: "fixed",
        bottom: vh - rect.top + 4,
        left,
        width,
        maxHeight: Math.min(280, Math.max(150, spaceAbove)),
        zIndex: 85,
      });
    }
  }, [fontListOpen]);

  useEffect(() => {
    if (!fontListOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (fontTriggerRef.current?.contains(target) || fontDropdownRef.current?.contains(target)) {
        return;
      }
      setFontListOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setFontListOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [fontListOpen]);
  const [fontSize, setFontSize] = useState(t?.fontSize ?? 48);
  const [lineSpacing, setLineSpacing] = useState(t?.lineSpacing ?? 0);
  const [letterSpacing, setLetterSpacing] = useState(t?.letterSpacing ?? 0);
  const [justify, setJustify] = useState<"left" | "center" | "right" | "fill">(
    t?.justify ?? "left"
  );
  const [boxMode, setBoxMode] = useState<"dynamic" | "fixed">(t?.boxMode ?? "dynamic");
  const [boxWidth, setBoxWidth] = useState(
    t?.boxWidth && t.boxWidth > 0 ? Math.round(t.boxWidth) : Math.max(180, layer.width)
  );
  const [boxHeight, setBoxHeight] = useState(
    t?.boxHeight && t.boxHeight > 0 ? Math.round(t.boxHeight) : Math.max(80, layer.height)
  );
  const [colorHex, setColorHex] = useState(t?.colorHex ?? "#ffffff");

  useEffect(() => {
    setContent(t?.content ?? "");
    setRange([0,0]);
    setFont(t?.font ?? "");
    setFontSize(t?.fontSize ?? 48);
    setLineSpacing(t?.lineSpacing ?? 0);
    setLetterSpacing(t?.letterSpacing ?? 0);
    setJustify(t?.justify ?? "left");
    setBoxMode(t?.boxMode ?? "dynamic");
    setBoxWidth(
      t?.boxWidth && t.boxWidth > 0 ? Math.round(t.boxWidth) : Math.max(180, layer.width)
    );
    setBoxHeight(
      t?.boxHeight && t.boxHeight > 0 ? Math.round(t.boxHeight) : Math.max(80, layer.height)
    );
    setColorHex(t?.colorHex ?? "#ffffff");
    setSubstituteFace("");
  }, [
    layer.id,
    layer.width,
    layer.height,
    t?.content,
    t?.font,
    t?.fontSize,
    t?.lineSpacing,
    t?.letterSpacing,
    t?.justify,
    t?.boxMode,
    t?.boxWidth,
    t?.boxHeight,
    t?.colorHex,
  ]);

  const fontPool = useMemo(() => {
    const base = availableFonts.length > 0 ? availableFonts : FALLBACK_FONTS;
    const q = fontQuery.trim().toLowerCase();
    const list = q ? base.filter((f) => f.toLowerCase().includes(q)) : base;
    return list.slice(0, 48);
  }, [availableFonts, fontQuery]);

  const [favorites, setFavorites] = useState<string[]>(() => loadFavoriteFonts());
  const [substituteFace, setSubstituteFace] = useState("");

  const fontListReliable = isFontListReliable(availableFonts);
  const missingFonts = useMemo(
    () => findMissingFonts(t?.font ?? "", t?.styleRuns ?? [], availableFonts),
    [t?.font, t?.styleRuns, availableFonts]
  );

  const toggleFavorite = (face: string) => {
    setFavorites((prev) => {
      const next = toggleFavoriteFont(prev, face);
      persistFavoriteFonts(next);
      return next;
    });
  };

  const currentTypeValues = { lineSpacing, letterSpacing, justify };

  const dirty =
    content !== (t?.content ?? "") ||
    font !== (t?.font ?? "") ||
    Math.abs(fontSize - (t?.fontSize ?? 48)) > 0.05 ||
    Math.abs(lineSpacing - (t?.lineSpacing ?? 0)) > 0.05 ||
    Math.abs(letterSpacing - (t?.letterSpacing ?? 0)) > 0.05 ||
    justify !== (t?.justify ?? "left") ||
    boxMode !== (t?.boxMode ?? "dynamic") ||
    (boxMode === "fixed" &&
      (Math.abs(boxWidth - (t?.boxWidth ?? 0)) > 0.5 ||
        Math.abs(boxHeight - (t?.boxHeight ?? 0)) > 0.5)) ||
    colorHex.toLowerCase() !== (t?.colorHex ?? "#ffffff").toLowerCase();

  const pendingColorTimerRef = useRef<number | null>(null);
  const pendingColorHexRef = useRef<string | null>(null);
  const applyAllRef = useRef<(override?: Partial<TextUpdatePayload>) => void>(() => {});

  const cancelPendingColorDebounce = () => {
    pendingColorHexRef.current = null;
    if (pendingColorTimerRef.current !== null) {
      window.clearTimeout(pendingColorTimerRef.current);
      pendingColorTimerRef.current = null;
    }
  };

  useEffect(() => {
    cancelPendingColorDebounce();
    return () => cancelPendingColorDebounce();
  }, [layer.id]);

  const applyAll = (override?: Partial<TextUpdatePayload>) => {
    cancelPendingColorDebounce();
    const nextContent = override?.content ?? content;
    if (!nextContent.trim() || busy) return;
    const nextBoxMode = override?.boxMode ?? boxMode;
    onUpdateText({
      layerId: layer.id,
      content: nextContent,
      ...(override?.styleRuns !== undefined ? {styleRuns:override.styleRuns} : {}),
      font: (override?.font ?? font) || undefined,
      fontSize: Math.max(4, Math.min(1000, override?.fontSize ?? fontSize)),
      colorHex: override?.colorHex ?? colorHex,
      lineSpacing: override?.lineSpacing ?? lineSpacing,
      letterSpacing: override?.letterSpacing ?? letterSpacing,
      justify: override?.justify ?? justify,
      boxMode: nextBoxMode,
      boxWidth: nextBoxMode === "fixed" ? Math.max(20, override?.boxWidth ?? boxWidth) : 0,
      boxHeight: nextBoxMode === "fixed" ? Math.max(20, override?.boxHeight ?? boxHeight) : 0,
    });
  };
  applyAllRef.current = applyAll;
  function formatRange(patch:InlineStyle|null) {
    const styleRuns=changeInline(content,runs,start,end,patch);
    if(styleRuns.length>256){setInlineError("This layer has reached the limit of 256 text ranges.");return;}
    setInlineError("");
    applyAll({styleRuns});
  }

  const flushColorHex = (hex: string) => {
    cancelPendingColorDebounce();
    applyAllRef.current({ colorHex: hex });
  };

  // Trailing debounce: commit ONCE after color-well dragging pauses (or on blur) using
  // applyAllRef so the callback never invokes a stale closure or bleeds across layer switches.
  const scheduleColorHex = (hex: string) => {
    pendingColorHexRef.current = hex;
    if (pendingColorTimerRef.current !== null) {
      window.clearTimeout(pendingColorTimerRef.current);
    }
    pendingColorTimerRef.current = window.setTimeout(() => {
      pendingColorTimerRef.current = null;
      const latest = pendingColorHexRef.current;
      pendingColorHexRef.current = null;
      if (latest) applyAllRef.current({ colorHex: latest });
    }, 260);
  };

  return (
    <section className="inspector-section typo-inspector" aria-label="Typography Inspector">
      <div className="section-header">
        <h3 className="section-title">
          <TextT size={13} weight="bold" style={{ marginRight: 4 }} aria-hidden="true" />
          Typography
        </h3>
        <span className="typo-badge">Editable Type</span>
      </div>

      {t?.hasMarkup && !t.styleRuns && (
        <p className="field-hint typo-mixed-hint">
          Mixed inline formatting detected — applying typography unifies the layer cleanly.
        </p>
      )}

      {/* Text content */}
      <label htmlFor="text-content-edit" className="visually-hidden">
        Text content
      </label>
      <textarea
        id="text-content-edit"
        className="text-area-input"
        rows={2}
        value={content}
        disabled={busy}
        placeholder="Type your headline or copy…"
        onSelect={e=>{
          const el=e.currentTarget;
          setRange([Array.from(el.value.slice(0,el.selectionStart)).length, Array.from(el.value.slice(0,el.selectionEnd)).length]);
        }}
        onChange={(e) => setContent(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            applyAll();
          }
        }}
      />

      <p className="meta-dim" style={{margin:"4px 0"}}>Select text above to format individual words.</p>
      <fieldset disabled={busy||start>=end} style={{display:"flex",gap:4,flexWrap:"wrap",padding:0,border:0,margin:"0 0 8px"}}>
        {(["bold","italic","underline","strike"] as const).map((key,i)=>
          <button type="button" key={key} title={key} aria-label={key} aria-pressed={!!selected?.[key]}
            className="pill-toggle" onMouseDown={e=>e.preventDefault()} onClick={()=>formatRange({[key]:!selected?.[key]})}
            style={{fontWeight:i===0?800:400,fontStyle:i===1?"italic":"normal",textDecoration:i===2?"underline":i===3?"line-through":"none"}}>
            {["B","I","U","S"][i]}</button>)}
        <input type="color" aria-label="Selection color" value={selected?.colorHex??colorHex}
          style={{width:30,height:26}} onChange={e=>formatRange({colorHex:e.target.value})}/>
        <button type="button" className="btn btn-secondary" onClick={()=>formatRange(null)}>Clear</button>
        <select aria-label="Selection font" className="text-input" style={{flex:"1 1 110px",minWidth:0}}
          value={selected?.font??""} onChange={e=>formatRange({font:e.target.value||undefined})}>
          <option value="">Layer font</option>
          {(availableFonts.length?availableFonts:FALLBACK_FONTS).map(f=><option key={f} value={f}>{f}</option>)}
        </select>
        <input key={layer.id+"-"+start+"-"+end+"-"+selected?.fontSize} type="number" aria-label="Selection size" min={4} max={1000}
          className="text-input" style={{width:60}} defaultValue={selected?.fontSize??fontSize}
          onKeyDown={e=>{if(e.key==="Enter")e.currentTarget.blur()}} onBlur={e=>{
            const size=Number(e.target.value);
            if(size>=4&&size<=1000&&size!==(selected?.fontSize??fontSize))formatRange({fontSize:size});
          }}/>
      </fieldset>
      {inlineError&&<output role="alert">{inlineError}</output>}
      {/* Searchable Font Picker with live preview */}
      <div className="typo-font-picker">
        <button
          ref={fontTriggerRef}
          type="button"
          className="typo-font-trigger"
          disabled={busy}
          aria-expanded={fontListOpen}
          onClick={() => setFontListOpen((o) => !o)}
          title="Choose font family"
        >
          <span
            className="typo-font-preview"
            style={{ fontFamily: font ? `"${font}", sans-serif` : undefined }}
          >
            {font || "System Sans"}
          </span>
          <span className="meta-dim">{fontListOpen ? "▲" : "▼"}</span>
        </button>

        {fontListOpen &&
          createPortal(
            <div
              ref={fontDropdownRef}
              className="typo-font-dropdown"
              style={fontDropdownStyle}
            >
              <div className="typo-font-search">
                <MagnifyingGlass size={12} aria-hidden="true" />
                <input
                  type="text"
                  placeholder="Search installed fonts…"
                  value={fontQuery}
                  autoFocus
                  onChange={(e) => setFontQuery(e.target.value)}
                />
              </div>
              {favorites.length > 0 && (
                <div className="typo-font-favorites">
                  <p className="meta-dim" style={{ margin: "0 0 4px" }}>Favorites</p>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 8 }}>
                    {favorites.map((name) => (
                      <button
                        key={name}
                        type="button"
                        className={`pill-toggle ${name === font ? "is-active" : ""}`}
                        title={`Use ${name}`}
                        aria-label={`Use favorite font ${name}`}
                        aria-pressed={name === font}
                        disabled={busy}
                        style={{ fontFamily: `"${name}", sans-serif` }}
                        onClick={() => {
                          setFont(name);
                          setFontListOpen(false);
                          setFontQuery("");
                          applyAll({ font: name });
                        }}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="typo-font-list scroller" role="listbox" aria-label="Fonts">
                {fontPool.length === 0 ? (
                  <div className="empty-hint">No matching fonts</div>
                ) : (
                  fontPool.map((name) => {
                    const isFav = favorites.some((f) => f.toLowerCase() === name.toLowerCase());
                    return (
                      <div key={name} style={{ display: "flex", gap: 2, alignItems: "stretch" }}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={name === font}
                          className={`typo-font-option ${name === font ? "is-active" : ""}`}
                          style={{ fontFamily: `"${name}", sans-serif`, flex: "1 1 auto", minWidth: 0 }}
                          onClick={() => {
                            setFont(name);
                            setFontListOpen(false);
                            setFontQuery("");
                            applyAll({ font: name });
                          }}
                        >
                          <span>{name}</span>
                          <span className="typo-font-sample">Aa</span>
                        </button>
                        <button
                          type="button"
                          className="pill-toggle"
                          title={isFav ? `Remove ${name} from favorites` : `Save ${name} as a favorite`}
                          aria-label={isFav ? `Remove ${name} from favorites` : `Save ${name} as a favorite`}
                          aria-pressed={isFav}
                          onClick={() => toggleFavorite(name)}
                        >
                          {isFav ? "\u2605" : "\u2606"}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>,
            document.body
          )}
      </div>

      {fontListReliable && missingFonts.faces.length > 0 && (
        <div className="field-hint typo-mixed-hint" role="alert" style={{ marginTop: 8 }}>
          <span>
            {missingFonts.faces.length === 1 ? "This face" : "These faces"} {" "}
            {missingFonts.faces.map((face) => `"${face}"`).join(", ")} {" "}
            {missingFonts.faces.length === 1 ? "is" : "are"} not installed here. Nothing was
            replaced automatically — pick a substitute for an explicit swap.
          </span>
          {missingFonts.faces.map((face) => (
            <div key={face} style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 6 }}>
              <span
                className="tabular"
                style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 140 }}
                title={face}
              >
                {face} →
              </span>
              <select
                aria-label={`Substitute face for ${face}`}
                className="text-input"
                style={{ flex: "1 1 auto", minWidth: 0 }}
                value={substituteFace}
                disabled={busy}
                onChange={(e) => setSubstituteFace(e.target.value)}
              >
                <option value="">Choose substitute…</option>
                {availableFonts.map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy || !substituteFace}
                onClick={() => {
                  const nextSub = substituteFontFace(font || t?.font || "", runs, face, substituteFace);
                  setFont(nextSub.font);
                  applyAll({ font: nextSub.font || undefined, styleRuns: nextSub.styleRuns });
                }}
              >
                Substitute
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Compact typesetting presets (relative leading/tracking + alignment) */}
      <div className="typo-row-controls" role="group" aria-label="Typesetting presets" style={{ flexWrap: "wrap" }}>
        {TYPE_PRESETS.map((preset) => {
          const resolved = resolveTypePreset(preset, fontSize);
          const change = describeTypePresetChange(currentTypeValues, resolved);
          return (
            <button
              key={preset.id}
              type="button"
              className="pill-toggle"
              disabled={busy}
              title={`${preset.blurb}. Applies ${change}.`}
              aria-label={`Apply ${preset.label} preset (${change})`}
              onClick={() => {
                setLineSpacing(resolved.lineSpacing);
                setLetterSpacing(resolved.letterSpacing);
                setJustify(resolved.justify);
                applyAll({
                  lineSpacing: resolved.lineSpacing,
                  letterSpacing: resolved.letterSpacing,
                  justify: resolved.justify,
                });
              }}
            >
              {preset.label}
              <span className="meta-dim"> · {summarizeTypePreset(resolved)}</span>
            </button>
          );
        })}
      </div>

      {/* Size, Line Height, Tracking (all click-to-type AND drag-to-scrub!) */}
      <div className="slider-stack" style={{ marginTop: 8 }}>
        <StudioSlider
          id="text-size-input"
          label="Size"
          min={8}
          max={240}
          step={1}
          defaultValue={48}
          unit=" px"
          value={fontSize}
          disabled={busy}
          onChange={(v) => setFontSize(v)}
          onEnd={(v) => applyAll({ fontSize: v })}
        />
        <div className="typo-dual-sliders">
          <StudioSlider
            id="text-leading-input"
            label="Line Space"
            min={-30}
            max={120}
            step={1}
            defaultValue={0}
            unit=" px"
            compact
            value={lineSpacing}
            disabled={busy}
            onChange={(v) => setLineSpacing(v)}
            onEnd={(v) => applyAll({ lineSpacing: v })}
          />
          <StudioSlider
            id="text-tracking-input"
            label="Tracking"
            min={-15}
            max={60}
            step={0.5}
            defaultValue={0}
            unit=" px"
            compact
            value={letterSpacing}
            disabled={busy}
            onChange={(v) => setLetterSpacing(v)}
            onEnd={(v) => applyAll({ letterSpacing: v })}
          />
        </div>
      </div>

      {/* Alignment + Box Mode */}
      <div className="typo-row-controls">
        <div className="segmented-mini" role="group" aria-label="Text alignment">
          {(
            [
              ["left", "Align Left", <TextAlignLeft key="l" size={13} />],
              ["center", "Align Center", <TextAlignCenter key="c" size={13} />],
              ["right", "Align Right", <TextAlignRight key="r" size={13} />],
              ["fill", "Justify", <TextAlignJustify key="f" size={13} />],
            ] as const
          ).map(([val, title, icon]) => (
            <button
              key={val}
              type="button"
              className={`seg-btn ${justify === val ? "is-active" : ""}`}
              title={title}
              aria-label={title}
              aria-pressed={justify === val}
              disabled={busy}
              onClick={() => {
                setJustify(val);
                applyAll({ justify: val });
              }}
            >
              {icon}
            </button>
          ))}
        </div>

        <div className="segmented-mini" role="group" aria-label="Text box resizing">
          <button
            type="button"
            className={`seg-btn ${boxMode === "dynamic" ? "is-active" : ""}`}
            aria-pressed={boxMode === "dynamic"}
            disabled={busy}
            onClick={() => {
              setBoxMode("dynamic");
              applyAll({ boxMode: "dynamic" });
            }}
            title="Auto-size box to fit text"
          >
            Auto
          </button>
          <button
            type="button"
            className={`seg-btn ${boxMode === "fixed" ? "is-active" : ""}`}
            aria-pressed={boxMode === "fixed"}
            disabled={busy}
            onClick={() => {
              setBoxMode("fixed");
              applyAll({ boxMode: "fixed", boxWidth, boxHeight });
            }}
            title="Wrap text inside a fixed width & height frame"
          >
            Fixed
          </button>
        </div>
      </div>

      {boxMode === "fixed" && (
        <div className="typo-box-dims">
          <label className="typo-dim-field">
            <span>W</span>
            <input
              type="number"
              min={20}
              max={16000}
              value={boxWidth}
              disabled={busy}
              onChange={(e) => setBoxWidth(Math.max(20, parseInt(e.target.value, 10) || 20))}
              onBlur={() => applyAll({ boxMode: "fixed", boxWidth, boxHeight })}
            />
          </label>
          <label className="typo-dim-field">
            <span>H</span>
            <input
              type="number"
              min={20}
              max={16000}
              value={boxHeight}
              disabled={busy}
              onChange={(e) => setBoxHeight(Math.max(20, parseInt(e.target.value, 10) || 20))}
              onBlur={() => applyAll({ boxMode: "fixed", boxWidth, boxHeight })}
            />
          </label>
        </div>
      )}

      {/* Fill color + Drop Shadow shortcut + Apply */}
      <div className="blur-actions" style={{ marginTop: 8 }}>
        <label className="checkbox-label" title="Text fill color">
          <input
            type="color"
            className="color-well"
            value={colorHex}
            disabled={busy}
            onChange={(e) => {
              const nextHex = e.target.value;
              setColorHex(nextHex);
              scheduleColorHex(nextHex);
            }}
            onBlur={(e) => {
              if (pendingColorHexRef.current) {
                flushColorHex(e.target.value);
              }
            }}
          />
          <span className="tabular">{colorHex.toUpperCase()}</span>
        </label>

        <div style={{ display: "flex", gap: 6 }}>
          {onAddDropShadow && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={onAddDropShadow}
              title="Add a live editable Drop Shadow effect"
            >
              <Sparkle size={12} aria-hidden="true" />
              Shadow
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !dirty || !content.trim()}
            onClick={() => applyAll()}
            title="Apply text changes (⌘Enter)"
          >
            Apply
          </button>
        </div>
      </div>
    </section>
  );
};
