import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { AnimationStudioDialog, loadAnimationFrames } from "../components/AnimationStudioDialog";
import { App } from "../App";
import { StudioDialogHost } from "../StudioDialogHost";
import { AiCopilotDialog } from "../components/AiCopilotDialog";
import { NodeGraphDialog } from "../components/NodeGraphDialog";
import { McpWorkflowChainsTab } from "../components/McpWorkflowChainsTab";
import { listMcpJobs, runMcpTool, type McpRunJob, type McpServerConfig } from "../protocol";
import type { DocumentSnapshot, Envelope, RecoveryEntry } from "../protocol";
import { BlendPreviewQueue, SessionCheckpoints, assistMatchesDocument, checkpointKey, needsSave, ownedCheckpoint, restartSource, textHistoryAction } from "../utils/documentEdits";

// Capture the live refs while rendering the App handlers without a WebView.
// One SpeechRecognition instance stays running during the tab change.
const harness = vi.hoisted(() => ({
  semantic: false,
  banner: vi.fn(),
  stateWrites: new Map<unknown, unknown>(),
  handlers: new Map<string, (...args: any[]) => Promise<unknown>>(),
  mount: undefined as undefined | (() => void),
  dismiss: undefined as undefined | (() => void),
  apply: undefined as undefined | ((snap: DocumentSnapshot) => void),
  seed: undefined as undefined | DocumentSnapshot,
  maskTarget: false,
  commit: undefined as undefined | ((rgba: Uint8Array, w: number, h: number, asNew: boolean) => Promise<void>),
  refs: [] as Array<{ current: unknown }>, invoke: vi.fn(),
  events: new Map<string, (event: { payload: unknown }) => void>(),
  subscribe: undefined as undefined | (() => void),
  menu: undefined as undefined | (() => void),
  checkpoint: undefined as undefined | ((tab: TestTab) => void),
  save: undefined as undefined | ((id: string) => Promise<{ ok: boolean }>),
  failure: undefined as undefined | ((command: string, env: Partial<Envelope<unknown>>) => void),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: async () => "/projects/out.xcf", open: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, listener: (event: { payload: unknown }) => void) => {
    harness.events.set(name, listener);
    return () => harness.events.delete(name);
  },
}));
vi.mock("@tauri-apps/api/core", async (load) => ({
  ...await load<typeof import("@tauri-apps/api/core")>(), invoke: harness.invoke,
}));
vi.mock("react", async (load) => {
  const react = await load<typeof import("react")>();
  return { ...react,
    default: { ...react, useLayoutEffect(setup: () => void | (() => void), deps: unknown[]) {
      if (harness.semantic) harness.mount = () => { harness.dismiss = setup() || undefined; };
      else react.useLayoutEffect(setup, deps);
    } },
    useState(initial: unknown) {
      if (harness.semantic && typeof initial === "string") {
        if (initial === "copilot") initial = "semantic";
        else if (!initial) initial = "subject";
      }
      const [value, setValue] = react.useState(initial);
      return [value, (next: unknown) => {
        harness.stateWrites.set(setValue, next);
        if (next && typeof next === "object" && "severity" in next && "message" in next) harness.banner(next);
        setValue(next);
      }];
    },
    useMemo(factory: () => unknown, deps: unknown[]) {
      if (harness.seed && factory.toString().includes("tabs.find") && factory.toString().includes("activeDocId")) {
        return { snapshot: harness.seed, selectedIds: [], target: { layerId: harness.seed.layers[0].id, component: harness.maskTarget ? "mask" : "layer" } };
      }
      return react.useMemo(factory, deps);
    },
    useEffect(effect: () => void, deps?: unknown[]) {
      if (effect.toString().includes("agent-doc-updated")) harness.subscribe = effect;
      if (effect.toString().includes("menu-action")) harness.menu = effect;
      react.useEffect(effect, deps);
    },
    useCallback(callback: (...args: any[]) => any, deps: unknown[]) {
      const source = callback.toString();
      if (source.includes("edit.copyToPng")) harness.handlers.set("copyPixels", callback);
      if (source.includes("select.clearPixels")) harness.handlers.set("clearPixels", callback);
      if (source.includes("layer.viaCopy")) harness.handlers.set("viaCopy", callback);
      if (source.includes("clipboardImageSize")) harness.handlers.set("clipboardSize", callback);
      if (source.includes("layer.pastePng") && source.includes("Pasted Layer")) harness.handlers.set("pastePixels", callback);
      for (const name of ["smart.apply", "layer.applyLut", "filter.setVisible", "shape.update", "settleDiscardedDocument", "document.importImage", "PENDING_UNCERTAINTY", "Print failed:", "assist.insertCandidate"]) {
        if (source.includes(name) && !harness.handlers.has(name)) harness.handlers.set(name, callback);
      }
      if (source.includes("document.exportImage") && source.includes("defaultPath")) harness.handlers.set("export", callback);
      if (source.includes("document that started this AI job was closed")) harness.handlers.set("insertMcp", callback);
      if (source.includes("computeDirtyInvalidationPlan")) harness.apply = callback;
      if (source.includes("Color Wheels grade")) harness.commit = callback;
      if (source.includes("saveRecoveryCheckpoint")) harness.checkpoint = callback;
      if (source.includes("savedRevision") && source.includes("document.save")) harness.save = callback;
      if (source.includes("env.uncertainOutcome")) harness.failure = callback;
      return react.useCallback(callback, deps);
    },
    useRef(initial: unknown) {
      const ref = react.useRef(initial);
      harness.refs.push(ref);
      return ref;
    },
  };
});

afterEach(() => {
  harness.maskTarget = false;
  harness.semantic = false;
  harness.seed = harness.mount = harness.dismiss = harness.commit = harness.apply = undefined;
  harness.refs.length = 0;
  harness.events.clear();
  harness.handlers.clear();
  harness.subscribe = undefined;
  harness.menu = undefined;
  harness.checkpoint = harness.save = undefined;
  harness.failure = undefined;
  harness.invoke.mockReset();
  harness.banner.mockClear();
  harness.stateWrites.clear();
  vi.unstubAllGlobals();
});

function microphone(node: ReactNode): (() => void) | undefined {
  if (Array.isArray(node)) return node.map(microphone).find(Boolean);
  if (!isValidElement<{ children?: ReactNode; "aria-label"?: string; onClick?: () => void }>(node)) return;
  if (node.props["aria-label"]?.startsWith("Toggle Push-to-Talk")) return node.props.onClick;
  return microphone(node.props.children);
}

