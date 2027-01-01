import React from "react";
import {
  ArrowCounterClockwise,
  BookOpenText,
  ClockCounterClockwise,
  FileImage,
  FolderOpen,
  Images,
  Plus,
  Sparkle,
  Stack,
} from "@phosphor-icons/react";
import appIconUrl from "../assets/app-icon.png";
import { SupportedLocale, formatDateTime, formatDimensions } from "../i18n";
import { DefaultFixtures, RecentDocument, RecoveryEntry } from "../protocol";
import { CreateDocumentRequest } from "./NewDocumentDialog";

interface WelcomeStudioProps {
  locale: SupportedLocale;
  busy: boolean;
  fixtures: DefaultFixtures | null;
  recentFiles: RecentDocument[];
  recoverable: RecoveryEntry[];
  onQuickCreate: (req: CreateDocumentRequest) => void;
  onOpenNewDialog: () => void;
  onBrowseOpen: () => void;
  onOpenPath: (path: string) => void;
  onOpenRecovery: (entry: RecoveryEntry, alsoOpenSource: boolean) => void;
  onDiscardRecovery: (entry: RecoveryEntry) => void;
  onOpenBatch: () => void;
  onOpenMcpStudio: () => void;
  mcpServerCount: number;
  onOpenShortcuts: () => void;
  onOpenManual: () => void;
  onOpenAbout: () => void;
  onReportBug?: () => void;
}

interface QuickPreset {
  id: string;
  title: string;
  subtitle: string;
  aspect: string;
  req: CreateDocumentRequest;
}

function isAbsoluteSamplePath(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(path);
}

const QUICK_PRESETS: QuickPreset[] = [
  {
    id: "4k",
    title: "4K Studio",
    subtitle: "3840 × 2160 · 8-bit",
    aspect: "16 / 9",
    req: {
      name: "Untitled 4K",
      width: 3840,
      height: 2160,
      resolutionX: 144,
      resolutionY: 144,
      precision: "u8-non-linear",
      background: "transparent",
      unit: "px",
    },
  },
  {
    id: "photo16",
    title: "16-bit Photo",
    subtitle: "3000 × 2000 · 300 DPI",
    aspect: "3 / 2",
    req: {
      name: "Untitled Photo",
      width: 3000,
      height: 2000,
      resolutionX: 300,
      resolutionY: 300,
      precision: "u16-non-linear",
      background: "white",
      unit: "px",
    },
  },
  {
    id: "square",
    title: "Square Asset",
    subtitle: "1080 × 1080 · Transparent",
    aspect: "1 / 1",
    req: {
      name: "Untitled Asset",
      width: 1080,
      height: 1080,
      resolutionX: 144,
      resolutionY: 144,
      precision: "u8-non-linear",
      background: "transparent",
      unit: "px",
    },
  },
  {
    id: "poster",
    title: "Print A4",
    subtitle: "2480 × 3508 · 300 DPI",
    aspect: "210 / 297",
    req: {
      name: "Untitled Poster",
      width: 2480,
      height: 3508,
      resolutionX: 300,
      resolutionY: 300,
      precision: "u16-non-linear",
      background: "white",
      unit: "px",
    },
  },
];

