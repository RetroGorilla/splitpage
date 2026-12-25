import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";

window.scrollTo = function () {};
window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();
after(closeApp);

test("Split: Undo and Redo treat Replace and Replace all in the same cell as separate edits", t => {
  adoptReplacement(migrateRows({ title: "Find", rows: [{ id: "r1", audioText: "cup cup cup" }] }));
  assert.equal(appActions.invoke("find", "menu").kind, "ran");
  t.after(() => document.getElementById("find-close").click());
  const field = document.getElementById("find-input");
  field.value = "cup";
  field.dispatchEvent(new window.Event("input", { bubbles: true }));
  document.getElementById("replace-input").value = "mug";
  const audio = () => currentDocument().rows[0].audioText;
  document.getElementById("find-replace").click();
  assert.equal(audio(), "mug cup cup");
  document.getElementById("find-replace-all").click();
  assert.equal(audio(), "mug mug mug");
  field.blur();
  for (const [key, expected] of [["z", "mug cup cup"], ["z", "cup cup cup"], ["y", "mug cup cup"], ["y", "mug mug mug"]]) {
    const press = new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ctrlKey: true });
    assert.equal(document.body.dispatchEvent(press), false);
    assert.equal(audio(), expected);
  }
});
