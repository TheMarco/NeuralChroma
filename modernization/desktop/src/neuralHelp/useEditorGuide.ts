// SPDX-License-Identifier: GPL-3.0-or-later
import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { createGuide, type Guide } from "./guide.js";

// A native app menu can dispatch commands without any DOM key event.
// The help dialog lives inside a shadow root, outside ordinary modal queries.
export function helpDialogOpen() {
  return typeof document !== "undefined" && !!document.querySelector("[data-neural-guide]")?.shadowRoot?.querySelector("dialog[open]");
}

type Options = {
  editor: string;
  documentKey: unknown;
  flags: string[];
  // An editor can advance after a successful command consumes its input.
  reference?: RefObject<Guide | null>;
  reveal?: (name: string) => void;
  resolve?: (name: string) => Element | null | undefined;
};

export function useEditorGuide({ editor, documentKey, flags, reveal, resolve, reference }: Options) {
  const local = useRef<Guide | null>(null);
  const guide = reference ?? local;
  const controls = useRef({ reveal, resolve });
  const custom = !!resolve;
  useLayoutEffect(() => { controls.current = { reveal, resolve }; });
  useLayoutEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    const instance = createGuide({
      editor,
      manual: request => invoke("guide_query", { request }),
      hub: request => invoke("hub_help", { request }),
      reveal: name => controls.current.reveal?.(name),
      resolve: custom ? name => controls.current.resolve?.(name) : undefined,
    });
    guide.current = instance;
    return () => {
      instance.dispose();
      guide.current = null;
    };
  }, [editor, custom, guide]);
  // Run after every host commit. update compares normalized flags locally,
  // and only refreshes when a relevant flag or the document changes.
  useLayoutEffect(() => { guide.current?.update(documentKey, flags); });
  const open = useCallback(() => guide.current?.open(), [guide]);
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window ? open : undefined;
}
