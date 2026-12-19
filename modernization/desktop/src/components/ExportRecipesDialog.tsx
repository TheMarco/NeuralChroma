import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  DocumentSnapshot,
  ExportRecipe,
  RecipeOutputSpec,
  findLayerById,
  flattenLayers,
  getPortableRecipeJson,
} from "../protocol";

interface ExportRecipesDialogProps {
  open: boolean;
  doc: DocumentSnapshot;
  recipes: ExportRecipe[];
  busy: boolean;
  onClose: () => void;
  onSaveRecipe: (recipe: ExportRecipe) => Promise<void>;
  onDeleteRecipe: (recipeId: string) => Promise<void>;
  onRunRecipe: (recipe: ExportRecipe) => Promise<void>;
}

export function validRecipeFilename(filename: string, format: ExportRecipe["format"]): boolean {
  if (!filename || filename !== filename.trim() || /[\\/\0]/.test(filename)) return false;
  const dot = filename.lastIndexOf(".");
  if (dot < 1) return false;
  const ext = filename.slice(dot + 1).toLowerCase();
  return ext === format || (format === "jpeg" && ext === "jpg") || (format === "tiff" && ext === "tif");
}

function makeDefaultRecipe(doc: DocumentSnapshot): ExportRecipe {
  const flat = flattenLayers(doc.layers);
  const firstGroup = flat.find((e) => e.layer.kind === "group")?.layer;
  return {
    id: `recipe-${Date.now()}`,
    schema: 1,
    name: firstGroup ? `${firstGroup.name} icons` : `${doc.name} variants`,
    sourceKind: firstGroup ? "group" : "document",
    sourceLayerId: firstGroup ? firstGroup.id : null,
    sourceLabel: firstGroup ? firstGroup.name : doc.name,
    boundsMode: firstGroup ? "fixed" : "document",
    boundsX: 0,
    boundsY: 0,
    boundsWidth: Math.min(32, doc.width),
    boundsHeight: Math.min(32, doc.height),
    sampling: "nearest",
    format: "png",
    quality: 90,
    bitDepth: 8,
    matteHex: "#ffffff",
    trim: false,
    outputs: [
      { scale: 1, filename: "marker.png" },
      { scale: 4, filename: "marker@4x.png" },
    ],
  };
}

