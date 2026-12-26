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
      "hasFilterMask": true,
      "filterMaskVersion": "623ff6e7-7562-4d5a-9f98-89fc7c1dbee4",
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
          "blendMode": "multiply",
          "opacity": 0.6,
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
- Embedded Smart Objects (`kind: "layer"`) include `smartObject: { id, version, format, sourceWidth, sourceHeight }`. The layer ID identifies an instance. The Smart Object ID identifies a shared source within one document. Source edits require a matching version. The content lock protects the rendered preview while allowing movement and resizing.
- Retained linked layers (`kind: "link"`) include `"link": { "path": string, "broken": bool, "scaleX": number, "scaleY": number, "originalWidth": int, "originalHeight": int }`.
- Vector paths appear in top-level `"paths": [{ "id": "path-<id>", "name": string, "visible": bool, "strokeCount": int, "anchorCount": int }]`.

## Supported Commands

Snapshots expose named `alphaChannels` with id, name, visible and locked fields. Selection operations accept `replace` (default), `add`, `subtract` or `intersect`. Set `paint.begin.maskTarget` to `selection` or a document channel id to direct brush, pencil or eraser strokes to mask coverage. The optional `projection.readRect` argument `maskView: { channelId, grayscale, opacity }` returns an overlay or grayscale samples without modifying image data. Opacity ranges from 0 to 1. At 16 bits only grayscale is available. Refresh mask tiles after edits even when the projection has no dirty regions.

Channel blend sources use `{document?, incarnation?, revision?, layerId?, channel, invert?}`. Supplying a document requires the exact incarnation, revision and canvas size. A missing layer ID means the merged projection. Supported channels are red, green, blue, gray, alpha, layer mask (`mask`), selection, a saved channel ID, and RGB (`rgb`) for Apply Image. Blend modes are normal, multiply, screen, overlay, darken, lighten, difference, exclusion, soft-light, hard-light, add and subtract. Opacity is 0–1. Add and subtract use scale 1–2 and offset −255 to 255.

A fill config has `kind` (solid, gradient or pattern), two hex colors `color` and `color2`, gradient `style` (linear or radial), clockwise `angle` in degrees, `scale` in percent and `pattern` (checker, stripes, dots or image). Gradients support 2–32 sorted `{position,hex}` stops. An image pattern requires `tile: {name,width,height,rgba}` up to 512 pixels per side. For edits, read the bytes with `layer.fillTile` and combine them with `fillSource.tile` metadata.

`select.edge` uses document coordinates and the visible image. For `quick` or `refine` pass 1–4096 points and a brush size of 1–1000. For `object` pass a click or two box corners. A base64-encoded U8 coverage map up to 1536 × 1536 may specify a detected instance. Quick and object selections accept the four standard combine modes and tolerance 0–120. Both `refine` and `hair` require a selection and accept radius 1–96. Hair refinement covers the full boundary. Magnetic Lasso uses the snapped path with `select.lasso`.

