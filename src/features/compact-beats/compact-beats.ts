import { caretLine } from "../common/caret-line.ts";
import type { ScriptPlace } from "../common/keep-place.ts";
import type { CompactBeatsControls } from "./actions.ts";
import type { CompactBeatsPorts } from "./ports.ts";

const COMPACT_CLASS = "is-compact-beats";

export interface CompactBeatsMount extends CompactBeatsControls {
  readonly dispose: () => void;
}

function caretPlace(document: Document): ScriptPlace | null {
  const cell = document.activeElement?.closest("#rows .cell-editable");
  if (!cell) return null;
  const box = cell.getBoundingClientRect();
  const selection = document.getSelection();
  let y = (box.top + box.bottom) / 2;
  let measureY: (() => number | null) | undefined;
  if (selection?.focusNode && cell.contains(selection.focusNode)) {
    const caret = document.createRange();
    caret.setStart(selection.focusNode, selection.focusOffset);
    measureY = () => {
      const line = caretLine(caret, cell);
      return line ? (line.top + line.bottom) / 2 : null;
    };
    y = measureY() ?? box.top;
  }
  const top = document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
  if (!box.height || y < top || y > (document.defaultView?.innerHeight ?? 0)) return null;
  const place = { el: cell, y, frac: (y - box.top) / box.height };
  return measureY ? { ...place, measureY } : place;
}

export function createCompactBeats(document: Document, ports: CompactBeatsPorts): CompactBeatsMount {
  const root = document.getElementById("root");
  let on = ports.preferences.compactBeats();

  function paint(): void {
    root?.classList.toggle(COMPACT_CLASS, on);
  }

  paint();
  const stop = ports.changes.onChange((change) => {
    if (change.name !== "compactBeats") return;
    const wanted = change.elsewhere ? ports.preferences.compactBeats() : change.value === "1";
    if (wanted === on) return;
    ports.holdPlace(caretPlace(document));
    on = wanted;
    ports.slide(paint);
  });
  return {
    on: () => on,
    toggle: () => { ports.preferences.setCompactBeats(!on); },
    dispose: stop
  };
}
