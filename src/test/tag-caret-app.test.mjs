import { bootApp, closeApp } from "./_app-boot.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { currentDocument, projectedSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { forceLeaveSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { documentTransitions } from "../bootstrap/wiring/transition-owners.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { beatPos } from "../core/flow/flow.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { render } from "../features/rows/render.ts";
import { soloUndo } from "./_solo-undo.mjs";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [{ left: 0, right: 4, top: 0, bottom: 10, width: 4, height: 10 }];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(() => { setSoloFormat4Enabled(null); closeApp(); });

const MODES = ["solo", "shared", "older engine"];
const SURFACES = ["Split Visual", "Split Audio", "Writer", "Writer Visual box"];
const isVisual = surface => surface === "Split Visual" || surface === "Writer Visual box";
const isWriter = surface => surface.startsWith("Writer");

const span = (cat, name, words = name) =>
  `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${words}</span>`;
const short = html => html.replace(/<span class="tag-anchor" data-tag-cat="([^"]*)" data-tag-name="([^"]*)"[^>]*>(.*?)<\/span>/g, "{$1:$2|$3}");

async function open(t, mode, surface, words, productionTags = []) {
  setSoloFormat4Enabled(mode !== "older engine");
  documentTransitions().open({ reason: "tag-caret", from: { raw: {
    schema: 5, title: "Tag caret", productionTags,
    sections: [{ id: "H1", name: "Kitchen", firstSceneId: "r0" }],
    rows: [{ id: "r0", audioText: "First words", visualText: "Wide" },
      { id: "r1", audioText: isVisual(surface) ? "Narration" : words, visualText: isVisual(surface) ? words : "Wide" }]
  } } });
  render();
  if (mode === "shared") assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  assert.equal(sharedSession(), mode === "shared");
  assert.equal(projectedSession(), mode !== "older engine");
  t.after(() => {
    writerControls().closeWriter();
    if (sharedSession()) { window.__sharedTest.leave(); forceLeaveSharedSession(); }
    setSoloFormat4Enabled(null);
  });
  if (isWriter(surface)) writerControls().openWriter();
  if (surface === "Writer Visual box") window.__writerFlowTest.openVisual("r1");
}

function cellOf(surface) {
  const cell = document.querySelector({
    "Split Visual": '#rows .cell-editable[data-id="r1"][data-field="visualText"]',
    "Split Audio": '#rows .cell-editable[data-id="r1"][data-field="audioText"]',
    Writer: '#writer-doc .wr-beat[data-id="r1"]',
    "Writer Visual box": '.wr-flow-visual-text[data-id="r1"]'
  }[surface]);
  assert.ok(cell, surface + " shows the beat");
  return cell;
}
const hostOf = surface => surface === "Writer" ? document.getElementById("writer-doc") : cellOf(surface);
const stored = surface => short(currentDocument().rows[1][isVisual(surface) ? "visualText" : "audioText"]);

function place(surface, from, to = from) {
  if (surface === "Writer") writerControls().writerFlowControl().place({ anchor: beatPos("r1", from), head: beatPos("r1", to) });
  else { cellOf(surface).focus(); setCellSelection(cellOf(surface), from, to); }
  document.dispatchEvent(new window.Event("selectionchange"));
}

function caretAt(surface, offset, what) {
  assert.equal(document.activeElement, hostOf(surface), what + ": the focus is in the " + surface);
  assert.deepEqual(cellSelection(cellOf(surface)), { from: offset, to: offset }, what + ": the caret");
}

function press(key, init = {}) {
  document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
}

async function type(text) {
  for (const data of text) {
    const range = document.getSelection().getRangeAt(0).cloneRange();
    const node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data });
    Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
    assert.equal(node.dispatchEvent(event), false, "the editor takes the letter");
  }
  await settled();
}

