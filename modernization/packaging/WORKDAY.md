# Building Workday

Use an Apple silicon Mac with the Xcode command line tools, current stable Rust, Node 22 and pnpm 11. Start from a clean checkout on a macOS 15 runner for the release check. Use a fresh build directory when changing SDKs or deployment targets.

```sh
brew install meson ninja pkg-config gettext glib-networking babl gegl gexiv2 gtk+3 json-glib lcms2 libmypaint mypaint-brushes poppler librsvg appstream libarchive gobject-introspection pygobject3 py3cairo shared-mime-info iso-codes
bash modernization/packaging/build_workday.sh
```

The optional first argument is the path to a previously downloaded `NeuralChroma-1.5.3-macos-arm64.tar.gz`. Otherwise the script downloads that release from the project’s GitHub repository. The script checks its SHA-256 against the pinned value in `workday.py` and uses only third-party dylibs and babl/GEGL modules. The editor, native worker, libgimp libraries and Swift helper build from the checkout. Release packaging rejects a dependency that requires newer than macOS 15.0. Running the resulting app on macOS 15 is a separate compatibility check.

The script checks startup with a temporary profile and verifies the ad hoc signature. The output under `_build-ref/release/workday-*` includes the app, tour, examples, workflow guide and `Build.json` with source revision, tool versions and file hashes. SDK differences can affect the output bytes. This script does not publish, notarize, modify the installed application or create an automatic update.

Workday uses `org.neuralchroma.studio.workday` and a `channel-workday` subdirectory even with a shared configuration override. It ignores public releases. Keep the stable build and the Workday folder separate. Existing files from earlier local builds with the stable identifier remain in that original profile. Save copies of any wanted Local Versions or recovery files before switching. Avoid launching the older shared-profile Workday binary.
