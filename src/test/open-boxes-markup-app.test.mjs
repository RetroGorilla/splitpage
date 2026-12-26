import { test } from "node:test";
import assert from "node:assert/strict";
import { ENGINES, NAMES, open, openWithClock, need, put, type, saveWith, ctrlS, saved, hook, elsewhere, settle, packaging, click, script, until, press, ADDS, names, redrawn, box, holds, SHARED, FIELDS, nextTurn, saveNow, shotOf, tagOf, production, peerSet, twins, HELD_PLACES, leaveRefused, ITEMS, scriptShot } from "./_open-boxes.mjs";
import { rewireRunningApp } from "./_app-boot.mjs";
import { restoreDesktop, useDesktopForTest } from "../adapters/desktop/desktop-port.ts";
import { makeFakeDesktopBackend } from "../adapters/desktop/fake-desktop.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { SCHEMA_VERSION } from "../core/document/fields.ts";
import { productionFootage } from "../bootstrap/wiring/broll.ts";
import { showFlowStep } from "../bootstrap/wiring/flow.ts";
import { clipboard, notices } from "../bootstrap/wiring/ports/effects.ts";
import { openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
import { confirmSavedNow, saveBusy, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { openBrollPanel } from "../features/broll/panel.ts";
import { openCommentsPanel, setCommentFilterMode } from "../features/comments/comments.ts";
import { openGearPanel } from "../features/tags/panels.ts";

let restores = 0xb0;

const withId = made => ({ ...made, docId: "d" + (++restores).toString(16).padStart(32, "0") });

const heldNames = () => {
  const made = withId(twins());
  made.rows.push({ id: "r3", audioText: "Seven", visualText: '<span class="broll-key" data-broll-id="b3" contenteditable="false">B-roll:</span> Harbour', status: "todo" });
  return made;
};

test("when a co-writer makes two items with refused names one, Save keeps the first name in the box and offers the other to copy", async t => {
  const made = heldNames();
  made.productionTags.push({ id: "t_a", cat: "prop", name: "Alpha", owner: "", notes: "One", status: "have" },
    { id: "t_b", cat: "prop", name: "Beta", owner: "", notes: "Two", status: "have" });
  const opened = await openWithClock(t, SHARED, made);
  const offered = t.mock.method(notices, "showAction", () => {}), copied = t.mock.method(clipboard, "copyText", async () => true);
  const [place] = HELD_PLACES;
  await leaveRefused(place, { key: "prop alpha", typed: "Mug" });
  await leaveRefused(place, { key: "prop beta", typed: "Mugshot" });
  place.show(ITEMS[0]);
  peerSet("tags", "t_a", { name: "Beta" });
  await redrawn();
  assert.equal(currentDocument().productionTags.filter(tag => tag.name === "Alpha" || tag.name === "Beta").length, 1, "the two are one item");
  offered.mock.resetCalls();
  for (let i = 0; i < 2; i++) await saveNow(opened);
  const told = offered.mock.calls.filter(call => /Two items became one/.test(call.arguments[0]));
  assert.equal(told.length, 1, "one notice, also after a second Save");
  told[0].arguments[3]();
  place.show({ key: "prop beta" });
  assert.deepEqual([need(place.box()).value, ...copied.mock.calls.map(call => call.arguments[0])].sort(), ["Mug", "Mugshot"], "neither name is lost");
});

for (const c of FIELDS.filter(field => !field.live)) {
  test(`${c.name} shows a co-writer's words once the letters typed over the old ones are taken back`, async t => {
    const opened = await open(t, SHARED);
    await c.show();
    const start = need(c.box).value;
    put(need(c.box), 2);
    type("x");
    assert.equal(c.peer("New " + start).kind, "written");
    await settle();
    assert.equal(need(c.box).value, start.slice(0, 2) + "x" + start.slice(2));
    // why: a slow computer must not reach the pause while the extra letter still stands
    Object.assign(opened.timing, { idle: 30, max: 5000 });
    const typed = need(c.box);
    typed.setRangeText("", 2, 3, "end");
    typed.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true }));
    assert.equal(need(c.box).value, start, "a word still being composed is left alone");
    typed.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    assert.equal(need(c.box).value, "New " + start);
    assert.equal(need(c.box).selectionStart, 6, "between the same two letters");
    await new Promise(resolve => setTimeout(resolve, 60));
    elsewhere.focus();
    await nextTurn();
    assert.equal(c.read(currentDocument()), "New " + start);
    assert.equal(c.read(hook.read().peer), "New " + start);
    assert.equal(unsavedChanges(), false);
  });
}