it("restores the live tab and runs both spoken history and edits on it", async () => {
  let start!: () => void;
  function CaptureApp() {
    start = microphone(App({}) as ReactNode)!;
    return null;
  }
  renderToStaticMarkup(<CaptureApp />);
  const a = { session: "worker", document: "A", incarnation: 1, layers: [] };
  const b = { ...a, document: "B", incarnation: 2 };
  const state = harness.refs.map((r) => r.current).find((s) =>
    s && typeof s === "object" && "doc" in s && "activeTarget" in s
  ) as { doc: typeof a };
  const queue = harness.refs.map((r) => r.current).find((s) => s instanceof BlendPreviewQueue)!;
  let recognition!: Speech;
  class Speech {
    continuous = false;
    onresult!: (event: object) => Promise<void>;
    start() { recognition = this; }
  }
  vi.stubGlobal("window", { SpeechRecognition: Speech, __TAURI_INTERNALS__: {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  harness.refs[0].current = [a, b].map((snapshot) => ({ snapshot, selectedIds: [] }));
  state.doc = a;
  start();
  expect(recognition.continuous).toBe(true);
  state.doc = b;
  harness.invoke.mockResolvedValue({ ok: true, data: { snapshot: b } });
  const final = (transcript: string) => ({ isFinal: true, 0: { transcript } });
  const results = [];
  for (const transcript of ["undo", "flatten"]) {
    queue.hover(b, { id: "layer-b", mode: "normal" }, "multiply");
    await queue.drain(async () => {});
    results.push(final(transcript));
    await recognition.onresult({ resultIndex: results.length - 1, results: [...results,
      { isFinal: false, 0: { transcript: "zoom" } }] });
    await recognition.onresult({ resultIndex: 0, results: [...results] });
  }
  expect(harness.invoke.mock.calls.every(([, args]) => args.expectedSession === b.session)).toBe(true);
  expect(harness.invoke.mock.calls.map(([, args]) => [args.document, args.incarnation, args.command])).toEqual([
    ["B", 2, "layer.setMode"], ["B", 2, "history.undo"],
    ["B", 2, "layer.setMode"], ["B", 2, "image.flatten"],
  ]);
  state.doc = a;
  harness.invoke.mockResolvedValue({ ok: true, data: { snapshot: a } });
  await recognition.onresult({ resultIndex: 2, results: [...results, final("undo 3 steps"), final("redo 2 steps")] });
  expect(harness.invoke.mock.calls.slice(4).map(([, args]) => args)).toEqual([
    expect.objectContaining({ command: "history.jump", document: "A", incarnation: 1, expectedSession: "worker",
      arguments: { direction: "undo", steps: 3 } }),
    expect.objectContaining({ command: "history.jump", document: "A", incarnation: 1, expectedSession: "worker",
      arguments: { direction: "redo", steps: 2 } }),
  ]);
});

it("parses counted history phrases and bounds the requested steps", () => {
  expect(textHistoryAction("undo", "voice")).toEqual({ kind: "undo" });
  expect(textHistoryAction("redo", "voice")).toEqual({ kind: "redo" });
  for (const [text, steps] of [["undo 3", 3], ["undo three times", 3], ["step back 4", 4],
    ["undo 999", 20]] as const) {
    expect(textHistoryAction(text, "voice")).toEqual({ kind: "jump", direction: "undo", steps });
  }
  expect(textHistoryAction("undo 0", "voice")).toBeUndefined();
  expect(textHistoryAction("undo zero", "palette")).toBeUndefined();
});

type Script = (script: string) => Promise<{ ok: boolean; summary: string }>;
function scriptHandler(node: ReactNode): Script | undefined {
  if (Array.isArray(node)) return node.map(scriptHandler).find(Boolean);
  // This harness walks unrendered elements. Render the dialog boundary too.
  if (isValidElement<Parameters<typeof StudioDialogHost>[0]>(node) && node.type === StudioDialogHost) {
    return scriptHandler(StudioDialogHost(node.props));
  }
  if (!isValidElement<{ children?: ReactNode; onRunScriptLine?: Script }>(node)) return;
  return node.props.onRunScriptLine ?? scriptHandler(node.props.children);
}

it("keeps both Copilot clauses and the returned LUT layer on A after switching to B", async () => {
  let script!: Script;
  function CaptureApp() {
    script = scriptHandler(App({}) as ReactNode)!;
    return null;
  }
  renderToStaticMarkup(<CaptureApp />);
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  const layer = (id: string) => ({ id, name: id, kind: "layer", children: [] });
  const a = { session: "W1", document: "A", incarnation: 1, revision: 1, layers: [layer("original")] };
  const state = harness.refs.map((r) => r.current).find((s) =>
    s && typeof s === "object" && "doc" in s && "activeTarget" in s
  ) as { doc: typeof a; activeLayer: ReturnType<typeof layer> };
  state.doc = a;
  state.activeLayer = a.layers[0];
  let snapshot = a;
  harness.invoke.mockImplementation(async (_, args) => {
    state.doc = { ...a, document: "B", incarnation: 2, layers: [layer("other")] };
    state.activeLayer = state.doc.layers[0];
    const lut = args.command === "layer.applyLut";
    snapshot = { ...snapshot, revision: snapshot.revision + 1, layers: lut ? [layer("grade")] : snapshot.layers };
    return { ok: true, data: { snapshot, previewId: "p", layerId: lut ? "grade" : undefined } };
  });
  const result = await script("move 1 2; filter vintage; brighten; rename final");
  expect(result.ok, result.summary).toBe(true);
  expect(harness.invoke.mock.calls.map(([, a]) =>
    [a.command, a.expectedSession, a.document, a.incarnation, a.arguments.layerId])).toEqual([
    ["layer.translate", "W1", "A", 1, "original"],
    ["layer.applyLut", "W1", "A", 1, "original"],
    ["filter.previewBegin", "W1", "A", 1, "grade"],
    ["filter.commitLive", "W1", "A", 1, undefined],
    ["layer.rename", "W1", "A", 1, "grade"],
  ]);
});

type TestTab = { openedCheckpoint?: RecoveryEntry; recoveredFromCheckpoint?: boolean; snapshot: DocumentSnapshot; recoveryKey: string; selectedIds: string[]; uncertainDirty?: boolean };

function liveApp() {
  let script!: Script;
  let start!: () => void;
  function CaptureApp() {
    const tree = App({}) as ReactNode;
    script = scriptHandler(tree)!;
    start = microphone(tree)!;
    return null;
  }
  renderToStaticMarkup(<CaptureApp />);
  const a = {
    session: "W1", document: "A", incarnation: 1, revision: 10, exchangeSeq: 10, dirty: false,
    layers: [{ id: "original", mode: "normal", kind: "layer", children: [] }],
  } as unknown as DocumentSnapshot;
  const b = { ...a, document: "B", incarnation: 2 };
  const [tabs, active, latest] = harness.refs as [
    { current: TestTab[] }, { current: string }, { current: Map<string, DocumentSnapshot> },
  ];
  tabs.current = [a, b].map((snapshot) => ({ snapshot, selectedIds: [], recoveryKey: snapshot.document }));
  const refs = harness.refs.map((r) => r.current);
  const state = refs.find((s) => s && typeof s === "object" && "doc" in s && "activeTarget" in s
  ) as { doc: DocumentSnapshot; activeLayer: DocumentSnapshot["layers"][number] };
  const select = (doc: DocumentSnapshot) => {
    active.current = doc.document;
    state.doc = doc;
    state.activeLayer = doc.layers[0];
  };
  select(a);
  let speech!: Speech;
  class Speech {
    onresult!: (event: object) => Promise<void>;
    start() { speech = this; }
  }
  vi.stubGlobal("window", { SpeechRecognition: Speech, __TAURI_INTERNALS__: {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  const results: object[] = [];
  const say = (transcript: string) => {
    results.push({ isFinal: true, 0: { transcript } });
    return speech.onresult({ resultIndex: results.length - 1, results });
  };
  return { script, start, say, select, tabs, latest, a, b,
    queue: refs.find((r) => r instanceof BlendPreviewQueue)!,
    checkpoints: refs.find((r) => r instanceof SessionCheckpoints)! };
}

it.each(["open", "closed", "restarted"])("binds queued final speech to A when A is %s", async (condition) => {
  const { start, say, select, tabs, a, b } = liveApp();
  let finish!: () => void;
  const delayed = new Promise<void>((resolve) => { finish = resolve; });
  harness.invoke.mockImplementation(async () => {
    await delayed;
    return { ok: true, data: { snapshot: { ...a, revision: 11 } } };
  });
  start();
  const first = say("undo");
  await vi.waitFor(() => expect(harness.invoke).toHaveBeenCalledOnce());
  const second = say("undo 3 steps");
  const third = say("flatten");
  select(b);
  if (condition === "closed") tabs.current.shift();
  if (condition === "restarted") tabs.current[0].snapshot = { ...a, session: "W2", exchangeSeq: 20 };
  finish();
  await Promise.all([first, second, third]);
  expect(harness.invoke.mock.calls.map(([, args]) => [args.command, args.document, args.expectedSession]))
    .toEqual(condition === "open" ? [
      ["history.undo", "A", "W1"], ["history.jump", "A", "W1"], ["image.flatten", "A", "W1"],
    ] : [["history.undo", "A", "W1"]]);
});

it("protects A immediately when its oversized response arrives after switching to B", async () => {
  const { script, tabs, checkpoints, a, b, select } = liveApp();
  const key = checkpointKey(a);
  const tab = tabs.current[0];
  const remove = vi.fn();
  let finish!: (entry: RecoveryEntry) => void;
  void checkpoints.publish({ ...tab, snapshot: { ...a, dirty: true } },
    () => new Promise<RecoveryEntry>((resolve) => { finish = resolve; }));
  checkpoints.reconcileClean(tab, a, vi.fn(), (clean) => checkpoints.discard(clean, remove));
  harness.invoke.mockImplementationOnce(async (_, args) => {
    expect(args.document).toBe("A");
    select(b);
    return { ok: false, uncertainOutcome: true, error: { code: "FRAME_TOO_LARGE", message: "too large" } };
  });
  expect((await script("flatten")).ok).toBe(false);
  finish({ docKey: "A", revision: 10 } as RecoveryEntry);
  await checkpoints.pending.get(key);
  expect(tabs.current.map((t) => !!t.uncertainDirty)).toEqual([true, false]);
  expect(remove).not.toHaveBeenCalled();
  expect(checkpoints.written.has(key)).toBe(true);
});

it("ignores stale agent uncertainty for reused document IDs", () => {
  const { tabs, a, select, b } = liveApp();
  harness.subscribe!();
  select(b);
  const notify = harness.events.get("agent-doc-uncertain")!;
  notify({ payload: { ...a, session: "W0" } });
  notify({ payload: { ...a, incarnation: 2 } });
  expect(tabs.current.some((t) => t.uncertainDirty)).toBe(false);
  notify({ payload: a });
  expect(tabs.current.map((t) => !!t.uncertainDirty)).toEqual([true, false]);
});

it("accepts newer hover metadata and keeps a newer hover across a delayed batch restoration", async () => {
  const { script, tabs, latest, queue, checkpoints, a, b, select } = liveApp();
  harness.subscribe!();
  const preview = { ...a, dirty: true, revision: 12, exchangeSeq: 21,
    history: { undoDepth: 1 }, warnings: ["edited"], layers: [{ ...a.layers[0], name: "Edited", mode: "multiply" }] };
  queue.hover(a, a.layers[0], "multiply");
  // Draining B's queue also delivers A's still-pending hover.
  select(b);
  harness.invoke.mockImplementation(async (_, args) => ({
    ok: true, data: { snapshot: args.document === "A" ? preview : b, dirtyRegions: [] },
  }));
  expect((await script("undo")).ok).toBe(true);
  const expected = { ...preview, layers: [{ ...preview.layers[0], mode: "normal" }] };
  expect(tabs.current[0].snapshot).toEqual(expected);
  expect(latest.current.get("A")).toEqual(expected);
  expect(checkpoints.shouldPublish(tabs.current[0])).toBe(true);
  const update = harness.events.get("agent-doc-updated")!;
  update({ payload: { snapshot: { ...a, revision: 11, exchangeSeq: 20 } } });
  expect(tabs.current[0].snapshot).toEqual(expected);
  update({ payload: { snapshot: { ...preview, exchangeSeq: 22 }, restoredPreview: true,
    restoredPreviewAt: { revision: 11, exchangeSeq: 20 } } });
  expect(queue.isHovering(a)).toBe(true);
  expect(tabs.current[0].snapshot.layers[0].mode).toBe("normal");
  expect(queue.takeForCommit(a)?.mode).toBe("normal");
});

it("drains the CLI Copilot hover before local auto-enhance", async () => {
  const { script, queue, a } = liveApp();
  queue.hover(a, a.layers[0], "multiply");
  await queue.drain(async () => {});
  harness.invoke.mockResolvedValueOnce({ ok: true, data: { snapshot: a } })
    .mockResolvedValueOnce({ envelope: { ok: true, data: { snapshot: a } } });
  expect((await script("auto-enhance")).ok).toBe(true);
  expect(harness.invoke.mock.calls.map(([name, args]) => [name, args.command ?? args.action]))
    .toEqual([["doc_command", "layer.setMode"], ["local_vision_action", "auto-enhance"]]);
  expect(harness.invoke.mock.calls[0][1].arguments).toEqual({ restorePreview: true });
});

it.each([12, undefined])("keeps the checkpoint when save 11 arrives after uncertainty %s", async (exchangeSeq) => {
  const { tabs, checkpoints, a } = liveApp();
  harness.subscribe!();
  const key = checkpointKey(a);
  const saved = { ...a, path: "/projects/a.xcf", name: "a.xcf", exchangeSeq: 11 };
  tabs.current[0].snapshot = { ...saved, dirty: true, exchangeSeq: 10 };
  checkpoints.written.set(key, { docKey: "A", revision: 10 } as RecoveryEntry);
  let finish!: () => void;
  harness.invoke.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => { finish = resolve; });
    return { ok: true, data: { savedRevision: 10, snapshot: saved, destPath: saved.path } };
  });
  const delayed = harness.save!("A");
  await vi.waitFor(() => expect(finish).toBeDefined());
  harness.events.get("agent-doc-uncertain")!({ payload: { ...a, exchangeSeq } });
  finish();
  expect((await delayed).ok).toBe(false);
  expect(needsSave(tabs.current[0])).toBe(true);
  expect(checkpoints.written.has(key)).toBe(true);
  expect(harness.invoke.mock.calls.some(([cmd]) => cmd === "recovery_discard")).toBe(false);

  harness.invoke.mockResolvedValueOnce({ ok: true, data: {
    savedRevision: 10, snapshot: { ...saved, exchangeSeq: 13 }, destPath: saved.path,
  } }).mockResolvedValueOnce("deleted");
  expect((await harness.save!("A")).ok).toBe(true);
  expect(needsSave(tabs.current[0])).toBe(false);
  expect(checkpoints.written.has(key)).toBe(false);
  expect(harness.invoke.mock.calls.filter(([cmd]) => cmd === "recovery_discard")).toHaveLength(1);
});

it.each([true, false])("protects an agent tab without a React flush (open first %s)", (openFirst) => {
  const { tabs, a } = liveApp();
  harness.subscribe!();
  const snap = { ...a, document: "C", incarnation: 3 };
  const open = () => harness.events.get("agent-doc-opened")!({ payload: { snapshot: snap } });
  if (openFirst) open();
  harness.events.get("agent-doc-uncertain")!({ payload: { ...snap, exchangeSeq: 11 } });
  if (!openFirst) open();
  expect(tabs.current[2].uncertainDirty).toBe(true);
  expect(needsSave(tabs.current[2])).toBe(true);
  expect(needsSave(tabs.current[0])).toBe(false);
});

it("ignores oversized host requests and never guesses a target for session commands", () => {
  const { tabs, a } = liveApp();
  const error = { code: "FRAME_TOO_LARGE", message: "request rejected" };
  harness.failure!("layer.rename", { ok: false, error, requestDocument: a });
  harness.failure!("document.open", { ok: false, error, uncertainOutcome: false });
  harness.failure!("document.open", { ok: false, error, uncertainOutcome: true });
  expect(tabs.current.some(needsSave)).toBe(false);
});

it.each([
  [false, 22, "screen"], [true, 22, "screen"], [true, 20, "normal"], [true, 23, "screen"],
] as const)("orders agent-first %s exchange %i against hover 21", async (agentFirst, seq, mode) => {
  const { script, tabs, latest, queue, a, b, select } = liveApp();
  harness.subscribe!();
  queue.hover(a, a.layers[0], "multiply");
  select(b);
  let finish!: () => void;
  harness.invoke.mockImplementation(async (_, args) => {
    if (args.document === "B") return { ok: true, data: { snapshot: b } };
    await new Promise<void>((resolve) => { finish = resolve; });
    return { ok: true, data: { snapshot: { ...a, revision: 11, exchangeSeq: 21,
      layers: [{ ...a.layers[0], mode: "multiply" }] } } };
  });
  const drain = script("undo");
  await vi.waitFor(() => expect(finish).toBeDefined());
  const update = harness.events.get("agent-doc-updated")!;
  const event = () => {
    const restored = { ...a, revision: seq === 20 ? 10 : 12, exchangeSeq: Math.min(seq, 22),
      layers: [{ ...a.layers[0], mode: seq === 20 ? "normal" : "screen" }] };
    update({ payload: { snapshot: restored, restoredPreview: true } });
    if (seq === 23) update({ payload: { snapshot: { ...restored, exchangeSeq: 23, warnings: ["new"] } } });
  };
  if (agentFirst) event();
  finish();
  await drain;
  if (!agentFirst) event();
  expect(queue.isHovering(a)).toBe(seq === 20);
  expect(tabs.current[0].snapshot.layers[0].mode).toBe(mode);
  expect(latest.current.get("A")).toEqual(tabs.current[0].snapshot);
  expect(latest.current.get("A")?.exchangeSeq).toBe(Math.max(seq, 21));
  if (seq === 23) expect(latest.current.get("A")?.warnings).toEqual(["new"]);
});

it.each(["agent", "protocol"])("clears a restored hover on %s uncertainty without a refresh", async (source) => {
  const { tabs, queue, a } = liveApp();
  harness.subscribe!();
  queue.hover(a, a.layers[0], "multiply");
  await queue.drain(async () => ({ revision: 11, exchangeSeq: 21 }));
  const details = { ...a, revision: 12, exchangeSeq: 22, restoredPreview: true,
    restoredPreviewAt: { revision: 12, exchangeSeq: 22 } };
  harness.invoke.mockResolvedValue({ ok: false });
  if (source === "agent") harness.events.get("agent-doc-uncertain")!({ payload: details });
  else harness.failure!("layer.create", { ok: false, uncertainOutcome: true, requestDocument: a,
    exchangeSeq: 22, error: { code: "FRAME_TOO_LARGE", message: "oversized", details } });
  expect(queue.has(a)).toBe(false);
  expect(needsSave(tabs.current[0])).toBe(true);
});

it("rejects a delayed save after the worker reuses the same document and incarnation", async () => {
  const { tabs, checkpoints, a } = liveApp();
  const saved = { ...a, path: "/projects/a.xcf", name: "a.xcf", exchangeSeq: 11 };
  tabs.current[0].snapshot = { ...saved, exchangeSeq: 10 };
  const replacement = { ...a, session: "W2", exchangeSeq: 12 };
  const key = checkpointKey(replacement);
  checkpoints.written.set(key, { docKey: "A", revision: 10 } as RecoveryEntry);
  harness.invoke.mockImplementationOnce(async () => {
    tabs.current[0].snapshot = replacement;
    harness.subscribe!();
    harness.events.get("agent-doc-uncertain")!({ payload: { ...replacement, exchangeSeq: 13 } });
    return { ok: true, data: { savedRevision: 10, snapshot: saved, destPath: saved.path } };
  });
  expect((await harness.save!("A")).ok).toBe(false);
  expect(tabs.current[0].snapshot).toBe(replacement);
  expect(needsSave(tabs.current[0])).toBe(true);
  expect(checkpoints.written.has(key)).toBe(true);
});

it("preserves a checkpoint when uncertainty arrives while save cleanup is queued", async () => {
  const { tabs, checkpoints, a } = liveApp();
  const tab = tabs.current[0];
  const key = checkpointKey(a);
  const remove = vi.fn();
  let finish!: (entry: RecoveryEntry) => void;
  void checkpoints.publish({ ...tab, snapshot: { ...a, dirty: true } },
    () => new Promise<RecoveryEntry>((resolve) => { finish = resolve; }));
  expect(checkpoints.acceptSave(a, checkpoints.beginSave(), a)).toBe(true);
  const cleanup = checkpoints.discard(tab, remove, "saved");
  checkpoints.markUncertain(a, 11);
  finish({ docKey: "A", revision: 10 } as RecoveryEntry);
  expect(await cleanup).toEqual({ retired: false, cleared: false });
  expect(remove).not.toHaveBeenCalled();
  expect(checkpoints.written.has(key)).toBe(true);
});

function clickDialog(render: () => ReactNode, label: string) {
  let click: (() => void) | undefined;
  const find = (node: ReactNode) => {
    if (Array.isArray(node)) return node.forEach(find);
    if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(node)) return;
    const children = node.props.children;
    if (node.type === "button" && [children].flat().some((s) => typeof s === "string" && s.includes(label))) {
      click = node.props.onClick;
    }
    find(children);
  };
  function Capture() { find(render()); return null; }
  renderToStaticMarkup(<Capture />);
  expect(click).toBeDefined();
  harness.mount?.();
  click!();
}

it.each(["mcp", "local-vision"])("rejects a delayed %s chain step on a reused document", async (kind) => {
  const { a } = liveApp();
  const doc = { ...a, document: "doc-1" };
  const step = { kind: "mcp", label: "Model", prompt: "", serverId: "s", toolName: "generate" };
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify([{
    id: "chain", name: "Test", inputSource: "full-canvas", outputMode: "new-layer",
    steps: [{ ...step, id: "1", imageParamKey: "image" }, { ...step, id: "2", kind, imageParamKey: "image", localAction: "lift-subject" }],
  }]) });
  const servers = [{ id: "s", name: "Studio", enabled: true, cachedTools: [
    { name: "generate", inputSchema: { type: "object", properties: {} } },
  ] }] as unknown as McpServerConfig[];
  const exports = vi.fn();
  let session = "W1";
  harness.invoke.mockImplementation(async (name, args) => {
    const expected = name === "mcp_run_tool" ? args.workerSession : args.expectedSession;
    if (expected && expected !== session) throw new Error("STALE_SESSION");
    if (session === "W2") exports();
    session = "W2";
    return { state: "completed", assets: [], textOutput: "done" };
  });
  clickDialog(() => McpWorkflowChainsTab({
    doc, workerSession: "W1", activeLayer: doc.layers[0], servers, onApplySnapshot: vi.fn(),
    onProtocolFailure: vi.fn(), onInsertAssetAsLayer: vi.fn(), onOpenAssetAsDocument: vi.fn(),
    onSwitchToConnect: vi.fn(),
  }) as ReactNode, "Run Chain");
  await vi.waitFor(() => expect(harness.invoke).toHaveBeenCalledTimes(2));
  const [[, first], [name, second]] = harness.invoke.mock.calls;
  expect(first.workerSession).toBe("W1");
  expect(second).toMatchObject({ document: "doc-1", incarnation: 1 });
  if (kind === "mcp") {
    expect(name).toBe("mcp_run_tool");
    expect(second).toMatchObject({ workerSession: "W1", bindings: { image: { source: "full-canvas" } } });
  } else {
    expect(name).toBe("local_vision_action");
    expect(second).toMatchObject({ expectedSession: "W1", action: "lift-subject" });
  }
  await expect(harness.invoke.mock.results[1].value).rejects.toThrow("STALE_SESSION");
  expect(exports).not.toHaveBeenCalled();
  await expect(runMcpTool({ ...first, workerSession: "" })).rejects.toThrow("STALE_SESSION");
  expect(harness.invoke).toHaveBeenCalledTimes(2);
});

