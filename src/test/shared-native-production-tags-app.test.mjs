import "./_legacy-solo.mjs";
import { legacyNativeState } from "./_legacy-native-state.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { mintTagId } from "../core/document/tags.ts";
import { replaceText, setMark } from "../core/text/edits.ts";
import { toHtml } from "../core/text/html.ts";
import { namedTagId } from "../core/text/runs.ts";
import { scriptCellOf } from "../bootstrap/richtext.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { sharedCommandRefusalNotice } from "../bootstrap/wiring/ports/shared-command-notices.ts";
import { sharedRecordCommands } from "../bootstrap/wiring/ports/shared-commands.ts";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { enterSharedSession, forceLeaveSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { posToDom, readSelection } from "../features/common/cell-dom.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { applyGearQuickAdd, openGearPanel, openProductionPanel } from "../features/tags/panels.ts";
import { closeFindBar, findQueryChanged, openBulkTag, openFindBar, pickBulkTagCat, runBulkTag } from "../features/find/find.ts";
import { tagFieldOccurrences } from "../features/tags/production-tags.ts";
import { nativeJoinOf, writeNativeSeparator } from "../adapters/collab/native/join-separators.ts";
import { tagPickMemory } from "../features/tags/plain-tags.ts";
import { nativeEntrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";

window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const visual = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
const tick = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const target = { beat: "r1", cell: "visual" };

function adoptScript(visualText, extra) {
  adoptReplacement(migrateRows({ schema: 2, title: "Shared tags", paragraphsDecided: true,
    rows: [{ id: "r1", audioText: "Narration", visualText }], ...extra }));
}

async function start(t, visualText, extra = {}, legacy = false) {
  const fixture = nativeEntrySwitchFixture();
  const { errors } = fixture;
  const ports = { ...fixture.ports, commandRefused: sharedCommandRefusalNotice(notices) };
  adoptScript(visualText, extra);
  undoOwner().flush();
  writerControls().openWriter();
  let native;
  assert.deepEqual(await enterSharedSession(ports, (doc, failed) => {
    const opened = openNativeEditor(ports, doc, failed, legacy ? legacyNativeState(doc) : undefined);
    native = opened.native;
    return opened.backend;
  }), { ok: true });
  writerControls().closeWriter();
  const peer = openNativeSession({ kind: "state", state: native.encodeState() }, { actor: "Peer" });
  t.after(() => { peer.close(); forceLeaveSharedSession(); assert.deepEqual(errors, []); });
  return { native, peer };
}

function panelCard(t, panel, mode, key) {
  if (panel === "production") openProductionPanel();
  else openGearPanel();
  t.after(() => document.getElementById(panel + "-close").click());
  document.querySelector(`#${panel}-modes [data-group="${mode}"]`).click();
  const cards = () => document.querySelectorAll(`#${panel}-list .tag-entity[data-key="${key}"]`);
  if (!cards()[0].classList.contains("is-expanded")) cards()[0].querySelector(".tag-entity-head").click();
  return (selector, index = 0) => cards()[index]?.querySelector(selector);
}

async function peerTypesInAudio(native, peer) {
  const at = peer.commands.anchorText({ beat: "r1", cell: "narration" }, 0, 0);
  assert.equal(at.kind, "anchored");
  assert.equal(peer.commands.typeText(at.range, "Now ", {}).kind, "written");
  await exchange(native, peer);
}

test("shared tag menu keeps Delete and keyboard focus through peer typing until confirmation", async t => {
  const { native, peer } = await start(t, "", { productionTags: [{ id: "t_lamp", cat: "prop", name: "Lamp" }] });
  const card = panelCard(t, "production", "cat", "prop lamp");
  const remove = () => card('[data-action="tag-delete"]');
  card(".tag-more-btn").click();
  remove().focus();
  remove().click();
  await peerTypesInAudio(native, peer);
  assert.equal(card(".tag-menu").hidden, false);
  assert.equal(card(".tag-more-btn").getAttribute("aria-expanded"), "true");
  assert.equal(remove().textContent, "Confirm?");
  assert.equal(document.activeElement, remove());
  remove().click();
  await exchange(native, peer);
  assert.deepEqual(currentDocument().productionTags, []);
  assert.equal(currentDocument().rows[0].audioText, "Now Narration");
});

test("shared tag menu follows the second scene copy and respects Escape on later redraws", async t => {
  const { native, peer } = await start(t, "", {
    rows: ["r1", "r2"].map(id => ({ id, audioText: "Narration", visualText: lamp("Lamp") })),
    sections: [{ id: "H1", name: "One", firstSceneId: "r1" }, { id: "H2", name: "Two", firstSceneId: "r2" }]
  });
  const card = panelCard(t, "production", "by-scene", "prop lamp");
  card(".tag-more-btn", 1).click();
  await peerTypesInAudio(native, peer);
  assert.equal(card(".tag-menu", 0).hidden, true);
  assert.equal(card(".tag-menu", 1).hidden, false);
  const rename = card('[data-action="tag-rename"]', 1);
  assert.equal(document.activeElement, rename);
  rename.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  assert.equal(document.activeElement, card(".tag-more-btn", 1));
  await peerTypesInAudio(native, peer);
  assert.equal(card(".tag-menu", 1).hidden, true);
  assert.equal(card(".tag-more-btn", 1).getAttribute("aria-expanded"), "false");
});

test("shared tag menu and confirmation stay with their scene when an earlier copy disappears", async t => {
  const { native, peer } = await start(t, "", {
    rows: ["r1", "r2"].map(id => ({ id, audioText: "Narration", visualText: lamp("Lamp") })),
    sections: [{ id: "H1", name: "One", firstSceneId: "r1" }, { id: "H2", name: "Two", firstSceneId: "r2" }]
  });
  const card = panelCard(t, "production", "by-scene", "prop lamp");
  card(".tag-more-btn", 1).click();
  const remove = '[data-action="tag-remove"]';
  card(remove, 1).focus();
  card(remove, 1).click();
  const range = peer.commands.anchorText(target, 0, 4);
  assert.equal(range.kind, "anchored");
  assert.equal(peer.commands.deleteText(range.range).kind, "written");
  await exchange(native, peer);
  assert.equal(card(".tag-more-btn", 1), undefined);
  assert.equal(card(".tag-menu").hidden, false);
  assert.equal(card(remove).textContent, "Confirm?");
  assert.equal(document.activeElement, card(remove));
  card(remove).click();
  await exchange(native, peer);
  assert.equal(currentDocument().rows[1].visualText, "Lamp");
});

for (const view of ["prep", "cat"]) test("in a shared script an item's notes stay open in Production when Edit tag renames it: " + view, async t => {
  const { native, peer } = await start(t, "Bring " + lamp("Lamp"), { productionTags: [{ id: "t_lamp", cat: "prop", name: "Lamp" }] });
  const layout = document.getElementById("root").style;
  layout.setProperty("--side-panels-beside-script", "1");
  t.after(() => { layout.removeProperty("--side-panels-beside-script"); });
  if (view === "cat") panelCard(t, "production", "cat", "prop lamp");
  else {
    openProductionPanel();
    t.after(() => document.getElementById("production-close").click());
    document.querySelector('#production-modes [data-group="prep"]').click();
    document.querySelector('#production-list [data-prep="requirements"]').click();
    document.querySelector('#production-list .prep-resource-name [data-prep="notes"]').click();
  }
  const open = () => document.querySelector("#production-list .tag-notes-input")?.closest(".tag-entity").dataset.key;
  assert.equal(open(), "prop lamp");
  editMention(0, "Torch").click();
  await peerTypesInAudio(native, peer);
  assert.deepEqual(currentDocument().productionTags.map(tag => tag.name), ["Torch"]);
  assert.equal(document.getElementById("production-panel").hidden, false);
  assert.equal(open(), "prop torch");
});

test("shared tag menu keeps the Gear status choice and closes after a pick", async t => {
  const { native, peer } = await start(t, "", { productionTags: [{ id: "t_lamp", cat: "gear", name: "Lamp" }] });
  const card = panelCard(t, "gear", "flat", "gear lamp");
  card(".tag-status-menu-btn").click();
  const pick = () => card(".tag-menu-item[data-status]:not(.is-active)");
  pick().focus();
  const status = pick().dataset.status;
  await peerTypesInAudio(native, peer);
  assert.equal(card(".tag-status-seg").hidden, false);
  assert.equal(card(".tag-more .tag-menu").hidden, true);
  assert.equal(document.activeElement, pick());
  pick().click();
  assert.equal(document.activeElement, card(".tag-status-menu-btn"), "focus returns before the next peer update");
  await exchange(native, peer);
  assert.equal(card(".tag-status-seg").hidden, true);
  assert.equal(currentDocument().productionTags[0].status, status);
  assert.equal(document.activeElement, card(".tag-status-menu-btn"));
});

test("shared tag menu leaves outside focus alone and stays gone when the peer removes the tag", async t => {
  const { native, peer } = await start(t, "", { productionTags: [{ id: "t_lamp", cat: "prop", name: "Lamp" }] });
  const card = panelCard(t, "production", "cat", "prop lamp");
  card(".tag-more-btn").click();
  const outside = document.getElementById("production-close");
  outside.focus();
  await peerTypesInAudio(native, peer);
  assert.equal(card(".tag-menu").hidden, false);
  assert.equal(document.activeElement, outside);
  assert.equal(peer.commands.changeRegistry({ kind: "remove", collection: "tags", ids: ["t_lamp"] }).kind, "written");
  await exchange(native, peer);
  assert.equal(card(".tag-menu"), undefined);
  assert.equal(peer.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.equal(card(".tag-menu").hidden, true);
  assert.equal(document.activeElement, outside);
});

function select(from, to = from) {
  const node = visual();
  node.focus();
  setCellSelection(node, from, to);
}

function fieldInput() {
  const input = document.querySelector(".tag-field .tag-field-input");
  assert.ok(input, "the tag field is open");
  return input;
}

function fieldKey(key, init = {}) {
  return fieldInput().dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...init }));
}

function fieldType(value) {
  const input = fieldInput();
  input.value = value;
  input.setSelectionRange(value.length, value.length);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

function fieldToItem(name) {
  const sample = () => document.querySelector(".tag-field .tag-field-row.is-on .tag-sample")?.textContent;
  for (let step = 0; step < 12 && sample() !== name; step++) fieldKey("ArrowUp");
  assert.equal(sample(), name, "Up reaches " + name);
}

function asNew(cat) {
  const row = document.querySelector(`.tag-field .tag-field-new[data-tag-cat="${cat}"]`);
  assert.ok(row, "the list offers the category");
  row.click();
}

function shownVisual() {
  return visual().textContent.replaceAll(String.fromCharCode(0x200b), "");
}

function tagButton() {
  visual().closest(".field-wrap").querySelector('[data-cmd="tag"]').click();
}

function toolbar(from, to, cat) {
  select(from, to);
  tagButton();
  assert.ok(document.querySelector(".tag-field"), "selection opens the tag field");
  asNew(cat);
  assert.equal(document.querySelector(".tag-field"), null);
}

function type(text, cell = visual) {
  for (const char of text) {
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: char });
    Object.defineProperty(event, "getTargetRanges", { value: () => [document.getSelection().getRangeAt(0).cloneRange()] });
    assert.equal(cell().dispatchEvent(event), false);
  }
}

function tab() {
  return keydown("Tab");
}

function keydown(key) {
  return visual().dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key }));
}

function quickAddLamp() {
  openGearPanel();
  document.getElementById("gear-quickadd-input").value = "Lamp";
  applyGearQuickAdd();
  document.getElementById("gear-close").click();
}

const lamp = words => `<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Lamp">${words}</span>`;

function editMention(index, words) {
  const tag = visual().querySelectorAll(".tag-anchor")[index];
  tag.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  const edit = document.getElementById("tag-edit-action");
  edit.click();
  assert.equal(tag.getAttribute("contenteditable"), "true");
  tag.innerHTML = words;
  tag.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: tag.textContent }));
  return edit;
}

const COMMENTED = { comments: [{ id: "c1", author: "Ann", createdAt: "2026-11-13T10:00:00.000Z", rowId: "r1", field: "visualText",
  anchorId: "c1", body: "note", quotedText: "Hat", resolved: false, resolvedAt: null, resolvedBy: null, replies: [] }] };
const hat = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Hat">Hat</span>';

for (const [kind, visualText, extra] of [
  ["comment", 'Say <span class="cmt-anchor" data-cmt="c1">' + hat + "</span> to " + hat, COMMENTED],
  ["link", 'Say <a href="https://example.com/" target="_blank" rel="noopener">' + hat + "</a> to " + hat, {}],
  ["direction", 'Say <span class="stage-dir">' + hat + "</span> to " + hat, {}]
]) {
  for (const words of ["HAT", "<b>Hat</b>", "<i>hAt</i>"]) {
    test(`a shared ${kind}ed mention finished as ${words} matches the single-user result`, { timeout: 10000 }, async t => {
      adoptScript(visualText, extra);
      undoOwner().flush();
      editMention(0, words).click();
      const single = currentDocument().rows[0].visualText;
      assert.notEqual(single, visualText);
      const { native, peer } = await start(t, visualText, extra);
      editMention(0, words).click();
      await exchange(native, peer);
      assert.equal(currentDocument().rows[0].visualText, single);
    });
  }
}

test("finishing an edited ruled mention in a shared script renames the item and every mention on every copy, and one Undo restores them", { timeout: 10000 }, async t => {
  const { native, peer } = await start(t, "Bring " + lamp("Lamp") + " and " + lamp("lamp"));
  const show = t.mock.method(notices, "show", () => {});
  const before = native.document();
  const revision = native.revision();
  const edit = editMention(1, "Torch");
  assert.equal(native.revision(), revision);
  edit.click();
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "Torch", "Torch"], ["prop", "Torch", "Torch"]]);
  assert.deepEqual(currentDocument().productionTags.map(tag => tag.name), ["Torch"]);
  assert.deepEqual(show.mock.calls.at(-1).arguments, ["Renamed to Torch and updated 2 mentions", "ok"]);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(native.document(), { ...before, rows: [{ ...before.rows[0], updatedAt: new Date(0).toISOString(), updatedBy: "Editor" }] });
  assert.equal(native.commands.redo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "Torch", "Torch"], ["prop", "Torch", "Torch"]]);
});

for (const [words, shown, labels] of [
  ["LAMP", "Bring LAMP and lamp", [["prop", "Lamp", "LAMP"], ["prop", "Lamp", "lamp"]]],
  ["", "Bring  and lamp", [["prop", "Lamp", "lamp"]]]
]) {
  test(`finishing a shared mention edit to ${JSON.stringify(words)} keeps the name and writes only that mention, undoably`, { timeout: 10000 }, async t => {
    const { native, peer } = await start(t, "Bring " + lamp("Lamp") + " and " + lamp("lamp"));
    const before = native.document();
    editMention(0, words).click();
    await exchange(native, peer);
    assert.equal(visual().textContent.replaceAll(String.fromCharCode(0x200b), ""), shown);
    assert.deepEqual(tags(), labels);
    assert.deepEqual(currentDocument().productionTags.map(tag => tag.name), ["Lamp"]);
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.deepEqual(native.document(), before);
  });
}