async function settled() {
  soloUndo.flush();
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

async function undoTo(surface, html, offset, key = "z") {
  press(key, { ctrlKey: true });
  await settled();
  assert.equal(stored(surface), html);
  caretAt(surface, offset, key === "z" ? "after undo" : "after redo");
}

const rowOf = cat => document.querySelector(`.tag-field .tag-field-new[data-tag-cat="${cat}"]`);
function openField(from, to, surface) {
  place(surface, from, to);
  press("L", { code: "KeyL", ctrlKey: true, shiftKey: true });
  assert.ok(document.querySelector(".tag-field"), "the tag field is open");
}

function fillName(name) {
  const input = document.querySelector(".tag-field-input");
  input.value = name;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

for (const mode of MODES) for (const surface of SURFACES) {
  test(`${mode}, ${surface}: after tagging with the tag field the caret is right after the tag`, async t => {
    await open(t, mode, surface, "One glow two");
    openField(4, 8, surface);
    rowOf("vfx").click();
    assert.equal(stored(surface), "One {vfx:glow|glow} two");
    caretAt(surface, 8, "after tagging");
    if (mode === "older engine") return;
    await type("xy");
    assert.equal(stored(surface), "One {vfx:glow|glow}xy two");
    await undoTo(surface, "One {vfx:glow|glow} two", 8);
    await undoTo(surface, "One glow two", 8);
    await type("q");
    assert.equal(stored(surface), "One glowq two");
  });

  for (const all of [false, true]) {
    test(`${mode}, ${surface}: tagging ${all ? "every mention" : "words"} as another item leaves the caret after the item's name`, async t => {
      await open(t, mode, surface, "A cup, a cup and a cup", [{ id: "t_mug", cat: "prop", name: "Blue mug" }]);
      openField(9, 12, surface);
      fillName("Blue mug");
      document.querySelector(".tag-field-all input").checked = all;
      rowOf("prop").click();
      const mug = "{prop:Blue mug|Blue mug}";
      const tagged = all ? `A ${mug}, a ${mug} and a ${mug}` : `A cup, a ${mug} and a cup`;
      assert.equal(stored(surface), tagged);
      const end = all ? 22 : 17;
      caretAt(surface, end, "after tagging");
      if (mode === "older engine") return;
      await type("x");
      assert.equal(stored(surface), tagged.slice(0, tagged.lastIndexOf("} and")) + "}x and" + tagged.slice(tagged.lastIndexOf("} and") + 5));
      await undoTo(surface, tagged, end);
      await undoTo(surface, "A cup, a cup and a cup", 12);
      await undoTo(surface, tagged, end, "y");
      await undoTo(surface, "A cup, a cup and a cup", 12);
      await type("q");
      assert.equal(stored(surface), "A cup, a cupq and a cup");
    });
  }
}

function pressTag(surface, tag) {
  const pressed = new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1 });
  // why: the browser puts the caret where the mouse goes down, and the Writer selects the tag when it comes up
  if (tag.dispatchEvent(pressed) && surface === "Writer") {
    hostOf(surface).focus();
    document.getSelection().collapse(tag.firstChild, 1);
  }
  tag.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true, detail: 1 }));
  document.dispatchEvent(new window.Event("selectionchange"));
}

function editTag(surface, index, words) {
  const tag = cellOf(surface).querySelectorAll(".tag-anchor")[index];
  pressTag(surface, tag);
  document.getElementById("tag-edit-action").click();
  assert.equal(tag.getAttribute("contenteditable"), "true", "Edit tag is open");
  for (let end = 1; end <= words.length; end++) {
    const open = cellOf(surface).querySelector("[data-tag-editing]") ?? tag;
    open.textContent = words.slice(0, end);
    setCellSelection(open, end);
    open.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: words[end - 1] }));
  }
}
const finishEdit = {
  Enter: surface => {
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertParagraph" });
    cellOf(surface).querySelector("[data-tag-editing]").dispatchEvent(event);
  },
  Done: () => document.getElementById("tag-edit-action").click()
};
const shownText = surface => cellOf(surface).textContent.replaceAll("\u200b", "");

