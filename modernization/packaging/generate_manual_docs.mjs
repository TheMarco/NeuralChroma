#!/usr/bin/env node
// Generates standalone offline searchable HTML manual (docs/manual/index.html)
// and GitHub-native Markdown manual (docs/manual/MANUAL.md) directly from the
// desktop chapter data and modernization/photoshop-workflow-coverage.md.

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const DATA_DIR = path.join(REPO_ROOT, "modernization/desktop/src/data");
const OUT_DIR = path.join(REPO_ROOT, "docs/manual");
const { version } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "modernization/desktop/src-tauri/tauri.conf.json"), "utf8"));
const WEBSITE_OUT_DIR = path.join(REPO_ROOT, "website/manual");

function loadTsArray(fileName, exportName) {
  let src = fs.readFileSync(path.join(DATA_DIR, fileName), "utf8");
  src = src
    .replace(/^import[\s\S]*?;\s*$/gm, "")
    .replace(new RegExp(`export\\s+const\\s+${exportName}\\s*:\\s*[^=]+?=`), `globalThis.${exportName} =`);
  const ctx = {};
  vm.runInNewContext(src, ctx);
  return ctx[exportName];
}

// Keep the in-app and offline reference tied to the reviewed workflow guide.
// The JSON is checked in so F1 works on a clean checkout with no build-time I/O.
const topics = new Map([
  ["Files, compositing and handoff", ["files", "Check which layers, masks and source artwork will still be editable after a PSD exchange."]],
  ["Selections, masks and channels", ["selections", "Choose a selection tool and decide how to store or combine the resulting mask."]],
  ["Painting, retouching and transforms", ["painting", "Compare brush settings, local repairs and the limits of geometric edits."]],
  ["Photography, print and design", ["design", "Check RAW adjustments, color plates, lettering and layout exports before delivery."]],
  ["Automation, collaboration and motion", ["automation", "Find out which tasks run locally, which need another app and which require an Adobe service."]],
]);
const guide = fs.readFileSync(path.join(REPO_ROOT, "modernization/photoshop-workflow-coverage.md"), "utf8");
const compatibility = {
  id: "photoshop-compatibility",
  number: 19,
  title: "Photoshop compatibility",
  subtitle: "37 workflows in NeuralChroma 1.7. Keep an XCF master and inspect a copy before delivery.",
  badge: "1.7",
  sections: [],
};
for (const group of guide.split(/^## /m)) {
  const [title, ...lines] = group.split("\n");
  if (!topics.has(title)) continue;
  const [slug, summary] = topics.get(title);
  const rows = lines.filter(line => line.startsWith("| ") && !/^\| (Workflow \||---)/.test(line))
    .map(line => line.slice(1, -1).split("|").map(cell =>
      cell.replace(/\s*\[[^\]]+\]\([^)]+\).*$/, "").replace(/[\x60*]/g, "").trim()));
  if (!rows.length || rows.some(row => row.length !== 3 || row.some(cell => !cell))) {
    throw new Error("Invalid workflow table in " + title);
  }
  compatibility.sections.push({
    id: "compatibility-" + slug, title, summary, keywords: rows.map(row => row[0]),
    paragraphs: slug === "files" ? [
      "Available means you can finish the named task within the listed limits. Partial means some steps or editable data do not transfer. External requires a separate application. Out of scope covers Adobe-hosted services.",
      "See chapters 18 and 20 for step-by-step instructions. The Photoshop return checks cover selected examples, including mixed text, compound masks, artboards, spot inks and shared sources. They cannot predict every file."
    ] : [],
    table: { headers: ["Workflow", "Support", "What you can do in NeuralChroma"], rows },
  });
}
const workflows = compatibility.sections.flatMap(section => section.table.rows);
if (compatibility.sections.length !== topics.size || new Set(workflows.map(row => row[0])).size !== 37 || workflows.length !== 37)
  throw new Error("Expected 37 distinct workflows in five groups");

// Use the same chapter ordering and index as the editor.
const context = {
  MANUAL_CHAPTERS_PART_1: loadTsArray("manualChapters1.ts", "MANUAL_CHAPTERS_PART_1"),
  MANUAL_CHAPTERS_PART_2: loadTsArray("manualChapters2.ts", "MANUAL_CHAPTERS_PART_2"),
  MANUAL_CHAPTERS_PART_3: loadTsArray("manualChapters3.ts", "MANUAL_CHAPTERS_PART_3"),
  EVERYDAY_TOPICS: loadTsArray("manualEveryday.ts", "EVERYDAY_TOPICS"),
  MANUAL_WORKDAY: loadTsArray("manualWorkday.ts", "MANUAL_WORKDAY"),
  compatibility,
};
const indexRaw = fs.readFileSync(path.join(DATA_DIR, "manualIndex.ts"), "utf8");
vm.runInNewContext(indexRaw.replace(/^import .*$/gm, "")
  .replace(/export const (MANUAL_CHAPTERS|MANUAL_INDEX): [^=]+=/g, "globalThis.$1 ="), context);
