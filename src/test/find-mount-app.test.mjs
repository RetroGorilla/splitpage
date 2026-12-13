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
const { findOptions } = await import("../bootstrap/wiring/ports/preferences.ts");
const { mountFindEventsFeature: mountFindFeature } = await import("../bootstrap/wiring/find.ts");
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

const targets = {
  "find-close": "click", "find-next": "click", "find-prev": "click",
  "find-replace": "click", "find-replace-all": "click", "find-tag": "click",
  "find-tag-go": "click", "find-tag-cancel": "click", "find-tag-cats": "click",
  "find-case": "click", "find-input": "input", findbar: "keydown"
};

test("find app: all 12 listeners retain order and bubble phase, dispose fully and remount once", () => {
  mountFindFeature().dispose();
  const order = [];
  const records = Object.entries(targets).map(([id, expected]) => {
    const target = document.getElementById(id);
    assert.ok(target, id);
    const added = [];
    const active = [];
    const add = target.addEventListener;
    const remove = target.removeEventListener;
    const phase = (options) => typeof options === "boolean" ? options : !!options?.capture;
    target.addEventListener = function (type, fn, options) {
      assert.equal(phase(options), false, id + ":" + type);
      added.push(type); active.push({ type, fn, capture: phase(options) }); order.push(id + ":" + type);
      return add.call(this, type, fn, options);
    };
    target.removeEventListener = function (type, fn, options) {
      const index = active.findIndex((entry) => entry.type === type && entry.fn === fn && entry.capture === phase(options));
      assert.ok(index >= 0, id + ":" + type);
      active.splice(index, 1);
      return remove.call(this, type, fn, options);
    };
    return { id, target, expected, added, active, add, remove };
  });
  let owner;
  const priorCase = findOptions.matchesCase();
  const caseButton = document.getElementById("find-case");
  const priorClass = caseButton.className;
  const priorAria = caseButton.getAttribute("aria-pressed");
  try {
    owner = mountFindFeature();
    const expectedOrder = Object.entries(targets).map(([id, type]) => id + ":" + type);
    assert.equal(order.length, 12);
    assert.deepEqual(order, expectedOrder);
    for (const r of records) { assert.deepEqual(r.added, [r.expected], r.id); assert.equal(r.active.length, 1, r.id); }
    owner.dispose(); owner.dispose();
    for (const r of records) assert.equal(r.active.length, 0, r.id);
    owner = mountFindFeature();
    assert.deepEqual(order, [...expectedOrder, ...expectedOrder]);
    for (const r of records) { assert.deepEqual(r.added, [r.expected, r.expected], r.id); assert.equal(r.active.length, 1, r.id); }
    caseButton.click();
    assert.equal(findOptions.matchesCase(), !priorCase);
    assert.equal(caseButton.classList.contains("is-active"), !priorCase);
    assert.equal(caseButton.getAttribute("aria-pressed"), priorCase ? "false" : "true");
    owner.dispose();
    for (const r of records) assert.equal(r.active.length, 0, r.id);
    caseButton.click();
    assert.equal(findOptions.matchesCase(), !priorCase);
  } finally {
    owner?.dispose();
    for (const r of records) { r.target.addEventListener = r.add; r.target.removeEventListener = r.remove; }
    findOptions.setMatchCase(priorCase);
    caseButton.className = priorClass;
    if (priorAria === null) caseButton.removeAttribute("aria-pressed");
    else caseButton.setAttribute("aria-pressed", priorAria);
  }
});
