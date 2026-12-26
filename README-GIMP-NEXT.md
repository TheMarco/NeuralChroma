# GIMP-next 1.0.0

This document describes the GIMP-next 1.0.0 baseline. Current NeuralChroma builds include changes to four files in `app/paint`. See the [current build and compatibility guide](README-NeuralChroma.md).

## Architecture

- **Authoritative Zero-GTK C Worker (`modernization/adapter/gimp-next-worker`):** Links GIMP 3.2.8 core + GEGL + babl + lcms2 with **zero `libgtk-3` / `libgdk-3` linkage** (`otool -L` verified). Owns XCF I/O, single-step native undo/redo, color management, layer masks, live non-destructive filters (`gegl:gaussian-blur`, `gegl:exposure`, `gegl:levels`, `gegl:unsharp-mask`, `gimp:curves`), retained `GimpLinkLayer` transforms, vector `GimpPath` strokes, and atomic `fsync` saves over binary-framed Protocol v1 (frozen at 69 commands).
- **Thin Rust Host (`modernization/desktop/src-tauri/`):** Enforces command allowlists and path validation, binary projection tile/thumbnail streaming (zero base64), SHA-256 crash-recovery checkpoints with external-save comparison (W5), schema-v1 export recipes (W3/A06), strictly opt-in loopback-only local ComfyUI repair broker (`enabled: false` default, W4/A12), cancelable async batch resize-and-export (M7), Safe Mode startup guard, and per-channel profile isolation.
- **Accessible Desktop Shell (`modernization/desktop/src/`):** Tauri 2 + React 19 + TypeScript + WebGL2 tile viewport, keyboard-first layer tree (`role="tree"`, `F2` rename, `F6` landmark cycling, 10 native `<dialog>`s, 200%-scale layout audit), localization (`en`, `es`, `de` + `Intl` formatting), and interactive Curves/Histogram, Link Layer, Text, Effects, Export Recipes, Batch Automation, and Diagnostics inspectors.

## Building & Testing from Source (macOS Apple Silicon)

1. **Build the zero-GTK worker & run all 12 Meson modernization suites (×2 = 24 runs) + upstream `app:xcf`:**
   ```bash
   meson setup _build-ref -Dmodernization-harness=true
   ninja -C _build-ref modernization/adapter/gimp-next-worker modernization/adapter/gimp-next-m1-harness
   meson test -C _build-ref --suite modernization --repeat=2 --print-errorlogs
   meson test -C _build-ref --suite app xcf --print-errorlogs
   ```
2. **Run the Rust host & desktop UI build:**
   ```bash
   cd modernization/desktop
   pnpm install --frozen-lockfile
   cargo test --manifest-path src-tauri/Cargo.toml -- --nocapture
   pnpm tauri dev
   ```
3. **Build & verify a standalone macOS `GIMP-next.app` release archive with SHA-256 checksums & BOM:**
   ```bash
   bash modernization/packaging/build_macos_release.sh _build-ref
   ```

## Documentation & Release Artifacts

- **Full Specification & M0–M9 Evidence Log:** [GIMP-Application-Design.md](GIMP-Application-Design.md)
- **Frozen v1 JSON Schemas:** [modernization/protocol/schemas/](modernization/protocol/schemas/)
- **Platform Support & Known Limitations:** [modernization/packaging/PLATFORM_LIMITATIONS.md](modernization/packaging/PLATFORM_LIMITATIONS.md)
- **Recovery, Safe Mode & Stock GIMP Coexistence:** [modernization/packaging/RECOVERY_AND_COMPATIBILITY_GUIDE.md](modernization/packaging/RECOVERY_AND_COMPATIBILITY_GUIDE.md)
- **Third-Party Notices & Bill of Materials:** [modernization/packaging/THIRD_PARTY_NOTICES.md](modernization/packaging/THIRD_PARTY_NOTICES.md)