it.each(["STALE_SESSION", "FRAME_TOO_LARGE"])("protects the originating node graph tab on %s", async (code) => {
  const { tabs, a, b, select } = liveApp();
  const failure = vi.fn(harness.failure!);
  harness.invoke.mockImplementation(async (name, args) => {
    if (name === "local_vision_action") {
      select(b);
      if (code === "STALE_SESSION") tabs.current[0].snapshot = { ...a, session: "W2" };
      return { envelope: { ok: true } };
    }
    if (args.command === "document.snapshot") return { ok: false };
    if (code === "STALE_SESSION" && args.expectedSession === "W1") return { ok: false, error: { code } };
    if (args.command === "filter.previewBegin") return { ok: true, data: { previewId: "p" } };
    return { ok: false, uncertainOutcome: true, exchangeSeq: 11, error: { code } };
  });
  clickDialog(() => NodeGraphDialog({
    open: true, documentId: a.document, workerSession: "W1", incarnation: 1, layer: a.layers[0],
    onSnapshotUpdated: vi.fn(), onClose: vi.fn(), onProtocolFailure: failure,
  }) as ReactNode, "Run Graph Pipeline");
  await vi.waitFor(() => expect(failure).toHaveBeenCalled());
  expect(harness.invoke.mock.calls.every(([, args]) => args.expectedSession === "W1")).toBe(true);
  expect(failure.mock.calls[0][1]).toMatchObject({ requestDocument: { session: "W1", document: "A" }, error: { code } });
  if (code === "STALE_SESSION") {
    expect(harness.invoke.mock.calls.some(([, args]) => args.command === "filter.commitLive")).toBe(false);
  }
  expect(needsSave(tabs.current[0])).toBe(code === "FRAME_TOO_LARGE");
  expect(needsSave(tabs.current[1])).toBe(false);
});

