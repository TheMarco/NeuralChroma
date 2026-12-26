# NeuralChroma platform support and limitations

**Engine baseline:** GIMP 3.2.8 (`upstream/gimp-3.2.8`, four patched source and header files in `app/paint` plus Meson build hooks) · **Desktop shell:** Tauri 2 (stable `org.neuralchroma.studio` and Workday `org.neuralchroma.studio.workday`) + React/TypeScript/WebGL2 + thin Rust host + zero-GTK C worker (`gimp-next-worker`, Protocol v1).

## 1. Platform & WebView Support Matrix

| Platform | Architecture & Minimum OS | WebView Runtime | Native C Worker | Desktop Shell & Verification Status |
|---|---|---|---|---|
| **macOS** | Apple silicon (`arm64`, macOS 15+) | WKWebView (system) | Standalone worker without GTK/GDK3 | Public releases require release signing. Local Workday builds are ad hoc signed, with a macOS 15 deployment check and a clean-profile startup test. |
| **Linux** | `x86_64` (Ubuntu 24.04+ / Debian 13+ / glibc 2.39+) | WebKitGTK 4.1 | Built in CI on `ubuntu-24.04` with staged `babl`/`gegl`/`libgimp*` & zero-GTK check | **CI `.AppImage` + `.deb` built & smoke-tested · interactive Wayland/X11 & stylus QA ongoing** |
| **Windows** | `x86_64` (Windows 10/11) | Microsoft Edge WebView2 | Built in CI via MSYS2 UCRT64 with staged standalone DLLs & zero-GTK check | **CI NSIS `.exe` + `.msi` built & Rust unit-tested · hardened WebGL2 swapchain (`desynchronized: false`, `preserveDrawingBuffer: true`, context-loss recovery) + GPU Safe Mode toggle for D3D11/NVIDIA systems** |

> **Note on Intel macOS:** Prebuilt macOS releases are Apple Silicon (`arm64`, macOS 15+) only. Intel (`x86_64`) Macs are not prebuilt in GitHub Releases and must be compiled from source.

## 2. XCF, PSD & PSB Compatibility & Tested Codecs / Live Filters

- **XCF producer & round-trip compatibility:** Full read/write native GIMP 3.2.8 XCF (including 8/16/32-bit precision, embedded ICC profiles such as `Adobe RGB (1998)`, layer groups, layer masks, live text layers, native `GimpLinkLayer` retained transforms, native `GimpPath` vector paths, and live non-destructive filters). Verified bi-directionally with stock `gimp-console-3.2`.
- **Photoshop `.psd` & Large Document `.psb` layered compatibility:** Pure-Rust layered read & write support for `.psd` and 64-bit `.psb` files preserving discrete layers, nested layer groups (`8BIMlsct`/`lsdk`), layer masks (channel `-2`), clipping masks, blend modes, opacity, visibility, UTF-16BE Unicode layer names (`8BIMluni`), DPI (`1005`), PackBits RLE & ZIP/ZIP-Predicted decompression (read), RGB/Grayscale/CMYK modes (read), and merged composite fallback.
  - **PSD/PSB limits** — NeuralChroma 1.6 reads and writes supported layered RGB documents at 8, 16 and 32 bits. It retains supported text, masks, adjustments, effects and embedded Smart Objects. Unsupported features can be rasterized or approximated. Review the compatibility report and keep the XCF master. Native Smart Object caches are limited to 128 MiB of XCF per source. Embedded sources for PSD/PSB interchange have a separate 32 MiB limit.
- **Protected-open safety (W6 / A13):** Files referencing missing GEGL operations or unfaithful dependencies open in Protected mode: ordinary `Save` refuses with `PROTECTED_DOCUMENT`, presenting a layer-grouped Compatibility Report and explicit `Save Converted Copy` or `Close` exits.
- **Tested raster codecs (`session.inventory`):** `xcf` (`gimp:xcf`), `png` (`gegl:png`, 8/16-bit + `pHYs` DPI), `jpeg` (`gegl:jpg`, sRGB + EXIF auto-orientation), `webp` (`gegl:webp`, alpha), `tiff` (`gegl:tiff`, 8/16/32-bit float + DPI + alpha + EXIF auto-orientation).
- **Tested native live non-destructive filters:** `gegl:gaussian-blur`, `gegl:exposure`, `gegl:levels`, `gegl:unsharp-mask`, `gegl:hue-chroma`, `gimp:curves`, `gimp:color-balance`.

