import React, { useEffect, useRef, useState } from "react";
import { CheckCircle, Play, Robot, Sparkle, StopCircle, X } from "@phosphor-icons/react";
import {
  DocumentSnapshot,
  LlmPlanStep,
  llmArtDirectorPlan,
  llmExecuteAndVerify,
} from "../protocol";

interface PolishRound {
  round: number;
  summary: string;
  critique: string;
  stepsCount: number;
  changedPercent: number;
  score: number | null;
  satisfied: boolean;
  feedback: string;
  diffPreviewBase64?: string | null;
}

const BRIEF_PRESETS = [
  "Apple keynote editorial poster: rich cinema contrast, crisp micro-sharpening, balanced warm highlights, zero blown clipping.",
  "Luxury magazine product hero: punchy subject clarity, subtle vignette framing, clean shadows, studio polish.",
  "Moody atmospheric Nordic twilight: cool blue shadows, luminous warm indoor highlights, cinematic film depth.",
];

interface AutoPolishDialogProps {
  open: boolean;
  workerSession: string;
  documentId: string | null;
  incarnation: number | null;
  onClose: () => void;
  onSnapshotUpdated: (snap: DocumentSnapshot) => void;
}

export const AutoPolishDialog: React.FC<AutoPolishDialogProps> = ({
  open,
  workerSession,
  documentId,
  incarnation,
  onClose,
  onSnapshotUpdated,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const abortRef = useRef(false);

  const [goal, setGoal] = useState(BRIEF_PRESETS[0]);
  const [maxRounds, setMaxRounds] = useState(3);
  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [rounds, setRounds] = useState<PolishRound[]>([]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  }, [open]);

  // Every refinement belongs to the worker and tab that started this loop.
  React.useLayoutEffect(() => () => { abortRef.current = true; }, [workerSession, documentId, incarnation, open]);

  if (!open) return null;

  const handleRunLoop = async () => {
    if (!documentId || incarnation === null || !goal.trim()) return;
    const origin = { workerSession, document: documentId, incarnation };
    abortRef.current = false;
    setRunning(true);
    setError(null);
    setRounds([]);

    try {
      let nextSteps: LlmPlanStep[] | null = null;
      for (let r = 1; r <= maxRounds; r++) {
        if (abortRef.current) break;
        let stepsToRun: LlmPlanStep[] = [];
        let summary = "";
        let critique = "";

        if (nextSteps && nextSteps.length > 0) {
          stepsToRun = nextSteps;
          summary = `Refinement Pass #${r}`;
          critique = "Executing Vision-LLM self-critique refinement steps";
        } else {
          setStatusMsg(`Round ${r}/${maxRounds}: Inspecting live canvas & planning edits…`);
          const planned = await llmArtDirectorPlan({
            ...origin,
            prompt:
              r === 1
                ? goal
                : `Continue polishing toward the creative brief: ${goal}. Fix any remaining contrast, color, or framing weaknesses.`,
            includeImage: true,
          });
          if (abortRef.current) break;
          stepsToRun = planned.plan?.steps ?? [];
          summary = planned.plan?.summary ?? `Polish Round ${r}`;
          critique = planned.plan?.critique ?? "";
        }

        if (stepsToRun.length === 0) {
          setRounds((prev) => [
            ...prev,
            {
              round: r,
              summary,
              critique,
              stepsCount: 0,
              changedPercent: 0,
              score: 9,
              satisfied: true,
              feedback: "Vision-LLM determined the canvas already satisfies the creative brief.",
            },
          ]);
          break;
        }

        if (abortRef.current) break;
        setStatusMsg(`Round ${r}/${maxRounds}: Executing ${stepsToRun.length} non-destructive steps & running visual verification…`);
        const verified = await llmExecuteAndVerify({
          ...origin,
          goal,
          steps: stepsToRun,
          runVerify: true,
        });
        if (abortRef.current) break;
        if (verified.execution?.snapshot) {
          onSnapshotUpdated(verified.execution.snapshot);
        }

        const v = verified.verification;
        const score = typeof v?.score === "number" ? v.score : null;
        const satisfied = Boolean(v?.satisfied) || (score !== null && score >= 9);
        setRounds((prev) => [
          ...prev,
          {
            round: r,
            summary,
            critique,
            stepsCount: verified.execution?.executed ?? stepsToRun.length,
            changedPercent: verified.changedPercent ?? 0,
            score,
            satisfied,
            feedback: v?.feedback ?? "Completed round cleanly.",
            diffPreviewBase64: verified.diffPreviewBase64,
          },
        ]);

        if (satisfied) {
          setStatusMsg(`Target quality reached in Round ${r}!`);
          break;
        }
        nextSteps = v?.refinementSteps && v.refinementSteps.length > 0 ? v.refinementSteps : null;
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 720, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="auto-polish-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!running) onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="auto-polish-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Robot size={17} weight="duotone" color="#a78bfa" aria-hidden="true" />
          Autonomous Iterative “Auto-Polish” Agent Loop
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Auto-Polish Agent Loop" disabled={running} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ fontSize: 12, color: "var(--ink-secondary)" }}>
          Runs an autonomous multi-round <strong>Plan → Execute Non-Destructive GEGL → Render Diff → Vision-LLM Self-Critique → Refine</strong> loop using your configured Vision-LLM provider (Gemini, OpenAI, Anthropic, or Ollama). Every round is 100% undoable.
        </div>

        <textarea
          className="text-input"
          rows={3}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="Describe the final look, mood, hierarchy, or finish you want NeuralChroma to iterate toward…"
          aria-label="Creative brief for Auto-Polish loop"
        />

        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {BRIEF_PRESETS.map((p, i) => (
            <button
              key={i}
              type="button"
              className="btn-ghost"
              style={{ fontSize: 11, padding: "4px 9px" }}
              onClick={() => setGoal(p)}
            >
              Preset {i + 1}
            </button>
          ))}
          <label style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
            <span>Max Rounds</span>
            <select
              className="text-input"
              style={{ width: 70 }}
              value={maxRounds}
              disabled={running}
              onChange={(e) => setMaxRounds(Number(e.target.value))}
            >
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
              <option value={4}>4</option>
            </select>
          </label>
        </div>

        {running && (
          <div style={{ padding: "8px 12px", borderRadius: 8, background: "rgba(139, 92, 246, 0.14)", border: "1px solid rgba(139, 92, 246, 0.35)", fontSize: 12 }}>
            {statusMsg || "Running Auto-Polish round…"}
          </div>
        )}

        {error && (
          <div style={{ padding: "8px 12px", borderRadius: 8, background: "rgba(239, 68, 68, 0.14)", color: "#fca5a5", fontSize: 12 }}>
            {error}
          </div>
        )}

        {rounds.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 280, overflowY: "auto" }}>
            {rounds.map((rd) => (
              <div
                key={rd.round}
                className="enhance-card"
                style={{ gap: 6, flexDirection: "row", alignItems: "flex-start" }}
              >
                <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                    <CheckCircle size={14} color={rd.satisfied ? "#4ade80" : "#60a5fa"} weight="fill" aria-hidden="true" />
                    <strong>Round {rd.round}: {rd.summary}</strong>
                    {rd.score !== null && (
                      <span className="manual-badge">Score {rd.score}/10</span>
                    )}
                    <span style={{ fontSize: 11, color: "var(--ink-secondary)", marginLeft: "auto" }}>
                      {rd.stepsCount} ops · {rd.changedPercent.toFixed(1)}% Δ
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>{rd.feedback}</div>
                </div>
                {rd.diffPreviewBase64 && (
                  <img
                    src={`data:image/png;base64,${rd.diffPreviewBase64}`}
                    alt={`Round ${rd.round} pixel diff`}
                    style={{ width: 96, height: 60, objectFit: "cover", borderRadius: 6, border: "1px solid var(--border-subtle)" }}
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn-ghost" disabled={running} onClick={onClose}>
          Close
        </button>
        {running ? (
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              abortRef.current = true;
            }}
          >
            <StopCircle size={14} aria-hidden="true" /> Stop After Round
          </button>
        ) : (
          <button type="button" className="btn-primary" disabled={!documentId || !goal.trim()} onClick={() => void handleRunLoop()}>
            <Sparkle size={14} weight="fill" aria-hidden="true" />
            <Play size={12} weight="fill" aria-hidden="true" /> Start Auto-Polish Loop
          </button>
        )}
      </div>
    </dialog>
  );
};
