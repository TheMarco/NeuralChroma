// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UpdateCheckDialog } from "../components/UpdateCheckDialog";
import { cancelUpdate, prepareUpdate, type UpdateCheckResult, type WorkspacePrefs } from "../protocol";
import { useSoftwareUpdates } from "../useSoftwareUpdates";

vi.mock("../protocol", () => ({ prepareUpdate: vi.fn(), cancelUpdate: vi.fn(), openExternalUrl: vi.fn() }));

const release: UpdateCheckResult = {
  currentVersion: "1.5.2", latestVersion: "2.0.0", updateAvailable: true, releaseName: "NeuralChroma 2",
  releaseUrl: "https://example.org/release", downloadUrl: "https://example.org/manual",
  automaticAssetName: "NeuralChroma-2.0.0-macos-arm64.tar.gz", downloadAssetName: "NeuralChroma.dmg",
  previousInstallFailed: false, releaseNotes: "Improved brushes", os: "macos",
};
const check = vi.fn<() => Promise<UpdateCheckResult>>();
let updates: ReturnType<typeof useSoftwareUpdates>;
let root: Root;
let container: HTMLDivElement;

function Harness({ prefs }: { prefs: Partial<WorkspacePrefs> }) {
  updates = useSoftwareUpdates(prefs as WorkspacePrefs, prefs.autoCheckUpdates !== false, check);
  return <UpdateCheckDialog open={updates.updateDialogOpen} checking={updates.updateChecking}
    result={updates.updateResult} error={updates.updateError} install={updates.install}
    onInstall={updates.installOnQuit} autoInstallEnabled={prefs.autoInstallUpdates !== false}
    autoCheckEnabled={prefs.autoCheckUpdates !== false} skipped={prefs.skippedUpdateVersion === release.latestVersion}
    onToggleAutoCheck={vi.fn()} onToggleAutoInstall={vi.fn()} onRecheck={() => void updates.handleCheckForUpdates(true)}
    onSkipVersion={updates.cancelPending} onClose={() => updates.setUpdateDialogOpen(false)} />;
}

async function render(prefs: Partial<WorkspacePrefs> = {}) {
  await act(async () => root.render(<Harness prefs={prefs} />));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  check.mockResolvedValue(release);
  vi.mocked(prepareUpdate).mockResolvedValue(undefined);
  vi.mocked(cancelUpdate).mockResolvedValue(undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("stages silently, shares progress with the menu and never starts a second installation", async () => {
  let finish!: () => void;
  vi.mocked(prepareUpdate).mockImplementationOnce((_version, _auto, progress) =>
    new Promise<void>((resolve) => { progress(37); finish = resolve; }));
  await render();
  await act(() => updates.handleCheckForUpdates(false));
  expect(container.querySelector("dialog")).toBeNull();
  expect(prepareUpdate).toHaveBeenCalledWith("2.0.0", true, expect.any(Function));
  await act(() => updates.handleCheckForUpdates(true));
  expect(container.querySelector("progress")?.value).toBe(37);
  await act(async () => finish());
  expect(container.textContent).toContain("Verified and ready");
  expect(container.textContent).not.toContain("Download v");
  await act(() => updates.handleCheckForUpdates(false));
  expect(check).toHaveBeenCalledTimes(1);
  expect(prepareUpdate).toHaveBeenCalledTimes(1);
});

it("cancels a skipped download and ignores its late completion", async () => {
  let finish!: () => void;
  vi.mocked(prepareUpdate).mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
  await render();
  await act(() => updates.handleCheckForUpdates(true));
  await act(async () => Array.from(container.querySelectorAll("button")).find(b => b.textContent?.includes("Skip v"))!.click());
  await act(async () => finish());
  expect(cancelUpdate).toHaveBeenCalledTimes(1);
  expect(updates.install.phase).toBe("idle");
  await render({ skippedUpdateVersion: "2.0.0" });
  await act(() => updates.handleCheckForUpdates(false));
  expect(prepareUpdate).toHaveBeenCalledTimes(1);
});

it("cancels the scheduled check when background updates become unavailable", async () => {
  vi.useFakeTimers();
  try {
    await render({ autoCheckUpdates: true });
    await render({ autoCheckUpdates: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(7 * 60 * 60 * 1000); });
    expect(check).not.toHaveBeenCalled();
    await render({ autoCheckUpdates: true, autoInstallUpdates: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(check).toHaveBeenCalledOnce();
    expect(prepareUpdate).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps checks and installs optional and permits a one-time install", async () => {
  await render({ autoCheckUpdates: false });
  await act(() => updates.handleCheckForUpdates(false));
  expect(check).not.toHaveBeenCalled();
  await render({ autoInstallUpdates: false });
  await act(() => updates.handleCheckForUpdates(true));
  expect(prepareUpdate).not.toHaveBeenCalled();
  await act(async () => updates.installOnQuit());
  expect(prepareUpdate).toHaveBeenCalledWith("2.0.0", false, expect.any(Function));
});

it("offers a manual fallback and requires a retry after an interrupted installation", async () => {
  check.mockResolvedValueOnce({ ...release, automaticAssetName: null });
  await render();
  await act(() => updates.handleCheckForUpdates(true));
  expect(container.textContent).toContain("Download v2.0.0 (.dmg)");
  check.mockResolvedValueOnce({ ...release, previousInstallFailed: true });
  await act(() => updates.handleCheckForUpdates(true));
  expect(container.textContent).toContain("Retry Update");
  expect(prepareUpdate).not.toHaveBeenCalled();
  vi.mocked(prepareUpdate).mockRejectedValueOnce(new Error("Invalid signature"));
  await act(async () => updates.installOnQuit());
  expect(container.textContent).toContain("Invalid signature");
  expect(container.textContent).not.toContain("Verified and ready");
  await act(async () => updates.installOnQuit());
  expect(updates.install.phase).toBe("ready");
});
