import type { CompactBeatsControls } from "./actions.ts";
import type { CompactBeatsPorts, ScriptLine } from "./ports.ts";

const COMPACT_CLASS = "is-compact-beats";

export interface CompactBeatsMount extends CompactBeatsControls {
  readonly dispose: () => void;
}

function caretLine(document: Document): ScriptLine | null {
  const cell = document.activeElement?.closest("#rows .cell-editable");
  if (!cell) return null;
  const box = cell.getBoundingClientRect();
  const selection = document.getSelection();
  const inside = selection?.focusNode && cell.contains(selection.focusNode) ? selection : null;
  const caret = document.createRange();
  if (inside) caret.setStart(inside.focusNode as Node, inside.focusOffset);
  const line = inside ? caret.getBoundingClientRect() : box;
  const y = line.height ? (line.top + line.bottom) / 2 : box.top;
  const top = document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
  if (!box.height || y < top || y > (document.defaultView?.innerHeight ?? 0)) return null;
  return { el: cell, y, frac: (y - box.top) / box.height };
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
    ports.holdPlace(caretLine(document));
    on = wanted;
    ports.slide(paint);
  });
  return {
    on: () => on,
    toggle: () => { ports.preferences.setCompactBeats(!on); },
    dispose: stop
  };
}