for (const [words, expected] of [
  ["LAMP", [["prop", "Lamp", "Lamp"], ["prop", "Lamp", "LAMP"]]],
  ["<b>Torch</b>", [["prop", "Torch", "Torch"], ["prop", "Torch", "Torch"]]],
  ["", [["prop", "Lamp", "Lamp"]]]
]) {
  test("Edit tag on the second joined Visual mention matches solo for " + JSON.stringify(words), async t => {
    adoptScript(lamp("Lamp") + "<br>" + lamp("Lamp"));
    undoOwner().flush();
    editMention(1, words).click();
    const solo = currentDocument().rows[0].visualText;
    const { native, peer } = await start(t, "", { rows: [
      { id: "r1", audioText: "One", visualText: lamp("Lamp") },
      { id: "r2", audioText: "Two", visualText: lamp("Lamp") }
    ] });
    assert.equal(peer.commands.joinRow("r2", "r1", " ").kind, "written");
    await exchange(native, peer);
    const before = native.document().rows[0].visualText;
    editMention(1, words).click();
    await exchange(native, peer);
    assert.deepEqual(tags(), expected);
    const after = native.document().rows[0].visualText;
    assert.equal(after, solo);
    if (words.includes("Torch")) {
      const mentions = visual().querySelectorAll(".tag-anchor");
      assert.equal(mentions[0].querySelector("b,strong"), null);
      assert.equal(mentions[1].querySelector("b,strong")?.textContent, "Torch");
    }
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.equal(native.document().rows[0].visualText, before);
    assert.equal(native.commands.redo().kind, "written");
    await exchange(native, peer);
    assert.equal(native.document().rows[0].visualText, after);
  });
}

test("a shared mention edit onto another item's name is refused with the single-user notice and writes nothing", { timeout: 10000 }, async t => {
  const { native } = await start(t, "Bring " + lamp("Lamp") + ' and <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Torch">Torch</span>');
  const show = t.mock.method(notices, "show", () => {});
  const before = JSON.stringify(native.document());
  editMention(0, "torch").click();
  assert.equal(JSON.stringify(native.document()), before);
  assert.equal(visual().querySelector(".tag-anchor").textContent, "Lamp");
  assert.deepEqual(show.mock.calls.at(-1).arguments, ["Not renamed: Torch is already a tag in this category.", "warn"]);
});

for (const cat of ["sound", "vfx"]) {
  test("Edit tag changes only the chosen shared " + cat + " cue's words and preserves the item", { timeout: 10000 }, async t => {
    const cue = words => '<span class="tag-anchor" data-tag-cat="' + cat + '" data-tag-name="Weather">' + words + '</span>';
    const { native, peer } = await start(t, "Hear " + cue("rain") + " over " + cue("wind"));
    const show = t.mock.method(notices, "show", () => {});
    const before = native.document();
    editMention(0, "<b>storm</b>").click();
    await exchange(native, peer);
    assert.deepEqual(tags(), [[cat, "Weather", "storm"], [cat, "Weather", "wind"]]);
    assert.equal(visual().querySelector(".tag-anchor b, .tag-anchor strong")?.textContent, "storm");
    assert.deepEqual(peer.document().productionTags, before.productionTags);
    assert.deepEqual(show.mock.calls, []);
    const after = native.document();
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.deepEqual(native.document(), before);
    assert.equal(native.commands.redo().kind, "written");
    await exchange(native, peer);
    assert.deepEqual(native.document(), after);
  });
}

test("editing a shared VFX cue keeps its nested prop and accepts descriptions longer than an item name", async t => {
  const { native, peer } = await start(t, '<span class="tag-anchor" data-tag-cat="vfx" data-tag-name="Glow">Light the ' + lamp("Lamp") + '</span>');
  const before = native.document();
  const description = "Light the " + "distant ".repeat(12);
  editMention(0, description + lamp("Lamp")).click();
  await exchange(native, peer);
  assert.deepEqual(tags(), [["vfx", "Glow", description + "Lamp"], ["prop", "Lamp", "Lamp"]]);
  assert.deepEqual(peer.document().productionTags, before.productionTags);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(native.document(), before);
});

test("a peer edit beside a shared sound cue being edited keeps the drafted words and the peer change", async t => {
  const { native, peer } = await start(t, 'Hear <span class="tag-anchor" data-tag-cat="sound" data-tag-name="Weather">rain</span>');
  const show = t.mock.method(notices, "show", () => {});
  editMention(0, "thunder");
  const at = peer.commands.anchorText(target, 0, 0);
  assert.equal(at.kind, "anchored");
  assert.equal(peer.commands.typeText(at.range, "Now ", {}).kind, "written");
  await exchange(native, peer);
  assert.equal(shownVisual(), "Now Hear thunder");
  assert.equal(visual().querySelector("[data-tag-editing]").textContent, "thunder");
  assert.equal(currentDocument().rows[0].visualText, native.document().rows[0].visualText);
  document.getElementById("tag-edit-action").click();
  await exchange(native, peer);
  assert.equal(shownVisual(), "Now Hear thunder");
  assert.deepEqual(tags(), [["sound", "Weather", "thunder"]]);
  assert.deepEqual(show.mock.calls, []);
});

test("a peer's same-cell edit beside a prop being edited keeps the peer text and the drafted name", { timeout: 10000 }, async t => {
  const { native, peer } = await start(t, 'Bring <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Hat">Hat</span>');
  const show = t.mock.method(notices, "show", () => {});
  const tag = visual().querySelector(".tag-anchor");
  tag.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  document.getElementById("tag-edit-action").click();
  assert.equal(tag.getAttribute("contenteditable"), "true");
  tag.textContent = "Cap";
  tag.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "Cap" }));
  const at = peer.commands.anchorText(target, 0, 0);
  assert.equal(at.kind, "anchored");
  assert.equal(peer.commands.typeText(at.range, "Now ", {}).kind, "written");
  await exchange(native, peer);
  assert.equal(shownVisual(), "Now Bring Cap");
  assert.equal(visual().querySelector("[data-tag-editing]").textContent, "Cap");
  assert.match(currentDocument().rows[0].visualText, />Hat</, "the draft is not stored yet");
  assert.deepEqual(show.mock.calls, []);
  document.getElementById("tag-edit-action").click();
  await exchange(native, peer);
  assert.equal(shownVisual(), "Now Bring Cap");
  assert.deepEqual(tags(), [["prop", "Cap", "Cap"]]);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Renamed to Cap and updated 1 mention", "ok"]]);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.equal(shownVisual(), "Now Bring Hat", "undo takes back the rename and leaves the peer's words");
});

const peerWrites = (peer, cell, from, to, text) => {
  const at = peer.commands.anchorText({ beat: "r1", cell }, from, to);
  assert.equal(at.kind, "anchored");
  const outcome = text ? peer.commands.typeText(at.range, text, {}) : peer.commands.deleteText(at.range);
  assert.equal(outcome.kind, "written");
};
const cueOf = (cat, name, words = name) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${words}</span>`;

for (const [place, field] of [["visualText", "visualText"], ["audioText", "audioText"], ["Writer audioText", "audioText"]]) for (const cat of ["prop", "vfx"]) {
  const cell = field === "visualText" ? "visual" : "narration", writer = place.startsWith("Writer");
  const shown = () => document.querySelector(writer ? '#writer-doc .wr-beat[data-id="r1"]' : `#rows .cell-editable[data-id="r1"][data-field="${field}"]`);
  const host = () => writer ? document.getElementById("writer-doc") : shown();
  const words = () => shown().textContent.replaceAll(String.fromCharCode(0x200b), "");
  async function startCell(t, html) {
    const started = await (field === "visualText" ? start(t, html) : start(t, "Wide", { rows: [{ id: "r1", audioText: html, visualText: "Wide" }] }));
    if (writer) {
      writerControls().openWriter();
      t.after(() => writerControls().closeWriter());
    }
    return started;
  }
  function edit(index, letters) {
    const tag = shown().querySelectorAll(".tag-anchor")[index];
    if (writer) document.getSelection().collapse(tag.firstChild, 1);
    for (const type of ["mousedown", "mouseup"]) tag.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true }));
    document.dispatchEvent(new window.Event("selectionchange"));
    document.getElementById("tag-edit-action").click();
    typeDraft(letters, letters.length);
  }
  function typeDraft(letters, caret) {
    const tag = shown().querySelector("[data-tag-editing]");
    tag.textContent = letters;
    setCellSelection(tag, caret);
    tag.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: letters.at(-1) }));
  }

  test(`Edit tag on a ${cat} in shared ${place} follows the tag through a co-writer's typing on both sides`, { timeout: 20000 }, async t => {
    const { native, peer } = await startCell(t, "One " + cueOf(cat, "glow") + " two");
    const show = t.mock.method(notices, "show", () => {});
    edit(0, "cu");
    peerWrites(peer, cell, 0, 0, "Now ");
    await exchange(native, peer);
    assert.equal(words(), "Now One cu two");
    assert.equal(document.activeElement, host());
    assert.deepEqual(cellSelection(shown()), { from: 10, to: 10 }, "the caret stays in the tag");
    typeDraft("cup", 2);
    peerWrites(peer, cell, 16, 16, " end");
    peerWrites(peer, cell, 12, 12, "!");
    await exchange(native, peer);
    assert.equal(words(), "Now One cup! two end");
    assert.deepEqual(cellSelection(shown()), { from: 10, to: 10 });
    document.getElementById("tag-edit-action").click();
    await exchange(native, peer);
    assert.equal(words(), "Now One cup! two end");
    assert.deepEqual(cellSelection(shown()), { from: 11, to: 11 }, "the caret is right after the tag");
    assert.equal(peer.document().rows[0][field].replace(/<[^>]*>/g, ""), "Now One cup! two end");
    assert.doesNotMatch(show.mock.calls.map(call => call.arguments[0]).join(), /wasn't applied/);
  });

  for (const [what, change] of [
    ["types inside the tag", peer => peerWrites(peer, cell, 6, 6, "a")],
    ["deletes a letter of the tag", peer => peerWrites(peer, cell, 4, 5)],
    ["deletes the tag", peer => peerWrites(peer, cell, 4, 8)],
    ["removes the item", peer => {
      const { cat: from, name } = peer.document().productionTags[0];
      assert.equal(peer.commands.changeRegistry({ kind: "untag", tags: [{ cat: from, name }], ids: [], attribution: { by: "Peer", at: "2026-11-13T10:00:00.000Z" } }).kind, "written");
    }]
  ]) {
    test(`Edit tag on a ${cat} in shared ${place} ends with the notice when a co-writer ${what}`, { timeout: 20000 }, async t => {
      const { native, peer } = await startCell(t, "One " + cueOf(cat, "glow") + " two");
      const show = t.mock.method(notices, "show", () => {});
      edit(0, "cup");
      change(peer);
      await exchange(native, peer);
      assert.equal(shown().querySelector("[data-tag-editing]"), null);
      assert.equal(words(), native.document().rows[0][field].replace(/<[^>]*>/g, ""));
      assert.doesNotMatch(words(), /cup/);
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Tag edit wasn't applied because the text changed.", "warn"]]);
    });
  }
}

for (const [how, end] of [
  ["Escape", () => document.getElementById("writer-doc").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))],
  ["Enter and nothing changed", () => document.getElementById("writer-doc").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))],
  ["the caret moved to another beat", () => {
    document.getSelection().collapse(document.querySelector('#writer-doc .wr-beat[data-id="r3"]').firstChild, 3);
    document.dispatchEvent(new window.Event("selectionchange"));
  }]
]) test(`a beat whose tag is open in the shared Writer keeps up with a co-writer's changes around it, ended by ${how}`, { timeout: 20000 }, async t => {
  const { native, peer } = await start(t, "", { rows: [
    { id: "r1", audioText: "One two", visualText: "Wide", status: "todo" },
    { id: "r2", audioText: "Grab " + cueOf("prop", "cup") + " now", visualText: "Wide", status: "todo" },
    { id: "r3", audioText: "Last", visualText: "Wide", status: "todo" }
  ] });
  writerControls().openWriter();
  t.after(() => writerControls().closeWriter());
  const beats = () => [...document.querySelectorAll("#writer-doc .wr-beat")];
  const beat = () => beats().find(el => el.dataset.id === "r2");
  assert.deepEqual(beats().map(el => el.dataset.num), ["A.1", "A.2", "A.3"]);
  const tag = beat().querySelector(".tag-anchor");
  document.getSelection().collapse(tag.firstChild, 1);
  for (const type of ["mousedown", "mouseup"]) tag.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true }));
  document.dispatchEvent(new window.Event("selectionchange"));
  document.getElementById("tag-edit-action").click();
  assert.ok(beat().querySelector("[data-tag-editing]"));
  const text = beat().textContent;
  peerWrites(peer, "narration", 7, 7, " ");
  const at = peer.commands.anchorText({ beat: "r1", cell: "narration" }, 3);
  assert.equal(at.kind, "anchored");
  assert.equal(peer.commands.splitRow(at.range).kind, "written");
  assert.equal(peer.commands.setField({ kind: "beat", id: "r2", field: "status" }, "shot").kind, "written");
  await exchange(native, peer);
  assert.ok(beat().querySelector("[data-tag-editing]"), "the edit stays open");
  assert.equal(beat().textContent, text, "the open beat's text is not touched");
  end();
  assert.equal(beat().querySelector("[data-tag-editing]"), null);
  assert.deepEqual(beats().map(el => el.dataset.num), ["A.1", "A.2", "A.3", "A.4"]);
  assert.equal(beat().classList.contains("is-filmed"), true);
  assert.equal(beat().classList.contains("no-gap"), true);
});

test("Edit tag in the shared Writer Visual box follows a co-writer's typing in the same beat", { timeout: 20000 }, async t => {
  const { native, peer } = await start(t, "One " + cueOf("vfx", "glow") + " two");
  const show = t.mock.method(notices, "show", () => {});
  writerControls().openWriter();
  t.after(() => writerControls().closeWriter());
  window.__writerFlowTest.openVisual("r1");
  const box = () => document.querySelector('.wr-flow-visual-text[data-id="r1"]');
  box().querySelector(".tag-anchor").dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  document.getElementById("tag-edit-action").click();
  const tag = box().querySelector("[data-tag-editing]");
  tag.textContent = "cup";
  setCellSelection(tag, 1);
  tag.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "p" }));
  peerWrites(peer, "visual", 0, 0, "Now ");
  await exchange(native, peer);
  assert.equal(box().querySelector("[data-tag-editing]")?.textContent, "cup");
  assert.equal(document.activeElement, box());
  assert.deepEqual(cellSelection(box()), { from: 9, to: 9 });
  document.getElementById("tag-edit-action").click();
  await exchange(native, peer);
  assert.equal(native.document().rows[0].visualText.replace(/<[^>]*>/g, ""), "Now One cup two");
  assert.equal(box().textContent.replaceAll(String.fromCharCode(0x200b), ""), "Now One cup two");
  assert.deepEqual(cellSelection(box()), { from: 11, to: 11 });
  assert.deepEqual(show.mock.calls, []);
});

test("Edit tag on a shared cue ends with the notice when a co-writer changes the tag's category", { timeout: 20000 }, async t => {
  const { native, peer } = await start(t, "One " + cueOf("vfx", "glow") + " two");
  const show = t.mock.method(notices, "show", () => {});
  editMention(0, "cup");
  assert.equal(peer.commands.changeTag(target, { id: namedTagId("vfx", "glow"), start: 4, end: 8, depth: 0, cat: "sound", name: "glow", words: "glow" }).kind, "written");
  await exchange(native, peer);
  assert.equal(visual().querySelector("[data-tag-editing]"), null);
  assert.deepEqual(tags(), [["sound", "glow", "glow"]]);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Tag edit wasn't applied because the text changed.", "warn"]]);
});

test("a shared tag emptied in Edit tag stays open for a new name through a co-writer's typing", { timeout: 20000 }, async t => {
  const { native, peer } = await start(t, "Bring " + lamp("Lamp") + " now");
  editMention(0, "");
  peerWrites(peer, "visual", 0, 0, "Now ");
  await exchange(native, peer);
  const open = visual().querySelector("[data-tag-editing]");
  assert.equal(open?.textContent, "\u200b");
  open.textContent = "Torch";
  open.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "h" }));
  document.getElementById("tag-edit-action").click();
  await exchange(native, peer);
  assert.equal(shownVisual(), "Now Bring Torch now");
  assert.deepEqual(tags(), [["prop", "Torch", "Torch"]]);
});

