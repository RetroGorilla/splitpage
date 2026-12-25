import assert from "node:assert/strict";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { breakUndoGroup, sharedUndoRoute } from "../bootstrap/wiring/undo.ts";

export const soloUndo = {
  flush: settleBeforeCapture,
  breakCoalescing: breakUndoGroup,
  sizes: () => ({ undo: sharedUndoRoute().depth(), redo: sharedUndoRoute().redoDepth() }),
  undo: () => sharedUndoRoute().actions.undo(),
  redo: () => sharedUndoRoute().actions.redo()
};

export function press(key, init = {}) {
  document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
}

export async function settled() {
  soloUndo.flush();
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

export async function type(text) {
  for (const data of text) {
    const range = document.getSelection().getRangeAt(0).cloneRange();
    const node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data });
    Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
    assert.equal(node.dispatchEvent(event), false, "the editor takes the letter");
  }
  await settled();
}
