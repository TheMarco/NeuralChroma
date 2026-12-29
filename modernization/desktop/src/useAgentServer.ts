import { useCallback, useEffect, useRef, useState } from "react";
import { agentServerStart, agentServerStatus, agentServerStop, type AgentServerStatus } from "./protocol";

// The listener belongs to this app instance, independent of the active document.
// Keep its startup result even if the Hub was closed when the preference loaded.
export function useAgentServer(autoStart: boolean, preferredPort = 47321) {
  const [status, setStatus] = useState<AgentServerStatus | null>(null);
  const [failure, setFailure] = useState<{ message: string; port?: number } | null>(null);
  const [pending, setPending] = useState<"start" | "stop" | null>(null);
  const changing = useRef(false);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    if (changing.current) return;
    const request = ++generation.current;
    try {
      const next = await agentServerStatus();
      if (request !== generation.current) return;
      setStatus(next);
      if (next.running) setFailure(null);
    } catch (error) {
      if (request === generation.current) {
        setFailure(previous => previous ?? { message: `Could not check the local MCP server. ${String(error)}` });
      }
    }
  }, []);

  const change = useCallback(async (action: "start" | "stop", port?: number) => {
    if (changing.current) return;
    changing.current = true;
    ++generation.current;
    setPending(action);
    setFailure(null);
    try {
      const next = action === "start" ? await agentServerStart(port) : await agentServerStop();
      setStatus(next);
      return next;
    } catch (error) {
      if (error && typeof error === "object" && "portInUse" in error && typeof error.portInUse === "number") {
        setFailure({
          port: error.portInUse,
          message: `Another process is using port ${error.portInUse}. If another copy of NeuralChroma is open, quit it and retry. You can also choose a different port.`,
        });
      } else {
        setFailure({ message: `Could not ${action} the local MCP server. ${String(error)}` });
      }
    } finally {
      changing.current = false;
      setPending(null);
    }
  }, []);

  const autoRequested = useRef(false);
  useEffect(() => {
    if (autoStart && !autoRequested.current) void change("start", preferredPort);
    autoRequested.current = autoStart;
  }, [autoStart, preferredPort, change]);

  return { status, pending, failure, preferredPort, change, refresh };
}