test("Edit tag on a tag in a joined shared cell follows a co-writer's typing in the row above it", { timeout: 20000 }, async t => {
  const { native, peer } = await start(t, "", { rows: [
    { id: "r1", audioText: "One", visualText: "Wide" }, { id: "r2", audioText: "Two", visualText: "Bring " + lamp("Lamp") }
  ] });
  assert.equal(peer.commands.joinRow("r2", "r1", " ").kind, "written");
  await exchange(native, peer);
  editMention(0, "Torch");
  peerWrites(peer, "visual", 0, 0, "Now ");
  await exchange(native, peer);
  assert.equal(visual().querySelector("[data-tag-editing]").textContent, "Torch");
  document.getElementById("tag-edit-action").click();
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "Torch", "Torch"]]);
  assert.match(shownVisual(), /^Now Wide\s*Bring Torch$/);
});

test("shared Gear Quick Add undo keeps a peer's label and edited entry through reload", async t => {
  const { native, peer } = await start(t, "Lamp");
  quickAddLamp();
  await exchange(native, peer);
  const [{ id }] = peer.document().productionTags;
  const third = openNativeSession({ kind: "state", state: native.encodeState() }, { actor: "Third" });
  t.after(() => third.close());
  const label = peer.commands.anchorText(target, 0, 4);
  assert.equal(label.kind, "anchored");
  assert.equal(peer.commands.labelVisual(label.range, { cat: "gear", name: "Lamp", words: "Lamp" }).kind, "written");
  assert.equal(third.commands.changeRegistry({ kind: "set", collection: "tags", ids: [id],
    fields: { notes: "Bring a spare bulb", status: "have" } }).kind, "written");
  assert.equal(applyNativePeerUpdate(native, third.encodeState()), true);
  await exchange(native, peer);
  const undo = native.commands.undo();
  await exchange(native, peer);
  assert.equal(applyNativePeerUpdate(third, native.encodeState()), true);
  assert.deepEqual(third.document(), native.document());
  assert.deepEqual(tags(), [["gear", "Lamp", "Lamp"]]);
  assert.deepEqual(currentDocument().productionTags.map(tag => [tag.id, tag.notes, tag.status]), [[id, "Bring a spare bulb", "have"]]);
  assert.equal(undo.kind, "unchanged");
  const reopened = openNativeSession({ kind: "state", state: native.encodeState() }, { actor: "Reopened" });
  t.after(() => reopened.close());
  assert.deepEqual(reopened.document(), native.document());
});

test("standalone Gear Quick Add undo removes the added record", () => {
  adoptReplacement(migrateRows({ schema: 2, title: "Standalone gear", paragraphsDecided: true,
    rows: [{ id: "r1", audioText: "Narration", visualText: "Lamp" }] }));
  undoOwner().flush();
  quickAddLamp();
  assert.deepEqual(currentDocument().productionTags.map(tag => tag.name), ["Lamp"]);
  select(0);
  visual().dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
  assert.deepEqual(currentDocument().productionTags, []);
});

test("redo restores the original label name when a peer renamed its orphaned entry", async t => {
  const { native, peer } = await start(t, "Lamp");
  toolbar(0, 4, "prop");
  await exchange(native, peer);
  const [{ id }] = peer.document().productionTags;
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.equal(peer.commands.changeRegistry({ kind: "set", collection: "tags", ids: [id], fields: { name: "New lamp" } }).kind, "written");
  await exchange(native, peer);
  assert.equal(native.commands.redo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "Lamp", "Lamp"]]);
  assert.deepEqual(currentDocument().productionTags.map(tag => [tag.id, tag.name]), [[id, "New lamp"], [mintTagId("prop", "Lamp"), "Lamp"]]);
  assert.deepEqual(migrateRows(JSON.parse(JSON.stringify(currentDocument()))).productionTags, currentDocument().productionTags);
});

async function exchange(native, peer) {
  assert.equal(applyNativePeerUpdate(native, peer.encodeState()), true);
  assert.equal(applyNativePeerUpdate(peer, native.encodeState()), true);
  await tick();
  assert.deepEqual(currentDocument(), native.document());
  assert.deepEqual(native.document(), peer.document());
}

function tags() {
  return [...visual().querySelectorAll(".tag-anchor")].map(tag => [tag.dataset.tagCat, tag.dataset.tagName, tag.textContent]);
}

for (const [keyword, cat] of [["prop", "prop"], ["location", "location"], ["cast", "cast"], ["vfx", "vfx"], ["sfx", "sound"], ["gear", "gear"], ["loc", "location"], ["music", "sound"]]) {
  for (const route of keyword === cat || keyword === "sfx" ? ["toolbar", "typed"] : ["typed"]) {
    test(`${route} creates an undoable shared Visual ${keyword} tag`, async t => {
      const { native, peer } = await start(t, route === "typed" ? "" : "  Lamp");
      if (route === "typed") { select(0); type(`${keyword}: Lamp`); await exchange(native, peer); }
      const before = currentDocument().rows[0].visualText;
      const updates = [];
      const stop = native.subscribeLocalUpdates(bytes => updates.push(bytes));
      if (route === "typed") assert.equal(tab(), false, "Tab completes the keyword");
      else toolbar(0, 6, cat);
      stop();
      assert.equal(updates.length, 2);
      for (const update of updates) assert.equal(applyNativePeerUpdate(peer, update), true);
      await tick();
      assert.deepEqual(tags(), [[cat, "Lamp", "Lamp"]]);
      assert.deepEqual(currentDocument().productionTags.map(({ cat, name }) => [cat, name]), [[cat, "Lamp"]]);
      assert.deepEqual(currentDocument(), peer.document());
      const after = currentDocument().rows[0].visualText;
      assert.equal(peer.commands.undo().kind, "unchanged");
      assert.equal(native.commands.undo().kind, "written");
      await exchange(native, peer);
      assert.equal(currentDocument().rows[0].visualText, before);
      assert.deepEqual(currentDocument().productionTags.map(({ cat, name }) => [cat, name]), [[cat, "Lamp"]]);
      assert.equal(native.commands.redo().kind, "written");
      await exchange(native, peer);
      assert.equal(currentDocument().rows[0].visualText, after);
      assert.deepEqual(tags(), [[cat, "Lamp", "Lamp"]]);
    });
  }
}

async function sharedWrapOutcome(t, open, close) {
  const { native, peer } = await start(t, "");
  select(0);
  type(`Grab ${open}Lamp${close} now`);
  await exchange(native, peer);
  const typed = { text: currentDocument().rows[0].visualText, tags: tags(), records: currentDocument().productionTags.length };
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  return { ...typed, undone: currentDocument().rows[0].visualText };
}

for (const [open, close, cat] of [["[", "]", "prop"], ["{", "}", "location"], ["<", ">", "gear"], ["^", "^", "cast"], ["|", "|", "sound"]]) {
  test(`typing ${open}Lamp${close} in a shared Visual cell does what ~Lamp~ does there`, async t => {
    let control, got;
    await t.test("~Lamp~", async st => { control = await sharedWrapOutcome(st, "~", "~"); });
    await t.test(`${open}Lamp${close}`, async st => { got = await sharedWrapOutcome(st, open, close); });
    const expected = category => {
      const lamp = `<span class="tag-anchor" data-tag-cat="${category}" data-tag-name="Lamp" contenteditable="false">Lamp</span>`;
      return { text: "Grab " + lamp + " now", undone: "Grab " + lamp + " ", tags: [[category, "Lamp", "Lamp"]], records: 1 };
    };
    assert.deepEqual(control, expected("vfx"));
    assert.deepEqual(got, expected(cat));
  });
}

test("shared toolbar tags can be adjacent, and a selection around a tag is refused", async t => {
  const { native, peer } = await start(t, "red lampcamera");
  toolbar(4, 8, "prop");
  refusesSelection(t, native, 0, 8);
  toolbar(8, 14, "gear");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "lamp", "lamp"], ["gear", "camera", "camera"]]);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "lamp", "lamp"]]);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(tags(), []);
  assert.equal(native.commands.redo().kind, "written");
  await exchange(native, peer);
  assert.equal(native.commands.redo().kind, "written");
  await exchange(native, peer);
  assert.equal(tags().length, 2);
});

function refusesSelection(t, native, from, to) {
  const show = t.mock.method(notices, "show", () => {});
  const before = native?.encodeState(), html = visual().innerHTML;
  select(from, to);
  tagButton();
  assert.equal(document.querySelector(".tag-field"), null);
  assert.deepEqual(show.mock.calls.map(call => call.arguments),
    [["That selection touches an existing tag. Select only untagged words, or click in the tag and press Tag to change it.", "warn"]]);
  assert.equal(visual().innerHTML, html);
  assert.deepEqual(native?.encodeState(), before);
  show.mock.restore();
}

test("words someone else tags while the field is open are not tagged a second time around", async t => {
  const { native, peer } = await start(t, "red lamp here");
  select(0, 8);
  tagButton();
  const point = peer.visualCaret("r1", 4), end = peer.visualCaret("r1", 8);
  const anchor = peer.commands.anchorText({ beat: point.beat, cell: "visual" }, point.offset, end.offset);
  assert.equal(anchor.kind, "anchored");
  assert.equal(peer.commands.labelVisual(anchor.range, { cat: "prop", name: "lamp", words: "lamp" }).kind, "written");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "lamp", "lamp"]]);
  fieldType("red lamp");
  asNew("vfx");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "lamp", "lamp"]]);
});

test("typed shared tags offer the existing name and can keep the typed spelling instead", async t => {
  const { native, peer } = await start(t, "Camera ");
  toolbar(0, 6, "gear");
  select(7);
  type("GEAR: ca");
  const hint = document.getElementById("tag-open-hint");
  assert.equal(hint.dataset.name, "Camera");
  assert.equal(tab(), false);
  await exchange(native, peer);
  assert.deepEqual(tags(), [["gear", "Camera", "Camera"], ["gear", "Camera", "Camera"]]);
  assert.equal(currentDocument().productionTags.length, 1);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.match(currentDocument().rows[0].visualText, /GEAR: ca$/);
  select(7, 15);
  type("GEAR: ca");
  assert.equal(hint.dataset.name, "Camera");
  assert.equal(keydown("Escape"), false);
  assert.equal(hint.dataset.name, "");
  assert.equal(tab(), false);
  await exchange(native, peer);
  assert.deepEqual(tags(), [["gear", "Camera", "Camera"], ["gear", "ca", "ca"]]);
});

test("a typed keyword can label existing text, and Escape keeps a later draft literal", async t => {
  const { native, peer } = await start(t, "lamp<br>next");
  select(0);
  type("prop:");
  assert.equal(tab(), false);
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "lamp", "lamp"]]);
  select(9);
  type(" prop: work");
  assert.equal(keydown("Escape"), false);
  assert.equal(tab(), true);
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "lamp", "lamp"]]);
  assert.match(currentDocument().rows[0].visualText, /next prop: work$/);
});

test("a shared Writer Visual tag refusal in a link matches Split and leaves the caret in place", async t => {
  const { native } = await start(t, 'red <a href="https://example.com">lamp</a>');
  const show = t.mock.method(notices, "show", () => {});
  const before = native.encodeState();
  writerControls().openWriter();
  try {
    writerControls().writerFlowControl().openVisual("r1");
    const box = document.querySelector(".wr-flow-visual-text");
    box.focus();
    setCellSelection(box, 6, 6);
    document.querySelector(".wr-flow-visual-tag").click();
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [["A tag can't start inside a link. Move the cursor outside the link first.", "warn"]]);
    assert.equal(document.activeElement, box);
    assert.deepEqual(cellSelection(box), { from: 6, to: 6 });
    assert.deepEqual(native.encodeState(), before);
  } finally {
    writerControls().closeWriter();
  }
});

test("the toolbar still refuses a caret outside a word, linked words and a caret in a link, without a write", async t => {
  const { native, peer } = await start(t, 'red <a href="https://example.com">lamp</a>  ' + hat);
  t.mock.method(notices, "show", () => {});
  const before = native.encodeState();
  for (const [from, to] of [[9, 9], [0, 8], [6, 6]]) {
    select(from, to);
    const wrap = visual().closest(".field-wrap");
    wrap.querySelector('[data-cmd="tag"]').click();
    assert.equal(wrap.querySelector('.tag-toolbar-picker[aria-hidden="false"]'), null);
    assert.equal(document.querySelector(".tag-field"), null);
  }
  assert.deepEqual(notices.show.mock.calls.map(call => call.arguments), [
    ["This is not available in a shared session yet.", "warn"], ["This is not available in a shared session yet.", "warn"],
    ["A tag can't start inside a link. Move the cursor outside the link first.", "warn"]
  ]);
  assert.deepEqual(native.encodeState(), before);
  await exchange(native, peer);
  assert.equal(native.commands.undo().kind, "unchanged");
});

const shortcut = cell => cell.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "L", ctrlKey: true, shiftKey: true }));
const audioCell = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');

function changeShown() {
  const field = document.querySelector(".tag-field.is-change");
  return field ? { cat: field.querySelector(".tag-field-kind.is-on")?.getAttribute("data-tag-cat"), name: fieldInput().value } : null;
}

function pickKind(cat) {
  document.querySelector(`.tag-field .tag-field-kind[data-tag-cat="${cat}"]`).click();
  assert.equal(document.querySelector(".tag-field"), null, "the change field closes");
}

function changedHtml(html, cat) {
  return html.replaceAll('data-tag-cat="prop"', `data-tag-cat="${cat}"`);
}

for (const [entry, from, to, route] of [
  ["a caret in the tag", 7, 7, "button"], ["a caret in the tag", 7, 7, "keys"], ["the whole tag selected", 6, 9, "button"], ["the whole tag selected", 6, 9, "keys"]
]) {
  test(`Tag (${route}) with ${entry} in a shared Visual cell changes its category on every copy in one step only its author can undo`, async t => {
    const { native, peer } = await start(t, "see a " + hat + " now");
    const show = t.mock.method(notices, "show", () => {});
    const before = currentDocument().rows[0].visualText;
    const expected = changedHtml(before, "gear");
    const updates = [];
    const stop = native.subscribeLocalUpdates(bytes => updates.push(bytes));
    select(from, to);
    if (route === "button") tagButton(); else shortcut(visual());
    assert.deepEqual(changeShown(), { cat: "prop", name: "Hat" });
    assert.equal(updates.length, 0);
    pickKind("gear");
    stop();
    assert.equal(updates.length, 1, "the new Gear entry and the change in one write");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [], "no notice");
    assert.equal(applyNativePeerUpdate(peer, updates[0]), true);
    assert.equal(peer.document().rows[0].visualText, expected, "the one update alone carries the change");
    assert.ok(peer.document().productionTags.some(tag => tag.cat === "gear" && tag.name === "Hat"), "and the entry");
    await exchange(native, peer);
    assert.equal(currentDocument().rows[0].visualText, expected);
    assert.equal(peer.document().rows[0].visualText, expected);
    assert.ok(currentDocument().productionTags.some(tag => tag.cat === "gear" && tag.name === "Hat"));
    assert.equal(peer.commands.undo().kind, "unchanged");
    await exchange(native, peer);
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.equal(currentDocument().rows[0].visualText, before);
    assert.ok(currentDocument().productionTags.some(tag => tag.cat === "gear" && tag.name === "Hat"), "Undo keeps the Production entry");
    assert.equal(native.commands.redo().kind, "written");
    await exchange(native, peer);
    assert.equal(peer.document().rows[0].visualText, expected);
  });
}

