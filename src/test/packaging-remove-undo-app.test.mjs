import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSoloDocument, testOnBothEditors } from "./_m4-solo.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { showFlowStep } from "../bootstrap/wiring/flow.ts";
import { nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const find = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const OWN = "Something else has changed since — Ctrl+Z undoes one step at a time.";

async function until(predicate, message) {
  for (let turn = 0; turn < 200 && !predicate(); turn++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(predicate(), message);
}

const image = letter => ({ sha256: letter.repeat(64), mime: "image/png", bytes: 3, width: 1, height: 1 });
const script = () => migrateRows({ title: "Removals", rows: [{ id: "r1", audioText: "Hello", visualText: "Look" }], packaging: {
  thumbnails: [
    { id: "th1", imageRef: image("a"), name: "Wide", note: "Keep the boat", layers: [{ person: "Ann", marks: [{ k: "pen", c: "#f00", w: 4, p: [[1, 1], [2, 2]] }] }] },
    { id: "th2", imageRef: image("b"), name: "Close", note: "", layers: [] }
  ],
  titles: [{ id: "t1", text: "First" }, { id: "t2", text: "Second" }],
  pairs: [{ id: "p1", thumbnailId: "th1", titleId: "t1", ready: true }]
} });

function watch(t) {
  const offers = [], said = [];
  t.mock.method(notices, "showAction", (message, tone, label, run) => offers.push({ message, label, run }));
  t.mock.method(notices, "show", message => said.push(message));
  return { offers, said };
}

async function shown(t) {
  showFlowStep("packaging");
  t.after(() => showFlowStep("split"));
  await until(() => all("#workspace li.pk-title").length === 2, "Packaging is drawn");
}

const removeThumbnail = id => find(`#workspace .pk-tile[data-id="${id}"] [data-act="remove"]`).click();
const removeTitle = id => find(`#workspace .pk-title[data-id="${id}"] [data-act="remove"]`).click();
const packaging = () => JSON.parse(JSON.stringify(currentDocument().packaging));

for (const [what, remove, message] of [["thumbnail", () => removeThumbnail("th1"), "Thumbnail removed"], ["title", () => removeTitle("t1"), "Title removed"]]) {
  testOnBothEditors(`removing a ${what} offers an Undo that brings back exactly that removal`, async t => {
    const { offers, said } = watch(t);
    openSoloDocument(script());
    await shown(t);
    const before = packaging();

    remove();
    assert.deepEqual(offers.map(offer => [offer.message, offer.label]), [[message, "Undo"]]);
    assert.notDeepEqual(packaging(), before);
    offers[0].run();
    await until(() => all("#workspace li.pk-title").length === 2 && all("#workspace .pk-tile").length === 2, "it is back");

    assert.deepEqual(packaging(), before);
    assert.deepEqual(said, []);
  });

  testOnBothEditors(`the ${what} removal's Undo leaves a later edit of one's own alone`, async t => {
    const { offers, said } = watch(t);
    openSoloDocument(script());
    await shown(t);

    remove();
    removeTitle("t2");
    const later = packaging();
    offers[0].run();

    assert.deepEqual(packaging(), later);
    assert.deepEqual(said, [OWN]);
    offers[1].run();
    assert.equal(packaging().titles.some(title => title.id === "t2"), true);
  });

  test(`the ${what} removal's Undo in a shared script keeps a co-writer's change made since`, async t => {
    const { offers, said } = watch(t);
    adoptReplacement(script());
    assert.deepEqual(await hook.enter(), { ok: true });
    t.after(() => { showFlowStep("split"); if (sharedSession()) hook.leave(); });
    await shown(t);
    const before = JSON.parse(JSON.stringify(hook.read().app.packaging));

    remove();
    hook.nativePeer.packaging({ kind: "renameThumbnail", id: "th2", name: "Theirs" });
    await until(() => hook.read().app.packaging.thumbnails.some(item => item.name === "Theirs"), "their change arrives");
    offers[0].run();

    await until(() => JSON.stringify(hook.read().app) === JSON.stringify(hook.read().peer), "both copies agree");
    const { app, peer } = hook.read();
    assert.deepEqual(app, peer);
    assert.deepEqual(JSON.parse(JSON.stringify(app.packaging)), { ...before, thumbnails: before.thumbnails.map(item => item.id === "th2" ? { ...item, name: "Theirs" } : item) });
    assert.deepEqual(said, []);
    assert.equal(nativeEditorRecords() !== null, true);
  });
}