for (const mode of MODES) for (const surface of SURFACES) for (const shiftKey of [false, true]) {
  test(`${mode}, ${surface}: ${shiftKey ? "Shift+Tab" : "Tab"} stores an Edit tag before the focus moves, so it cannot stop at Done with the words unstored`, async t => {
    await open(t, mode, surface, `One ${span("prop", "glow")} two`);
    editTag(surface, 0, "cup");
    const send = init => {
      const event = new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true, ...init });
      hostOf(surface).dispatchEvent(event);
      return event;
    };
    send({ ctrlKey: true });
    send({ isComposing: true });
    assert.ok(cellOf(surface).querySelector("[data-tag-editing]"), "another tab or an input method's Tab leaves the edit open");
    assert.equal(send({ shiftKey }).defaultPrevented, false, "the browser still moves the focus");
    assert.equal(cellOf(surface).querySelector("[data-tag-editing]"), null);
    assert.equal(document.getElementById("tag-edit-action").hidden, true, "Done is no stop for the focus");
    await settled();
    assert.equal(stored(surface), "One {prop:cup|cup} two");
    caretAt(surface, 7, "after Tab");
  });
}

for (const mode of MODES) for (const surface of SURFACES) for (const cat of ["prop", "vfx", "sound"]) {
  const key = cat === "vfx" || cat === "sound" && mode === "older engine" ? "Done" : "Enter";
  test(`${mode}, ${surface}: after Edit tag on a ${cat} tag and ${key} the caret is right after the new words`, async t => {
    await open(t, mode, surface, `One ${span(cat, "glow")} two`);
    editTag(surface, 0, "cup");
    finishEdit[key](surface);
    await settled();
    const edited = `One {${cat}:${cat === "prop" ? "cup" : "glow"}|cup} two`;
    assert.equal(shownText(surface), "One cup two");
    caretAt(surface, 7, "after editing");
    if (mode === "older engine") return;
    assert.equal(stored(surface), edited);
    await type("xy");
    assert.equal(stored(surface), edited.replace("}", "}xy"));
    assert.equal(shownText(surface), "One cupxy two");
    await undoTo(surface, edited, 7);
    // why: a solo script stores a VFX or Music/SFX edit letter by letter, and each letter is an undo step
    if (mode === "solo" && cat !== "prop") for (const words of ["cu", "c"]) await undoTo(surface, edited.replace("|cup", "|" + words), 4 + words.length);
    await undoTo(surface, `One {${cat}:glow|glow} two`, 8);
    await type("q");
    assert.equal(stored(surface), `One {${cat}:glow|glow}q two`);
  });
}

for (const mode of MODES) for (const surface of SURFACES) {
  test(`${mode}, ${surface}: Edit tag that renames an earlier mention in the same cell too leaves the caret after the edited one`, async t => {
    await open(t, mode, surface, `${span("prop", "glow")} and ${span("prop", "glow")} two`);
    editTag(surface, 1, "cup");
    finishEdit.Enter(surface);
    await settled();
    assert.equal(shownText(surface), "cup and cup two");
    caretAt(surface, 11, "after editing");
    if (mode === "older engine") return;
    await type("x");
    assert.equal(stored(surface), "{prop:cup|cup} and {prop:cup|cup}x two");
    await undoTo(surface, "{prop:cup|cup} and {prop:cup|cup} two", 11);
    await undoTo(surface, "{prop:glow|glow} and {prop:glow|glow} two", 13);
  });
}

function pressEnter(surface) {
  const cell = hostOf(surface);
  const key = new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  if (!cell.dispatchEvent(key)) return;
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertParagraph" });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  cellOf(surface).dispatchEvent(event);
}