it("publishes a successful semantic mask on A after dismissing Copilot and switching to B", async () => {
  const { a, b, select, tabs } = liveApp();
  const publish = vi.fn(harness.apply!);
  const edited = { ...a, dirty: true, revision: 11, exchangeSeq: 11 };
  let finish!: () => void;
  harness.invoke.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => { finish = resolve; });
    return { envelope: { ok: true, data: { snapshot: edited } }, box: [0, 0, 1, 1], grounded: {} };
  });
  harness.semantic = true;
  clickDialog(() => AiCopilotDialog({
    open: true, busy: false, workerSession: "W1", documentId: "A", incarnation: 1,
    activeLayerId: a.layers[0].id, onClose: vi.fn(), onRunPlan: vi.fn(), onSnapshotUpdated: publish,
  }) as ReactNode, "Locate & Mask Object");
  harness.dismiss!();
  select(b);
  finish();
  await vi.waitFor(() => expect(publish).toHaveBeenCalledWith(edited));
  expect(tabs.current[0].snapshot.dirty).toBe(true);
  expect(needsSave(tabs.current[1])).toBe(false);
});

it("protects Color Wheels and saves an oversized edit using only verified bounded state", async () => {
  harness.seed = { document: "A", incarnation: 1, session: "W1", revision: 10,
    layers: [{ id: "original", name: "Layer", kind: "layer", children: [] }],
    history: {}, precision: "u8-non-linear", warnings: [], width: 1, height: 1, name: "A" } as unknown as DocumentSnapshot;
  const { a, tabs } = liveApp();
  const state = { session: "W1", document: "A", incarnation: 1, path: "/tmp/a.xcf",
    name: "a.xcf", width: 1, height: 1, dirty: true, revision: 11 };
  const error = { code: "FRAME_TOO_LARGE", message: "oversized" };
  harness.invoke.mockResolvedValueOnce({ ok: false, uncertainOutcome: true, exchangeSeq: 11, requestDocument: a, error })
    .mockResolvedValueOnce({ ok: false, error })
    .mockResolvedValueOnce({ ok: true, session: "W1", exchangeSeq: 13, data: state });
  await expect(harness.commit!(new Uint8Array(4), 1, 1, false)).rejects.toThrow("oversized");
  await vi.waitFor(() => expect(tabs.current[0].snapshot.exchangeSeq).toBe(13));
  expect(tabs.current[0].snapshot.layers).toEqual(a.layers);
  expect(tabs.current[0].uncertainDirty).toBe(true);
  expect(needsSave(tabs.current[0])).toBe(true);
  harness.invoke.mockResolvedValueOnce({ ok: false, error: { code: "STALE_REVISION" } })
    .mockResolvedValueOnce({ ok: true, session: "W1", exchangeSeq: 15, data: { ...state, revision: 12 } })
    .mockResolvedValueOnce({ ok: true, session: "W1", exchangeSeq: 16, data: {
      savedRevision: 12, destPath: state.path, state: { ...state, revision: 12, dirty: false },
    } });
  expect((await harness.save!("A")).ok).toBe(true);
  expect(harness.invoke.mock.calls.slice(1).map(([, args]) => args.command)).toEqual([
    "document.snapshot", "document.state", "document.save", "document.state", "document.save",
  ]);
  expect(harness.invoke.mock.calls.at(-1)![1]).toMatchObject({
    expectedSession: "W1", arguments: { expectedRevision: 12, compact: true },
  });
  expect(needsSave(tabs.current[0])).toBe(false);
  expect(tabs.current[0].snapshot.layers).toEqual(a.layers);
});

it("retains recovery ownership through publication, guarded save cleanup and restart", async () => {
  const { tabs, checkpoints, a } = liveApp();
  harness.subscribe!();
  const tab = tabs.current[0];
  const saved = { ...a, path: "/projects/a.xcf", name: "a.xcf", exchangeSeq: 11 };
  tab.snapshot = { ...saved, dirty: true, exchangeSeq: 10 };
  const key = checkpointKey(a);
  let finish!: (entry: RecoveryEntry) => void;
  const pending = checkpoints.publish(tab, () => new Promise<RecoveryEntry>((resolve) => { finish = resolve; }));
  harness.invoke.mockResolvedValueOnce({ ok: true, data: { snapshot: saved, savedRevision: 10, destPath: saved.path } });
  const saving = harness.save!("A");
  await vi.waitFor(() => expect(checkpoints.pending.get(key)).not.toBe(pending));
  harness.events.get("agent-doc-uncertain")!({ payload: { ...a, exchangeSeq: 12 } });
  finish({ docKey: tab.recoveryKey, revision: 10, checkpointPath: "/recovery/a.xcf" } as RecoveryEntry);
  expect((await saving).ok).toBe(false);
  const current = tabs.current[0];
  expect(current.recoveryKey).toBe("A");
  const entry = checkpoints.written.get(key)!;
  const byKey = new Map([[entry.docKey, entry]]);
  expect(restartSource({ ...current.snapshot, uncertainDirty: current.uncertainDirty, reopenPath: saved.path,
    checkpointRevision: entry.revision }, byKey.get(current.recoveryKey)).path).toBe(entry.checkpointPath);
});