export const WelcomeStudio: React.FC<WelcomeStudioProps> = ({
  locale,
  busy,
  fixtures,
  recentFiles,
  recoverable,
  onQuickCreate,
  onOpenNewDialog,
  onBrowseOpen,
  onOpenPath,
  onOpenRecovery,
  onDiscardRecovery,
  onOpenBatch,
  onOpenMcpStudio,
  mcpServerCount,
  onOpenShortcuts,
  onOpenManual,
  onOpenAbout,
  onReportBug,
}) => {
  const [confirmDiscard, setConfirmDiscard] = React.useState<RecoveryEntry | null>(null);
  const samples = [
    {
      path: fixtures?.f0Path ?? "",
      title: "Open F0 Layered Sample",
      description: "Masked subject + live blur filter",
    },
    {
      path: fixtures?.f0MissingOpPath ?? "",
      title: "Protected-Open Sample",
      description: "Inspect missing GEGL op safety flow",
    },
  ].filter(({ path }) => isAbsoluteSamplePath(path));

  return (
    <div className="welcome-studio">
      <div className="welcome-shell">
        {/* Left column: Identity + Instant Start Presets */}
        <div className="welcome-primary">
          <div className="welcome-brand-row">
            <button
              type="button"
              className="welcome-icon-trigger"
              onClick={onOpenAbout}
              title="About NeuralChroma — The AI-Age Image Studio"
              aria-label="About NeuralChroma"
            >
              <img
                src={appIconUrl}
                alt="NeuralChroma icon"
                className="welcome-app-icon"
                width={60}
                height={60}
              />
            </button>
            <div>
              <div className="welcome-title-row">
                <h1 className="welcome-title">NeuralChroma</h1>
                <span className="welcome-gpl-tag">GPL-3.0</span>
              </div>
              <p className="welcome-subtitle">
                The AI-Age Image Studio · Non-destructive XCF studio forked from GNU GIMP 3.2.8
              </p>
            </div>
          </div>

          <div className="welcome-cta-row">
            <button
              type="button"
              className="studio-cta-primary"
              disabled={busy}
              data-guide="new" onClick={onOpenNewDialog}
            >
              <Plus size={15} weight="bold" />
              <span>New Document</span>
              <kbd>⌘N</kbd>
            </button>
            <button
              type="button"
              className="studio-cta-secondary"
              disabled={busy}
              data-guide="open" onClick={onBrowseOpen}
            >
              <FolderOpen size={15} weight="regular" />
              <span>Open or Import</span>
              <kbd>⌘O</kbd>
            </button>
            <button
              type="button"
              className="studio-cta-ai"
              disabled={busy}
              onClick={onOpenMcpStudio}
            >
              <Sparkle size={15} weight="duotone" />
              <span>AI &amp; MCP Studio</span>
              {mcpServerCount > 0 && <span className="mcp-count tabular">{mcpServerCount}</span>}
            </button>
            <button
              type="button"
              className="studio-cta-ghost"
              disabled={busy}
              onClick={onOpenBatch}
            >
              <Images size={15} weight="regular" />
              <span>Batch Export</span>
            </button>
            <button
              type="button"
              className="studio-cta-ghost"
              onClick={onOpenManual}
            >
              <BookOpenText size={15} weight="duotone" />
              <span>Complete Manual</span>
              <kbd>F1</kbd>
            </button>
          </div>

          <div className="welcome-section">
            <div className="welcome-section-head">
              <h2>Quick Canvas</h2>
              <span className="welcome-hint">One-click creation</span>
            </div>
            <div className="preset-grid">
              {QUICK_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="preset-card"
                  disabled={busy}
                  onClick={() => onQuickCreate(p.req)}
                >
                  <div className="preset-preview-stage">
                    <div
                      className={`preset-canvas-frame ${
                        p.req.background === "transparent" ? "is-checker" : "is-paper"
                      }`}
                      style={{ aspectRatio: p.aspect }}
                    />
                  </div>
                  <div className="preset-meta">
                    <span className="preset-name">{p.title}</span>
                    <span className="preset-dims tabular">{p.subtitle}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="welcome-drop-hint">
            <FileImage size={15} weight="regular" style={{ flexShrink: 0, marginTop: 2 }} />
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span>
                Drop <strong>.psd</strong>, <strong>.xcf</strong>, <strong>.png</strong>,{" "}
                <strong>.tiff</strong>, <strong>.jpg</strong>, or <strong>.webp</strong> anywhere to open
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span>
                  <kbd>⌘K</kbd> commands
                </span>
                <span aria-hidden="true">·</span>
                <button type="button" className="inline-link-btn" onClick={onOpenShortcuts}>
                  <kbd>?</kbd> shortcuts
                </button>
                {onReportBug && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button type="button" className="inline-link-btn" onClick={onReportBug}>
                      Report a Bug
                    </button>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <button type="button" className="inline-link-btn" onClick={onOpenAbout}>
                  About NeuralChroma
                </button>
              </span>
            </div>
          </div>
        </div>

        {/* Right column: Recovery & Recent Projects */}
        <aside className="welcome-sidebar" aria-label="Recent and recoverable projects">
          {recoverable.length > 0 && (
            <div className="welcome-card welcome-recovery-card">
              <div className="welcome-section-head">
                <h2>
                  <ArrowCounterClockwise size={14} weight="bold" /> Recover Unsaved Work
                </h2>
                <span className="pill-badge pill-warn">{recoverable.length}</span>
              </div>
              <div className="welcome-list">
                {recoverable.map((rec) => (
                  <div key={rec.docKey} className="welcome-recovery-row">
                    <div className="welcome-row-info">
                      <strong>{rec.displayName}</strong>
                      <span className="tabular">
                        {formatDimensions(locale, rec.width, rec.height)} · rev {rec.revision} ·{" "}
                        {formatDateTime(locale, rec.savedAtMs)}
                      </span>
                      {rec.sourceChangedExternally && (
                        <span className="welcome-ext-note">
                          Original changed on disk — open both to compare
                        </span>
                      )}
                    </div>
                    <div className="welcome-row-actions">
                      <button
                        type="button"
                        className="btn btn-primary btn-xs"
                        disabled={busy}
                        onClick={() => onOpenRecovery(rec, false)}
                      >
                        Recover
                      </button>
                      {rec.sourceChangedExternally && rec.sourceExists && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          disabled={busy}
                          onClick={() => onOpenRecovery(rec, true)}
                        >
                          Open Both
                        </button>
                      )}
                      <button
                        type="button"
                        className={confirmDiscard === rec ? "btn btn-danger btn-xs" : "btn btn-ghost btn-xs"}
                        onClick={() => {
                          if (confirmDiscard !== rec) {
                            setConfirmDiscard(rec);
                            return;
                          }
                          setConfirmDiscard(null);
                          onDiscardRecovery(confirmDiscard);
                        }}
                        onBlur={() => {
                          if (confirmDiscard === rec) {
                            setConfirmDiscard(null);
                          }
                        }}
                      >
                        {confirmDiscard === rec ? "Confirm Discard?" : "Discard"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="welcome-card">
            <div className="welcome-section-head">
              <h2>
                <ClockCounterClockwise size={14} weight="regular" /> Recent Projects
              </h2>
            </div>
            {recentFiles.length > 0 ? (
              <div className="welcome-list">
                {recentFiles.slice(0, 6).map((rf) => (
                  <button
                    key={rf.path}
                    type="button"
                    className="welcome-recent-row"
                    disabled={busy}
                    onClick={() => onOpenPath(rf.path)}
                    title={rf.path}
                  >
                    <Stack size={15} weight="regular" className="welcome-row-icon" />
                    <div className="welcome-row-info">
                      <strong>{rf.name}</strong>
                      <span className="truncate">{rf.path}</span>
                    </div>
                    <span className="welcome-row-time tabular">
                      {formatDateTime(locale, rf.lastOpenedMs)}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="welcome-empty-note">
                No recent documents yet. Create a quick canvas or open an existing XCF project.
              </p>
            )}
          </div>

          {samples.length > 0 && (
            <div className="welcome-card welcome-samples-card">
              <div className="welcome-section-head">
                <h2>
                  <Sparkle size={14} weight="regular" /> Reference Workspaces
                </h2>
              </div>
              <div className="welcome-sample-actions">
                {samples.map(({ path, title, description }) => (
                  <button
                    key={title}
                    type="button"
                    className="welcome-sample-btn"
                    disabled={busy}
                    onClick={() => onOpenPath(path)}
                  >
                    <Stack size={15} weight="regular" />
                    <div>
                      <strong>{title}</strong>
                      <span>{description}</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
};
