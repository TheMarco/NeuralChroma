import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowSquareOut,
  ArrowsClockwise,
  Check,
  CheckCircle,
  Copy,
  DownloadSimple,
  Package,
  Sparkle,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { UpdateCheckResult, openExternalUrl } from "../protocol";
import type { InstallStatus } from "../useSoftwareUpdates";

interface UpdateCheckDialogProps {
  open: boolean;
  checking: boolean;
  result: UpdateCheckResult | null;
  error: string | null;
  install: InstallStatus;
  onInstall: () => void;
  autoInstallEnabled: boolean;
  onToggleAutoInstall: (enabled: boolean) => void;
  skipped: boolean;
  autoCheckEnabled: boolean;
  onToggleAutoCheck: (enabled: boolean) => void;
  onRecheck: () => void;
  onSkipVersion: (version: string) => void;
  onClose: () => void;
}

const BREW_UPGRADE_CMD = "brew upgrade --cask themarco/neuralchroma/neuralchroma";

function launchUrl(url: string): void {
  void openExternalUrl(url).catch(() => {
    window.open(url, "_blank", "noopener,noreferrer");
  });
}

function formatDownloadCta(result: UpdateCheckResult | null, isMac: boolean): string {
  const version = result?.latestVersion ? `v${result.latestVersion}` : "Update";
  const asset = result?.downloadAssetName?.trim() ?? "";
  if (asset) {
    const lower = asset.toLowerCase();
    if (lower.endsWith(".dmg")) return `Download ${version} (.dmg)`;
    if (lower.endsWith(".tar.gz")) return `Download ${version} (.tar.gz)`;
    if (lower.endsWith(".appimage")) return `Download ${version} (.AppImage)`;
    if (lower.endsWith(".deb")) return `Download ${version} (.deb)`;
    if (lower.endsWith(".exe")) return `Download ${version} (.exe)`;
    if (lower.endsWith(".msi")) return `Download ${version} (.msi)`;
  }
  return isMac ? `Download ${version} (macOS)` : `Download ${version}`;
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern = /(\*\*([^*]+)\*\*|`([^`]+)`|\*([^*]+)\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    if (match[2] !== undefined) {
      nodes.push(<strong key={key++}>{match[2]}</strong>);
    } else if (match[3] !== undefined) {
      nodes.push(
        <code key={key++} className="update-notes-code">
          {match[3]}
        </code>
      );
    } else if (match[4] !== undefined) {
      nodes.push(<em key={key++}>{match[4]}</em>);
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

const ReleaseNotesMarkdown: React.FC<{ markdown: string; releaseName?: string }> = ({
  markdown,
  releaseName,
}) => {
  const blocks = useMemo(() => {
    const rawLines = markdown.replace(/\r\n/g, "\n").split("\n");
    const out: React.ReactNode[] = [];
    let listItems: string[] = [];
    let paraLines: string[] = [];
    let key = 0;

    const flushPara = () => {
      if (paraLines.length === 0) return;
      const joined = paraLines.join(" ").trim();
      paraLines = [];
      if (joined) {
        out.push(
          <p key={key++} className="update-notes-p">
            {renderInlineMarkdown(joined)}
          </p>
        );
      }
    };

    const flushList = () => {
      if (listItems.length === 0) return;
      const items = listItems;
      listItems = [];
      out.push(
        <ul key={key++} className="update-notes-list">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item)}</li>
          ))}
        </ul>
      );
    };

    const normalizedRelease = (releaseName ?? "").trim().toLowerCase();

    for (const rawLine of rawLines) {
      const line = rawLine.trim();
      if (!line) {
        flushPara();
        flushList();
        continue;
      }

      const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line);
      if (headingMatch) {
        flushPara();
        flushList();
        const level = headingMatch[1].length;
        const headingText = headingMatch[2].trim();
        // Avoid repeating the main release title banner inside the body
        if (
          level === 1 &&
          normalizedRelease &&
          headingText.toLowerCase().startsWith(normalizedRelease.slice(0, 24))
        ) {
          continue;
        }
        out.push(
          <div
            key={key++}
            className={`update-notes-heading is-h${Math.min(level, 3)}`}
          >
            {renderInlineMarkdown(headingText)}
          </div>
        );
        continue;
      }

      const bulletMatch = /^[-*•]\s+(.+)$/.exec(line);
      if (bulletMatch) {
        flushPara();
        listItems.push(bulletMatch[1].trim());
        continue;
      }

      const quoteMatch = /^>\s+(.+)$/.exec(line);
      if (quoteMatch) {
        flushPara();
        flushList();
        out.push(
          <blockquote key={key++} className="update-notes-quote">
            {renderInlineMarkdown(quoteMatch[1].trim())}
          </blockquote>
        );
        continue;
      }

      if (listItems.length > 0) {
        flushList();
      }
      paraLines.push(line);
    }

    flushPara();
    flushList();
    return out;
  }, [markdown, releaseName]);

  return <div className="update-notes-scroll scroller">{blocks}</div>;
};

export const UpdateCheckDialog: React.FC<UpdateCheckDialogProps> = ({
  open,
  checking,
  result,
  error,
  install,
  onInstall,
  autoInstallEnabled,
  onToggleAutoInstall,
  skipped,
  autoCheckEnabled,
  onToggleAutoCheck,
  onRecheck,
  onSkipVersion,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [copiedBrew, setCopiedBrew] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open]);

  if (!open) return null;

  const isMac = result?.os === "macos" || navigator.platform.toLowerCase().includes("mac");
  const downloadLabel = formatDownloadCta(result, isMac);
  const pending = install.phase === "downloading" || install.phase === "ready";
  const canInstall = result?.updateAvailable && result.automaticAssetName && !skipped && !pending;
  const downloadTitle = result?.downloadAssetName
    ? `Download ${result.downloadAssetName}`
    : downloadLabel;

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog update-dialog"
      aria-labelledby="update-check-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="update-check-title" className="dialog-title update-dialog-title">
          <Sparkle size={17} weight="duotone" color="#38bdf8" aria-hidden="true" />
          <span>Software Updates · NeuralChroma</span>
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Software Updates" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body update-dialog-body scroller">
        {checking && (
          <div className="enhance-card update-status-row">
            <ArrowsClockwise size={18} aria-hidden="true" />
            <div>
              <strong style={{ fontSize: 13 }}>Checking GitHub Releases for updates…</strong>
              <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
                Contacting <code>github.com/TheMarco/NeuralChroma</code> (read-only, zero telemetry).
              </div>
            </div>
          </div>
        )}

        {!checking && error && (
          <div className="enhance-card" style={{ gap: 6, borderColor: "rgba(239,68,68,0.35)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7, color: "var(--ink-error, #fca5a5)" }}>
              <WarningCircle size={17} weight="fill" aria-hidden="true" />
              <strong style={{ fontSize: 13 }}>Could not reach update server</strong>
            </div>
            <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>{error}</div>
          </div>
        )}

        {!checking && !error && result && !result.updateAvailable && (
          <div className="enhance-card" style={{ gap: 6, borderColor: "rgba(52,211,153,0.35)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7, color: "light-dark(#059669, #6ee7b7)" }}>
              <CheckCircle size={18} weight="fill" aria-hidden="true" />
              <strong style={{ fontSize: 13.5 }}>NeuralChroma is up to date!</strong>
            </div>
            <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
              You are running <strong>v{result.currentVersion}</strong> (latest published release: <strong>v{result.latestVersion}</strong>).
            </div>
          </div>
        )}

        {!checking && !error && result && result.updateAvailable && (
          <>
            <div className="enhance-card update-hero-card">
              <div className="update-hero-top">
                <div className="update-hero-heading">
                  <span className="update-hero-kicker">Update Available</span>
                  <strong className="update-hero-title">{result.releaseName}</strong>
                </div>
                <span className="update-ver-pill tabular">
                  v{result.currentVersion} → v{result.latestVersion}
                </span>
              </div>
              <div className="update-hero-meta">
                {result.publishedAt && (
                  <span>
                    Published {new Date(result.publishedAt).toLocaleDateString()} · GitHub Releases
                  </span>
                )}
                {(result.automaticAssetName || result.downloadAssetName) && (
                  <span className="update-asset-chip" title={result.automaticAssetName || result.downloadAssetName || undefined}>
                    <Package size={12} aria-hidden="true" />
                    <span>{result.automaticAssetName || result.downloadAssetName}</span>
                  </span>
                )}
              </div>
            </div>

            <div className="enhance-card update-install-status" role="status">
              {skipped ? (
                <span>You skipped this version.</span>
              ) : install.phase === "downloading" ? (
                <>
                  <strong>{install.percent === 100 ? "Verifying the update…" : `Downloading update · ${install.percent}%`}</strong>
                  <progress aria-label="Update download" value={install.percent} max={100} />
                  <span>You can close this window and keep working.</span>
                </>
              ) : install.phase === "ready" ? (
                <>
                  <strong>Verified and ready to install</strong>
                  <span>NeuralChroma will install this update when you quit. You’ll see the new version next time you open the app.</span>
                </>
              ) : install.phase === "failed" ? (
                <>
                  <strong>Update couldn’t be installed</strong>
                  <span>{install.message}</span>
                </>
              ) : result.automaticAssetName ? (
                <span>Download and verify this update now. It will install the next time you quit.</span>
              ) : (
                <span>Automatic installation is unavailable for this release or installation. Use your package manager or the download below.</span>
              )}
            </div>

            {result.releaseNotes.trim() && (
              <div className="enhance-card update-notes-card">
                <strong className="update-notes-label">
                  What&apos;s New in v{result.latestVersion}
                </strong>
                <ReleaseNotesMarkdown
                  markdown={result.releaseNotes}
                  releaseName={result.releaseName}
                />
              </div>
            )}

            {isMac && !pending && (
              <div className="enhance-card update-brew-card">
                <div className="update-brew-head">
                  <span className="update-brew-label">Or upgrade via Homebrew Cask:</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => {
                      void navigator.clipboard?.writeText(BREW_UPGRADE_CMD);
                      setCopiedBrew(true);
                      setTimeout(() => setCopiedBrew(false), 1800);
                    }}
                  >
                    {copiedBrew ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    <span>{copiedBrew ? "Copied" : "Copy Command"}</span>
                  </button>
                </div>
                <code className="update-brew-cmd">{BREW_UPGRADE_CMD}</code>
              </div>
            )}
          </>
        )}

        <label className="update-auto-check">
          <input
            type="checkbox"
            checked={autoCheckEnabled}
            onChange={(e) => onToggleAutoCheck(e.target.checked)}
          />
          <span>Automatically check for NeuralChroma updates on launch and every 6 hours</span>
        </label>
        <label className="update-auto-check">
          <input
            type="checkbox"
            checked={autoCheckEnabled && autoInstallEnabled}
            disabled={!autoCheckEnabled}
            onChange={(e) => onToggleAutoInstall(e.target.checked)}
          />
          <span>Download signed updates in the background and install when I quit</span>
        </label>
      </div>

      <div className="dialog-footer update-dialog-footer">
        <div className="btn-group">
          <button type="button" className="btn btn-secondary" disabled={checking || pending} onClick={onRecheck}>
            <ArrowsClockwise size={13} aria-hidden="true" />
            <span>Check Again</span>
          </button>
          {result?.updateAvailable && !checking && !error && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                onSkipVersion(skipped ? "" : result.latestVersion);
                if (!skipped) onClose();
              }}
            >
              {skipped ? "Undo Skip" : `Skip v${result.latestVersion}`}
            </button>
          )}
        </div>

        <div className="btn-group update-dialog-primary-actions">
          {result && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => launchUrl(result.releaseUrl)}
            >
              <ArrowSquareOut size={13} aria-hidden="true" />
              <span>Release Page</span>
            </button>
          )}
          {result?.updateAvailable && !pending && !checking && (
            <button
              type="button"
              className={canInstall ? "btn btn-secondary" : "btn btn-primary"}
              title={downloadTitle}
              onClick={() => launchUrl(result.downloadUrl)}
            >
              <DownloadSimple size={14} weight="bold" aria-hidden="true" />
              <span>{downloadLabel}</span>
            </button>
          )}
          {canInstall && !checking && !error ? (
            <button type="button" className="btn btn-primary" onClick={onInstall}>
              {install.phase === "failed" ? "Retry Update" : "Install on Quit"}
            </button>
          ) : (
            <button type="button" className="btn btn-primary" autoFocus onClick={onClose}>
              Done
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
};
