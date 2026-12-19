# GIMP-next Worker Protocol v1

Binary-framed JSON-RPC over inherited `stdin` (requests) and `stdout` (responses). `stderr` is strictly reserved for GIMP/GEGL diagnostic logs and never carries protocol frames.

## Frame Format (Little-Endian)

```text
Offset  Size      Field
0       4 bytes   json_len (uint32 LE, max 4 MiB)
4       4 bytes   bin_len  (uint32 LE, max 32 MiB)
8       json_len  UTF-8 JSON payload
8+json  bin_len   Raw binary payload (0 bytes unless noted)
```

## Request Envelope

```json
{
  "protocol": 1,
  "requestId": "req-1",
  "command": "document.open",
  "session": "session-1",
  "document": "doc-1",
  "incarnation": 1,
  "baseRevision": 0,
  "arguments": {}
}
```

- The worker generates a UUID when negotiating a session without a caller-supplied ID. Custom IDs must fit a 128-byte JSON string budget after escaping so a compact response can preserve the full identity.
- `session`, `document`, `incarnation`, and `baseRevision` may be omitted for `session.ping` and `document.open`.
- Invalid `document` or `incarnation` returns `STALE_INCARNATION`.
- If `baseRevision >= 0` is supplied on a mutating command and differs from the document's current `revision`, returns `STALE_REVISION`.

## Response Envelopes

Success:
```json
{
  "protocol": 1,
  "requestId": "req-1",
  "ok": true,
  "session": "session-1",
  "workerMs": 4.12,
  "data": {}
}
```

Error:
```json
{
  "protocol": 1,
  "requestId": "req-1",
  "ok": false,
  "session": "session-1",
  "workerMs": 0.35,
  "error": {
    "code": "TARGET_LOCKED",
    "message": "Content locked: Subject mask",
    "target": "mask-12"
  }
}
```

Standard error codes: `TARGET_LOCKED`, `NO_ALPHA_CHANNEL`, `PROTECTED_DOCUMENT`, `IMPORTED_DOCUMENT`, `MISSING_TARGET`, `RESAMPLE_REQUIRED`, `STALE_ALIGNMENT`, `INVALID_TARGET`, `STALE_INCARNATION`, `STALE_REVISION`, `STALE_INTERACTION`, `STALE_SESSION`, `INVALID_ARGUMENT`, `INVALID_JSON`, `BUSY_INTERACTION`, `FRAME_TOO_LARGE`, `UNSUPPORTED_PROTOCOL`, `UNKNOWN_COMMAND`, `FAILED`.

## Snapshot Schema

```json
{
  "document": "doc-1",
  "incarnation": 1,
  "revision": 0,
  "path": "/abs/path/f0.xcf",
  "name": "f0.xcf",
  "imported": false,
  "width": 1024,
  "height": 768,
  "resolutionX": 300.0,
  "resolutionY": 300.0,
  "precision": "u8-non-linear",
  "colorProfile": {
    "name": "GIMP built-in sRGB",
    "isRgb": true,
    "isLinear": false,
    "isBuiltin": true
  },
  "selection": {
    "empty": true,
    "x": 0,
    "y": 0,
    "width": 0,
    "height": 0
  },
  "dirty": false,
  "dirtyCount": 0,
  "warnings": [],
  "compatibility": {
    "protectedOpen": false,
    "canDisplayFaithfully": true,
    "issues": []
  },
  "history": {
    "canUndo": false,
    "undoLabel": null,
    "canRedo": false,
    "redoLabel": null,
    "undoDepth": 0,
    "redoDepth": 0
  },
  "layers": [
    {
      "id": "layer-4",
      "name": "Subject",
      "kind": "layer",
      "mode": "normal",
      "offsetX": 180,
      "offsetY": 120,
      "width": 512,
      "height": 384,
      "opacity": 0.85,
      "visible": true,
      "lockContent": false,
      "hasAlpha": true,
      "hasMask": true,
      "maskId": "mask-5",
      "maskLockContent": false,
      "maskApplied": true,
      "showMask": false,
      "filters": [
        {
          "id": "filter-1",
          "name": "F0 Subject Blur",
          "operation": "gegl:gaussian-blur",
          "visible": true,
          "properties": {
            "stdDevX": 3.0,
            "stdDevY": 3.0
          }
        }
      ],
      "children": []
    }
  ]
}
```