const PROJECTED = MODES.filter(mode => mode !== "older engine");
const SIGNS = [["cast", "^", "^", "Maya"], ["sound", "|", "|", "rain"], ["prop", "[", "]", "mug"], ["vfx", "~", "~", "glow"], ["gear", "<", ">", "boom"], ["location", "{", "}", "attic"]];

for (const mode of PROJECTED) for (const surface of SURFACES) for (const more of ["", " says hello"]) {
  test(`${mode}, ${surface}: a tag made with typed signs, undone${more && " and followed by more words"}, makes no item on Enter`, async t => {
    for (const [cat, opens, closes, name] of SIGNS) {
      await open(t, mode, surface, "Aa ");
      place(surface, 3);
      await type(opens + name + closes);
      assert.equal(stored(surface), `Aa {${cat}:${name}|${name}}`);
      caretAt(surface, 3 + name.length, "after the closing sign");
      const typed = "Aa " + opens + name + closes;
      press("z", { ctrlKey: true });
      await settled();
      assert.equal(stored(surface).replaceAll("&lt;", "<").replaceAll("&gt;", ">"), typed);
      caretAt(surface, typed.length, "after undo");
      const items = currentDocument().productionTags.length;
      if (more) await type(more);
      pressEnter(surface);
      await settled();
      assert.doesNotMatch(stored(surface), /\{\w+:/, "no tag is made");
      assert.equal(currentDocument().productionTags.length, items, "no item is made");
      window.__sharedTest.leave();
      writerControls().closeWriter();
    }
  });
}

for (const mode of PROJECTED) for (const surface of SURFACES) for (const cat of ["prop", "vfx"]) {
  test(`${mode}, ${surface}: plain text pasted over a whole ${cat} tag is not tagged`, async t => {
    await open(t, mode, surface, `Hold ${span(cat, "mug")} up`);
    place(surface, 5, 8);
    const paste = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: kind => kind === "text/plain" ? "clip" : "", types: ["text/plain"], files: [], items: [] } });
    cellOf(surface).dispatchEvent(paste);
    await settled();
    assert.equal(stored(surface), "Hold clip up");
    caretAt(surface, 9, "after the paste");
    await type("x");
    assert.equal(stored(surface), "Hold clipx up");
  });
}

for (const mode of MODES) for (const surface of SURFACES) {
  test(`${mode}, ${surface}: changing a tag with the tag field leaves the caret after it, and so does undo`, async t => {
    await open(t, mode, surface, `One ${span("vfx", "glow")} two`);
    openField(4, 8, surface);
    fillName("beam");
    rowOf("prop").click();
    await settled();
    assert.equal(stored(surface), "One {prop:beam|beam} two");
    caretAt(surface, 8, "after the change");
    if (mode === "older engine") return;
    await type("x");
    assert.equal(stored(surface), "One {prop:beam|beam}x two");
    await undoTo(surface, "One {prop:beam|beam} two", 8);
    await undoTo(surface, "One {vfx:glow|glow} two", 8);
    await type("q");
    assert.equal(stored(surface), "One {vfx:glow|glow}q two");
  });
}

const nested = `One <span class="tag-anchor" data-tag-cat="vfx" data-tag-name="big">big ${span("vfx", "lamp")} go</span> two`;
const openTag = surface => cellOf(surface).querySelector("[data-tag-editing]");
const inTag = () => document.getSelection().anchorNode;

async function peerTypes(surface, text = "Now ", offset = 0) {
  window.__sharedTest.nativePeer.type("r1", offset, text, isVisual(surface) ? "visualText" : "audioText");
  await settled();
}

for (const surface of SURFACES) for (const cat of ["prop", "vfx"]) {
  test(`shared, ${surface}: an emptied ${cat} tag takes letters after a co-writer typed`, async t => {
    await open(t, "shared", surface, `One ${span(cat, "glow")} two`);
    editTag(surface, 0, "");
    openTag(surface).textContent = "";
    openTag(surface).dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    await peerTypes(surface);
    assert.equal(shownText(surface), "Now One  two");
    assert.equal(openTag(surface).textContent, "\u200b");
    assert.ok(openTag(surface).contains(inTag()));
    assert.equal(document.getSelection().anchorOffset, 1, "a browser takes no letter before the invisible character");
  });
}

