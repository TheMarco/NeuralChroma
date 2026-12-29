import { releaseVersion } from "../appVersion";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpenText,
  Check,
  Copy,
  ListBullets,
  MagnifyingGlass,
  MagnifyingGlassPlus,
  SortAscending,
  Sparkle,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { MANUAL_CHAPTERS, MANUAL_INDEX } from "../data/manualIndex";
import {
  MANUAL_IMAGES,
  ManualCallout,
  ManualChapter,
  ManualFigure,
  ManualSection,
} from "../data/manualTypes";

interface ManualDialogProps {
  appVersion?: string;
  open: boolean;
  initialSectionId?: string | null;
  onClose: () => void;
}

interface SearchHit {
  chapter: ManualChapter;
  section: ManualSection;
  score: number;
  snippet: string;
}

const CALLOUT_LABELS: Record<ManualCallout["kind"], { label: string; color: string; bg: string }> = {
  tip: { label: "Pro Tip", color: "#38bdf8", bg: "rgba(56, 189, 248, 0.1)" },
  photoshop: { label: "Photoshop & Pro Workflow", color: "#a78bfa", bg: "rgba(167, 139, 250, 0.12)" },
  platform: { label: "Cross-Platform Note", color: "#34d399", bg: "rgba(52, 211, 153, 0.11)" },
  agent: { label: "Agent / MCP Note", color: "#fbbf24", bg: "rgba(251, 191, 36, 0.12)" },
  warning: { label: "Important", color: "#f87171", bg: "rgba(248, 113, 113, 0.12)" },
};

const ALPHABET = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("")];

function indexLetter(term: string): string {
  const ch = term.trim().charAt(0).toUpperCase();
  return /[A-Z]/.test(ch) ? ch : "#";
}

function renderInlineCode(text: string): React.ReactNode {
  if (!text.includes("`")) return text;
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, i) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code key={i} className="manual-inline-code">
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    )
  );
}

function highlightMatch(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const tokens = q
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (tokens.length === 0) return text;
  const re = new RegExp(`(${tokens.join("|")})`, "gi");
  const parts = text.split(re);
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="manual-highlight">
        {part}
      </mark>
    ) : (
      part
    )
  );
}

