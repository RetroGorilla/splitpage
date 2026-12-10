import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollIntoView = function () {};
await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { appActions } = await import("../bootstrap/wiring/ports/actions.ts");
const { loadTestDocument } = await import("./_document.mjs");

after(closeApp);

const NAMES = ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf", "Kettle"];

function suggestions(query) {
  const cell = document.querySelector("#rows .visual-cell .cell-editable");
  cell.focus();
  const range = document.createRange();
  range.selectNodeContents(cell);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  assert.equal(appActions.invoke("tag-selection", "button", { cell }).kind, "ran");
  const input = document.querySelector(".tag-field .tag-field-input");
  assert.ok(input, "the tag field is open");
  input.value = query;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  const rows = Array.from(document.querySelectorAll(".tag-field-row:not(.tag-field-new)"))
    .map((row) => [row.querySelector(".tag-field-cat .tag-cat-label").textContent, row.querySelector(".tag-sample").textContent]);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  return rows;
}

test("the tag field suggests every registered name, including those named after Object's own properties", () => {
  loadTestDocument(migrateRows({
    schema: 2, title: "Names", rows: [{ id: "r1", visualText: "kettle", audioText: "", status: "todo" }],
    productionTags: NAMES.map((name) => ({ id: "t_" + name.toLowerCase().replace(/_/g, ""), cat: "prop", name, owner: "", notes: "", status: "needed" }))
  }));
  for (const name of NAMES) assert.deepEqual(suggestions(name)[0], ["Prop", name], name);
});

test("a name used in two categories is suggested once in each", () => {
  loadTestDocument(migrateRows({
    schema: 2, title: "Names", rows: [{ id: "r1", visualText: "kettle", audioText: "", status: "todo" }],
    productionTags: [
      { id: "t_a", cat: "prop", name: "__proto__", owner: "", notes: "", status: "needed" },
      { id: "t_b", cat: "gear", name: "__proto__", owner: "", notes: "", status: "needed" }
    ]
  }));
  assert.deepEqual(suggestions("__proto__").sort(), [["Gear", "__proto__"], ["Prop", "__proto__"]]);
});
