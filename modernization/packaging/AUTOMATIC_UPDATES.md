# Shipping automatic updates

The first release containing this updater is a one-time manual upgrade for users on older versions. Publish subsequent stable releases under a new `vMAJOR.MINOR.PATCH` tag in `TheMarco/NeuralChroma`. Keep the tag, Cargo package version, Tauri configuration, frontend version and Mac packaging version aligned.

## One-time setup for maintainers

The desktop binary embeds [the Ed25519 public key](../desktop/src-tauri/update-key.pub). Back up the matching private PEM from `~/.config/neuralchroma/update-signing-key.pem` in secure storage. Never put it in source control, a release asset, build logs or a client bundle. Losing it breaks the update chain for existing clients. Distribute a replacement key through a release signed by the old key before retiring it.

For CI, set the Actions repository secret `NEURALCHROMA_UPDATE_KEY` to the full multiline PEM. Restrict publishing and access to signing secrets to trusted release maintainers. A trusted maintainer can configure the secret from the key file without printing its contents.

```sh
gh secret set NEURALCHROMA_UPDATE_KEY --repo TheMarco/NeuralChroma < "$HOME/.config/neuralchroma/update-signing-key.pem"
```

For Mac signing in CI, configure `APPLE_CERTIFICATE_P12_BASE64`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID` and `APPLE_APP_SPECIFIC_PASSWORD`. The workflow uses the NeuralChroma Developer ID team, imports the certificate into a temporary keychain, notarizes the app and DMG, and removes the keychain. Without the Apple certificate, replace the draft Mac artifacts with the locally notarized files and matching signature before publishing. Without the update key, the workflow creates a manual-download draft and prints a warning.

## Release checklist

1. Run [the release workflow](../../.github/workflows/release-cross-platform.yml) for the new tag. The signing job reads the final artifacts and creates a small `.update.json` file alongside each eligible package.
2. Verify the draft contains each package and its matching signature file. Keep their names and bytes unchanged. If an artifact changes, sign it again and update the checksums. A DMG or Linux Debian package on its own only supports manual downloads.
3. Publish the finished draft as the latest stable release. The app checks GitHub Releases and only queues a strictly newer version with both files present. Installation waits for a normal quit, after document handling. A failed installation leaves that version available for explicit retry.

| Installation | Signed asset for version X.Y.Z |
| --- | --- |
| macOS Apple silicon | `NeuralChroma-X.Y.Z-macos-arm64.tar.gz` containing the stapled `NeuralChroma.app` |
| Linux x86_64 AppImage | `NeuralChroma_X.Y.Z_amd64.AppImage` |
| Windows x64 NSIS | `NeuralChroma_X.Y.Z_x64-setup.exe` |
| Windows x64 MSI | `NeuralChroma_X.Y.Z_x64_en-US.msi` |

Each signature covers the exact package name, size and SHA-256 digest. The app constructs the name and GitHub download path from its own installation type and the release version. It rejects mismatched signatures, truncated downloads and files over 1 GiB. The Mac client also verifies the app identity, signing team, version, minimum OS and Gatekeeper assessment. Windows uses the installed package type and waits for the editor process to exit. Managed or read-only machines may require permission or manual installation.

## Local releases

The release script reads the version from `tauri.conf.json`. Keep the regular desktop Cargo package, lockfile and frontend versions identical. The isolated test build adds a `-workday.N` suffix to that version.

On a newer Apple silicon development Mac, set `NC_MAC_RUNTIME_ARCHIVE` to the pinned 1.5.3 macOS arm64 tarball if Homebrew dependencies exceed the deployment target. Use the same pkg-config paths as Meson. This option takes only verified third-party runtime libraries and modules from the archive. The app, worker, helper and GIMP libraries come from the current build. The release manifest records headers, linked and packaged versions and module load checks.

The existing Mac build script signs the final archive when `APPLE_SIGNING_IDENTITY`, `APPLE_NOTARY_PROFILE` and the update key are available. Upload the resulting `.tar.gz.update.json` alongside the notarized archive and DMG. To sign other final release packages locally, run the signer from the repository root with their paths.

```sh
node modernization/packaging/sign_update.mjs dist/*.AppImage dist/*-setup.exe dist/*.msi
```

For a local rehearsal, put a copy of `update-key.pub` beside a signed Mac archive and its manifest in a temporary directory. Set `NC_TEST_RELEASE` to its absolute path and `NC_TEST_VERSION` to the release version without the leading `v`. Run `cargo test --lib update_signed_mac_rehearsal -- --ignored` in `modernization/desktop/src-tauri`. The test swaps only disposable directories.

Only new independent distributions creating their first key should use `node modernization/packaging/sign_update.mjs --init`. It refuses to replace existing keys.
