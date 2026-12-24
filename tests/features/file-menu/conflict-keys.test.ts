import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mountConflictKeys } from "../../../src/features/file-menu/conflict-keys.ts";
import { viewHarness } from "../view-harness.ts";

function setup(t: TestContext) {
  const h = viewHarness();
  let now = 0;
  t.mock.method(h.window.performance, "now", () => now);
  const keys = mountConflictKeys(h.window, {
    cancel: h.log("cancel"), capture: h.capture
  });
  h.window.addEventListener("keydown", keys.keydown, true);
  t.after(() => { keys.dispose(); h.window.close(); });
  const box = h.document.createElement("input");
  h.document.body.prepend(box);
  box.focus();
  return {
    ...h, box,
    focused: () => h.document.activeElement?.id ?? "",
    wait: (ms: number) => { now += ms; },
    show: async (id: string, shown = true) => { h.el(id).hidden = !shown; await Promise.resolve(); },
    press: (key: string, more: Record<string, unknown> = {}) => h.fire(h.document.activeElement as Element, "keydown", { key, ...more })
  };
}

test("conflict keys: capture leaves Escape and Enter alone with both dialogs closed", t => {
  const h = setup(t);
  const reached = t.mock.fn();
  h.box.addEventListener("keydown", reached);
  for (const key of ["Escape", "Enter", "Tab", " "]) {
    assert.equal(h.press(key).defaultPrevented, false);
  }
  assert.equal(reached.mock.callCount(), 4);
  assert.deepEqual(h.calls, []);
});

for (const id of ["file-conflict-modal", "merge-review-modal"]) {
  test(`conflict keys: ${id} lets a select and IME handle Escape and Enter`, async t => {
    const h = setup(t);
    await h.show(id);
    const reached = t.mock.fn();
    const select = h.document.createElement("select");
    select.append(h.document.createElement("option"));
    h.el(id).append(select);
    select.addEventListener("keydown", reached);
    select.focus();
    for (const key of ["Escape", "Enter"]) assert.equal(h.press(key).defaultPrevented, false);
    assert.equal(reached.mock.callCount(), 2);
    h.el(id === "file-conflict-modal" ? "file-conflict-cancel" : "merge-review-cancel").focus();
    for (const key of ["Escape", "Enter"]) assert.equal(h.press(key, { isComposing: true }).defaultPrevented, false);
    assert.deepEqual(h.calls, []);
  });
}

test("conflict keys: each dialog takes the focus to Cancel, and closing gives it back", async t => {
  const h = setup(t);
  await h.show("file-conflict-modal");
  assert.equal(h.focused(), "file-conflict-cancel");
  h.el("file-conflict-modal").hidden = true;
  await h.show("merge-review-modal");
  assert.equal(h.focused(), "merge-review-close");
  h.el("merge-review-modal").hidden = true;
  await h.show("file-conflict-modal");
  assert.equal(h.focused(), "file-conflict-cancel");
  await h.show("file-conflict-modal", false);
  assert.equal(h.document.activeElement, h.box);
});

test("conflict keys: a script replaced under the dialog gets no focus from it", async t => {
  const h = setup(t);
  await h.show("file-conflict-modal");
  h.replaceDocument();
  await h.show("file-conflict-modal", false);
  assert.equal(h.document.activeElement, h.document.body);
});

test("conflict keys: focus someone else took while the dialog was up stays there", async t => {
  const h = setup(t);
  await h.show("file-conflict-modal");
  h.el("doc-title").focus();
  await h.show("file-conflict-modal", false);
  assert.equal(h.focused(), "doc-title");
});

test("conflict keys: Escape cancels the dialog in front, once for a held key", async t => {
  const h = setup(t);
  h.press("Escape");
  await h.show("file-conflict-modal");
  h.press("Escape");
  h.press("Escape", { repeat: true });
  h.press("Escape", { isComposing: true });
  h.el("file-conflict-modal").hidden = true;
  await h.show("merge-review-modal");
  h.press("Escape");
  assert.deepEqual(h.calls, [{ name: "cancel", args: [false] }, { name: "cancel", args: [true] }]);
});

for (const id of ["file-conflict-modal", "merge-review-modal"]) {
  test(`conflict keys: Escape in ${id} reaches nothing behind it`, async t => {
    const h = setup(t);
    await h.show(id);
    const behind = t.mock.fn();
    h.document.addEventListener("keydown", behind, true);
    h.press("Escape");
    assert.equal(behind.mock.callCount(), 0);
  });
}

test("conflict keys: Enter and Space choose only after a pause in the typing, and never when held", async t => {
  const h = setup(t);
  await h.show("file-conflict-modal");
  const refused = (key: string, more?: Record<string, unknown>) => h.press(key, more).defaultPrevented;
  assert.equal(refused("Enter"), true);
  h.wait(400);
  assert.equal(refused("a"), false);
  h.wait(400);
  assert.equal(refused(" "), true);
  h.wait(600);
  assert.equal(refused("Enter", { repeat: true }), true);
  h.wait(600);
  assert.equal(refused("Enter"), false);
  h.wait(600);
  assert.equal(refused(" "), false);
});

test("conflict keys: Tab comes back into the dialog from outside it", async t => {
  const h = setup(t);
  await h.show("file-conflict-modal");
  h.box.focus();
  assert.equal(h.press("Tab").defaultPrevented, true);
  assert.equal(h.focused(), "file-conflict-close");
});

test("conflict keys: a dialog drawn above keeps the keyboard until it closes", async t => {
  const h = setup(t);
  h.el("about-modal").hidden = false;
  h.box.focus();
  await h.show("file-conflict-modal");
  assert.equal(h.document.activeElement, h.box);
  const reached = t.mock.fn();
  h.box.addEventListener("keydown", reached);
  for (const key of ["Escape", "Enter"]) assert.equal(h.press(key).defaultPrevented, false);
  assert.equal(reached.mock.callCount(), 2);
  assert.equal(h.press("Tab").defaultPrevented, false);
  assert.deepEqual(h.calls, []);
  await h.show("about-modal", false);
  assert.equal(h.focused(), "file-conflict-cancel");
  await h.show("file-conflict-modal", false);
  assert.equal(h.document.activeElement, h.box);
});

test("conflict keys: a dialog added to the page later is drawn above too", async t => {
  const h = setup(t);
  const later = h.document.createElement("div");
  later.className = "modal-backdrop";
  h.document.body.append(later);
  await h.show("file-conflict-modal");
  assert.equal(h.document.activeElement, h.box);
  later.remove();
  await Promise.resolve();
  assert.equal(h.focused(), "file-conflict-cancel");
});

test("conflict keys: a dialog drawn underneath is taken over, and gets its focus back", async t => {
  const h = setup(t);
  h.el("export-modal").hidden = false;
  h.el("export-close").focus();
  await h.show("file-conflict-modal");
  assert.equal(h.focused(), "file-conflict-cancel");
  await h.show("file-conflict-modal", false);
  assert.equal(h.focused(), "export-close");
});