it("unmasks the latest rename when exchange 23 arrives before hover 21 and restoration 22", async () => {
  const { script, tabs, latest, queue, a, b, select } = liveApp();
  harness.subscribe!();
  queue.hover(a, a.layers[0], "multiply");
  select(b);
  let finish!: () => void;
  harness.invoke.mockImplementation(async (_, args) => {
    if (args.document === "B") return { ok: true, data: { snapshot: b } };
    await new Promise<void>((resolve) => { finish = resolve; });
    return { ok: true, data: { snapshot: { ...a, revision: 11, exchangeSeq: 21,
      layers: [{ ...a.layers[0], mode: "multiply" }] } } };
  });
  const draining = script("undo");
  await vi.waitFor(() => expect(finish).toBeDefined());
  const update = harness.events.get("agent-doc-updated")!;
  const restored = { ...a, revision: 12, exchangeSeq: 22, layers: [{ ...a.layers[0], mode: "screen" }] };
  const renamed = { ...restored, revision: 13, exchangeSeq: 23, layers: [{ ...restored.layers[0], name: "Renamed" }] };
  update({ payload: { snapshot: renamed } });
  finish();
  await draining;
  update({ payload: { snapshot: restored, restoredPreview: true } });
  expect(queue.has(a)).toBe(false);
  expect(tabs.current[0].snapshot).toEqual(renamed);
  expect(latest.current.get("A")).toEqual(renamed);
});

it("returns the exact parent revision committed by a Smart Object save", async () => {
  const { a, b, tabs } = liveApp();
  const binding = { key: checkpointKey(a), id: "shared", version: "v1", name: "Contents" };
  const parent = { ...a, layers: [{ ...a.layers[0], smartObject: { id: binding.id, version: binding.version } }] };
  Object.assign(tabs.current[0], { snapshot: parent });
  Object.assign(tabs.current[1], { snapshot: { ...b, dirty: true }, smartParent: binding });
  const updated = { ...parent, dirty: true, revision: 11, exchangeSeq: 11 };
  harness.invoke.mockImplementation(async (_, args) => {
    if (args.command === "smart.apply") {
      return { ok: true, session: a.session, data: { snapshot: updated, instances: 1, version: "v2" } };
    }
    if (args.command === "document.state") {
      return { ok: true, session: b.session, exchangeSeq: 12, data: b };
    }
  });
  const result = await harness.handlers.get("smart.apply")!(b.document);
  expect(result).toMatchObject({
    ok: true, revision: b.revision,
    parentUpdate: { key: checkpointKey(a), baseRevision: a.revision, revision: updated.revision },
  });
  expect(tabs.current[0].snapshot).toMatchObject({ dirty: true, revision: 11 });
  expect(tabs.current[1].snapshot.dirty).toBe(false);
});

it("resynchronizes a stale uncertain checkpoint without discarding layers or uncertainty", async () => {
  const { a, tabs, checkpoints } = liveApp();
  const key = checkpointKey(a);
  checkpoints.markUncertain(a, 11);
  const tab = checkpoints.protect(tabs.current[0]);
  const state = { document: "A", session: "W1", incarnation: 1, revision: 12, dirty: true,
    width: 99, height: 88, name: "Subject", path: "/projects/a.xcf" };
  harness.invoke.mockRejectedValueOnce("STALE_REVISION: changed")
    .mockResolvedValueOnce({ ok: true, session: "W1", exchangeSeq: 13, data: state })
    .mockResolvedValueOnce({ docKey: "A", revision: 12 });
  harness.checkpoint!(tab);
  await checkpoints.pending.get(key);
  expect(harness.invoke.mock.calls[1][1]).toMatchObject({ command: "document.state", expectedSession: "W1" });
  expect(harness.invoke.mock.calls[2][1]).toMatchObject({
    docKey: "A", expectedSession: "W1", revision: 12, width: 99, height: 88,
  });
  expect(checkpoints.written.get(key)?.revision).toBe(12);
  expect(harness.invoke.mock.calls.some(([cmd]) => cmd === "recovery_list")).toBe(false);
  expect(tabs.current[0].snapshot.layers).toEqual(a.layers);
  expect(tabs.current[0].uncertainDirty).toBe(true);
});

function clipboardApp(write: boolean, read: string | null) {
  harness.seed = { document: "A", incarnation: 1, session: "W1", revision: 10,
    layers: [{ id: "original", name: "Layer", kind: "layer", children: [], hasMask: harness.maskTarget }],
    history: {}, precision: "u8-non-linear", warnings: [], width: 320, height: 270, name: "A" } as unknown as DocumentSnapshot;
  liveApp().select(harness.seed);
  const pastes: Record<string, unknown>[] = [];
  harness.invoke.mockImplementation(async (cmd, args) => {
    if (cmd === "clipboard_temp_png_path") return "/clip.png";
    if (cmd === "clipboard_write_png") {
      if (!write) throw new Error("Unavailable");
      return true;
    }
    if (cmd === "clipboard_read_png") return read;
    if (cmd === "clipboard_image_size") return null;
    if (cmd === "clipboard_release_png") return;
    if (args.command === "edit.copyToPng") {
      return { ok: true, data: { path: "/clip.png", x: 240, y: 120, width: 32, height: 27 } };
    }
    if (args.command === "layer.pastePng") pastes.push(args.arguments);
    return { ok: true, data: { snapshot: harness.seed } };
  });
  return { copy: harness.handlers.get("copyPixels")!, paste: harness.handlers.get("pastePixels")!,
    readSize: harness.handlers.get("clipboardSize")!, pastes };
}

it("routes cut and clear to the selected mask, and keeps Copy Merged on the composite", async () => {
  harness.maskTarget = true;
  const { copy } = clipboardApp(true, null);
  await copy(false, true);
  await harness.handlers.get("clearPixels")!();
  await harness.handlers.get("viaCopy")!(true);
  await copy(true, false);
  const edits = harness.invoke.mock.calls.filter(([cmd]) => cmd === "doc_command").map(([, req]) => req);
  expect(edits).toMatchObject([
    { command: "edit.copyToPng", baseRevision: 10, arguments: { layerId: "original", component: "mask", cut: true } },
    { command: "select.clearPixels", arguments: { layerId: "original", component: "mask" } },
    { command: "edit.copyToPng", arguments: { merged: true, cut: false } },
  ]);
  expect(edits[2].arguments).not.toHaveProperty("component");
});

it("routes native Copy through the image clipboard and keeps text fields on native text editing", async () => {
  const { readSize } = clipboardApp(true, null);
  const editor = { activeElement: { tagName: "CANVAS" }, querySelector: () => null };
  vi.stubGlobal("document", editor);
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  harness.menu!();
  const action = harness.events.get("menu-action")!;
  action({ payload: "edit.copy" });
  await readSize(); // Wait for the clipboard queue.
  expect(harness.invoke).toHaveBeenCalledWith("doc_command", expect.objectContaining({
    command: "edit.copyToPng", arguments: expect.objectContaining({ layerId: "original", merged: false, cut: false }),
  }));
  expect(harness.invoke).toHaveBeenCalledWith("clipboard_write_png", { path: "/clip.png" });
  harness.invoke.mockClear();
  editor.activeElement = { tagName: "TEXTAREA" };
  action({ payload: "edit.copy" });
  expect(harness.invoke).toHaveBeenCalledExactlyOnceWith("clipboard_text_action", { cut: false });
});

it("routes Paste Special from the Mac menu and sends the right coordinates or mask", async () => {
  const { copy, readSize, pastes } = clipboardApp(true, "/clip.png");
  harness.seed!.selection = { x: 2, y: 3, width: 16, height: 16, empty: false };
  vi.stubGlobal("document", { activeElement: { tagName: "CANVAS" }, querySelector: () => null });
  vi.stubGlobal("navigator", { platform: "MacIntel" });
  harness.menu!();
  const action = harness.events.get("menu-action")!;
  await copy(false, false);
  action({ payload: "edit.pasteInPlace" });
  await readSize();
  expect(pastes[0]).toMatchObject({ x: 240, y: 120 });
  const paste = harness.handlers.get("pastePixels")!;
  await paste("inside");
  await paste("outside");
  expect(pastes.slice(1).map(({ maskMode, x, y }) => [maskMode, x, y])).toEqual([
    ["inside", undefined, undefined], ["outside", undefined, undefined],
  ]);
});

it("forwards the chosen PNG-8 settings to the worker with the current document identity", async () => {
  clipboardApp(true, null);
  harness.invoke.mockResolvedValue({ ok: true, data: { format: "png8", bytes: 42, destPath: "/out.png" } });
  const web = { maxColors: 14, dither: "fs", transparent: true, palette: "adaptive", ditherAlpha: false, matteHex: "#ffffff" };
  await harness.handlers.get("export")!({ format: "png8", bitDepth: 8, web });
  expect(harness.invoke).toHaveBeenCalledWith("doc_command", expect.objectContaining({
    command: "document.exportImage", document: "A", expectedSession: "W1", arguments: expect.objectContaining({ format: "png8", ...web }),
  }));
});

it("checks the current system clipboard size after a successful copy", async () => {
  const { copy, readSize } = clipboardApp(true, null);
  await copy(false, false);
  harness.invoke.mockResolvedValueOnce({ width: 901, height: 503 });
  expect(await readSize()).toEqual({ width: 901, height: 503 });
  expect(harness.invoke).toHaveBeenLastCalledWith("clipboard_image_size");
});

it("sizes a new document from a pending cut when the clipboard write fails, without consuming it", async () => {
  const { copy, paste, readSize, pastes } = clipboardApp(false, "/old.png");
  const cut = copy(false, true);
  expect(await readSize()).toEqual({ width: 32, height: 27 });
  await cut;
  expect(harness.invoke).not.toHaveBeenCalledWith("clipboard_image_size");
  await paste();
  expect(pastes[0].path).toBe("/clip.png");
});