for (const engine of ENGINES) {
  test(`Ctrl+S puts the cursor back in a scene name without scrolling to it, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    box("the scene name").show();
    type("Zed");
    const focus = t.mock.method(window.HTMLElement.prototype, "focus"), select = t.mock.method(window.HTMLInputElement.prototype, "select");
    await saveNow(opened);
    assert.equal(document.activeElement, need(box("the scene name").box));
    assert.ok(focus.mock.callCount() > 0);
    assert.ok(focus.mock.calls.every(call => call.arguments[0]?.preventScroll), "every focus leaves the page where it is");
    assert.equal(select.mock.callCount(), 0);
  });
}

const ANGLED = "if a<b & c>d <b-cam>", ATTACK = "<img src=x onerror=window.hit=1>", TYPED = ANGLED + " " + ATTACK;

const wordsOf = html => new window.DOMParser().parseFromString(html, "text/html").body.textContent;

const scriptShotWords = doc => wordsOf(doc.rows[1].visualText).replace("B-roll:", "").trim();

const PLAIN = [...new Map([...FIELDS, ...NAMES, ...ADDS].map(c => [c.name, c.read === scriptShot ? { ...c, read: scriptShotWords } : c])).values()];

const reopened = doc => migrateRows(JSON.parse(JSON.stringify(doc)));

const liveImages = () => [...document.querySelectorAll("img")].filter(img => img.getAttribute("src") === "x").length;

for (const engine of ENGINES) for (const c of PLAIN) {
  test(`angle brackets and markup typed in ${c.name} stay as typed on screen, in the file and after a reload, in ${engine.name}`, async t => {
    const opened = await openWithClock(t, engine);
    await c.show();
    put(need(c.box), 0, need(c.box).value.length);
    type(TYPED);
    if (c.live) { ctrlS(); if (opened.file) await until(() => !saveBusy() && opened.file.commits.length, "saved"); await settle(); }
    else await saveWith(opened, engine, ctrlS);
    const expected = c.had ? [...c.had, TYPED].sort() : TYPED;
    const read = doc => c.had ? [...c.read(doc)].sort() : c.read(doc);
    assert.deepEqual(read(currentDocument()), expected);
    if (opened.file) assert.deepEqual(read(saved(opened.file)), expected, "the file has the words");
    if (engine.shared) assert.deepEqual(read(hook.read().peer), expected, "the co-writer has the words");
    assert.deepEqual(read(reopened(opened.file ? saved(opened.file) : currentDocument())), expected, "they are there on the next open");
    await redrawn();
    assert.equal(liveImages(), 0);
    assert.equal(window.hit, undefined);
  });
}

for (const engine of ENGINES) {
  test(`the quick-add gear list keeps angle brackets, in ${engine.name}`, async t => {
    await open(t, engine);
    openGearPanel();
    put(need("#gear-quickadd-input"));
    type("\n" + ANGLED);
    click("#gear-quickadd-save");
    await settle();
    assert.deepEqual(names(currentDocument().productionTags.filter(tag => tag.cat === "gear")), ["Lens", ANGLED]);
    assert.deepEqual(names(reopened(currentDocument()).productionTags.filter(tag => tag.cat === "gear")), ["Lens", ANGLED]);
  });

  test(`Undo and Redo give back a note with angle brackets exactly, in ${engine.name}`, async t => {
    await open(t, engine);
    const c = PLAIN.find(field => field.name === "the B-roll side panel Notes");
    await c.show();
    put(need(c.box), 0, need(c.box).value.length);
    type(ANGLED);
    elsewhere.focus();
    await settle();
    assert.equal(c.read(currentDocument()), ANGLED);
    press("z", { ctrlKey: true, code: "KeyZ" });
    await settle();
    assert.equal(c.read(currentDocument()), "Blue");
    press("Z", { ctrlKey: true, shiftKey: true, code: "KeyZ" });
    await settle();
    assert.equal(c.read(currentDocument()), ANGLED);
  });

  test(`a script whose every plain value is markup draws no element from it, in ${engine.name}`, async t => {
    const base = script(ATTACK);
    const more = list => list.map((item, i) => ({ ...item, name: ATTACK + i }));
    const doc = { ...base, schema: SCHEMA_VERSION, titleOrigin: "user", sections: more(base.sections), people: more(base.people),
      productionTags: base.productionTags.map((tag, i) => ({ ...tag, name: tag.cat === "gear" ? ATTACK + i : tag.name, notes: ATTACK, path: ATTACK, owner: "p1" })),
      brollShots: [{ ...base.brollShots[0], name: ATTACK, notes: ATTACK, location: ATTACK, audioRef: ATTACK, owner: "p1", props: [{ id: "", name: ATTACK }] }],
      packaging: { thumbnails: more(base.packaging.thumbnails).map(item => ({ ...item, note: ATTACK })), titles: [{ id: "T1", text: ATTACK }], pairs: [] },
      comments: [{ id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", kind: "anchor", quotedText: ATTACK, author: ATTACK, assignee: ATTACK, body: "x",
        createdAt: "2026-10-01T10:00:00Z", resolved: true, resolvedBy: ATTACK, replies: [{ id: "c2", author: ATTACK, body: "y", createdAt: "2026-10-01T10:00:00Z" }] }] };
    await openWithClock(t, engine, doc);
    const now = currentDocument();
    assert.deepEqual([now.title, now.sections[0].name, now.people[0].name, tagOf(now, "t_mug").notes, tagOf(now, "t_logo").path, shotOf(now).name, shotOf(now).audioRef,
      now.packaging.titles[0].text, now.packaging.thumbnails[0].note, now.comments[0].author, now.comments[0].quotedText, now.comments[0].assignee,
      now.comments[0].resolvedBy, now.comments[0].replies[0].author].map(text => text.replace(/\d$/, "")), Array(14).fill(ATTACK));
    const seen = [];
    const look = async where => { await redrawn(); assert.equal(liveImages(), 0, where); if (document.body.textContent.includes(ATTACK)) seen.push(where); };
    for (const [area, view] of [["production", "overview"], ["production", "items"], ["production", "people"], ["production", "packing"], ["production", "prep"],
      ["production", "broll"], ["post", "assets"], ["post", "vfx"]]) { openWorkspace(area, view); await look(area + " " + view); }
    for (const [view, key] of [["items", "prop mug"], ["broll", "b1"]]) { openWorkspace("production", view); openWorkspaceInspector(key); await look("the inspector of " + key); }
    await packaging();
    await look("packaging");
    showFlowStep("split");
    production("prop mug");
    await look("the Production panel");
    openGearPanel();
    await look("the Gear panel");
    openBrollPanel();
    productionFootage.open("b1");
    await look("the B-roll panel");
    setCommentFilterMode("all");
    openCommentsPanel();
    await look("the comments");
    assert.ok(seen.includes("the comments") && seen.includes("the B-roll panel") && seen.length >= 8, seen.join());
    assert.equal(window.hit, undefined);
  });
}

test("the desktop shell sees an open box as unsaved, and gets its words when it closes or quits", async t => {
  await open(t, ENGINES[0]);
  const states = [];
  let flush = null;
  useDesktopForTest({ ...makeFakeDesktopBackend(), setDocumentState: state => { states.push(state); }, onDraftFlush: run => { flush = run; } });
  t.after(async () => { restoreDesktop(); await rewireRunningApp({}); });
  await rewireRunningApp({});
  adoptReplacement(migrateRows(script("On the desktop")));
  confirmSavedNow();
  assert.equal(states.at(-1).dirty, false);
  const c = box("the Crew new person");
  c.show();
  put(need(c.box));
  type("Zed");
  assert.equal(states.at(-1).dirty, true);
  await flush({});
  assert.ok(holds(c, c.read(currentDocument())), "written before the draft was handed over");
});