export const ManualDialog: React.FC<ManualDialogProps> = ({
  open,
  appVersion = releaseVersion,
  initialSectionId,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [sidebarTab, setSidebarTab] = useState<"toc" | "index">("toc");
  const [activeChapterId, setActiveChapterId] = useState<string>(MANUAL_CHAPTERS[0].id);
  const [destination, setDestination] = useState<{ id: string } | null>(null);
  const [query, setQuery] = useState("");
  const [activeLetter, setActiveLetter] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<ManualFigure | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const jumpToSection = (chapterId: string, sectionId?: string) => {
    setActiveChapterId(chapterId);
    setQuery("");
    setDestination(sectionId ? { id: sectionId } : null);
    if (!sectionId && contentRef.current) contentRef.current.scrollTop = 0;
  };

  useEffect(() => {
    const content = contentRef.current;
    if (!open || !content) return;
    if (query || !destination) {
      if (query) content.scrollTop = 0;
      return;
    }
    // The requested chapter has committed. Each jump owns its highlight,
    // including repeat visits to the same section.
    const section = content.querySelector<HTMLElement>(`[data-manual-section="${destination.id}"]`);
    if (section?.scrollIntoView) section.scrollIntoView({ behavior: "smooth", block: "start" });
    else content.scrollTop = section?.offsetTop ?? 0;
    const timer = window.setTimeout(() => setDestination(null), 2000);
    return () => window.clearTimeout(timer);
  }, [open, query, destination]);

  useEffect(() => {
    if (!open) {
      setLightbox(null);
      setDestination(null);
      return;
    }
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (!dlg.open) dlg.showModal();
    if (initialSectionId) {
      for (const ch of MANUAL_CHAPTERS) {
        if (ch.id === initialSectionId || ch.sections.some((s) => s.id === initialSectionId)) {
          jumpToSection(ch.id, ch.id === initialSectionId ? undefined : initialSectionId);
          break;
        }
      }
    }
  }, [open, initialSectionId]);

  const activeChapterIndex = Math.max(
    0,
    MANUAL_CHAPTERS.findIndex((c) => c.id === activeChapterId)
  );
  const activeChapter = MANUAL_CHAPTERS[activeChapterIndex] ?? MANUAL_CHAPTERS[0];

  const searchResults = useMemo<SearchHit[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    const hits: SearchHit[] = [];

    for (const chapter of MANUAL_CHAPTERS) {
      for (const section of chapter.sections) {
        const haystack = [
          chapter.title,
          chapter.subtitle,
          section.title,
          section.summary,
          section.menuPath ?? "",
          section.shortcut ?? "",
          section.keywords.join(" "),
          section.paragraphs.join(" "),
          section.steps?.join(" ") ?? "",
          section.callout ? `${section.callout.title} ${section.callout.body}` : "",
          section.table ? section.table.rows.map((r) => r.join(" ")).join(" ") : "",
          section.codeBlock?.code ?? "",
        ]
          .join(" ")
          .toLowerCase();

        if (!tokens.every((tok) => haystack.includes(tok))) continue;

        let score = 0;
        const titleL = section.title.toLowerCase();
        const kwL = section.keywords.join(" ").toLowerCase();
        for (const tok of tokens) {
          if (titleL.includes(tok)) score += 12;
          if (kwL.includes(tok)) score += 7;
          if ((section.shortcut ?? "").toLowerCase().includes(tok)) score += 8;
          if (section.summary.toLowerCase().includes(tok)) score += 5;
          score += 1;
        }

        // Build concise contextual snippet
        const matchedRow = section.table?.rows.find((row) => {
          const text = row.join(" ").toLowerCase();
          return tokens.every((token) => text.includes(token));
        });
        let snippet = matchedRow?.join(" · ") ?? section.summary;
        const firstTok = tokens[0];
        if (!snippet.toLowerCase().includes(firstTok)) {
          const matchedPara = section.paragraphs.find((p) => p.toLowerCase().includes(firstTok));
          if (matchedPara) {
            const idx = matchedPara.toLowerCase().indexOf(firstTok);
            const start = Math.max(0, idx - 50);
            snippet = (start > 0 ? "…" : "") + matchedPara.slice(start, start + 190) + (start + 190 < matchedPara.length ? "…" : "");
          }
        }
        hits.push({ chapter, section, score, snippet });
      }
    }
    return hits.sort((a, b) => b.score - a.score);
  }, [query]);

  const indexSearchHits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    return MANUAL_INDEX.filter((entry) => {
      const hay = `${entry.term} ${entry.description} ${entry.shortcut ?? ""} ${(entry.aliases ?? []).join(" ")}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    }).slice(0, 12);
  }, [query]);

  const indexByLetter = useMemo(() => {
    const map = new Map<string, typeof MANUAL_INDEX>();
    const sorted = [...MANUAL_INDEX].sort((a, b) => a.term.localeCompare(b.term));
    for (const entry of sorted) {
      const l = indexLetter(entry.term);
      if (!map.has(l)) map.set(l, []);
      map.get(l)!.push(entry);
    }
    return map;
  }, []);

  const displayedIndexEntries = useMemo(() => {
    const sorted = [...MANUAL_INDEX].sort((a, b) => a.term.localeCompare(b.term));
    if (!activeLetter) return sorted;
    return sorted.filter((e) => indexLetter(e.term) === activeLetter);
  }, [activeLetter]);

  const handleCopyCode = (code: string) => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode(null), 1600);
    });
  };

  if (!open) return null;

  const isSearching = query.trim().length > 0;

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog manual-dialog"
      aria-labelledby="neuralchroma-manual-title"
      onCancel={(e) => {
        e.preventDefault();
        if (lightbox) setLightbox(null);
        else onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "/" && document.activeElement !== searchInputRef.current) {
          e.preventDefault();
          searchInputRef.current?.focus();
        }
      }}
    >
      {/* Top Header & Live Search */}
      <div className="manual-topbar">
        <div className="manual-brand">
          <BookOpenText size={19} weight="duotone" color="#60a5fa" aria-hidden="true" />
          <div>
            <h2 id="neuralchroma-manual-title" className="manual-title">
              NeuralChroma Complete Manual
            </h2>
            <div className="manual-subtitle">
              v{appVersion} · {MANUAL_CHAPTERS.length} Chapters · {Object.keys(MANUAL_IMAGES).length} Live Screenshots · {MANUAL_INDEX.length} A–Z Index Entries
            </div>
          </div>
        </div>

        <div className="manual-search-wrap">
          <MagnifyingGlass size={14} className="manual-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            className="manual-search-input"
            value={query}
            onChange={(e) => {
              setDestination(null);
              setQuery(e.target.value);
            }}
            placeholder="Search everything: CMYK, PatchMatch, MCP, Blend-If, shortcuts, Photoshop terms…"
            aria-label="Search NeuralChroma Complete Manual"
          />
          {query && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Clear manual search"
              onClick={() => setQuery("")}
            >
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </div>

        <button
          type="button"
          className="icon-btn"
          aria-label="Close NeuralChroma Complete Manual"
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {/* Main Two-Column Reader Body */}
      <div className="manual-body">
        {/* Left Navigation Sidebar */}
        <aside className="manual-sidebar" aria-label="Manual navigation">
          <div className="segmented-control" style={{ width: "100%", display: "grid", gridTemplateColumns: "1fr 1fr" }}>
            <button
              type="button"
              className={sidebarTab === "toc" ? "is-active" : ""}
              style={{ justifyContent: "center" }}
              onClick={() => setSidebarTab("toc")}
            >
              <ListBullets size={13} aria-hidden="true" /> Contents ({MANUAL_CHAPTERS.length})
            </button>
            <button
              type="button"
              className={sidebarTab === "index" ? "is-active" : ""}
              style={{ justifyContent: "center" }}
              onClick={() => setSidebarTab("index")}
            >
              <SortAscending size={13} aria-hidden="true" /> A–Z Index ({MANUAL_INDEX.length})
            </button>
          </div>

          {sidebarTab === "toc" ? (
            <nav className="manual-toc-list" aria-label="Chapters">
              {MANUAL_CHAPTERS.map((ch) => {
                const isActive = !isSearching && ch.id === activeChapter.id;
                return (
                  <div key={ch.id} className={`manual-toc-chapter ${isActive ? "is-active" : ""}`}>
                    <button
                      type="button"
                      className="manual-toc-chapter-btn"
                      onClick={() => jumpToSection(ch.id)}
                    >
                      <span className="manual-ch-num">{String(ch.number).padStart(2, "0")}</span>
                      <span className="manual-ch-title">{ch.title}</span>
                    </button>
                    {isActive && (
                      <div className="manual-toc-sections">
                        {ch.sections.map((sec) => (
                          <button
                            key={sec.id}
                            type="button"
                            className="manual-toc-sec-btn"
                            onClick={() => jumpToSection(ch.id, sec.id)}
                          >
                            {sec.title}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </nav>
          ) : (
            <div className="manual-index-panel">
              <div className="manual-alpha-bar" role="navigation" aria-label="Filter index by letter">
                <button
                  type="button"
                  className={`manual-alpha-btn ${activeLetter === null ? "is-active" : ""}`}
                  onClick={() => setActiveLetter(null)}
                >
                  All
                </button>
                {ALPHABET.map((letter) => {
                  const has = indexByLetter.has(letter);
                  return (
                    <button
                      key={letter}
                      type="button"
                      disabled={!has}
                      className={`manual-alpha-btn ${activeLetter === letter ? "is-active" : ""}`}
                      onClick={() => setActiveLetter(activeLetter === letter ? null : letter)}
                    >
                      {letter}
                    </button>
                  );
                })}
              </div>
              <div className="manual-index-list">
                {displayedIndexEntries.map((entry) => (
                  <button
                    key={`${entry.term}-${entry.sectionId}`}
                    type="button"
                    className="manual-index-item"
                    onClick={() => jumpToSection(entry.chapterId, entry.sectionId)}
                  >
                    <div className="manual-index-term-row">
                      <span className="manual-index-term">{entry.term}</span>
                      {entry.shortcut && <kbd className="manual-kbd">{entry.shortcut}</kbd>}
                    </div>
                    <div className="manual-index-desc">{entry.description}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>

        {/* Right Article / Search Results Pane */}
        <main ref={contentRef} className="manual-content">
          {isSearching ? (
            <div className="manual-search-results">
              <div className="manual-search-summary">
                Found <strong>{searchResults.length}</strong> section{searchResults.length === 1 ? "" : "s"}
                {indexSearchHits.length > 0 && (
                  <> and <strong>{indexSearchHits.length}</strong> A–Z index match{indexSearchHits.length === 1 ? "" : "es"}</>
                )}{" "}
                for “{query.trim()}”
              </div>

              {indexSearchHits.length > 0 && (
                <div className="manual-search-index-chips">
                  {indexSearchHits.map((entry) => (
                    <button
                      key={`${entry.term}-${entry.sectionId}`}
                      type="button"
                      className="manual-index-chip"
                      onClick={() => jumpToSection(entry.chapterId, entry.sectionId)}
                    >
                      <span>{highlightMatch(entry.term, query)}</span>
                      {entry.shortcut && <kbd className="manual-kbd">{entry.shortcut}</kbd>}
                    </button>
                  ))}
                </div>
              )}

              {searchResults.length === 0 ? (
                <div className="manual-empty-search">
                  No sections matched “{query.trim()}”. Try searching for <code>CMYK</code>, <code>HDR</code>, <code>MCP</code>, <code>PatchMatch</code>, <code>Blend-If</code>, <code>OCR</code>, <code>Smart Guides</code>, or <code>Shortcuts</code>.
                </div>
              ) : (
                <div className="manual-hits-grid">
                  {searchResults.map(({ chapter, section, snippet }) => (
                    <button
                      key={section.id}
                      type="button"
                      className="manual-hit-card"
                      onClick={() => jumpToSection(chapter.id, section.id)}
                    >
                      <div className="manual-hit-meta">
                        <span>
                          Ch. {chapter.number} · {chapter.title}
                        </span>
                        {section.shortcut && <kbd className="manual-kbd">{section.shortcut}</kbd>}
                      </div>
                      <div className="manual-hit-title">{highlightMatch(section.title, query)}</div>
                      {section.menuPath && (
                        <div className="manual-hit-menu">{highlightMatch(section.menuPath, query)}</div>
                      )}
                      <div className="manual-hit-snippet">{highlightMatch(snippet, query)}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <article className="manual-article">
              <header className="manual-ch-header">
                <div className="manual-ch-eyebrow">
                  <span className="manual-badge">Chapter {activeChapter.number} of {MANUAL_CHAPTERS.length}</span>
                  <span className="manual-badge is-subtle">{activeChapter.badge}</span>
                </div>
                <h1 className="manual-ch-h1">{activeChapter.title}</h1>
                <p className="manual-ch-lead">{activeChapter.subtitle}</p>
                <div className="manual-jump-pills">
                  {activeChapterIndex === 0 && (
                    <>
                      <button type="button" className="manual-jump-pill" onClick={() => jumpToSection("everyday")}>
                        What’s new in 1.7
                      </button>
                      <button type="button" className="manual-jump-pill" onClick={() => jumpToSection("workday")}>
                        What’s new in 1.6
                      </button>
                      <button type="button" className="manual-jump-pill" onClick={() => jumpToSection("photoshop-compatibility")}>
                        37 Photoshop workflows
                      </button>
                    </>
                  )}
                  {activeChapter.sections.map((sec) => (
                    <button
                      key={sec.id}
                      type="button"
                      className="manual-jump-pill"
                      onClick={() => jumpToSection(activeChapter.id, sec.id)}
                    >
                      {sec.title}
                    </button>
                  ))}
                </div>
              </header>

              {activeChapter.sections.map((sec) => (
                <section
                  key={sec.id}
                  data-manual-section={sec.id}
                  className={`manual-section ${destination?.id === sec.id ? "is-highlighted" : ""}`}
                >
                  <div className="manual-sec-head">
                    <h2 className="manual-sec-h2">{sec.title}</h2>
                    <div className="manual-sec-badges">
                      {sec.shortcut && <kbd className="manual-kbd is-lg">{sec.shortcut}</kbd>}
                    </div>
                  </div>
                  {sec.menuPath && <div className="manual-menu-path">{sec.menuPath}</div>}
                  <p className="manual-sec-summary">{sec.summary}</p>

                  {sec.paragraphs.map((p, idx) => (
                    <p key={idx} className="manual-para">
                      {renderInlineCode(p)}
                    </p>
                  ))}

                  {sec.steps && sec.steps.length > 0 && (
                    <ol className="manual-steps">
                      {sec.steps.map((st, idx) => (
                        <li key={idx}>{renderInlineCode(st)}</li>
                      ))}
                    </ol>
                  )}

                  {sec.related && (
                    <nav className="manual-jump-pills" aria-label={sec.title}>
                      {sec.related.map(link => (
                        <button key={link.id} type="button" className="manual-jump-pill"
                          onClick={() => jumpToSection(link.chapterId, link.id)}>
                          {link.title}
                        </button>
                      ))}
                    </nav>
                  )}

                  {sec.figure && (
                    <figure className="manual-figure">
                      <button
                        type="button"
                        className="manual-figure-btn"
                        aria-label={`Zoom screenshot: ${sec.figure.alt}`}
                        onClick={() => setLightbox(sec.figure!)}
                      >
                        <img
                          src={MANUAL_IMAGES[sec.figure.image]}
                          alt={sec.figure.alt}
                          className="manual-figure-img"
                          loading="lazy"
                        />
                        <span className="manual-zoom-hint">
                          <MagnifyingGlassPlus size={13} aria-hidden="true" /> Click to zoom
                        </span>
                      </button>
                      <figcaption className="manual-figcaption">{sec.figure.caption}</figcaption>
                    </figure>
                  )}

                  {sec.callout && (
                    <div
                      className="manual-callout"
                      style={{
                        borderColor: CALLOUT_LABELS[sec.callout.kind].color,
                        background: CALLOUT_LABELS[sec.callout.kind].bg,
                      }}
                    >
                      <div
                        className="manual-callout-title"
                        style={{ color: CALLOUT_LABELS[sec.callout.kind].color }}
                      >
                        {sec.callout.kind === "warning" ? (
                          <WarningCircle size={14} weight="fill" aria-hidden="true" />
                        ) : (
                          <Sparkle size={14} weight="fill" aria-hidden="true" />
                        )}
                        <span>
                          {CALLOUT_LABELS[sec.callout.kind].label} · {sec.callout.title}
                        </span>
                      </div>
                      <p className="manual-callout-body">{renderInlineCode(sec.callout.body)}</p>
                    </div>
                  )}

                  {sec.table && (
                    <div className="manual-table-wrap">
                      <table className="manual-table">
                        <thead>
                          <tr>
                            {sec.table.headers.map((h, i) => (
                              <th key={i}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {sec.table.rows.map((row, ri) => (
                            <tr key={ri}>
                              {row.map((cell, ci) => (
                                <td key={ci}>{ci === 0 ? <strong>{cell}</strong> : cell}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {sec.codeBlock && (
                    <div className="manual-code-card">
                      <div className="manual-code-header">
                        <span>{sec.codeBlock.title}</span>
                        <button
                          type="button"
                          className="btn-ghost"
                          style={{ minHeight: 24, padding: "0 8px", fontSize: 11 }}
                          onClick={() => handleCopyCode(sec.codeBlock!.code)}
                        >
                          {copiedCode === sec.codeBlock.code ? (
                            <>
                              <Check size={12} aria-hidden="true" /> Copied
                            </>
                          ) : (
                            <>
                              <Copy size={12} aria-hidden="true" /> Copy
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="manual-code-pre">
                        <code>{sec.codeBlock.code}</code>
                      </pre>
                    </div>
                  )}
                </section>
              ))}

              {/* Prev / Next Chapter Navigation */}
              <footer className="manual-ch-footer">
                {activeChapterIndex > 0 ? (
                  <button
                    type="button"
                    className="manual-nav-card"
                    onClick={() => jumpToSection(MANUAL_CHAPTERS[activeChapterIndex - 1].id)}
                  >
                    <span className="manual-nav-dir">
                      <ArrowLeft size={13} aria-hidden="true" /> Previous Chapter
                    </span>
                    <strong>
                      {MANUAL_CHAPTERS[activeChapterIndex - 1].number}. {MANUAL_CHAPTERS[activeChapterIndex - 1].title}
                    </strong>
                  </button>
                ) : (
                  <div />
                )}
                {activeChapterIndex < MANUAL_CHAPTERS.length - 1 ? (
                  <button
                    type="button"
                    className="manual-nav-card is-next"
                    onClick={() => jumpToSection(MANUAL_CHAPTERS[activeChapterIndex + 1].id)}
                  >
                    <span className="manual-nav-dir">
                      Next Chapter <ArrowRight size={13} aria-hidden="true" />
                    </span>
                    <strong>
                      {MANUAL_CHAPTERS[activeChapterIndex + 1].number}. {MANUAL_CHAPTERS[activeChapterIndex + 1].title}
                    </strong>
                  </button>
                ) : (
                  <div />
                )}
              </footer>
            </article>
          )}
        </main>
      </div>

      {/* Full-Resolution Screenshot Lightbox */}
      {lightbox && (
        <div
          className="manual-lightbox"
          role="dialog"
          aria-label={lightbox.alt}
          onClick={() => setLightbox(null)}
        >
          <div className="manual-lightbox-inner" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="icon-btn manual-lightbox-close"
              aria-label="Close zoomed screenshot"
              onClick={() => setLightbox(null)}
            >
              <X size={16} aria-hidden="true" />
            </button>
            <img
              src={MANUAL_IMAGES[lightbox.image]}
              alt={lightbox.alt}
              className="manual-lightbox-img"
            />
            <div className="manual-lightbox-cap">{lightbox.caption}</div>
          </div>
        </div>
      )}
    </dialog>
  );
};
