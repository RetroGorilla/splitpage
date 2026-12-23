import { mapThroughCell } from "../../core/text/selection.ts";
import { domKeys, placeSelection, readSelection } from "../common/cell-dom.ts";
import { cssAttr } from "../common/dom.ts";

const SPLIT_CELL = "#rows .cell-editable[data-id][data-field]";

// why: the comment box takes the keyboard while it is open, so the Split caret goes back to where it was
let back = (): void => {};

export function giveSplitCaretBack(): void {
  const give = back;
  back = () => {};
  const at = document.activeElement;
  if (!at || at === document.body || at.closest("#comment-modal")) give();
}

export function keepSplitCaret(): void {
  back = splitCaretReturn();
}

function splitCaretReturn(): () => void {
  const selection = window.getSelection(), node = selection?.focusNode;
  const cell = (node instanceof Element ? node : node?.parentElement)?.closest(SPLIT_CELL);
  const points = cell ? readSelection(cell, selection) : null;
  if (!cell || !points) return () => {};
  const id = cssAttr(cell.getAttribute("data-id")), field = cssAttr(cell.getAttribute("data-field"));
  const keys = domKeys(cell);
  return () => {
    const shown = document.querySelector<HTMLElement>('#rows .cell-editable[data-id="' + id + '"][data-field="' + field + '"]');
    if (!shown) return;
    shown.focus({ preventScroll: true });
    placeSelection(shown, window.getSelection(), mapThroughCell(points, keys, domKeys(shown)));
  };
}

export function closeFieldPopovers(root: ParentNode | null): void {
  (root || document).querySelectorAll<HTMLElement>(".link-popover, .video-popover").forEach(function (el) {
    el.hidden = true;
    const input = el.querySelector("input");
    if (input) input.value = "";
  });
}