An optional `brushPreset` on `paint.begin` supplies `sampled` and `pressureSize` booleans,
`spacing` in tip diameters (0.02–4), `angle` in degrees (−360–360), `roundness` (5–100%),
`scatter` (0–1000%), `sizeJitter` and `opacityJitter` (0–100%). For a sampled tip, send
`width` and `height` (1–1024 each) and a base64 `mask` containing one coverage byte
per pixel in row order (0 transparent, 255 opaque). A generated tip uses the stroke's
hardness. Pressure mapping for opacity remains on the stroke. Replicas reuse the preset.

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
| `document.layerComp` | `{ action, name?, compId?, visibility?, position?, appearance? }` | Create, update, rename, apply or delete an XCF layer comp. Returns `{ snapshot, dirtyRegions, compId?, missingLayers? }`. Records are listed in `snapshot.layerComps`. |
| `image.applyImage` | `{ source, target, layerId?, preserveTransparency?, blend?, opacity?, scale?, offset? }` | Blend into layer pixels, an existing mask or a saved channel through the selection. Returns `{ snapshot, dirtyRegions }`. |
| `image.calculations` | `{ source, second, target, name?, blend?, opacity?, scale?, offset? }` | Write a single-channel result to `selection` or a `new` named channel. Returns `{ snapshot, dirtyRegions, channelId? }`. |
| `layer.fillSource` | `{ action, layerId?, config?, name?, useSelection? }` | Create above the anchor, edit or rasterize an XCF fill. Returns `{ layerId, snapshot, dirtyRegions }`. The layer retains its mask. |
| `layer.fillTile` | `{ layerId }` | Read a fill’s embedded tile as `{ rgba }` with tightly packed RGBA8 base64 data. |
| `document.historySnapshot` | `{ action: "create"\|"rename"\|"delete", name?, snapshotId? }` | `{ snapshotId?, snapshot }`. Session-only layered sources appear in `snapshot.historySnapshots`. Managing sources leaves revision and undo unchanged. |
| `layer.retouch` | `{ kind, layerId, snapshotId?, source?, points?, size?, opacity?, hardness?, dx?, dy?, adaptation? }` | `{ snapshot, dirtyRegions }`. For `patch` the drag offset points from the selection to the sample. For `history` pass 1–4096 canvas points, size in pixels and a layer or merged snapshot source. Opacity, hardness and tone adaptation range from 0 to 1. Whole-layer `restore` ignores selection. |
| `layer.applyRetarget` | `{ kind, layerId, path, width, height, dx?, dy?, resizeCanvas? }` | Host file operation bound to the captured revision. `move` reads a repaired RGBA8 plane and shifts the original selected pixels. `scale` reads a little-endian u32 source index per output pixel and remaps both layer and mask. Each returns `{ snapshot, dirtyRegions }` in one undo step. |
| `document.duplicate` | `{ snapshotId? }` | `{ document, incarnation, revision, snapshot }` for a new unsaved document |
| `smart.convert` | `{ layerIds, name? }` adjacent layers with one parent | `{ layerId, snapshot, dirtyRegions }` with layer `smartObject: { id, version, format, sourceWidth, sourceHeight }` |
| `document.openSmart` | `{ layerId }` for an embedded XCF | `{ document, incarnation, revision, snapshot }` for the contents tab |
| `smart.apply` | `{ objectId, version, sourceDocument, sourceIncarnation, sourceRevision, replace? }` bound to parent | `{ instances, version, snapshot, dirtyRegions }`. Updates shared instances atomically. Replace embeds a copy without marking its source clean. |
| `smart.copy` | `{ layerId }` | `{ layerId, snapshot, dirtyRegions }` for an independent copy. Ordinary duplicate shares the source. |
| `smart.resize` | `{ layerId, width, height, offsetX?, offsetY? }` | `{ layerId, snapshot, dirtyRegions }`. XCF sources render at the requested size. |
| `smart.rasterize` | `{ layerId }` | `{ layerId, snapshot, dirtyRegions }` for editable pixels |
| `smart.attach` | `{ layerId, path, objectId, version, format, sourceWidth, sourceHeight }` | `{ snapshot, dirtyRegions }`. Imports an embedded PSD, PSB, PNG or JPEG up to 32 MiB. |
| `smart.bytes` | `{ layerId }` (internal binary read) | `{ format }` and the original embedded bytes for imported sources |
| `layer.copyFromDocument` | `{ sourceDocument, sourceIncarnation, sourceRevision, layerIds }` bound to the destination | `{ layerId, snapshot, dirtyRegions }` |
| `image.trim` | `{ mode?: "transparent"\|"top-left"\|"bottom-right" }` | `{ snapshot, dirtyRegions }` |
| `image.setColorTable` | `{ colors }` (exactly one #RRGGBB per indexed slot) | `{ snapshot, dirtyRegions }` |
| `select.save` | `{ name }` for a new channel or `{ channelId, operation? }` for an existing one | `{ channelId, snapshot, dirtyRegions }` |
| `select.load` | `{ channelId, operation?, invert? }` | `{ channelId, snapshot, dirtyRegions }` |
| `channel.manage` | `{ action, channelId?, name? }` for create, rename, duplicate, invert or delete | `{ channelId?, snapshot, dirtyRegions }` |
| `channel.fromPng` | `{ name, path }` for a full-canvas grayscale PNG | `{ channelId, snapshot, dirtyRegions }` |
| `select.reselect` | `{}` when `selection.canReselect` is true | `{ snapshot, dirtyRegions }` |
| `select.refine` | `{ mode, radius }` for grow, shrink, feather, smooth or border (1–200 px), or `{ mode: "transform", width, height, angle?, offsetX?, offsetY? }` | `{ snapshot, dirtyRegions }` |
| `export.estimateSize` | Export settings without a destination, plus optional `preview` for PNG-8 | `{ bytes, format, width, height, colors?, original?, indexed? }` |
| `document.exportImage` | `{ destPath, format: "png8"\|"png"\|"jpeg"\|"webp"\|"tiff", quality?, matteHex?, bitDepth? }` | `{ destPath, format, width, height, resolutionX, resolutionY, hasAlpha, bytes }` (atomic sibling temp + `fsync`, PNG/TIFF DPI metadata, view overlays excluded, dirty/undo unchanged) |
| `export.recipeRun` | `{ source: { kind: "document"\|"group"\|"layer", layerId? }, bounds?: { mode, x?, y?, width?, height? }, sampling?: "nearest"\|"linear"\|"cubic", trim?, outputs: [{ scale, destPath, format?, quality?, matteHex?, bitDepth? }] }` | `{ revision, outputs: [{ destPath, format, scale, width, height, bytes }] }` (strict ID binding returning `MISSING_TARGET`, case-insensitive collision check, isolated group render, zero document mutation) |
| `document.snapshot` | `{}` | `{ snapshot }` |
| `document.state` | `{}` | `{ document, incarnation, session, revision, dirty, path, name, width, height, history: { undoDepth, redoDepth } }` |
| `document.save` | `{ destPath?, expectedRevision?, compact? }` | `{ destPath, savedRevision, snapshot }` or `{ destPath, savedRevision, state }` (atomic sibling temp + `fsync`; blocks `PROTECTED_DOCUMENT` and `IMPORTED_DOCUMENT` without explicit new `destPath`; clears `dirty` for saved state) |
| `document.saveCopy` | `{ destPath, expectedRevision?, compact? }` | `{ destPath, savedRevision, snapshot }` or `{ destPath, savedRevision, state }` |
| `document.close` | `{}` | `{ closed: true }` |
| `image.setResolution` | `{ resolutionX, resolutionY }` (`1..=2400`) | `{ snapshot }` (pixels untouched) |
| `image.resizeCanvas` | `{ width, height, offsetX?, offsetY? }` (centers existing content if offsets omitted) | `{ snapshot, dirtyRegions }` |
| `image.crop` | `{ x, y, width, height, deletePixels?: bool }` (`deletePixels` defaults `false` = non-destructive canvas crop) | `{ snapshot, dirtyRegions }` |
| `image.convertMode` | `{ mode: "rgb"\|"grayscale"\|"indexed"\|"cmyk-proof", palette?, maxColors?, colors?, dither?, ditherAlpha?, ditherText?, removeUnused? }` | `{ snapshot, dirtyRegions }` with `colorProfile.indexedColors` for indexed images |
| `image.previewIndexed` | Same indexed options as `image.convertMode`, without `mode` | `{ original, indexed, colors }` with two base64 PNGs of the merged sRGB sample (up to 480 px per side) and preview hex colors. Leaves history and revision unchanged. |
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
| `select.edge` | `{ kind, points?, mode?, size?, tolerance?, radius?, instance?, mapWidth?, mapHeight? }` | `{ snapshot, dirtyRegions }` |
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
| `paint.begin` | `{ tool?: "brush"\|"eraser"\|"pencil"\|"clone"\|"heal", layerId, component: "layer"\|"mask", brushSize, hardness, pressureToOpacity, brushPreset?, colorHex?, sourceX?, sourceY?, sourceLayerId?, aligned?, sampleMerged?, coords: { x, y, pressure, xtilt?, ytilt? } }` | `{ strokeId, dirtyRegions }` (`eraser` on layer without alpha returns `NO_ALPHA_CHANNEL`; `clone`/`heal` require valid `sourceX`/`sourceY`) |
| `paint.append` | `{ strokeId, points: [{ x, y, pressure, xtilt?, ytilt?, timeMs }] }` | `{ strokeId, dirtyRegions }` |
| `paint.cancel` | `{ strokeId }` | `{ strokeId, canceled: true, snapshot, dirtyRegions }` |
| `paint.commit` | `{ strokeId }` | `{ strokeId, committed: true, snapshot, dirtyRegions }` |
| `filter.previewBegin` | `{ layerId, operation: "gegl:gaussian-blur"\|"gegl:exposure"\|"gegl:levels"\|"gimp:levels"\|"gegl:unsharp-mask"\|"gimp:curves", name?, properties? }` | `{ previewId, dirtyRegions }` |
| `filter.previewUpdate` | `{ previewId, properties? }` | `{ previewId, dirtyRegions }` |
| `filter.previewAbort` | `{ previewId }` | `{ previewId, aborted: true, snapshot, dirtyRegions }` |
| `filter.commitLive` | `{ previewId }` | `{ previewId, filterId, snapshot, dirtyRegions }` |
| `filter.revise` | `{ layerId, filterId }` with one of `properties`, `direction` (up/down) or blending options (`opacity` from 0 to 1, `blendMode` as a native mode name) | `{ filterId, snapshot, dirtyRegions }` |
| `document.openFilterMask` | `{ layerId }` | Paintable full-size grayscale coverage in an RGB contents tab. Returns `{ document, incarnation, snapshot }`. |
| `filter.mask` | `{ layerId, action, version? }` with selection, invert, remove, import (raw Y8 path) or contents (sourceDocument, sourceIncarnation, sourceRevision). Contents saves supply the current mask version or `none` for a new mask. | `{ version, snapshot, dirtyRegions }` |
| `filter.maskBytes` | `{ layerId }` | Internal Y8 plane with `{ x, y, width, height }`. Maximum payload is 32 MiB less the eight-byte size header. |
| `layer.addAdjustment` | `{ kind, name?, afterLayerId?, parentId?, position?, clipToBelow?, startColor?, endColor? }` | `{ layerId, filterId?, snapshot, dirtyRegions }`. Gradient Map uses colors instead of a filter ID. |
| `layer.gradientMap` | `{ layerId, startColor, endColor }` using #RRGGBB | `{ snapshot, dirtyRegions }` |
| `layer.applyStyle` | `{ layerId, styles }`. Optional `styles.blendIf` has `enabled` and two ordered arrays `thisLayer` and `underlying`. Each array contains the black and white split endpoints in 0–255. Optional `channels` contains any of `red`, `green` and `blue` with the same pair of arrays per channel. Gray ranges stay at the top level. | `{ snapshot, dirtyRegions, fxLayerId? }` |
| `filter.setVisible` | `{ layerId, filterId, visible }` | `{ filterId, snapshot, dirtyRegions }` |
| `filter.remove` | `{ layerId, filterId }` | `{ filterId, snapshot, dirtyRegions }` |
| `history.undo` | `{}` | `{ snapshot, dirtyRegions }` |
| `history.redo` | `{}` | `{ snapshot, dirtyRegions }` |
| `assist.capturePatch` | `{ cropPath, maskPath, scope?: "merged"\|"layer", layerId?, padding? }` (`0..=256`, requires selection) | `{ revision, incarnation, scope, layerId, bounds, selectionBounds, cropPath, maskPath, patchSha256, sourcePrecision, convertedTo8BitSrgb }` (read-only, zero history mutation, excludes `showMask`) |
| `assist.insertCandidate` | `{ candidatePath, maskPath, x, y, width, height, name?, sourceLayerId?, expectedRevision?, allowStalePlacement? }` | `{ layerId, maskId, placedAboveDeletedSource, snapshot, dirtyRegions }` (1 undo step; rejects stale revision with `STALE_ALIGNMENT` unless `allowStalePlacement: true`; offline undo/redo from native storage) |
| `projection.readRect` | `{ x, y, width, height, scale? }` | `{ revision, x, y, width, height, scale, stride, format: "RGBA8" }` + **raw RGBA8 binary payload** (`height * stride` bytes; `scale` in `(0.05..1.0]`) |

PNG-8 uses `format: "png8"` with a .png destination. The encoder preserves the document table on indexed images by default. With `palette: "adaptive"`, `maxColors` (2–256) includes transparency. Options include `dither`, `transparent`, `ditherAlpha`, and `matteHex`. The output is indexed sRGB, with resolution and optional binary transparency, up to 64 megapixels. A size request with `preview: true` returns base64 PNGs scaled after quantization. `layer.pastePng` also accepts `maskMode` of `inside` or `outside` to center on the selection and attach its mask or inverse.

Indexed conversion requires ungrouped layers and 8-bit non-linear precision. Choose an `adaptive` palette (default, `maxColors` 2–256, default 256), `web` (216 colors), `mono` (black and white), or `custom` (`colors` holds 2–256 `#RRGGBB` strings). Set `dither` to `none`, `fs` (default), `fs-low-bleed`, or `pattern`. Both `ditherAlpha` and `ditherText` default to false. Dithering text rasterizes it. For web and custom palettes, `removeUnused` trims unused and duplicate entries by default unless editable text requires the full table. A request containing only `mode` and a color limit preserves an existing palette within that limit. Specify a palette to remap an already indexed image.


### Levels and Curves properties

New Levels filters and adjustments use `gimp:levels`. The composite uses `inLow`, `inHigh`, `outLow` and `outHigh` in 0–1, plus `gamma` in 0.1–10. Input low must be less than input high. The optional `levelChannels` object accepts the same controls inside `red`, `green` and `blue`. A revision without that object preserves channel settings. A supplied object replaces the RGB map, so `{}` resets all three channels. Legacy `gegl:levels` keeps its original four parameters.

Curves accepts a complete `channels` map of normalized point arrays together with the active `channel` and `points`. The active points take precedence. Omitting the map updates only the active channel. Minimum, Median and Maximum use `gegl:median-blur` with percentile 0, 50 and 100 respectively.
