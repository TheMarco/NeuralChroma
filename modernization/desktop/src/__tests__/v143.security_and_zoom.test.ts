/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import {
  CANONICAL_ZOOM_STOPS,
  computeWheelZoomTarget,
  isDiscreteMouseWheelDetent,
  stepCanonicalZoom,
} from "../canvas/zoomMath";
import {
  buildGithubIssueUrl,
  clearRecentDiagnosticErrors,
  formatBugReportMarkdown,
  getRecentDiagnosticErrors,
  recordAppDiagnosticError,
  sanitizeDiagnosticText,
} from "../utils/bugReport";
import appSrc from "./studioSource";
import mcpDialogSrc from "../components/McpStudioDialog.tsx?raw";
import updateDialogSrc from "../components/UpdateCheckDialog.tsx?raw";
import agentHubSrc from "../components/AgentHubDialog.tsx?raw";

describe("v1.4.3 Zoom UX, Software Updates Dialog & Security Hardening Regressions", () => {
  it("stepCanonicalZoom produces clean Photoshop/GIMP stops instead of 156% / 195% / 244%", () => {
    let z = 1.0;
    const upStops: number[] = [];
    for (let i = 0; i < 6; i++) {
      z = stepCanonicalZoom(z, 1);
      upStops.push(Math.round(z * 100));
    }
    expect(upStops).toEqual([125, 150, 200, 300, 400, 600]);

    z = 1.0;
    const downStops: number[] = [];
    for (let i = 0; i < 6; i++) {
      z = stepCanonicalZoom(z, -1);
      downStops.push(Math.round(z * 100));
    }
    expect(downStops).toEqual([75, 67, 50, 33, 25, 17]);
    expect(CANONICAL_ZOOM_STOPS[0]).toBe(0.05);
    expect(CANONICAL_ZOOM_STOPS[CANONICAL_ZOOM_STOPS.length - 1]).toBe(16.0);
  });

  it("Windows/Linux Ctrl+Wheel detents (deltaY = ±100 / ±120) step cleanly instead of 100->234->547%", () => {
    // Standard Windows Chromium/Edge WebView2 discrete mouse wheel sends deltaMode=0, deltaY=-100 or -120
    const winNotch100 = {
      deltaX: 0,
      deltaY: -100,
      deltaMode: 0,
      ctrlKey: true,
      metaKey: false,
      altKey: false,
    };
    expect(isDiscreteMouseWheelDetent(winNotch100)).toBe(true);

    const after1 = computeWheelZoomTarget(1.0, winNotch100);
    const after2 = computeWheelZoomTarget(after1, winNotch100);
    const after3 = computeWheelZoomTarget(after2, winNotch100);
    expect([Math.round(after1 * 100), Math.round(after2 * 100), Math.round(after3 * 100)]).toEqual([
      125, 150, 200,
    ]);

    // Standard 120px mouse detent also steps by one clean stop
    const winNotch120 = { ...winNotch100, deltaY: -120 };
    expect(Math.round(computeWheelZoomTarget(1.0, winNotch120) * 100)).toBe(125);

    // Firefox line-mode wheel (deltaMode=1, deltaY=-3) steps cleanly
    const ffLine = { ...winNotch100, deltaY: -3, deltaMode: 1 };
    expect(isDiscreteMouseWheelDetent(ffLine)).toBe(true);
    expect(Math.round(computeWheelZoomTarget(1.0, ffLine) * 100)).toBe(125);

    // Smooth macOS trackpad pinch (ctrlKey=true, deltaMode=0, small deltaY=-8) stays continuous
    const trackpadPinch = { ...winNotch100, deltaY: -8 };
    expect(isDiscreteMouseWheelDetent(trackpadPinch)).toBe(false);
    const pinchNext = computeWheelZoomTarget(1.0, trackpadPinch);
    expect(pinchNext).toBeGreaterThan(1.04);
    expect(pinchNext).toBeLessThan(1.1);
  });

  it("Software Updates dialog uses compact Download CTA, formatted Markdown, and never dumps raw filenames into the button", () => {
    expect(updateDialogSrc).toContain("const downloadLabel = formatDownloadCta(result, isMac);");
    expect(updateDialogSrc).toContain("ReleaseNotesMarkdown");
    expect(updateDialogSrc).toContain("update-dialog-footer");
    expect(updateDialogSrc).toContain("update-asset-chip");
    expect(updateDialogSrc).toContain("<span>{downloadLabel}</span>");
  });

  it("MCP Studio does not auto-scan other AI apps on open and never auto-spawns imported stdio commands", () => {
    // Open effect must NOT call scanLocalMcpApps() automatically
    const openEffectStart = mcpDialogSrc.indexOf("if (open) {");
    const openEffectEnd = mcpDialogSrc.indexOf("} else if (el.open) {", openEffectStart);
    expect(openEffectStart).toBeGreaterThan(0);
    expect(openEffectEnd).toBeGreaterThan(openEffectStart);
    const openEffectBody = mcpDialogSrc.slice(openEffectStart, openEffectEnd);
    expect(openEffectBody).not.toContain("scanLocalMcpApps()");

    // Explicit opt-in Scan button exists
    expect(mcpDialogSrc).toContain("Scan Local AI Apps");

    // Importing a stdio server must NOT call connectMcpServer()
    expect(mcpDialogSrc).toContain('if (target.transport === "stdio")');
    expect(mcpDialogSrc).toContain("Review the command in Saved Servers and click Connect");
  });

  it("AgentHub warns about plaintext bearer tokens in HTTP mode and App waits for prefsLoaded before update check", () => {
    expect(agentHubSrc).toContain("plaintext bearer token");
    expect(appSrc).toContain("const [prefsLoaded, setPrefsLoaded] = useState(false)");
    expect(appSrc).toContain("!workday && !safeMode?.managedByHub && prefsLoaded && safeMode?.active === false && prefs.autoCheckUpdates !== false");
  });

  it("maintains strict XSS hygiene with zero dangerouslySetInnerHTML or eval sinks", () => {
    for (const src of [appSrc, mcpDialogSrc, updateDialogSrc, agentHubSrc]) {
      expect(src).not.toContain("dangerouslySetInnerHTML");
      expect(src).not.toMatch(/\beval\s*\(/);
      expect(src).not.toContain("new Function(");
    }
  });

  it("bug report diagnostics redact home paths and secrets and build valid GitHub Issue Form URLs", () => {
    const cleaned = sanitizeDiagnosticText(
      "Failed reading /Users/alice/secret.xcf and C:\\Users\\bob\\doc.psd with Bearer tok_1234567890abcdef and nc_0123456789abcdef0123456789abcdef"
    );
    expect(cleaned).not.toContain("alice");
    expect(cleaned).not.toContain("bob");
    expect(cleaned).not.toContain("tok_1234567890abcdef");
    expect(cleaned).not.toContain("nc_0123456789abcdef0123456789abcdef");
    expect(cleaned).toContain("/Users/<user>");
    expect(cleaned).toContain("C:\\Users\\<user>");

    clearRecentDiagnosticErrors();
    recordAppDiagnosticError("worker", "Error at /Users/marco/private.png");
    const recent = getRecentDiagnosticErrors();
    expect(recent).toHaveLength(1);
    expect(recent[0].message).toContain("/Users/<user>/private.png");

    const { url, truncated } = buildGithubIssueUrl({
      category: "gpu",
      title: "Viewport blink on RTX 5060",
      summary: "Canvas flickers on hover",
      steps: "1. Move mouse over dock",
      includeDiagnostics: true,
      diagnosticsMarkdown: "- **App Version:** NeuralChroma v1.4.3\n- **GPU:** RTX 5060",
    });
    expect(truncated).toBe(false);
    expect(url).toContain("https://github.com/TheMarco/NeuralChroma/issues/new?");
    expect(url).toContain("template=bug_report.yml");
    expect(url).toContain("labels=bug%2Cgpu-rendering");
    expect(url).toContain("category=GPU+%2F+Display+Glitch");

    const md = formatBugReportMarkdown({
      category: "ux",
      title: "Ctrl+Wheel jump",
      summary: "Jumps too far",
      steps: "",
      includeDiagnostics: true,
      diagnosticsMarkdown: "- **OS:** Windows 10",
    });
    expect(md).toContain("### Ctrl+Wheel jump");
    expect(md).toContain("- **OS:** Windows 10");
  });
});
