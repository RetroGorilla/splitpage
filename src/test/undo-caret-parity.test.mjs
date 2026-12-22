import "./_dom.mjs";
import { testOnBothEditors } from "./_m4-solo.mjs";
import { rows, checkCaret } from "./_undo-caret-parity.mjs";

for (const row of rows) for (const view of row.views) {
  testOnBothEditors("standalone undo caret, " + row.name + ", " + view, () => checkCaret(row, view));
}

const mug = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Mug" contenteditable="false">Mug</span>';
for (const view of ["split", "writer", "writer>split"]) {
  for (const [seed, at, data] of [
    ["aa", 0, "a"], ["aa", 1, "a"], ["aa", 2, "a"], ["x<br>aa", 4, "a"],
    ["\u{1f600}", 2, "\u{1f600}"], [mug + "g", 4, "g"], ["Budget 10", 9, "0"]
  ]) {
    testOnBothEditors("solo insertion in " + seed + " at " + at + ", " + view, () => {
      const point = offset => ["R1", offset, offset, view === "writer" ? "R1" : "audioText"];
      checkCaret({
        seed: [["R1", seed]], edits: [["type", "R1", at, at, data]], again: true,
        expect: { [view]: [point(at), point(at + data.length), point(at)] }
      }, view);
    });
  }
}
