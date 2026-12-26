# NeuralChroma recovery, Safe Mode and compatibility

In Workday, press **F1** and search for **Local Versions** to reopen a saved milestone. Automatic recovery and named versions are specific to the build and profile that created them. To move a document between builds, save a separate XCF and keep the original.

For a Photoshop exchange, keep the source PSD or PSB, the editable XCF and a delivery copy. Use **File → Photoshop Handoff** to check the conversion, then reopen the copy to compare layers, masks and text. In F1 Help, open **Photoshop compatibility** for the limits of each workflow.

## 1. Crash Recovery & External-Save Protection (W5)

- **Automatic SHA-256 Checkpoints:** While editing an unsaved document, GIMP-next periodically saves verified XCF copies into its isolated private `recovery/` directory (`manifest.json` + alternating 2-generation `.xcf` slots) without ever touching your original file on disk.
- **After an Unclean Exit:** Reopen GIMP-next to inspect recoverable snapshots in the startup recovery prompt. Each checkpoint is verified against its `gimp xcf` header and SHA-256 digest before offering recovery; damaged partial files are automatically moved to `recovery/quarantine/`.
- **External Modification Guard (`Open Both`):** If your original file was saved independently (e.g., in stock GIMP 3.2.8) while a recovery snapshot exists, GIMP-next detects the SHA-256/timestamp change and lets you open **both** the current file on disk and the recovered copy side-by-side without overwriting either.

## 2. Protected-Open Documents & Compatibility Reports (W6 / A13)

- If an `.xcf` project references a GEGL operation that is unavailable on this machine (for example, a third-party plugin filter) or another unfaithful dependency, GIMP-next opens it in **Protected Mode**:
  - Ordinary **Save (`⌘S`)** is refused (`PROTECTED_DOCUMENT`) so you can never silently flatten or drop unknown data.
  - Open the **Compatibility Report** banner to inspect affected layers grouped by severity (`needs-resource`, `appearance-only`, `approximate`).
  - Choose **Save Converted Copy (`⇧⌘S`)** to write a new independent `.xcf` copy, or **Close Document** to leave the original completely untouched and open it in stock GIMP 3.2.8 instead.

## 3. Safe Mode & Startup Recovery

GIMP-next enters **Safe Mode** automatically after **2 consecutive unclean launches**, or on demand whenever launched with:

```bash
# Option A: CLI flag
/path/to/GIMP-next.app/Contents/MacOS/gimp-next-desktop --safe-mode

# Option B: Environment variable
GIMP_NEXT_SAFE_MODE=1 /path/to/GIMP-next.app/Contents/MacOS/gimp-next-desktop
```

In Safe Mode:
- Conservative dock/layout defaults are applied for the current session.
- Optional local AI assistance (`W4`) is paused (`SAFE_MODE_ACTIVE`).
- Your saved `workspace-prefs.json`, `export-recipes.json`, `assist-config.json`, and `recovery/` checkpoints remain completely intact on disk.
- Click **Exit Safe Mode** in the top Safe Mode banner once the app is running cleanly to clear the startup counter and restore your saved preferences.
- If a configuration JSON file becomes corrupted on disk, GIMP-next preserves a `.corrupt` backup next to it before loading defaults.

## 4. Channel Isolation & Side-by-Side Coexistence with Stock GIMP 3.2.8 (A15)

- Stable builds store preferences, plug-ins, Local Versions and recovery data under `org.neuralchroma.studio`. Workday uses `org.neuralchroma.studio.workday/channel-workday` under the system application configuration directory. Neither channel imports data from the other.
- Stable builds accept `GIMP_NEXT_CHANNEL=dev`, `beta` or `rc`, or an explicit `GIMP_NEXT_CONFIG_DIR`. Workday ignores the channel override and appends `channel-workday` even when an explicit directory is set. Earlier local Workday builds shared the stable profile. Save copies of any recovery files or Local Versions you need from that profile.
- All `.xcf` files written by GIMP-next use GIMP 3.2.8's native XCF serializer and open directly in stock GIMP 3.2.8 (including 16-bit precision, embedded ICC profiles, live Gaussian Blur / Exposure / Levels / Unsharp Mask / Curves filters, live text layers, vector paths, and linked layers).

## 5. Rollback & Incident Response Guidance

- Retain the previous known-good `NeuralChroma-<version>-macos-arm64.tar.gz` archive and its `SHA256SUMS.txt` before upgrading.
- Verify release integrity before launching:
  ```bash
  shasum -a 256 -c SHA256SUMS.txt
  ```
- Downgrading to an earlier 1.x binary tolerates newer unknown fields in JSON settings (`additionalProperties: true`), and protected-open mode ensures a downgraded worker will never silently overwrite an `.xcf` containing newer/unrecognized operations.
- If you suspect a save or color-fidelity defect, immediately switch to **Save Copy**, capture **Diagnostics → Copy Report JSON** (which automatically excludes private prompts and image crops), and retain the triggering `.xcf` fixture.
