// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from "react";
import { useEditorGuide } from "./neuralHelp/useEditorGuide";
import type { StudioWorkspace } from "./useStudioWorkspace";

const toolbox = new Set(["crop", "text", "brush", "zoom", "hand", "foreground", "lasso", "gradient"]);
const layers = new Set(["layers", "opacity", "new-layer", "duplicate"]);
const effects = new Set(["color", "balance", "exposure", "effect-options", "effect-preview"]);

// Keep the currently displayed tool or photo intact. Showing a guide can
// uncover a panel. Selecting a tool, starting a preview and applying it are
// separate user actions.
export function useChromaGuide(workspace: StudioWorkspace) {
  const { doc, activeLayer: layer, activeTarget, maskEditor, isMultiSelect, tool,
    setFocusMode, setPanelVisibility, setBottomTab } = workspace;
  const [effect, setEffect] = useState("");
  const flags: string[] = [];
  if (doc) {
    flags.push("image");
    if (effect) flags.push("color");
    if (effect === "gegl:exposure") flags.push("exposure");
    if (effect === "gegl:color-temperature") flags.push("balance");
    if (layer && !isMultiSelect) {
      flags.push("layer");
      const outlined = doc.selection?.empty === false;
      if (!layer.hasMask) flags.push("unmasked");
      if (outlined) flags.push("outline");
      if (layer.hasMask || outlined) flags.push("maskOrOutline");
      if (layer.kind !== "group" && layer.visible && !layer.lockContent &&
          activeTarget?.component !== "mask" && !maskEditor) {
        flags.push("editable");
        if (layer.kind === "layer" && !layer.shape && !layer.fillSource && !layer.smartObject &&
            !layer.adjustment && !layer.text) flags.push("paint");
      }
    }
    if (!maskEditor && ["crop", "text", "brush", "zoom", "lasso", "gradient"].includes(tool)) flags.push(tool);
  }
  const ask = useEditorGuide({
    editor: "NeuralChroma",
    documentKey: doc ? JSON.stringify([doc.session, doc.document, doc.incarnation]) : null,
    flags,
    reveal(name) {
      if (!doc) return;
      if (toolbox.has(name)) {
        setFocusMode(false);
        setPanelVisibility(v => ({ ...v, toolDock: true, toolHud: true }));
      } else if (layers.has(name) || effects.has(name)) {
        setFocusMode(false);
        setPanelVisibility(v => ({ ...v, inspector: true }));
        if (layers.has(name)) setBottomTab("layers");
      }
    },
    resolve(name) {
      const byName = (key: string) =>
        document.querySelector('[data-guide="' + CSS.escape(key) + '"]');
      if (name === "open" && doc) return byName("commands");
      if (name === "opacity") return document.getElementById("prop-opacity")?.closest(".studio-slider");
      if (name === "effect-options") {
        return document.querySelector("#exp-stops, #wb-intended")?.closest(".studio-slider") ?? byName("color");
      }
      return byName(name) ?? (effects.has(name) ? byName("color") : null);
    },
  });
  return { ask, setEffect };
}
