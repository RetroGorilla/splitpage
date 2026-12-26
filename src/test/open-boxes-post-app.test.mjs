import assert from "node:assert/strict";
import { test } from "node:test";
import { ENGINES, click, ctrlS, headerSays, need, open, put, saveWith, saved, type } from "./_open-boxes.mjs";
import { script, testOnBothEditors, useDocument } from "./_m4-solo.mjs";
import { startNewScript } from "../bootstrap/wiring/file-menu-controls.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { openBoxNames, writeOpenBoxes } from "../bootstrap/wiring/ports/open-boxes.ts";
import { closeWorkspace, openWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";

const pathBox = '#workspace [data-add-form] [name="path"]';
const nameBox = '#workspace [data-add-form] [name="name"]';
const asksOnClose = () => !window.dispatchEvent(new window.Event("beforeunload", { cancelable: true }));

function enterPath(path) {
  openWorkspace("post", "all");
  click('#workspace [data-add="start"]');
  put(need(pathBox));
  type(path);
  click('#workspace [data-add-form] [type="submit"]');
  assert.equal(need(pathBox).value, path);
  assert.equal(document.activeElement, need(nameBox));
}

for (const engine of ENGINES) {
  test(`Save keeps an unnamed Post link pending until it has a name, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    const link = "https://example.com/lut.cube";
    const before = structuredClone(currentDocument().productionTags);
    enterPath(link);
    assert.equal(headerSays(), "Unsaved changes");
    await saveWith(opened, engine, ctrlS);
    assert.equal(headerSays(), "Unsaved changes");
    assert.deepEqual(currentDocument().productionTags, before);
    assert.equal(need(pathBox).value, link);
    assert.equal(writeOpenBoxes(), false);
    assert.deepEqual(openBoxNames(), ["the new item in Post"]);
    assert.equal(unsavedChanges(), true);
    put(need(nameBox));
    type("Look");
    await saveWith(opened, engine, ctrlS);
    const linked = doc => doc.productionTags.filter(item => item.path === link).map(item => item.name);
    assert.deepEqual(linked(currentDocument()), ["Look"]);
    if (opened.file) assert.deepEqual(linked(saved(opened.file)), ["Look"]);
    assert.equal(need(pathBox).value, "");
    assert.equal(unsavedChanges(), false);
  });
}

testOnBothEditors("a visible unnamed Post path prompts on close and stops New script until cancelled", t => {
  useDocument(script("Original"));
  t.after(closeWorkspace);
  const show = t.mock.method(notices, "show", () => {});
  assert.equal(asksOnClose(), false);
  enterPath("edit/grade.cube");
  window.dispatchEvent(new window.Event("pagehide"));
  assert.equal(asksOnClose(), true);
  openWorkspace("post", "sound");
  assert.equal(asksOnClose(), false);
  assert.equal(writeOpenBoxes(), true);
  openWorkspace("post", "all");
  assert.equal(startNewScript(), false);
  assert.match(show.mock.calls.at(-1).arguments[0], /the new item in Post/);
  assert.equal(currentDocument().title, "Original");
  assert.equal(need(pathBox).value, "edit/grade.cube");
  assert.equal(asksOnClose(), true);
  click('#workspace [data-add="cancel"]');
  assert.equal(asksOnClose(), false);
  assert.equal(startNewScript(), true);
});
