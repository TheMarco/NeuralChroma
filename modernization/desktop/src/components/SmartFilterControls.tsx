import { useState } from "react";
import { ArrowDown, ArrowUp, ArrowsLeftRight } from "@phosphor-icons/react";
import type { FilterNode, LayerNode } from "../protocol";

interface Props {
  layer: LayerNode;
  selected: FilterNode | null | undefined;
  busy: boolean;
  hasSelection: boolean;
  onSelect: (id: string) => void;
  onEditMask: () => void;
  onEdit: (command: string, args: Record<string, unknown>) => void;
}

const modes = [
  ["replace", "Replace"], ["normal", "Normal"], ["multiply", "Multiply"], ["screen", "Screen"],
  ["overlay", "Overlay"], ["softlight", "Soft Light"], ["hardlight", "Hard Light"],
  ["darken-only", "Darken"], ["lighten-only", "Lighten"], ["difference", "Difference"],
  ["dodge", "Color Dodge"], ["burn", "Color Burn"],
];

function BlendControls({ fx, busy, apply }: {
  fx: FilterNode; busy: boolean; apply: (options: Record<string, unknown>) => void;
}) {
  const original = Math.round((fx.opacity ?? 1) * 100);
  const mode = fx.blendMode ?? "replace";
  const [amount, setAmount] = useState(original);
  const [blend, setBlend] = useState(mode);
  return (
    <>
      <div style={{ display: "flex", gap: 6 }}>
        <select className="select-input" aria-label="Filter blend mode" style={{ flex: 1, minWidth: 0 }}
          disabled={busy} value={blend} onChange={(e) => setBlend(e.target.value)}>
          {!modes.some(([key]) => key === mode) && <option value={mode}>{mode}</option>}
          {modes.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
        <button type="button" className="btn btn-secondary btn-xs"
          disabled={busy || (amount === original && blend === mode)}
          onClick={() => apply({ opacity: amount / 100, blendMode: blend })}>Apply</button>
      </div>
      <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
        Opacity
        <input style={{ minWidth: 0, flex: 1 }} aria-label="Filter opacity" type="range" min={0} max={100}
          disabled={busy} value={amount} onChange={(e) => setAmount(Number(e.target.value))} />
        <output style={{ width: 34, textAlign: "right" }}>{amount}%</output>
      </label>
    </>
  );
}

function GradientControls({ layer, busy, onEdit }: Props) {
  const [start, setStart] = useState(layer.adjustment?.startColor ?? "#000000");
  const [end, setEnd] = useState(layer.adjustment?.endColor ?? "#ffffff");
  return (
    <section className="inspector-section" aria-label="Gradient Map">
      <div className="section-header">Gradient Map</div>
      <div style={{ height: 16, borderRadius: 3, margin: "8px 0", background: "linear-gradient(to right," + start + "," + end + ")" }} />
      <div className="blur-actions" style={{ alignItems: "center", flexWrap: "wrap" }}>
        <input aria-label="Shadow color" title="Shadows" type="color" disabled={busy}
          value={start} onChange={(e) => setStart(e.target.value)} />
        <button className="btn btn-secondary btn-xs" title="Reverse gradient" aria-label="Reverse gradient" type="button"
          disabled={busy} onClick={() => { setStart(end); setEnd(start); }}><ArrowsLeftRight /></button>
        <input aria-label="Highlight color" title="Highlights" type="color" disabled={busy}
          value={end} onChange={(e) => setEnd(e.target.value)} />
        <button type="button" className="btn btn-primary btn-xs" disabled={busy}
          onClick={() => onEdit("layer.gradientMap", { layerId: layer.id, startColor: start, endColor: end })}>Apply</button>
      </div>
    </section>
  );
}

export function SmartFilterControls(props: Props) {
  const { layer, selected, busy, hasSelection, onSelect, onEditMask, onEdit } = props;
  const { filters, hasFilterMask, adjustment, id: layerId } = layer;
  const fx = filters.find((item) => item.id === selected?.id) ?? filters[0];
  const index = fx ? filters.indexOf(fx) : -1;
  const revise = (args: Record<string, unknown>) =>
    onEdit("filter.revise", { layerId, filterId: fx!.id, ...args });
  const mask = (action: string) => onEdit("filter.mask", { layerId, action });
  return (
    <>
      {adjustment?.kind === "gradient-map" &&
        <GradientControls key={[layerId, adjustment.startColor, adjustment.endColor].join("/")} {...props} />}
      {fx && (
        <section className="inspector-section" aria-label="Smart Filter settings" style={{ display: "grid", gap: 8 }}>
          <div className="section-header">{adjustment ? "Adjustment blending" : "Smart Filters"}</div>
          {filters.length > 1 && (
            <div style={{ display: "flex", gap: 4 }}>
              <select className="select-input" aria-label="Active Smart Filter" disabled={busy}
                value={fx.id} onChange={(e) => onSelect(e.target.value)} style={{ minWidth: 0, flex: 1 }}>
                {filters.map((item, i) => <option key={item.id} value={item.id}>{i + 1}. {item.name}</option>)}
              </select>
              {(["up", "down"] as const).map((direction) => (
                <button key={direction} type="button" className="btn btn-secondary btn-xs"
                  title={"Move filter " + direction} aria-label={"Move filter " + direction}
                  disabled={busy || (direction === "up" ? index === 0 : index === filters.length - 1)}
                  onClick={() => revise({ direction })}>{direction === "up" ? <ArrowUp /> : <ArrowDown />}</button>
              ))}
            </div>
          )}
          <BlendControls key={[layerId, fx.id, fx.opacity, fx.blendMode].join("/")} fx={fx} busy={busy} apply={revise} />
          {!adjustment && layer.kind !== "group" && (
            <div className="blur-actions" style={{ flexWrap: "wrap" }}>
              <button className="btn btn-secondary btn-xs" disabled={busy} type="button"
                onClick={onEditMask}>{hasFilterMask ? "Edit Filter Mask" : "Paint Filter Mask"}</button>
              <button className="btn btn-secondary btn-xs" disabled={busy || !hasSelection} type="button"
                title="Show filters inside the selection" onClick={() => mask("selection")}>From Selection</button>
              {hasFilterMask && <>
                <button className="btn btn-secondary btn-xs" disabled={busy} type="button"
                  onClick={() => mask("invert")}>Invert Mask</button>
                <button className="btn btn-secondary btn-xs" disabled={busy} type="button"
                  onClick={() => mask("remove")}>Remove Mask</button>
              </>}
            </div>
          )}
        </section>
      )}
    </>
  );
}
