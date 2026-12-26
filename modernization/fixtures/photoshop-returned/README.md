# Photoshop interchange samples

These are the 12 small outputs from the local Photoshop 28.1 checks described in the [workflow guide](../../photoshop-workflow-coverage.md). They include the title edited in Photoshop, a PSB saved back as PSD, editable adjustments and filters, HDR, an artboard, compound masks, mixed type, vector and spot data, and four CMYK and Lab plate examples. They are test artwork. Do not replace them with customer documents.

Run `cargo test --locked --lib -- real_worker_tests::interchange::` from `modernization/desktop/src-tauri` with `GIMP_NEXT_WORKER_BIN` set to the absolute path of the compiled worker. Tests read these files directly. A missing file fails the test.

To repeat the external step, set `NC_INTERCHANGE_DIR` to an empty scratch directory for the test run. Open the generated documents in Photoshop, change the shared-object example’s title to “Edited in Photoshop”, and save layered copies under the corresponding names here. Use PSD for the large-document example. Review and compare the new files before replacing fixtures. The variable controls outgoing samples only. The automated check reads saved files and does not launch Photoshop or assert pixel equivalence.