- Item IDs derive from native GIMP IDs (`"layer-<gimp_item_id>"`, `"mask-<gimp_item_id>"`, `"filter-<gimp_drawable_filter_id>"`) so handles stay stable across reorders, snapshots, and undo/redo within a document incarnation.
- When an edit or gesture restores a blend mode preview, `data.restoredPreview` is true and `dirtyRegions` includes the restoration. A rejected command reports the same fields in `error.details`.
- `dirtyRegions` is an array of `{"x": int, "y": int, "width": int, "height": int}` in image coordinates captured from `GimpProjection::update` during the command.
- Editable text layers (`kind: "text"`) include `"text": { "content": string, "font": string, "fontSize": number, "colorHex": "#rrggbb" }`.
- Retained linked layers (`kind: "link"`) include `"link": { "path": string, "broken": bool, "scaleX": number, "scaleY": number, "originalWidth": int, "originalHeight": int }`.
- Vector paths appear in top-level `"paths": [{ "id": "path-<id>", "name": string, "visible": bool, "strokeCount": int, "anchorCount": int }]`.

## Supported Commands

Use `document.state` when a full snapshot exceeds the frame limit. It omits layer and selection data. Apply it only to the originating session, document and incarnation. A blank summary name or path can indicate an oversized string. Retain the cached value and use the save response’s `destPath` for a new destination.

Open, import and both XCF save commands accept `compact: true`. They also switch automatically to a compact reply when the full response would exceed 4 MiB. The returned `state` includes the same fields as `document.state`, including history depths. An open or import request ID must fit in 256 bytes after JSON escaping so the compact acknowledgement fits in 4 KiB. Use `projection.readRect` to render the canvas when the layer tree is unavailable.