for (const [order, html, from, to] of [
  ["inside a VFX tag", '<span class="tag-anchor" data-tag-cat="vfx" data-tag-name="red hat">' + hat + "</span>", "prop", "gear"],
  ["around a VFX tag", '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Hat"><span class="tag-anchor" data-tag-cat="vfx" data-tag-name="red hat">Hat</span></span>',
    "vfx", "sound"]
]) {
  test(`in a shared Visual cell the inner of two tags on the same letters (${order}) changes, and the other one stays on the word`, async t => {
    const { native, peer } = await start(t, "see " + html + " now");
    const show = t.mock.method(notices, "show", () => {});
    const before = currentDocument().rows[0].visualText;
    const shownBefore = tags();
    select(5);
    shortcut(visual());
    assert.equal(changeShown()?.cat, from);
    pickKind(to);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [], "no notice");
    await exchange(native, peer);
    // why: tags on exactly the same letters may nest either way in a shared script; the word keeps both tags
    // why: a VFX tag goes by the words it covers, so its new item takes those words as its name
    const name = from === "vfx" ? shownBefore[1][2] : shownBefore[1][1];
    assert.deepEqual(tags().sort(), [shownBefore[0], [to, name, shownBefore[1][2]]].sort());
    assert.equal(shownVisual(), "see Hat now");
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.equal(currentDocument().rows[0].visualText, before);
  });
}

const steps = (cat, words) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="footstep">${words}</span>`;
const KEPT_BOTH = ["Joined the beats and kept both visuals.", "ok"];

test("a shared Audio tag joined from two rows by Backspace, with a VFX tag inside its second piece, changes to VFX and keeps the inner tag", async t => {
  const echo = '<span class="tag-anchor" data-tag-cat="vfx" data-tag-name="echo">Step</span>';
  const rows = [{ id: "r1", audioText: "hear " + steps("gear", "Step "), visualText: "A" }, { id: "r2", audioText: steps("gear", echo) + " now", visualText: "B" }];
  const { native, peer } = await start(t, "A", { rows });
  const show = t.mock.method(notices, "show", () => {});
  const second = document.querySelector('#rows .cell-editable[data-id="r2"][data-field="audioText"]');
  second.focus();
  setCellSelection(second, 0);
  second.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Backspace" }));
  await exchange(native, peer);
  assert.equal(currentDocument().rows.length, 1);
  const joined = currentDocument().rows[0].audioText;
  const cell = audioCell();
  cell.focus();
  setCellSelection(cell, 5, 14);
  shortcut(cell);
  assert.deepEqual(changeShown(), { cat: "gear", name: "footstep" });
  pickKind("vfx");
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [KEPT_BOTH], "only the join's notice");
  await exchange(native, peer);
  assert.equal(currentDocument().rows[0].audioText, joined.replace('data-tag-cat="gear"', 'data-tag-cat="vfx"'));
  assert.equal(audioCell().textContent.replaceAll(String.fromCharCode(0x200b), ""), "hear Step Step now");
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.equal(currentDocument().rows[0].audioText, joined);
});

for (const [to, reads] of [["vfx", "Step Step"], ["prop", "footstep"]]) {
  test(`a shared Audio tag joined from two rows by Backspace changes to ${to} as the one tag it shows, in one step`, async t => {
    const rows = [{ id: "r1", audioText: "hear " + steps("gear", "Step "), visualText: "A" }, { id: "r2", audioText: steps("gear", "Step") + " now", visualText: "B" }];
    const { native, peer } = await start(t, "A", { rows });
    const show = t.mock.method(notices, "show", () => {});
    const second = document.querySelector('#rows .cell-editable[data-id="r2"][data-field="audioText"]');
    second.focus();
    setCellSelection(second, 0);
    second.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Backspace" }));
    await exchange(native, peer);
    const joined = currentDocument().rows[0].audioText;
    assert.equal(currentDocument().rows.length, 1);
    assert.equal(audioCell().textContent.replaceAll(String.fromCharCode(0x200b), ""), "hear Step Step now");
    assert.equal([...audioCell().querySelectorAll(".tag-anchor")].length, 1);
    const cell = audioCell();
    cell.focus();
    setCellSelection(cell, 8);
    shortcut(cell);
    assert.deepEqual(changeShown(), { cat: "gear", name: "footstep" });
    pickKind(to);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [KEPT_BOTH], "only the join's notice");
    await exchange(native, peer);
    const anchors = [...audioCell().querySelectorAll(".tag-anchor")].map(tag => [tag.dataset.tagCat, tag.dataset.tagName, tag.textContent]);
    assert.deepEqual(anchors, [[to, "footstep", reads]]);
    assert.equal(audioCell().textContent.replaceAll(String.fromCharCode(0x200b), ""), "hear " + reads + " now");
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.equal(currentDocument().rows[0].audioText, joined);
    assert.ok(currentDocument().productionTags.some(tag => tag.cat === to && tag.name === "footstep"), "Undo keeps the Production entry");
  });
}

test("changing a shared Gear tag into Prop rewrites its words to the name on both copies, and one Undo gives them back", async t => {
  const rain = '<span class="tag-anchor" data-tag-cat="gear" data-tag-name="rain on umbrella"><em>Rain</em></span>';
  const { native, peer } = await start(t, "hear " + rain + " fall");
  const before = currentDocument().rows[0].visualText;
  select(7);
  tagButton();
  assert.deepEqual(changeShown(), { cat: "gear", name: "rain on umbrella" });
  pickKind("prop");
  await exchange(native, peer);
  assert.equal(shownVisual(), "hear rain on umbrella fall");
  assert.deepEqual(tags(), [["prop", "rain on umbrella", "rain on umbrella"]]);
  assert.match(peer.document().rows[0].visualText, /<em>rain on umbrella<\/em>/);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.equal(currentDocument().rows[0].visualText, before);
});

const MEDIA_RUNS = [
  ["picture", { atom: "image", ref: { sha256: "ab".repeat(32), width: 10, height: 10, mime: "image/png" }, text: "", marks: {} }, /<img class="comment-img" data-blob="(ab)+"/],
  ["video", { atom: "video", href: "https://youtu.be/abc", host: "youtu.be", text: "", marks: {} }, /<a class="video-embed-card" href="https:\/\/youtu\.be\/abc"/]
];

for (const [kind, run, card] of MEDIA_RUNS) {
  test(`in a shared Visual box with a ${kind} Tag changes a tag's category on every copy in one step, the ${kind} untouched, with no notice`, async t => {
    const { native, peer } = await start(t, "see a " + hat + " now");
    const anchored = native.commands.anchorText(target, 0);
    assert.equal(anchored.kind, "anchored");
    assert.equal(native.commands.replaceText(anchored.range, [run]).kind, "written");
    await exchange(native, peer);
    const before = currentDocument().rows[0].visualText;
    assert.match(before, card);
    assert.equal(visual().querySelectorAll("img, .video-embed-card").length, 1, "the box shows the " + kind);
    const show = t.mock.method(notices, "show", () => {});
    const expected = changedHtml(before, "gear");
    select(8);
    tagButton();
    assert.deepEqual(changeShown(), { cat: "prop", name: "Hat" });
    pickKind("gear");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [], "no notice");
    await exchange(native, peer);
    for (const copy of [currentDocument(), peer.document()]) {
      assert.equal(copy.rows[0].visualText, expected);
      assert.ok(copy.productionTags.some(tag => tag.cat === "gear" && tag.name === "Hat"));
    }
    assert.equal(visual().querySelectorAll("img, .video-embed-card").length, 1, "the box still shows the " + kind);
    assert.equal(peer.commands.undo().kind, "unchanged");
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    for (const copy of [currentDocument(), peer.document()]) assert.equal(copy.rows[0].visualText, before, "one Undo restores the tag and keeps the " + kind);
    assert.ok(currentDocument().productionTags.some(tag => tag.cat === "gear" && tag.name === "Hat"), "Undo keeps the Production entry");
    assert.equal(native.commands.redo().kind, "written");
    await exchange(native, peer);
    for (const copy of [currentDocument(), peer.document()]) assert.equal(copy.rows[0].visualText, expected);
  });
}

test("a shared change field is greyed out where the local one is, and a co-writer's edit while it is open is refused with the local notice", async t => {
  const touching = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="hat">hat</span><span class="tag-anchor" data-tag-cat="sound" data-tag-name="hat">hat</span>';
  const { native, peer } = await start(t, "see " + touching + " now");
  const show = t.mock.method(notices, "show", () => {});
  const before = native.encodeState();
  select(8);
  tagButton();
  assert.deepEqual(changeShown(), { cat: "sound", name: "hat" });
  const prop = document.querySelector('.tag-field .tag-field-kind[data-tag-cat="prop"]');
  assert.ok(prop.classList.contains("is-blocked"));
  prop.click();
  assert.ok(document.querySelector(".tag-field"), "a greyed pick does nothing");
  assert.deepEqual(native.encodeState(), before);
  const at = peer.commands.anchorText(target, 0);
  assert.equal(at.kind, "anchored");
  assert.equal(peer.commands.typeText(at.range, "We ", {}).kind, "written");
  await exchange(native, peer);
  const updates = [];
  const stop = native.subscribeLocalUpdates(bytes => updates.push(bytes));
  const field = document.querySelector(".tag-field");
  const trigger = visual().closest(".field-wrap").querySelector(".tb-tag");
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  if (field) pickKind("vfx");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  stop();
  assert.equal(updates.length, 0);
  assert.deepEqual(show.mock.calls.at(-1)?.arguments, ["That tag changed. Click in it and press Tag again.", "warn"]);
  assert.deepEqual(tags(), [["prop", "hat", "hat"], ["sound", "hat", "hat"]]);
});

test("in a shared script the change field opens for a whole tag in Audio by the keys and for a tag in the Writer's Visual box by the button and the keys", async t => {
  const { native, peer } = await start(t, "see " + hat, { rows: [{ id: "r1", audioText: "hear " + hat, visualText: "see " + hat }] });
  const show = t.mock.method(notices, "show", () => {});
  const { audioText, visualText } = currentDocument().rows[0];
  const audio = audioCell();
  audio.focus();
  setCellSelection(audio, 5, 8);
  shortcut(audio);
  assert.deepEqual(changeShown(), { cat: "prop", name: "Hat" }, "Audio, whole tag, keys");
  pickKind("gear");
  await exchange(native, peer);
  assert.equal(peer.document().rows[0].audioText, changedHtml(audioText, "gear"));
  assert.equal(peer.document().rows[0].visualText, visualText);
  const cats = ["vfx", "location", "cast", "sound"];
  writerControls().openWriter();
  try {
    writerControls().writerFlowControl().openVisual("r1");
    for (const [from, to] of [[4, 7], [5, 5]]) {
      for (const route of ["button", "keys"]) {
        const box = document.querySelector(".wr-flow-visual-text");
        box.focus();
        setCellSelection(box, from, to);
        if (route === "button") document.querySelector(".wr-flow-visual-tag").click();
        else shortcut(box);
        const now = changeShown();
        assert.ok(now, `Writer box ${from}-${to} ${route}`);
        pickKind(cats.shift());
        await exchange(native, peer);
      }
    }
  } finally {
    writerControls().closeWriter();
  }
  assert.equal(peer.document().rows[0].visualText, changedHtml(visualText, "sound"));
  assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  for (let step = 0; step < 5; step++) {
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
  }
  assert.equal(peer.document().rows[0].visualText, visualText);
  assert.equal(peer.document().rows[0].audioText, audioText);
});

const writerBeat = id => document.querySelector(`#writer-doc .wr-beat[data-id="${id}"]`);
const shownBeat = id => writerBeat(id).textContent.replaceAll(String.fromCharCode(0x200b), "");

for (const [entry, from, to] of [["a caret in the tag", 6, 6], ["the whole tag selected", 5, 8]]) {
  test(`in a shared script Tag with ${entry} in a Writer beat changes its category on every copy in one step only its author can undo`, async t => {
    const { native, peer } = await start(t, "see", { rows: [{ id: "r1", audioText: "hear " + hat + " now", visualText: "see" }] });
    const show = t.mock.method(notices, "show", () => {});
    const before = currentDocument().rows[0].audioText;
    const expected = changedHtml(before, "gear");
    writerControls().openWriter();
    try {
      const beat = writerBeat("r1");
      beat.focus();
      setCellSelection(beat, from, to);
      const updates = [];
      const stop = native.subscribeLocalUpdates(bytes => updates.push(bytes));
      shortcut(beat);
      assert.deepEqual(changeShown(), { cat: "prop", name: "Hat" });
      assert.equal(updates.length, 0);
      pickKind("gear");
      stop();
      assert.equal(updates.length, 1, "the new Gear entry and the change in one write");
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [], "no notice");
      assert.equal(applyNativePeerUpdate(peer, updates[0]), true);
      assert.equal(peer.document().rows[0].audioText, expected, "the one update alone carries the change");
      assert.ok(peer.document().productionTags.some(tag => tag.cat === "gear" && tag.name === "Hat"), "and the entry");
      await exchange(native, peer);
      assert.equal(currentDocument().rows[0].audioText, expected);
      assert.equal(writerBeat("r1").querySelector(".tag-anchor")?.dataset.tagCat, "gear");
      assert.equal(shownBeat("r1"), "hear Hat now");
      assert.equal(peer.commands.undo().kind, "unchanged");
      await exchange(native, peer);
      assert.equal(native.commands.undo().kind, "written");
      await exchange(native, peer);
      assert.equal(currentDocument().rows[0].audioText, before);
      assert.equal(peer.document().rows[0].audioText, before);
      assert.ok(currentDocument().productionTags.some(tag => tag.cat === "gear" && tag.name === "Hat"), "Undo keeps the Production entry");
    } finally {
      writerControls().closeWriter();
    }
  });
}

test("in a shared script a Writer beat's Gear tag changed into Prop reads the name on both copies, and greyed picks write nothing", async t => {
  const rain = '<span class="tag-anchor" data-tag-cat="gear" data-tag-name="rain on umbrella"><em>Rain</em></span>';
  const kettle = '<span class="tag-anchor" data-tag-cat="location" data-tag-name="Maya\'s kitchen">' +
    '<span class="tag-anchor" data-tag-cat="gear" data-tag-name="kettle whistle">kettle</span>\'s kitchen</span>';
  const { native, peer } = await start(t, "see", { rows: [{ id: "r1", audioText: "hear " + rain + " fall", visualText: "see" },
    { id: "r2", audioText: "at " + kettle, visualText: "see" }] });
  const show = t.mock.method(notices, "show", () => {});
  const before = currentDocument().rows[0].audioText;
  writerControls().openWriter();
  try {
    const second = writerBeat("r2");
    second.focus();
    document.getSelection().collapse(second.querySelector(".tag-anchor .tag-anchor").firstChild, 2);
    const state = native.encodeState();
    shortcut(second);
    assert.deepEqual(changeShown(), { cat: "gear", name: "kettle whistle" });
    const prop = document.querySelector('.tag-field .tag-field-kind[data-tag-cat="prop"]');
    assert.ok(prop.classList.contains("is-blocked"));
    assert.equal(prop.title, "This would change the Location around it.");
    prop.click();
    assert.ok(document.querySelector(".tag-field"), "a greyed pick does nothing");
    assert.deepEqual(native.encodeState(), state);
    fieldKey("Escape");
    const beat = writerBeat("r1");
    beat.focus();
    setCellSelection(beat, 7);
    shortcut(beat);
    assert.deepEqual(changeShown(), { cat: "gear", name: "rain on umbrella" });
    pickKind("prop");
    await exchange(native, peer);
    assert.equal(shownBeat("r1"), "hear rain on umbrella fall");
    assert.equal(peer.document().rows[0].audioText,
      'hear <span class="tag-anchor" data-tag-cat="prop" data-tag-name="rain on umbrella" contenteditable="false"><em>rain on umbrella</em></span> fall');
    assert.equal(currentDocument().rows[0].audioText, peer.document().rows[0].audioText);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [], "no notice");
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.equal(currentDocument().rows[0].audioText, before);
    assert.equal(peer.document().rows[0].audioText, before);
  } finally {
    writerControls().closeWriter();
  }
});

