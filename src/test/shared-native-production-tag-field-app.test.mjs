import assert from "node:assert/strict";
import { test } from "node:test";
import { start, exchange, adoptScript, peerWrites, lamp, visual, hat, COMMENTED, tags, shownVisual, target, select, toolbar, tagButton, asNew, type, tab, keydown, refusesSelection, fieldType, changedHtml, shortcut, changeShown, pickKind, steps, audioCell, KEPT_BOTH, fieldInput } from "./_shared-native-production-tags.mjs";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { replaceText, setMark } from "../core/text/edits.ts";
import { toHtml } from "../core/text/html.ts";
import { namedTagId } from "../core/text/runs.ts";
import { scriptCellOf } from "../bootstrap/richtext.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { sharedRecordCommands } from "../bootstrap/wiring/ports/shared-commands.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { forceLeaveSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { posToDom, readSelection } from "../features/common/cell-dom.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { openProductionPanel } from "../features/tags/panels.ts";
import { closeFindBar, findQueryChanged, openBulkTag, openFindBar, pickBulkTagCat, runBulkTag } from "../features/find/find.ts";
import { tagFieldOccurrences } from "../features/tags/production-tags.ts";
import { nativeJoinOf, writeNativeSeparator } from "../adapters/collab/native/join-separators.ts";
import { tagPickMemory } from "../features/tags/plain-tags.ts";

function fieldKey(key, init = {}) {
  return fieldInput().dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...init }));
}

function fieldToItem(name) {
  const sample = () => document.querySelector(".tag-field .tag-field-row.is-on .tag-sample")?.textContent;
  for (let step = 0; step < 12 && sample() !== name; step++) fieldKey("ArrowUp");
  assert.equal(sample(), name, "Up reaches " + name);
}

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
  peerWrites(peer, "visual", 2, 2, "X");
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
  peerWrites(peer, "visual", 2, 2, "X");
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
  peerWrites(peer, "visual", 12, 12, "!");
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
  type("[Cam", () => root);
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
  peerWrites(peer, "visual", 0, 0, "Look: ");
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
  peerWrites(peer, "visual", 0, 0, "Now ");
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
  peerWrites(peer, "visual", 0, 0, "Look: ");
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
    peerWrites(peer, "visual", 0, 0, "Look: ");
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
  peerWrites(peer, "visual", 4, 5);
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