const chapters = context.MANUAL_CHAPTERS;
const indexEntries = context.MANUAL_INDEX.sort((a, b) => a.term.localeCompare(b.term));
const anchors = new Map();
const images = new Set();
chapters.forEach((ch, i) => {
  if (ch.number !== i+1) throw new Error("Chapter numbering mismatch in " + ch.id);
  for (const item of [ch, ...ch.sections]) {
    if (!/^[a-z0-9-]+$/.test(item.id) || anchors.has(item.id)) throw new Error("Invalid or duplicate manual ID " + item.id);
    anchors.set(item.id, ch.id);
    if (item.figure) images.add(item.figure.image);
  }
});
const linkedTopics = chapters.find(ch => ch.id === "everyday").sections.flatMap(sec => sec.related);
if (context.EVERYDAY_TOPICS.length !== 30 || new Set(linkedTopics.map(topic => topic.id)).size !== 30)
  throw new Error("The 1.7 tour must link all 30 everyday workflows");
for (const link of linkedTopics) {
  if (anchors.get(link.id) !== link.chapterId) throw new Error("Broken manual topic " + link.id);
}
for (const entry of indexEntries) {
  if (anchors.get(entry.sectionId) !== entry.chapterId) throw new Error("Broken index entry " + entry.term);
}
for (const image of images) {
  for (const dir of [OUT_DIR, WEBSITE_OUT_DIR]) {
    if (!fs.existsSync(path.join(dir, "images", image + ".jpg"))) throw new Error("Missing screenshot " + image);
  }
}
const screenshotCount = images.size;
fs.writeFileSync(path.join(DATA_DIR, "manualCompatibility.json"), JSON.stringify(compatibility, null, 2) + "\n");
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(WEBSITE_OUT_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// 1. Emit GitHub-native Markdown Manual (docs/manual/MANUAL.md)
// ---------------------------------------------------------------------------
const md = [];
md.push("# NeuralChroma — The Complete Manual");
md.push("");
md.push("**The AI-Age Image Studio** · Created by **Marco van Hylckama Vlieg** ([@AIandDesign](https://x.com/aianddesign) · [ai-created.com](https://ai-created.com)) · Licensed under **GNU GPL-3.0-or-later**.");
md.push("");
md.push(`> **Version ${version} · ${chapters.length} Chapters · ${screenshotCount} Real High-Resolution Screenshots · ${indexEntries.length} A–Z Master Index Entries**`);
md.push(">");
md.push("> Open the [searchable manual](index.html) offline or press **F1** inside NeuralChroma. Explore [what’s new in 1.7](#everyday), [1.6 projects](#workday) and [37 Photoshop workflows](#photoshop-compatibility).");
md.push("");
md.push("## Table of Contents");
md.push("");
for (const ch of chapters) {
  md.push(`${ch.number}. **[${ch.title}](#${ch.id})** — *${ch.subtitle}*`);
  for (const sec of ch.sections) {
    md.push(`   - [${sec.title}](#${sec.id})${sec.shortcut ? ` (\`${sec.shortcut}\`)` : ""}`);
  }
}
md.push(`${chapters.length + 1}. **[A–Z Master Index (${indexEntries.length} Entries)](#a-z-master-index)**`);
md.push("");
md.push("---");
md.push("");

for (const ch of chapters) {
  md.push(`<a id="${ch.id}"></a>`);
  md.push(`## Chapter ${ch.number}: ${ch.title}`);
  md.push("");
  md.push(`*${ch.subtitle}*`);
  md.push("");
  for (const sec of ch.sections) {
    md.push(`<a id="${sec.id}"></a>`);
    md.push(`### ${sec.title}${sec.shortcut ? ` · \`${sec.shortcut}\`` : ""}`);
    md.push("");
    if (sec.menuPath) {
      md.push(`**Menu:** \`${sec.menuPath}\``);
      md.push("");
    }
    md.push(`**${sec.summary}**`);
    md.push("");
    for (const p of sec.paragraphs) {
      md.push(p);
      md.push("");
    }
    if (sec.steps?.length) {
      sec.steps.forEach((st, i) => md.push(`${i + 1}. ${st}`));
      md.push("");
    }
    if (sec.related?.length) {
      for (const link of sec.related) md.push(`- [${link.title}](#${link.id})`);
      md.push("");
    }
    if (sec.figure) {
      md.push(`![${sec.figure.alt}](images/${sec.figure.image}.jpg)`);
      md.push(`*${sec.figure.caption}*`);
      md.push("");
    }
    if (sec.callout) {
      const tag =
        sec.callout.kind === "warning"
          ? "IMPORTANT"
          : sec.callout.kind === "platform"
          ? "NOTE"
          : "TIP";
      md.push(`> [!${tag}]`);
      md.push(`> **${sec.callout.title}:** ${sec.callout.body}`);
      md.push("");
    }
    if (sec.table) {
      md.push(`| ${sec.table.headers.join(" | ")} |`);
      md.push(`| ${sec.table.headers.map(() => "---").join(" | ")} |`);
      for (const row of sec.table.rows) {
        md.push(`| ${row.map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`);
      }
      md.push("");
    }
    if (sec.codeBlock) {
      md.push(`**${sec.codeBlock.title}**`);
      md.push(`\`\`\`${sec.codeBlock.lang}`);
      md.push(sec.codeBlock.code);
      md.push("```");
      md.push("");
    }
  }
  md.push("---");
  md.push("");
}

md.push('<a id="a-z-master-index"></a>');
md.push(`## A–Z Master Index (${indexEntries.length} Entries)`);
md.push("");
let curLetter = "";
for (const entry of indexEntries) {
  const ch = entry.term.trim().charAt(0).toUpperCase();
  const letter = /[A-Z]/.test(ch) ? ch : "#";
  if (letter !== curLetter) {
    curLetter = letter;
    md.push(`### ${letter}`);
    md.push("");
  }
  const sc = entry.shortcut ? ` (\`${entry.shortcut}\`)` : "";
  md.push(`- **[${entry.term}](#${entry.sectionId})**${sc} — ${entry.description}`);
}
md.push("");

const mdContent = md.join("\n");
fs.writeFileSync(path.join(OUT_DIR, "MANUAL.md"), mdContent, "utf8");
fs.writeFileSync(path.join(WEBSITE_OUT_DIR, "MANUAL.md"), mdContent, "utf8");

// ---------------------------------------------------------------------------
// 2. Emit Standalone Offline Searchable Web Manual (docs/manual/index.html)
// ---------------------------------------------------------------------------
const payloadJson = JSON.stringify({ chapters, indexEntries }).replace(/<\/script/gi, "<\\/script");

const html = `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>NeuralChroma Complete Manual — NeuralChroma ${version}</title>
<style>
  :root {
    --bg: #0b0e15;
    --bg-panel: #111622;
    --bg-card: rgba(255,255,255,0.03);
    --border: rgba(255,255,255,0.1);
    --border-strong: rgba(255,255,255,0.2);
    --ink: #f1f5f9;
    --ink-muted: #94a3b8;
    --accent: #60a5fa;
    --accent-bg: rgba(96,165,250,0.16);
    --mark-bg: rgba(250,204,21,0.28);
    --mark-ink: #fef08a;
  }
  html[data-theme="light"] {
    --bg: #f8fafc;
    --bg-panel: #ffffff;
    --bg-card: #ffffff;
    --border: rgba(15,23,42,0.1);
    --border-strong: rgba(15,23,42,0.22);
    --ink: #0f172a;
    --ink-muted: #475569;
    --accent: #2563eb;
    --accent-bg: rgba(37,99,235,0.1);
    --mark-bg: #fef08a;
    --mark-ink: #713f12;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--ink);
    height: 100vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  header.topbar {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 12px 20px;
    background: var(--bg-panel);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .brand h1 { margin: 0; font-size: 15px; font-weight: 800; letter-spacing: -0.015em; }
  .brand small { color: var(--ink-muted); font-size: 11px; }
  .search-box {
    flex: 1;
    max-width: 560px;
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 0 12px;
    height: 36px;
  }
  .search-box:focus-within { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-bg); }
  .search-box input {
    flex: 1;
    border: none;
    outline: none;
    background: transparent;
    color: var(--ink);
    font-size: 13px;
  }
  .btn {
    border: 1px solid var(--border);
    background: var(--bg-card);
    color: var(--ink);
    border-radius: 7px;
    padding: 6px 11px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    text-decoration: none;
  }
  .btn:hover { border-color: var(--accent); }
  .layout {
    display: grid;
    grid-template-columns: 310px 1fr;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  aside.sidebar {
    background: var(--bg-panel);
    border-right: 1px solid var(--border);
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 0;
  }
  .seg {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 3px;
    padding: 3px;
    border-radius: 9px;
    background: rgba(0,0,0,0.22);
    border: 1px solid var(--border);
  }
  .seg button {
    border: 1px solid transparent;
    background: transparent;
    color: var(--ink-muted);
    padding: 6px;
    border-radius: 6px;
    font-size: 11.5px;
    font-weight: 700;
    cursor: pointer;
  }
  .seg button.active {
    background: var(--accent-bg);
    border-color: var(--accent);
    color: var(--ink);
  }
  .nav-scroll { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
  .ch-item { border-radius: 8px; border: 1px solid transparent; }
  .ch-item.active { background: var(--accent-bg); border-color: var(--accent); }
  .ch-btn {
    width: 100%; text-align: left; background: transparent; border: none; color: var(--ink);
    padding: 8px 10px; font-size: 12.2px; font-weight: 600; cursor: pointer; display: flex; gap: 8px;
  }
  .ch-num { color: var(--accent); font-weight: 800; font-size: 11px; }
  .sec-links { display: flex; flex-direction: column; gap: 2px; padding: 0 8px 8px 28px; }
  .sec-link {
    background: transparent; border: none; text-align: left; color: var(--ink-muted);
    font-size: 11.3px; padding: 4px 6px; border-radius: 5px; cursor: pointer;
  }
  .sec-link:hover { color: var(--ink); background: var(--bg-card); }
  .alpha-bar { display: flex; flex-wrap: wrap; gap: 3px; }
  .alpha-btn {
    min-width: 24px; height: 22px; padding: 0 5px; border-radius: 5px; border: 1px solid var(--border);
    background: var(--bg-card); color: var(--ink-muted); font-size: 10.5px; font-weight: 700; cursor: pointer;
  }
  .alpha-btn.active { background: var(--accent-bg); border-color: var(--accent); color: var(--ink); }
  .alpha-btn:disabled { opacity: 0.25; cursor: default; }
  .idx-btn {
    width: 100%; text-align: left; padding: 7px 9px; border-radius: 7px; border: 1px solid transparent;
    background: var(--bg-card); color: var(--ink); cursor: pointer; display: flex; flex-direction: column; gap: 2px;
  }
  .idx-btn:hover { border-color: var(--accent); background: var(--accent-bg); }
  .idx-btn small { color: var(--ink-muted); font-size: 11px; }
  main.reader { overflow-y: auto; padding: 30px 44px 60px; scroll-behavior: smooth; }
  .article { max-width: 860px; margin: 0 auto; display: flex; flex-direction: column; gap: 26px; }
  .ch-head { border-bottom: 1px solid var(--border); padding-bottom: 16px; }
  .ch-head h2 { margin: 8px 0 6px; font-size: 28px; letter-spacing: -0.025em; }
  .ch-head p { margin: 0; color: var(--ink-muted); font-size: 14.5px; }
  .pill { display: inline-block; font-size: 11px; font-weight: 700; padding: 3px 9px; border-radius: 999px; background: var(--accent-bg); color: var(--accent); margin-right: 6px; }
  section.card {
    background: var(--bg-card); border: 1px solid var(--border); border-radius: 12px;
    padding: 20px 22px; display: flex; flex-direction: column; gap: 12px;
  }
  section.card.flash { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-bg); }
  .sec-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
  .sec-head h3 { margin: 0; font-size: 18px; }
  .menu-path {
    font-size: 11.5px; font-weight: 600; color: var(--accent); background: var(--accent-bg);
    padding: 4px 10px; border-radius: 6px; width: fit-content;
  }
  .lead { margin: 0; font-weight: 600; font-size: 13.8px; line-height: 1.5; }
  .para { margin: 0; color: var(--ink-muted); font-size: 13.5px; line-height: 1.65; }
  kbd {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; font-weight: 700;
    padding: 2px 7px; border-radius: 5px; border: 1px solid var(--border-strong); background: var(--bg-card);
  }
  figure { margin: 6px 0; }
  figure img {
    width: 100%; border-radius: 10px; border: 1px solid var(--border-strong); cursor: zoom-in; display: block;
  }
  figcaption { font-size: 12px; color: var(--ink-muted); margin-top: 7px; }
  .callout { padding: 12px 14px; border-radius: 9px; border-left: 3px solid var(--accent); background: var(--accent-bg); font-size: 13px; line-height: 1.55; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
  th, td { text-align: left; padding: 8px 11px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { background: rgba(127,127,127,0.08); color: var(--ink-muted); }
  pre { margin: 0; padding: 12px; border-radius: 8px; background: rgba(0,0,0,0.45); border: 1px solid var(--border); overflow-x: auto; font-size: 12px; color: #e2e8f0; }
  mark { background: var(--mark-bg); color: var(--mark-ink); padding: 0 2px; border-radius: 3px; }
  .nav-foot { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .nav-foot button { text-align: left; padding: 13px 15px; border-radius: 10px; border: 1px solid var(--border); background: var(--bg-card); color: var(--ink); cursor: pointer; }
  .nav-foot button.next { text-align: right; }
  .nav-foot button:hover { border-color: var(--accent); }
  .lightbox { position: fixed; inset: 0; background: rgba(4,6,12,0.9); display: none; align-items: center; justify-content: center; flex-direction: column; gap: 12px; padding: 28px; z-index: 99; cursor: zoom-out; }
  .lightbox.open { display: flex; }
  .lightbox img { max-width: 95vw; max-height: 84vh; border-radius: 10px; border: 1px solid rgba(255,255,255,0.2); }
  .lightbox p { color: #e2e8f0; font-size: 13px; max-width: 860px; text-align: center; margin: 0; }
  .quick-links { display: flex; flex-wrap: wrap; gap: 8px; }
  .chapter-picker { display: none; max-width: 100%; }
  .compatibility th:first-child { width: 23%; }
  .compatibility th:nth-child(2) { width: 16%; }
  .compatibility td { line-height: 1.55; }
  .search-box, .search-box input, main.reader, .article, .card { min-width: 0; }
  .card { overflow-wrap: anywhere; }
  @media (max-width: 900px) {
    header.topbar { flex-wrap: wrap; gap: 8px; padding: 10px 14px; }
    .brand { flex-basis: 100%; }
    .search-box { margin-left: 0; max-width: none; }
    .topbar .btn { padding: 7px; }
    section.card { padding: 14px; }
    .chapter-picker { display: block; flex: 1 1 100%; min-width: 0; }
    .article { gap: 16px; }
    th, td { padding: 7px 5px; }
    .sec-head { flex-wrap: wrap; }
    .nav-foot { grid-template-columns: 1fr; }
    body { height: 100dvh; }
    .layout { grid-template-columns: 1fr; }
    aside.sidebar { display: none; }
    main.reader { padding: 20px; }
  }
  @media (max-width: 640px) {
    table, tbody, tr, td { display: block; }
    thead { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); }
    tr { padding: 12px; }
    tr + tr { border-top: 1px solid var(--border-strong); }
    td { border: 0; padding: 0; line-height: 1.5; }
    td:first-child { font-size: 14px; }
    td + td { margin-top: 7px; }
    td:not(:first-child)::before { content: attr(data-label) " · "; color: var(--ink-muted); font-weight: 600; }
    .compatibility td:last-child::before { content: none; }
  }
</style>
</head>
<body>
<header class="topbar">
  <div class="brand">
    <h1>NeuralChroma Complete Manual</h1>
    <small>Version ${version} · ${chapters.length} Chapters · ${screenshotCount} Screenshots · ${indexEntries.length} A–Z Index Entries · Marco van Hylckama Vlieg (@AIandDesign)</small>
  </div>
  <div class="search-box">
    <span aria-hidden="true">🔍</span>
    <input id="searchInput" type="search" placeholder="Search manual" aria-label="Search manual" />
  </div>
  <button id="themeBtn" class="btn" type="button">Light / Dark</button>
  <a class="btn" href="MANUAL.md">Markdown</a>
</header>
<div class="layout">
  <aside class="sidebar">
    <div class="seg">
      <button id="tabToc" class="active" type="button">Contents (${chapters.length})</button>
      <button id="tabIdx" type="button">A–Z Index (${indexEntries.length})</button>
    </div>
    <div id="alphaBar" class="alpha-bar" style="display:none"></div>
    <div id="navScroll" class="nav-scroll"></div>
  </aside>
  <main id="reader" class="reader"></main>
</div>
<div id="lightbox" class="lightbox" role="dialog" aria-label="Zoomed screenshot">
  <img id="lbImg" alt="" />
  <p id="lbCap"></p>
</div>
<script>
const DATA = ${payloadJson};
let mode = "toc";
let activeChapterId = DATA.chapters[0].id;
let activeLetter = null;
let query = "";

const esc = (s) => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
const fmt = (s) => esc(s).replace(/\\x60([^\\x60]+)\\x60/g, '<code style="font-family:ui-monospace,Menlo,monospace;font-size:12px;padding:1px 5px;border-radius:4px;background:rgba(127,127,127,0.18)">$1</code>');
const hi = (s, q) => {
  const safe = esc(s);
  const toks = q.trim().split(/\\s+/).filter(t => t.length >= 2).map(t => t.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&"));
  if (!toks.length) return safe;
  return safe.replace(new RegExp("(" + toks.join("|") + ")", "gi"), "<mark>$1</mark>");
};
const letterOf = (t) => { const c = t.trim().charAt(0).toUpperCase(); return /[A-Z]/.test(c) ? c : "#"; };

function jump(chId, secId, updateHash = true) {
  const id = secId || chId;
  if (updateHash && location.hash !== "#" + id) {
    location.hash = id;
    return;
  }
  activeChapterId = chId;
  query = "";
  document.getElementById("searchInput").value = "";
  renderAll();
  const reader = document.getElementById("reader");
  if (secId) {
    setTimeout(() => {
      const el = document.getElementById("sec-" + secId);
      if (el) {
        el.scrollIntoView({ behavior: "instant", block: "start" });
        el.classList.add("flash");
        setTimeout(() => el.classList.remove("flash"), 1800);
      }
    }, 30);
  } else {
    reader.scrollTop = 0;
  }
}

function openLb(src, cap) {
  document.getElementById("lbImg").src = src;
  document.getElementById("lbCap").textContent = cap;
  document.getElementById("lightbox").classList.add("open");
}

function renderSidebar() {
  const nav = document.getElementById("navScroll");
  const alpha = document.getElementById("alphaBar");
  document.getElementById("tabToc").classList.toggle("active", mode === "toc");
  document.getElementById("tabIdx").classList.toggle("active", mode === "index");

  if (mode === "toc") {
    alpha.style.display = "none";
    nav.innerHTML = DATA.chapters.map(ch => {
      const act = !query.trim() && ch.id === activeChapterId;
      return '<div class="ch-item ' + (act ? "active" : "") + '">' +
        '<button class="ch-btn" data-ch="' + ch.id + '"><span class="ch-num">' + String(ch.number).padStart(2,"0") + '</span><span>' + esc(ch.title) + '</span></button>' +
        (act ? '<div class="sec-links">' + ch.sections.map(s => '<button class="sec-link" data-ch="' + ch.id + '" data-sec="' + s.id + '">' + esc(s.title) + '</button>').join("") + '</div>' : '') +
        '</div>';
    }).join("");
    nav.querySelectorAll("[data-ch]").forEach(btn => btn.onclick = () => jump(btn.dataset.ch, btn.dataset.sec));
  } else {
    const present = new Set(DATA.indexEntries.map(e => letterOf(e.term)));
    alpha.style.display = "flex";
    const letters = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("")];
    alpha.innerHTML = '<button class="alpha-btn ' + (activeLetter === null ? "active" : "") + '" data-l="">All</button>' +
      letters.map(l => '<button class="alpha-btn ' + (activeLetter === l ? "active" : "") + '" ' + (present.has(l) ? "" : "disabled") + ' data-l="' + l + '">' + l + '</button>').join("");
    alpha.querySelectorAll("button").forEach(b => b.onclick = () => { activeLetter = b.dataset.l || null; renderSidebar(); });
    const list = activeLetter ? DATA.indexEntries.filter(e => letterOf(e.term) === activeLetter) : DATA.indexEntries;
    nav.innerHTML = list.map(e =>
      '<button class="idx-btn" data-ch="' + e.chapterId + '" data-sec="' + e.sectionId + '">' +
      '<div style="display:flex;justify-content:space-between;gap:6px"><strong>' + esc(e.term) + '</strong>' + (e.shortcut ? '<kbd>' + esc(e.shortcut) + '</kbd>' : '') + '</div>' +
      '<small>' + esc(e.description) + '</small></button>'
    ).join("");
    nav.querySelectorAll("[data-ch]").forEach(btn => btn.onclick = () => jump(btn.dataset.ch, btn.dataset.sec));
  }
}

function renderReader() {
  const reader = document.getElementById("reader");
  const q = query.trim().toLowerCase();
  if (q) {
    const toks = q.split(/\\s+/).filter(Boolean);
    const hits = [];
    for (const ch of DATA.chapters) {
      for (const sec of ch.sections) {
        const hay = [ch.title, ch.subtitle, sec.title, sec.summary, sec.menuPath||"", sec.shortcut||"", (sec.keywords||[]).join(" "), sec.paragraphs.join(" "), (sec.steps||[]).join(" "), sec.callout?.body||"", sec.codeBlock?.code||"", sec.table ? sec.table.rows.map(r=>r.join(" ")).join(" ") : ""].join(" ").toLowerCase();
        if (toks.every(t => hay.includes(t))) {
          const row = sec.table?.rows.find(r => toks.every(t => r.join(" ").toLowerCase().includes(t)));
          hits.push({ ch, sec, snippet: row ? row.join(" · ") : sec.summary });
        }
      }
    }
    reader.innerHTML = '<div class="article"><div>Found <strong>' + hits.length + '</strong> matching sections for “' + esc(query.trim()) + '”</div>' +
      hits.map(({ch, sec, snippet}) =>
        '<section class="card" style="cursor:pointer" data-ch="' + ch.id + '" data-sec="' + sec.id + '">' +
        '<div style="font-size:11px;color:var(--accent);font-weight:700">Chapter ' + ch.number + ' · ' + esc(ch.title) + '</div>' +
        '<h3 style="margin:0">' + hi(sec.title, query) + '</h3>' +
        '<p class="para">' + hi(snippet, query) + '</p></section>'
      ).join("") + '</div>';
    reader.querySelectorAll("[data-ch]").forEach(el => el.onclick = () => jump(el.dataset.ch, el.dataset.sec));
    return;
  }

  const idx = DATA.chapters.findIndex(c => c.id === activeChapterId);
  const ch = DATA.chapters[idx] || DATA.chapters[0];
  let out = '<article class="article"><div class="ch-head">' +
    '<span class="pill">Chapter ' + ch.number + ' of ' + DATA.chapters.length + '</span><span class="pill">' + esc(ch.badge) + '</span>' +
    '<h2>' + esc(ch.title) + '</h2><p>' + esc(ch.subtitle) + '</p></div>';

  out += '<nav class="quick-links" aria-label="Manual shortcuts">' +
    '<select class="btn chapter-picker" aria-label="Go to chapter">' +
    DATA.chapters.map(c => '<option value="' + c.id + '"' + (c.id === ch.id ? ' selected' : '') + '>' + c.number + ' · ' + esc(c.title) + '</option>').join("") +
    '</select>' +
    '<a class="btn" href="#everyday">What’s new in 1.7</a>' +
    '<a class="btn" href="#photoshop-compatibility">37 Photoshop workflows</a></nav>';

  for (const sec of ch.sections) {
    out += '<section class="card" id="sec-' + sec.id + '">' +
      '<div class="sec-head"><h3>' + esc(sec.title) + '</h3>' + (sec.shortcut ? '<kbd>' + esc(sec.shortcut) + '</kbd>' : '') + '</div>' +
      (sec.menuPath ? '<div class="menu-path">' + esc(sec.menuPath) + '</div>' : '') +
      '<p class="lead">' + esc(sec.summary) + '</p>' +
      sec.paragraphs.map(p => '<p class="para">' + fmt(p) + '</p>').join("");
    if (sec.steps && sec.steps.length) {
      out += '<ol style="margin:0;padding-left:20px;font-size:13.5px;line-height:1.6">' + sec.steps.map(s => '<li>' + fmt(s) + '</li>').join("") + '</ol>';
    }
    if (sec.related?.length) {
      out += '<nav class="quick-links" aria-label="' + esc(sec.title) + '">' +
        sec.related.map(link => '<a class="btn" href="#' + link.id + '">' + esc(link.title) + '</a>').join("") +
        '</nav>';
    }
    if (sec.figure) {
      const src = "images/" + sec.figure.image + ".jpg";
      out += '<figure><img src="' + src + '" alt="' + esc(sec.figure.alt) + '" data-lb-src="' + src + '" data-lb-cap="' + esc(sec.figure.caption) + '" /><figcaption>' + esc(sec.figure.caption) + '</figcaption></figure>';
    }
    if (sec.callout) {
      out += '<div class="callout"><strong>' + esc(sec.callout.title) + ':</strong> ' + fmt(sec.callout.body) + '</div>';
    }
    if (sec.table) {
      out += '<table class="' + (ch.id === "photoshop-compatibility" ? "compatibility" : "") + '"><thead><tr>' + sec.table.headers.map(h => '<th>' + esc(h) + '</th>').join("") + '</tr></thead><tbody>' +
        sec.table.rows.map(r => '<tr>' + r.map((c,i) => '<td data-label="' + esc(sec.table.headers[i]) + '">' + (i===0 ? '<strong>'+esc(c)+'</strong>' : esc(c)) + '</td>').join("") + '</tr>').join("") +
        '</tbody></table>';
    }
    if (sec.codeBlock) {
      out += '<div style="font-size:12px;font-weight:700;color:var(--ink-muted)">' + esc(sec.codeBlock.title) + '</div><pre><code>' + esc(sec.codeBlock.code) + '</code></pre>';
    }
    out += '</section>';
  }

  out += '<div class="nav-foot">' +
    (idx > 0 ? '<button data-ch="' + DATA.chapters[idx-1].id + '"><small>← Previous Chapter</small><br/><strong>' + DATA.chapters[idx-1].number + '. ' + esc(DATA.chapters[idx-1].title) + '</strong></button>' : '<div></div>') +
    (idx < DATA.chapters.length - 1 ? '<button class="next" data-ch="' + DATA.chapters[idx+1].id + '"><small>Next Chapter →</small><br/><strong>' + DATA.chapters[idx+1].number + '. ' + esc(DATA.chapters[idx+1].title) + '</strong></button>' : '<div></div>') +
    '</div></article>';

  reader.innerHTML = out;
  reader.querySelectorAll("[data-lb-src]").forEach(img => img.onclick = () => openLb(img.dataset.lbSrc, img.dataset.lbCap));
  reader.querySelector(".chapter-picker").onchange = e => jump(e.target.value);
  reader.querySelectorAll(".nav-foot [data-ch]").forEach(b => b.onclick = () => jump(b.dataset.ch));
}

function renderAll() { renderSidebar(); renderReader(); }

document.getElementById("tabToc").onclick = () => { mode = "toc"; renderSidebar(); };
document.getElementById("tabIdx").onclick = () => { mode = "index"; renderSidebar(); };
document.getElementById("searchInput").oninput = (e) => { query = e.target.value; document.getElementById("reader").scrollTop = 0; renderAll(); };
document.getElementById("themeBtn").onclick = () => {
  const html = document.documentElement;
  html.setAttribute("data-theme", html.getAttribute("data-theme") === "dark" ? "light" : "dark");
};
document.getElementById("lightbox").onclick = () => document.getElementById("lightbox").classList.remove("open");
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") document.getElementById("lightbox").classList.remove("open");
  if (e.key === "/" && document.activeElement.id !== "searchInput") { e.preventDefault(); document.getElementById("searchInput").focus(); }
});
function openLocation() {
  const id = location.hash.slice(1);
  const chapter = DATA.chapters.find(ch => ch.id === id || ch.sections.some(sec => sec.id === id));
  jump(chapter?.id || DATA.chapters[0].id, chapter && id !== chapter.id ? id : undefined, false);
}
window.addEventListener("hashchange", openLocation);
openLocation();
</script>
</body>
</html>
`;

fs.writeFileSync(path.join(OUT_DIR, "index.html"), html, "utf8");
fs.writeFileSync(path.join(WEBSITE_OUT_DIR, "index.html"), html, "utf8");
// Keep the public manual card in step with the desktop and offline readers.
const homePath = path.join(WEBSITE_OUT_DIR, "..", "index.html");
let home = fs.readFileSync(homePath, "utf8");
for (const [, id] of home.matchAll(/href="manual\/index\.html#([^"]+)"/g)) {
  if (!anchors.has(id)) throw new Error("Unknown website manual link " + id);
}
for (const [stat, count] of Object.entries({ chapters: chapters.length, screenshots: screenshotCount, entries: indexEntries.length })) {
  const tag = `<strong data-manual-stat="${stat}">`;
  if (!home.includes(tag)) throw new Error(`Missing website manual stat: ${stat}`);
  home = home.replace(new RegExp(tag + "[0-9]+</strong>"), tag + count + "</strong>");
}
fs.writeFileSync(homePath, home, "utf8");
console.log(`Generated docs/manual & website/manual (MANUAL.md + index.html: ${chapters.length} chapters, ${indexEntries.length} index entries)`);
