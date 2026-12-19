import React, { useEffect, useRef } from "react";
import { CompatibilityIssue, CompatibilityReport } from "../protocol";

interface CompatibilityDialogProps {
  open: boolean;
  documentName: string;
  documentPath: string;
  warnings: string[];
  compatibility?: CompatibilityReport;
  onClose: () => void;
  onCloseDocument: () => void;
  onSaveConvertedCopy: () => void;
  onJumpToLayer: (layerId: string) => void;
}

const CLASS_LABEL: Record<string, string> = {
  "needs-resource": "Needs resource",
  "appearance-only": "Appearance only",
  approximate: "Approximate",
  editable: "Editable",
};

export const CompatibilityDialog: React.FC<CompatibilityDialogProps> = ({
  open,
  documentName,
  documentPath,
  warnings,
  compatibility,
  onClose,
  onCloseDocument,
  onSaveConvertedCopy,
  onJumpToLayer,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const issues: CompatibilityIssue[] =
    compatibility && compatibility.issues.length > 0
      ? compatibility.issues
      : warnings.map((w) => ({
          classification: "approximate" as const,
          layerId: null,
          layerName: null,
          resource: null,
          summary: w,
          detail: w,
          canDisplayFaithfully: false,
        }));

  const totalIssues = Math.max(compatibility?.compatibilityIssueCount ?? 0, issues.length);
  const faithful = compatibility ? compatibility.canDisplayFaithfully : false;

  // Group issues by layer (W6 requirement)
  const grouped = new Map<
    string,
    { layerId: string | null; label: string; items: CompatibilityIssue[] }
  >();
  for (const issue of issues) {
    const key = issue.layerId ?? issue.layerName ?? "__document__";
    const label = issue.layerName
      ? `Layer: ${issue.layerName}`
      : "Document / Unattributed";
    const bucket = grouped.get(key);
    if (bucket) {
      bucket.items.push(issue);
    } else {
      grouped.set(key, { layerId: issue.layerId, label, items: [issue] });
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      aria-labelledby="compat-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="compat-dialog-title" className="dialog-title">
          Compatibility Report — {documentName}
        </h2>
      </div>
      <div className="dialog-body">
        <p className="dialog-lead">
          {!faithful ? (
            <>
              <strong>Displayed composite is NOT faithful:</strong>{" "}
              {totalIssues}{" "}
              {totalIssues === 1
                ? "required operation or resource could not run"
                : "required operations or resources could not run"}
              . Ordinary <strong>Save</strong> is blocked to protect the
              original file; inspect safely or write an explicit{" "}
              <strong>Converted Copy</strong>.
            </>
          ) : (
            <>
              GIMP emitted {totalIssues}{" "}
              {totalIssues === 1 ? "compatibility note" : "compatibility notes"}{" "}
              while opening this project.
            </>
          )}
        </p>
        {totalIssues > issues.length && (
          <p>Showing {issues.length} of {totalIssues} compatibility notes in this compact view.</p>
        )}
        {documentPath && <p className="dialog-path">{documentPath}</p>}

        <div className="compat-groups">
          {Array.from(grouped.entries()).map(([key, group]) => (
            <div key={key} className="compat-group">
              <div className="compat-group-header">
                <strong>{group.label}</strong>
                {group.layerId && (
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => {
                      onJumpToLayer(group.layerId!);
                      onClose();
                    }}
                  >
                    Reveal in Layers
                  </button>
                )}
              </div>
              <ul className="warning-list">
                {group.items.map((item, idx) => (
                  <li key={idx} className="warning-item">
                    <span className="warning-badge">
                      {CLASS_LABEL[item.classification] ?? item.classification}
                    </span>
                    <div>
                      <div>{item.summary}</div>
                      {item.resource && (
                        <div className="meta-dim tabular">
                          Resource: <code>{item.resource}</code>
                        </div>
                      )}
                      {item.detail && item.detail !== item.summary && (
                        <div className="meta-dim">{item.detail}</div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
      <div className="dialog-footer">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            onClose();
            onCloseDocument();
          }}
        >
          Close Document
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            onClose();
            onSaveConvertedCopy();
          }}
        >
          Save Converted Copy…
        </button>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Inspect Protected
        </button>
      </div>
    </dialog>
  );
};
