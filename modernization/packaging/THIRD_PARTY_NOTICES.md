# NeuralChroma — The AI-Age Image Studio
## Third-Party Notices, GNU GPLv3 Licensing & Bill of Materials

## License — GNU General Public License v3.0 or later (`GPL-3.0-or-later`)

**NeuralChroma** is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License** as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but **WITHOUT ANY WARRANTY**; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the full GNU General Public License text in `COPYING` (repository root and bundled in `NeuralChroma.app/Contents/Resources/COPYING`).

## Attribution & Non-Endorsement

**NeuralChroma** is an independent open-source fork and studio modernization built atop the untouched upstream **GNU GIMP 3.2.8** image-editing engine (`upstream/gimp-3.2.8`, upstream git revision `7addd2b`, release year 2026), originally created by Spencer Kimball & Peter Mattis and maintained by the GIMP Development Team. NeuralChroma credits the GIMP, GEGL, babl, GNOME, and Tauri communities for their open-source foundations and does not imply official endorsement by the GIMP project or the GNOME Foundation.

## Corresponding Source & Modification Notice (GPLv3 §5)

- **Repository & Corresponding Source:** `https://github.com/TheMarco/NeuralChroma`
- **Upstream baseline** is `upstream/gimp-3.2.8` (commit `fa88351`). Meson changes enable the modernization harness and macOS library discovery.
- **Modifications in December 2026** include the desktop, adapter, tests and packaging under `modernization/`, CI workflows, and paint changes in `app/paint/gimpbrushcore.c`, `gimpbrushcore.h`, `gimppaintcore.c` and `gimppaintcore.h`.
- **License of NeuralChroma Desktop Shell, C Worker & Modernization Tests:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`).

## Component Bill of Materials (BOM)

| Component | Version / Pin | License | Role in NeuralChroma |
|---|---|---|---|
| **GNU GIMP Core (`app/`)** | `3.2.8` (`upstream/gimp-3.2.8`) | `GPL-3.0-or-later` | Authoritative document model, XCF I/O, undo stack, paint cores, live filters, link layers, paths |
| **GNU GIMP Libraries (`libgimpbase`, `libgimpcolor`, `libgimpconfig`, `libgimpmath`, `libgimpmodule`, `libgimpthumb`)** | `3.2.8` | `LGPL-3.0-or-later` | Core data types, ICC color management, config serialization, bundled in `Contents/Frameworks/` |
| **GEGL** | `0.4.72` (Homebrew runtime) | `LGPL-3.0-or-later` / `GPL-3.0-or-later` ops | Non-destructive image graph, tile cache, PNG/JPEG/WebP/TIFF codecs, 10 live Pro Photo filters |
| **babl** | `0.1.128` (Homebrew runtime) | `LGPL-3.0-or-later` | Pixel format & color-space conversion engine |
| **Little CMS (`lcms2`)** | `2.20` (Homebrew runtime) | `MIT` | Unbounded float ICC profile transforms (`Adobe RGB (1998)` ↔ `sRGB`, gamut detection) |
| **GLib / GIO / GObject / JSON-GLib / gdk-pixbuf / Cairo / Pango / HarfBuzz / FreeType / Fontconfig** | Homebrew macOS arm64 system libs | `LGPL-2.1-or-later` / `MIT` / `FTL` | Runtime object system, JSON framing, text layout (`GimpTextLayer`), parametric shapes & vector rasterization (zero GTK/GDK3 linked) |
| **gexiv2 / Exiv2 / libmypaint / libarchive** | Homebrew macOS arm64 system libs | `GPL-2.0-or-later` / `ISC` / `BSD-2-Clause` | Image metadata, MyPaint brush support, archive handling |
| **Tauri 2 (`tauri`, `tauri-build`, `tauri-plugin-dialog`)** | `2.12.7` / `2.6.0` | `Apache-2.0` OR `MIT` | Native macOS WKWebView desktop host, IPC binary frames, native file dialogs |
| **Rust Host Dependencies (`serde`, `serde_json`, `wry`, `tao`)** | Pinned in `Cargo.lock` | `Apache-2.0` OR `MIT` | Protocol validation, crash recovery (SHA-256), recipes, opt-in local assist broker, async batch runner |
| **React / ReactDOM / Vite / TypeScript** | `react 19`, `vite 6`, `typescript 5.7` (pinned in `pnpm-lock.yaml`) | `MIT` / `Apache-2.0` | Pro Studio UI, WebGL2 tile viewport, Pro Color Studio, accessible keyboard tree & dialogs |
| **Bundled GIMP Brushes & Default Data** | GIMP `3.2.8` `data/` | `CC0-1.0` (per upstream `LICENSE`) | Default brushes, dynamics, gradients, palettes |
| **Optional Local AI Models** | **None bundled** | User-supplied | Zero model weights are shipped or downloaded by NeuralChroma. Optional local AI assistance is disabled by default (`enabled: false`). |

## Windows and Linux suite packages

The suite includes this notice, GIMP attribution, GPL and LGPL terms in the worker’s **Notices** directory. **Sources.txt** identifies the exact NeuralChroma revision. On Ubuntu, the same directory includes the system packages’ copyright files and the source versions for bundled libraries. The separate Windows build keeps the UCRT64 license archive, package inventory and source references. The Homebrew versions above describe the Mac build.

## Distribution Notes

- The standalone macOS bundle (`NeuralChroma.app`) includes copies of `COPYING`, `LICENSE`, `THIRD_PARTY_NOTICES.md`, and `RECOVERY_AND_COMPATIBILITY_GUIDE.md` inside `Contents/Resources/`.
- Complete build scripts (`modernization/packaging/build_macos_release.sh`), Meson build definitions (`modernization/adapter/meson.build`), frozen schemas (`modernization/protocol/schemas/`), and pinned lockfiles (`Cargo.lock`, `pnpm-lock.yaml`) accompany every release tag.