for (const surface of SURFACES) {
  test(`shared, ${surface}: Edit tag inside another tag keeps taking letters after a co-writer typed`, async t => {
    await open(t, "shared", surface, nested);
    editTag(surface, 1, "cu");
    openTag(surface).focus();
    setCellSelection(openTag(surface), 2);
    await peerTypes(surface);
    assert.equal(openTag(surface)?.textContent, "cu");
    assert.ok(hostOf(surface).contains(document.activeElement), "the focus stays in the cell");
    assert.deepEqual(cellSelection(openTag(surface)), { from: 2, to: 2 });
    openTag(surface).focus();
    finishEdit.Enter(surface);
    await settled();
    assert.equal(shownText(surface), "Now One big cu go two");
    caretAt(surface, 17, "after editing");
  });
}

for (const mode of ["solo", "shared"]) for (const surface of SURFACES) {
  test(`${mode}, ${surface}: after Edit tag on a tag inside another tag the caret is after the outer tag`, async t => {
    await open(t, mode, surface, nested);
    const tag = cellOf(surface).querySelectorAll(".tag-anchor")[1];
    pressTag(surface, tag);
    document.getElementById("tag-edit-action").click();
    for (const words of ["c", "cu", "cup"]) {
      const now = openTag(surface);
      assert.ok(now, "Edit tag is still open");
      now.focus();
      now.textContent = words;
      setCellSelection(now, words.length);
      now.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: words.at(-1) }));
      assert.ok(hostOf(surface).contains(document.activeElement), "the focus stays in the cell after " + words);
      assert.deepEqual(cellSelection(openTag(surface)), { from: words.length, to: words.length });
    }
    finishEdit.Enter(surface);
    await settled();
    assert.equal(shownText(surface), "One big cup go two");
    // why: a closed tag takes no letters, so the first place to type after the inner tag is after the outer one
    caretAt(surface, 14, "after editing");
    await type("x");
    assert.equal(shownText(surface), "One big cup gox two");
    assert.match(currentDocument().rows[1][isVisual(surface) ? "visualText" : "audioText"], /<\/span> go<\/span>x two$/);
  });
}

const useAll = () => {
  const box = document.querySelector(".tag-field input[type=checkbox]");
  box.checked = true;
  box.dispatchEvent(new window.Event("change", { bubbles: true }));
};

for (const surface of ["Split Audio", "Writer"]) {
  for (const [from, to] of [[3, 8], [4, 9], [3, 9]]) {
    test(`shared, ${surface}: a spaced selection [${from}, ${to}] follows the words after a co-writer types`, async t => {
      await open(t, "shared", surface, "One glow two");
      openField(from, to, surface);
      await peerTypes(surface);
      rowOf("vfx").click();
      await settled();
      assert.equal(stored(surface), "Now One {vfx:glow|glow} two");
      caretAt(surface, 12, "after tagging");
    });
  }

  for (const all of [false, true]) {
    test(`shared, ${surface}: a spaced selection follows the second mention when tagging ${all ? "all mentions" : "once"}`, async t => {
      await open(t, "shared", surface, "One glow two glow here");
      openField(12, 18, surface);
      await peerTypes(surface);
      if (all) useAll();
      rowOf("vfx").click();
      await settled();
      assert.equal(stored(surface), `Now One ${all ? "{vfx:glow|glow}" : "glow"} two {vfx:glow|glow} here`);
      caretAt(surface, 21, "after tagging");
    });
  }

  test(`shared, ${surface}: Escape restores a spaced selection on the second mention after a co-writer types`, async t => {
    await open(t, "shared", surface, "One glow two glow here");
    openField(12, 18, surface);
    await peerTypes(surface);
    press("Escape");
    assert.equal(document.querySelector(".tag-field"), null);
    assert.equal(document.activeElement, hostOf(surface));
    assert.deepEqual(cellSelection(cellOf(surface)), { from: 16, to: 22 });
    assert.equal(document.getSelection().toString(), " glow ");
  });

  test(`shared, ${surface}: a spaced selection changed inside the word cannot tag another mention`, async t => {
    await open(t, "shared", surface, "One glow two glow here");
    openField(12, 18, surface);
    await peerTypes(surface, "a", 15);
    rowOf("vfx").click();
    await settled();
    assert.equal(stored(surface), "One glow two glaow here");
    assert.equal(document.activeElement, hostOf(surface));
    assert.match(document.getElementById("toast-host").textContent, /Could not find that text any more/);
  });
}