it("centers unrelated clipboard pixels even immediately after a copy and releases the read file", async () => {
  const { copy, paste, pastes } = clipboardApp(true, "/outside.png");
  await copy(false, false);
  await paste();
  expect(harness.invoke).toHaveBeenCalledWith("doc_command", expect.objectContaining({
    command: "edit.copyToPng", arguments: expect.objectContaining({ preserveDepth: true }),
  }));
  expect(pastes).toEqual([{ path: "/outside.png", name: "Pasted Image" }]);
  expect(harness.invoke).toHaveBeenCalledWith("clipboard_release_png", { path: "/outside.png" });
});

it("restores matching clipboard pixels at the original position without a time limit", async () => {
  const { copy, paste, pastes } = clipboardApp(true, "/clip.png");
  await copy(false, false);
  await paste();
  expect(harness.invoke).toHaveBeenCalledWith("clipboard_read_png", { previousPath: "/clip.png" });
  expect(pastes).toEqual([{ path: "/clip.png", name: "Pasted Layer", x: 240, y: 120 }]);
  expect(harness.invoke).not.toHaveBeenCalledWith("clipboard_release_png", { path: "/clip.png" });
});

it("warns on failed writes and makes cut clipboard pixels available before an older OS image", async () => {
  const { copy, paste, pastes } = clipboardApp(false, "/old.png");
  await copy(false, true);
  expect(harness.banner).toHaveBeenCalledWith(expect.objectContaining({ severity: "warning" }));
  await paste();
  await paste();
  expect(pastes.map((p) => p.path)).toEqual(["/clip.png", "/old.png"]);
  expect(harness.invoke).toHaveBeenCalledWith("clipboard_release_png", { path: "/clip.png" });
});

it("does not revive old clipboard pixels when the system clipboard contains text", async () => {
  const { copy, paste, pastes } = clipboardApp(true, null);
  await copy(false, false);
  await paste();
  expect(pastes).toEqual([]);
});

it("queues a quick paste of clipboard pixels until the cut and its system write have finished", async () => {
  const { copy, paste } = clipboardApp(true, "/clip.png");
  let finish!: (ok: boolean) => void;
  const written = new Promise<boolean>((resolve) => { finish = resolve; });
  const cutSnapshot = { ...harness.seed, revision: 11, exchangeSeq: 11, dirty: true };
  harness.invoke.mockResolvedValueOnce("/clip.png")
    .mockResolvedValueOnce({ ok: true, data: { snapshot: cutSnapshot, path: "/clip.png",
      x: 4, y: 5, width: 6, height: 7 } })
    .mockReturnValueOnce(written);
  const cutting = copy(false, true);
  const pasting = paste();
  await vi.waitFor(() => expect(harness.invoke).toHaveBeenCalledTimes(3));
  expect(harness.invoke.mock.calls[2][0]).toBe("clipboard_write_png");
  finish(true);
  await Promise.all([cutting, pasting]);
  expect(harness.invoke).toHaveBeenCalledWith("doc_command", expect.objectContaining({
    command: "layer.pastePng", baseRevision: 11,
    arguments: expect.objectContaining({ x: 4, y: 5 }),
  }));
});

it("changing a shape color leaves its local geometry out of the document-space patch", async () => {
  harness.seed = { document: "A", incarnation: 1, session: "W1", revision: 10,
    layers: [{ id: "rect", name: "Box", kind: "layer", children: [], offsetX: 100, offsetY: 79,
      shape: { kind: "rect", x: 3, y: 3, width: 80, height: 60, fillHex: "#ffff00" } }],
    history: {}, precision: "u8-non-linear", warnings: [], width: 320, height: 270, name: "A" } as unknown as DocumentSnapshot;
  liveApp().select(harness.seed);
  harness.invoke.mockResolvedValue({ ok: true, data: {} });
  await harness.handlers.get("shape.update")!("rect", { fillHex: "#ea0000" });
  expect(harness.invoke.mock.calls[0][1].arguments).toEqual({ layerId: "rect", fillHex: "#ea0000" });
});

it("forwards the original worker on preset LUT, filter visibility and image export", async () => {
  harness.seed = { document: "A", incarnation: 1, session: "W1", revision: 10,
    layers: [{ id: "original", name: "Layer", kind: "layer", children: [] }],
    history: {}, precision: "u8-non-linear", warnings: [], width: 1, height: 1, name: "A" } as unknown as DocumentSnapshot;
  const { select, a } = liveApp();
  select({ ...a, session: "W2" });
  harness.invoke.mockResolvedValue({ ok: true, data: { format: "png", bytes: 42 } });
  await harness.handlers.get("layer.applyLut")!({ preset: "kodak-portra", strength: 1, asNewLayer: true });
  await harness.handlers.get("filter.setVisible")!("original", "filter-1", false);
  await harness.handlers.get("export")!({ format: "png", bitDepth: 8 });
  expect(harness.invoke.mock.calls.map(([, args]) => [args.command, args.document, args.expectedSession])).toEqual([
    ["layer.applyLut", "A", "W1"], ["filter.setVisible", "A", "W1"], ["document.exportImage", "A", "W1"],
  ]);
});

it.each(["deleted", "absent", "replaced"])("reconciles %s while a recovered tab changes during deletion", async (status) => {
  const { tabs, checkpoints, a } = liveApp();
  const saved = { ...a, name: "a.xcf", path: "/projects/out.xcf", exchangeSeq: 11 };
  const key = checkpointKey(a);
  const original = { docKey: "A", generation: 4, revision: 10, checkpointPath: "/recovery/A.xcf" } as RecoveryEntry;
  const competing = { ...original, generation: 5, checkpointPath: "/recovery/A-5.xcf" };
  const disk = new Map([["A", competing]]);
  const tab = tabs.current[0];
  tab.snapshot = { ...saved, exchangeSeq: 10, dirty: true };
  tab.openedCheckpoint = original;
  tab.recoveredFromCheckpoint = true;
  checkpoints.written.set(key, original);
  let finish!: () => void;
  harness.invoke.mockImplementation(async (cmd, args) => {
    if (cmd === "doc_command") return { ok: true, data: { snapshot: saved, savedRevision: 10, destPath: saved.path } };
    if (cmd === "recovery_discard") {
      await new Promise<void>((resolve) => { finish = resolve; });
      return status;
    }
    if (cmd === "recovery_checkpoint") {
      const entry = { docKey: args.docKey, revision: args.revision, generation: (args.expectedPrevious?.generation ?? 0) + 1,
        checkpointPath: "/recovery/fresh.xcf" } as RecoveryEntry;
      disk.set(args.docKey, entry);
      return entry;
    }
    return [];
  });
  const saving = harness.save!("A");
  await vi.waitFor(() => expect(finish).toBeDefined());
  if (status !== "absent") harness.apply!({ ...saved, dirty: true, revision: 11, exchangeSeq: 12 });
  if (status === "absent") checkpoints.markUncertain(a, 12);
  finish();
  expect((await saving).ok).toBe(false);
  const current = tabs.current[0];
  expect(current.openedCheckpoint).toBeUndefined();
  expect(current.recoveredFromCheckpoint).toBe(false);
  expect(current.recoveryKey).not.toBe("A");
  expect(needsSave(current)).toBe(true);
  expect(status === "absent" ? current.uncertainDirty : current.snapshot.dirty).toBe(true);
  await checkpoints.pending.get(key);
  const checkpoint = harness.invoke.mock.calls.find(([cmd]) => cmd === "recovery_checkpoint")![1];
  expect(checkpoint.docKey).toBe(current.recoveryKey);
  expect(checkpoint.expectedPrevious).toBeUndefined();
  expect(checkpoints.written.get(key)?.docKey).toBe(current.recoveryKey);
  if (status === "replaced") {
    expect(ownedCheckpoint(competing, original)).toBeUndefined();
    expect(checkpoints.written.get(key)?.generation).toBe(1);
    harness.apply!({ ...saved, dirty: true, revision: 12, exchangeSeq: 13 });
    harness.checkpoint!(tabs.current[0]);
    await checkpoints.pending.get(key);
    expect(disk.get(current.recoveryKey!)).toMatchObject({ generation: 2, revision: 12 });
    expect(disk.get("A")).toBe(competing);
  }
});

it("keeps the revision guard on a confirmed Close All discard", async () => {
  const { tabs, a } = liveApp();
  harness.invoke.mockResolvedValueOnce({ ok: false, error: { code: "STALE_REVISION" } })
    .mockResolvedValueOnce({ ok: true, data: { snapshot: { ...a, revision: 11, dirty: true } } });
  const closed = await harness.handlers.get("settleDiscardedDocument")!("A", {
    origKey: "W1:A:1", forceDiscard: true, baseRevision: 10,
  });
  expect(closed).toBe(false);
  expect(harness.invoke).toHaveBeenCalledWith("doc_command", expect.objectContaining({
    command: "document.close", document: "A", baseRevision: 10,
  }));
  expect(harness.invoke).not.toHaveBeenCalledWith("settle_discarded_document", expect.anything());
  expect(tabs.current.some(t => t.snapshot.document === "A")).toBe(true);
});

