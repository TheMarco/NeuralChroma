import React, { useMemo } from "react";
import type { DocumentSnapshot, LayerNode } from "../protocol";

export interface PsdCompatibilityProps {
  doc: DocumentSnapshot;
  bitDepth: number;
}

interface LayerNote {
  path: string;
  detail: string;
}

function hasLiveStyles(layer: LayerNode): boolean {
  const s = layer.styles;
  if (!s) return false;
  return Boolean(
    s.blendIf?.enabled || s.dropShadow?.enabled ||
      s.outerGlow?.enabled ||
      s.stroke?.enabled ||
      s.innerShadow?.enabled ||
      s.innerGlow?.enabled ||
      s.bevel?.enabled ||
      s.colorOverlay?.enabled ||
      s.gradientOverlay?.enabled,
  );
}

function collectNotes(nodes: LayerNode[], trail: string[], out: LayerNote[]): void {
  for (const layer of nodes) {
    if (layer.styleCompanion) continue;
    const name = layer.name?.trim() ? layer.name : "Untitled layer";
    const path = [...trail, name].join(" / ");
    const note = (detail: string) => out.push({ path, detail });
    if (layer.fillSource && layer.fillSource.kind==="pattern") note("This fill exports as rendered pixels. Keep the XCF to edit stops or tiles.");
    if (layer.shape) note("Vector shape exports as a raster preview.");
    if (layer.pathType) note("Path lettering exports as pixels. XCF keeps its editable path and text.");
    if (layer.vectorMask) note("Closed contours export together as a vector mask. XCF keeps the shared path links.");
    if (layer.typeStyleId) note("The text style link is stored in XCF only.");
    if (layer.artboard) note("Artboard bounds and group masks export together. Check the clipping in Photoshop.");
    if (layer.adjustment) {
      note(layer.adjustment.kind === "color-temperature"
        ? "White Balance has no editable PSD adjustment equivalent. Keep the XCF master."
        : "Editable adjustment. Check color and tone after opening in Photoshop.");
    }
    if (hasLiveStyles(layer)) note("Editable layer effects and Blend If ranges. Check the rendered style.");
    const filters = layer.filters?.filter((fx) => fx.operation !== layer.adjustment?.operation) ?? [];
    if (filters.length) {
      const supported = ["gegl:gaussian-blur", "gegl:motion-blur-linear", "gegl:unsharp-mask",
        "gegl:median-blur", "gegl:high-pass", "gegl:invert-gamma", "gegl:pixelize",
        "gimp:posterize", "gimp:threshold", "gegl:brightness-contrast", "gimp:levels", "gegl:levels", "gimp:curves"];
      const skipped = filters.filter((fx) => layer.adjustment || !supported.includes(fx.operation) ||
        (fx.operation === "gimp:threshold" && Number(fx.properties.high ?? 1)!==1) ||
        (fx.operation === "gimp:curves" && (fx.properties.channel === "alpha" ||
          (!!fx.properties.channels && typeof fx.properties.channels === "object" && "alpha" in fx.properties.channels))));
      if (filters.some((fx) => fx.operation === "gegl:median-blur" && ![0, 50, 100].includes(Number(fx.properties.percentile)))) {
        note("Custom percentiles become Median in Photoshop.");
      }
      if (filters.some((fx) => fx.operation === "gegl:pixelize" && fx.properties.sizeX !== fx.properties.sizeY)) {
        note("Mosaic uses the cell width for both dimensions.");
      }
      if (skipped.length) note("These filters are omitted from the editable stack. Keep the XCF master. " +
        skipped.map((fx) => fx.name).join(", "));
      if (skipped.length < filters.length) note(layer.smartObject
        ? "Editable Smart Filters. Check radii, blend modes and masks."
        : "Editable Smart Filters use an embedded copy of the layer pixels.");
    }
    if (layer.kind === "link" || layer.link) note("The external file link becomes a raster preview.");
    if (layer.smartObject) {
      const { sourceWidth, sourceHeight, format } = layer.smartObject;
      if (layer.smartObject.linkedFile) note("PSD embeds the last refreshed file. The local link stays in XCF.");
      note(`Embedded Smart Object · ${sourceWidth} × ${sourceHeight} px · ${format === "xcf" ? "layered PSD" : format.toUpperCase()}. Check scale and perspective. Freeform mesh warps are unsupported.`);
    }
    if (layer.kind === "text" && !filters.length) {
      note(!layer.text?.content || (layer.text.hasMarkup && !layer.text.styleRuns?.length)
        ? "Formatted type exports as a raster preview."
         : layer.text.styleRuns?.length ? "Mixed text stays editable for supported character styles. Verify fonts and line breaks."
        : "Single-style type stays editable. Check fonts, spacing and line breaks.");
    }
    if (layer.kind === "group" && layer.children.length > 0) {
      collectNotes(layer.children, [...trail, name], out);
    }
  }
}

