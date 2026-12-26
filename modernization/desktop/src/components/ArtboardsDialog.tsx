import React, { useEffect, useRef, useState } from "react";
import { Export, Layout, Plus, Trash, X } from "@phosphor-icons/react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { ArtboardFrame } from "../canvas/TileCanvasController";

interface ArtboardsDialogProps {
  open: boolean;
  artboards: ArtboardFrame[];
  docWidth: number;
  docHeight: number;
  busy: boolean;
  onClose: () => void;
  onChangeArtboards: (next: ArtboardFrame[], resizeCanvasTo?: { width: number; height: number }) => Promise<void>;
  onBatchExportArtboards: (destDir: string, format: "png" | "jpeg" | "webp") => Promise<void>;
}

const ARTBOARD_PRESETS: Array<{ label: string; boards: Array<{ name: string; width: number; height: number }> }> = [
  {
    label: "Instagram Carousel (3× 1080×1350)",
    boards: [
      { name: "Slide 1 · Cover", width: 1080, height: 1350 },
      { name: "Slide 2 · Detail", width: 1080, height: 1350 },
      { name: "Slide 3 · CTA", width: 1080, height: 1350 },
    ],
  },
  {
    label: "YouTube A/B Thumbnails (2× 1280×720)",
    boards: [
      { name: "Thumb A", width: 1280, height: 720 },
      { name: "Thumb B", width: 1280, height: 720 },
    ],
  },
  {
    label: "Social Pack (Square + Story + Wide)",
    boards: [
      { name: "Post 1:1", width: 1080, height: 1080 },
      { name: "Story 9:16", width: 1080, height: 1920 },
      { name: "Banner 16:9", width: 1920, height: 1080 },
    ],
  },
];

export const ArtboardsDialog: React.FC<ArtboardsDialogProps> = ({
  open,
  artboards,
  docWidth,
  docHeight,
  busy,
  onClose,
  onChangeArtboards,
  onBatchExportArtboards,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [newName, setNewName] = useState("Artboard");
  const [newW, setNewW] = useState(1080);
  const [newH, setNewH] = useState(1080);
  const [exportFmt, setExportFmt] = useState<"png" | "jpeg" | "webp">("png");

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [open]);

  if (!open) return null;

  const computeRequiredCanvas = (list: ArtboardFrame[]) => {
    let maxW = docWidth;
    let maxH = docHeight;
    for (const ab of list) {
      maxW = Math.max(maxW, ab.x + ab.width + 64);
      maxH = Math.max(maxH, ab.y + ab.height + 64);
    }
    return maxW > docWidth || maxH > docHeight ? { width: maxW, height: maxH } : undefined;
  };

  const handleAddBoard = async () => {
    const gap = 80;
    const nextX =
      artboards.length === 0
        ? 48
        : Math.max(...artboards.map((a) => a.x + a.width)) + gap;
    const next: ArtboardFrame[] = [
      ...artboards,
      {
        id: `ab-${Date.now()}`,
        name: `${newName.trim() || "Artboard"} ${artboards.length + 1}`,
        x: nextX,
        y: 48,
        width: Math.max(64, Math.min(8192, newW)),
        height: Math.max(64, Math.min(8192, newH)),
      },
    ];
    await onChangeArtboards(next, computeRequiredCanvas(next));
  };

  const handleApplyPreset = async (boards: Array<{ name: string; width: number; height: number }>) => {
    const gap = 80;
    let cursorX = 48;
    const next: ArtboardFrame[] = boards.map((b, i) => {
      const frame: ArtboardFrame = {
        id: `ab-${Date.now()}-${i}`,
        name: b.name,
        x: cursorX,
        y: 48,
        width: b.width,
        height: b.height,
      };
      cursorX += b.width + gap;
      return frame;
    });
    await onChangeArtboards(next, computeRequiredCanvas(next));
  };

  const handleBatchExport = async () => {
    const picked = await openFileDialog({
      directory: true,
      multiple: false,
      title: "Choose Output Folder for All Artboards",
    });
    if (typeof picked === "string" && picked) {
      await onBatchExportArtboards(picked, exportFmt);
      onClose();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 620, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="artboards-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="artboards-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Layout size={17} weight="duotone" aria-hidden="true" />
          Multi-Artboards Canvas &amp; Batch Export
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Artboards dialog" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {ARTBOARD_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={busy}
              onClick={() => void handleApplyPreset(p.boards)}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Add Custom Artboard Row */}
        <div style={{ display: "grid", gridTemplateColumns: "1.4fr 0.7fr 0.7fr auto", gap: 8, alignItems: "end" }}>
          <label className="field-label" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span>Name</span>
            <input className="text-input" value={newName} onChange={(e) => setNewName(e.target.value)} />
          </label>
          <label className="field-label" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span>Width (px)</span>
            <input type="number" className="text-input tabular" value={newW} onChange={(e) => setNewW(Number(e.target.value))} />
          </label>
          <label className="field-label" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span>Height (px)</span>
            <input type="number" className="text-input tabular" value={newH} onChange={(e) => setNewH(Number(e.target.value))} />
          </label>
          <button type="button" className="btn btn-primary btn-xs" style={{ height: 32 }} disabled={busy} onClick={() => void handleAddBoard()}>
            <Plus size={13} aria-hidden="true" /> Add
          </button>
        </div>

        {/* Active Artboards List */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 200, overflowY: "auto" }}>
          {artboards.length === 0 ? (
            <p className="empty-hint" style={{ margin: 0 }}>
              No artboards defined yet. Pick a preset above or add a custom artboard — canvas expands automatically to fit side-by-side frames.
            </p>
          ) : (
            artboards.map((ab) => (
              <div key={ab.id} className="enhance-card" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: "8px 10px" }}>
                <div>
                  <strong style={{ fontSize: 12.5 }}>{ab.name}</strong>
                  <div className="tabular" style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                    {ab.width}×{ab.height} px · at ({ab.x}, {ab.y})
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Remove artboard ${ab.name}`}
                  disabled={ab.id.startsWith("group-")}
                  title={ab.id.startsWith("group-")?"Manage this group in Layers":"Remove frame"}
                  onClick={() => !ab.id.startsWith("group-") && void onChangeArtboards(artboards.filter((x) => x.id !== ab.id))}
                >
                  <Trash size={14} aria-hidden="true" />
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="dialog-footer" style={{ justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <select
            className="select-input"
            aria-label="Artboard export format"
            style={{ height: 30, fontSize: 12 }}
            value={exportFmt}
            onChange={(e) => setExportFmt(e.target.value as "png" | "jpeg" | "webp")}
          >
            <option value="png">PNG</option>
            <option value="jpeg">JPEG</option>
            <option value="webp">WebP</option>
          </select>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || artboards.length === 0}
            onClick={() => void handleBatchExport()}
          >
            <Export size={14} aria-hidden="true" /> Batch Export All ({artboards.length})…
          </button>
        </div>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Done
        </button>
      </div>
    </dialog>
  );
};