for (const surface of SURFACES) {
  for (const all of [false, true]) {
    test(`shared, ${surface}: a co-writer typing while the tag field is open moves the ${all ? "tags and the caret" : "tag and the caret"} along`, async t => {
      await open(t, "shared", surface, "One glow two glow");
      openField(13, 17, surface);
      await peerTypes(surface);
      if (all) useAll();
      rowOf("vfx").click();
      await settled();
      const tagged = `Now One ${all ? "{vfx:glow|glow}" : "glow"} two {vfx:glow|glow}`;
      assert.equal(stored(surface), tagged);
      caretAt(surface, 21, "after tagging");
      await type("xy");
      assert.equal(stored(surface), tagged + "xy");
      assert.equal(currentDocument().sections[0].name, "Kitchen");
    });
  }

  test(`shared, ${surface}: a refused tag leaves the caret in the beat when a co-writer changed the words`, async t => {
    await open(t, "shared", surface, "One glow two");
    openField(4, 8, surface);
    await peerTypes(surface, "a", 6);
    rowOf("vfx").click();
    await settled();
    assert.equal(stored(surface), "One glaow two");
    assert.equal(document.activeElement, hostOf(surface));
    const caret = cellSelection(cellOf(surface));
    assert.ok(caret && caret.from >= 4 && caret.to <= 9, "the caret is at the words: " + JSON.stringify(caret));
  });

  test(`shared, ${surface}: a tag change refused because a co-writer typed leaves the caret after the tag`, async t => {
    await open(t, "shared", surface, `One ${span("vfx", "glow")} two`);
    openField(4, 8, surface);
    await peerTypes(surface);
    document.querySelector('.tag-field .tag-field-kind[data-tag-cat="sound"]').click();
    await settled();
    assert.equal(document.querySelector(".tag-field"), null);
    assert.equal(stored(surface), "Now One {vfx:glow|glow} two");
    caretAt(surface, 12, "after the refusal");
  });

  test(`shared, ${surface}: Escape in the tag field after a co-writer typed goes back to the words`, async t => {
    await open(t, "shared", surface, "One glow two");
    openField(4, 8, surface);
    await peerTypes(surface);
    document.querySelector(".tag-field-input").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(document.querySelector(".tag-field"), null);
    assert.equal(document.activeElement, hostOf(surface));
    assert.equal(document.getSelection().toString().replaceAll("\u200b", ""), "glow");
  });
}