it("does not close a replacement tab while a previous discard is settling", async () => {
  const { tabs, a } = liveApp();
  tabs.current[0].snapshot = { ...a, document: "doc-1" };
  let resume!: () => void;
  harness.invoke.mockResolvedValueOnce({ ok: true }).mockImplementationOnce(() =>
    new Promise<void>((resolve) => { resume = resolve; }));
  const close = harness.handlers.get("settleDiscardedDocument")!("doc-1", { forceDiscard: true });
  await vi.waitFor(() => expect(resume).toBeDefined());
  const reopened = { ...tabs.current[0], snapshot: { ...a, document: "doc-1", session: "W2" } };
  tabs.current = [reopened];
  resume();
  expect(await close).toBe(false);
  expect(tabs.current).toEqual([reopened]);
  expect(harness.invoke).toHaveBeenCalledTimes(2);
});

it.each(["confirm", "NO_ACTIVE_REQUEST", "OPERATION_CANCELLED", "restarted"])(
  "retires a prepared print only after an actual restart (%s)", async (outcome) => {
  harness.seed = { document: "A", incarnation: 1, session: "W1", revision: 10,
    layers: [{ id: "original", name: "Layer", kind: "layer", children: [] }],
    history: {}, precision: "u8-non-linear", warnings: [], width: 1, height: 1, name: "A" } as unknown as DocumentSnapshot;
  const { tabs } = liveApp();
  const original = tabs.current;
  if (outcome === "confirm") tabs.current[0].snapshot.dirty = true;
  const print = vi.fn();
  let finishLayout!: () => void;
  Object.assign(window, { print, setTimeout: (fn: () => void) => { finishLayout = fn; } });
  harness.invoke.mockResolvedValueOnce([1, 2, 3]);
  if (outcome === "restarted") harness.invoke.mockResolvedValueOnce({ pid: 2, session: "W2" });
  else if (outcome !== "confirm") harness.invoke.mockRejectedValueOnce(outcome);
  const pending = harness.handlers.get("Print failed:")!();
  await vi.waitFor(() => expect(finishLayout).toBeDefined());
  await harness.handlers.get("PENDING_UNCERTAINTY")!(false, true, 42);
  finishLayout();
  await pending;
  expect(print).toHaveBeenCalledTimes(outcome === "restarted" ? 0 : 1);
  if (outcome !== "restarted") expect(tabs.current).toBe(original);
  if (outcome === "confirm") expect(harness.invoke).toHaveBeenCalledTimes(1);
});

it.each(["CANCEL_FAILED", "CANCEL_FAILED: Could not terminate engine process 42"])(
  "shows a cancellation failure without reporting a restart failure (%s)", async (error) => {
    liveApp();
    harness.invoke.mockRejectedValueOnce(error);
    await harness.handlers.get("PENDING_UNCERTAINTY")!(false, true, 42);
    expect(harness.banner).toHaveBeenLastCalledWith({
      severity: "error", message: "Could not cancel the operation. It may still be running. Try again.",
    });
  });

it.each(["CANCEL_FAILED", "CANCEL_IN_PROGRESS"])(
  "keeps an ordinary command busy and retryable after %s", async (code) => {
    harness.seed = { document: "A", incarnation: 1, session: "W1", revision: 10,
      layers: [{ id: "original", name: "Layer", kind: "layer", children: [] }],
      history: {}, precision: "u8-non-linear", warnings: [], width: 1, height: 1, name: "A" } as unknown as DocumentSnapshot;
    liveApp();
    let finish!: () => void;
    harness.invoke.mockImplementationOnce(() => new Promise((_, reject) => {
      finish = () => reject(new Error("Print stopped"));
    }));
    const printing = harness.handlers.get("Print failed:")!();
    await vi.waitFor(() => expect(finish).toBeDefined());
    const busy = [...harness.stateWrites].find(([, value]) => value === true)![0];
    const restart = harness.handlers.get("PENDING_UNCERTAINTY")!;
    for (let attempt = 0; attempt < 2; attempt++) {
      harness.invoke.mockRejectedValueOnce(code);
      await restart(false, true, 42);
      expect(harness.stateWrites.get(busy)).toBe(true);
      expect(harness.invoke).toHaveBeenLastCalledWith("worker_restart", expect.objectContaining({ operationId: 42 }));
    }
    finish();
    await printing;
    expect(harness.stateWrites.get(busy)).toBe(false);
  });

it("keeps the original worker operation ID across cancellation confirmation", async () => {
  const { a } = liveApp();
  harness.invoke.mockRejectedValueOnce("PENDING_UNCERTAINTY: " + JSON.stringify({ session: a.session, pending: [] }));
  const restart = harness.handlers.get("PENDING_UNCERTAINTY")!;
  await restart(false, true, 312);
  harness.invoke.mockRejectedValueOnce("NO_ACTIVE_REQUEST");
  await restart(true);
  expect(harness.invoke).toHaveBeenLastCalledWith("worker_restart", {
    force: true, acknowledgedSession: "W1", cancelActiveOnly: true, operationId: 312,
  });
});

it("requires confirmation for native uncertainty before the UI learns of it", async () => {
  const { tabs, a } = liveApp();
  harness.invoke.mockRejectedValueOnce("PENDING_UNCERTAINTY: " + JSON.stringify({ session: a.session, pending: [a] }));
  const restart = harness.handlers.get("PENDING_UNCERTAINTY")!;
  await restart();
  expect(tabs.current[0].uncertainDirty).toBe(true);
  expect(harness.invoke).toHaveBeenCalledExactlyOnceWith("worker_restart", { force: false, acknowledgedSession: "W1" });
  harness.invoke.mockRejectedValueOnce("stop after dispatch");
  await restart(true);
  expect(harness.invoke).toHaveBeenLastCalledWith("worker_restart", { force: true, acknowledgedSession: "W1" });
});

it("rejects Assist candidates from a retired worker even with stale placement allowed", async () => {
  harness.seed = { document: "doc-1", incarnation: 1, session: "W2", revision: 10,
    layers: [{ id: "original", name: "Layer", kind: "layer", children: [] }],
    history: {}, precision: "u8-non-linear", warnings: [], width: 1, height: 1, name: "A" } as unknown as DocumentSnapshot;
  liveApp();
  const job = { documentId: "doc-1", incarnation: 1, workerSession: "W1" };
  expect(assistMatchesDocument(job, harness.seed)).toBe(false);
  await harness.handlers.get("assist.insertCandidate")!(job, "repair.png", true);
  expect(harness.invoke).not.toHaveBeenCalled();
});

it("settles the exact crashed worker tab on explicit discard", async () => {
  const { tabs, checkpoints, a, b, select } = liveApp();
  select(b);
  checkpoints.markUncertain(a, 12);
  tabs.current[0] = checkpoints.protect(tabs.current[0]);
  harness.invoke.mockResolvedValueOnce({ ok: false, error: { code: "ENGINE_EXITED" } });
  expect(await harness.handlers.get("settleDiscardedDocument")!("A", { forceDiscard: true })).toBe(true);
  expect(harness.invoke).toHaveBeenCalledWith("settle_discarded_document",
    { workerSession: "W1", document: "A", incarnation: 1 });
  expect(tabs.current.map((tab) => tab.snapshot.document)).toEqual(["B"]);
});

it("invalidates all tiles on a compact uncertain refresh with no restoration metadata", async () => {
  const { tabs, a } = liveApp();
  harness.subscribe!();
  const invalidateAll = vi.fn();
  const regions = harness.refs.findIndex(({ current }) => Array.isArray(current) && current.length === 5);
  harness.refs[regions - 2].current = { invalidateAll };
  const state = { ...a, revision: 11, dirty: true, width: 8, height: 8 };
  harness.invoke.mockResolvedValueOnce({ ok: false, error: { code: "FRAME_TOO_LARGE" } })
    .mockResolvedValueOnce({ ok: true, session: "W1", exchangeSeq: 13, data: state });
  const payload = { session: "W1", document: "A", incarnation: 1, exchangeSeq: 11 };
  harness.events.get("agent-doc-uncertain")!({ payload });
  await vi.waitFor(() => expect(tabs.current[0].snapshot.revision).toBe(11));
  expect(invalidateAll).toHaveBeenCalledWith(payload);
});

it.each(["art.png", "layers.psd", "portrait.heic"])("reopening %s focuses the edited import", async (name) => {
  const { tabs, b } = liveApp();
  const path = "/work/" + name;
  const edited = { ...b, name, path: "", imported: true, importedPath: path, dirty: true };
  tabs.current[1].snapshot = edited;
  harness.invoke.mockResolvedValue({});
  expect(await harness.handlers.get("document.importImage")!(path)).toBe(true);
  expect(harness.refs[1].current).toBe(b.document);
  expect(tabs.current).toHaveLength(2);
  expect(tabs.current[1].snapshot).toBe(edited);
  expect(harness.invoke.mock.calls.map(([name]) => name)).toEqual(["agent_set_active_doc"]);
});

it.each(["file.jp2", "icon.ICO", "render.tga", "image.unknown"])("routes %s through the external decoder when reopening", async (name) => {
  liveApp();
  const path = "/work/" + name;
  // Stop at decoder dispatch, before any staging files are created.
  harness.invoke.mockRejectedValueOnce(new Error("decoder stopped"));
  await harness.handlers.get("document.importImage")!(path);
  expect(harness.invoke.mock.calls[0]).toEqual(["import_external_image", { path }]);
});

it.each(["art.xcf", "art.XCF.gz", "art.xcfbz2", "art.xcfxz", "art.hdr", "art.png"])("keeps %s on the native open path", async (name) => {
  liveApp();
  harness.invoke.mockRejectedValueOnce(new Error("worker stopped"));
  await harness.handlers.get("document.importImage")!("/work/" + name);
  expect(harness.invoke.mock.calls[0][0]).not.toBe("import_external_image");
});

