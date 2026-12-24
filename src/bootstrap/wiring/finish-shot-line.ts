import { brollFullName, brollMarkerLines } from "../../core/production/broll.ts";
import { cellSelection, setCellSelection } from "../../features/common/cell-selection.ts";
import { invalidateRowPaint } from "../../features/rows/render.ts";
import { scriptCellOf } from "../richtext.ts";
import { broll } from "./broll-records-owner.ts";
import { notSavedCopies } from "./not-saved-copies-owner.ts";
import { documentReader } from "./ports/document.ts";
import { autoSavePolicy, autoSaveTarget, unsavedEdits } from "./save-owners.ts";
import { sharedSession } from "./session-owner.ts";
import { activeBackend, nativeEditorActive } from "./shared-session.ts";
import { undoOwner } from "./undo.ts";

// why: a script can close with the cursor still in a typed B-roll line, which is otherwise marked on leaving its cell
export function finishShotLine(replacing: boolean): void {
  const cell = document.activeElement;
  if (cell?.getAttribute("data-field") !== "visualText") return;
  try {
    // why: marking a saved script that nothing saves again would leave it with a change that is in no file
    if (!sharedSession() && !unsavedEdits() && !(replacing && autoSavePolicy().may(autoSaveTarget()))) return;
    // why: the mark would count as writing, and offer to keep an import or landed copy nobody changed
    const doc = replacing && documentReader.current();
    if (doc && notSavedCopies.owner()?.nothingToLose(doc)) return;
    // why: the close can still be called off, and marking a line without words pulls the line below into it
    if (!replacing && brollMarkerLines(scriptCellOf(cell.innerHTML)).some(line => !brollFullName(line))) return;
    if (nativeEditorActive()) { activeBackend()?.finishShotLine?.(cell, !replacing); return; }
    if (!replacing && undoOwner().nextRedo()) return;
    const caret = cellSelection(cell);
    if (!broll.owner()?.anchorBrollInLeftCell(cell)) return;
    if (caret) setCellSelection(cell, caret.from, caret.to);
    // why: the next script can hold the same line unmarked, and the painter would take this cell as already drawn
    invalidateRowPaint(cell);
  } catch (error) { console.error(error); }
}
