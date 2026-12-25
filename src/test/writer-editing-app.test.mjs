import { bootApp, closeApp } from "./_app-boot.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { currentDocument, projectedSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled, soloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { testOnBothEditors } from "./_m4-solo.mjs";
import { activeBackend, forceLeaveSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { documentTransitions } from "../bootstrap/wiring/transition-owners.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { select } from "./_shared-writer.mjs";
import { render } from "../features/rows/render.ts";

window.Range.prototype.getClientRects = () => [{ left: 0, right: 4, top: 0, bottom: 10, width: 4, height: 10 }];
window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 4, top: 0, bottom: 10, width: 4, height: 10 });
await bootApp(undefined, { onboarded: true });
after(() => { setSoloFormat4Enabled(null); closeApp(); });

const MODES = ["solo", "shared"];
const point = (rowId, offset) => ({ kind: "beat", rowId, offset });
const box = () => document.querySelector(".wr-flow-visual-box");
const boxText = () => document.querySelector(".wr-flow-visual-text");
const texts = () => currentDocument().rows.map(row => row.audioText);
const flow = () => writerControls().writerFlowControl();
const settle = async () => {
  assert.equal(activeBackend()?.flushForCapture() ?? null, null);
  for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));
};

function both(title, run) {
  for (const mode of MODES) test(mode + ": " + title, t => run(t, mode));
}

async function open(t, mode, rows, comments = []) {
  setSoloFormat4Enabled(true);
  documentTransitions().open({ reason: "writer-editing",
    from: { raw: { schema: 5, title: "Writer editing", paragraphsDecided: true, rows, comments } } });
  render();
  if (mode === "shared") assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  assert.equal(sharedSession(), mode === "shared");
  assert.equal(projectedSession(), true);
  const warnings = t.mock.method(notices, "show", () => {});
  t.after(() => {
    writerControls().closeWriter();
    if (sharedSession()) {
      const { app, peer } = window.__sharedTest.read();
      window.__sharedTest.leave(); forceLeaveSharedSession();
      assert.deepEqual(app, peer);
    }
    setSoloFormat4Enabled(null);
  });
  writerControls().openWriter();
  return () => warnings.mock.calls.filter(call => call.arguments[1] !== "ok").map(call => call.arguments[0]);
}

function clipboard(type, store) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    get types() { return [...store.keys()]; }, files: [],
    getData: name => store.get(name) ?? "", setData: (name, value) => store.set(name, value)
  } });
  document.activeElement.dispatchEvent(event);
}

function press(key, init = {}) {
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  document.activeElement.dispatchEvent(event);
  return event;
}

function input(inputType, data = null) {
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  node.dispatchEvent(event);
  return event;
}

async function type(words) {
  for (const data of words) assert.equal(input("insertText", data).defaultPrevented, true, "the editor takes the letter");
  await settle();
}

const layout = () => currentDocument().rows.map(row => [row.audioText, !!row.paragraphStart]);
const scenes = () => currentDocument().sections.map(scene => [scene.name,
  currentDocument().rows.findIndex(row => row.id === scene.firstSceneId)]);

async function enterAtStartOf(rowId) {
  select(point(rowId, 0));
  assert.equal(input("insertParagraph").defaultPrevented, true, "the editor takes Enter");
  await settle();
}

async function pushDownParagraphAndScene(t, format4, shared) {
  setSoloFormat4Enabled(format4);
  documentTransitions().open({ reason: "writer-editing", from: { raw: { schema: 5, title: "Pushed down", paragraphsDecided: true,
    rows: [{ id: "r1", audioText: "One" }, { id: "r2", audioText: "Two", paragraphStart: true }, { id: "r3", audioText: "Three" }],
    sections: [{ id: "s1", name: "Park", firstSceneId: "r3" }] } } });
  render();
  if (shared) assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  assert.equal(sharedSession(), shared);
  writerControls().openWriter();
  t.after(() => {
    writerControls().closeWriter();
    if (sharedSession()) { window.__sharedTest.leave(); forceLeaveSharedSession(); }
  });
  await enterAtStartOf("r2");
  assert.deepEqual(layout(), [["One", false], ["", true], ["Two", false], ["Three", false]]);
  assert.deepEqual(scenes(), [["Park", 3]]);
  await enterAtStartOf("r3");
  assert.deepEqual(layout(), [["One", false], ["", true], ["Two", false], ["", false], ["Three", false]]);
  assert.deepEqual(scenes(), [["Park", 3]]);
}

