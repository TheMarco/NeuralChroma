import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../App";
import type { DocumentSnapshot, Envelope, RecoveryEntry } from "../protocol";
import { BlendPreviewQueue, SessionCheckpoints, checkpointKey, needsSave, textHistoryAction } from "../utils/documentEdits";

// Capture the live refs while rendering the App handlers without a WebView.
// One SpeechRecognition instance stays running during the tab change.
const harness = vi.hoisted(() => ({
  refs: [] as Array<{ current: unknown }>, invoke: vi.fn(),
  events: new Map<string, (event: { payload: unknown }) => void>(),
  subscribe: undefined as undefined | (() => void),
  save: undefined as undefined | ((id: string) => Promise<{ ok: boolean }>),
  failure: undefined as undefined | ((command: string, env: Partial<Envelope>) => void),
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
    useEffect(effect: () => void, deps?: unknown[]) {
      if (effect.toString().includes("agent-doc-updated")) harness.subscribe = effect;
      react.useEffect(effect, deps);
    },
    useCallback(callback: (...args: any[]) => any, deps: unknown[]) {
      const source = callback.toString();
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
  harness.refs.length = 0;
  harness.events.clear();
  harness.subscribe = undefined;
  harness.save = undefined;
  harness.failure = undefined;
  harness.invoke.mockReset();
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

type TestTab = { snapshot: DocumentSnapshot; recoveryKey: string; selectedIds: string[]; uncertainDirty?: boolean };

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
  } });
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
  await cleanup;
  expect(remove).not.toHaveBeenCalled();
  expect(checkpoints.written.has(key)).toBe(true);
});