test("in a shared script a tag in a Writer beat joined from two rows changes as the one tag it shows, in one step", async t => {
  const rows = [{ id: "r1", audioText: "hear " + steps("gear", "Step "), visualText: "A" }, { id: "r2", audioText: steps("gear", "Step") + " now", visualText: "B" }];
  const { native, peer } = await start(t, "A", { rows });
  const show = t.mock.method(notices, "show", () => {});
  const second = document.querySelector('#rows .cell-editable[data-id="r2"][data-field="audioText"]');
  second.focus();
  setCellSelection(second, 0);
  second.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Backspace" }));
  await exchange(native, peer);
  assert.equal(currentDocument().rows.length, 1);
  const joined = currentDocument().rows[0].audioText;
  writerControls().openWriter();
  try {
    const beat = writerBeat("r1");
    assert.equal(shownBeat("r1"), "hear Step Step now");
    beat.focus();
    setCellSelection(beat, 12);
    shortcut(beat);
    assert.deepEqual(changeShown(), { cat: "gear", name: "footstep" });
    pickKind("vfx");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [KEPT_BOTH], "only the join's notice");
    await exchange(native, peer);
    assert.equal(currentDocument().rows[0].audioText, joined.replace('data-tag-cat="gear"', 'data-tag-cat="vfx"'));
    assert.equal(peer.document().rows[0].audioText, joined.replace('data-tag-cat="gear"', 'data-tag-cat="vfx"'));
    assert.equal(shownBeat("r1"), "hear Step Step now");
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.equal(currentDocument().rows[0].audioText, joined);
  } finally {
    writerControls().closeWriter();
  }
});

const BLUE_MUG = { productionTags: [{ id: "t_mug", name: "blue mug", cat: "prop" }] };

test("the shared tag field is the same one list: items, New and six categories with icon and wrap symbol, the same keys, no notice", async t => {
  const { native, peer } = await start(t, "Grab the mugs here", BLUE_MUG);
  const show = t.mock.method(notices, "show", () => {});
  tagPickMemory().lastCat = "prop";
  t.after(() => { tagPickMemory().lastCat = "prop"; });
  select(9, 13);
  tagButton();
  const rows = () => [...document.querySelectorAll(".tag-field .tag-field-row")].map(row =>
    (row.classList.contains("is-on") ? ">" : "") + (row.classList.contains("tag-field-new") ? "new " + row.dataset.tagCat : row.querySelector(".tag-sample").textContent));
  const keyLine = () => [...document.querySelectorAll(".tag-field .tag-field-keys > span")].map(k => k.textContent);
  assert.deepEqual(rows(), ["blue mug", ">new prop", "new location", "new cast", "new vfx", "new sound", "new gear"]);
  assert.deepEqual([...document.querySelectorAll(".tag-field .tag-field-new .tag-cat-wrap")].map(w => w.textContent), ["[ ]", "{ }", "^ ^", "~ ~", "| |", "< >"]);
  assert.equal(document.querySelector(".tag-field .tag-cat-dot"), null);
  assert.equal(document.querySelector(".tag-field .tag-field-outcome"), null);
  assert.deepEqual(keyLine(), ["↑↓ choose", "Enter tag", "Esc cancel"]);
  assert.equal(fieldKey("Tab"), false, "Tab stays in the field");
  assert.equal(fieldInput().value, "mugs", "Tab on a category row does nothing");
  assert.equal(fieldKey("ArrowLeft"), true, "Left is the text box's");
  fieldKey("ArrowDown");
  assert.equal(rows().find(row => row.startsWith(">")), ">new location");
  fieldType("");
  assert.deepEqual(rows(), [], "an empty box lists nothing");
  fieldType("mugs");
  assert.equal(rows().find(row => row.startsWith(">")), ">new prop", "with no exact name the highlight stays on the category used last");
  fieldKey("ArrowUp");
  assert.equal(rows().find(row => row.startsWith(">")), ">blue mug", "Up reaches the similar item");
  assert.equal(fieldKey("Tab", { shiftKey: true }), false, "Shift+Tab stays in the field");
  assert.equal(fieldInput().value, "mugs", "Shift+Tab fills in nothing");
  fieldKey("ArrowDown");
  fieldKey("ArrowDown");
  assert.equal(rows().find(row => row.startsWith(">")), ">new location");
  fieldKey("Enter");
  assert.equal(document.querySelector(".tag-field"), null);
  await exchange(native, peer);
  assert.deepEqual(tags(), [["location", "mugs", "mugs"]]);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [], "tagging shows no notice");
  assert.equal(tagPickMemory().lastCat, "location");
});

test("the shared tag field rewrites the selected words to the picked item's name in one undo step that only its author can undo", async t => {
  const { native, peer } = await start(t, "Grab the mugs here", BLUE_MUG);
  const show = t.mock.method(notices, "show", () => {});
  const updates = [];
  const stop = native.subscribeLocalUpdates(bytes => updates.push(bytes));
  select(9, 13);
  tagButton();
  assert.equal(fieldInput().value, "mugs");
  assert.equal(visual().closest(".field-wrap").querySelector('[data-cmd="tag"]').getAttribute("aria-expanded"), "true");
  assert.equal(document.querySelector(".tag-field-all").hidden, true);
  fieldType("blue");
  fieldToItem("blue mug");
  assert.match(document.querySelector(".tag-field-row.is-on").textContent, /mugs→blue mug/);
  assert.equal(document.querySelector(".tag-field-outcome"), null);
  assert.equal(updates.length, 0);
  fieldKey("Enter");
  stop();
  assert.equal(document.querySelector(".tag-field"), null);
  assert.equal(updates.length, 1);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [], "tagging shows no notice");
  await exchange(native, peer);
  assert.equal(shownVisual(), "Grab the blue mug here");
  assert.deepEqual(tags(), [["prop", "blue mug", "blue mug"]]);
  assert.equal(peer.commands.undo().kind, "unchanged");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "blue mug", "blue mug"]]);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.equal(currentDocument().rows[0].visualText, "Grab the mugs here");
  assert.deepEqual(currentDocument().productionTags.map(tag => [tag.cat, tag.name]), [["prop", "blue mug"]]);
  assert.equal(native.commands.redo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "blue mug", "blue mug"]]);
  assert.equal(shownVisual(), "Grab the blue mug here");
});

const mentions = () => [
  { id: "r1", audioText: "A cup", visualText: "Grab the cup here" },
  { id: "r2", audioText: "the Cup and cups", visualText: "cup" }
];
const cellsOf = doc => doc.rows.map(row => [row.id, row.visualText, row.audioText]);

function tagWithOthers() {
  select(9, 12);
  tagButton();
  const all = document.querySelector(".tag-field-all");
  assert.equal(all.hidden, false);
  assert.match(all.textContent, /^Also tag the other 3 mentions of .cup.$/);
  assert.match(document.querySelector(".tag-field-keys").textContent, /tag all 4/);
  fieldKey("Enter", { shiftKey: true });
  assert.equal(document.querySelector(".tag-field"), null);
}

test("Shift+Enter in the shared tag field tags the other mentions in both columns as a script that is not shared does, in one step only its author can undo", async t => {
  tagPickMemory().lastCat = "prop";
  t.after(() => { tagPickMemory().lastCat = "prop"; });
  adoptScript("", { title: "Not shared", rows: mentions() });
  tagWithOthers();
  const unshared = cellsOf(currentDocument());
  assert.equal(unshared.flat().join(" ").match(/data-tag-name="cup"/g)?.length, 4);
  const { native, peer } = await start(t, "", { rows: mentions() });
  const show = t.mock.method(notices, "show", () => {});
  const before = cellsOf(currentDocument());
  const updates = [];
  const stop = native.subscribeLocalUpdates(bytes => updates.push(bytes));
  tagWithOthers();
  stop();
  assert.equal(updates.length, 1);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [], "tagging shows no notice");
  await exchange(native, peer);
  assert.deepEqual(cellsOf(currentDocument()), unshared);
  assert.deepEqual(currentDocument().productionTags.map(tag => [tag.cat, tag.name]), [["prop", "cup"]]);
  assert.equal(peer.commands.undo().kind, "unchanged");
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(cellsOf(currentDocument()), before);
  assert.deepEqual(currentDocument().productionTags.map(tag => [tag.cat, tag.name]), [["prop", "cup"]]);
  assert.equal(native.commands.redo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(cellsOf(currentDocument()), unshared);
});

test("Shift+Enter in the shared tag field while a co-writer types in another mention keeps both edits on both copies, and Undo leaves the co-writer's", async t => {
  tagPickMemory().lastCat = "prop";
  t.after(() => { tagPickMemory().lastCat = "prop"; });
  const { native, peer } = await start(t, "", { rows: mentions() });
  const at = peer.commands.anchorText({ beat: "r2", cell: "narration" }, 0);
  assert.equal(at.kind, "anchored");
  assert.equal(peer.commands.typeText(at.range, "So ", {}).kind, "written");
  tagWithOthers();
  await exchange(native, peer);
  const tagged = cellsOf(currentDocument());
  assert.equal(tagged[1][2], 'So the <span class="tag-anchor" data-tag-cat="prop" data-tag-name="cup" contenteditable="false">Cup</span> and cups');
  assert.equal(tagged.flat().join(" ").match(/data-tag-name="cup"/g)?.length, 4);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(cellsOf(currentDocument()), [["r1", "Grab the cup here", "A cup"], ["r2", "cup", "So the Cup and cups"]]);
});

test("Shift+Enter tags an Audio mention that runs across a joined row's beats, and writes as many mentions as the field offers, as unshared", async t => {
  tagPickMemory().lastCat = "prop";
  t.after(() => { tagPickMemory().lastCat = "prop"; });
  const written = () => cellsOf(currentDocument()).flat().join(" ").match(/data-tag-name="red cup"/g)?.length ?? 0;
  const offered = () => Number(/tag all (\d+)/.exec(document.querySelector(".tag-field-keys").textContent)?.[1]);
  const results = [];
  for (const shared of [false, true]) {
    let native, peer;
    if (shared) {
      ({ native, peer } = await start(t, "", { rows: [{ id: "r1", visualText: "red cup", audioText: "red" }, { id: "r2", visualText: "cup", audioText: "cup" }] }));
      assert.equal(native.commands.joinRow("r2", "r1", " ").kind, "written");
      await exchange(native, peer);
    } else adoptScript("", { title: "Not shared", rows: [{ id: "r1", visualText: "red cup<br>cup", audioText: "red cup" }] });
    const before = cellsOf(currentDocument());
    assert.deepEqual(before, [["r1", "red cup<br>cup", "red cup"]]);
    select(0, 7);
    tagButton();
    const count = offered();
    fieldKey("Enter", { shiftKey: true });
    assert.equal(document.querySelector(".tag-field"), null);
    if (shared) await exchange(native, peer);
    assert.equal(count, 2, shared ? "shared" : "not shared");
    assert.equal(written(), count, shared ? "shared" : "not shared");
    results.push(cellsOf(currentDocument()));
    if (shared) {
      assert.equal(native.commands.undo().kind, "written");
      await exchange(native, peer);
      assert.deepEqual(cellsOf(currentDocument()), before);
    }
  }
  assert.deepEqual(results[1], results[0]);
});

test("Shift+Enter tags a joined Audio mention with a picture in it around the picture, and writes as many mentions as the field offers", async t => {
  tagPickMemory().lastCat = "prop";
  t.after(() => { tagPickMemory().lastCat = "prop"; });
  const { native, peer } = await start(t, "", { rows: [{ id: "r1", visualText: "red cup", audioText: "red" }, { id: "r2", visualText: "cup", audioText: "cup" }] });
  const at = native.commands.anchorText({ beat: "r2", cell: "narration" }, 0);
  assert.equal(at.kind, "anchored");
  const ref = { sha256: "c".repeat(64), width: 10, height: 10, mime: "image/png" };
  assert.equal(native.commands.replaceText(at.range, [{ atom: "image", ref, text: "", marks: {} }]).kind, "written");
  assert.equal(native.commands.joinRow("r2", "r1", " ").kind, "written");
  await exchange(native, peer);
  const before = cellsOf(currentDocument());
  assert.match(before[0][2], /^red <img[^>]*>cup$/);
  select(0, 7);
  tagButton();
  const offered = Number(/tag all (\d+)/.exec(document.querySelector(".tag-field-keys").textContent)?.[1]);
  fieldKey("Enter", { shiftKey: true });
  assert.equal(document.querySelector(".tag-field"), null);
  await exchange(native, peer);
  const [[, visual, audio]] = cellsOf(currentDocument());
  const label = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="red cup" contenteditable="false">';
  assert.equal(offered, 2);
  assert.equal(visual, label + "red cup</span><br>cup");
  assert.match(audio, new RegExp("^" + label + "red </span><img[^>]*>" + label + "cup</span>$"));
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(cellsOf(currentDocument()), before);
});

for (const side of ["start", "end"]) {
  for (const path of ["field", "production", "find"]) {
    test(`a mention using the ${side} of an edited separator is offered and written as many times by the ${path}, as unshared tags it`, async t => {
      tagPickMemory().lastCat = "prop";
      t.after(() => { tagPickMemory().lastCat = "prop"; closeFindBar(); });
      const visualJoin = path !== "field", separator = side === "start" ? " red " : " cup ";
      const [first, second] = side === "start" ? ["prefix", "cup"] : ["red", "suffix"];
      const rows = [
        { id: "r1", visualText: visualJoin ? first : "red cup", audioText: first },
        { id: "r2", visualText: visualJoin ? second : "tail", audioText: second }
      ];
      const { native, peer } = await start(t, "", { rows, productionTags: path === "production" ? [{ id: "t1", cat: "prop", name: "red cup" }] : [] }, true);
      assert.equal(native.commands.joinRow("r2", "r1", visualJoin ? " " : separator).kind, "written");
      if (visualJoin) {
        const record = native.ydoc.getMap("beats").get("r2");
        native.ydoc.transact(() => writeNativeSeparator(record, nativeJoinOf(record), true, separator));
      }
      await exchange(native, peer);
      const before = cellsOf(currentDocument());
      const solo = (html, on) => on ? tagFieldOccurrences(html, "red cup", "prop", "red cup", false) : { html, hits: 0 };
      const expected = before.map(([id, visual, audio]) => [id, solo(visual, true), solo(audio, path === "field")]);
      let offered;
      if (path === "field") {
        select(0, 7);
        tagButton();
        offered = Number(/tag all (\d+)/.exec(document.querySelector(".tag-field-keys").textContent)?.[1]);
        fieldKey("Enter", { shiftKey: true });
      } else if (path === "production") {
        openProductionPanel();
        document.querySelector('#production-modes [data-group="cat"]').click();
        let button = document.querySelector('[data-action="tag-all-mentions"][data-key="prop red cup"]');
        if (!button) {
          document.querySelector('[data-action="tag-expand"][data-key="prop red cup"]').click();
          button = document.querySelector('[data-action="tag-all-mentions"][data-key="prop red cup"]');
        }
        offered = Number(/Tag all (\d+) mention/.exec(button.textContent)?.[1]);
        button.click();
      } else {
        openFindBar();
        document.getElementById("find-input").value = "red cup";
        findQueryChanged();
        openBulkTag();
        pickBulkTagCat("prop");
        offered = Number(/Tag (\d+) mention/.exec(document.getElementById("find-tag-ask").textContent)?.[1]);
        runBulkTag();
      }
      await exchange(native, peer);
      const written = expected.reduce((sum, [, visual, audio]) => sum + visual.hits + audio.hits, 0);
      assert.equal(offered, path === "field" ? 2 : 1);
      assert.equal(written, offered);
      assert.deepEqual(cellsOf(currentDocument()), expected.map(([id, visual, audio]) => [id, visual.html, audio.html]));
    });
  }
}

