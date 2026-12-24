import type { createViewLifetime } from "../common/view-lifetime.ts";
import { isAudioBeat } from "./occurrence-dom.ts";

export type OccurrenceClipboard = (cell: HTMLElement, data: DataTransfer, kind: "copy" | "cut" | "paste") => void;

export function listenForDraftClipboard(
  life: Pick<ReturnType<typeof createViewLifetime>, "listen">,
  held: (target: EventTarget | null) => { readonly cell: HTMLElement; readonly tag: HTMLElement } | null,
  clipboard: OccurrenceClipboard | undefined
): void {
  for (const type of ["copy", "cut", "paste"] as const) {
    life.listen(window, type, event => {
      const editing = held(event.target);
      // why: the Writer copies from the stored text, which does not hold the words of an open edit yet
      if (!editing || type === "copy" && !isAudioBeat(editing.cell)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const selection = window.getSelection();
      if (!event.clipboardData || !editing.tag.contains(selection?.anchorNode ?? null) ||
        !editing.tag.contains(selection?.focusNode ?? null)) return;
      clipboard?.(editing.cell, event.clipboardData, type);
    }, true);
  }
  life.listen(window, "drop", event => {
    if (!held(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}