## 3. Frozen Persisted Schemas & Upgrade / Downgrade Policy (M8)

All 5 persisted/wire schemas are frozen under `modernization/protocol/schemas/` (JSON Schema Draft 2020-12):
1. `protocol-v1.schema.json` (168 native commands verified against `session.commands` and the Rust allowlist. Four additional Vision commands run in the desktop host)
2. `workspace-prefs-v1.schema.json` (`schemaVersion: 1`, theme, locale `system|en|es|de`, dock layout, recents)
3. `export-recipe-v1.schema.json` (W3/A06 recipes with explicit native ID binding & portable JSON export)
4. `recovery-manifest-v1.schema.json` (W5 SHA-256 verified generation checkpoints & external-save detection)
5. `assist-config-v1.schema.json` (**M6 Disposition:** remains strictly opt-in behind `enabled: false` default and loopback-only HTTP validation)

- **Upgrade & Downgrade:** Legacy pre-RC settings files missing `schemaVersion` or `locale` migrate automatically on load without data loss. Newer future-version settings files with extra keys load safely without crashing (`additionalProperties: true`). Unparseable corrupt JSON files are preserved as `.corrupt` backups before reverting to safe defaults.
- **Channel & Profile Isolation:** Development (`dev`), Beta (`beta`), RC (`rc`), and Stable (`stable`) channels isolate their settings and recovery directories (`channel-<name>` or `GIMP_NEXT_CONFIG_DIR`) and never touch stock GIMP's `~/.config/GIMP/3.0` profile.
- **Safe Mode:** Passing `--safe-mode` or `GIMP_NEXT_SAFE_MODE=1`—or experiencing 2 consecutive unclean launches—activates Safe Mode automatically, pausing optional local assistance and loading conservative dock defaults while preserving all saved preferences and recovery checkpoints untouched.

## 4. Published Limitations & Honest Algorithm Notes

1. **Legacy native binary plugins (GIMP 2.x/3.x Script-Fu & 1990s Photoshop `.8bf` DLLs):** Not executed inside the zero-GTK worker or desktop process by design for security and portability. Use **Modern Sandboxed Plugin SDK 2.0 (`.ncplugin.json`)** for custom multi-parameter pixel kernels and declarative Protocol v1 action pipelines, or open legacy GIMP-plugin projects in stock GIMP 3.2.8 (side-by-side coexistence verified by A15).
2. **Photoshop `.atn` Action Compiler & `.asl` Layer Styles:** NeuralChroma compiles common Photoshop `.atn` adjustments, blurs, sharpens, fills, and layer actions into replayable Macro Skills and prints an honest step-by-step compatibility report flagging any proprietary Photoshop-only steps (`unsupportedSteps`). `.asl` maps Drop Shadow, Outer Glow, Stroke, and Color Overlay directly into NeuralChroma's Layer Styles dialog.
3. **Offline Content-Aware Fill & Generative Expand:** Uses a pure-Rust multi-scale harmonic / border-diffusion infill engine (fast and 100% offline, best for smooth backgrounds and small-to-medium object removal; for photorealistic textured synthesis, connect any external MCP model or local ComfyUI).
4. **Edit & AI Provenance Ledger:** Exports an unsigned local JSON edit & AI action ledger (`provenance.json`) — it is **not** a cryptographically signed C2PA/JUMBF X.509 manifest.
5. **External MCP Job Cancellation:** Clicking **Cancel** immediately stops local waiting/layer insertion and sends a remote `job_cancel` request on providers that expose an asynchronous job-cancel MCP tool (such as Scenario). For providers that execute synchronous HTTP/stdio tool calls without a remote cancel endpoint, the remote generation may still finish and be billed by that provider.
6. **Interactive hardware & assistive QA:** Physical pressure/tilt stylus calibration across macOS/Linux/Windows, VoiceOver/NVDA/Orca screen-reader walkthroughs, and live third-party hardware tests remain ongoing QA items.
7. **Stable release updates** run on installed Apple silicon Mac apps, Linux x86_64 AppImages and Windows x64 NSIS/MSI installations. GitHub checks start three seconds after launch and repeat every six hours without telemetry. The default settings download signed updates in the background and install them on normal quit. The OS may request permission. Use **Help → Check for Updates…** to disable installation or checks, skip a release or download manually. Safe Mode pauses background checks. Linux `.deb`, read-only locations and releases without signed packages require a manual or package-manager update.

The optional Workday test build always skips public update checks, downloads and installs. It has its own application identifier and profile. Install a new Workday build manually to update it.
