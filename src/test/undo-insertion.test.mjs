import "./_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { beginInsertion } from "../features/common/insertion.ts";

test("only a matching collapsed insert in the same editing lifetime supplies a caret", async t => {
  const cell = document.createElement("div");
  cell.dataset.id = "r";
  document.body.append(cell);
  t.after(() => cell.remove());
  const sel = window.getSelection();
  const options = { inputType: "insertText", data: "a", cancelable: true };
  let generation = 0, epoch = 1;
  const session = () => ({ epoch: () => epoch, generation: () => generation });
  for (const mode of ["match", "cancel", "generation", "epoch", "multiple", "different", "replacement", "composition", "data", "expired"]) {
    cell.textContent = "aa";
    sel.collapse(cell.firstChild, 2);
    const target = sel.getRangeAt(0).cloneRange();
    if (mode === "different") sel.collapse(cell.firstChild, 1);
    if (mode === "replacement") target.setStart(cell.firstChild, 1);
    const before = new window.InputEvent("beforeinput", { ...options, isComposing: mode === "composition" });
    Object.defineProperty(before, "getTargetRanges", { value: () => mode === "multiple" ? [target, target] : [target] });
    const take = beginInsertion(before, cell, "audioText", session);
    if (mode === "cancel") before.preventDefault();
    if (mode === "generation") generation++;
    if (mode === "epoch") epoch++;
    if (mode === "expired") await new Promise(resolve => setTimeout(resolve, 0));
    cell.textContent = "aaa";
    sel.collapse(cell.firstChild, 3);
    const input = new window.InputEvent("input", { ...options, data: mode === "data" ? "b" : "a" });
    const expected = { rowId: "r", field: "audioText", before: 2, after: 3, data: "a" };
    assert.deepEqual(take?.(input, cell), mode === "match" ? expected : undefined, mode);
    assert.equal(take?.(input, cell), undefined);
  }
});
