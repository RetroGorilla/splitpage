import { cellLength } from "../../core/text/runs.ts";
import { cellSelection } from "../../features/common/cell-selection.ts";
import { scriptCellOf } from "../richtext.ts";

export function joinDirection(event: Event, cell: Element, words = false): -1 | 1 | null {
  const key = event.type === "keydown" ? event as KeyboardEvent : null;
  const input = event.type === "beforeinput" ? event as InputEvent : null;
  if (key && (!words && (key.ctrlKey || key.metaKey) || key.altKey || key.shiftKey)) return null;
  if (input && (!input.cancelable || input.isComposing)) return null;
  const intent = key?.key ?? input?.inputType;
  const direction = intent === "Backspace" || intent === "deleteContentBackward" || words && intent === "deleteWordBackward" ? -1
    : intent === "Delete" || intent === "deleteContentForward" || words && intent === "deleteWordForward" ? 1 : null;
  if (!direction) return null;
  const selected = cellSelection(cell);
  if (!selected || selected.from !== selected.to) return null;
  const boundary = direction === -1 ? 0 : cellLength(scriptCellOf(cell.innerHTML));
  return selected.from === boundary ? direction : null;
}