test("a selection around another tag is refused, in a shared script as in one that is not shared", async t => {
  const visualText = "Grab the " + lamp("cup") + " and the cup";
  for (const shared of [false, true]) {
    const opened = shared ? await start(t, visualText) : adoptScript(visualText);
    refusesSelection(t, shared ? opened.native : null, 5, 12);
  }
});

const MUG_COMMENT = { ...BLUE_MUG, ...COMMENTED };

function unsharedRewrite(html, from, to) {
  const filled = replaceText(scriptCellOf(html), from, to, "blue mug");
  return toHtml(setMark(filled, from, from + "blue mug".length, "tag", namedTagId("prop", "blue mug")));
}

async function rewriteMugs(native, peer) {
  select(9, 13);
  tagButton();
  fieldType("blue");
  fieldToItem("blue mug");
  fieldKey("Enter");
  assert.equal(document.querySelector(".tag-field"), null);
  await exchange(native, peer);
}

for (const [name, html] of [
  ["a comment on the words", 'Grab the <span class="cmt-anchor" data-cmt="c1">mugs</span> here'],
  ["bold words", "Grab the <strong>mugs</strong> here"],
  ["a comment that ends just before the words", 'Grab <span class="cmt-anchor" data-cmt="c1">the </span>mugs here'],
  ["bold on the first half of the words", "Grab the <strong>mu</strong>gs here"],
  ["bold on the second half of the words", "Grab the mu<strong>gs</strong> here"]
]) {
  test(`the shared field's rewrite of ${name} keeps the marks a script that is not shared keeps, on both copies through Undo and Redo`, async t => {
    const { native, peer } = await start(t, html, MUG_COMMENT);
    const before = currentDocument().rows[0].visualText;
    const expected = unsharedRewrite(before, 9, 13);
    await rewriteMugs(native, peer);
    assert.equal(currentDocument().rows[0].visualText, expected);
    assert.equal(peer.document().rows[0].visualText, expected);
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.equal(currentDocument().rows[0].visualText, before);
    assert.equal(native.commands.redo().kind, "written");
    await exchange(native, peer);
    assert.equal(peer.document().rows[0].visualText, expected);
  });
}

for (const [name, from, to] of [["the words", 9, 13], ["part of the words", 10, 12]]) {
  test(`a co-writer's comment on ${name} that arrives while the shared field is open lands as it would in a script that is not shared`, async t => {
    const { native, peer } = await start(t, "Grab the mugs here", MUG_COMMENT);
    select(9, 13);
    tagButton();
    const at = peer.commands.anchorText(target, from, to);
    assert.equal(at.kind, "anchored");
    assert.equal(peer.commands.formatText(at.range, { kind: "comment", id: "c1", on: true }).kind, "written");
    await exchange(native, peer);
    assert.ok(document.querySelector(".tag-field"), "the field stays open through the co-writer's comment");
    const expected = unsharedRewrite(currentDocument().rows[0].visualText, 9, 13);
    fieldType("blue");
    fieldToItem("blue mug");
    fieldKey("Enter");
    await exchange(native, peer);
    assert.equal(currentDocument().rows[0].visualText, expected);
    assert.equal(peer.document().rows[0].visualText, expected);
  });
}

test("in a shared script words that hold a tag, or run into one, can't be tagged again", async t => {
  const { native, peer } = await start(t, "red lamp here", BLUE_MUG);
  toolbar(4, 8, "prop");
  await exchange(native, peer);
  for (const [from, to] of [[0, 8], [0, 6], [0, 13]]) refusesSelection(t, native, from, to);
  assert.deepEqual(tags(), [["prop", "lamp", "lamp"]]);
});

test("typing then tagging in a shared Visual cell leaves the typing as its own undo step", async t => {
  const { native, peer } = await start(t, "", BLUE_MUG);
  select(0);
  type("Grab the mugs");
  await exchange(native, peer);
  toolbar(9, 13, "vfx");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["vfx", "mugs", "mugs"]]);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(tags(), []);
  assert.equal(currentDocument().rows[0].visualText, "Grab the mugs");
});

test("Music/SFX from the shared field keeps the words, and a name that already reads after the word covers that run", async t => {
  const { native, peer } = await start(t, "We hear the coffee grinder hum", BLUE_MUG);
  select(12, 18);
  tagButton();
  fieldType("coffee grinder");
  asNew("sound");
  await exchange(native, peer);
  assert.equal(shownVisual(), "We hear the coffee grinder hum");
  assert.deepEqual(tags(), [["sound", "coffee grinder", "coffee grinder"]]);
});

for (const close of ["Escape", "outside"]) {
  test(`Tag with the caret in a shared Visual word opens the field on it; ${close} sends nothing and puts the caret back`, async t => {
    const { native, peer } = await start(t, "We see the mugs here", BLUE_MUG);
    const before = JSON.stringify(native.document());
    const updates = [];
    const stop = native.subscribeLocalUpdates(bytes => updates.push(bytes));
    t.after(stop);
    select(13);
    tagButton();
    assert.equal(fieldInput().value, "mugs");
    assert.equal(document.querySelector('.tag-toolbar-picker[aria-hidden="false"]'), null);
    fieldType("blue");
    if (close === "Escape") fieldKey("Escape");
    else document.body.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    assert.equal(document.querySelector(".tag-field"), null);
    assert.equal(visual().closest(".field-wrap").querySelector('[data-cmd="tag"]').getAttribute("aria-expanded"), "false");
    assert.equal(visual().closest(".field-wrap").classList.contains("is-tagging"), false);
    assert.equal(updates.length, 0);
    assert.equal(JSON.stringify(native.document()), before);
    assert.deepEqual(cellSelection(visual()), { from: 13, to: 13 });
    await exchange(native, peer);
    assert.equal(native.commands.undo().kind, "unchanged");
  });
}

test("Ctrl+Shift+L opens the same field in a shared Visual cell, for selected words and for the word at the caret", async t => {
  const { native, peer } = await start(t, "Lamp on desk", BLUE_MUG);
  const shortcut = () => visual().dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "L", ctrlKey: true, shiftKey: true }));
  select(0, 4);
  shortcut();
  assert.equal(fieldInput().value, "Lamp");
  fieldKey("Escape");
  assert.deepEqual(cellSelection(visual()), { from: 0, to: 4 });
  select(10);
  shortcut();
  assert.equal(fieldInput().value, "desk");
  asNew("location");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["location", "desk", "desk"]]);
});

test("a co-writer's edit inside the selected words before Enter is refused with the single-user notice and writes nothing", async t => {
  const { native, peer } = await start(t, "Lamp on desk", BLUE_MUG);
  const show = t.mock.method(notices, "show", () => {});
  select(0, 4);
  tagButton();
  const at = peer.commands.anchorText(target, 2);
  assert.equal(at.kind, "anchored");
  assert.equal(peer.commands.typeText(at.range, "X", {}).kind, "written");
  await exchange(native, peer);
  assert.ok(document.querySelector(".tag-field"), "the field stays open through the co-writer's paint");
  const updates = [];
  const stop = native.subscribeLocalUpdates(bytes => updates.push(bytes));
  fieldKey("Enter");
  stop();
  assert.equal(document.querySelector(".tag-field"), null);
  assert.equal(updates.length, 0);
  assert.deepEqual(show.mock.calls.at(-1).arguments, ["Those words changed. Select them again.", "warn"]);
  await exchange(native, peer);
  assert.deepEqual(tags(), []);
  assert.equal(currentDocument().rows[0].visualText, "LaXmp on desk");
});

test("two people tagging the same shared words at once agree on the text and tags and lose no words", async t => {
  const { native, peer } = await start(t, "Grab the mugs here", BLUE_MUG);
  select(9, 13);
  tagButton();
  fieldType("blue");
  fieldToItem("blue mug");
  const theirs = peer.commands.anchorText(target, 9, 13);
  assert.equal(theirs.kind, "anchored");
  assert.equal(peer.commands.labelVisual(theirs.range, { cat: "prop", name: "blue mug", words: "mugs", completion: "blue mug" }).kind, "written");
  fieldKey("Enter");
  await exchange(native, peer);
  assert.equal(shownVisual(), "Grab the blue mugblue mug here");
  assert.ok(tags().every(([cat, name]) => cat === "prop" && name === "blue mug"));
  assert.deepEqual(currentDocument().productionTags.map(tag => [tag.cat, tag.name]), [["prop", "blue mug"]]);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.match(shownVisual(), /^Grab the .*blue mug.* here$/);
  assert.deepEqual(tags().map(([cat, name, words]) => [cat, name, words]), [["prop", "blue mug", "blue mug"]]);
});

test("inside a mention opened with Edit tag, tagging more words stays refused in a shared script", async t => {
  const { native } = await start(t, "Bring " + lamp("red lamp"));
  const tag = visual().querySelector(".tag-anchor");
  tag.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  document.getElementById("tag-edit-action").click();
  assert.equal(tag.getAttribute("contenteditable"), "true");
  const show = t.mock.method(notices, "show", () => {});
  const before = native.encodeState();
  const range = document.createRange();
  range.setStart(tag.firstChild, 0);
  range.setEnd(tag.firstChild, 3);
  document.getSelection().removeAllRanges();
  document.getSelection().addRange(range);
  visual().dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "L", ctrlKey: true, shiftKey: true }));
  assert.equal(document.querySelector(".tag-field"), null);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Finish editing the open tag first, then click in a tag and press Tag to change it.", "warn"]]);
  assert.deepEqual(native.encodeState(), before);
});

test("another author's tag keeps the Production record after the first author undoes", async t => {
  const { native, peer } = await start(t, "Lamp Lamp");
  toolbar(0, 4, "prop");
  await exchange(native, peer);
  const second = peer.commands.anchorText(target, 5, 9);
  assert.equal(second.kind, "anchored");
  assert.equal(peer.commands.labelVisual(second.range, { cat: "prop", name: "Lamp", words: "Lamp" }).kind, "written");
  await exchange(native, peer);
  assert.equal(tags().length, 2);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "Lamp", "Lamp"]]);
  assert.deepEqual(currentDocument().productionTags.map(tag => tag.name), ["Lamp"]);
  assert.equal(peer.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(tags(), []);
  assert.deepEqual(currentDocument().productionTags.map(tag => tag.name), ["Lamp"]);
});

test("reusing a production tag preserves its field history across chip undo and redo", async t => {
  const { native, peer } = await start(t, "Lamp Lamp");
  toolbar(0, 4, "prop");
  await exchange(native, peer);
  const [first] = peer.document().productionTags;
  assert.equal(peer.commands.changeRegistry({ kind: "set", collection: "tags", ids: [first.id],
    fields: { notes: "Bring a spare bulb", status: "have" } }).kind, "written");
  const second = peer.commands.anchorText(target, 5, 9);
  assert.equal(second.kind, "anchored");
  assert.equal(peer.commands.labelVisual(second.range, { cat: "prop", name: "Lamp", words: "Lamp" }).kind, "written");
  await exchange(native, peer);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "Lamp", "Lamp"]]);
  assert.deepEqual(currentDocument().productionTags.map(({ name, notes, status }) => [name, notes, status]),
    [["Lamp", "Bring a spare bulb", "have"]]);
  const [survivor] = peer.document().productionTags;
  assert.equal(peer.commands.changeRegistry({ kind: "set", collection: "tags", ids: [survivor.id],
    fields: { notes: "Packed the bulb", status: "returned" } }).kind, "written");
  await exchange(native, peer);
  assert.equal(native.commands.redo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(currentDocument().productionTags.map(({ name, notes, status }) => [name, notes, status]),
    [["Lamp", "Packed the bulb", "returned"]]);
});

test("undoing chips keeps Production fields, and undoing the field edit restores the prior values", async t => {
  const { native, peer } = await start(t, "Lamp Lamp");
  toolbar(0, 4, "prop");
  await exchange(native, peer);
  const [{ id }] = peer.document().productionTags;
  const set = fields => peer.commands.changeRegistry({ kind: "set", collection: "tags", ids: [id], fields });
  assert.equal(set({ notes: "Bring a bulb", status: "have", path: "assets/lamp.png" }).kind, "written");
  const second = peer.commands.anchorText(target, 5, 9);
  assert.equal(second.kind, "anchored");
  assert.equal(peer.commands.labelVisual(second.range, { cat: "prop", name: "Lamp", words: "Lamp" }).kind, "written");
  await exchange(native, peer);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.equal(peer.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(tags(), []);
  const fields = () => currentDocument().productionTags.map(tag => [tag.id, tag.notes, tag.status, tag.path]);
  assert.deepEqual(fields(), [[id, "Bring a bulb", "have", "assets/lamp.png"]]);
  assert.equal(peer.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(fields(), [[id, "", "needed", undefined]]);
});

test("the app's shared tag editor sends normalized paths and clears them on both peers", async t => {
  const { native, peer } = await start(t, "Plate");
  toolbar(0, 5, "vfx");
  const [{ id, cat, name }] = currentDocument().productionTags;
  const editor = sharedRecordCommands.native();
  const update = path => editor.updateTags([{ id, cat, name }], { path });
  assert.deepEqual(update("  post/<b-cam>/plate.exr "), { changed: true, held: false });
  await exchange(native, peer);
  assert.equal(peer.document().productionTags[0].path, "post/<b-cam>/plate.exr");
  assert.deepEqual(update(""), { changed: true, held: false });
  await exchange(native, peer);
  assert.equal(Object.hasOwn(currentDocument().productionTags[0], "path"), false);
  assert.equal(Object.hasOwn(peer.document().productionTags[0], "path"), false);
});

test("a peer field edit stays undoable after another author reuses the tag", async t => {
  const { native, peer } = await start(t, "Lamp Lamp");
  toolbar(0, 4, "prop");
  await exchange(native, peer);
  const [{ id }] = peer.document().productionTags;
  assert.equal(peer.commands.changeRegistry({ kind: "set", collection: "tags", ids: [id],
    fields: { notes: "Bring a bulb", status: "have" } }).kind, "written");
  await exchange(native, peer);
  toolbar(5, 9, "prop");
  await exchange(native, peer);
  assert.equal(peer.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.equal(tags().length, 2);
  assert.deepEqual(currentDocument().productionTags.map(tag => [tag.id, tag.notes, tag.status]), [[id, "", "needed"]]);
});

for (const [notes, reverse] of [["Bulb packed", false], ["Bulb packed", true], ["", false], ["", true]]) {
  test(`a ${notes ? "notes edit survives chip undo and a concurrent label" : "notes clear survives a concurrent label"} (${reverse ? "reverse" : "forward"})`, async t => {
    const { native, peer } = await start(t, "Lamp Lamp");
    toolbar(0, 4, "prop");
    await exchange(native, peer);
    const [{ id }] = native.document().productionTags;
    const set = (session, value) => session.commands.changeRegistry({ kind: "set", collection: "tags", ids: [id], fields: { notes: value } });
    assert.equal(set(peer, "Bring a bulb").kind, "written");
    await exchange(native, peer);
    const third = openNativeSession({ kind: "state", state: native.encodeState() }, { actor: "Third" });
    t.after(() => third.close());
    const second = peer.commands.anchorText(target, 5, 9);
    assert.equal(second.kind, "anchored");
    assert.equal(peer.commands.labelVisual(second.range, { cat: "prop", name: "Lamp", words: "Lamp" }).kind, "written");
    assert.equal(set(third, notes).kind, "written");
    if (notes) assert.equal(native.commands.undo().kind, "written");
    for (const source of reverse ? [third, peer] : [peer, third]) assert.equal(applyNativePeerUpdate(native, source.encodeState()), true);
    await exchange(native, peer);
    assert.equal(applyNativePeerUpdate(third, native.encodeState()), true);
    assert.deepEqual(third.document(), native.document());
    assert.equal(tags().length, notes ? 1 : 2);
    assert.deepEqual(currentDocument().productionTags.map(tag => [tag.id, tag.notes, tag.unmergedEdits]), [[id, notes, undefined]]);
  });
}

test("Tag stays expanded while a peer changes the selected words under the open field", async t => {
  const { native, peer } = await start(t, "Lamp on desk");
  select(0, 4);
  tagButton();
  const input = fieldInput();
  const at = peer.commands.anchorText(target, 2);
  assert.equal(peer.commands.typeText(at.range, "X", {}).kind, "written");
  await exchange(native, peer);
  assert.equal(document.activeElement, input);
  const trigger = visual().closest(".field-wrap").querySelector(".tb-tag");
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  fieldKey("Escape");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
});

test("the tag field follows its untouched selection when peer typing repaints the cell", async t => {
  const { native, peer } = await start(t, "Lamp on desk");
  select(0, 4);
  tagButton();
  const input = fieldInput();
  const at = peer.commands.anchorText(target, 12);
  assert.equal(at.kind, "anchored");
  assert.equal(peer.commands.typeText(at.range, "!", {}).kind, "written");
  await exchange(native, peer);
  assert.equal(fieldInput(), input, "peer repaint keeps the live field open");
  assert.equal(document.activeElement, input);
  assert.equal(visual().closest(".field-wrap").querySelector('[data-cmd="tag"]').getAttribute("aria-expanded"), "true");
  asNew("prop");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "Lamp", "Lamp"]]);
  assert.match(currentDocument().rows[0].visualText, /on desk!$/);
  toolbar(8, 12, "gear");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "Lamp", "Lamp"], ["gear", "desk", "desk"]]);
});

