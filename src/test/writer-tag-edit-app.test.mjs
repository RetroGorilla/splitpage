import { bootApp, closeApp } from "./_app-boot.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { forceLeaveSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { documentTransitions } from "../bootstrap/wiring/transition-owners.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { beatPos } from "../core/flow/flow.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { render } from "../features/rows/render.ts";
import { testOnBothEditors } from "./_m4-solo.mjs";
import { soloUndo } from "./_solo-undo.mjs";

const RECT = { left: 0, right: 4, top: 0, bottom: 10, width: 4, height: 10 };
window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Element.prototype.getClientRects = () => [RECT];
window.Range.prototype.getClientRects = () => [RECT];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(() => { setSoloFormat4Enabled(null); closeApp(); });

const span = (cat, name, words = name) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${words}</span>`;
const short = html => (html ?? "").replace(/<span class="tag-anchor" data-tag-cat="([^"]*)" data-tag-name="([^"]*)"[^>]*>(.*?)<\/span>/g, "{$1:$2|$3}");
const host = () => document.getElementById("writer-doc");
const beat = id => host().querySelector(`.wr-beat[data-id="${id}"]`);
const words = id => beat(id).textContent.replaceAll("\u200b", "");
const button = () => document.getElementById("tag-edit-action");
const openTag = () => host().querySelector("[data-tag-editing]");
const audio = id => short(currentDocument().rows.find(row => row.id === id)?.audioText);
const peer = () => window.__sharedTest.nativePeer;
const shared = () => window.__sharedTest.read().peer;
const changed = () => document.dispatchEvent(new window.Event("selectionchange"));
const toasts = () => document.getElementById("toast-host").textContent;

function open(t, rows, productionTags = []) {
  documentTransitions().open({ reason: "writer-tag-edit", from: { raw: { schema: 5, title: "Writer tags", productionTags, paragraphsDecided: true,
    rows: rows.map((audioText, i) => typeof audioText === "string" ? { id: "r" + (i + 1), audioText, visualText: "Wide" } : { id: "r" + (i + 1), ...audioText }) } } });
  render();
  document.getElementById("toast-host").replaceChildren();
  writerControls().openWriter();
  t.after(() => writerControls().closeWriter());
}

async function openShared(t, rows, tags) {
  setSoloFormat4Enabled(true);
  open(t, rows, tags);
  writerControls().closeWriter();
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  assert.equal(sharedSession(), true);
  t.after(() => { writerControls().closeWriter(); window.__sharedTest.leave(); forceLeaveSharedSession(); setSoloFormat4Enabled(null); });
  writerControls().openWriter();
}

async function settled() {
  soloUndo.flush();
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

function select(from, to = from) {
  writerControls().writerFlowControl().place({ anchor: beatPos(...from), head: beatPos(...to) });
  changed();
}

function press(tag) {
  const down = new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1 });
  if (tag.dispatchEvent(down)) {
    host().focus();
    document.getSelection().collapse(tag.firstChild, 1);
  }
  tag.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true, detail: 1 }));
  changed();
}

function edit(id, index = 0) {
  press(beat(id).querySelectorAll(".tag-anchor")[index]);
  assert.equal(button().hidden, false, "Edit tag is offered");
  assert.equal(button().textContent, "Edit tag");
  button().click();
  assert.ok(openTag(), "Edit tag is open");
  assert.equal(button().textContent, "Done");
}

function write(text, at = text.length) {
  openTag().textContent = text;
  setCellSelection(openTag(), at);
  openTag().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text.at(-1) }));
}

function key(name, init = {}) {
  const event = new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
  host().dispatchEvent(event);
  return event.defaultPrevented;
}

function caret(id, at, what) {
  assert.equal(document.activeElement, host(), what + ": the Writer has the focus");
  assert.deepEqual(cellSelection(beat(id)), { from: at, to: at }, what + ": the caret");
}

const clean = () => assert.deepEqual(window.__writerFlowTest.check(), []);

testOnBothEditors("the Writer offers Edit tag only for a selection of exactly one tag", async t => {
  open(t, ["One " + span("prop", "cup") + " two", "Next"]);
  select(["r1", 1]);
  assert.equal(button().hidden, true);
  select(["r1", 4], ["r1", 7]);
  assert.equal(button().hidden, false);
  for (const [from, to] of [[["r1", 3], ["r1", 7]], [["r1", 4], ["r1", 9]], [["r1", 4], ["r2", 2]], [["r2", 0], ["r2", 4]]]) {
    select(from, to);
    assert.equal(button().hidden, true, JSON.stringify([from, to]));
  }
});

testOnBothEditors("pressing a tag in the Writer leaves the mouse to the browser, so a selection across beats can start there", async t => {
  open(t, ["One " + span("prop", "cup") + " two", "Next"]);
  const tag = beat("r1").querySelector(".tag-anchor");
  const down = new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1 });
  assert.equal(tag.dispatchEvent(down), true);
  document.getSelection().setBaseAndExtent(tag.firstChild, 1, beat("r2").firstChild, 3);
  changed();
  assert.equal(button().hidden, true);
  tag.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true, detail: 1 }));
  assert.equal(document.getSelection().focusNode, beat("r2").firstChild);
});

for (const [what, init] of [["Enter", { key: "Enter" }], ["Shift+Enter", { key: "Enter", shiftKey: true }], ["Ctrl+Enter", { key: "Enter", ctrlKey: true }]]) {
  testOnBothEditors(`${what} ends Edit tag in the Writer without a new paragraph`, async t => {
    open(t, ["One " + span("prop", "glow") + " two", "Next"]);
    edit("r1");
    write("cup");
    assert.equal(audio("r1"), "One {prop:glow|glow} two", "nothing is stored while the name is being typed");
    assert.equal(key(init.key, init), true);
    await settled();
    assert.equal(openTag(), null);
    assert.equal(audio("r1"), "One {prop:cup|cup} two");
    assert.deepEqual(currentDocument().rows.map(row => row.id), ["r1", "r2"]);
    assert.equal(currentDocument().productionTags.map(tag => tag.name).join(), "cup");
    caret("r1", 7, "after " + what);
    clean();
  });
}

testOnBothEditors("Escape takes an Edit tag back in the Writer and keeps the Writer open", async t => {
  open(t, ["One " + span("prop", "glow") + " two"]);
  edit("r1");
  write("cup");
  key("Escape");
  await settled();
  assert.equal(audio("r1"), "One {prop:glow|glow} two");
  assert.equal(words("r1"), "One glow two");
  assert.ok(writerControls().writerFlowControl());
  assert.equal(document.activeElement, host());
  clean();
});

testOnBothEditors("moving the caret out of the tag, or into another beat, stores the edit", async t => {
  for (const [node, offset] of [[() => beat("r1").lastChild, 2], [() => beat("r2").firstChild, 1]]) {
    open(t, ["One " + span("prop", "glow") + " two", "Next"]);
    edit("r1");
    write("cup");
    document.getSelection().collapse(node(), offset);
    changed();
    await settled();
    assert.equal(openTag(), null);
    assert.equal(audio("r1"), "One {prop:cup|cup} two");
    caret("r1", 7, "after leaving the tag");
    writerControls().closeWriter();
  }
});

testOnBothEditors("clicking other words, the Writer's title or another tag ends the edit", async t => {
  for (const place of [() => beat("r2"), () => document.getElementById("writer-title"), () => beat("r1").querySelectorAll(".tag-anchor")[1]]) {
    open(t, [`One ${span("prop", "glow")} and ${span("gear", "boom")}`, "Next"]);
    edit("r1");
    write("cup");
    const target = place(), other = target.matches(".tag-anchor");
    if (other) press(target);
    else target.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1 }));
    await settled();
    assert.equal(openTag(), null);
    assert.equal(audio("r1"), "One {prop:cup|cup} and {gear:boom|boom}");
    assert.equal(button().hidden, !other);
    if (other) {
      button().click();
      assert.equal(openTag().textContent, "boom");
    }
    writerControls().closeWriter();
  }
});

testOnBothEditors("closing the Writer stores an open edit", async t => {
  open(t, ["One " + span("prop", "glow") + " two"]);
  edit("r1");
  write("cup");
  writerControls().closeWriter();
  await settled();
  assert.equal(audio("r1"), "One {prop:cup|cup} two");
});

testOnBothEditors("letters, Backspace and Delete stay inside the tag", async t => {
  open(t, ["One " + span("prop", "glow") + " two"]);
  edit("r1");
  const send = (inputType, from, to) => {
    const range = document.createRange();
    range.setStart(...from);
    range.setEnd(...to);
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType });
    Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
    host().dispatchEvent(event);
    return event.defaultPrevented;
  };
  const inside = openTag().firstChild;
  assert.equal(send("deleteContentBackward", [beat("r1").firstChild, 3], [inside, 0]), true, "Backspace at the start");
  assert.equal(send("deleteContentForward", [inside, 4], [beat("r1").lastChild, 1]), true, "Delete at the end");
  assert.equal(send("deleteContentBackward", [inside, 3], [inside, 4]), false, "a letter of the tag");
  assert.equal(send("insertText", [inside, 4], [inside, 4]), false, "a letter in the tag");
  assert.equal(audio("r1"), "One {prop:glow|glow} two");
});

testOnBothEditors("an emptied tag is removed, or keeps the item when a new name is typed", async t => {
  for (const name of ["", "mug"]) {
    open(t, ["One " + span("prop", "glow") + " two"]);
    edit("r1");
    openTag().textContent = "";
    openTag().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    assert.equal(openTag().textContent, "\u200b");
    if (name) write("\u200b" + name);
    key("Enter");
    await settled();
    assert.equal(audio("r1"), name ? "One {prop:mug|mug} two" : "One  two");
    caret("r1", 4 + name.length, "after the edit");
    clean();
    writerControls().closeWriter();
  }
});

testOnBothEditors("undo and redo step over a finished edit, and Ctrl+Z in an open one ends it first", async t => {
  open(t, ["One " + span("prop", "glow") + " two"]);
  edit("r1");
  write("cup");
  key("z", { ctrlKey: true });
  await settled();
  assert.equal(openTag(), null);
  assert.equal(audio("r1"), "One {prop:glow|glow} two");
  assert.equal(words("r1"), "One glow two");
  key("y", { ctrlKey: true });
  await settled();
  assert.equal(audio("r1"), "One {prop:cup|cup} two");
  assert.equal(words("r1"), "One cup two");
  clean();
});

testOnBothEditors("Alt+Down ends the edit and moves the beat", async t => {
  open(t, ["One " + span("prop", "glow") + " two", "Next"]);
  edit("r1");
  write("cup");
  key("ArrowDown", { altKey: true });
  await settled();
  assert.equal(openTag(), null);
  assert.deepEqual(currentDocument().rows.map(row => row.id), ["r2", "r1"]);
  assert.equal(audio("r1"), "One {prop:cup|cup} two");
  clean();
});

testOnBothEditors("Ctrl+B styles words of the tag, and cut, copy and paste keep to the tag", async t => {
  open(t, ["One " + span("prop", "glow lamp") + " two"]);
  edit("r1");
  setCellSelection(openTag(), 0, 4);
  assert.equal(key("b", { ctrlKey: true }), true);
  assert.equal(openTag().innerHTML, "<strong>glow</strong> lamp");
  const clip = (type, given = {}) => {
    const data = new Map(Object.entries(given)), event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: kind => data.get(kind) ?? "", setData: (kind, value) => data.set(kind, value), types: [...data.keys()], files: [], items: [] } });
    host().dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    return data.get("text/plain");
  };
  setCellSelection(openTag(), 4, 9);
  assert.equal(clip("copy"), " lamp");
  assert.equal(openTag().textContent, "glow lamp");
  assert.equal(clip("cut"), " lamp");
  assert.equal(openTag().textContent, "glow");
  clip("paste", { "text/plain": "ing", "text/html": `ing${span("gear", "boom")}` });
  assert.equal(openTag().textContent, "glowingboom");
  assert.equal(openTag().querySelector(".tag-anchor"), null, "a pasted tag does not go inside the open one");
  key("Enter");
  await settled();
  assert.equal(words("r1"), "One glowingboom two");
  assert.equal(currentDocument().productionTags.map(tag => tag.name).join(), "glowingboom");
  clean();
});

testOnBothEditors("a tag at the start or end of a beat, beside another tag, across a style or a line break is edited in place", async t => {
  for (const [html, index, stored, at] of [
    [span("prop", "glow"), 0, "{prop:cup|cup}", 3],
    [span("prop", "glow") + " two", 0, "{prop:cup|cup} two", 3],
    ["One " + span("prop", "glow"), 0, "One {prop:cup|cup}", 7],
    [span("prop", "glow") + span("gear", "boom"), 0, "{prop:cup|cup}{gear:boom|boom}", 3],
    [span("prop", "glow") + span("gear", "boom"), 1, "{prop:glow|glow}{gear:cup|cup}", 7],
    [`One <strong>big</strong><br>${span("prop", "glow")}<br>two`, 0, "One <strong>big</strong><br>{prop:cup|cup}<br>two", 11],
    ["One " + span("vfx", "glow", "<strong>gl</strong>ow") + " two", 0, "One {vfx:glow|cup} two", 7],
    ["One " + span("vfx", "glow", "gl<br>ow") + " two", 0, "One {vfx:glow|cup} two", 7]
  ]) {
    open(t, ["Before", html, "After"]);
    edit("r2", index);
    write("cup");
    key("Enter");
    await settled();
    assert.equal(audio("r2"), stored);
    caret("r2", at, stored);
    assert.equal(audio("r1") + audio("r3"), "BeforeAfter");
    clean();
    writerControls().closeWriter();
  }
});

testOnBothEditors("a rename follows the item into other beats and the Visual column", async t => {
  open(t, [{ audioText: "One " + span("prop", "glow"), visualText: "See " + span("prop", "glow") }, "The " + span("prop", "glow") + " again"]);
  edit("r2");
  write("cup");
  key("Enter");
  await settled();
  assert.equal(audio("r1"), "One {prop:cup|cup}");
  assert.equal(short(currentDocument().rows[0].visualText), "See {prop:cup|cup}");
  assert.equal(audio("r2"), "The {prop:cup|cup} again");
  assert.equal(words("r1"), "One cup");
  assert.match(toasts(), /Renamed to cup and updated 3 mentions/);
  caret("r2", 7, "after the rename");
});

testOnBothEditors("a name another item has is refused, and the tag keeps its words", async t => {
  open(t, [`One ${span("prop", "glow")} and ${span("prop", "cup")}`]);
  edit("r1");
  write("cup");
  key("Enter");
  await settled();
  assert.equal(audio("r1"), "One {prop:glow|glow} and {prop:cup|cup}");
  assert.equal(words("r1"), "One glow and cup");
  assert.match(toasts(), /Not renamed: cup is already a tag in this category/);
  clean();
});

testOnBothEditors("the beat after another keeps its word break while and after a tag at its start is edited", async t => {
  open(t, ["One", span("vfx", "glow") + " two"]);
  const lead = beat("r2").firstChild.data;
  edit("r2");
  write("cup");
  assert.equal(beat("r2").firstChild.data, lead);
  key("Enter");
  await settled();
  assert.equal(beat("r2").firstChild.data, lead);
  assert.equal(audio("r2"), "{vfx:glow|cup} two");
  clean();
});

test("a co-writer's new, removed or moved beat leaves the open edit and its caret alone", async t => {
  await openShared(t, ["First", "One " + span("prop", "glow") + " two", "Last"]);
  edit("r2");
  write("cup", 2);
  for (const change of [() => peer().split("r1", 2), () => peer().type("r3", 0, "At "), () => peer().removeBeat("r1"), () => peer().moveBeat("r3", null)]) {
    change();
    await settled();
    assert.equal(openTag()?.textContent, "cup");
    assert.deepEqual(cellSelection(openTag()), { from: 2, to: 2 });
    assert.equal(document.activeElement, host());
  }
  key("Enter");
  await settled();
  assert.equal(audio("r2"), "One {prop:cup|cup} two");
  assert.deepEqual(shared().rows.map(row => row.id), currentDocument().rows.map(row => row.id));
  assert.equal(short(shared().rows.find(row => row.id === "r2").audioText), "One {prop:cup|cup} two");
  clean();
});

test("when a co-writer changes the tag's words, the caret stays after the tag, so the next letters land there", async t => {
  await openShared(t, ["First", "One " + span("prop", "glow") + " two"]);
  edit("r2");
  write("cup");
  assert.equal(peer().delete("r2", 4, 5).kind, "written");
  await settled();
  assert.equal(openTag(), null);
  assert.match(toasts(), /Tag edit wasn't applied/);
  caret("r2", 7, "after the notice");
  clean();
});

for (const [what, change] of [
  ["deletes the beat", () => peer().removeBeat("r2")],
  ["joins the beat to the one before", () => peer().join("r2", "r1")],
  ["renames the item", () => peer().registry({ kind: "set", collection: "tags", ids: [currentDocument().productionTags[0].id], fields: { name: "lamp" } })]
]) {
  test(`when a co-writer ${what}, Edit tag in the Writer ends with the notice and typing goes on`, async t => {
    await openShared(t, ["First", "One " + span("prop", "glow") + " two", "Last"]);
    edit("r2");
    write("cup");
    assert.equal(change().kind, "written");
    await settled();
    assert.equal(openTag(), null);
    assert.equal(button().hidden, true);
    assert.match(toasts(), /Tag edit wasn't applied because the text changed\./);
    assert.doesNotMatch(host().textContent, /cup/);
    assert.equal(document.activeElement, host());
    clean();
    select(["r1", 5]);
    const range = document.getSelection().getRangeAt(0).cloneRange();
    const typed = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "!" });
    Object.defineProperty(typed, "getTargetRanges", { value: () => [range] });
    host().dispatchEvent(typed);
    await settled();
    assert.match(audio("r1"), /^First!/);
    assert.deepEqual(shared().rows.map(row => row.audioText), currentDocument().rows.map(row => row.audioText));
  });
}
