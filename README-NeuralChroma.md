# NeuralChroma — The AI-Age Image Studio (1.8.0)

**Neural Creative Suite 0.2.5** · Use **Create in Neural Hub…** from the Mac color dock or **Adobe Assets Hub → Swatches** on Windows and Linux. Review the image and open it as a new document. Your original stays open. Choose the provider account and review the inputs before you approve **Run once**. Each run may cost credits. If no file arrives, check the provider’s history before trying again.


## Neural Creative Suite · 1.8.0

[Download for Apple silicon](https://github.com/TheMarco/NeuralCreativeSuite/releases/download/v0.2.5/Install-NeuralChroma-Mac-1.8.0-macOS-arm64.zip) · [Install with Neural Hub](https://themarco.github.io/NeuralCreativeSuite/#downloads)

The Mac version includes [Neural Hub](https://github.com/TheMarco/NeuralCreativeSuite). Choose **NeuralChroma → Manage Hub Connections…** to see providers or add an MCP server. In the color dock, choose **Create in Neural Hub…** to review a swatch or open a color card in a new tab. Installation requires a compatible Hub. The installer includes one and reuses a verified copy already on your Mac.

Try “How do I rotate an image?” or “How do I paint a gradient?” Ask also finds instructions for tools such as the Magic Wand. Ask searches the manual and walkthroughs offline. Choose **Show me** to follow a walkthrough. A manual answer shows the relevant passage directly.

The [shared guide system](guides/README.md) adds 20 offline guides. Click **Ask** and try “Why is my photo too yellow?” Choose **Show me** to find the white balance control in your edition. Neural Hub can optionally highlight a step with its local model. Choose **Stuck?** for a check you can try at the current step.

The standalone 1.7.3 downloads below keep their current setup. Existing generation accounts stay in their editor. Keep a backup of your project when opening it in this version.

**NeuralChroma** (*The AI-Age Image Studio*) is a modern, Apple Pro / Lightroom-crafted desktop image studio built directly on the authoritative **GNU GIMP 3.2.8** image-editing engine (`upstream/gimp-3.2.8`, with changes in `app/paint/gimpbrushcore.{c,h}` and `app/paint/gimppaintcore.{c,h}`).

## Using NeuralChroma 1.7

The [everyday editing guide](modernization/everyday-workflows.md) covers 30 workflows including Save As, editable masks, custom shortcuts and retouching on a blank layer.

Press **F1** and choose [What’s new in 1.7](docs/manual/MANUAL.md#everyday) for step-by-step instructions. [What’s new in 1.6](docs/manual/MANUAL.md#workday) covers the example files, shared sources, clipboard, indexed color, brushes, web slices and video. Check the [Photoshop compatibility reference](docs/manual/MANUAL.md#photoshop-compatibility) before exchanging files. Keep an editable XCF master.

## License — GNU GPLv3+ (`GPL-3.0-or-later`)

As a fork and derivative work of GNU GIMP 3.2.8, **NeuralChroma** is free software licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)**.
- Full license text: [`COPYING`](COPYING) and [`LICENSE`](LICENSE)
- Third-party attributions, modification notice (December 2026), and Bill of Materials: [`modernization/packaging/THIRD_PARTY_NOTICES.md`](modernization/packaging/THIRD_PARTY_NOTICES.md)
- Upstream credit: Spencer Kimball, Peter Mattis, and the GNU GIMP Development Team. NeuralChroma is an independent community project and is not endorsed by the GIMP project or the GNOME Foundation.

## Highlights

- **Universal AI & MCP Studio (`stdio` + Streamable HTTP / SSE)** — Connect **Hedra**, **Magnific / Freepik**, **Higgsfield**, **Scenario**, **Fal.ai**, **Replicate**, local **ComfyUI**, or any custom MCP server via quick-add templates or pasting standard `mcpServers` JSON. Automatically discovers `tools/list` schemas into dynamic studio forms with 1-click **Canvas Source Binders** (*Full Canvas*, *Active Layer*, *Selection Crop*, *Selection Mask*, *Disk File*), registers every discovered tool inside the **`⌘K` Command Palette**, and returns generated images non-destructively as a **New Layer**, **Masked Layer at Selection**, or **New Document**.
- **Zero-GTK Persistent GIMP 3.2.8 C Worker** exposes 174 native Protocol v1 commands plus four host-side Vision commands. It supports XCF up to 32-bit float, and layered PSD/PSB interchange at 8, 16 and 32 bits. See [Photoshop workflow coverage](modernization/photoshop-workflow-coverage.md) for editable features and limits.
- **60 FPS WebGL2 Studio Viewport** with interactive bounding-box resize & corner rotation handles, pixel-alpha hit-testing, direct on-canvas live typography editing, Freehand Lasso (`L`), and WebGL2 `SCISSOR_TEST` Before/After Split-Screen Wipe (`\`).
- **Pro Color Studio** with continuous 360° Hue Wheel + live harmony pins, 2D Spectrum Box, multi-space tonal gradient sliders (`OKLCH`, `HSB`, `RGB`, `HSL`, `CMYK`), split before/after comparison, WCAG contrast badge, and Cinema / Studio / Portrait / UI Pro / Saved swatch libraries.
- **10 Live Non-Destructive GEGL Effects** (`Exposure`, `White Balance`, `Hue & Chroma`, `Shadows & Highlights`, `Tone Curve`, `Levels`, `Gaussian Blur`, `Drop Shadow`, `Sharpen`, `Lens Vignette`) with Lightroom color-graded sliders.
- **Parametric Re-Editable Shapes** (`gimp-next-shape-v1` XCF parasite), drag-and-drop Layer Tree with group nesting, live Blend-Mode hover preview, and a clickable Visual Undo/Redo History Timeline.

## Build & Verify (macOS Apple Silicon)

```bash
# 1. Run full Meson modernization test suite
meson test -C _build-ref --suite modernization

# 2. Run Rust Tauri host & MCP integration test suite
cargo test --locked --manifest-path modernization/desktop/src-tauri/Cargo.toml

# 3. Run frontend checks
(cd modernization/desktop && pnpm install --frozen-lockfile && pnpm test && pnpm build)

# 4. Build, sign & verify standalone NeuralChroma.app + SHA256SUMS + BOM
bash modernization/packaging/build_macos_release.sh _build-ref
```

## Workday on an Apple silicon Mac

Follow the [clean build instructions](modernization/packaging/WORKDAY.md). The local build is separately identified and does not use the stable updater. Its [guided tour](modernization/fixtures/workday/Start-Here.md), sample documents and [Photoshop examples](modernization/fixtures/photoshop-returned/README.md) are versioned with the code.
