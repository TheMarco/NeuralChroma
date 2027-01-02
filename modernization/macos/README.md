# NeuralChroma Mac

**NeuralChroma Mac 1.8.0 build 1.8.4 · Suite 0.2.6** · Open an image and choose **Agent → Connect Agent…**. Copy the client setup, choose **Start Local MCP Server**, then ask your agent what layers it sees. Approve the request above the canvas. [Mac setup and permissions](https://themarco.github.io/NeuralCreativeSuite/guides/image/manual/#reference-mac-start-the-local-mcp-server)

**Provider tools since Neural Creative Suite 0.2.5** · Use **Create in Neural Hub…** from the Mac color dock or **Adobe Assets Hub → Swatches** on Windows and Linux. Review the image and open it as a new document. Your original stays open. Choose the provider account and review the inputs before you approve **Run once**. Each run may cost credits. If no file arrives, check the provider’s history before trying again.


## Neural Creative Suite · 1.8.0

The Mac version includes [Neural Hub](https://github.com/TheMarco/NeuralCreativeSuite). Choose **NeuralChroma → Manage Hub Connections…** to see providers or add an MCP server. In the color dock, choose **Create in Neural Hub…** to review a swatch or open a color card in a new tab. Installation requires a compatible Hub. The installer includes one and reuses a verified copy already on your Mac.

Try “How do I rotate an image?” or “How do I paint a gradient?” Ask also finds instructions for tools such as the Magic Wand. Ask searches the manual and walkthroughs offline. Choose **Show me** to follow a walkthrough. A manual answer shows the relevant passage directly.

The [shared guide system](../../guides/README.md) adds 20 offline guides. Click **Ask** and try “Why is my photo too yellow?” Choose **Show me** to find the white balance control in your edition. Neural Hub can optionally highlight a step with its local model. Choose **Stuck?** for a check you can try at the current step.

The public 1.7.3 downloads keep their current setup. Existing generation accounts stay in their editor. Keep a backup of your project when opening it in this version.

The native editor uses SwiftUI for the workspace and menus, AppKit for file panels and the clipboard, and Core Image on Metal for the canvas. Each tab owns a GIMP worker. [Engine.swift](Engine.swift) speaks the same [Protocol v1](../protocol/protocol-v1.md) used by the cross-platform host. No web view, JavaScript runtime or Rust host runs inside this app.

## Build and run

Use an Apple silicon Mac with Xcode, Python 3, Node for the shared version number, and the [native GIMP build dependencies](../packaging/WORKDAY.md). From the repository root, use an existing Meson build configured with `-Dmodernization-harness=true` and sanitizers off, or configure one as follows.

```sh
export MACOSX_DEPLOYMENT_TARGET=15.0
export PATH="/opt/homebrew/opt/gettext/bin:$PATH"
export PKG_CONFIG_PATH="/opt/homebrew/opt/libarchive/lib/pkgconfig:${PKG_CONFIG_PATH:-}"
meson setup _build-mac15 -Dmodernization-harness=true -Denable-console-bin=true \
  -Drelocatable-bundle=no -Dcheck-update=no -Djavascript=disabled -Dlua=false \
  -Dvala=disabled -Dgi-docgen=disabled -Dappdata-test=disabled -Dheadless-tests=disabled \
  -Dc_args="-I/opt/homebrew/opt/gettext/include -I/opt/homebrew/include" \
  -Dcpp_args="-I/opt/homebrew/opt/gettext/include -I/opt/homebrew/include" \
  -Dc_link_args="-L/opt/homebrew/opt/gettext/lib -L/opt/homebrew/lib" \
  -Dcpp_link_args="-L/opt/homebrew/opt/gettext/lib -L/opt/homebrew/lib"
```

If Homebrew libraries target newer systems, set `NC_MAC_RUNTIME_ARCHIVE` to the path of the unmodified `NeuralChroma-1.5.3-macos-arm64.tar.gz` used by Workday. The packager verifies the archive and uses its third-party libraries and modules. The worker, GIMP frameworks and SwiftUI editor build from this checkout.

```sh
bash modernization/packaging/build_macos_release.sh --swiftui _build-mac15
open "_build-mac15/swiftui/NeuralChroma Mac.app"
```

The build checks the deployment target and code signatures, launches the app with a clean profile, and runs [the Swift integration check](Tests/Smoke.swift) against the packaged worker. The app is ad hoc signed for local use. It has its own identifier, `org.neuralchroma.studio.swiftui`, and no automatic updater. The public release and Workday packaging commands keep their existing behavior.

## Edit a document

Open **Solstice** on the welcome screen, or open an XCF, PNG, JPEG, WebP or TIFF from Finder. Use **⇧⌘N** to add a transparent layer, **B** for Brush and **⌘Z** to undo. Press **⌘K** to find a tool or command. Compare with Original shows the opening image on the left and the current composite on the right.

**⌘S** saves an editable XCF. Imports and the example prompt for a destination. **⇧⌘E** exports a flattened PNG, JPEG, TIFF or WebP using the full document resolution. The on-screen preview is 8-bit sRGB. The worker retains the original editing precision.

Every 30 seconds the editor checks for unsaved revisions between operations and writes changed drafts to `~/Library/Application Support/org.neuralchroma.studio.swiftui/Recovery`. After an interruption, choose **Recover Interrupted Work** on the welcome screen. Save the recovered document to a new XCF. Changes since the last successful checkpoint can be lost.

## Workspace

The two-column toolbar stays on the left. Hover over a tool for its shortcut, or open the ellipsis at the bottom to see the full list. The bar above the canvas shows controls for the current tool. For example, Brush exposes size, hardness and opacity. Use **[** and **]** to change the brush size.

Click either overlapping color well to choose a color. **X** swaps foreground and background. **D** restores black and white. The three chips beneath the wells select Bucket Fill, Gradient and Eraser.

Color, Adjustments, Layers and History start on the right. Click a panel title to collapse it or the icon on the right of the title to move it to the other side of the canvas. The app remembers these choices. **⌥⌘I** toggles the panels while keeping the toolbar visible. Choose **View → Panels → Reset Panel Layout** to restore the defaults.

Drag an adjustment slider and release it to apply one undoable change. Adjusting an existing visible effect updates it in place. Expand an effect under the selected layer to fine-tune it, or use the eye and remove buttons beside it. Click a History entry to return to that point.

## Canvas navigation

| Gesture or key | Action |
| --- | --- |
| Two-finger scroll or mouse wheel | Pan the canvas. Shift-wheel pans horizontally. |
| Pinch or Option-scroll | Zoom around the pointer. |
| Space-drag, middle-button drag, or Hand (**H**) | Pan. Release Space to return to the current tool. |
| Zoom (**Z**) | Click to zoom in, Option-click to zoom out, or drag a rectangle to magnify an area. |
| Hold Space, then Command | Temporarily use Zoom. Add Option to zoom out. macOS may reserve Command-Space for Spotlight. |
| **⌘0** or double-click Hand | Fit the image in the window. |
| **⌘1** or double-click Zoom | Center the image at 100%. |
| Zoom field below the canvas | Enter a percentage from 1 to 3200 and press Return. |

Turn on **Zoom with mouse wheel** in Settings or in the Hand and Zoom controls to zoom with a stepped wheel. Option then pans with that wheel. Precise trackpad scrolling still pans. Each document remembers its own view while open.

## Using both editions

The native build covers core image editing, including layers and groups, masks, selections, painting, editable text, shapes, live effects and image transforms. The cross-platform edition still handles layered PSD/PSB interchange, AI Studio, Agent Hub, advanced color and print workflows, automation, video, and the full filter and tool libraries.

Choose **File → Save a Copy in Cross-Platform Editor…** to send a separate XCF to an installed copy of NeuralChroma. Changes in that copy are independent. Reopen it in NeuralChroma Mac to continue. For files that require a different importer, start with **File → Open Cross-Platform Editor…**.

## Local MCP for the native editor

The client runs the installed app executable with `--mcp-stdio`. The setup panel copies the path for this installation. Discovery works before a document opens. A tool call requires a running server and approval per client on the current tab. View access includes a scaled PNG and the first 256 layers. A client may forward these to its AI service. Switching or closing the tab revokes access. An edit already accepted by the worker can finish after Stop.

Call `neuralchroma_get_scene_graph` or `neuralchroma_get_preview`. Include the returned `version` in each edit. Use `tools/list` for the schemas. With editing access, the agent can create, duplicate, move, rename, hide or show layers, set opacity, add exposure, text and shapes, crop, rotate and flip. If a reply is lost, inspect the document before deciding whether to retry. Save and undo in the editor. File access, clipboard and paid provider actions are outside this interface.

Run `bash modernization/packaging/check_mac_agent.sh "/Applications/Neural Creative Suite/NeuralChroma Mac.app/Contents"` from the repository root to exercise the bridge with a temporary document and the installed worker.