const PUSHED_DOWN = "Enter at the start of a paragraph or scene adds an empty beat above, and the words stay in their paragraph";
testOnBothEditors(PUSHED_DOWN, t => pushDownParagraphAndScene(t, soloFormat4Enabled(), false));
test("shared: " + PUSHED_DOWN, t => { t.after(() => setSoloFormat4Enabled(null)); return pushDownParagraphAndScene(t, true, true); });

both("typing after pasting whole beats keeps the pasted beats", async (t, mode) => {
  await open(t, mode, [{ id: "r1", audioText: "One" }, { id: "r2", audioText: "Two" }, { id: "r3", audioText: "Three" }]);
  const held = new Map();
  select(point("r1", 0), point("r2", 3));
  clipboard("cut", held);
  await settle();
  assert.deepEqual(texts(), ["Three"]);
  select(point("r3", 5));
  clipboard("paste", held);
  await settle();
  await type("Z");
  assert.deepEqual(texts(), ["Three", "One", "TwoZ"]);
});

const commented = [
  { id: "r1", audioText: "One" },
  { id: "r2", audioText: 'Two <span class="cmt-anchor" data-cmt="c1">words</span>' },
  { id: "r3", audioText: "Three" }
];
const thread = { id: "c1", rowId: "r2", field: "audioText", anchorId: "c1", quotedText: "words", kind: "anchor", body: "note",
  author: "Ann", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", resolved: false,
  replies: [{ id: "rp1", author: "Ann", body: "reply", createdAt: "2026-01-02T00:00:00.000Z" }] };

both("a cut beat with a comment can be pasted back with its thread, twice", async (t, mode) => {
  await open(t, mode, commented, [thread]);
  const show = notices.show;
  const held = new Map();
  select(point("r2", 0), point("r3", 0));
  clipboard("cut", held);
  await settle();
  assert.equal(currentDocument().comments.length, 0);
  select(point(currentDocument().rows.at(-1).id, 5));
  clipboard("paste", held);
  await settle();
  assert.deepEqual(show.mock.calls.filter(call => call.arguments[1] === "warn").map(call => call.arguments[0]), []);
  assert.deepEqual(currentDocument().comments.map(c => [c.id, c.body, c.replies.map(r => r.body)]), [["c1", "note", ["reply"]]]);
  const landed = currentDocument().rows.find(row => row.audioText.includes("cmt-anchor"));
  assert.equal(currentDocument().comments[0].rowId, landed.id);
  select(point("r1", 0));
  clipboard("paste", held);
  await settle();
  assert.deepEqual(show.mock.calls.filter(call => call.arguments[1] === "warn").map(call => call.arguments[0]), []);
  assert.equal(currentDocument().comments.length, 2);
  assert.equal(new Set(currentDocument().comments.map(c => c.id)).size, 2);
});

for (const [held, stored] of [["one line break", "<br>"], ["two line breaks", "<br><br>"]]) {
  both("Backspace in a blank beat that holds " + held + " removes that beat", async (t, mode) => {
    await open(t, mode, [{ id: "r1", audioText: "Hello there" }, { id: "r2", audioText: stored }]);
    assert.equal(currentDocument().rows[1].audioText, stored);
    select(point("r2", 0));
    press("Backspace");
    await settle();
    assert.deepEqual(texts(), ["Hello there"]);
  });
}

