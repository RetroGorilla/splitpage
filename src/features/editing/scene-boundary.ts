import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { SceneBoundaryKey, SceneBoundaryRemoval } from "../../application/editing/scene-boundary.ts";
import { soleBeatSceneMovedBy } from "../../core/document/scenes.ts";
import { createViewLifetime } from "../common/view-lifetime.ts";

const MOVE_CONTROL = '[data-action="move-up"],[data-action="move-down"],[data-scene-action="move-up"],[data-scene-action="move-down"]';

export interface SceneBoundaryPorts {
  readonly document: Pick<DocumentReader, "current">;
  readonly boundary: SceneBoundaryRemoval;
  readonly allowed: () => boolean;
}

export function mountSceneBoundary(window: Window, ports: SceneBoundaryPorts): {
  press: (id: string, key: SceneBoundaryKey) => boolean;
  dispose: () => void;
} {
  const doc = window.document;
  const life = createViewLifetime(window);
  let caret: { node: Node | null; offset: number; end: Node | null; endOffset: number } | null = null;
  function cancel(): void { caret = null; ports.boundary.cancel(); }
  function sameCaret(selection: Selection | null): boolean {
    return !!caret && !!selection && selection.anchorNode === caret.node && selection.anchorOffset === caret.offset &&
      selection.focusNode === caret.end && selection.focusOffset === caret.endOffset;
  }
  function press(id: string, key: SceneBoundaryKey, selection = window.getSelection()): boolean {
    if (caret && !sameCaret(selection)) cancel();
    caret = selection && { node: selection.anchorNode, offset: selection.anchorOffset, end: selection.focusNode, endOffset: selection.focusOffset };
    return ports.boundary.press(id, key);
  }
  life.listen(doc, "keydown", event => {
    const selection = window.getSelection();
    const key = event.key;
    if (caret && !sameCaret(selection)) cancel();
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing &&
      (key === "ArrowUp" || key === "ArrowDown")) {
      const focus = selection?.focusNode;
      const focusedElement = focus?.nodeType === 1 ? focus as Element : focus?.parentElement;
      const scriptCell = event.target.closest?.('.cell-editable[data-field="audioText"],.cell-editable[data-field="visualText"]')
        ?? (event.target.closest?.("#writer-doc") && focusedElement?.closest("#writer-doc .wr-beat"));
      const state = scriptCell && ports.allowed() && ports.document.current();
      const scene = scriptCell && state && soleBeatSceneMovedBy(state, scriptCell.getAttribute("data-id") ?? "", key === "ArrowUp" ? -1 : 1);
      if (scene && selection) {
        const chord = event.shiftKey ? (key === "ArrowUp" ? "Alt+Shift+ArrowUp" : "Alt+Shift+ArrowDown") :
          (key === "ArrowUp" ? "Alt+ArrowUp" : "Alt+ArrowDown");
        if (!event.repeat && press(scene.id, chord, selection)) return;
        event.preventDefault(); event.stopImmediatePropagation();
        return;
      }
    }
    const onMove = !!event.target.closest?.(MOVE_CONTROL);
    const activates = onMove && (key === "Enter" || key === " ");
    if (activates && event.repeat) event.preventDefault();
    if (!["Alt", "Shift", "Control", "Meta"].includes(key) && !activates) cancel();
  }, true);
  for (const type of ["pointerdown", "mousedown", "click", "beforeinput", "input", "paste", "cut", "compositionstart", "blur"]) {
    life.listen(doc, type, event => {
      if (!event.target.closest?.(MOVE_CONTROL)) cancel();
    }, true);
  }
  life.listen(doc, "selectionchange", () => { if (caret && !sameCaret(window.getSelection())) cancel(); });
  return { press, dispose() { life.dispose(); cancel(); } };
}
