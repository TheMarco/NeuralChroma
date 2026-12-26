# Building Workday

Use an Apple silicon Mac with the Xcode command line tools, current stable Rust, Node 22 and pnpm 11. Start from a clean checkout on a macOS 15 runner for the release check. Use a fresh build directory when changing SDKs or deployment targets.

```sh
brew install meson ninja pkg-config gettext glib-networking babl gegl gexiv2 gtk+3 json-glib lcms2 libmypaint mypaint-brushes poppler librsvg appstream libarchive gobject-introspection pygobject3 py3cairo shared-mime-info iso-codes
bash modernization/packaging/build_workday.sh
```

The optional first argument is the path to a previously downloaded `NeuralChroma-1.5.3-macos-arm64.tar.gz`. Otherwise the script downloads that release from the project’s GitHub repository. The script checks its SHA-256 against the pinned value in `workday.py` and uses only third-party dylibs and babl/GEGL modules. The editor, native worker, libgimp libraries and Swift helper build from the checkout. Release packaging rejects a dependency that requires newer than macOS 15.0. Running the resulting app on macOS 15 is a separate compatibility check.

The build compares the libraries linked by the worker and rebuilt GIMP frameworks against the packaged versions. It rejects unknown mismatches. The pinned runtime contains newer Pango and libarchive builds than the development versions used on the local build machine. The only permitted differences are the exact pairs in `workday_runtime.py`. Their Mach-O current versions are distinct from the upstream version numbers. The build also opens every GEGL and babl module with immediate symbol binding and checks GEGL’s module ABI against the installed header. This verifies loading, without exercising every operation.

The script checks startup with a temporary profile and verifies the ad hoc signature. The output under `_build-ref/release/workday-*` includes the app, tour, examples, workflow guide and `Build.json` with source revision, tool and Meson development versions, linked and packaged library versions, loaded modules and file hashes. SDK differences can affect the output bytes. This script does not publish, notarize, modify the installed application or create an automatic update.

Workday uses `org.neuralchroma.studio.workday` and a `channel-workday` subdirectory even with a shared configuration override. It ignores public releases. Keep the stable build and the Workday folder separate. Existing files from earlier local builds with the stable identifier remain in that original profile. Save copies of any wanted Local Versions or recovery files before switching. Avoid launching the older shared-profile Workday binary.

## Updating the manual

Edit the chapters and index under `modernization/desktop/src/data/manual*.ts`. Edit the workflow table in [Photoshop workflow coverage](../photoshop-workflow-coverage.md). From the repository root, run `node modernization/packaging/generate_manual_docs.mjs` before committing those changes. It generates `manualCompatibility.json` for F1 Help, writes the HTML and Markdown editions to `docs/manual/` and `website/manual/`, and updates the manual counts on the homepage. Keep the chapter and section IDs stable so links into the manual continue to work.

## Focused verification

After the build, run these from the repository root. The native checks cover resaved Photoshop documents, generated PSD/ABR/ATN examples, link packaging, profile isolation and movie output. The FFmpeg render is an explicit integration test. Normal Rust runs mark it ignored. Both macOS CI and release builds install FFmpeg and ffprobe and require the render to pass.

```sh
export GIMP_NEXT_WORKER_BIN="$PWD/_build-ref/modernization/adapter/gimp-next-worker"
export GIMP_NEXT_REQUIRE_WORKER=1
python3 modernization/tests/test_workday_large_link.py "$GIMP_NEXT_WORKER_BIN"
(cd modernization/desktop/src-tauri && bash check-format.sh && cargo clippy --locked --lib --features workday)
(cd modernization/desktop/src-tauri && cargo test --locked --features workday --lib -- real_worker_tests::interchange:: generated_interchange local_versions_and_link_package project::tests:: build_profile_respects update_respects movie:: movie_process:: exfat_exclusive_create)
(cd modernization/desktop/src-tauri && cargo test --locked --lib -- --ignored --exact movie::tests::movie_trim_dissolve_mix_and_protect_existing)
(cd modernization/desktop && pnpm lint && pnpm test src/__tests__/movieProgress.test.tsx src/__tests__/softwareUpdates.test.tsx src/__tests__/workdayTools.test.tsx)
```

The macOS CI workflow also rebuilds the worker with `-Dmodernization-sanitize-worker=true` and runs `m1-worker-protocol`, `m4-acceptance` and `v121-regressions` plus the slice, HDR and large-link checks. The large-link check compares XCF sizes with one and four instances, removes the last reference, undoes that edit and reopens the shared source offline. Keep sanitizer builds separate from release bundles.