both("Esc in the comment box closes only the comment box", async (t, mode) => {
  await open(t, mode, [{ id: "r1", audioText: "One two" }]);
  select(point("r1", 0), point("r1", 3));
  document.querySelector('.writer-bar .wr-fmt[data-cmd="comment"]').click();
  await settle();
  const modal = document.getElementById("comment-modal");
  assert.equal(modal.hidden, false, "the comment box opened");
  press("Escape");
  assert.equal(modal.hidden, true);
  assert.equal(document.getElementById("writer").hidden, false, "the Writer stays open");
});

async function openVisualWord(t, mode, extra = {}) {
  const warnings = await open(t, mode, [{ id: "r1", audioText: "Hello there", visualText: "Red mug", ...extra }]);
  select(point("r1", 8));
  flow().openVisual("r1");
  assert.equal(box().hidden, false);
  boxText().focus();
  setCellSelection(boxText(), 4, 7);
  document.dispatchEvent(new window.Event("selectionchange"));
  return warnings;
}

function barClick(command) {
  const button = document.querySelector('.writer-bar .wr-fmt[data-cmd="' + command + '"]');
  assert.ok(button, "the bar has " + command);
  button.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  button.click();
}

for (const [command, stored] of [["bold", "Red <strong>mug</strong>"], ["highlight", /Red <mark[^>]*>mug<\/mark>/],
  ["strikeThrough", "Red <s>mug</s>"], ["italic", "Red <em>mug</em>"], ["underline", "Red <u>mug</u>"], ["direction", "Red mug"]]) {
  both("the format bar's " + command + " acts on the words selected in the Visual box", async (t, mode) => {
    const warnings = await openVisualWord(t, mode);
    barClick(command);
    await settle();
    assert.deepEqual(warnings(), []);
    assert.equal(box().hidden, false, "the box stays open");
    assert.equal(document.activeElement, boxText());
    if (typeof stored === "string") assert.equal(currentDocument().rows[0].visualText, stored);
    else assert.match(currentDocument().rows[0].visualText, stored);
    assert.equal(currentDocument().rows[0].audioText, "Hello there");
  });
}

both("the format bar's Tag labels the words selected in the Visual box, not the narration", async (t, mode) => {
  const warnings = await openVisualWord(t, mode);
  barClick("tag");
  await settle();
  assert.deepEqual(warnings(), []);
  assert.equal(box().hidden, false, "the box stays open");
  const field = document.querySelector(".tag-field");
  assert.ok(field, "the tag field opened");
  assert.match(field.textContent + (field.querySelector("input")?.value ?? ""), /mug/);
});

both("the format bar's Comment anchors to the words selected in the Visual box", async (t, mode) => {
  const warnings = await openVisualWord(t, mode);
  barClick("comment");
  await settle();
  assert.deepEqual(warnings(), []);
  assert.equal(document.getElementById("comment-modal").hidden, false, "the comment box opened");
  const body = document.getElementById("comment-body-editable");
  const name = document.getElementById("comment-name");
  if (name && !name.readOnly) name.value = "Ann";
  body.textContent = "note";
  body.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
  document.getElementById("comment-post").click();
  await settle();
  assert.deepEqual(currentDocument().comments.map(c => [c.field, c.quotedText]), [["visualText", "mug"]]);
  assert.match(currentDocument().rows[0].visualText, /Red <span class="cmt-anchor"[^>]*>mug<\/span>/);
  assert.equal(currentDocument().rows[0].audioText, "Hello there");
});

both("the format bar's Link links the words selected in the Visual box", async (t, mode) => {
  const warnings = await openVisualWord(t, mode);
  barClick("link");
  await settle();
  const field = document.querySelector(".writer-bar .link-popover input");
  assert.ok(field, "the link box opened");
  field.focus();
  field.value = "https://example.com/";
  document.querySelector('.writer-bar [data-action="link-confirm"]').click();
  await settle();
  assert.deepEqual(warnings(), []);
  assert.match(currentDocument().rows[0].visualText, /Red <a [^>]*href="https:\/\/example.com\/"[^>]*>mug<\/a>/);
  assert.equal(currentDocument().rows[0].audioText, "Hello there");
});
