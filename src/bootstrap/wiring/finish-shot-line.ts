import { invalidateRowPaint } from "../../features/rows/render.ts";
import { broll } from "./broll-records-owner.ts";
import { autoSavePolicy, autoSaveTarget, unsavedEdits } from "./save-owners.ts";
import { sharedSession } from "./session-owner.ts";
import { activeBackend, nativeEditorActive } from "./shared-session.ts";

// why: a script can close with the cursor still in a typed B-roll line, which is otherwise marked on leaving its cell
export function finishShotLine(replacing: boolean): void {
  const cell = document.activeElement;
  if (cell?.getAttribute("data-field") !== "visualText") return;
  try {
    // why: marking a saved script that nothing saves again would leave it with a change that is in no file
    if (!sharedSession() && !unsavedEdits() && !(replacing && autoSavePolicy().may(autoSaveTarget()))) return;
    if (nativeEditorActive()) activeBackend()?.finishShotLine?.(cell);
    // why: the next script can hold the same line unmarked, and the painter would take this cell as already drawn
    else if (broll.owner()?.anchorBrollInLeftCell(cell)) invalidateRowPaint(cell);
  } catch (error) { console.error(error); }
}