it("opens a compact recovery document with an empty layer tree and working history", async () => {
  const { tabs } = liveApp();
  const state = { document: "C", incarnation: 3, session: "W1", revision: 0, path: "/recovery/C.xcf",
    protectedOpen: true, canDisplayFaithfully: false, compatibilityIssueCount: 5, compatibilitySummaries: ["Missing font"],
    width: 25, height: 27, name: "C", dirty: false, history: { undoDepth: 2, redoDepth: 0 } };
  harness.invoke.mockResolvedValueOnce({ ok: true, session: "W1", exchangeSeq: 12, data: { compact: true, state } })
    .mockResolvedValue({});
  const entry = { docKey: "rec-C", displayName: "Restored", checkpointPath: state.path };
  expect(await harness.handlers.get("document.importImage")!(state.path, { recovery: { entry } })).toBe(true);
  expect(tabs.current.at(-1)).toMatchObject({ recoveredFromCheckpoint: true, openedCheckpoint: entry,
    snapshot: { ...state, compatibility: { protectedOpen: true, canDisplayFaithfully: false,
      compatibilityIssueCount: 5, issues: [{ summary: "Missing font" }] }, name: "Restored", dirty: true, oversizedSnapshot: true, exchangeSeq: 12, layers: [],
      history: { ...state.history, canUndo: true, canRedo: false } } });
});

it.each([false, true])("runs welcome-screen prompt chains and blocks canvas inputs (canvas %s)", async (canvas) => {
  liveApp();
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify([{
    id: "chain", name: "Test", inputSource: "full-canvas", outputMode: "new-document",
    steps: [{ kind: "mcp", label: "Model", id: "1", prompt: "forest", promptParamKey: "prompt",
      serverId: "s", toolName: "generate", imageParamKey: canvas ? "image" : "" }],
  }]) });
  const servers = [{ id: "s", name: "Studio", enabled: true, cachedTools: [
    { name: "generate", inputSchema: { type: "object", properties: {} } },
  ] }] as unknown as McpServerConfig[];
  harness.invoke.mockResolvedValue({ state: "completed", assets: [], textOutput: "done" });
  clickDialog(() => McpWorkflowChainsTab({
    doc: null, activeLayer: null, servers, onProtocolFailure: vi.fn(), onInsertAssetAsLayer: vi.fn(),
    onOpenAssetAsDocument: vi.fn(), onSwitchToConnect: vi.fn(),
  }) as ReactNode, "Run Chain");
  if (canvas) expect(harness.invoke).not.toHaveBeenCalled();
  else expect(harness.invoke).toHaveBeenCalledWith("mcp_run_tool", expect.objectContaining({
    document: null, workerSession: null, arguments: { prompt: "forest" }, bindings: {},
  }));
});

it("continues a chain after restart and rejects inserting A's disk-step history job into B", async () => {
  // The real placement callback must have a live fallback tab if history loses its origin.
  harness.seed = { document: "B", incarnation: 2, session: "W2", revision: 10,
    layers: [{ id: "other", name: "Layer", kind: "layer", children: [] }],
    history: {}, precision: "u8-non-linear", warnings: [], width: 1, height: 1, name: "B" } as unknown as DocumentSnapshot;
  const { a, tabs, select } = liveApp();
  const step = { kind: "mcp", label: "Render", prompt: "", serverId: "s", toolName: "generate", imageParamKey: "image" };
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify([{
    id: "chain", name: "Test", inputSource: "full-canvas", outputMode: "layer",
    steps: [{ ...step, id: "1" }, { ...step, id: "2" }, { ...step, id: "3", imageParamKey: "" }],
  }]) });
  const servers = [{ id: "s", name: "Studio", enabled: true, cachedTools: [
    { name: "generate", inputSchema: { type: "object", properties: {} } },
  ] }] as unknown as McpServerConfig[];
  const history: McpRunJob[] = [];
  let liveSession = "W1";
  harness.invoke.mockImplementation(async (cmd, args) => {
    if (cmd === "mcp_list_jobs") return history;
    if (cmd !== "mcp_run_tool") throw new Error(cmd);
    const source = args.bindings.image?.source;
    if (source && source !== "disk-file" && args.workerSession !== liveSession) throw new Error("STALE_SESSION");
    const job: McpRunJob = {
      jobId: String(history.length + 1), state: "completed", serverId: "s", serverName: "Studio",
      toolName: "generate", createdAtMs: 0, textOutput: "", documentId: args.document,
      session: args.workerSession, incarnation: args.incarnation,
      assets: [{ index: 0, path: `/render-${history.length + 1}.png`, mimeType: "image/png", bytes: 64, sourceLabel: "Test" }],
    };
    history.push(job);
    liveSession = "W2";
    return job;
  });
  clickDialog(() => McpWorkflowChainsTab({
    doc: a, workerSession: "W1", activeLayer: a.layers[0], servers, onProtocolFailure: vi.fn(),
    onInsertAssetAsLayer: vi.fn(), onOpenAssetAsDocument: vi.fn(), onSwitchToConnect: vi.fn(),
  }) as ReactNode, "Run Chain");
  await vi.waitFor(() => expect(history).toHaveLength(3));
  expect(harness.invoke.mock.calls[0][1]).toMatchObject({ workerSession: "W1", activeLayerId: "original",
    bindings: { image: { source: "full-canvas" } } });
  expect(harness.invoke.mock.calls[1][1].bindings.image).toMatchObject({ source: "disk-file", diskPath: "/render-1.png" });
  expect(harness.invoke.mock.calls[2][1].bindings).toEqual({});
  for (const [, args] of harness.invoke.mock.calls.slice(1)) {
    expect(args).toMatchObject({ workerSession: "W1", document: "A", incarnation: 1, activeLayerId: null });
  }
  tabs.current = [{ snapshot: harness.seed, selectedIds: [], recoveryKey: "B" }];
  select(harness.seed);
  const diskJob = (await listMcpJobs()).find(job => job.jobId === "2")!;
  expect(diskJob).toMatchObject({ documentId: "A", session: "W1", incarnation: 1, state: "completed" });
  harness.invoke.mockClear();
  expect(await harness.handlers.get("insertMcp")!(diskJob, diskJob.assets[0], false)).toBeNull();
  expect(harness.invoke).not.toHaveBeenCalled();
});

it("stops waiting for a vanished MCP job after three consecutive misses", async () => {
  liveApp();
  vi.useFakeTimers();
  try {
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify([{
      id: "chain", name: "Test", inputSource: "full-canvas", outputMode: "new-document",
      steps: [{ kind: "mcp", id: "1", label: "Render", prompt: "sky", serverId: "s", toolName: "generate" }],
    }]) });
    const servers = [{ id: "s", name: "Studio", enabled: true, cachedTools: [
      { name: "generate", inputSchema: { type: "object", properties: {} } },
    ] }] as unknown as McpServerConfig[];
    harness.invoke.mockResolvedValueOnce({ jobId: "lost", state: "running" }).mockResolvedValue([]);
    clickDialog(() => McpWorkflowChainsTab({
      doc: null, activeLayer: null, servers, onProtocolFailure: vi.fn(),
      onInsertAssetAsLayer: vi.fn(), onOpenAssetAsDocument: vi.fn(), onSwitchToConnect: vi.fn(),
    }) as ReactNode, "Run Chain");
    await vi.advanceTimersByTimeAsync(5000);
    expect(harness.invoke.mock.calls.map(([name]) => name)).toEqual(["mcp_run_tool", ...Array(3).fill("mcp_list_jobs")]);
  } finally { vi.useRealTimers(); }
});

it("disables GIF export for compact documents and failed frame decodes", async () => {
  const { a } = liveApp();
  const markup = renderToStaticMarkup(<AnimationStudioDialog open doc={{ ...a, layers: [], oversizedSnapshot: true }}
    activeLayer={null} onClose={vi.fn()} />);
  expect(markup).toContain("GIF export unavailable");
  expect(markup).toMatch(/<button[^>]+disabled[^>]*>[^]*?Export Animated/);
  const frames = { current: [] as ImageBitmap[] };
  const ready = vi.fn();
  loadAnimationFrames({ current: 0 }, frames, [async () => { throw new Error("decode failed"); }], ready);
  await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
  expect(frames.current).toHaveLength(0);
});

it("closes late animation decodes without replacing another document's frames", async () => {
  const generation = { current: 0 };
  const frames = { current: [] as ImageBitmap[] };
  const a = { close: vi.fn() } as unknown as ImageBitmap;
  const b = { close: vi.fn() } as unknown as ImageBitmap;
  const readyA = vi.fn(), readyB = vi.fn();
  let finish!: (bitmap: ImageBitmap) => void;
  const unloadA = loadAnimationFrames(generation, frames, [() => new Promise((resolve) => { finish = resolve; })], readyA);
  unloadA();
  const unloadB = loadAnimationFrames(generation, frames, [async () => b], readyB);
  await vi.waitFor(() => expect(readyB).toHaveBeenCalledOnce());
  finish(a);
  await vi.waitFor(() => expect(a.close).toHaveBeenCalledOnce());
  expect(readyA).not.toHaveBeenCalled();
  expect(frames.current).toEqual([b]);
  expect(b.close).not.toHaveBeenCalled();
  unloadB();
  expect(b.close).toHaveBeenCalledOnce();
  expect(frames.current).toHaveLength(0);
});
