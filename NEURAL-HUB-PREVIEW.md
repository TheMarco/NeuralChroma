# NeuralChroma Mac 1.8.0 · Neural Creative Suite preview

The [preview source](https://github.com/TheMarco/NeuralChroma/tree/codex/neural-hub-preview) adds a shared Neural Hub menu and an offline guide. The [published 1.7.3 installers](https://github.com/TheMarco/NeuralChroma/releases/tag/v1.7.3) keep their independent setup. This preview has no public binary release.

## Try the Mac preview

1. Back up your project and close earlier pilot builds. Use an Apple silicon Mac with macOS 15 or later for this local package. It has a development signature. Keep your regular installation.
2. Open **Install NeuralChroma Mac**. Choose **Install Both** if Neural Hub is missing. Setup verifies and reuses a compatible Hub. Canceling the required step cancels the editor installation. The pilot apps go in **Home → Applications → Neural Hub Pilot**.
3. In the application menu next to the Apple logo, choose **Manage Hub Connections…**. Pick **Connect…** beside any listed provider or **Add MCP Server** for your own endpoint. Hub starts offline and asks before going online. **Help → Neural Hub Help** works offline.

In the color dock, choose **Create in Neural Hub…**. Select a palette role for your foreground color or review a 512 × 512 sRGB PNG in a new tab. The original image stays open.

## Shared Help development build

This worktree adds **Ask NeuralChroma** on top of the pilot. Choose **Help → Ask NeuralChroma** on Mac or **Ask** beside the app icon in the portable build. **Show me** reveals the relevant controls for tasks such as adjusting exposure, working with layers and exporting. The built-in book works before Hub model setup. Each editor has a separate Local AI switch. [Guide basics, privacy and build checks](guides/README.md)

## Compatibility and rollback

The Hub keeps sign-ins for the current session. Connecting lets you inspect a provider’s tools. Only compatible actions appear in the editor. Existing accounts and paid actions remain in their original apps. To return to the published version, quit the pilot, open the regular editor and use your project backup. Leave Hub in place if another pilot editor uses it. Rerun setup to repair a missing Hub.

The desktop source includes a compatibility check for the existing catalog. It leaves provider accounts and recipes in place. Windows and Linux require separate native builds. This preview kit contains Mac installers only.

Build from the [Hub 0.2.0 instructions](https://github.com/TheMarco/Neural-Hub/blob/main/docs/HANDOFF.md) with the matching SDK and editor branches. See [Using Neural Hub](https://github.com/TheMarco/Neural-Hub/blob/main/docs/Using%20Neural%20Hub.md) for instructions on sharing results between apps.
