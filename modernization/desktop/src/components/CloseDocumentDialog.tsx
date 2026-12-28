import React, { useEffect, useRef } from "react";
import { CheckCircle, Export, FloppyDisk, WarningCircle } from "@phosphor-icons/react";
import { DocumentSnapshot } from "../protocol";

export interface ExportRecord {
  request?: import("./ExportDialog").ExportRequest;
  revision: number;
  format: string;
  path: string;
}

interface CloseDocumentDialogProps {
  open: boolean;
  doc: DocumentSnapshot | null;
  smartParent?: string;
  filterMask?: boolean;
  exportRecord: ExportRecord | null;
  onCancel: () => void;
  onSaveProjectAndClose: () => void;
  onExportInstead: () => void;
  onCloseWithoutSaving: () => void;
}

export const CloseDocumentDialog: React.FC<CloseDocumentDialogProps> = ({
  open,
  doc,
  smartParent,
  filterMask,
  exportRecord,
  onCancel,
  onSaveProjectAndClose,
  onExportInstead,
  onCloseWithoutSaving,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && doc && !dialog.open) {
      dialog.showModal();
    } else if ((!open || !doc) && dialog.open) {
      dialog.close();
    }
  }, [open, doc]);

  if (!doc) return null;

  const exportedCurrent =
    !!exportRecord && exportRecord.revision === doc.revision;
  const exportFileName = exportRecord?.path.split("/").pop() ?? "image";
  const formatUpper = (exportRecord?.format ?? "image").toUpperCase();

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog close-doc-dialog"
      aria-labelledby="close-doc-title"
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onCancel();
      }}
    >
      <div className="dialog-header close-doc-header">
        <span
          className={`close-doc-icon ${exportedCurrent ? "is-ok" : "is-warn"}`}
          aria-hidden="true"
        >
          {exportedCurrent ? (
            <CheckCircle size={22} weight="fill" />
          ) : (
            <WarningCircle size={22} weight="fill" />
          )}
        </span>
        <div>
          <h2 id="close-doc-title" className="dialog-title">
            {exportedCurrent
              ? `Your ${formatUpper} was exported successfully`
              : `Save changes to “${doc.name}” before closing?`}
          </h2>
          <p className="close-doc-subtitle">
            {smartParent && filterMask ? `Update the filter mask in “${smartParent}”, then save the parent project.`
              : smartParent ? `Update shared instances in “${smartParent}”, then save the parent project to keep the changes on disk.`
              : exportedCurrent
              ? `“${exportFileName}” already has your latest edits. Would you also like to save an editable .xcf project with your layers and live effects?`
              : "Save an editable .xcf project to keep your layers and effects, or export a standard image file (PNG, JPEG, WebP, TIFF)."}
          </p>
        </div>
      </div>

      <div className="dialog-footer close-doc-footer">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onCancel}
        >
          Cancel
        </button>

        <button
          type="button"
          className={`btn ${exportedCurrent ? "btn-secondary" : "btn-danger-ghost"}`}
          onClick={onCloseWithoutSaving}
        >
          {exportedCurrent ? "Close Without Saving Project" : "Discard & Close"}
        </button>

        {!exportedCurrent && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onExportInstead}
          >
            <Export size={14} aria-hidden="true" />
            Export Image…
          </button>
        )}

        <button
          type="button"
          className="btn btn-primary"
          onClick={onSaveProjectAndClose}
        >
          <FloppyDisk size={14} aria-hidden="true" />
          {smartParent && filterMask ? "Update Filter Mask" : smartParent ? "Update Smart Object" : "Save Project (.xcf)"}
        </button>
      </div>
    </dialog>
  );
};
