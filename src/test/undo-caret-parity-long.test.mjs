import "./_dom.mjs";
import { testOnBothEditors } from "./_m4-solo.mjs";
import { longRows, checkCaret } from "./_undo-caret-parity.mjs";

for (const row of longRows) for (const view of row.views) {
  testOnBothEditors(`standalone undo caret, ${row.name}, ${view}`, () => checkCaret(row, view));
}