test("an item a co-writer adds while the field is open is listed, and the highlighted row stays after the repaint", async t => {
  const { native, peer } = await start(t, "Lamp on desk");
  select(0, 4);
  tagButton();
  fieldKey("ArrowDown");
  const highlighted = () => document.querySelector(".tag-field-row.is-on");
  assert.ok(highlighted()?.classList.contains("tag-field-new"));
  assert.equal(peer.commands.changeRegistry({ kind: "create", collection: "tags", fields: { cat: "gear", name: "Lamp" } }).kind, "written");
  await exchange(native, peer);
  assert.ok(highlighted()?.classList.contains("tag-field-new"), "the new item row stays highlighted");
  const listed = [...document.querySelectorAll(".tag-field-row .tag-sample")].map(row => [row.dataset.tagCat, row.textContent]);
  assert.deepEqual(listed, [["gear", "Lamp"]]);
  for (let step = 0; step < 8 && highlighted()?.classList.contains("tag-field-new"); step++) fieldKey("ArrowUp");
  assert.equal(highlighted()?.querySelector(".tag-sample")?.textContent, "Lamp");
  fieldKey("Enter");
  await exchange(native, peer);
  assert.deepEqual(tags(), [["gear", "Lamp", "Lamp"]]);
  assert.deepEqual(currentDocument().productionTags.map(tag => [tag.cat, tag.name]), [["gear", "Lamp"]]);
});

for (const [input, category] of [["[Lamp]", "prop"], ["{Lamp}", "location"], ["^Lamp^", "cast"],
  ["~Lamp~", "vfx"], ["|Lamp|", "sound"], ["<Lamp>", "gear"]]) {
  test("typing the closing " + category + " shortcut converts only the wrapped words in shared Visual", async t => {
    const { native, peer } = await start(t, "Near  here");
    select(5);
    type(input);
    await exchange(native, peer);
    assert.equal(shownVisual(), "Near Lamp here");
    assert.deepEqual(tags(), [[category, "Lamp", "Lamp"]]);
    assert.deepEqual(cellSelection(visual()), { from: 9, to: 9 });
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.equal(shownVisual(), "Near " + input + " here");
    assert.deepEqual(tags(), []);
    assert.equal(native.commands.redo().kind, "written");
    await exchange(native, peer);
    assert.deepEqual(tags(), [[category, "Lamp", "Lamp"]]);
  });
}

test("Writer Enter immediately after typing accepts the Audio tag before the batch flush", async t => {
  const { native, peer } = await start(t, "", { rows: [{ id: "r1", audioText: "Near ", visualText: "" }],
    productionTags: [{ id: "t_camera", cat: "prop", name: "Camera" }] });
  t.mock.method(window.Range.prototype, "getClientRects", () => [new window.DOMRect(10, 10, 0, 16)]);
  const writer = writerControls();
  writer.openWriter();
  t.after(() => writer.closeWriter());
  const root = document.getElementById("writer-doc");
  root.focus();
  writer.writerFlowControl().caret("r1", "end");
  for (const data of "[Cam") {
    const input = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data });
    Object.defineProperty(input, "getTargetRanges", { value: () => [document.getSelection().getRangeAt(0).cloneRange()] });
    assert.equal(root.dispatchEvent(input), false);
  }
  assert.equal(root.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" })), false);
  await exchange(native, peer);
  const audio = () => currentDocument().rows.map(row => row.audioText);
  assert.deepEqual(audio(), ['Near <span class="tag-anchor" data-tag-cat="prop" data-tag-name="Camera" contenteditable="false">Camera</span>']);
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.deepEqual(audio(), ["Near [Cam"]);
});

test("blank, mismatched and embedded shared shortcuts stay literal", async t => {
  const { native, peer } = await start(t, "Near ");
  select(5);
  const input = "[ ] [Lamp} a^Lamp^";
  type(input);
  await exchange(native, peer);
  assert.equal(shownVisual(), "Near " + input);
  assert.deepEqual(tags(), []);
});

test("shared Visual wrap suggestions keep the chosen item over a peer repaint and undo the completion alone", async t => {
  const { native, peer } = await start(t, "Near ", { productionTags: ["Camera", "Camper"].map((name, i) =>
    ({ id: "t_" + i, cat: "prop", name, owner: "", notes: "", status: "needed" })) });
  t.mock.method(window.Range.prototype, "getClientRects", () => [new window.DOMRect(10, 10, 0, 16)]);
  const choice = () => document.querySelector("#tag-ghost.is-visible .is-on .tag-sample")?.textContent;
  select(5);
  type("[Cam");
  await exchange(native, peer);
  assert.equal(choice(), "Camera");
  assert.equal(keydown("ArrowDown"), false);
  assert.equal(choice(), "Camper");
  const at = peer.commands.anchorText(target, 0);
  assert.equal(peer.commands.typeText(at.range, "Look: ", {}).kind, "written");
  await exchange(native, peer);
  assert.equal(choice(), "Camper");
  assert.equal(keydown("Enter"), false);
  await exchange(native, peer);
  assert.equal(shownVisual(), "Look: Near Camper");
  assert.deepEqual(tags(), [["prop", "Camper", "Camper"]]);
  assert.deepEqual(cellSelection(visual()), { from: 17, to: 17 });
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.equal(shownVisual(), "Look: Near [Cam");
  assert.equal(native.commands.redo().kind, "written");
  await exchange(native, peer);
  assert.equal(shownVisual(), "Look: Near Camper");
});

test("shared Visual wrap suggestions leave Shift+Tab unconfirmed and accept a new name on Enter", async t => {
  const { native, peer } = await start(t, "Near ", { productionTags: [
    { id: "t_camera", cat: "prop", name: "Camera", owner: "", notes: "", status: "needed" }
  ] });
  t.mock.method(window.Range.prototype, "getClientRects", () => [new window.DOMRect(10, 10, 0, 16)]);
  select(5);
  type("[Cam");
  assert.equal(document.querySelector("#tag-ghost.is-visible .is-on .tag-sample")?.textContent, "Camera");
  visual().dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Tab", shiftKey: true }));
  await exchange(native, peer);
  assert.equal(shownVisual(), "Near [Cam");
  assert.deepEqual(tags(), []);
  select(9);
  type("el");
  assert.ok(document.querySelector("#tag-ghost.is-visible .tag-field-new.is-on"));
  assert.equal(keydown("Enter"), false);
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "Camel", "Camel"]]);
  assert.equal(shownVisual(), "Near Camel");
});

for (const [keyword, cat, name] of [["SFX: knock", "sound", "knock"], ["VFX: rain", "vfx", "rain"], ["prop: Cam", "prop", "Camera"]]) {
  test(`Writer Visual closes ${keyword} when clicking outside and preserves the typed form for Undo`, async t => {
    const { native, peer } = await start(t, "Near ", { productionTags: [{ id: "t_camera", cat: "prop", name: "Camera" }] });
    const writer = writerControls();
    writer.openWriter();
    t.after(() => writer.closeWriter());
    writer.writerFlowControl().openVisual("r1");
    const box = document.querySelector(".wr-flow-visual-text");
    box.focus();
    setCellSelection(box, 5, 5);
    type(keyword, () => box);
    const title = document.getElementById("writer-title");
    for (const event of ["pointerdown", "mousedown"]) {
      title.dispatchEvent(new window.MouseEvent(event, { bubbles: true, cancelable: true }));
    }
    title.focus();
    await exchange(native, peer);
    assert.equal(document.activeElement, title);
    assert.equal(document.querySelector(".wr-flow-visual-box").hidden, true);
    const expected = `Near <span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${name}</span>`;
    assert.equal(currentDocument().rows[0].visualText, expected);
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.equal(currentDocument().rows[0].visualText, "Near " + keyword);
    assert.equal(native.commands.redo().kind, "written");
    await exchange(native, peer);
    assert.equal(currentDocument().rows[0].visualText, expected);
  });
}

