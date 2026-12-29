import type { ManualChapter } from "./manualTypes";

export const MANUAL_WORKDAY: ManualChapter[] = [
  {
    id: "workday",
    number: 18,
    title: "What’s new in 1.6",
    subtitle: "Keep a master, edit shared artwork and prepare copies for print, the web or Photoshop.",
    badge: "NeuralChroma 1.6",
    sections: [
      {
        id: "workday-start",
        title: "Start a project in NeuralChroma 1.6",
        summary: "Use an XCF for your master, then export copies for print, the web or another editor.",
        keywords: ["workday", "install", "version", "macOS", "settings", "updates", "examples", "solstice", "start here"],
        paragraphs: [
          "Check the version at the top of this manual inside the app. The instructions in this chapter use NeuralChroma 1.6. The Mac examples use Command for standard shortcuts.",
          "Moving from the optional Workday preview? Reopen your projects in NeuralChroma. The preview has a separate profile, so save any Local Versions you need as ordinary XCF files before switching.",
          "The sample projects live in modernization/fixtures/workday in the source repository. Open a copy of Solstice Edit.xcf for filters, Solstice Web.xcf for slices or Solstice Print.xcf for spot inks. The menu instructions also work with your own artwork."
        ],
        callout: { kind: "warning", title: "Before switching builds", body: "Save your work to a normal XCF file and keep an independent backup. Older builds may show only the rendered pixels of Smart Objects saved by Workday." }
      },
      {
        id: "versions-and-recovery",
        title: "Save a milestone and return to it later",
        menuPath: "File → Local Versions",
        summary: "A named version is an XCF copy you can reopen after closing the editor.",
        keywords: ["local versions", "open copy", "backed up", "recovery", "checkpoint", "restore", "history snapshots"],
        paragraphs: [
          "Use a History Snapshot when you need a source for the History Brush during this editing session. Use Local Versions when you want to keep a revision for later.",
          "Crash recovery runs periodically and checks modified tabs when the window loses focus. Finish a stroke or preview first. Backed up means the recovery checkpoint matches the current revision. Named versions use additional disk space and stay on this Mac."
        ],
        steps: [
          "Open Solstice Edit.xcf. In Local Versions, enter First look and choose Save version. Keep editing the active file.",
          "Return to Local Versions. Browse all projects or narrow the list to the current file.",
          "Choose Open copy to compare the milestone in a new tab. Save it to a new destination if you want to keep that branch."
        ]
      },
      {
        id: "clipboard-and-paste",
        title: "Copy an image into another app",
        menuPath: "Edit → Copy Merged · Edit → Paste Special",
        summary: "On Mac, Copy and Cut put pixels on the system clipboard. Copy Merged captures the visible result across layers.",
        shortcut: "⌘C · ⇧⌘C · ⌘X · ⌘V",
        keywords: ["clipboard", "cut", "copy merged", "paste in place", "paste into selection", "paste outside selection", "screenshot", "Preview"],
        paragraphs: [
          "Select the canvas and make a selection to limit the area. Press ⌘C for the active layer or ⇧⌘C for the visible composite. Switch to an app that accepts images and paste. In Preview, choose File → New from Clipboard. Copying while editing text still copies text.",
          "Use ⌥⌘V to make a document the size of a clipboard image. In the current document, Paste in Place can reuse the original position of matching pixels copied in NeuralChroma. Paste Into Selection and Paste Outside Selection use the selection as a mask.",
          "If a clipboard write fails, the editor can keep an internal copy. Check the warning before switching apps. Copy again or export a PNG to share the pixels."
        ]
      },
      {
        id: "indexed-color-and-png",
        title: "Choose the palette, color count and dithering",
        menuPath: "Image → Mode: Indexed Color… · Image → Color Table…",
        summary: "For a 16-color icon, choose Adaptive, set the maximum to 16 and try None for dithering.",
        keywords: ["indexed color", "8-bit", "256 colors", "color table", "PNG-8", "quantization", "Floyd–Steinberg", "swatches", "dither"],
        paragraphs: [
          "An 8-bit RGB document still has 8 bits per channel. Indexed Color maps pixels to one shared palette. If you only need a small delivery file, use indexed PNG export and keep your RGB master.",
          "Conversion needs 8-bit non-linear precision and ungrouped layers. Work on a copy if you need to change the precision, remove groups or rasterize text."
        ],
        steps: [
          "Choose an adaptive maximum of 2–256 colors, a grayscale ramp, black and white, web-safe colors or swatches. A maximum of 16 can produce fewer entries if the image needs fewer colors.",
          "For brand colors, load ACO, ASE or GPL swatches or paste hex colors into Custom. Use as custom turns the preview palette into an editable list.",
          "Compare None for hard edges, Floyd–Steinberg for gradients, reduced bleed around fine edges and Pattern for a regular texture. Transparency dithering simulates partial coverage. Dithering text turns it into pixels.",
          "Choose Convert. The document updates in one undo step. Use Color Table to change existing entries and inspect every region that uses them."
        ]
      },
      {
        id: "shared-smart-objects",
        title: "Reuse a logo across several layouts",
        menuPath: "Layer → Smart Objects",
        summary: "Choose a shared instance when one edit should update every copy. Make an independent copy when the artwork should diverge.",
        keywords: ["Smart Objects", "edit contents", "replace contents", "perspective", "linked", "relink", "cache", "128 MiB", "embed", "shared source"],
        paragraphs: [
          "XCF keeps one cached payload for identical sources in the document. Each distinct native XCF source can occupy up to 128 MiB, including a linked photo. The cached size can exceed the compressed original. If it is too large, use a smaller source or flatten a copy.",
          "Each instance keeps its own placement, including flips and quarter turns, when the source changes. If you edit a duplicate project and copy its changed artwork back, the two versions stay independent. Shared instances copied together still update together.",
          "For external artwork, use File → Place Linked Asset or the Asset Library. For a Smart Object, use Linked Smart Object to choose or refresh its source manually. If the original is offline, Embed cached contents for all instances keeps the last stored version and removes the link."
        ],
        steps: [
          "Select a layer or adjacent layers in the same group and choose Convert to Smart Object.",
          "Choose Duplicate Shared Instance. Move the duplicate and use Smart Object Perspective to fit its four corners to a surface.",
          "Choose Edit Contents, change the source and save it back to the parent. Check the original and the duplicate.",
          "Choose New Smart Object via Copy for a variation that should change independently. Use Rasterize Smart Object only when you are ready to give up the editable source on that layer."
        ]
      },
      {
        id: "package-project",
        title: "Pack linked files for another computer",
        menuPath: "File → Asset Library & Project Package",
        summary: "Collect the artwork and selected originals, then use the manifest to relink files after moving the folder.",
        keywords: ["asset library", "package project", "project.json", "Links", "fonts", "missing links", "same name", "relink", "rasterize", "place linked asset"],
        paragraphs: [
          "Place Linked Asset keeps a connection to the source file. Flips, quarter turns and scaling keep the link. If the file goes missing, XCF shows the saved pixels. Choose Relink in Properties to restore the connection and keep your placement.",
          "To edit the pixels directly, choose Rasterize Layer from the layer’s context menu. Later changes to the original file no longer affect that layer. Undo restores the link.",
          "The library remembers up to 256 local image paths. Add Solstice - Blue.png, choose Place linked and check the link in the library. Resolve missing originals before packaging.",
          "Choose the files to collect and a destination folder. The package contains Artwork.xcf, project.json, Read me.txt and the selected files under Links. Numbered prefixes keep matching file names apart. The manifest identifies each source and the layers and groups that use it.",
          "The XCF keeps its original paths. On the destination Mac, install the listed fonts separately and relink from Links as needed. Review file paths and included originals before sharing."
        ]
      },
      {
        id: "psd-handoff",
        title: "Send a layered file to Photoshop and check the return",
        menuPath: "File → Photoshop Handoff",
        summary: "Keep the original PSD, an editable XCF master and a separate exchange copy. A matching preview can hide lost editability.",
        keywords: ["PSD", "PSB", "Photoshop Handoff", "round trip", "compatibility report", "16-bit", "32-bit", "HDR", "embedded", "8BF", "UXP", "JSX"],
        paragraphs: [
          "Layered RGB exchange supports 8-, 16- and 32-bit documents. Float RGB and grayscale pixel layers can retain values below black and above white. Previews and masks have lower precision. Check the profile and inspect actual layers after reopening.",
          "PSD and PSB support embedded PSD, PSB, PNG and JPEG sources up to 32 MiB per source. External Photoshop file links do not round-trip. Keep XCF for warp pins, path lettering, named styles, layer comps and pattern recipes.",
          "Photoshop-only plug-ins and scripts run in Photoshop. NeuralChroma does not connect to Creative Cloud Libraries, shared review or co-editing."
        ],
        steps: [
          "Save the XCF. Export a PSD or PSB and read the compatibility notes for each layer. Check which objects will be embedded and which effects will render to pixels.",
          "On a Mac with Photoshop installed, use Photoshop Handoff to choose a depth and a new folder. Save the edited copy in Photoshop, then choose Open saved copy in Handoff. The two documents are independent.",
          "Compare text ranges, masks, clipping, styles, artboard bounds and shared Smart Objects. Try changing one linked pair of instances. For practice, compare Editable title and shared objects.psd with Title edited in Photoshop.psd in Interchange."
        ]
      },
      {
        id: "filter-recipes",
        title: "Describe, repeat and copy live filters",
        menuPath: "Filter → Describe an Edit · Filter → Filter Stacks",
        summary: "Turn a short instruction into editable filters and apply them as one undo step.",
        keywords: ["describe an edit", "review steps", "offline", "repeat last filter", "filter stacks", "Smart Filters", "filter mask"],
        paragraphs: [
          "Select a color layer. Try “Lift shadows 20%, reduce highlights 15%, then sharpen 45%”. Choose Review steps, reorder the filters and adjust the amounts before applying. This offline tool recognizes a limited vocabulary. If it rejects a phrase, try a single operation.",
          "Use Repeat Last Filter for the last eligible effect. For a reusable sequence, save up to 32 filters in Filter Stacks. Copy from another layer can also bring over its filter mask, scaled to the destination.",
          "Paint the filter mask to limit the effect. Hide or reorder individual filters to compare results. Keep the stack in XCF and check the compatibility report before sending a PSD."
        ]
      },
      {
        id: "brush-exchange",
        title: "Import Photoshop brushes and share a tip",
        menuPath: "File → Import Photoshop Brushes (.abr)… · View → Brush Library",
        summary: "Keep pressure and texture settings in the local library. Export a sampled stamp for a collaborator.",
        keywords: ["ABR", "Photoshop brushes", "define brush", "brush library", "scatter", "jitter", "texture", "tilt", "pressure", "mixer brush"],
        paragraphs: [
          "Import NeuralChroma Inks.abr, open Brush Library and star a tip. Try spacing, angle, roundness, scatter, jitter, texture and a moving second tip. Test the stamp in the scratchpad and the complete stroke on a spare layer.",
          "Under Pen tilt and pressure response, adjust size and opacity separately. Tilt can affect angle and size. Save and use keeps the preset on this Mac. Supported sampled and computed tips transfer, but some commercial dynamics and bristle simulations differ.",
          "To create a tip, select artwork and choose View → Define Brush & Export ABR. The ABR v2 file contains one combined sampled tip, its spacing and name. It does not carry the full local dynamics.",
          "For blending existing paint, choose View → Mixer Brush. Wet controls pickup and Paint mix adds foreground color. Set load distance to zero for continuous paint."
        ]
      },
      {
        id: "slices-and-layouts",
        title: "Export web slices and layout variations",
        menuPath: "File → Web Slices · File → Export Layer Comps",
        summary: "Use slices for regions of one image, layer comps for alternate designs, and artboard groups for separate canvases.",
        keywords: ["web slices", "save for web", "PNG", "JPEG", "WebP", "trim", "crop", "resize", "off-canvas", "layer comps", "artboards"],
        paragraphs: [
          "Open Solstice Web.xcf. Select Hero, Square or Sun, or draw your own region. Choose Compare to inspect PNG, JPEG and WebP output sizes for a slice up to 4 MP. Pick a format and quality, save the layout and save the XCF. Export one slice or the whole set.",
          "Crop, Trim, canvas offsets, scaling, flips and quarter turns move the slices with the artwork. Content-Aware Scale follows the bounds of surviving pixels when it resizes the canvas. Only visible portions appear in the dialog.",
          "Changing a name, format or quality preserves the full rectangle. Editing its geometry replaces it. Off-canvas slices still count toward the 64-slice limit. Undo the crop or extend the canvas with the appropriate offset to reveal them again.",
          "For design variants, capture visibility, position, opacity, blend settings and mask enablement in Layer → Layer Comps. Export selected comps to unused numbered files. For isolated layouts, use Layer → New Artboard Group and export the top-level group."
        ]
      },
      {
        id: "movie-export",
        title: "Trim video and mix audio for MP4",
        menuPath: "File → Video Timeline",
        summary: "The video editor uses local clips and FFmpeg. Use Animation & Motion Timeline for animated GIFs.",
        keywords: ["video timeline", "FFmpeg", "ffprobe", "H.264", "MP4", "movie", "trim", "crossfade", "cancel", "audio"],
        paragraphs: [
          "Install FFmpeg with ffprobe and H.264 encoding on this Mac. With Homebrew, run brew install ffmpeg. Save your XCF separately. Timeline settings stay on this Mac and refer to the original media paths.",
          "Add up to 24 local clips for a timeline of up to ten minutes. Move the playhead, split or duplicate clips, trim the ends and set crossfades. Position the audio and adjust levels and fades.",
          "Preview up to 30 seconds. Choose an unused MP4 name for the full render. Watch the progress indicator or cancel the job. Existing files are preserved. Media inspection has a 30-second limit per file, previews have three minutes and full exports have one hour."
        ]
      },
      {
        id: "workspace-and-packs",
        title: "Save a workspace, bind commands and review plug-in packs",
        menuPath: "My workspaces · ? → Quick Commands",
        summary: "Keep a layout for each task and assign up to nine commands to number keys.",
        keywords: ["Quick Commands", "quick keys", "keyboard shortcuts", "My workspaces", "preset", "plugin pack", "ncpack", "ATN", "actions"],
        paragraphs: [
          "Arrange the panels and open My workspaces in the workspace menu. Name the layout. Save a second layout for another task, then switch between them.",
          "Open keyboard help with ?. Under Quick Commands choose a slot, find Local Versions and select Bind. Outside a text field, press Control+Shift and the assigned digit from 1 to 9. The command must be available for the active document.",
          "For an action file, use File → Import Adobe Assets and review the skipped ATN steps before batch work. For a NeuralChroma pack, open Pro Creative FX → Plugin SDK 2.0 → Review pack, inspect Split Ink.ncpack.json and select the items to install. A pack can contain up to 64 local pixel kernels or pipelines."
        ]
      }
    ]
  }
];
