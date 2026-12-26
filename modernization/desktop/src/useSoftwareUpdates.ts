import { useEffect, useCallback, useRef, useState } from "react";
import { cancelUpdate, prepareUpdate, type UpdateCheckResult, type WorkspacePrefs } from "./protocol";

export type InstallStatus =
  | { phase: "idle" | "ready" }
  | { phase: "downloading"; percent: number }
  | { phase: "failed"; message: string };

export function useSoftwareUpdates(
  prefs: WorkspacePrefs,
  autoEnabled: boolean,
  checkForUpdates: () => Promise<UpdateCheckResult>
) {
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [install, setInstall] = useState<InstallStatus>({ phase: "idle" });
  const policy = useRef({ prefs, autoEnabled });
  policy.current = { prefs, autoEnabled };
  // A menu click during a background check just opens the current operation.
  const busy = useRef(false);
  const generation = useRef(0);

  const stage = useCallback(async (release: UpdateCheckResult, automatic: boolean) => {
    const { prefs, autoEnabled } = policy.current;
    if (busy.current || !release.updateAvailable || !release.automaticAssetName ||
        release.latestVersion === prefs.skippedUpdateVersion ||
        (automatic && (!autoEnabled || prefs.autoInstallUpdates === false || release.previousInstallFailed))) return;

    busy.current = true;
    const job = ++generation.current;
    setInstall({ phase: "downloading", percent: 0 });
    try {
      await prepareUpdate(release.latestVersion, automatic, (percent) => {
        if (generation.current === job) setInstall({ phase: "downloading", percent });
      });
      if (generation.current === job) {
        generation.current++;
        setInstall({ phase: "ready" });
      }
    } catch (error) {
      if (generation.current === job) {
        generation.current++;
        busy.current = false;
        setInstall({ phase: "failed", message: String(error) });
      }
    }
  }, []);

  const handleCheckForUpdates = useCallback(async (openDialog: boolean) => {
    if (openDialog) setUpdateDialogOpen(true);
    if (busy.current || (!openDialog && !policy.current.autoEnabled)) return;
    busy.current = true;
    const job = ++generation.current;
    setUpdateChecking(true);
    setUpdateError(null);
    setInstall({ phase: "idle" });
    try {
      const result = await checkForUpdates();
      if (job !== generation.current) return;
      setUpdateResult(result);
      busy.current = false;
      setUpdateChecking(false);
      if (result.previousInstallFailed && result.updateAvailable) {
        setInstall({ phase: "failed", message: "The last installation didn’t finish. Retry it or download the installer." });
      } else {
        void stage(result, true);
      }
    } catch (error) {
      if (job !== generation.current) return;
      busy.current = false;
      setUpdateChecking(false);
      setUpdateError(String(error));
    }
  }, [checkForUpdates, stage]);

  const cancelPending = useCallback(() => {
    generation.current++;
    busy.current = false;
    setUpdateChecking(false);
    setInstall({ phase: "idle" });
    void cancelUpdate().catch((error) => setInstall({ phase: "failed", message: String(error) }));
  }, []);

  // Wait for saved preferences and Safe Mode before making any background requests.
  useEffect(() => {
    if (!autoEnabled) return;
    const check = () => void handleCheckForUpdates(false);
    const timer = window.setTimeout(check, 3000);
    const interval = window.setInterval(check, 6 * 60 * 60 * 1000);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
    };
  }, [autoEnabled, prefs.autoInstallUpdates, handleCheckForUpdates]);

  return {
    updateDialogOpen, setUpdateDialogOpen, updateChecking, updateResult, updateError,
    install, handleCheckForUpdates, cancelPending,
    installOnQuit: () => { if (updateResult) void stage(updateResult, false); },
  };
}
