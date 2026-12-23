import type { BrollEntry } from "../../core/production/broll.ts";
import type { BrollSheetPorts } from "./ports.ts";
import type { BrollShotWriters } from "./sheet-writers.ts";

interface SheetBulkBar {
  readonly writers: BrollShotWriters;
  readonly notices: BrollSheetPorts["notices"];
  readonly chosen: () => readonly BrollEntry[];
  readonly visible: ReadonlySet<string> | null;
  readonly done: () => void;
  readonly changed: () => void;
}

export function renderSheetBulkBar(host: HTMLElement, bulk: SheetBulkBar): void {
  const chosen = bulk.chosen(), visible = bulk.visible;
  const allFilmed = chosen.length > 0 && chosen.every(e => e.status === "shot");
  const notShown = visible ? chosen.filter(e => !visible.has(e.id)).length : 0;
  const hiddenNote = notShown ? ", " + notShown + " not shown" : "";
  const bar = document.createElement("div");
  bar.className = "bulk-bar broll-sheet-bulk";
  bar.innerHTML = '<strong>' + chosen.length + '</strong> selected' + hiddenNote +
    '<button type="button" class="sheet-button broll-sheet-bulk-filmed"' + (chosen.length ? '' : ' disabled') + '>' +
      (allFilmed ? 'Mark To film' : 'Mark Filmed') + '</button>' +
    '<button type="button" class="sheet-button broll-sheet-bulk-done">Done</button>';
  bar.querySelector(".broll-sheet-bulk-filmed")?.addEventListener("click", () => {
    const ids = bulk.chosen().map(e => e.id);
    const run = bulk.writers.setShots(ids, { status: allFilmed ? "unshot" : "shot" });
    if (run.held) return;
    if (run.changed) bulk.notices.show("Marked " + ids.length + (ids.length === 1 ? " shot" : " shots") + (allFilmed ? " to film" : " filmed") + hiddenNote + ".", "ok");
    bulk.changed();
  });
  bar.querySelector(".broll-sheet-bulk-done")?.addEventListener("click", bulk.done);
  host.append(bar);
}