| Command | Arguments | Response `data` (+ binary) |
|---|---|---|
| `session.ping` | `{}` | `{ pong: true, protocol: 1, gimpVersion }` |
| `session.inventory` | `{}` | `{ gimpVersion, geglVersion, bablVersion, gtkLinked: false, totalGeglOperations, codecs[], liveFilters[] }` |
| `session.commands` | `{}` | `{ protocol: 1, count, commands: [{ id, version, category, mutatesDocument, createsUndo, previewSupported, requiredGrants }] }` |
| `batch.resizeExport` | `{ inputPath, destPath, maxLongEdge?, format?, quality?, matteHex?, bitDepth?, dryRun? }` | `{ inputPath, destPath, dryRun, format, origWidth, origHeight, outWidth, outHeight, resized, upscaled: false, hadAlpha, matteApplied, bytes?, sourceProfile, sourcePrecision, warnings }` (isolated temporary `GimpImage`, never upscales, never disturbs open documents) |
| `document.create` | `{ name?, width, height, precision?, background?, resolutionX?, resolutionY? }` | `{ document, incarnation, revision, snapshot }` |
| `document.open` | `{ path, compact? }` | `{ document, incarnation, revision, snapshot }` or `{ compact: true, state, warnings }` |
| `document.importImage` | `{ path, compact? }` (`.png`, `.jpg`/`.jpeg`, `.webp`, `.tif`/`.tiff` via in-process GEGL) | `{ document, incarnation, revision, snapshot }` (`snapshot.imported: true`, `snapshot.path: ""`) or `{ compact: true, state, warnings }` |
| `document.exportImage` | `{ destPath, format: "png"\|"jpeg"\|"webp"\|"tiff", quality?, matteHex?, bitDepth? }` | `{ destPath, format, width, height, resolutionX, resolutionY, hasAlpha, bytes }` (atomic sibling temp + `fsync`, PNG/TIFF DPI metadata, view overlays excluded, dirty/undo unchanged) |
| `export.recipeRun` | `{ source: { kind: "document"\|"group"\|"layer", layerId? }, bounds?: { mode, x?, y?, width?, height? }, sampling?: "nearest"\|"linear"\|"cubic", trim?, outputs: [{ scale, destPath, format?, quality?, matteHex?, bitDepth? }] }` | `{ revision, outputs: [{ destPath, format, scale, width, height, bytes }] }` (strict ID binding returning `MISSING_TARGET`, case-insensitive collision check, isolated group render, zero document mutation) |
| `document.snapshot` | `{}` | `{ snapshot }` |
| `document.state` | `{}` | `{ document, incarnation, session, revision, dirty, path, name, width, height, history: { undoDepth, redoDepth } }` |
| `document.save` | `{ destPath?, expectedRevision?, compact? }` | `{ destPath, savedRevision, snapshot }` or `{ destPath, savedRevision, state }` (atomic sibling temp + `fsync`; blocks `PROTECTED_DOCUMENT` and `IMPORTED_DOCUMENT` without explicit new `destPath`; clears `dirty` for saved state) |
| `document.saveCopy` | `{ destPath, expectedRevision?, compact? }` | `{ destPath, savedRevision, snapshot }` or `{ destPath, savedRevision, state }` |
| `document.close` | `{}` | `{ closed: true }` |
| `image.setResolution` | `{ resolutionX, resolutionY }` (`1..=2400`) | `{ snapshot }` (pixels untouched) |
| `image.resizeCanvas` | `{ width, height, offsetX?, offsetY? }` (centers existing content if offsets omitted) | `{ snapshot, dirtyRegions }` |
| `image.crop` | `{ x, y, width, height, deletePixels?: bool }` (`deletePixels` defaults `false` = non-destructive canvas crop) | `{ snapshot, dirtyRegions }` |
| `image.histogram` | `{ scope?: "merged"\|"layer", layerId?, bins? }` (`16..=256`, default `64`) | `{ scope, bins, pixelCount, value, red, green, blue, precision }` (authoritative, excludes view overlays) |
| `color.sample` | `{ x, y, scope?: "merged"\|"layer", layerId?, radius? }` (`0..=10`) | `{ x, y, scope, radius, documentRgba, srgb8, srgbHex, outOfGamut, profile, precision }` (authoritative pre-quantization pixels, excludes view overlays) |
| `layer.create` | `{ name?, kind?: "layer"\|"group", fill?: "transparent"\|"white"\|"black", parentId?, position? }` | `{ layerId, snapshot, dirtyRegions }` |
| `layer.placeLinked` | `{ path, name?, x?, y? }` | `{ layerId, snapshot, dirtyRegions }` (native `GimpLinkLayer` retained asset) |
| `layer.setTransform` | `{ layerId, scaleX, scaleY, allowResample? }` | `{ snapshot, dirtyRegions }` (non-destructive retained matrix on `link` layers; `RESAMPLE_REQUIRED` on raster unless `allowResample: true`) |
| `layer.repairLink` | `{ layerId, path }` | `{ snapshot, dirtyRegions }` (replaces linked source preserving retained transform & offset) |
| `layer.duplicate` | `{ layerId }` | `{ layerId, snapshot, dirtyRegions }` |
| `layer.delete` | `{ layerId }` | `{ snapshot, dirtyRegions }` |
| `layer.rename` | `{ layerId, name }` | `{ snapshot, dirtyRegions }` |
| `layer.reorder` | `{ layerId, parentId?, position }` | `{ snapshot, dirtyRegions }` |
| `layer.setMode` | `{ layerId, mode }` | `{ snapshot, dirtyRegions }` |
| `layer.translate` | `{ layerId, dx, dy }` | `{ snapshot, dirtyRegions }` |
| `layer.alignCenter` | `{ layerId }` | `{ snapshot, dirtyRegions }` |
| `layer.addAlpha` | `{ layerId }` | `{ snapshot, dirtyRegions }` |
| `path.create` | `{ name?, points: [{ x, y, handleInX?, handleInY?, handleOutX?, handleOutY? }], closed? }` | `{ pathId, snapshot, dirtyRegions }` (native `GimpPath` persisted in XCF) |
| `path.delete` | `{ pathId }` | `{ snapshot, dirtyRegions }` |
| `path.toSelection` | `{ pathId, mode?: "replace"\|"add"\|"subtract"\|"intersect" }` | `{ snapshot, dirtyRegions }` |
| `path.stroke` | `{ pathId, layerId, colorHex?, lineWidth? }` | `{ snapshot, dirtyRegions }` |
| `layer.setVisibility` | `{ layerId, visible }` | `{ snapshot, dirtyRegions }` |
| `layer.setLockContent` | `{ layerId, component: "layer"\|"mask", locked }` | `{ snapshot, dirtyRegions }` |
| `layer.thumbnail` | `{ layerId, component: "layer"\|"mask", maxSize? }` | `{ layerId, component, width, height, stride, format: "RGBA8", revision }` + **raw RGBA8 binary payload** |
| `text.create` | `{ content, font?, fontSize?, colorHex?, x?, y?, name? }` | `{ layerId, snapshot, dirtyRegions }` (single undo step, native `GimpTextLayer`) |
| `text.update` | `{ layerId, content?, font?, fontSize?, colorHex? }` | `{ snapshot, dirtyRegions }` (keeps `GimpTextLayer` live & editable) |
| `select.rect` | `{ x, y, width, height, mode?: "replace"\|"add"\|"subtract"\|"intersect", feather? }` | `{ snapshot, dirtyRegions }` |
| `select.contiguous` | `{ layerId?, x, y, threshold?, sampleMerged?, antialias?, mode? }` | `{ snapshot, dirtyRegions }` |
| `select.all` | `{}` | `{ snapshot, dirtyRegions }` |
| `select.clear` | `{}` | `{ snapshot, dirtyRegions }` |
| `select.invert` | `{}` | `{ snapshot, dirtyRegions }` |
| `select.maskBackground` | `{ layerId }` | `{ maskId, snapshot, dirtyRegions }` (1 undo step: inverted selection → mask + clears selection) |
| `mask.add` | `{ layerId, init?: "white"\|"black"\|"alpha" }` | `{ maskId, snapshot, dirtyRegions }` |
| `mask.delete` | `{ layerId, apply?: bool }` | `{ snapshot, dirtyRegions }` |
| `mask.setShow` | `{ layerId, show: bool }` | `{ snapshot, dirtyRegions }` |
| `mask.setDisabled` | `{ layerId, disabled: bool }` | `{ snapshot, dirtyRegions }` |
| `opacity.begin` | `{ layerId }` | `{ gestureId, baseline }` |
| `opacity.update` | `{ gestureId, opacity }` | `{ gestureId, opacity, dirtyRegions }` |
| `opacity.cancel` | `{ gestureId }` | `{ gestureId, canceled: true, snapshot, dirtyRegions }` |
| `opacity.commit` | `{ gestureId }` | `{ gestureId, committed: bool, snapshot, dirtyRegions }` |
| `paint.begin` | `{ tool?: "brush"\|"eraser"\|"pencil"\|"clone"\|"heal", layerId, component: "layer"\|"mask", brushSize, hardness, pressureToOpacity, colorHex?, sourceX?, sourceY?, sourceLayerId?, aligned?, sampleMerged?, coords: { x, y, pressure, xtilt?, ytilt? } }` | `{ strokeId, dirtyRegions }` (`eraser` on layer without alpha returns `NO_ALPHA_CHANNEL`; `clone`/`heal` require valid `sourceX`/`sourceY`) |
| `paint.append` | `{ strokeId, points: [{ x, y, pressure, xtilt?, ytilt?, timeMs }] }` | `{ strokeId, dirtyRegions }` |
| `paint.cancel` | `{ strokeId }` | `{ strokeId, canceled: true, snapshot, dirtyRegions }` |
| `paint.commit` | `{ strokeId }` | `{ strokeId, committed: true, snapshot, dirtyRegions }` |
| `filter.previewBegin` | `{ layerId, operation: "gegl:gaussian-blur"\|"gegl:exposure"\|"gegl:levels"\|"gegl:unsharp-mask"\|"gimp:curves", name?, properties? }` | `{ previewId, dirtyRegions }` |
| `filter.previewUpdate` | `{ previewId, properties? }` | `{ previewId, dirtyRegions }` |
| `filter.previewAbort` | `{ previewId }` | `{ previewId, aborted: true, snapshot, dirtyRegions }` |
| `filter.commitLive` | `{ previewId }` | `{ previewId, filterId, snapshot, dirtyRegions }` |
| `filter.revise` | `{ layerId, filterId, properties? }` | `{ filterId, snapshot, dirtyRegions }` |
| `filter.setVisible` | `{ layerId, filterId, visible }` | `{ filterId, snapshot, dirtyRegions }` |
| `filter.remove` | `{ layerId, filterId }` | `{ filterId, snapshot, dirtyRegions }` |
| `history.undo` | `{}` | `{ snapshot, dirtyRegions }` |
| `history.redo` | `{}` | `{ snapshot, dirtyRegions }` |
| `assist.capturePatch` | `{ cropPath, maskPath, scope?: "merged"\|"layer", layerId?, padding? }` (`0..=256`, requires selection) | `{ revision, incarnation, scope, layerId, bounds, selectionBounds, cropPath, maskPath, patchSha256, sourcePrecision, convertedTo8BitSrgb }` (read-only, zero history mutation, excludes `showMask`) |
| `assist.insertCandidate` | `{ candidatePath, maskPath, x, y, width, height, name?, sourceLayerId?, expectedRevision?, allowStalePlacement? }` | `{ layerId, maskId, placedAboveDeletedSource, snapshot, dirtyRegions }` (1 undo step; rejects stale revision with `STALE_ALIGNMENT` unless `allowStalePlacement: true`; offline undo/redo from native storage) |
| `projection.readRect` | `{ x, y, width, height, scale? }` | `{ revision, x, y, width, height, scale, stride, format: "RGBA8" }` + **raw RGBA8 binary payload** (`height * stride` bytes; `scale` in `(0.05..1.0]`) |