test("a Writer Visual keyword follows a peer prefix during an in-place repaint", async t => {
  const { native, peer } = await start(t, "Bring ", { productionTags: [{ id: "t_camera", cat: "prop", name: "Camera" }] });
  const writer = writerControls();
  writer.openWriter();
  t.after(() => writer.closeWriter());
  writer.writerFlowControl().openVisual("r1");
  const box = document.querySelector(".wr-flow-visual-text");
  box.focus();
  setCellSelection(box, 6, 6);
  type("prop: Cam", () => box);
  await exchange(native, peer);
  assert.equal(document.getElementById("tag-open-hint").dataset.name, "Camera");
  const at = peer.commands.anchorText(target, 0);
  assert.equal(peer.commands.typeText(at.range, "Now ", {}).kind, "written");
  await exchange(native, peer);
  assert.equal(document.activeElement, box);
  assert.deepEqual(cellSelection(box), { from: 19, to: 19 });
  assert.equal(document.getElementById("tag-open-hint").dataset.name, "Camera");
  assert.equal(box.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Tab" })), false);
  await exchange(native, peer);
  assert.equal(box.textContent.replaceAll(String.fromCharCode(0x200b), ""), "Now Bring Camera");
  assert.equal(box.querySelector(".tag-anchor").dataset.tagName, "Camera");
  assert.equal(native.commands.undo().kind, "written");
  await exchange(native, peer);
  assert.equal(currentDocument().rows[0].visualText, "Now Bring prop: Cam");
});

test("a typed tag and its caret follow peer typing before the keyword", async t => {
  const { native, peer } = await start(t, "Near ");
  select(5);
  type("prop: L");
  await exchange(native, peer);
  const previous = visual();
  const at = peer.commands.anchorText(target, 0);
  assert.equal(at.kind, "anchored");
  assert.equal(peer.commands.typeText(at.range, "Look: ", {}).kind, "written");
  await exchange(native, peer);
  assert.notEqual(visual(), previous);
  assert.equal(document.activeElement, visual());
  assert.deepEqual(cellSelection(visual()), { from: 18, to: 18 });
  type("amp");
  assert.equal(tab(), false);
  await exchange(native, peer);
  assert.deepEqual(tags(), [["prop", "Lamp", "Lamp"]]);
  assert.match(currentDocument().rows[0].visualText, /^Look: Near /);
});

test("an open typed tag offers a production name a peer just added", async t => {
  const { native, peer } = await start(t, "");
  select(0);
  type("gear:");
  await exchange(native, peer);
  assert.equal(peer.commands.changeRegistry({ kind: "create", collection: "tags", fields: { cat: "gear", name: "Camera" } }).kind,
    "written");
  await exchange(native, peer);
  type(" ca");
  assert.equal(document.getElementById("tag-open-hint").dataset.name, "Camera");
  assert.equal(tab(), false);
  await exchange(native, peer);
  assert.deepEqual(tags(), [["gear", "Camera", "Camera"]]);
});

for (const backward of [false, true]) {
  test(`a peer repaint preserves a ${backward ? "backward" : "forward"} draft selection and Tab leaves it literal`, async t => {
    const { native, peer } = await start(t, "Near ");
    select(5);
    type("prop: Lamp");
    await exchange(native, peer);
    const anchor = posToDom(visual(), backward ? 15 : 0), head = posToDom(visual(), backward ? 0 : 15);
    document.getSelection().setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
    const at = peer.commands.anchorText(target, 0);
    assert.equal(at.kind, "anchored");
    assert.equal(peer.commands.typeText(at.range, "Look: ", {}).kind, "written");
    await exchange(native, peer);
    assert.equal(document.activeElement, visual());
    const restored = readSelection(visual(), document.getSelection());
    assert.deepEqual([restored?.anchor, restored?.head], backward ? [21, 6] : [6, 21]);
    assert.equal(tab(), true);
    await exchange(native, peer);
    assert.equal(currentDocument().rows[0].visualText, "Look: Near prop: Lamp");
    assert.deepEqual(tags(), []);
  });
}

test("removing the keyword boundary from a peer closes the draft and Tab leaves it literal", async t => {
  const { native, peer } = await start(t, "Near ");
  select(5);
  type("prop: Lamp");
  await exchange(native, peer);
  const space = peer.commands.anchorText(target, 4, 5);
  assert.equal(space.kind, "anchored");
  assert.equal(peer.commands.deleteText(space.range).kind, "written");
  await exchange(native, peer);
  assert.equal(document.getElementById("tag-open-hint").classList.contains("is-visible"), false);
  assert.equal(tab(), true);
  await exchange(native, peer);
  assert.equal(currentDocument().rows[0].visualText, "Nearprop: Lamp");
  assert.deepEqual(tags(), []);
});

test("Tab labels an existing suffix as written even when it matches a longer name", async t => {
  const { native, peer } = await start(t, "Camera ca");
  toolbar(0, 6, "gear");
  select(7);
  type("gear:");
  assert.equal(tab(), false);
  await exchange(native, peer);
  assert.deepEqual(tags(), [["gear", "Camera", "Camera"], ["gear", "ca", "ca"]]);
});

test("a keyword across a formatting boundary stays literal", async t => {
  const { native, peer } = await start(t, "<strong>pr</strong>op");
  select(4);
  type(": lamp");
  assert.equal(tab(), true);
  await exchange(native, peer);
  assert.equal(currentDocument().rows[0].visualText, "<strong>pr</strong>op: lamp");
  assert.deepEqual(tags(), []);
});

for (const change of ["type", "delete"]) {
  test(`shared tag converges with simultaneous peer ${change} and both histories`, async t => {
    const { native, peer } = await start(t, "red lamp");
    const at = change === "type" ? peer.commands.anchorText(target, 5) : peer.commands.anchorText(target, 4, 8);
    assert.equal(at.kind, "anchored");
    const edit = change === "type" ? peer.commands.typeText(at.range, "X", {}) : peer.commands.deleteText(at.range);
    assert.equal(edit.kind, "written");
    toolbar(4, 8, "prop");
    await exchange(native, peer);
    const finalText = change === "type" ? "red lXamp" : "red ";
    const text = () => visual().textContent.replace(/\u200b/g, "").replace(/\u00a0/g, " ");
    assert.equal(text(), finalText);
    assert.deepEqual(currentDocument().productionTags.map(tag => tag.name), ["lamp"]);
    if (change === "delete") assert.deepEqual(tags(), []);
    else assert.equal(visual().querySelector(".tag-anchor").dataset.tagName, "lamp");
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.deepEqual(tags(), []);
    assert.equal(text(), finalText);
    assert.equal(native.commands.redo().kind, "written");
    await exchange(native, peer);
    assert.equal(text(), finalText);
    assert.equal(peer.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.equal(text(), "red lamp");
    if (change === "delete") {
      assert.deepEqual(tags(), []);
      assert.deepEqual(currentDocument().productionTags.map(tag => tag.name), ["lamp"]);
    }
    assert.equal(peer.commands.redo().kind, "written");
    await exchange(native, peer);
    assert.equal(text(), finalText);
  });
}

const PLACES = {
  "Split Audio": {
    field: "audioText",
    enter: () => {},
    cell: () => audioCell(),
    press: cell => cell.closest(".field-wrap").querySelector('[data-cmd="tag"]').click()
  },
  "a Writer beat": {
    field: "audioText",
    enter: () => writerControls().openWriter(),
    cell: () => writerBeat("r1"),
    press: cell => shortcut(cell)
  },
  "the Writer Visual box": {
    field: "visualText",
    enter: () => { writerControls().openWriter(); writerControls().writerFlowControl().openVisual("r1"); },
    cell: () => document.querySelector('.wr-flow-visual-text[data-id="r1"]'),
    press: () => document.querySelector(".wr-flow-visual-tag").click()
  }
};

function inPlace(place, run) {
  PLACES[place].enter();
  try { return run(PLACES[place].cell()); } finally { writerControls().closeWriter(); }
}

function tagInPlace(place, from, to, pick, opened = () => {}) {
  tagPickMemory().lastCat = "prop";
  tagPickMemory().recent.clear();
  inPlace(place, cell => {
    cell.focus();
    setCellSelection(cell, from, to);
    PLACES[place].press(cell);
    assert.equal(fieldInput().value, "mugs");
    opened();
    pick();
    assert.equal(document.querySelector(".tag-field"), null);
  });
  document.activeElement?.blur();
}

function placeRows(place, words) {
  const other = { id: "r2", audioText: "Then", visualText: "Wide" };
  return PLACES[place].field === "audioText" ? [{ id: "r1", audioText: words, visualText: "Wide" }, other]
    : [{ id: "r1", audioText: "Narration", visualText: words }, other];
}

const PICKS = {
  "the item it names": () => { fieldType("blue"); fieldToItem("blue mug"); fieldKey("Enter"); },
  "a new Music/SFX": () => asNew("sound"),
  "every mention": () => {
    assert.equal(document.querySelector(".tag-field-all").hidden, false);
    fieldKey("Enter", { shiftKey: true });
  }
};

for (const place of Object.keys(PLACES)) {
  for (const pick of Object.keys(PICKS)) {
    test(`in a shared script the Tag field in ${place} tags the selection as ${pick} as a script that is not shared does, in one step only its author can undo`, async t => {
      tagPickMemory().lastCat = "prop";
      t.after(() => { tagPickMemory().lastCat = "prop"; });
      const rows = () => pick === "every mention" ? placeRows(place, "Grab the mugs, the Mugs").concat([{ id: "r3", audioText: "mugs", visualText: "mugs" }])
        : placeRows(place, "Grab the mugs here");
      adoptScript("", { title: "Not shared", rows: rows(), ...BLUE_MUG });
      tagInPlace(place, 9, 13, PICKS[pick]);
      const unshared = cellsOf(currentDocument());
      const unsharedTags = currentDocument().productionTags.map(tag => [tag.cat, tag.name]);
      assert.match(JSON.stringify(unshared), /tag-anchor/, "the unshared script is tagged");
      const { native, peer } = await start(t, "", { rows: rows(), ...BLUE_MUG });
      const show = t.mock.method(notices, "show", () => {});
      const before = cellsOf(currentDocument());
      const updates = [];
      const stop = native.subscribeLocalUpdates(bytes => updates.push(bytes));
      document.getElementById("toast-host").innerHTML = "";
      tagInPlace(place, 9, 13, PICKS[pick], () => assert.equal(updates.length, 0));
      stop();
      assert.equal(document.querySelector("#toast-host .toast"), null, "and no other notice");
      const visualLabel = place === "the Writer Visual box" && pick === "a new Music/SFX";
      assert.equal(updates.length, visualLabel ? 2 : 1, visualLabel ? "a new entry first, then the Visual label, as Split Visual writes them"
        : "the words and the Production entry in one write");
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [], "tagging shows no notice");
      for (const update of updates) assert.equal(applyNativePeerUpdate(peer, update), true);
      assert.deepEqual(cellsOf(peer.document()), unshared, "the updates alone carry the tag");
      await exchange(native, peer);
      assert.deepEqual(cellsOf(currentDocument()), unshared);
      assert.deepEqual(currentDocument().productionTags.map(tag => [tag.cat, tag.name]), unsharedTags);
      assert.equal(peer.commands.undo().kind, "unchanged");
      assert.equal(native.commands.undo().kind, "written");
      await exchange(native, peer);
      assert.deepEqual(cellsOf(currentDocument()), before);
      assert.deepEqual(currentDocument().productionTags.map(tag => [tag.cat, tag.name]), unsharedTags, "Undo keeps the Production entry");
      assert.equal(native.commands.redo().kind, "written");
      await exchange(native, peer);
      assert.deepEqual(cellsOf(currentDocument()), unshared);
    });
  }
}

for (const place of ["Split Audio", "a Writer beat"]) {
  test(`in a shared script Tag with the caret in a word in ${place} opens the field for that word, as a script that is not shared does`, async t => {
    for (const shared of [false, true]) {
      const rows = placeRows(place, "Grab the mugs here");
      if (shared) await start(t, "", { rows });
      else adoptScript("", { rows });
      const opened = inPlace(place, cell => {
        cell.focus();
        setCellSelection(cell, 11);
        PLACES[place].press(cell);
        const value = document.querySelector(".tag-field .tag-field-input")?.value ?? null;
        if (value !== null) fieldKey("Escape");
        return value;
      });
      assert.equal(opened, "mugs", shared ? "shared" : "not shared");
      assert.equal(document.querySelector(".tag-field"), null);
    }
  });
}

test("in a shared script the Writer bar's Tag button opens the field for the words selected in a beat and tags them", async t => {
  const { native, peer } = await start(t, "", { rows: placeRows("a Writer beat", "Grab the mugs here") });
  const show = t.mock.method(notices, "show", () => {});
  writerControls().openWriter();
  try {
    const beat = writerBeat("r1");
    beat.focus();
    setCellSelection(beat, 9, 13);
    document.dispatchEvent(new window.Event("selectionchange"));
    document.querySelector('.writer-bar .wr-fmt[data-cmd="tag"]').click();
    assert.equal(fieldInput().value, "mugs");
    asNew("gear");
  } finally {
    writerControls().closeWriter();
  }
  await exchange(native, peer);
  assert.equal(currentDocument().rows[0].audioText,
    'Grab the <span class="tag-anchor" data-tag-cat="gear" data-tag-name="mugs" contenteditable="false">mugs</span> here');
  assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
});

for (const [label, audioText, from, to] of [
  ["overlaps another tag", "Say to " + hat + " now", 4, 9],
  ["holds a person", 'Ask <span class="who-anchor" data-who="Ann" contenteditable="false">@Ann</span> now', 0, 9]
]) {
  test(`in a shared script Tag on Audio words that ${label} keeps its refusal and writes nothing`, async t => {
    const { native } = await start(t, "", { rows: [{ id: "r1", audioText, visualText: "Wide" }] });
    const show = t.mock.method(notices, "show", () => {});
    const state = native.encodeState();
    const cell = audioCell();
    cell.focus();
    setCellSelection(cell, from, to);
    PLACES["Split Audio"].press(cell);
    assert.equal(document.querySelector(".tag-field"), null);
    assert.equal(show.mock.callCount(), 1);
    assert.equal(show.mock.calls[0].arguments[1], "warn");
    assert.deepEqual(native.encodeState(), state);
  });
}

const JOINED_PLACES = {
  ...PLACES,
  "Split Visual": { field: "visualText", enter: () => {}, cell: () => visual(), press: () => tagButton() }
};

const JOINED_TAGS = [
  { label: "two members joined with a space", phrase: "red cup", glue: " ", members: ["the red", "cup and mugs here"] },
  { label: "three members joined with a space", phrase: "red cup lid", glue: " ", members: ["a red", "cup", "lid on"] },
  { label: "three members joined with no separator", phrase: "red cup", glue: "", members: ["a re", "d c", "up now"] }
];

async function joinedScript(t, field, glue, members) {
  const rows = members.map((words, index) => ({ id: "r" + (index + 1), audioText: field === "audioText" ? words : "Line " + index,
    visualText: field === "visualText" ? words : "Shot " + index }));
  const { native, peer } = await start(t, "", { rows }, true);
  for (const [index, row] of rows.entries()) {
    if (index) assert.equal(peer.commands.joinRow(row.id, rows[index - 1].id, glue).kind, "written");
  }
  if (field === "visualText" && glue !== "\n") {
    const seams = [...scriptCellOf(String(peer.document().rows[0].visualText)).map(run => run.text ?? "").join("").matchAll(/\n/g)];
    const hits = seams.map(({ index }) => ({ row: "r1", cell: "visual", start: index, end: index + 1, projected: true }));
    assert.equal(peer.commands.replaceAll(hits, glue).kind, "written");
  }
  await exchange(native, peer);
  assert.equal(currentDocument().rows.length, 1);
  return { native, peer };
}

for (const [glue, members] of [["", ["Near [C", "a tail"]], ["", ["Near [", "C", "a tail"]], [" ", ["Near [Red", "Ca tail"]]]) {
  test("a typed Visual shortcut completes across " + members.length + " joined beats with " + JSON.stringify(glue), async t => {
    const { native, peer } = await joinedScript(t, "visualText", glue, members);
    t.mock.method(window.Range.prototype, "getClientRects", () => [new window.DOMRect(10, 10, 0, 16)]);
    const before = members.join(glue);
    select(before.indexOf(" tail"));
    type("m");
    await exchange(native, peer);
    const literal = shownVisual(), name = glue ? "Red Cam" : "Cam";
    assert.equal(literal, "Near [" + name + " tail");
    assert.ok(document.querySelector("#tag-ghost.is-visible .tag-field-new.is-on"));
    assert.equal(keydown("Enter"), false);
    await exchange(native, peer);
    assert.equal(shownVisual(), "Near " + name + " tail");
    assert.deepEqual(tags(), [["prop", name, name]]);
    const end = 5 + name.length;
    assert.deepEqual(cellSelection(visual()), { from: end, to: end });
    assert.equal(native.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.equal(shownVisual(), literal);
    assert.equal(native.commands.redo().kind, "written");
    await exchange(native, peer);
    assert.deepEqual(tags(), [["prop", name, name]]);
    assert.equal(shownVisual(), "Near " + name + " tail");
  });
}

function tagJoined(place, phrase, cat) {
  tagPickMemory().lastCat = "prop";
  tagPickMemory().recent.clear();
  const { enter, cell: cellOf } = JOINED_PLACES[place];
  enter();
  const opened = (cell => {
    const text = scriptCellOf(String(currentDocument().rows[0][JOINED_PLACES[place].field])).map(run => run.text ?? "").join("");
    const from = text.indexOf(phrase);
    assert.ok(from >= 0);
    cell.focus();
    setCellSelection(cell, from, from + phrase.length);
    JOINED_PLACES[place].press(cell);
    const value = document.querySelector(".tag-field .tag-field-input")?.value ?? null;
    if (value !== null) asNew(cat);
    assert.equal(document.querySelector(".tag-field"), null);
    return value;
  });
  try { return opened(cellOf()); } finally {
    writerControls().closeWriter();
    document.activeElement?.blur();
  }
}

const joinedTags = () => currentDocument().productionTags.map(tag => [tag.cat, tag.name]);

for (const place of Object.keys(JOINED_PLACES)) {
  for (const { label, phrase, glue, members } of JOINED_TAGS) {
    test(`in a shared script the Tag field in ${place} tags words across ${label} as a script that is not shared does, in one Undo step`, async t => {
      const { field } = JOINED_PLACES[place];
      const { native, peer } = await joinedScript(t, field, glue, members);
      const joined = structuredClone(currentDocument().rows), before = cellsOf(currentDocument());
      const show = t.mock.method(notices, "show", () => {});
      const opened = tagJoined(place, phrase, "gear");
      await exchange(native, peer);
      const shared = cellsOf(currentDocument()), sharedTags = joinedTags();
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [], "tagging shows no notice");
      assert.deepEqual(cellsOf(peer.document()), shared);
      if (opened !== null) {
        assert.equal(native.commands.undo().kind, "written");
        await exchange(native, peer);
        assert.deepEqual(cellsOf(currentDocument()), before);
        assert.deepEqual(joinedTags(), sharedTags, "Undo keeps the Production entry");
        assert.equal(native.commands.undo().kind, "unchanged", "one Undo step");
        assert.equal(native.commands.redo().kind, "written");
        await exchange(native, peer);
        assert.deepEqual(cellsOf(currentDocument()), shared);
        assert.deepEqual(cellsOf(peer.document()), shared);
      }
      forceLeaveSharedSession();
      adoptScript("", { rows: joined });
      assert.equal(tagJoined(place, phrase, "gear"), opened, "the field opens in both or in neither");
      assert.deepEqual(cellsOf(currentDocument()), shared);
      assert.deepEqual(joinedTags(), sharedTags);
      assert.equal(opened, phrase, "words across members open the field");
    });
  }
}

for (const [where, row, offset, inserted] of [
  ["inside the selection", "r1", 11, "d ju"],
  ["before the selection", "r1", 0, "So "],
  ["in another beat", "r2", 0, "So "]
]) {
  test("shared Audio tag field with a co-writer typing " + where, async t => {
    const { native, peer } = await start(t, "", { rows: [{ id: "r1", audioText: "Grab the mugs here", visualText: "Wide" },
      { id: "r2", audioText: "Then", visualText: "Wide" }] });
    const host = document.getElementById("toast-host");
    const shown = () => [...host.querySelectorAll(".toast")].map(toast => toast.textContent);
    const audio = () => currentDocument().rows.map(item => item.audioText);
    const cell = audioCell();
    cell.focus();
    setCellSelection(cell, 9, 13);
    PLACES["Split Audio"].press(cell);
    assert.equal(fieldInput().value, "mugs");
    const at = peer.commands.anchorText({ beat: row, cell: "narration" }, offset);
    assert.equal(peer.commands.typeText(at.range, inserted, {}).kind, "written");
    await exchange(native, peer);
    host.innerHTML = "";
    asNew("prop");
    await exchange(native, peer);
    if (where === "inside the selection") {
      assert.equal(shown().length, 1);
      assert.match(shown()[0], /^Could not find that text any more\./);
      assert.deepEqual(audio(), ["Grab the mud jugs here", "Then"]);
      assert.equal(native.commands.undo().kind, "unchanged");
    } else {
      const tagged = 'Grab the <span class="tag-anchor" data-tag-cat="prop" data-tag-name="mugs" contenteditable="false">mugs</span> here';
      assert.deepEqual(shown(), []);
      assert.deepEqual(audio(), row === "r1" ? ["So " + tagged, "Then"] : [tagged, "So Then"]);
      assert.equal(native.commands.undo().kind, "written");
      await exchange(native, peer);
      assert.deepEqual(audio(), row === "r1" ? ["So Grab the mugs here", "Then"] : ["Grab the mugs here", "So Then"]);
    }
    assert.equal(peer.commands.undo().kind, "written");
    await exchange(native, peer);
    assert.deepEqual(audio(), ["Grab the mugs here", "Then"]);
  });
}