for (const surface of SURFACES) {
  test(`shared, ${surface}: a character being composed in Edit tag is finished before a co-writer's text comes in`, async t => {
    await open(t, "shared", surface, `One ${span("prop", "glow")} two`);
    editTag(surface, 0, "cu");
    const tag = openTag(surface), compose = (type, data) => tag.dispatchEvent(new window.CompositionEvent(type, { bubbles: true, data }));
    const show = words => {
      tag.firstChild.data = words;
      setCellSelection(tag, words.length);
      tag.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true }));
    };
    compose("compositionstart", "");
    show("cuni");
    const text = tag.firstChild;
    await peerTypes(surface);
    assert.equal(openTag(surface), tag, "the tag being composed in is not painted again");
    assert.equal(tag.firstChild, text);
    assert.equal(shownText(surface), "One cuni two");
    show("cu日");
    compose("compositionend", "日");
    await settled();
    assert.equal(shownText(surface), "Now One cu日 two");
    assert.deepEqual(cellSelection(openTag(surface)), { from: 3, to: 3 });
    finishEdit.Enter(surface);
    await settled();
    assert.equal(stored(surface), "Now One {prop:cu日|cu日} two");
    caretAt(surface, 11, "after editing");
  });

  if (surface === "Writer Visual box") continue;
  test(`shared, ${surface}: Done while a character is being composed keeps it and the co-writer's text`, async t => {
    await open(t, "shared", surface, `One ${span("prop", "glow")} two`);
    editTag(surface, 0, "cu");
    openTag(surface).dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    openTag(surface).firstChild.data = "cup";
    await peerTypes(surface);
    finishEdit.Done();
    for (const place of [cellOf(surface), document]) place.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "" }));
    await settled();
    assert.equal(stored(surface), "Now One {prop:cup|cup} two");
    assert.equal(shownText(surface), "Now One cup two");
  });
}

for (const mode of ["solo", "shared"]) for (const surface of SURFACES) {
  test(`${mode}, ${surface}: undoing the removal of a tag leaves the caret after it`, async t => {
    await open(t, mode, surface, `One ${span("prop", "glow")} two`);
    editTag(surface, 0, "");
    openTag(surface).textContent = "";
    openTag(surface).dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    finishEdit.Enter(surface);
    await settled();
    assert.equal(stored(surface), "One  two");
    caretAt(surface, 4, "after removing");
    await undoTo(surface, "One {prop:glow|glow} two", 8);
    await undoTo(surface, "One  two", 4, "y");
  });
}

for (const mode of ["solo", "shared"]) for (const surface of ["Split Visual", "Writer Visual box"]) {
  test(`${mode}, ${surface}: Tag every mention with a pending B-roll line`, async t => {
    await open(t, mode, "Split Visual", "<br>A cup, a cup and a cup", [{ id: "t_mug", cat: "prop", name: "Blue mug" }]);
    place("Split Visual", 0);
    await type("B-roll: drone");
    cellOf("Split Audio").focus();
    await settled();
    assert.equal(currentDocument().brollShots.length, 1);
    press("z", { ctrlKey: true });
    await settled();
    assert.equal(currentDocument().brollShots.length, 0);
    assert.equal(stored(surface), "B-roll: drone<br>A cup, a cup and a cup");
    if (surface === "Writer Visual box") {
      writerControls().openWriter();
      window.__writerFlowTest.openVisual("r1");
    }
    openField(23, 26, surface);
    fillName("Blue mug");
    document.querySelector(".tag-field-all input").checked = true;
    rowOf("prop").click();
    await settled();
    const shot = currentDocument().brollShots[0];
    assert.equal(shot.name, "drone");
    const mug = "{prop:Blue mug|Blue mug}";
    const line = () => stored(surface).split("<br>")[1];
    const tagged = `A ${mug}, a ${mug} and a ${mug}`;
    assert.equal(line(), tagged);
    caretAt(surface, 30, "after tagging");
    press("z", { ctrlKey: true });
    await settled();
    assert.equal(line(), "A cup, a cup and a cup");
    assert.equal(currentDocument().brollShots[0].id, shot.id);
    caretAt(surface, 20, "after Undo");
    press("y", { ctrlKey: true });
    await settled();
    assert.equal(line(), tagged);
    assert.equal(currentDocument().brollShots[0].id, shot.id);
    caretAt(surface, 30, "after Redo");
    await type("x");
    assert.equal(line(), `A ${mug}, a ${mug}x and a ${mug}`);
  });
}
