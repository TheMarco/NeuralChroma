import type { ActiveTool, SelectionMode } from "../canvas/TileCanvasController";
import { StudioSlider } from "./StudioSlider";

interface Props {
  tool: ActiveTool;
  onTool: (tool: ActiveTool) => void;
  operation: SelectionMode;
  onOperation: (op: SelectionMode) => void;
  size: number;
  setSize: (n: number) => void;
  radius: number;
  setRadius: (n: number) => void;
  tolerance: number;
  setTolerance: (n: number) => void;
  guide: "loading" | "ready" | "unavailable";
  hasSelection: boolean;
  refineHair: () => void;
  busy: boolean;
}

export function SelectionToolOptions({
  tool, onTool, operation, onOperation, size, setSize, radius, setRadius, tolerance,
  setTolerance, guide, hasSelection, refineHair, busy,
}: Props) {
  const refine = tool === "refine-edge";
  const object = tool === "object-select";
  const quick = tool === "quick-select";
  return (
    <div className="glass-island context-pill" role="group" aria-label="Selection tool options">
      {refine ? <strong className="context-tool-name">Refine Edge</strong> : (
        <div className="segmented-mini" role="group" aria-label="Selection tool">
          {([["wand", "Wand"], ["quick-select", "Quick Selection"], ["object-select", "Object"]] as const)
            .map(([id, label]) => <button type="button" key={id} onClick={() => onTool(id)}
              aria-pressed={tool === id} disabled={busy}>{label}</button>)}
        </div>
      )}
      {!refine && <div className="segmented-mini" role="group" aria-label="Selection operation">
        {([["replace", "New"], ["add", "+ Add"], ["subtract", "− Sub"], ["intersect", "∩ Int"]] as const)
          .map(([op, label]) => <button type="button" key={op} aria-pressed={operation === op}
            onClick={() => onOperation(op)}>{label}</button>)}
      </div>}
      {(quick || refine) && <div className="context-slider-slot">
        <StudioSlider id="opt-selection-brush" label="Brush" min={1} max={1000} step={1}
          defaultValue={36} unit="px" value={size} onChange={v => setSize(Math.round(v))} compact />
      </div>}
      {refine && <div className="context-slider-slot">
        <StudioSlider id="opt-refine-radius" label="Radius" min={1} max={96} step={1}
          defaultValue={12} unit="px" value={radius} onChange={v => setRadius(Math.round(v))} compact />
      </div>}
      {(quick || (object && guide === "unavailable")) && <div className="context-slider-slot">
        <StudioSlider id="opt-edge-tolerance" label="Tolerance" min={0} max={120} step={1}
          defaultValue={24} value={tolerance} onChange={v => setTolerance(Math.round(v))} compact />
      </div>}
      {object && <span className="inline-label" role="status">
        {guide === "loading" ? "Finding objects…" : guide === "ready" ?
          "Hover to preview · Click or drag a box" : "Edge detection · Click or drag a box"}
      </span>}
      {refine && <>
        <button type="button" className="pill-toggle" disabled={busy || !hasSelection}
          onClick={refineHair} title="Use the current radius around the entire selection">Refine Hair</button>
        <button type="button" className="studio-pill-btn is-accent" disabled={busy}
          onClick={() => onTool("quick-select")}>Done</button>
      </>}
    </div>
  );
}
