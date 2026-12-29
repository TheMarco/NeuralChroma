import React, { useEffect, useState } from "react";
import {
  ArrowUpRight,
  Circle,
  LineSegment,
  Rectangle,
  Shapes,
  Sparkle,
  SquareHalf,
} from "@phosphor-icons/react";
import { LayerNode, LayerShapeInfo, ShapeKind } from "../protocol";
import { StudioSlider } from "./StudioSlider";

interface ShapeInspectorProps {
  layer: LayerNode;
  shape: LayerShapeInfo;
  busy: boolean;
  onUpdateShape: (patch: Partial<LayerShapeInfo>) => void;
  onAddDropShadow?: () => void;
}

export const ShapeInspector: React.FC<ShapeInspectorProps> = ({
  shape,
  busy,
  onUpdateShape,
  onAddDropShadow,
}) => {
  const isOpen = shape.kind === "line" || shape.kind === "arrow";
  const [strokeDraft, setStrokeDraft] = useState<number | null>(null);
  const [radiusDraft, setRadiusDraft] = useState<number | null>(null);

  useEffect(() => {
    setStrokeDraft(null);
    setRadiusDraft(null);
  }, [shape.strokeWidth, shape.cornerRadius]);

  return (
    <section className="inspector-section shape-inspector" aria-label="Editable Shape Inspector">
      <div className="section-header">
        <h3 className="section-title">
          <Shapes size={13} weight="fill" style={{ marginRight: 5 }} aria-hidden="true" />
          Vector Shape
        </h3>
        <span className="typo-badge">Parametric</span>
      </div>

      <p className="field-hint">
        Direct pixel edits rasterize this shape. Paint on a new layer or a mask to keep it editable.
      </p>
      <div className="segmented-mini shape-kind-seg" role="group" aria-label="Shape geometry">
        {(
          [
            ["rect", "Rectangle", <Rectangle key="r" size={13} />],
            ["rounded-rect", "Rounded", <SquareHalf key="rr" size={13} />],
            ["ellipse", "Ellipse", <Circle key="e" size={13} />],
            ["line", "Line", <LineSegment key="l" size={13} />],
            ["arrow", "Arrow", <ArrowUpRight key="a" size={13} />],
          ] as Array<[ShapeKind, string, React.ReactNode]>
        ).map(([k, title, icon]) => (
          <button
            key={k}
            type="button"
            className={shape.kind === k ? "is-active" : ""}
            title={title}
            aria-label={title}
            disabled={busy}
            onClick={() =>
              onUpdateShape({
                kind: k,
                fillEnabled: k !== "line" && k !== "arrow" ? true : shape.fillEnabled,
                strokeEnabled: k === "line" || k === "arrow" ? true : shape.strokeEnabled,
              })
            }
          >
            {icon}
          </button>
        ))}
      </div>

      <div className="shape-style-grid">
        {!isOpen && (
          <div className="shape-style-row">
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={shape.fillEnabled}
                disabled={busy}
                onChange={(e) => onUpdateShape({ fillEnabled: e.target.checked })}
              />
              <span>Fill</span>
            </label>
            <label className="shape-swatch-field">
              <input
                type="color"
                className="color-well"
                value={shape.fillHex}
                disabled={busy || !shape.fillEnabled}
                onChange={(e) => onUpdateShape({ fillHex: e.target.value })}
              />
              <span className="tabular">{shape.fillHex.toUpperCase()}</span>
            </label>
          </div>
        )}

        <div className="shape-style-row">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={shape.strokeEnabled}
              disabled={busy}
              onChange={(e) => onUpdateShape({ strokeEnabled: e.target.checked })}
            />
            <span>Stroke</span>
          </label>
          <label className="shape-swatch-field">
            <input
              type="color"
              className="color-well"
              value={shape.strokeHex}
              disabled={busy || !shape.strokeEnabled}
              onChange={(e) => onUpdateShape({ strokeHex: e.target.value })}
            />
            <span className="tabular">{shape.strokeHex.toUpperCase()}</span>
          </label>
        </div>
      </div>

      <div className="slider-stack" style={{ marginTop: 8 }}>
        {shape.strokeEnabled && (
          <StudioSlider
            id="shape-prop-stroke"
            label="Stroke Width"
            min={0.5}
            max={64}
            step={0.5}
            defaultValue={4}
            unit=" px"
            compact
            value={strokeDraft ?? shape.strokeWidth}
            disabled={busy}
            onChange={(v) => setStrokeDraft(v)}
            onEnd={(v) => {
              setStrokeDraft(null);
              onUpdateShape({ strokeWidth: v });
            }}
            onCancel={() => setStrokeDraft(null)}
          />
        )}
        {shape.kind === "rounded-rect" && (
          <StudioSlider
            id="shape-prop-radius"
            label="Corner Radius"
            min={0}
            max={200}
            step={1}
            defaultValue={18}
            unit=" px"
            compact
            value={radiusDraft ?? shape.cornerRadius}
            disabled={busy}
            onChange={(v) => setRadiusDraft(v)}
            onEnd={(v) => {
              setRadiusDraft(null);
              onUpdateShape({ cornerRadius: v });
            }}
            onCancel={() => setRadiusDraft(null)}
          />
        )}
      </div>

      {onAddDropShadow && (
        <div className="blur-actions" style={{ marginTop: 8 }}>
          <span className="meta-dim tabular">
            {Math.round(shape.width)} × {Math.round(shape.height)} px
          </span>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={onAddDropShadow}
          >
            <Sparkle size={12} aria-hidden="true" />
            Add Shadow
          </button>
        </div>
      )}
    </section>
  );
};