export const ExportRecipesDialog: React.FC<ExportRecipesDialogProps> = ({
  open,
  doc,
  recipes,
  busy,
  onClose,
  onSaveRecipe,
  onDeleteRecipe,
  onRunRecipe,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [draft, setDraft] = useState<ExportRecipe>(() => makeDefaultRecipe(doc));
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setErrorMsg(null);
      setCopiedId(null);
      setDraft(recipes[0] ?? makeDefaultRecipe(doc));
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [doc, open, recipes]);

  const flatLayers = useMemo(() => flattenLayers(doc.layers), [doc.layers]);

  const boundNode = useMemo(() => {
    if (draft.sourceKind === "document") return null;
    return findLayerById(doc.layers, draft.sourceLayerId);
  }, [doc.layers, draft.sourceKind, draft.sourceLayerId]);

  const invalidOutput = draft.outputs.some((out) => !validRecipeFilename(out.filename, draft.format));
  const missingBinding =
    draft.sourceKind !== "document" && !boundNode;

  const baseW =
    draft.boundsMode === "fixed"
      ? draft.boundsWidth
      : draft.boundsMode === "layer" && boundNode
      ? boundNode.width
      : doc.width;
  const baseH =
    draft.boundsMode === "fixed"
      ? draft.boundsHeight
      : draft.boundsMode === "layer" && boundNode
      ? boundNode.height
      : doc.height;

  const updateOutput = (idx: number, patch: Partial<RecipeOutputSpec>) => {
    setDraft((prev) => ({
      ...prev,
      outputs: prev.outputs.map((o, i) => (i === idx ? { ...o, ...patch } : o)),
    }));
  };

  const handleSave = async () => {
    setErrorMsg(null);
    try {
      await onSaveRecipe(draft);
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog recipe-dialog"
      aria-labelledby="recipes-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="recipes-dialog-title" className="dialog-title">
          Export Recipes (W3 / A06) — {doc.name}
        </h2>
      </div>

      <div className="dialog-body new-doc-body">
        {recipes.length > 0 && (
          <div className="recipe-chips" role="group" aria-label="Saved recipes">
            {recipes.map((r) => (
              <button
                key={r.id}
                type="button"
                className={`btn ${r.id === draft.id ? "btn-primary" : "btn-secondary"}`}
                onClick={() => {
                  setErrorMsg(null);
                  setDraft(r);
                }}
              >
                {r.name}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setErrorMsg(null);
                setDraft(makeDefaultRecipe(doc));
              }}
            >
              + New Recipe
            </button>
          </div>
        )}

        {missingBinding && (
          <div className="resolved-note is-error" role="alert">
            <strong>Missing bound target:</strong> Recipe target{" "}
            <code>{draft.sourceLayerId ?? "unset"}</code> ({draft.sourceLabel}) no
            longer exists in this document. Export is blocked (A06) until you
            explicitly rebind a target below.
          </div>
        )}

        <div className="form-grid">
          <label htmlFor="rec-name" className="field-label">
            Recipe name
          </label>
          <input
            id="rec-name"
            type="text"
            className="text-input"
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />

          <label htmlFor="rec-source-kind" className="field-label">
            Source scope
          </label>
          <select
            id="rec-source-kind"
            className="select-input"
            value={draft.sourceKind}
            onChange={(e) => {
              const kind = e.target.value as "document" | "group" | "layer";
              const candidate =
                kind === "document"
                  ? null
                  : flatLayers.find((x) =>
                      kind === "group" ? x.layer.kind === "group" : true
                    )?.layer ?? null;
              setDraft({
                ...draft,
                sourceKind: kind,
                sourceLayerId: candidate?.id ?? null,
                sourceLabel: candidate?.name ?? doc.name,
              });
            }}
          >
            <option value="document">Whole Document</option>
            <option value="group">Isolated Group (by stable ID)</option>
            <option value="layer">Isolated Layer (by stable ID)</option>
          </select>

          {draft.sourceKind !== "document" && (
            <>
              <label htmlFor="rec-target" className="field-label">
                Bound target
              </label>
              <select
                id="rec-target"
                className="select-input"
                value={draft.sourceLayerId ?? ""}
                onChange={(e) => {
                  const id = e.target.value;
                  const node = findLayerById(doc.layers, id);
                  setDraft({
                    ...draft,
                    sourceLayerId: id || null,
                    sourceLabel: node?.name ?? id,
                  });
                }}
              >
                <option value="">— Select target —</option>
                {flatLayers
                  .filter((x) =>
                    draft.sourceKind === "group"
                      ? x.layer.kind === "group"
                      : x.layer.kind !== "group"
                  )
                  .map(({ layer, depth }) => (
                    <option key={layer.id} value={layer.id}>
                      {"  ".repeat(depth)}
                      {layer.name} ({layer.id})
                    </option>
                  ))}
              </select>
            </>
          )}

          <label htmlFor="rec-bounds" className="field-label">
            Bounds
          </label>
          <select
            id="rec-bounds"
            className="select-input"
            value={draft.boundsMode}
            onChange={(e) =>
              setDraft({
                ...draft,
                boundsMode: e.target.value as "document" | "layer" | "fixed",
              })
            }
          >
            <option value="fixed">Fixed integer rectangle</option>
            <option value="layer">Target layer bounds</option>
            <option value="document">Document bounds</option>
          </select>

          {draft.boundsMode === "fixed" && (
            <>
              <label className="field-label">Rect (X,Y,W,H)</label>
              <div className="inline-pair">
                <input
                  type="number"
                  aria-label="Bounds X"
                  className="text-input tabular"
                  value={draft.boundsX}
                  onChange={(e) =>
                    setDraft({ ...draft, boundsX: parseInt(e.target.value, 10) || 0 })
                  }
                />
                <input
                  type="number"
                  aria-label="Bounds Y"
                  className="text-input tabular"
                  value={draft.boundsY}
                  onChange={(e) =>
                    setDraft({ ...draft, boundsY: parseInt(e.target.value, 10) || 0 })
                  }
                />
                <input
                  type="number"
                  aria-label="Bounds Width"
                  className="text-input tabular"
                  min={1}
                  value={draft.boundsWidth}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      boundsWidth: Math.max(1, parseInt(e.target.value, 10) || 1),
                    })
                  }
                />
                <input
                  type="number"
                  aria-label="Bounds Height"
                  className="text-input tabular"
                  min={1}
                  value={draft.boundsHeight}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      boundsHeight: Math.max(1, parseInt(e.target.value, 10) || 1),
                    })
                  }
                />
              </div>
            </>
          )}

          <label htmlFor="rec-sampling" className="field-label">
            Sampling
          </label>
          <select
            id="rec-sampling"
            className="select-input"
            value={draft.sampling}
            onChange={(e) =>
              setDraft({
                ...draft,
                sampling: e.target.value as "nearest" | "linear" | "cubic",
              })
            }
          >
            <option value="nearest">Nearest-neighbor (crisp pixel icons)</option>
            <option value="linear">Linear</option>
            <option value="cubic">Cubic (smooth scaling)</option>
          </select>

          <label htmlFor="rec-format" className="field-label">
            Format
          </label>
          <select
            id="rec-format"
            className="select-input"
            value={draft.format}
            onChange={(e) => {
              const nextFmt = e.target.value as "png" | "jpeg" | "webp" | "tiff";
              const nextExt = nextFmt === "jpeg" ? "jpg" : nextFmt === "tiff" ? "tif" : nextFmt;
              setDraft((prev) => ({
                ...prev,
                format: nextFmt,
                outputs: prev.outputs.map((o) => ({
                  ...o,
                  filename: /\.(png|jpe?g|webp|tiff?)$/i.test(o.filename)
                    ? o.filename.replace(/\.(png|jpe?g|webp|tiff?)$/i, `.${nextExt}`)
                    : `${o.filename}.${nextExt}`,
                })),
              }));
            }}
          >
            <option value="png">PNG (Alpha)</option>
            <option value="webp">WebP (Alpha)</option>
            <option value="tiff">TIFF (8/16-bit)</option>
            <option value="jpeg">JPEG (Matted)</option>
          </select>
        </div>

        <div className="section-header" style={{ marginTop: 8 }}>
          <h3 className="section-title">Outputs &amp; Scale Preview</h3>
          <button
            type="button"
            className="text-btn"
            onClick={() =>
              setDraft((p) => ({
                ...p,
                outputs: [
                  ...p.outputs,
                  {
                    scale: 2,
                    filename: `export@${p.outputs.length + 1}x.${
                      p.format === "jpeg" ? "jpg" : p.format === "tiff" ? "tif" : p.format
                    }`,
                  },
                ],
              }))
            }
          >
            + Add Scale
          </button>
        </div>

        <div className="recipe-outputs-list">
          {draft.outputs.map((out, idx) => {
            const rw = Math.max(1, Math.round(baseW * out.scale));
            const rh = Math.max(1, Math.round(baseH * out.scale));
            return (
              <div key={idx} className="inline-pair" style={{ marginBottom: 4 }}>
                <input
                  type="number"
                  aria-label={`Output ${idx + 1} scale`}
                  className="text-input tabular"
                  style={{ width: 68 }}
                  step={0.5}
                  min={0.05}
                  max={16}
                  value={out.scale}
                  onChange={(e) =>
                    updateOutput(idx, { scale: parseFloat(e.target.value) || 1 })
                  }
                />
                <input
                  type="text"
                  aria-label={`Output ${idx + 1} filename`}
                  className="text-input"
                  aria-invalid={!validRecipeFilename(out.filename, draft.format)}
                  value={out.filename}
                  onChange={(e) => updateOutput(idx, { filename: e.target.value })}
                />
                <span className="meta-dim tabular" style={{ minWidth: 74 }}>
                  {rw}×{rh} px
                </span>
                {draft.outputs.length > 1 && (
                  <button
                    type="button"
                    className="icon-btn mini-btn"
                    aria-label="Remove output row"
                    onClick={() =>
                      setDraft((p) => ({
                        ...p,
                        outputs: p.outputs.filter((_, i) => i !== idx),
                      }))
                    }
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {invalidOutput && (
          <div className="resolved-note is-error" role="alert">
            Each output needs a filename with a matching {draft.format.toUpperCase()} extension.
          </div>
        )}
        {errorMsg && (
          <div className="resolved-note is-error" role="alert">
            {errorMsg}
          </div>
        )}
      </div>

      <div className="dialog-footer">
        {recipes.some((r) => r.id === draft.id) && (
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void onDeleteRecipe(draft.id)}
          >
            Delete
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => {
            void getPortableRecipeJson(draft).then((j) => {
              void navigator.clipboard?.writeText(JSON.stringify(j, null, 2));
              setCopiedId(draft.id);
            });
          }}
        >
          {copiedId === draft.id ? "Copied Portable JSON" : "Copy Portable JSON"}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy || invalidOutput}
          onClick={() => void handleSave()}
        >
          Save Recipe
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || missingBinding || invalidOutput}
          onClick={() => {
            void onRunRecipe(draft);
            onClose();
          }}
        >
          Choose Folder &amp; Run…
        </button>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
};
