import assert from "node:assert/strict";
import { test } from "node:test";
import { start, exchange, adoptScript, peerWrites, tick, lamp, visual, hat, COMMENTED, tags, shownVisual, target, select, toolbar, tagButton, asNew, type, tab, keydown, refusesSelection, fieldType, changedHtml, shortcut, changeShown, pickKind, steps, audioCell, KEPT_BOTH } from "./_shared-native-production-tags.mjs";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { mintTagId } from "../core/document/tags.ts";
import { namedTagId } from "../core/text/runs.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { adoptReplacement, currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { applyGearQuickAdd, openGearPanel, openProductionPanel } from "../features/tags/panels.ts";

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
  peerWrites(peer, "narration", 0, 0, "Now ");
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
  peerWrites(peer, "visual", 0, 4);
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

function quickAddLamp() {
  openGearPanel();
  document.getElementById("gear-quickadd-input").value = "Lamp";
  applyGearQuickAdd();
  document.getElementById("gear-close").click();
}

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
  peerWrites(peer, "visual", 0, 0, "Now ");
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
  peerWrites(peer, "visual", 0, 0, "Now ");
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
  peerWrites(peer, "visual", 0, 0, "We ");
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