function countLayers(nodes: LayerNode[]): number {
  let n = 0;
  for (const layer of nodes) {
    if (layer.styleCompanion) continue;
    n += 1;
    if (layer.kind === "group") n += countLayers(layer.children);
  }
  return n;
}

export const PsdCompatibility: React.FC<PsdCompatibilityProps> = ({ doc, bitDepth }) => {
  const notes = useMemo(() => {
    const out: LayerNote[] = [];
    collectNotes((doc.layers ?? []), [], out);
    return out;
  }, [doc.layers]);

  const layerCount = useMemo(() => countLayers(doc.layers ?? []), [doc.layers]);

  const depthNotes = useMemo(() => {
    const messages: string[] = [];
    const precision = doc.precision ?? "";
    const docIs32 = precision.startsWith("float");
    const docIs16 = precision.startsWith("u16");
    if (precision.startsWith("half") && bitDepth<32) {
      messages.push("Floating-point values convert to integer channels. Check highlights.");
    } else if (docIs32 && bitDepth <= 16) {
      messages.push(`32-bit document reduced to ${bitDepth}-bit on export. Check highlights.`);
    } else if (docIs16 && bitDepth <= 8) {
      messages.push("16-bit document reduced to 8-bit on export. Check gradients for banding.");
    }
    return messages;
  }, [doc.precision, bitDepth]);

  const summary =
    notes.length === 0
      ? `PSD/PSB preflight — ${layerCount} layer${layerCount === 1 ? "" : "s"} · no layer notes`
      : `PSD/PSB preflight — ${layerCount} layer${layerCount === 1 ? "" : "s"} · ${notes.length} note${notes.length === 1 ? "" : "s"}`;

  return (
    <section
      aria-label="PSD/PSB export preflight"
      className="tabular"
      style={{
        background: "var(--surface-panel)",
        border: "1px solid var(--border-subtle)",
        borderRadius: "var(--radius-control)",
        padding: "8px 10px",
        color: "var(--ink-primary)",
      }}
    >
      <div style={{ fontWeight: 600 }}>{summary}</div>
      <div className="meta-dim" style={{ color: "var(--ink-secondary)", marginTop: 2 }}>
        Includes pixel layers, groups, masks, opacity and clipping. Check the result in the receiving editor.
      </div>
      {!!doc.layerComps?.length && <div style={{color:"var(--ink-warning)", marginTop:4}}>
        Only the current layer arrangement exports. Save as XCF to keep all layer comps.
      </div>}
      {depthNotes.map((message) => (
        <div key={message} style={{ color: "var(--ink-warning)", marginTop: 4 }}>
          {message}
        </div>
      ))}
      {notes.length > 0 && (
        <details style={{ marginTop: 6 }}>
          <summary style={{ cursor: "pointer", color: "var(--accent-focus)" }}>
            Per-layer details ({notes.length})
          </summary>
          <div
            style={{
              maxHeight: 160,
              overflowY: "auto",
              marginTop: 4,
              borderTop: "1px solid var(--border-subtle)",
              paddingTop: 4,
            }}
          >
            <ul style={{ margin: 0, paddingLeft: 18, color: "var(--ink-primary)" }}>
              {notes.map((note, i) => (
                <li key={i} style={{ marginBottom: 2 }}>
                  <span style={{ fontWeight: 600 }}>{note.path}</span>
                  <span style={{ color: "var(--ink-secondary)" }}> — {note.detail}</span>
                </li>
              ))}
            </ul>
          </div>
        </details>
      )}
      <div className="meta-dim" style={{ color: "var(--ink-tertiary)", marginTop: 6 }}>
        Keep the .xcf as the master copy for future edits.
      </div>
    </section>
  );
};
