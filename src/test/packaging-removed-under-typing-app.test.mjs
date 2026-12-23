import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { showFlowStep } from "../bootstrap/wiring/flow.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const find = selector => document.querySelector(selector);

async function until(predicate, message) {
  for (let turn = 0; turn < 200 && !predicate(); turn++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(predicate(), message);
}

const image = { sha256: "a".repeat(64), mime: "image/png", bytes: 3, width: 1, height: 1 };

async function enter(t) {
  adoptReplacement(migrateRows({ title: "Typing", rows: [{ id: "r1", audioText: "Hello", visualText: "Look" }], packaging: {
    thumbnails: [{ id: "th1", imageRef: image, name: "Wide", note: "", layers: [] }],
    titles: [{ id: "t1", text: "First" }], pairs: []
  } }));
  const said = [];
  t.mock.method(notices, "show", message => said.push(message));
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { showFlowStep("split"); if (sharedSession()) hook.leave(); });
  showFlowStep("packaging");
  await until(() => find("#workspace .pk-title-text"), "Packaging is drawn");
  return said;
}

function type(selector, words) {
  const box = find(selector);
  box.focus();
  box.value = words;
  box.dispatchEvent(new window.Event("input", { bubbles: true }));
  return box;
}

const kept = () => [...document.querySelectorAll("#workspace .pk-lost .typed-unsaved-item")]
  .map(item => [item.querySelector(".typed-unsaved-label").textContent, item.querySelector("textarea").value]);

const CASES = [
  ["title", ".pk-title-text", { kind: "removeTitle", id: "t1" }, "Removed title: unsaved text", /title was removed/],
  ["thumbnail name", ".pk-tile-name", { kind: "removeThumbnail", id: "th1" }, "Removed thumbnail: unsaved name", /thumbnail was removed.*name/],
  ["thumbnail note", ".pk-tile-note", { kind: "removeThumbnail", id: "th1" }, "Removed thumbnail: unsaved notes", /thumbnail was removed.*note/]
];

for (const [what, selector, change, label, told] of CASES) for (const hidden of [false, true]) {
  test(`words typed into a ${what} a co-writer removes ${hidden ? "while Packaging is hidden" : "under the writer"} are kept`, async t => {
    const said = await enter(t);
    find("#workspace .pk-title-input").value = "Waiting";
    type("#workspace " + selector, "My new words");
    if (hidden) showFlowStep("split");

    hook.nativePeer.packaging(change);
    await until(() => said.length, "the writer is told");
    if (hidden) showFlowStep("packaging");
    await until(() => !find("#workspace " + selector), "the removed record leaves the screen");

    assert.deepEqual(kept(), [[label, "My new words"]]);
    assert.equal(said.length, 1);
    assert.match(said[0], told);
    assert.equal(find("#workspace .pk-title-input").value, "Waiting");

    find('#workspace .pk-lost [data-action="typed-unsaved-dismiss"]').click();
    assert.deepEqual(kept(), []);
  });
}

test("a record removed while nothing is being typed keeps no words and says nothing", async t => {
  const said = await enter(t);

  hook.nativePeer.packaging({ kind: "removeTitle", id: "t1" });
  await until(() => !find("#workspace .pk-title-text"), "the title leaves the screen");

  assert.deepEqual(kept(), []);
  assert.deepEqual(said, []);
});
