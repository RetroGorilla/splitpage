import "./_legacy-solo.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { menuItem } from "./_row-menu.mjs";
import { adoptReplacement, liveSession, onSessionChange, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { focusMemory } from "../bootstrap/wiring/editor-owners.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { domToPos, posToDom, readSelection } from "../features/common/cell-dom.ts";
import { convertJoinHead } from "../adapters/collab/native/convert-joins.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { NativeScriptReader } from "../adapters/collab/native/reader.ts";
import { bytesForSync } from "../adapters/storage/02c-blobs.ts";
import { scriptCellOf, sanitizeHtml } from "../bootstrap/richtext.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { enterSharedSession, forceLeaveSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { bindNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";
import { Doc, encodeStateAsUpdate } from "yjs";
import { breakUndoGroup } from "../bootstrap/wiring/undo.ts";
import { mountNativeSharedInput } from "../bootstrap/wiring/native-shared-input.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { documentReader } from "../bootstrap/wiring/ports/document.ts";
import { selectBeats } from "../features/clipboard/beat-select.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const renderNotice = notices.show;
const STALE = ["The editor lost your place. Click where you want to edit and try again.", "warn"];
const PENDING = ["An edit is still in progress. Finish it before trying again.", "warn"];
const UNAVAILABLE = ["This is not available in a shared session yet.", "warn"];
const cell = (id = "r1") => document.querySelector('#rows .cell-editable[data-id="' + id + '"][data-field="audioText"]');
const beat = (id = "r1") => document.querySelector('#writer-doc .wr-beat[data-id="' + id + '"]');
const root = () => document.getElementById("writer-doc");
const app = (index = 0) => hook.read().app.rows[index].audioText;
const peer = (index = 0) => hook.read().peer.rows[index].audioText;
const flushed = () => delay(55);

function cleanSession() {
  if (!sharedSession() || hook.leave().ok) return;
  forceLeaveSharedSession();
  const allowed = () => ({ allowed: true });
  adoptReplacement(migrateRows({ title: "Standby", rows: [] }), createSessionCapabilities("standalone", { edit: allowed, comment: allowed }));
}

function beforeInput(target, inputType, data, extra = {}) {
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data, ...extra });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function deleteIn(target, host, from, to, direction = "Backward") {
  const start = posToDom(host, from), end = posToDom(host, to), range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContent" + direction });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function compose(target, type, data) {
  const event = new window.CompositionEvent("composition" + type, { bubbles: true, cancelable: true, data });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function press(target, key, extra = {}) {
  const event = new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ctrlKey: true, ...extra });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function typeKeys(target, keys) {
  for (const key of keys) assert.equal(beforeInput(target, "insertText", key), true, "key " + JSON.stringify(key));
}

function pastePlain(target, text) {
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { types: ["text/plain"], getData: type => type === "text/plain" ? text : "" } });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

function nativeBytes(doc, command) {
  const native = openNativeSession({ kind: "document", document: doc, conversion: {
    cells: scriptCellOf, creation: doc.docId, at: "2026-11-20", by: "Writer"
  } }, { actor: "Writer", sanitize: sanitizeHtml });
  try {
    command?.(native);
    return native.encodeState();
  } finally { native.close(); }
}

async function enter(t, rows = [{ id: "r1", audioText: "Hello", visualText: "Look" }], command, sections, upgraded = false, { legacy = false } = {}) {
  const doc = migrateRows({ schema: 2, title: "Native script", rows, sections });
  adoptReplacement(doc);
  const show = t.mock.method(notices, "show", () => {});
  const bytes = command || upgraded || legacy ? nativeBytes(doc, command) : null;
  assert.deepEqual(await (bytes ? hook.enterFrom(upgraded ? convertJoinHead(bytes).state : bytes) : hook.enter()), { ok: true });
  t.after(cleanSession);
  return show;
}

const joined = native => assert.equal(native.commands.joinRow("r2", "r1", " ").kind, "written");

function writer(t) {
  const control = writerControls();
  control.openWriter();
  t.after(control.closeWriter);
  root().focus();
  const flow = control.writerFlowControl();
  return {
    flow,
    caret: (id, from, to = from) => {
      flow.place({ anchor: { kind: "beat", rowId: id, offset: from }, head: { kind: "beat", rowId: id, offset: to } });
      document.dispatchEvent(new window.Event("selectionchange"));
    },
    at: () => {
      const range = flow.selection();
      return range && [range.anchor.rowId, range.anchor.offset, range.head.offset];
    }
  };
}

const markdownEnter = () => press(root(), "Enter", { ctrlKey: false });

function assignWriterVisual(text) {
  document.getElementById("wr-visual").click();
  const target = document.querySelector(".wr-flow-visual-text");
  assert.equal(document.activeElement, target);
  target.textContent = text;
  target.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  document.querySelector(".wr-flow-visual-close").click();
}

async function nestedVisuals(t, shared, words) {
  const rows = words.map((audioText, i) => ({ id: "r" + (i + 1), audioText }));
  if (shared) await enter(t, rows, undefined, undefined, true);
  else adoptReplacement(migrateRows({ schema: 2, title: "Split", rows }));
  const view = writer(t);
  const select = (index, from, to = from) => {
    root().focus();
    view.caret(hook.read().app.rows[index].id, from, to);
  };
  const join = async index => {
    select(index, 0);
    assert.equal(press(root(), "Backspace", { ctrlKey: false, altKey: true }), true);
    await flushed();
  };
  const check = expected => {
    const { app, peer } = hook.read();
    assert.deepEqual(app.rows.map(row => [row.audioText, row.visualText || ""]), expected);
    if (shared) assert.deepEqual(app, peer);
  };
  return { view, select, join, check };
}

for (const shared of [false, true]) test("Writer: Enter inside nested rejoined Visuals preserves both spaces, shared=" + shared, async t => {
  const { view, select, join, check } = await nestedVisuals(t, shared, ["abc", "def"]);
  const first = async label => {
    select(0, 0, 1);
    assignWriterVisual(label);
    await flushed();
  };
  await first("First");
  select(0, 0);
  assert.equal(press(root(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
  await flushed();
  await first("Desk");
  await join(2);
  await join(1);
  await first("Top");
  await join(1);
  const visual = "Top<br>Desk<br>First", before = [["b  c a", visual], ["def", ""]];
  check(before);
  const id = hook.read().app.rows[0].id;
  select(0, 1);
  markdownEnter();
  await flushed();
  const after = [["b", visual], ["  c a", ""], ["def", ""]];
  check(after);
  const tail = hook.read().app.rows[1].id;
  assert.deepEqual(view.at(), [tail, 0, 0]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  check(before);
  assert.deepEqual(view.at(), [id, 1, 1]);
  assert.equal(press(root(), "y"), true);
  await flushed();
  check(after);
  assert.deepEqual(view.at(), [tail, 0, 0]);
});

for (const shared of [false, true]) test("Writer: rejoin after nested Visuals keeps the following split rows intact, shared=" + shared, async t => {
  const { view, select, join, check } = await nestedVisuals(t, shared, ["abc", "def", "ghi"]);
  await join(1);
  await join(1);
  check([["abc def ghi", ""]]);
  select(0, 5);
  markdownEnter();
  await flushed();
  select(1, 1);
  markdownEnter();
  await flushed();
  select(0, 0, 2);
  assignWriterVisual("Left");
  await flushed();
  select(0, 0, 1);
  assignWriterVisual("Right");
  await flushed();
  const tail = [["e", ""], ["f ghi", ""]];
  const before = [["a", "Right"], ["b", "Left"], ["c d", ""], ...tail];
  const after = [["a", "Right"], ["b c d", "Left"], ...tail];
  check(before);
  const id = hook.read().app.rows[1].id;
  await join(2);
  check(after);
  assert.deepEqual(view.at(), [id, 2, 2]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  check(before);
  assert.equal(press(root(), "y"), true);
  await flushed();
  check(after);
  assert.deepEqual(view.at(), [id, 2, 2]);
});

for (const shared of [false, true]) for (const from of [0, 1]) test(`Writer: a nested Visual from ${from} stays above its rejoined owner, shared=${shared}`, async t => {
  const { view, select, join, check } = await nestedVisuals(t, shared, ["def", "abc"]);
  select(0, 0, 2);
  assignWriterVisual("Desk");
  await join(2);
  select(1, 2, 4);
  assignWriterVisual("Lamp");
  await join(1);
  const tail = [["ab", "Lamp"], ["c", ""]];
  check([["de f ", "Desk"], ...tail]);
  select(0, 0, 4);
  assignWriterVisual("First");
  await flushed();
  const before = [["de f", "First"], [" ", "Desk"], ...tail];
  const upper = from === 0 ? [["de", "Next"], [" f", "First"]] : [["d", "First"], ["e", "Next"], [" f", ""]];
  const after = [...upper, [" ", "Desk"], ...tail];
  check(before);
  const id = hook.read().app.rows[0].id;
  select(0, 2, from);
  assignWriterVisual("Next");
  await flushed();
  check(after);
  root().focus();
  assert.equal(press(root(), "z"), true);
  await flushed();
  check(before);
  assert.deepEqual(view.at(), [id, 2, from]);
  assert.equal(press(root(), "y"), true);
  await flushed();
  check(after);
});

for (const shared of [false, true]) test("Writer: rejoining two nested Visuals keeps both spaces and the following row, shared=" + shared, async t => {
  const { view, select, join, check } = await nestedVisuals(t, shared, ["abc", "def", "ghi"]);
  await join(2);
  await join(1);
  select(0, 1);
  markdownEnter();
  await flushed();
  select(1, 0, 2);
  assignWriterVisual("Desk");
  await join(2);
  select(1, 4);
  markdownEnter();
  await flushed();
  select(1, 0, 1);
  assignWriterVisual("Lamp");
  await flushed();
  const before = [["a", ""], ["b", "Lamp"], ["c  ", "Desk"], ["def ghi", ""]];
  const after = [["a", ""], ["b c  ", "Lamp<br>Desk"], ["def ghi", ""]];
  check(before);
  const id = hook.read().app.rows[1].id;
  await join(2);
  check(after);
  assert.deepEqual(view.at(), [id, 2, 2]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  check(before);
  assert.equal(press(root(), "y"), true);
  await flushed();
  check(after);
  assert.deepEqual(view.at(), [id, 2, 2]);
});

for (const shared of [false, true]) test("Writer: joining the second Visual back leaves the first above it, shared=" + shared, async t => {
  const { view, select, join, check } = await nestedVisuals(t, shared, ["abc", "def", "ghi"]);
  await join(2);
  await join(1);
  select(0, 4, 5);
  assignWriterVisual("Desk");
  await join(1);
  check([["abc d", "Desk"], ["ef ghi", ""]]);
  select(0, 0, 3);
  assignWriterVisual("Lamp");
  await flushed();
  select(1, 0, 1);
  assignWriterVisual("Next");
  await flushed();
  const before = [["abc", "Lamp"], [" ", "Next"], ["d", "Desk"], ["ef ghi", ""]];
  const after = [["abc", "Lamp"], [" d", "Next<br>Desk"], ["ef ghi", ""]];
  check(before);
  const id = hook.read().app.rows[1].id;
  await join(2);
  check(after);
  assert.deepEqual(view.at(), [id, 1, 1]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  check(before);
  assert.equal(press(root(), "y"), true);
  await flushed();
  check(after);
  assert.deepEqual(view.at(), [id, 1, 1]);
});

for (const shared of [false, true]) test("Writer: assigning across a split and rejoin keeps both separators selected, shared=" + shared, async t => {
  const { view, select, join, check } = await nestedVisuals(t, shared, ["abc", "def", "ghi"]);
  await join(2);
  select(1, 1);
  markdownEnter();
  await flushed();
  await join(2);
  await join(1);
  select(0, 1, 2);
  assignWriterVisual("First");
  await flushed();
  const before = [["a", ""], ["b", "First"], ["c d ef ghi", ""]];
  const after = [["a", ""], ["b", "First"], ["c", ""], [" d ", "Next"], ["ef ghi", ""]];
  check(before);
  const original = hook.read().app.rows[2].id;
  select(2, 4, 1);
  assignWriterVisual("Next");
  await flushed();
  check(after);
  const assigned = hook.read().app.rows[3].id;
  root().focus();
  assert.deepEqual(view.at(), [assigned, 0, 3]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  check(before);
  assert.deepEqual(view.at(), [original, 4, 1]);
  assert.equal(press(root(), "y"), true);
  await flushed();
  check(after);
  assert.deepEqual(view.at(), [assigned, 0, 3]);
});

async function rejoinedWriter(t) {
  const show = await enter(t, [{ id: "r1", audioText: "abc", visualText: "VA" }, { id: "r2", audioText: "def", visualText: "VB" }],
    native => assert.equal(native.commands.joinRow("r2", "r1", " / ").kind, "written"), undefined, true);
  const view = writer(t);
  view.caret("r1", 0, 7);
  assignWriterVisual("Desk");
  const id = hook.read().app.rows[0].id;
  root().focus();
  view.caret("r1", 0);
  assert.equal(press(root(), "Backspace", { ctrlKey: false, altKey: true }), true);
  const rows = () => hook.read().app.rows.map(row => [row.audioText, row.visualText || ""]);
  const visuals = "Desk<br>VA<br>VB";
  assert.deepEqual(rows(), [["abc / d ef", visuals]]);
  view.caret(id, 7, 8);
  assert.equal(pastePlain(root(), "here"), true);
  const before = [["abc / dhereef", visuals]];
  assert.deepEqual(rows(), before);
  return { view, id, rows, before, visuals, show };
}

test("Writer: multiline paste across a rejoin restores the backwards selection in one Undo", async t => {
  const { view, id, rows, before, visuals } = await rejoinedWriter(t);
  view.caret(id, 9, 1);
  assert.equal(pastePlain(root(), "one\r\n\r\ntwo"), true);
  const last = hook.read().app.rows.at(-1).id;
  const after = [["aone", visuals], ["tworeef", ""]];
  async function check(expected, selection) {
    await Promise.resolve();
    assert.deepEqual(rows(), expected);
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.deepEqual(view.at(), selection);
  }
  await check(after, [last, 3, 3]);
  assert.equal(press(root(), "z"), true);
  await check(before, [id, 9, 1]);
  assert.equal(press(root(), "y"), true);
  await check(after, [last, 3, 3]);
});

for (const [from, to] of [[0, 1], [9, 1], [9, 13]]) {
  test("Writer: assigning another Visual after a rejoin restores the directed selection " + from + " to " + to, async t => {
    const { view, id, rows, before, visuals } = await rejoinedWriter(t);
    view.caret(id, from, to);
    assignWriterVisual("Again");
    const created = hook.read().app.rows.find(row => row.visualText === "Again").id;
    const after = from === 0 ? [["a", "Again"], ["bc / dhereef", visuals]] :
      to === 1 ? [["a", visuals], ["bc / dhe", "Again"], ["reef", ""]] : [["abc / dhe", visuals], ["reef", "Again"]];
    async function check(expected, selection) {
      await Promise.resolve();
      assert.deepEqual(rows(), expected);
      assert.deepEqual(hook.read().peer, hook.read().app);
      assert.deepEqual(view.at(), selection);
    }
    await check(after, [created, 0, Math.abs(to - from)]);
    root().focus();
    assert.equal(press(root(), "z"), true);
    await check(before, [id, from, to]);
    assert.equal(press(root(), "y"), true);
    await check(after, [created, 0, Math.abs(to - from)]);
  });
}

for (const [from, to, expected] of [
  [0, 3, [["ab ", "Desk"], ["/ cd", ""]]],
  [0, 6, [["ab / c", "Desk"], ["d", ""]]],
  [6, 1, [["a", ""], ["b / c", "Desk"], ["d", ""]]]
]) test("Writer assigns a Visual on upgraded joined words " + from + " to " + to, async t => {
  const doc = migrateRows({ schema: 2, title: "Joined", rows: [{ id: "r1", audioText: "ab" }, { id: "r2", audioText: "cd" }] });
  adoptReplacement(doc);
  const source = nativeBytes(doc, native => assert.equal(native.commands.joinRow("r2", "r1", " / ").kind, "written"));
  const show = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enterFrom(convertJoinHead(source).state), { ok: true });
  t.after(cleanSession);
  const view = writer(t);
  view.caret("r1", from, to);
  assignWriterVisual("Desk");
  async function check(words, selection) {
    await Promise.resolve();
    const { app, peer } = hook.read();
    assert.deepEqual(app, peer);
    assert.deepEqual(app.rows.map(row => [row.audioText, row.visualText || ""]), words);
    assert.deepEqual(view.at(), selection);
    assert.equal(show.mock.callCount(), 0);
  }
  const id = hook.read().app.rows.find(row => row.visualText === "Desk").id;
  await check(expected, [id, 0, Math.abs(to - from)]);
  root().focus();
  press(root(), "z");
  await check([["ab / cd", ""]], ["r1", from, to]);
  press(root(), "y");
  await check(expected, [id, 0, Math.abs(to - from)]);
});

function typeMarkdown(text) {
  for (const key of text) {
    const input = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: key });
    Object.defineProperty(input, "getTargetRanges", { value: () => [] });
    if (!root().dispatchEvent(input)) continue;
    const selection = document.getSelection(), range = selection.getRangeAt(0);
    const inserted = document.createTextNode(key);
    range.deleteContents();
    range.insertNode(inserted);
    selection.setBaseAndExtent(inserted, key.length, inserted, key.length);
    root().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: key }));
  }
}

function markdownSnapshot() {
  const { rows, sections } = hook.read().app;
  const selection = document.getSelection();
  const point = selection.focusNode?.parentElement?.closest(".wr-beat");
  assert.ok(point && document.activeElement === root());
  const { anchor, head } = readSelection(point, selection);
  const original = id => /^r[12]$/.test(id) ? id : "new";
  return {
    rows: rows.map(row => [original(row.id), row.audioText ?? "", row.visualText ?? "", row.paragraphStart === true]),
    headings: (sections ?? []).map(({ name, firstSceneId }) => [name, rows.findIndex(row => row.id === firstSceneId)]),
    caret: [rows.findIndex(row => row.id === point.dataset.id), { anchor, head }]
  };
}

test("Writer: a committed composition arms a Markdown heading in either mode", async t => {
  const rows = [{ id: "r1", audioText: "Intro", visualText: "Desk" }];
  for (const native of [false, true]) {
    if (native) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows) }));
    const view = writer(t);
    view.caret("r1", 0);
    compose(root(), "start", "");
    if (!native) {
      beat().firstChild.insertData(0, "# ");
      window.getSelection().collapse(beat().firstChild, 2);
      beat().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", data: "# ", isComposing: true }));
    }
    assert.equal(beat().classList.contains("is-pending-heading"), false);
    compose(root(), "end", "# ");
    assert.equal(beat().classList.contains("is-pending-heading"), true);
    view.caret("r1", 7);
    assert.equal(markdownEnter(), true);
    assert.deepEqual(markdownSnapshot(), {
      rows: [["r1", "", "Desk", false]], headings: [["Intro", 0]], caret: [0, { anchor: 0, head: 0 }]
    });
    if (native) {
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
    writerControls().closeWriter();
  }
});

test("Writer: Escape flushes typing and finalizes a pending Markdown heading in either mode", async t => {
  const rows = [{ id: "r1", audioText: "Intro", visualText: "Desk" }];
  for (const native of [false, true]) {
    if (native) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows) }));
    const view = writer(t);
    view.caret("r1", 0);
    typeMarkdown("# ");
    view.caret("r1", 7);
    typeMarkdown("!");
    press(root(), "Escape", { ctrlKey: false });
    assert.equal(writerControls().writerFlowControl(), null);
    assert.equal(hook.read().app.sections?.[0]?.name, "Intro!");
    assert.equal(app(), "");
    if (native) {
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
  }
});

test("Writer: a Markdown candidate waits for mouseup and is styled and rearmed after undo in either mode", async t => {
  const rows = [{ id: "r1", audioText: "Intro" }, { id: "r2", audioText: "Body", paragraphStart: true }];
  for (const native of [false, true]) {
    if (native) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows) }));
    const view = writer(t);
    view.caret("r1", 0);
    typeMarkdown("# ");
    assert.equal(beat().classList.contains("is-pending-heading"), true);
    beat().dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
    view.flow.place({ anchor: { kind: "beat", rowId: "r1", offset: 4 }, head: { kind: "beat", rowId: "r2", offset: 2 } });
    document.dispatchEvent(new window.Event("selectionchange"));
    assert.deepEqual(hook.read().app.sections ?? [], []);
    window.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true }));
    assert.equal(hook.read().app.sections?.[0]?.name, "Intro");
    assert.equal(press(root(), "z"), true);
    assert.equal(beat().classList.contains("is-pending-heading"), true);
    view.caret("r1", 7);
    view.caret("r2", 2);
    assert.equal(hook.read().app.sections?.[0]?.name, "Intro");
    assert.deepEqual(view.at(), ["r2", 2, 2]);
    if (native) {
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
    writerControls().closeWriter();
  }
});

for (const upgraded of [false, true]) for (const [glue, at, title, tail] of [
  [" ", 7, "Intro", " Body"],
  [" / ", 8, "Intro", "/ Body"],
  [" ", 10, "Intro Bo", "dy"],
  ["", 11, "IntroBody", ""]
]) test("Writer: a joined Markdown heading matches solo at " + at + (upgraded ? " after upgrade" : ""), async t => {
  const original = "Intro" + glue + "Body";
  const show = await enter(t, [{ id: "r1", audioText: "Intro" }, { id: "r2", audioText: "Body" }],
    native => assert.equal(native.commands.joinRow("r2", "r1", glue).kind, "written"), undefined, upgraded);
  const view = writer(t);
  view.caret("r1", 0);
  typeMarkdown("# ");
  view.caret("r1", at);
  assert.equal(markdownEnter(), true);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  const converted = markdownSnapshot();
  assert.equal(hook.read().app.sections?.[0]?.name, title);
  assert.equal(app(), tail);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(press(root(), "z"), true);
  assert.equal(app(), "# " + original);
  assert.deepEqual(view.at(), ["r1", at, at]);
  assert.deepEqual(hook.read().app.sections ?? [], []);
  assert.equal(press(root(), "y"), true);
  assert.deepEqual(markdownSnapshot(), converted);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  writerControls().closeWriter();
  assert.deepEqual(hook.leave(), { ok: true });
  adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: [{ id: "r1", audioText: original }] }));
  const standalone = writer(t);
  standalone.caret("r1", 0);
  typeMarkdown("# ");
  standalone.caret("r1", at);
  assert.equal(markdownEnter(), true);
  assert.deepEqual(markdownSnapshot(), converted);
});

test("Writer: synchronous Markdown input and its conversion take two standalone undos and three native undos", async t => {
  const rows = [{ id: "r1", audioText: "Body" }];
  for (const native of [false, true]) {
    if (native) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows) }));
    writer(t).caret("r1", 0);
    typeMarkdown("# Intro");
    assert.equal(markdownEnter(), true);
    assert.equal(hook.read().app.sections?.[0]?.name, "Intro");
    for (const narration of native ? ["# IntroBody", "# Body", "Body"] : ["# IntroBody", "Body"]) {
      assert.equal(press(root(), "z"), true);
      assert.deepEqual(hook.read().app.sections ?? [], []);
      assert.equal(app(), narration);
    }
    writerControls().closeWriter();
  }
});

for (const [name, rows, sections, offset, expected] of [
  ["first beat with a follower", [{ id: "r1", audioText: "Intro" }, { id: "r2", audioText: "Body", paragraphStart: true }],
    [], 7, { rows: [["r2", "Body", "", false]], headings: [["Intro", 0]], caret: [0, { anchor: 0, head: 0 }] }],
  ["only beat", [{ id: "r1", audioText: "Intro" }],
    [], 7, { rows: [["new", "", "", false]], headings: [["Intro", 0]], caret: [0, { anchor: 0, head: 0 }] }],
  ["narration after the caret", [{ id: "r1", audioText: "IntroBody" }],
    [], 7, { rows: [["r1", "Body", "", false]], headings: [["Intro", 0]], caret: [0, { anchor: 0, head: 0 }] }],
  ["the sole beat of an existing scene", [{ id: "r1", audioText: "Intro" }],
    [{ id: "s1", name: "Earlier", firstSceneId: "r1" }], 7,
    { rows: [["new", "", "", false], ["new", "", "", false]], headings: [["Earlier", 0], ["Intro", 1]], caret: [1, { anchor: 0, head: 0 }] }],
  ["a retained Visual under an existing heading", [{ id: "r1", audioText: "Intro", visualText: "Desk" }],
    [{ id: "s1", name: "Earlier", firstSceneId: "r1" }], 7,
    { rows: [["new", "", "", false], ["r1", "", "Desk", false]], headings: [["Earlier", 0], ["Intro", 1]], caret: [1, { anchor: 0, head: 0 }] }]
]) test("Writer: Markdown heading matches standalone with " + name, async t => {
  for (const native of [false, true]) {
    if (native) await enter(t, rows, null, sections);
    else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows), sections: structuredClone(sections) }));
    const view = writer(t);
    view.caret("r1", 0);
    typeMarkdown("# ");
    view.caret("r1", offset);
    const before = markdownSnapshot();
    assert.equal(markdownEnter(), true);
    assert.deepEqual(markdownSnapshot(), expected);
    assert.equal(press(root(), "z"), true);
    assert.deepEqual(markdownSnapshot(), before);
    assert.equal(press(root(), "y"), true);
    assert.deepEqual(markdownSnapshot(), expected);
    if (native) {
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
    writerControls().closeWriter();
  }
});

for (const [offset, marker] of [[2, "# "], [0, "## "], [0, "### "]]) {
  test("Writer: " + JSON.stringify(marker) + " at offset " + offset + " stays narration", async t => {
    const rows = [{ id: "r1", audioText: "Intro" }, { id: "r2", audioText: "Body", paragraphStart: true }];
    for (const native of [false, true]) {
      if (native) await enter(t, rows);
      else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows) }));
      const view = writer(t);
      view.caret("r1", offset);
      typeMarkdown(marker);
      view.caret("r2", 0);
      await flushed();
      const { rows: shown, headings, caret } = markdownSnapshot();
      assert.deepEqual(headings, []);
      assert.equal(shown[0][1], "Intro".slice(0, offset) + marker + "Intro".slice(offset));
      assert.deepEqual(caret, [1, { anchor: 0, head: 0 }]);
      if (native) assert.deepEqual(hook.read().peer, hook.read().app);
      writerControls().closeWriter();
    }
  });
}

test("Writer: leaving a typed Markdown line preserves the receiving caret through history", async t => {
  const rows = [{ id: "r1", audioText: "Intro" }, { id: "r2", audioText: "Body", paragraphStart: true }];
  for (const native of [false, true]) {
    if (native) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows) }));
    const view = writer(t);
    view.caret("r1", 0);
    typeMarkdown("# ");
    view.caret("r2", 2);
    const landed = markdownSnapshot();
    assert.deepEqual(landed.headings, [["Intro", 0]]);
    assert.deepEqual(landed.caret, [0, { anchor: 2, head: 2 }]);
    assert.equal(press(root(), "z"), true);
    assert.deepEqual(view.at(), ["r2", 2, 2]);
    assert.equal(app(), "# Intro");
    assert.equal(press(root(), "y"), true);
    assert.deepEqual(markdownSnapshot(), landed);
    if (native) {
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
    writerControls().closeWriter();
  }
});

test("Writer: Enter converts a typed Markdown heading and replays the narration caret", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "Intro", visualText: "Look" }]);
  const view = writer(t);
  view.caret("r1", 0);
  typeKeys(root(), "# ");
  view.caret("r1", 7);
  typeKeys(root(), "!");
  assert.equal(markdownEnter(), true);
  assert.deepEqual(hook.read().app.sections.map(({ name, firstSceneId }) => [name, firstSceneId]), [["Intro!", "r1"]]);
  assert.equal(app(), "");
  assert.equal(hook.read().app.rows[0].visualText, "Look");
  assert.deepEqual(view.at(), ["r1", 0, 0]);
  assert.equal(press(root(), "z"), true);
  assert.equal(app(), "# Intro!");
  assert.deepEqual(view.at(), ["r1", 8, 8]);
  assert.equal(press(root(), "y"), true);
  assert.equal(app(), "");
  assert.deepEqual(view.at(), ["r1", 0, 0]);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

test("Writer: Markdown Enter cannot run during composition or after a stale typing stop", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "Intro" }]);
  const view = writer(t);
  view.caret("r1", 0);
  typeKeys(root(), "# ");
  await flushed();
  view.caret("r1", 7);
  compose(root(), "start", "");
  assert.equal(markdownEnter(), true);
  assert.equal(beforeInput(root(), "insertParagraph", null), true);
  assert.equal(app(), "# Intro");
  assert.deepEqual(hook.read().app.sections ?? [], []);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  compose(root(), "end", "");
  view.caret("r1", 7);
  assert.equal(hook.nativePeer.type("r1", 7, "!").kind, "written");
  assert.equal(markdownEnter(), true);
  await Promise.resolve();
  assert.equal(app(), "# Intro!");
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.deepEqual(hook.read().app.sections ?? [], []);
  beat("r1").textContent = "# Intro!?";
  view.caret("r1", 8);
  typeKeys(root(), "x");
  const noticesBefore = show.mock.callCount();
  assert.equal(markdownEnter(), true);
  assert.equal(beforeInput(root(), "insertParagraph", null), true);
  assert.equal(show.mock.callCount(), noticesBefore);
  await Promise.resolve();
  assert.equal(peer(), "# Intro!");
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.deepEqual(hook.read().app.sections ?? [], []);
});

test("Writer: Markdown Enter rebases buffered typing around a peer edit in the same beat", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "IntroBody", visualText: "Desk" }]);
  const view = writer(t);
  view.caret("r1", 0);
  typeKeys(root(), "# ");
  await flushed();
  view.caret("r1", 7);
  typeKeys(root(), "!");
  assert.equal(hook.nativePeer.type("r1", 3, "X").kind, "written");
  assert.equal(markdownEnter(), true);
  assert.deepEqual(hook.read().app.sections.map(section => section.name), ["IXntro!"]);
  assert.equal(app(), "Body");
  assert.equal(press(root(), "z"), true);
  assert.equal(app(), "# IXntro!Body");
  assert.deepEqual(view.at(), ["r1", 9, 9]);
  assert.equal(press(root(), "y"), true);
  assert.equal(app(), "Body");
  assert.deepEqual(view.at(), ["r1", 0, 0]);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

function visualClipboard() {
  const clipboard = new Map();
  const data = {
    get types() { return [...clipboard.keys()]; },
    setData: (type, value) => clipboard.set(type, value),
    getData: type => clipboard.get(type) ?? ""
  };
  function transfer(field, type) {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    assert.equal(field.dispatchEvent(event), false);
  }
  return { clipboard, transfer };
}

for (const field of ["audioText", "visualText"]) for (const [edit, offset, left, right, italic] of [
  ["insert", 2, "A", "BQCD", true],
  ["delete", 2, "A", "BD", true],
  ["insert", 0, "QA", "BCD", true],
  ["insert", 1, "A", "QBCD", false],
  ["delete", 1, "A", "CD", false]
]) {
  test("Split: pending italic at 1 after peer " + edit + " at " + offset + " in " + field, async t => {
    const show = await enter(t, [{ id: "r1", audioText: "ABCD", visualText: "ABCD" }], undefined, undefined, true);
    const target = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="' + field + '"]');
    const other = hook.nativePeer;
    target().focus();
    setCellSelection(target(), 1);
    assert.equal(press(target(), "i"), true);
    const change = edit === "insert" ? other.type("r1", offset, "Q", field) : other.delete("r1", offset, offset + 1, field);
    assert.equal(change.kind, "written");
    async function check(typed) {
      await flushed();
      const { app, peer } = hook.read();
      assert.deepEqual(app, peer);
      assert.deepEqual(other.freshSnapshot("peer"), app);
      const letter = italic ? "<em>X</em>" : "X";
      assert.equal(app.rows[0][field], left + (typed ? letter : "") + right);
      assert.equal(document.activeElement, target());
      const at = left.length + (typed ? 1 : 0);
      assert.deepEqual(cellSelection(target()), { from: at, to: at });
    }
    await check(false);
    typeKeys(target(), "X");
    await check(true);
    assert.equal(press(target(), "z"), true);
    await check(false);
    assert.equal(press(target(), "y"), true);
    await check(true);
    assert.equal(show.mock.callCount(), 0);
  });
}

for (const moved of [false, true]) test("Split: pending bold follows only the original caret after a peer reformat, moved=" + moved, async t => {
  const show = await enter(t);
  cell().focus();
  setCellSelection(cell(), 2);
  assert.equal(press(cell(), "b"), true);
  if (moved) setCellSelection(cell(), 3);
  const other = hook.nativePeer;
  assert.equal(other.format({ beat: "r1", cell: "narration" }, 4, 5, { kind: "plain", mark: "i", on: true }).kind, "written");
  await flushed();
  const at = moved ? 3 : 2;
  assert.equal(document.activeElement, cell());
  assert.deepEqual(cellSelection(cell()), { from: at, to: at });
  typeKeys(cell(), "X");
  await flushed();
  assert.equal(app(), moved ? "HelXl<em>o</em>" : "He<strong>X</strong>ll<em>o</em>");
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.equal(press(cell(), "z"), true);
  await flushed();
  assert.equal(app(), "Hell<em>o</em>");
  assert.deepEqual(cellSelection(cell()), { from: at, to: at });
  typeKeys(cell(), "Y");
  await flushed();
  assert.equal(app(), moved ? "HelYl<em>o</em>" : "HeYll<em>o</em>");
  assert.deepEqual(other.freshSnapshot("peer"), hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

const views = {
  Split: {
    open: () => {},
    surface: id => cell(id),
    caret: (_view, id, from, to = from) => { cell(id).focus(); setCellSelection(cell(id), from, to); },
    at: (_view, id = "r1") => {
      const selection = cellSelection(cell(id));
      return document.activeElement === cell(id) && selection ? [id, selection.from, selection.to] : null;
    },
    host: id => cell(id)
  },
  Writer: {
    open: t => writer(t),
    surface: () => root(),
    caret: (view, id, from, to = from) => { view.caret(id, from, to); },
    at: view => document.activeElement === root() ? view.at() : null,
    host: id => beat(id)
  }
};

for (const [view, type, field] of [
  ["Split", "drop", "audioText"], ["Split", "drop", "visualText"],
  ["Split", "paste", "visualText"], ["Writer", "paste", "visualText"]
]) test(view + " " + field + " " + type + " follows standalone link cleanup through replay", async t => {
  const rows = [{ id: "r1", audioText: "One", visualText: "Old" }, { id: "r2", audioText: "Two", visualText: "New" }];
  const href = "https://example.org/clip?utm_source=mail&amp;x=1#part";
  const linked = url => '<a href="' + url + '" target="_blank" rel="noopener"><strong>XY</strong></a>';
  const original = field === "audioText" ? "One Two" : "Old<br>New";
  const expected = original.slice(0, 1) + linked(view === "Split" && type === "paste" ? href.replace("utm_source=mail&amp;", "") : href) + original.slice(1);
  const saved = document.caretRangeFromPoint;
  t.after(() => { document.caretRangeFromPoint = saved; });
  for (const shared of [false, true]) {
    if (shared) await enter(t, rows, joined, undefined, true);
    else adoptReplacement(migrateRows({ schema: 2, title: "Links", rows: [{ id: "r1", audioText: "One Two", visualText: "Old<br>New" }] }));
    if (view === "Writer") writer(t).flow.openVisual("r1");
    const target = document.querySelector(view === "Writer" ? ".wr-flow-visual-text" :
      '#rows .cell-editable[data-id="r1"][data-field="' + field + '"]');
    target.focus();
    setCellSelection(target, 1, 1);
    document.caretRangeFromPoint = () => document.getSelection().getRangeAt(0).cloneRange();
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    const data = { "text/html": linked(href), "text/plain": "XY" };
    Object.defineProperty(event, type === "drop" ? "dataTransfer" : "clipboardData", {
      value: { files: [], types: Object.keys(data), getData: key => data[key] ?? "" }
    });
    assert.equal(target.dispatchEvent(event), false);
    for (const [key, html] of [["", expected], ["z", original], ["y", expected]]) {
      if (key) assert.equal(press(document.activeElement, key), true);
      await flushed();
      assert.equal(hook.read().app.rows[0][field], html);
      if (shared) assert.deepEqual(hook.read().peer, hook.read().app);
    }
    if (view === "Writer") writerControls().closeWriter();
  }
});

for (const shared of [false, true]) for (const fromWriter of [false, true]) {
  test(`A linked Visual comment moves only once between views, shared ${shared}, from Writer ${fromWriter}`, async t => {
    const link = '<a href="https://example.org/clip" target="_blank" rel="noopener"><strong>bc</strong></a>';
    const marked = '<span class="cmt-anchor" data-cmt="c1">' + link + '</span>';
    const doc = migrateRows({ schema: 2, title: "Cut comment", paragraphsDecided: true,
      rows: [{ id: "r1", audioText: "One", visualText: "A" + marked + "D" }, { id: "r2", audioText: "Two", visualText: "XY" }],
      comments: [{ id: "c1", rowId: "r1", field: "visualText", anchorId: "c1", body: "Check", quotedText: "bc",
        author: "Ann", createdAt: "2026-11-13T10:00:00.000Z", resolved: false, replies: [] }]
    });
    adoptReplacement(doc);
    if (shared) {
      assert.deepEqual(await hook.enterFrom(convertJoinHead(nativeBytes(doc)).state), { ok: true });
      t.after(cleanSession);
    }
    const { clipboard, transfer } = visualClipboard();
    const visual = (inWriter, id) => {
      if (inWriter) writer(t).flow.openVisual(id);
      const target = document.querySelector(inWriter ? ".wr-flow-visual-text" :
        '#rows .cell-editable[data-id="' + id + '"][data-field="visualText"]');
      target.focus();
      return target;
    };
    async function check(source, destination, rowId) {
      await flushed();
      const current = hook.read();
      assert.deepEqual(current.app.rows.map(row => row.visualText), [source, destination]);
      assert.deepEqual(current.app.comments.map(c => [c.rowId, c.field, c.anchorId, c.body]), [[rowId, "visualText", "c1", "Check"]]);
      if (shared) assert.deepEqual(current.app, current.peer);
    }
    const source = visual(fromWriter, "r1");
    setCellSelection(source, 1, 3);
    if (fromWriter && !shared) {
      const show = t.mock.method(notices, "show", () => {});
      const failed = new window.Event("cut", { bubbles: true, cancelable: true });
      Object.defineProperty(failed, "clipboardData", { value: { setData(type) {
        if (type === "text/plain") throw new Error("Clipboard unavailable");
      } } });
      assert.equal(source.dispatchEvent(failed), false);
      assert.equal(show.mock.callCount(), 1);
      await check("A" + marked + "D", "XY", "r1");
      assert.deepEqual(cellSelection(source), { from: 1, to: 3 });
    }
    transfer(source, "copy");
    assert.equal(clipboard.get("text/html"), link);
    transfer(source, "cut");
    assert.equal(clipboard.get("text/plain"), "bc");
    assert.ok(clipboard.get("text/html").includes(marked));
    await check("AD", "XY", "r1");
    if (fromWriter) writerControls().closeWriter();
    const target = visual(!fromWriter, "r2");
    setCellSelection(target, 1, 1);
    transfer(target, "paste");
    const pasted = "X" + marked + "Y", repeated = link + pasted;
    await check("AD", pasted, "r2");
    assert.deepEqual(cellSelection(document.activeElement), { from: 3, to: 3 });
    setCellSelection(document.activeElement, 0, 0);
    transfer(document.activeElement, "paste");
    await check("AD", repeated, "r2");
    for (const [key, html, id] of [["z", pasted, "r2"], ["z", "XY", "r1"], ["y", pasted, "r2"], ["y", repeated, "r2"]]) {
      assert.equal(press(document.activeElement, key), true);
      await check("AD", html, id);
    }
  });
}

for (const fromWriter of [false, true]) {
  test("Undo restores a cut link beside a narration comment across views, from Writer " + fromWriter, async t => {
    const link = '<a href="https://e.test/x" target="_blank" rel="noopener"><strong>de</strong></a>';
    const lead = 'A<span class="cmt-anchor" data-cmt="c1">bc</span>';
    const source = fromWriter ? views.Writer : views.Split, target = fromWriter ? views.Split : views.Writer;
    async function run(shared) {
      const rows = shared ? [{ id: "r1", audioText: lead }, { id: "r2", audioText: link + "F" }]
        : [{ id: "r1", audioText: lead + link + "F" }];
      const doc = migrateRows({ schema: 2, title: "Cut link", paragraphsDecided: true, rows,
        comments: [{ id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", body: "Check", quotedText: "bc",
          author: "Ann", createdAt: "2026-11-13T10:00:00.000Z", resolved: false, replies: [] }]
      });
      adoptReplacement(doc);
      if (shared) {
        const bytes = nativeBytes(doc, native => assert.equal(native.commands.joinRow("r2", "r1", "").kind, "written"));
        assert.deepEqual(await hook.enterFrom(convertJoinHead(bytes).state), { ok: true });
        t.after(cleanSession);
      }
      const { clipboard, transfer } = visualClipboard();
      let view = source.open(t);
      const check = async (expected, selection) => {
        await flushed();
        const current = hook.read();
        assert.equal(app(), expected);
        assert.equal(app().match(/data-cmt="c1"/g)?.length, 1);
        assert.deepEqual(current.app.comments.map(c => [c.rowId, c.anchorId, c.body]), [["r1", "c1", "Check"]]);
        if (shared) assert.deepEqual(current.app, current.peer);
        assert.deepEqual(views.Split.at(null) ?? views.Writer.at(view), ["r1", ...selection]);
      };
      source.caret(view, "r1", 3, 5);
      assert.equal(app(), lead + link + "F");
      transfer(source.surface("r1"), "cut");
      assert.equal(clipboard.get("text/plain"), "de");
      if (fromWriter) assert.equal(JSON.parse(clipboard.get("application/x-splitpage-flow")).beats.rows[0].audioText, link);
      else assert.ok(clipboard.get("text/html").includes(link));
      await check(lead + "F", [3, 3]);
      if (fromWriter) writerControls().closeWriter();
      else view = writer(t);
      target.caret(view, "r1", 3);
      transfer(target.surface("r1"), "paste");
      const pasted = app();
      assert.ok(pasted.startsWith(lead));
      assert.equal(target.host("r1").textContent, "AbcdeF");
      await check(pasted, [5, 5]);
      const step = async (key, text, selection) => {
        assert.equal(press(document.activeElement, key), true);
        await check(text, selection);
      };
      await step("z", lead + "F", [3, 3]);
      // why: standalone closes Writer at its history boundary before undoing the Split cut.
      if (!shared && !fromWriter) await step("z", lead + "F", [3, 3]);
      await step("z", lead + link + "F", shared ? [3, 5] : [5, 5]);
      await step("y", lead + "F", [3, 3]);
      await step("y", pasted, [5, 5]);
      writerControls().closeWriter();
      return pasted;
    }
    const standalone = await run(false);
    assert.equal(standalone, lead + "deF");
    assert.equal(await run(true), lead + (fromWriter ? "de" : link) + "F");
  });
}

for (const field of ["visualText", "audioText"]) for (const fromWriter of [false, true]) {
  const direction = fromWriter ? "Writer to Split" : "Split to Writer";
  test(`${direction}: a backward ${field} cut between linked comments replaces a second joined range`, async t => {
    const visual = field === "visualText", end = visual ? 6 : 5;
    const link = (path, text) => `<a href="https://e.test/${path}" target="_blank" rel="noopener">${text}</a>`;
    const marked = (id, text) => `<span class="cmt-anchor" data-cmt="${id}">${text}</span>`;
    const bold = text => link("x", "<strong>" + text + "</strong>");
    const italic = text => link("y", "<em>" + text + "</em>");
    const first = "A" + marked("c1", bold("bc")), second = marked("c2", italic("de")) + "F";
    const prefix = link("j", "<strong>XY</strong>"), third = prefix + link("k", "<em>Z</em>"), fourth = "<u>pq</u>r";
    const glue = visual ? "<br>" : " ";
    const original = first + glue + second, destination = third + glue + fourth;
    const cut = "A" + marked("c1", bold("b")) + (visual ? "" : marked("c2", italic("e"))) + "F";

    for (const shared of [false, true]) {
      // why: the old engine's Writer still pastes a Split cell's words plain
      const inserted = visual ? bold("c") + "<br>" + marked("c2", italic("de")) : shared && !fromWriter ? bold("c") + " " + italic("d") : "c d";
      const pasted = prefix + inserted + "<u>q</u>r";
      const row = (id, text, audioText = id) => visual ? { id, audioText, visualText: text } : { id, audioText: text };
      const rows = shared ? [row("r1", first), row("r2", second), row("r3", third), row("r4", fourth)]
        : [row("r1", original, "r1 r2"), row("r3", destination, "r3 r4")];
      const comments = ["bc", "de"].map((quotedText, i) => ({
        id: "c" + (i + 1), anchorId: "c" + (i + 1), rowId: shared && i === 1 ? "r2" : "r1", field,
        body: "Check " + quotedText, quotedText, author: "Ann", createdAt: "2026-11-13T10:00:00.000Z", replies: []
      }));
      const doc = migrateRows({ schema: 2, title: "Linked comments", paragraphsDecided: true, rows, comments });
      adoptReplacement(doc);
      if (shared) {
        const bytes = nativeBytes(doc, native => {
          joined(native);
          assert.equal(native.commands.joinRow("r4", "r3", " ").kind, "written");
        });
        assert.deepEqual(await hook.enterFrom(convertJoinHead(bytes).state), { ok: true });
        t.after(cleanSession);
      }
      const { clipboard, transfer } = visualClipboard();
      let view;
      function select(inWriter, id, anchor, head) {
        if (inWriter) view = writer(t);
        if (inWriter && !visual) {
          view.caret(id, anchor, head);
          return root();
        }
        if (inWriter) view.flow.openVisual(id);
        const target = document.querySelector(inWriter ? ".wr-flow-visual-text" :
          `#rows .cell-editable[data-id="${id}"][data-field="${field}"]`);
        target.focus();
        const a = posToDom(target, anchor), h = posToDom(target, head);
        document.getSelection().setBaseAndExtent(a.node, a.offset, h.node, h.offset);
        return target;
      }
      async function check(source, target, id, anchor, head, focusedField = field) {
        await flushed();
        const { app, peer } = hook.read();
        assert.deepEqual(app.rows.map(r => [r.id, r[field]]), [["r1", source], ["r3", target]]);
        assert.deepEqual(app.rows.map(r => visual ? r.audioText : r.visualText), visual ? ["r1 r2", "r3 r4"] : ["", ""]);
        assert.deepEqual(app.comments.map(c => [c.id, c.anchorId, c.rowId, c.field, c.body]), [
          ["c1", "c1", "r1", field, "Check bc"],
          ["c2", "c2", visual && target === pasted ? "r3" : "r1", field, "Check de"]
        ]);
        if (shared) {
          assert.deepEqual(peer, app);
          assert.deepEqual(hook.nativePeer.freshSnapshot("peer"), app);
        }
        const active = document.activeElement;
        if (active === root()) {
          assert.equal(focusedField, "audioText");
          assert.deepEqual(view.at(), [id, anchor, head]);
        } else {
          const range = readSelection(active, document.getSelection());
          assert.deepEqual([active.dataset.id, active.dataset.field, range.anchor, range.head], [id, focusedField, anchor, head]);
        }
      }
      const source = select(fromWriter, "r1", end, 2);
      await check(original, destination, "r1", end, 2);
      transfer(source, "cut");
      assert.equal(clipboard.get("text/plain"), visual ? "c\nde" : "c d");
      await check(cut, destination, "r1", 2, 2);
      if (fromWriter) writerControls().closeWriter();
      const target = select(!fromWriter, "r3", 5, 2);
      await check(cut, destination, "r3", 5, 2);
      transfer(target, "paste");
      await check(cut, pasted, "r3", end, end);
      const replay = key => assert.equal(press(document.activeElement, key), true);
      replay("z");
      if (!shared && !fromWriter && visual) {
        assert.equal(document.activeElement, root());
        await check(cut, destination, "r3", 0, 0, "audioText");
      } else await check(cut, destination, "r3", 5, shared || !fromWriter ? 2 : 5);
      if (!shared && !fromWriter) {
        replay("z");
        await flushed();
        assert.equal(writerControls().writerFlowControl(), null);
      }
      replay("z");
      await check(original, destination, "r1", end, shared ? 2 : end);
      replay("y");
      await check(cut, destination, "r1", 2, 2);
      replay("y");
      await check(cut, pasted, "r3", end, end);
      writerControls().closeWriter();
    }
  });
}

for (const shared of [false, true]) test("An identical paste over a join leaves the Writer cut next to undo, shared=" + shared, async t => {
  if (shared) {
    await enter(t, ["abc", "def", "ghi", "jkl"].map((audioText, i) => ({ id: "r" + (i + 1), audioText })), native => {
      assert.equal(native.commands.joinRow("r2", "r1", " / ").kind, "written");
      assert.equal(native.commands.joinRow("r4", "r3", " / ").kind, "written");
    }, undefined, true);
  } else adoptReplacement(migrateRows({ schema: 2, title: "Slashes", rows: [
    { id: "r1", audioText: "abc / def" }, { id: "r3", audioText: "ghi / jkl" }
  ] }));
  const { clipboard, transfer } = visualClipboard();
  const view = writer(t);
  view.caret("r1", 5, 4);
  transfer(root(), "cut");
  assert.equal(clipboard.get("text/plain"), "/");
  await flushed();
  assert.equal(app(), "abc  def");
  writerControls().closeWriter();
  const target = cell("r3");
  target.focus();
  const start = posToDom(target, 5), end = posToDom(target, 4);
  document.getSelection().setBaseAndExtent(start.node, start.offset, end.node, end.offset);
  const before = hook.read().app;
  const bytes = shared && hook.snapshot();
  transfer(target, "paste");
  await flushed();
  assert.deepEqual(hook.read().app, before);
  if (shared) assert.deepEqual(hook.snapshot(), bytes);
  assert.deepEqual(views.Split.at(null, "r3"), ["r3", 5, 5]);
  for (const key of ["z", "y"]) {
    assert.equal(press(document.activeElement, key), true);
    await flushed();
    const undo = key === "z";
    const { app, peer } = hook.read();
    assert.deepEqual(app.rows.map(r => r.audioText), [undo ? "abc / def" : "abc  def", "ghi / jkl"]);
    const range = readSelection(cell(), document.getSelection());
    assert.equal(document.activeElement, cell());
    assert.deepEqual([range.anchor, range.head], undo ? [5, shared ? 4 : 5] : [4, 4]);
    if (shared) {
      assert.deepEqual(peer, app);
      assert.deepEqual(hook.nativePeer.freshSnapshot("peer"), app);
    }
  }
  if (shared) {
    assert.equal(hook.nativePeer.unjoin("r4").kind, "written");
    await flushed();
    assert.deepEqual(hook.read().app.rows.map(r => r.audioText), ["abc  def", "ghi", "jkl"]);
    assert.equal(hook.nativePeer.join("r4", "r3", " ").kind, "written");
    await flushed();
    assert.deepEqual(hook.read().app.rows.map(r => r.audioText), ["abc  def", "ghi jkl"]);
    assert.deepEqual(hook.nativePeer.freshSnapshot("peer"), hook.read().app);
  }
});

for (const [name, surface] of Object.entries(views)) {
  test(name + ": pasting the selected words across a join preserves a concurrent deletion", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "abc" }, { id: "r2", audioText: "def" }], joined, undefined, true);
    const view = surface.open(t);
    surface.caret(view, "r1", 2, 5);
    hook.nativePeer.hold("updates");
    assert.equal(hook.nativePeer.delete("r2", 1, 2).kind, "written");
    assert.equal(peer(), "abc ef");
    const before = hook.snapshot();
    assert.equal(pastePlain(surface.surface("r1"), "c d"), true);
    await flushed();
    assert.deepEqual(surface.at(view), ["r1", 5, 5]);
    assert.equal(app(), "abc def");
    const after = hook.snapshot();
    hook.nativePeer.deliver();
    await flushed();
    assert.equal(app(), "abc ef");
    assert.deepEqual(after, before);
    assert.deepEqual(hook.nativePeer.freshSnapshot("peer"), hook.read().app);
    for (const [command, text] of [["undoPeer", "abc def"], ["redoPeer", "abc ef"]]) {
      assert.equal(hook.nativePeer[command]().kind, "written");
      await flushed();
      assert.equal(app(), text);
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": pasting an identical word within a joined member keeps Redo available", async t => {
    await enter(t, [{ id: "r1", audioText: "abc" }, { id: "r2", audioText: "def" }], joined, undefined, true);
    const view = surface.open(t);
    surface.caret(view, "r1", 0);
    const target = () => surface.surface("r1");
    assert.equal(pastePlain(target(), "X"), true);
    await flushed();
    assert.equal(app(), "Xabc def");
    assert.equal(press(target(), "z"), true);
    await flushed();
    assert.equal(app(), "abc def");
    surface.caret(view, "r1", 4, 7);
    const before = hook.snapshot();
    assert.equal(pastePlain(target(), "def"), true);
    await flushed();
    assert.deepEqual(surface.at(view), ["r1", 7, 7]);
    assert.deepEqual(hook.snapshot(), before);
    assert.equal(press(target(), "y"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["Xabc def", "Xabc def"]);
    assert.deepEqual(surface.at(view), ["r1", 1, 1]);
  });
}

test("Split: pasting the same joined words with different marks remains undoable", async t => {
  await enter(t, [{ id: "r1", audioText: "abc" }, { id: "r2", audioText: "def" }], joined, undefined, true);
  views.Split.caret(null, "r1", 2, 5);
  const { clipboard, transfer } = visualClipboard();
  clipboard.set("text/plain", "c d");
  clipboard.set("text/html", "<strong>c d</strong>");
  transfer(cell(), "paste");
  for (const key of [null, "z", "y"]) {
    if (key) assert.equal(press(cell(), key), true);
    await flushed();
    assert.equal(app(), key === "z" ? "abc def" : "ab<strong>c d</strong>ef");
    assert.deepEqual(views.Split.at(), ["r1", key === "z" ? 2 : 5, 5]);
    assert.deepEqual(hook.read().peer, hook.read().app);
  }
});

for (const backward of [true, false]) for (const across of [true, false]) {
  test("Split Audio copy while typing preserves selection " + JSON.stringify({ backward, across }), async t => {
    const rows = across ? [{ id: "r1", audioText: "See Red" }, { id: "r2", audioText: "Fox now" }]
      : [{ id: "r1", audioText: "See Red Fox now" }];
    const show = await enter(t, rows, across ? joined : undefined);
    views.Split.caret(null, "r1", 0);
    typeKeys(cell(), "X");
    const start = posToDom(cell(), 5), end = posToDom(cell(), 12);
    const [anchor, head] = backward ? [end, start] : [start, end];
    document.getSelection().setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
    if (across) assert.equal(hook.nativePeer.type("r1", 3, " more").kind, "written");
    const data = new Map();
    const event = new window.Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { setData: (type, value) => data.set(type, value) } });
    assert.equal(cell().dispatchEvent(event), false);
    assert.equal(data.get("text/plain"), "Red Fox");
    assert.equal(data.get("text/html"), "Red Fox");
    await flushed();
    const offset = across ? 10 : 5;
    const taken = readSelection(cell(), document.getSelection());
    assert.deepEqual([taken.anchor, taken.head], backward ? [offset + 7, offset] : [offset, offset + 7]);
    assert.equal(document.activeElement === cell(), true);
    assert.equal(app(), across ? "XSee more Red Fox now" : "XSee Red Fox now");
    assert.equal(peer(), app());
    assert.equal(press(cell(), "z"), true);
    await flushed();
    assert.equal(app(), across ? "See more Red Fox now" : "See Red Fox now");
    assert.equal(peer(), app());
    assert.deepEqual(show.mock.calls, []);
  });
}

async function replayDeletion(kind, view, key, text, caret) {
  assert.equal(press(kind.surface(), key), true);
  assert.equal(app(), text);
  assert.deepEqual(kind.at(view), ["r1", caret, caret]);
  await Promise.resolve();
  assert.equal(peer(), text);
}

function editSplitText(from, to, text, direction = "Backward") {
  const target = cell();
  const inputType = text ? "insertText" : "deleteContent" + direction;
  if (text ? beforeInput(target, inputType, text) : deleteIn(target, target, from, to, direction)) return;
  const old = target.textContent;
  target.textContent = old.slice(0, from) + text + old.slice(to);
  setCellSelection(target, from + text.length);
  target.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType, data: text || null }));
}

for (const direction of ["Backward", "Forward"]) {
  test("Split: standalone keeps held " + direction + " deletions together", () => {
    adoptReplacement(migrateRows({ title: "Hold", rows: [{ id: "r1", audioText: "abcdefg" }] }));
    views.Split.caret(null, "r1", direction === "Backward" ? 4 : 2);
    for (const from of direction === "Backward" ? [3, 2] : [2, 2]) editSplitText(from, from + 1, "", direction);
    assert.equal(app(), "abefg");
    assert.equal(press(cell(), "z"), true);
    assert.equal(app(), "abcdefg");
    const start = direction === "Backward" ? 4 : 2;
    assert.deepEqual(cellSelection(cell()), { from: start, to: start });
    assert.equal(press(cell(), "y"), true);
    assert.equal(app(), "abefg");
    assert.deepEqual(cellSelection(cell()), { from: 2, to: 2 });
  });
}

test("Split: typing and erasing a letter leaves no undo step", () => {
  adoptReplacement(migrateRows({ title: "Correction", rows: [{ id: "r1", audioText: "abcdefg" }] }));
  views.Split.caret(null, "r1", 2);
  editSplitText(2, 2, "x");
  assert.equal(app(), "abxcdefg");
  editSplitText(2, 3, "");
  assert.equal(app(), "abcdefg");
  assert.equal(press(cell(), "z"), true);
  assert.equal(app(), "abcdefg");
});

for (const html of ["a<strong>b</strong>c", "a<br>c"]) {
  test("Split: forward Delete restores the caret before " + html + " in both modes", async t => {
    const rows = [{ id: "r1", audioText: html }];
    for (const native of [false, true]) {
      if (native) await enter(t, rows);
      else adoptReplacement(migrateRows({ title: "Delete", rows: structuredClone(rows) }));
      views.Split.caret(null, "r1", 1);
      if (!deleteIn(cell(), cell(), 1, 2, "Forward")) {
        cell().children[0].remove();
        setCellSelection(cell(), 1);
        cell().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentForward" }));
      }
      if (native) await flushed();
      assert.equal(app(), "ac");
      assert.equal(press(cell(), "z"), true);
      assert.equal(app(), html);
      assert.deepEqual(cellSelection(cell()), { from: 1, to: 1 });
      assert.equal(press(cell(), "y"), true);
      assert.equal(app(), "ac");
      assert.deepEqual(cellSelection(cell()), { from: 1, to: 1 });
    }
  });
}

const splitDeletionHistories = [
  ["Backspace then Delete", 3, ["abdefg", "abefg"], [
    () => editSplitText(2, 3, ""), () => editSplitText(2, 3, "", "Forward")
  ]],
  ["moving the caret between deletions", 4, ["abcefg", "acefg"], [
    () => editSplitText(3, 4, ""), () => {
      press(cell(), "ArrowLeft", { ctrlKey: false });
      setCellSelection(cell(), 2);
      editSplitText(1, 2, "");
    }
  ]],
  ["moving away and back between deletions", 4, ["abcefg", "abefg"], [
    () => editSplitText(3, 4, ""), () => {
      press(cell(), "ArrowLeft", { ctrlKey: false });
      setCellSelection(cell(), 2);
      press(cell(), "ArrowRight", { ctrlKey: false });
      setCellSelection(cell(), 3);
      editSplitText(2, 3, "");
    }
  ]],
  ["clicking away and back between deletions", 4, ["abcefg", "abefg"], [
    () => editSplitText(3, 4, ""), () => {
      for (const at of [2, 3]) {
        for (const type of ["pointerdown", "mousedown"]) cell().dispatchEvent(new window.MouseEvent(type, { bubbles: true, button: 0 }));
        setCellSelection(cell(), at);
      }
      editSplitText(2, 3, "");
    }
  ]],
  ["deleting a selection then pressing Backspace", 2, ["abefg", "aefg"], [
    () => { setCellSelection(cell(), 2, 4); editSplitText(2, 4, ""); }, () => editSplitText(1, 2, "")
  ]],
  ["Backspace, a typed letter, then Delete", 3, ["abdefg", "abxdefg", "abxefg"], [
    () => editSplitText(2, 3, ""), () => editSplitText(2, 2, "x"), () => editSplitText(3, 4, "", "Forward")
  ]],
  ["Find Replace between deletions", 3, ["abdefg", "abdXYg", "abXYg"], [
    () => editSplitText(2, 3, ""), t => {
      search(t, "ef", "XY");
      document.getElementById("find-replace").click();
    }, () => { views.Split.caret(null, "r1", 3); editSplitText(2, 3, ""); }
  ]]
];

for (const [name, offset, states, edits] of splitDeletionHistories) {
  test(`Split: ${name} undoes each action separately in both modes`, async t => {
    const initial = "abcdefg", rows = [{ id: "r1", audioText: initial }];
    for (const native of [false, true]) {
      if (native) await enter(t, rows);
      else adoptReplacement(migrateRows({ title: "Deletion history", rows: structuredClone(rows) }));
      views.Split.caret(null, "r1", offset);
      for (const [index, edit] of edits.entries()) {
        edit(t);
        if (native) await flushed();
        assert.equal(app(), states[index]);
      }
      const history = [initial, ...states.slice(0, -1)].reverse();
      for (const expected of history) {
        assert.equal(press(cell(), "z"), true);
        assert.equal(app(), expected);
      }
      for (const expected of states) {
        assert.equal(press(cell(), "y"), true);
        assert.equal(app(), expected);
      }
    }
  });
}

for (const all of [false, true]) test("Writer: Find replaces a phrase across beats once per match, all=" + all, async t => {
  const rows = [
    { id: "r1", audioText: "Red fox" }, { id: "r2", audioText: "jumps red", visualText: "Desk" },
    { id: "r3", audioText: "fox jumps", paragraphStart: true }
  ];
  await enter(t, rows);
  writer(t);
  const field = search(t, "fox jumps", "cat");
  assert.equal(document.getElementById("find-count").textContent, "1 of 2");
  document.getElementById(all ? "find-replace-all" : "find-replace").click();
  const words = () => hook.read().app.rows.map(row => row.audioText);
  assert.deepEqual(words(), ["Red cat", " red", all ? "cat" : "fox jumps"]);
  assert.equal(hook.read().app.rows[1].visualText, "Desk");
  await flushed();
  assert.deepEqual(hook.read().app, hook.read().peer);
  field.blur();
  assert.equal(press(document.body, "z"), true);
  assert.deepEqual(words(), rows.map(row => row.audioText));
  assert.equal(press(document.activeElement, "y"), true);
  assert.deepEqual(words(), ["Red cat", " red", all ? "cat" : "fox jumps"]);
});

test("Writer: Find replaces across an empty beat without editing its Visual", async t => {
  await enter(t, [{ id: "r1", audioText: "Red fox" }, { id: "r2", audioText: "", visualText: "Desk" },
    { id: "r3", audioText: "jumps" }]);
  writer(t);
  search(t, "fox jumps", "cat");
  assert.equal(document.getElementById("find-count").textContent, "1 of 1");
  document.getElementById("find-replace").click();
  await flushed();
  const { app, peer } = hook.read();
  assert.deepEqual(app.rows.map(row => row.audioText), ["Red cat", "", ""]);
  assert.equal(app.rows[1].visualText, "Desk");
  assert.deepEqual(app, peer);
});

test("Writer: Find skips an entire cross-beat match when a peer inserts at its seam", async t => {
  await enter(t, [{ id: "r1", audioText: "Red fox" }, { id: "r2", audioText: "jumps" },
    { id: "r3", audioText: "fox jumps", paragraphStart: true }]);
  writer(t);
  search(t, "fox jumps", "cat");
  assert.equal(hook.nativePeer.type("r2", 0, "also ").kind, "written");
  document.getElementById("find-replace-all").click();
  await flushed();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Red fox", "also jumps", "cat"]);
  assert.deepEqual(hook.read().app, hook.read().peer);
});

test("Writer: Find replaces heading and narration matches in one undo step", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "cup" }], null, [{ id: "s1", name: "cup cup", firstSceneId: "r1" }]);
  writer(t);
  const field = search(t, "cup", "mug");
  assert.equal(document.getElementById("find-count").textContent, "1 of 3");
  document.getElementById("find-replace-all").click();
  assert.equal(app(), "mug");
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Replaced 3 matches", "ok"]]);
  const heading = () => hook.read().app.sections[0].name;
  assert.equal(heading(), "mug mug");
  await flushed();
  assert.deepEqual(hook.read().app, hook.read().peer);
  field.blur();
  assert.equal(press(document.body, "z"), true);
  assert.equal(app(), "cup");
  assert.equal(heading(), "cup cup");
  field.dispatchEvent(new window.Event("input", { bubbles: true }));
  document.getElementById("find-replace").click();
  assert.equal(heading(), "mug cup");
  field.blur();
  assert.equal(press(document.body, "z"), true);
  assert.equal(heading(), "cup cup");
  assert.equal(document.getSelection().toString(), "cup");
  assert.equal(press(document.activeElement, "y"), true);
  assert.equal(heading(), "mug cup");
  assert.equal(document.getSelection().focusOffset, 3);
});

test("Split: Find bulk tags eligible Visual mentions in one shared undo step", async t => {
  const show = await enter(t, [
    { id: "r1", audioText: "cup", visualText: "Cup <strong>cu</strong>p cups" },
    { id: "r2", audioText: "Hello", visualText: '<a href="https://example.com/">cup</a> cup' }
  ]);
  search(t, "cup", "mug");
  document.getElementById("find-tag").click();
  assert.equal(document.getElementById("find-tag-row").hidden, false);
  assert.match(document.getElementById("find-tag-ask").textContent, /^Tag 3 mentions of cup as Prop\?/);
  const before = hook.read().app.rows.map(row => row.visualText);
  document.getElementById("find-tag-go").click();
  assert.equal(document.getElementById("find-tag-row").hidden, true);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Tagged 3 as Prop · 1 skipped", "ok"]]);
  const after = hook.read().app;
  assert.deepEqual(after.rows.map(row => row.audioText), ["cup", "Hello"]);
  assert.deepEqual(after.productionTags.map(tag => [tag.cat, tag.name]), [["prop", "cup"]]);
  assert.match(after.rows[0].visualText, /data-tag-name="cup" contenteditable="false"><strong>cu<\/strong>p<\/span> cups/);
  await flushed();
  assert.deepEqual(hook.read().peer, after);
  document.activeElement.blur();
  assert.equal(press(document.body, "z"), true);
  await flushed();
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(hook.read().app.rows.map(row => row.visualText), before);
  assert.deepEqual(hook.read().app.productionTags, after.productionTags);
  assert.equal(press(document.body, "y"), true);
  await flushed();
  assert.deepEqual(hook.read().app, after);
  assert.deepEqual(hook.read().peer, after);
});

function search(t, needle, replacement) {
  assert.equal(appActions.invoke("find", "menu").kind, "ran");
  t.after(() => document.getElementById("find-close").click());
  const field = document.getElementById("find-input");
  field.value = needle;
  field.dispatchEvent(new window.Event("input", { bubbles: true }));
  document.getElementById("replace-input").value = replacement;
  return field;
}

test("Split Find skips an interrupted word and replaces the highlighted match without removing its picture", async t => {
  const ref = { sha256: "a".repeat(64), width: 10, height: 10, mime: "image/png" };
  await enter(t, [{ id: "r1", audioText: "cup cup" }], native => {
    const at = native.commands.anchorText({ beat: "r1", cell: "narration" }, 2);
    assert.equal(at.kind, "anchored");
    assert.equal(native.commands.replaceText(at.range, [{ atom: "image", ref, text: "", marks: {} }]).kind, "written");
  });
  assert.ok(cell().querySelector("img"));
  const highlights = new Map();
  class Highlight {
    constructor(range) { this.range = range; }
  }
  const original = [window.CSS?.highlights, window.Highlight, globalThis.Highlight];
  window.CSS.highlights = highlights;
  window.Highlight = globalThis.Highlight = Highlight;
  t.after(() => { [window.CSS.highlights, window.Highlight, globalThis.Highlight] = original; });
  search(t, "cup", "mug");
  assert.equal(document.getElementById("find-count").textContent, "1 of 1");
  assert.equal(highlights.get("splitpage-find-match")?.range.toString(), "cup");
  assert.equal(highlights.get("splitpage-find-match")?.range.startOffset, 2);
  document.getElementById("find-replace").click();
  await Promise.resolve();
  assert.equal(cell().textContent, "cup mug");
  assert.ok(cell().querySelector("img"));
  assert.deepEqual(hook.read().app, hook.read().peer);
});

const findMedia = [
  ["a picture", '<img class="comment-img" data-blob="' + "a".repeat(64) + '" data-w="10" data-h="10" data-mime="image/png">',
    { atom: "image", ref: { sha256: "a".repeat(64), width: 10, height: 10, mime: "image/png" }, text: "", marks: {} }],
  ["a video card", sanitizeHtml('<a class="video-embed-card" href="https://youtu.be/abc" contenteditable="false">Watch</a>'),
    { atom: "video", href: "https://youtu.be/abc", host: "youtu.be", text: "", marks: {} }]
];
const pictureLayouts = [
  ["inside the first word", 2, ["cu", "p mug"], ["cu", "p mug"]],
  ["before the first word", 0, ["", "mug cup"], ["", "mug mug"]],
  ["after the first word", 3, ["mug", " cup"], ["mug", " mug"]]
];
for (const [media, PICTURE, run] of findMedia) for (const [where, offset, replaced, all] of pictureLayouts) for (const every of [false, true]) {
  test(`Split Find ${every ? "Replace all" : "Replace"} with ${media} ${where} keeps it, standalone and shared alike, and Undo restores it`, async t => {
    const results = [];
    for (const native of [false, true]) {
      if (native) {
        await enter(t, [{ id: "r1", audioText: "cup cup" }], session => {
          const at = session.commands.anchorText({ beat: "r1", cell: "narration" }, offset);
          assert.equal(at.kind, "anchored");
          assert.equal(session.commands.replaceText(at.range, [run]).kind, "written");
        });
      } else {
        adoptReplacement(migrateRows({ title: "Media", rows: [{ id: "r1", audioText: "cup cup" }] }));
        cell().focus();
        cell().innerHTML = "cup cup".slice(0, offset) + PICTURE + "cup cup".slice(offset);
        cell().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "" }));
        breakUndoGroup();
      }
      const before = app();
      assert.equal(before, "cup cup".slice(0, offset) + PICTURE + "cup cup".slice(offset));
      const field = search(t, "cup", "mug");
      document.getElementById(every ? "find-replace-all" : "find-replace").click();
      await Promise.resolve();
      const [head, tail] = every ? all : replaced;
      assert.equal(app(), head + PICTURE + tail);
      results.push(app());
      if (native) assert.deepEqual(hook.read().app, hook.read().peer);
      field.blur();
      assert.equal(press(document.body, "z"), true);
      await Promise.resolve();
      assert.equal(app(), before);
      if (native) assert.deepEqual(hook.read().app, hook.read().peer);
      document.getElementById("find-close").click();
      if (native) assert.deepEqual(hook.leave(), { ok: true });
    }
    assert.equal(results[0], results[1]);
  });
}

for (const unjoin of [true, false]) test("Split: a link in a later Visual checks its joined row, unjoin " + unjoin, async t => {
  const show = await enter(t, [{ id: "r1", audioText: "First", visualText: "See Red" }, { id: "r2", audioText: "Second", visualText: "Fox now" }], joined);
  const visual = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
  visual().focus();
  setCellSelection(visual(), 9, 11);
  const wrap = visual().closest(".field-wrap");
  wrap.querySelector('[data-cmd="link"]').click();
  const input = wrap.querySelector(".link-popover input");
  assert.equal(document.activeElement === input, true);
  input.value = "example.org/script";
  if (unjoin) assert.equal(hook.nativePeer.unjoin("r2").kind, "written");
  await flushed();
  const before = hook.read();
  press(input, "Enter", { ctrlKey: false });
  await flushed();
  if (unjoin) {
    assert.deepEqual(hook.read(), before);
    assert.equal(show.mock.calls.length, 1);
    return;
  }
  const linked = 'See Red<br>F<a href="https://example.org/script" target="_blank" rel="noopener">ox</a> now';
  assert.equal(hook.read().app.rows[0].visualText, linked);
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(cellSelection(visual()), { from: 11, to: 11 });
  assert.equal(press(visual(), "z"), true);
  await flushed();
  assert.deepEqual(hook.read().app, before.app);
  assert.deepEqual(cellSelection(visual()), { from: 9, to: 11 });
  assert.equal(press(visual(), "y"), true);
  await flushed();
  assert.equal(hook.read().app.rows[0].visualText, linked);
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(cellSelection(visual()), { from: 11, to: 11 });
  assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
});

test("Split: links across a joined Visual retain the line break", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "First", visualText: "See Red" }, { id: "r2", audioText: "Second", visualText: "Fox now" }], joined);
  const visual = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
  visual().focus();
  setCellSelection(visual(), 4, 11);
  const wrap = visual().closest(".field-wrap");
  wrap.querySelector('[data-cmd="link"]').click();
  const input = wrap.querySelector(".link-popover input");
  assert.equal(document.activeElement === input, true);
  input.value = "example.org/script";
  assert.equal(press(input, "Enter", { ctrlKey: false }), true);
  await flushed();
  const linked = text => '<a href="https://example.org/script" target="_blank" rel="noopener">' + text + '</a>';
  const expected = "See " + linked("Red") + "<br>" + linked("Fox") + " now";
  assert.equal(hook.read().app.rows[0].visualText, expected);
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(cellSelection(visual()), { from: 11, to: 11 });
  assert.equal(press(visual(), "z"), true);
  await flushed();
  assert.equal(hook.read().app.rows[0].visualText, "See Red<br>Fox now");
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(cellSelection(visual()), { from: 4, to: 11 });
  assert.equal(press(visual(), "y"), true);
  await flushed();
  assert.equal(hook.read().app.rows[0].visualText, expected);
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
});

for (const [name, kind] of Object.entries(views)) {
  test(name + ": bold across a Visual join handles mixed formatting and restores the original marks", async t => {
    const rows = [{ id: "r1", audioText: "One", visualText: "See <strong>Red</strong>" }, { id: "r2", audioText: "Two", visualText: "Fox now" }];
    const show = await enter(t, rows, joined), view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = () => document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    visual().focus();
    setCellSelection(visual(), 4, 11);
    const start = hook.read().app.rows[0].visualText;
    const bold = "See <strong>Red</strong><br><strong>Fox</strong> now";
    const plain = "See Red<br>Fox now";
    for (const [command, expected] of [["b", bold], ["b", plain], ["z", bold], ["z", start], ["y", bold], ["y", plain]]) {
      assert.equal(press(visual(), command), true);
      await flushed();
      assert.equal(hook.read().app.rows[0].visualText, expected);
      assert.deepEqual(hook.read().app, hook.read().peer);
      assert.deepEqual(cellSelection(visual()), { from: 4, to: 11 });
    }
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  for (const [key, tag] of [["b", "strong"], ["i", "em"], ["u", "u"]]) {
    for (const [glue, upgraded] of [["", false], [" / ", false], [" / ", true]]) test(name + ": toggle " + tag + " across a joined selection with " + JSON.stringify(glue) + (upgraded ? " after upgrade" : ""), async t => {
      const show = await enter(t, [{ id: "r1", audioText: "See Red" }, { id: "r2", audioText: "Fox now" }],
        native => assert.equal(native.commands.joinRow("r2", "r1", glue).kind, "written"), undefined, upgraded);
      const view = kind.open(t), end = 10 + glue.length;
      kind.caret(view, "r1", 4, end);
      const mark = text => "<" + tag + ">" + text + "</" + tag + ">";
      const marked = "See " + (glue && !upgraded ? mark("Red") + glue + mark("Fox") : mark("Red" + glue + "Fox")) + " now";
      const plain = "See Red" + glue + "Fox now";
      for (const [command, expected] of [[key, marked], [key, plain], ["z", marked], ["z", plain], ["y", marked], ["y", plain]]) {
        assert.equal(press(kind.surface(), command), true);
        await flushed();
        assert.deepEqual([app(), peer()], [expected, expected]);
        assert.deepEqual(kind.at(view), ["r1", 4, end]);
      }
      assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
    });
  }

  for (const action of ["apply", "prefix", "cancel", "unjoin"]) test(name + ": link inside a later joined beat after " + action, async t => {
    const show = await enter(t, [{ id: "r1", audioText: "See Red" }, { id: "r2", audioText: "Fox now" }], joined);
    const view = kind.open(t);
    kind.caret(view, "r1", 9, 11);
    const start = posToDom(kind.host("r1"), 9), end = posToDom(kind.host("r1"), 11);
    document.getSelection().setBaseAndExtent(end.node, end.offset, start.node, start.offset);
    const wrap = name === "Writer" ? document.querySelector(".writer-bar") : kind.surface().closest(".field-wrap");
    wrap.querySelector('[data-cmd="link"]').click();
    const input = wrap.querySelector(".link-popover input");
    assert.equal(document.activeElement === input, true);
    input.value = "example.org/script";
    const prefix = action === "prefix" ? "Now " : "";
    if (prefix) assert.equal(hook.nativePeer.type("r1", 0, prefix).kind, "written");
    if (action === "unjoin") assert.equal(hook.nativePeer.unjoin("r2").kind, "written");
    await flushed();
    const before = hook.read();
    press(input, action === "cancel" ? "Escape" : "Enter", { ctrlKey: false });
    await flushed();
    if (action === "unjoin") {
      assert.deepEqual(hook.read(), before);
      assert.equal(show.mock.calls.length, 1);
      return;
    }
    const at = () => {
      assert.equal(document.activeElement === kind.surface(), true);
      const { anchor, head } = readSelection(kind.host("r1"), document.getSelection());
      return [anchor, head];
    };
    const last = 11 + prefix.length;
    if (action === "cancel") {
      assert.deepEqual(hook.read(), before);
      assert.deepEqual(at(), [11, 9]);
    } else {
      const linked = prefix + 'See Red F<a href="https://example.org/script" target="_blank" rel="noopener">ox</a> now';
      assert.deepEqual([app(), peer()], [linked, linked]);
      assert.deepEqual(at(), [last, last]);
      assert.equal(document.getSelection().anchorNode.parentElement.closest("a") === null, true);
      assert.equal(press(kind.surface(), "z"), true);
      await flushed();
      assert.deepEqual(hook.read().app, before.app);
      assert.deepEqual(hook.read().peer, before.peer);
      assert.deepEqual(at(), [last, last - 2]);
      assert.equal(press(kind.surface(), "y"), true);
      await flushed();
      assert.deepEqual([app(), peer()], [linked, linked]);
      assert.deepEqual(at(), [last, last]);
    }
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  for (const [glue, upgraded] of [["", false], [" ", false], [" ", true]]) test(name + ": add a link across joined words with separator " + JSON.stringify(glue) + (upgraded ? " after upgrade" : ""), async t => {
    const show = await enter(t, [{ id: "r1", audioText: "See Red" }, { id: "r2", audioText: "Fox now" }],
      native => assert.equal(native.commands.joinRow("r2", "r1", glue).kind, "written"), undefined, upgraded);
    const view = kind.open(t), end = 10 + glue.length;
    const original = "See Red" + glue + "Fox now";
    assert.equal(app(), original);
    kind.caret(view, "r1", 4, end);
    const wrap = name === "Writer" ? document.querySelector(".writer-bar") : kind.surface().closest(".field-wrap");
    wrap.querySelector('[data-cmd="link"]').click();
    const input = wrap.querySelector(".link-popover input");
    assert.equal(document.activeElement === input, true);
    input.value = "example.org/script";
    assert.equal(press(input, "Enter", { ctrlKey: false }), true);
    await flushed();
    assert.equal(app(), peer());
    const box = document.createElement("div");
    box.innerHTML = app();
    assert.equal(box.textContent, original);
    const words = [...box.querySelectorAll('a[href="https://example.org/script"]')].map(node => node.textContent);
    assert.deepEqual(words, glue && !upgraded ? ["Red", "Fox"] : ["Red" + glue + "Fox"]);
    assert.deepEqual(kind.at(view), ["r1", end, end]);
    const linked = app();
    assert.equal(press(kind.surface(), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [original, original]);
    assert.deepEqual(kind.at(view), ["r1", 4, end]);
    assert.equal(press(kind.surface(), "y"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [linked, linked]);
    assert.deepEqual(kind.at(view), ["r1", end, end]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  for (const action of ["prefix", "unjoin", "insert", "cancel"]) test(name + ": joined link selection after " + action, async t => {
    const show = await enter(t, [{ id: "r1", audioText: "See Red" }, { id: "r2", audioText: "Fox now" }], joined);
    const view = kind.open(t);
    kind.caret(view, "r1", 4, 11);
    const wrap = name === "Writer" ? document.querySelector(".writer-bar") : kind.surface().closest(".field-wrap");
    wrap.querySelector('[data-cmd="link"]').click();
    const input = wrap.querySelector(".link-popover input");
    assert.equal(document.activeElement === input, true);
    input.value = "example.org/script";
    if (action === "prefix") assert.equal(hook.nativePeer.type("r1", 0, "Now ").kind, "written");
    if (action === "unjoin") assert.equal(hook.nativePeer.unjoin("r2").kind, "written");
    if (action === "insert") assert.equal(hook.nativePeer.type("r2", 1, "X").kind, "written");
    await flushed();
    const before = hook.read();
    press(input, action === "cancel" ? "Escape" : "Enter", { ctrlKey: false });
    await flushed();
    if (action === "prefix") {
      assert.equal(app(), peer());
      assert.match(app(), /^Now See <a .*Red.*Fox.*<\/a> now$/);
      assert.deepEqual(kind.at(view), ["r1", 15, 15]);
      assert.equal(press(kind.surface(), "z"), true);
      await flushed();
      assert.equal(app(), "Now See Red Fox now");
      assert.deepEqual(kind.at(view), ["r1", 8, 15]);
    } else {
      assert.deepEqual(hook.read(), before);
      if (action === "cancel") assert.deepEqual(kind.at(view), ["r1", 4, 11]);
    }
    if (action === "prefix" || action === "cancel") assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  test(name + ": the link popover applies a link to the selected text and undo removes it", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 1, 4);
    const wrap = name === "Writer" ? document.querySelector(".writer-bar") : kind.surface().closest(".field-wrap");
    wrap.querySelector('[data-cmd="link"]').click();
    const popover = wrap.querySelector(".link-popover"), input = popover.querySelector("input");
    assert.equal(popover.hidden, false);
    assert.equal(document.activeElement, input);
    input.value = "example.org/script";
    assert.equal(press(input, "Enter", { ctrlKey: false }), true);
    await flushed();
    const linked = 'H<a href="https://example.org/script" target="_blank" rel="noopener">ell</a>o';
    assert.deepEqual([app(), peer()], [linked, linked]);
    assert.deepEqual(kind.at(view), ["r1", 4, 4]);
    assert.equal(press(kind.surface(), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["Hello", "Hello"]);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(kind.surface(), "y"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [linked, linked]);
    assert.deepEqual(kind.at(view), ["r1", 4, 4]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  for (const shared of [false, true]) for (const delayed of [false, true]) for (const visual of [false, true]) {
    test(name + ": Undo restores the typed word after autocorrection " + JSON.stringify({ shared, delayed, visual }), async t => {
      const field = visual ? "visualText" : "audioText";
      adoptReplacement(migrateRows({ title: "Correction", rows: [{ id: "r1", audioText: "Line", [field]: "Say " }] }));
      if (shared) {
        assert.deepEqual(await hook.enter(), { ok: true });
        t.after(cleanSession);
      }
      const view = kind.open(t);
      if (visual && name === "Writer") view.flow.openVisual("r1");
      const host = () => visual ? document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
        : '#rows .cell-editable[data-id="r1"][data-field="visualText"]') : kind.host("r1");
      const target = () => visual ? host() : kind.surface();
      const caret = at => {
        if (!visual) kind.caret(view, "r1", at);
        else { host().focus(); setCellSelection(host(), at); }
      };
      function input(inputType, data, from, to) {
        const start = posToDom(host(), from), end = posToDom(host(), to), range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
        Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
        if (!target().dispatchEvent(event)) return;
        assert.equal(shared, false);
        const text = host().textContent;
        host().textContent = text.slice(0, from) + data + text.slice(to);
        caret(from + data.length);
        host().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType, data }));
      }
      caret(4);
      for (const [index, letter] of [..."teh"].entries()) input("insertText", letter, 4 + index, 4 + index);
      if (delayed) await flushed();
      assert.equal(host().textContent, "Say teh");
      input("insertReplacementText", "the", 4, 7);
      input("insertText", "!", 7, 7);
      for (const [key, expected] of [["", "Say the!"], ["z", "Say the"], ["z", "Say teh"], ["y", "Say the"], ["y", "Say the!"]]) {
        if (key) assert.equal(press(target(), key), true);
        await flushed();
        assert.equal(hook.read().app.rows[0][field], expected);
        if (shared) assert.equal(hook.read().peer.rows[0][field], expected);
      }
    });
  }

  test(name + ": spelling correction keeps the comment on the corrected word through sync, Undo and Redo", async t => {
    const marked = 'Say <span class="cmt-anchor" data-cmt="c1">teh</span> now';
    adoptReplacement(migrateRows({
      schema: 2, title: "Spelling", rows: [{ id: "r1", audioText: marked }],
      comments: [{ id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", body: "Check", quotedText: "teh",
        author: "Ann", createdAt: "2026-11-13T10:00:00.000Z", resolved: false, replies: [] }]
    }));
    assert.deepEqual(await hook.enter(), { ok: true });
    t.after(cleanSession);
    const view = kind.open(t);
    kind.caret(view, "r1", 7);
    const host = kind.host("r1"), start = posToDom(host, 4), end = posToDom(host, 7), range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    const event = new window.InputEvent("beforeinput", {
      bubbles: true, cancelable: true, inputType: "insertReplacementText", data: "the"
    });
    Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
    assert.equal(kind.surface().dispatchEvent(event), false);
    await flushed();
    const corrected = marked.replace("teh", "the");
    assert.deepEqual([app(), peer()], [corrected, corrected]);
    assert.equal(press(kind.surface(), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [marked, marked]);
    assert.equal(press(kind.surface(), "y"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [corrected, corrected]);
    assert.equal(hook.read().peer.comments[0].anchorId, "c1");
    kind.caret(view, "r1", 4, 7);
    assert.equal(beforeInput(kind.surface(), "insertReplacementText", "this"), true);
    typeKeys(kind.surface(), "!");
    await flushed();
    const followed = marked.replace("teh", "this").replace(" now", "! now");
    assert.deepEqual([app(), peer()], [followed, followed]);
    kind.caret(view, "r1", 4, 8);
    typeKeys(kind.surface(), "x");
    await flushed();
    const replaced = marked.replace("teh", "x").replace(" now", "! now");
    assert.deepEqual([app(), peer()], [replaced, replaced]);
  });

  for (const payload of ["data", "dataTransfer"]) test(name + ": a spelling replacement via " + payload + " keeps typing marks, syncs and undoes", { timeout: 10000 }, async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 2);
    assert.equal(press(kind.surface(), "b"), true);
    typeKeys(kind.surface(), "xy");
    await flushed();
    assert.deepEqual([app(), peer()], ["He<strong>xy</strong>llo", "He<strong>xy</strong>llo"]);
    kind.caret(view, "r1", 2, 4);
    const event = new window.InputEvent("beforeinput", {
      bubbles: true, cancelable: true, inputType: "insertReplacementText", data: payload === "data" ? "z" : null
    });
    if (payload === "dataTransfer") Object.defineProperty(event, "dataTransfer", {
      value: { getData: type => type === "text/plain" ? "z" : "" }
    });
    assert.equal(kind.surface().dispatchEvent(event), false);
    await flushed();
    assert.deepEqual([app(), peer()], ["He<strong>z</strong>llo", "He<strong>z</strong>llo"]);
    assert.equal(press(kind.surface(), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["He<strong>xy</strong>llo", "He<strong>xy</strong>llo"]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  for (const multiline of [false, true]) test(name + ": paste keeps usable letters around controls, multiline=" + multiline, async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 1, 4);
    const text = multiline ? "ab\u200b\r\nc\u0001" : "ab\u200bc\u0001";
    const expected = multiline ? name === "Writer" ? ["Hab", "co"] : ["Hab<br>co"] : ["Habco"];
    assert.equal(pastePlain(kind.surface(), text), true);
    await flushed();
    const { app: pasted, peer: received } = hook.read();
    assert.deepEqual(pasted.rows.map(row => row.audioText), expected);
    assert.deepEqual(pasted, received);
    const at = multiline ? name === "Writer" ? 1 : 5 : 4;
    assert.deepEqual(kind.at(view), [pasted.rows.at(-1).id, at, at]);
    assert.equal(press(kind.surface(pasted.rows.at(-1).id), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["Hello", "Hello"]);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(kind.surface(), "y"), true);
    await flushed();
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), expected);
    assert.deepEqual(hook.read().app, hook.read().peer);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  test(name + ": control-only paste and typing leave the selection intact", async t => {
    adoptReplacement(migrateRows({ title: "Inline", rows: [{ id: "r1", audioText: "Hello" }] }));
    const standalone = kind.open(t);
    kind.caret(standalone, "r1", 1, 4);
    assert.equal(pastePlain(kind.surface(), "\u0001"), true);
    assert.equal(app(), "Hello");
    assert.deepEqual(kind.at(standalone), ["r1", 1, 4]);
    writerControls().closeWriter();
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 1, 4);
    const before = hook.read();
    assert.equal(pastePlain(kind.surface(), "\u0001"), true);
    assert.equal(beforeInput(kind.surface(), "insertText", "\u0001"), true);
    await flushed();
    assert.deepEqual(hook.read(), before);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE, UNAVAILABLE]);
  });

  test(name + ": cut and multiline paste sync with the peer and undo restores the selection", async t => {
    const show = await enter(t), view = kind.open(t);
    const before = hook.read(), clipboardWrites = t.mock.fn();
    kind.caret(view, "r1", 1, 4);
    const cut = new window.Event("cut", { bubbles: true, cancelable: true });
    Object.defineProperty(cut, "clipboardData", { value: { setData: clipboardWrites } });
    assert.equal(kind.surface().dispatchEvent(cut), false);
    const copied = Object.fromEntries(clipboardWrites.mock.calls.map(call => call.arguments));
    assert.equal(copied["text/plain"], "ell");
    if (name === "Writer") {
      const wire = JSON.parse(copied["application/x-splitpage-flow"]);
      assert.deepEqual([wire.text, wire.wholeIds, wire.headers], ["ell", [], []]);
      assert.match(copied["text/html"], /data-splitpage-flow/);
    } else assert.equal(copied["text/html"], "ell");
    await flushed();
    assert.deepEqual([app(), peer()], ["Ho", "Ho"]);
    assert.equal(pastePlain(kind.surface(), "one\r\ntwo"), true);
    await flushed();
    const paragraphs = name === "Writer" ? ["Hone", "twoo"] : ["Hone<br>twoo"];
    for (const copy of [hook.read().app, hook.read().peer]) assert.deepEqual(copy.rows.map(row => row.audioText), paragraphs);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Ho");
    assert.equal(press(kind.surface(), "z"), true);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    kind.caret(view, "r1", 2);
    assert.equal(press(kind.surface(), "b"), true);
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
    await flushed();
    assert.deepEqual([app(), peer()], [before.app.rows[0].audioText, before.peer.rows[0].audioText]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  test(name + ": paste and Shift+Enter match standalone markup across inline formatting", async t => {
    const rows = [{ id: "r1", audioText: "<strong>Hel</strong>lo" }];
    for (const action of ["paste", "line"]) {
      const apply = async native => {
        if (native) await enter(t, rows);
        else adoptReplacement(migrateRows({ title: "Inline", rows: structuredClone(rows) }));
        const view = kind.open(t);
        kind.caret(view, "r1", 1, 4);
        assert.equal(action === "paste" ? pastePlain(kind.surface(), "X") :
          press(kind.surface(), "Enter", { ctrlKey: false, shiftKey: true }), true);
        const result = { html: app(), selection: kind.at(view) };
        writerControls().closeWriter();
        if (native) assert.deepEqual(hook.leave(), { ok: true });
        return result;
      };
      const standalone = await apply(false);
      const inserted = action === "paste" ? "X" : "<br>";
      assert.equal(standalone.html, name === "Writer" ? "<strong>H</strong>" + inserted + "o" : "<strong>H" + inserted + "</strong>o");
      assert.deepEqual(await apply(true), standalone);
    }
  });

  test(name + ": Find follows the selected match after typing a prefix", async t => {
    await enter(t, [{ id: "r1", audioText: "cup cup cup" }]);
    const view = kind.open(t);
    search(t, "cup", "mug");
    document.getElementById("find-next").click();
    const count = () => document.getElementById("find-count").textContent;
    assert.equal(count(), "2 of 3");
    kind.surface().focus();
    kind.caret(view, "r1", 0);
    assert.equal(beforeInput(kind.surface(), "insertText", "cup "), true);
    for (let tries = 0; tries < 30 && count() !== "3 of 4"; tries++) await flushed();
    assert.equal(count(), "3 of 4");
    document.getElementById("find-replace").click();
    assert.equal(app(), "cup cup mug cup");
    await flushed();
    assert.equal(peer(), app());
  });

  test(name + ": Replace and Replace all undo independently and keep a concurrent peer prefix", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "a cup of tea" }, { id: "r2", audioText: "one cup" }]);
    show.mock.mockImplementation(renderNotice);
    const toasts = () => [...document.querySelectorAll("#toast-host .toast:not(.is-leaving)")];
    for (const toast of toasts()) if (toast.textContent === "Replaced 1 match") toast.dismiss();
    kind.open(t);
    const field = search(t, "cup", "mug");
    const read = () => hook.read().app.rows.map(row => row.audioText);
    const expectText = async expected => {
      await Promise.resolve();
      assert.deepEqual(read(), expected);
      assert.deepEqual(hook.read().app, hook.read().peer);
    };
    document.getElementById("find-replace").click();
    await expectText(["a mug of tea", "one cup"]);
    hook.nativePeer.hold();
    document.getElementById("find-replace-all").click();
    assert.equal(hook.nativePeer.type("r2", 0, "X").kind, "written");
    hook.nativePeer.deliver();
    await expectText(["a mug of tea", "Xone mug"]);
    assert.deepEqual(toasts().filter(toast => toast.textContent === "Replaced 1 match").map(toast => toast.textContent), ["Replaced 1 match"]);
    field.blur();
    assert.equal(press(document.body, "z"), true);
    await expectText(["a mug of tea", "Xone cup"]);
    assert.equal(press(document.body, "z"), true);
    await expectText(["a cup of tea", "Xone cup"]);
    writerControls().closeWriter();
    assert.deepEqual(hook.leave(), { ok: true });
    assert.deepEqual(read(), ["a cup of tea", "Xone cup"]);
  });

  test(name + ": Replace all retains an intact captured pair after a peer shifts adjacent matches", async t => {
    adoptReplacement(migrateRows({ title: "Find", rows: [{ id: "r1", audioText: "aaa" }] }));
    kind.open(t);
    search(t, "aa", "X");
    document.getElementById("find-replace-all").click();
    assert.equal(app(), "Xa");
    document.getElementById("find-close").click();
    writerControls().closeWriter();
    await enter(t, [{ id: "r1", audioText: "aaaa" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 0);
    const field = search(t, "aa", "X");
    assert.equal(hook.nativePeer.delete("r1", 0, 1).kind, "written");
    document.getElementById("find-replace-all").click();
    assert.equal(app(), "aX");
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.equal(app(), "aaa");
    assert.deepEqual(kind.at(view), ["r1", 1, 3]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), "aX");
    await Promise.resolve();
    assert.deepEqual(hook.read().app, hook.read().peer);
  });

  for (const all of [false, true]) test(name + ": Find " + (all ? "Replace all skips" : "Replace refuses") + " identical peer replacement text", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "abc abc" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 0);
    const field = search(t, "abc", "X");
    const peer = hook.nativePeer;
    peer.hold();
    assert.equal(peer.type("r1", 1, "abc").kind, "written");
    assert.equal(peer.delete("r1", 4, 6).kind, "written");
    assert.equal(peer.delete("r1", 0, 1).kind, "written");
    peer.deliver();
    assert.equal(hook.read().peer.rows[0].audioText, "abc abc");
    document.getElementById(all ? "find-replace-all" : "find-replace").click();
    await Promise.resolve();
    assert.equal(app(), all ? "abc X" : "abc abc");
    assert.deepEqual(hook.read().app, hook.read().peer);
    if (!all) {
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [["This line changed. Try replacing again.", "warn"]]);
      return;
    }
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.equal(app(), "abc abc");
    assert.deepEqual(kind.at(view), ["r1", 4, 7]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), "abc X");
  });

  test(name + ": Find Replace and Replace all preserve rendered formatting", async t => {
    for (const native of [false, true]) for (const all of [false, true]) {
      const rows = [{ id: "r1", audioText: "<em>cupcup</em>" }];
      if (native) await enter(t, rows);
      else adoptReplacement(migrateRows({ title: "Find", rows }));
      kind.open(t);
      search(t, "cup", "mug");
      document.getElementById(all ? "find-replace-all" : "find-replace").click();
      const expected = all ? "mugmug" : "mugcup";
      assert.equal(app(), "<em>" + expected + "</em>");
      assert.equal(kind.host("r1").querySelector("em")?.textContent, expected);
      document.getElementById("find-close").click();
      writerControls().closeWriter();
      if (native) assert.deepEqual(hook.leave(), { ok: true });
    }
  });

  test(name + ": Replace all preserves rendered marks after a peer types inside a captured match", async t => {
    await enter(t, [{ id: "r1", audioText: "<strong>cu</strong>p<em>cup</em> c<strong>up</strong>" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 0);
    const field = search(t, "cup", "mug");
    assert.equal(hook.nativePeer.type("r1", 2, "X").kind, "written");
    document.getElementById("find-replace-all").click();
    const host = kind.host("r1");
    assert.equal(host.textContent, "cuXpmug mug");
    assert.equal(host.querySelector("strong")?.textContent, "cu");
    assert.equal(host.querySelector("em")?.textContent, "mug");
    assert.equal(host.querySelectorAll("strong").length, 1);
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.equal(kind.host("r1").textContent, "cuXpcup cup");
    assert.equal(kind.host("r1").querySelector("em")?.textContent, "cup");
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(kind.host("r1").textContent, "cuXpmug mug");
    assert.equal(kind.host("r1").querySelector("em")?.textContent, "mug");
    await Promise.resolve();
    assert.deepEqual(hook.read().app, hook.read().peer);
  });

  test(name + ": Find replaces the displayed match after a peer inserts before it", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "one <strong>cup</strong> and cup" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 0);
    const field = search(t, "cup", "mug");
    assert.equal(hook.nativePeer.type("r1", 0, "cup ").kind, "written");
    document.getElementById("find-replace").click();
    assert.equal(app(), "cup one <strong>mug</strong> and cup");
    assert.equal(document.activeElement, field);
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.equal(app(), "cup one <strong>cup</strong> and cup");
    assert.deepEqual(kind.at(view), ["r1", 8, 11]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), "cup one <strong>mug</strong> and cup");
    assert.deepEqual(kind.at(view), ["r1", 11, 11]);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Find refuses a changed single match instead of replacing the next one", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "cup and cup" }]);
    kind.open(t);
    search(t, "cup", "mug");
    assert.equal(hook.nativePeer.delete("r1", 0, 1).kind, "written");
    document.getElementById("find-replace").click();
    await Promise.resolve();
    assert.equal(app(), "up and cup");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [["This line changed. Try replacing again.", "warn"]]);
    assert.equal(document.getElementById("find-count").textContent, "1 of 1");
    document.getElementById("find-replace").click();
    assert.equal(app(), "up and mug");
  });

  test(name + ": Find replaces Visual matches and replays the Visual selection", async t => {
    await enter(t, [{ id: "r1", audioText: "Narration", visualText: "cup and cup" }]);
    kind.open(t);
    const field = search(t, "cup", "mug");
    if (name === "Writer" && document.getElementById("find-visuals").getAttribute("aria-pressed") === "false") {
      document.getElementById("find-visuals").click();
    }
    assert.equal(document.getElementById("find-count").textContent, "1 of 2");
    const visual = () => hook.read().app.rows[0].visualText;
    document.getElementById("find-replace").click();
    assert.equal(visual(), "mug and cup");
    document.getElementById("find-replace-all").click();
    assert.equal(visual(), "mug and mug");
    if (name === "Writer") assert.equal(document.querySelector(".wr-flow-visual-text").textContent, "mug and mug");
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.equal(visual(), "mug and cup");
    assert.deepEqual(cellSelection(document.activeElement), { from: 8, to: 11 });
    assert.equal(press(document.activeElement, "z"), true);
    assert.equal(visual(), "cup and cup");
    assert.deepEqual(cellSelection(document.activeElement), { from: 0, to: 3 });
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(visual(), "mug and cup");
    assert.deepEqual(cellSelection(document.activeElement), { from: 3, to: 3 });
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(visual(), "mug and mug");
    assert.deepEqual(cellSelection(document.activeElement), { from: 11, to: 11 });
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
  });

  for (const action of ["Find", "paste", "composition"]) test(name + ": " + action + " inside an upgraded separator", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "ab" }, { id: "r2", audioText: "cd" }],
      native => assert.equal(native.commands.joinRow("r2", "r1", " / ").kind, "written"), undefined, true);
    const view = kind.open(t);
    kind.caret(view, "r1", 3, 4);
    if (action === "Find") {
      const field = search(t, "/", "X");
      assert.equal(document.getElementById("find-count").textContent, "1 of 1");
      document.getElementById("find-replace-all").click();
      field.blur();
    } else if (action === "composition") {
      compose(kind.surface(), "start", "");
      kind.host("r1").textContent = "ab X cd";
      compose(kind.surface(), "update", "X");
      compose(kind.surface(), "end", "X");
    } else {
      const data = { "text/plain": "X", "text/html": "<strong>X</strong>" };
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { types: Object.keys(data), getData: key => data[key] ?? "" } });
      assert.equal(kind.surface().dispatchEvent(event), false);
    }
    const next = action === "paste" ? "ab <strong>X</strong> cd" : "ab X cd";
    await flushed();
    assert.deepEqual([app(), peer()], [next, next]);
    assert.equal(press(document.activeElement, "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["ab / cd", "ab / cd"]);
    if (action !== "Find") assert.deepEqual(kind.at(view), ["r1", 3, 4]);
    assert.equal(press(document.activeElement, "y"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [next, next]);
    if (action !== "Find") assert.deepEqual(kind.at(view), ["r1", 4, 4]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), action === "Find" ? [["Replaced 1 match", "ok"]] : []);
  });

  for (const outcome of ["commit", "cancel", "conflict"]) {
    test(name + ": composition across a rejoin with peer typing, " + outcome, async t => {
      const { view, id, rows, visuals, show } = await rejoinedWriter(t);
      if (name === "Split") writerControls().closeWriter();
      show.mock.resetCalls();
      const surface = kind.surface(id);
      if (name === "Split") kind.caret(view, id, 1, 9);
      else view.caret(id, 9, 1);
      assert.equal(compose(surface, "start", ""), false);
      const conflict = outcome === "conflict";
      assert.equal(hook.nativePeer.type(id, conflict ? 2 : 0, "P").kind, "written");
      kind.host(id).textContent = "a字reef";
      compose(surface, "update", "字");
      if (outcome === "cancel") kind.host(id).textContent = "abc / dhereef";
      compose(surface, "end", outcome === "cancel" ? "" : "字");
      async function check(audio) {
        await flushed();
        assert.deepEqual(rows(), [[audio, visuals]]);
        assert.deepEqual(hook.read().peer, hook.read().app);
        assert.equal(kind.host(id).textContent, audio);
      }
      await check(conflict ? "abPc / dhereef" : outcome === "cancel" ? "Pabc / dhereef" : "Pa字reef");
      assert.equal(show.mock.callCount(), conflict ? 1 : 0);
      assert.equal(press(kind.surface(id), "z"), true);
      if (outcome !== "commit") {
        await check(conflict ? "abPc / d ef" : "Pabc / d ef");
        return;
      }
      await check("Pabc / dhereef");
      assert.deepEqual(kind.at(view, id), name === "Split" ? [id, 2, 10] : [id, 10, 2]);
      assert.equal(press(kind.surface(id), "y"), true);
      await check("Pa字reef");
      assert.deepEqual(kind.at(view, id), [id, 3, 3]);
    });
  }

  test(name + ": Replace all follows the joined narration members around synthetic glue", async t => {
    await enter(t, [{ id: "r1", audioText: "cup" }, { id: "r2", audioText: "cup cup" }], joined);
    kind.open(t);
    const field = search(t, "cup", "mug");
    assert.equal(document.getElementById("find-count").textContent, "1 of 3");
    document.getElementById("find-replace-all").click();
    assert.equal(app(), "mug mug mug");
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.equal(app(), "cup cup cup");
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), "mug mug mug");
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
  });

  test(name + ": a plain format command flushes typing and replays the selection", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "Hello" }, { id: "r2", audioText: "World" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 2);
    typeKeys(kind.surface(), "x");
    kind.caret(view, "r1", 1, 4);
    assert.equal(hook.nativePeer.type("r2", 0, "Y").kind, "written");
    assert.equal(press(kind.surface(), "b"), true);
    assert.equal(app(), "H<strong>exl</strong>lo");
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(document.activeElement, "z"), true);
    assert.equal(app(), "Hexllo");
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), "H<strong>exl</strong>lo");
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    compose(kind.surface(), "start", "");
    assert.equal(press(kind.surface(), "i"), true);
    assert.equal(app(), "H<strong>exl</strong>lo");
    compose(kind.surface(), "end", "");
    await Promise.resolve();
    assert.equal(hook.read().app.rows[1].audioText, "YWorld");
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
  });

  for (const visual of name === "Split" ? [false, true] : [true]) {
    test(name + ": copy across a join in " + (visual ? "Visual" : "Audio") + " keeps rich text and the separator", async t => {
      const show = await enter(t, [
        { id: "r1", audioText: "See <strong>Red</strong>", visualText: "See <strong>Red</strong>" },
        { id: "r2", audioText: "Fox now", visualText: "Fox now" }
      ], joined);
      const view = kind.open(t);
      if (name === "Writer") view.flow.openVisual("r1");
      const target = visual ? document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
        : '#rows .cell-editable[data-id="r1"][data-field="visualText"]') : kind.surface();
      target.focus();
      setCellSelection(target, 4, 11);
      const before = hook.read();
      const data = new Map();
      const event = new window.Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { setData: (type, value) => data.set(type, value) } });
      assert.equal(target.dispatchEvent(event), false);
      assert.equal(data.get("text/plain"), visual ? "Red\nFox" : "Red Fox");
      assert.equal(data.get("text/html"), visual ? "<strong>Red</strong><br>Fox" : "<strong>Red</strong> Fox");
      assert.deepEqual(cellSelection(target), { from: 4, to: 11 });
      assert.deepEqual(hook.read(), before);
      assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
    });
  }

  test(name + ": a formatted cut across a Visual join pastes in the other view and replays both edits", async t => {
    const show = await enter(t, [
      { id: "r1", audioText: "One", visualText: "A<strong>bc</strong>" },
      { id: "r2", audioText: "Two", visualText: "<em>de</em>F" },
      { id: "r3", audioText: "Three", visualText: "Look" }
    ], joined, undefined, true);
    const { clipboard, transfer } = visualClipboard();
    function selectVisual(inWriter, id, from, to) {
      if (inWriter) writer(t).flow.openVisual(id);
      const field = document.querySelector(inWriter ? ".wr-flow-visual-text" :
        '#rows .cell-editable[data-id="' + id + '"][data-field="visualText"]');
      field.focus();
      setCellSelection(field, from, to);
      return field;
    }
    async function check(source, destination) {
      await flushed();
      assert.deepEqual(hook.read().app.rows.map(row => [row.audioText, row.visualText]),
        [["One Two", source], ["Three", destination]]);
      assert.deepEqual(hook.read().app, hook.read().peer);
      assert.equal(show.mock.callCount(), 0);
    }
    const piece = "<strong>bc</strong><br><em>de</em>";
    const original = "A" + piece + "F", pasted = "L" + piece + "k";
    await check(original, "Look");
    transfer(selectVisual(name === "Writer", "r1", 1, 6), "cut");
    assert.deepEqual(Object.fromEntries(clipboard), { "text/plain": "bc\nde", "text/html": piece });
    await check("AF", "Look");
    if (name === "Writer") writerControls().closeWriter();
    transfer(selectVisual(name === "Split", "r3", 1, 3), "paste");
    await check("AF", pasted);
    assert.deepEqual(cellSelection(document.activeElement), { from: 6, to: 6 });
    for (const [key, source, destination, from, to] of [
      ["z", "AF", "Look", 1, 3], ["z", original, "Look", 1, 6],
      ["y", "AF", "Look", 1, 1], ["y", "AF", pasted, 6, 6]
    ]) {
      assert.equal(press(document.activeElement, key), true);
      await check(source, destination);
      assert.deepEqual(cellSelection(document.activeElement), { from, to });
    }
  });

  test(name + ": a formatted Visual selection survives cut, paste over another selection, and undo on both peers", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "Hello", visualText: "A<strong>bc</strong>D" }]);
    const view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const field = () => document.querySelector(name === "Writer" ? ".wr-flow-visual-text" :
      '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    const { clipboard, transfer } = visualClipboard();
    const agreed = async html => {
      await Promise.resolve();
      assert.equal(hook.read().app.rows[0].visualText, html);
      assert.equal(hook.read().peer.rows[0].visualText, html);
    };
    field().focus();
    setCellSelection(field(), 1, 3);
    transfer(field(), "cut");
    assert.deepEqual(Object.fromEntries(clipboard), { "text/html": "<strong>bc</strong>", "text/plain": "bc" });
    await agreed("AD");
    setCellSelection(field(), 1, 2);
    transfer(field(), "paste");
    await agreed("A<strong>bc</strong>");
    assert.deepEqual(cellSelection(field()), { from: 3, to: 3 });
    assert.equal(press(field(), "z"), true);
    await agreed("AD");
    assert.deepEqual(cellSelection(field()), { from: 1, to: 2 });
    assert.equal(press(field(), "z"), true);
    await agreed("A<strong>bc</strong>D");
    assert.deepEqual(cellSelection(field()), { from: 1, to: 3 });
    assert.equal(show.mock.callCount(), 0);
  });

  for (const [fieldName, fieldKey, from] of [["narration", "audioText", 6], ["visual", "visualText", 5]]) {
    if (name === "Writer" && fieldName === "narration") continue;
    test(name + ": a failed clipboard write preserves the selected formatted " + fieldName, async t => {
      const source = { id: "r1", audioText: "Hello <strong>bold</strong> world", visualText: "Look <strong>bold</strong> here" };
      await enter(t, [source]);
      const view = kind.open(t);
      if (name === "Writer") view.flow.openVisual("r1");
      const field = name === "Writer" ? document.querySelector('.wr-flow-visual-text[data-id="r1"]')
        : document.querySelector('#rows .cell-editable[data-id="r1"][data-field="' + fieldKey + '"]');
      field.focus();
      setCellSelection(field, from, from + 4);
      const event = new window.Event("cut", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { setData: () => { throw new Error("clipboard write failed"); } } });
      const reportError = error => { error.preventDefault(); };
      window.addEventListener("error", reportError);
      try { field.dispatchEvent(event); } finally { window.removeEventListener("error", reportError); }
      assert.equal(hook.read().app.rows[0][fieldKey], source[fieldKey]);
      assert.equal(hook.read().peer.rows[0][fieldKey], source[fieldKey]);
      assert.deepEqual(cellSelection(field), { from, to: from + 4 });
    });
  }

  test(name + ": Visual typing and composition replay their selections without undoing peer narration", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "Hello", visualText: "Look" }]);
    const view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = () => name === "Writer" ? document.querySelector(".wr-flow-visual-text")
      : document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    const text = () => hook.read().app.rows[0].visualText;
    visual().focus();
    setCellSelection(visual(), 2);
    typeKeys(visual(), "x");
    assert.equal(text(), "Loxok");
    assert.deepEqual(cellSelection(visual()), { from: 3, to: 3 });
    setCellSelection(visual(), 1, 4);
    assert.equal(compose(visual(), "start", ""), false);
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    compose(visual(), "end", "字");
    assert.equal(text(), "L字k");
    assert.deepEqual(cellSelection(visual()), { from: 2, to: 2 });
    assert.equal(press(visual(), "z"), true);
    assert.equal(text(), "Loxok");
    assert.deepEqual(cellSelection(visual()), { from: 1, to: 4 });
    assert.equal(press(visual(), "y"), true);
    assert.equal(text(), "L字k");
    assert.deepEqual(cellSelection(visual()), { from: 2, to: 2 });
    assert.equal(app(), "YHello");
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": repeated Visual Backspace shares one undo step and replays the caret", async t => {
    const show = await enter(t), view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = () => document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    const text = () => hook.read().app.rows[0].visualText;
    visual().focus();
    setCellSelection(visual(), 3);
    for (const from of [2, 1]) assert.equal(deleteIn(visual(), visual(), from, from + 1), true);
    assert.equal(text(), "Lk");
    assert.equal(press(visual(), "z"), true);
    assert.equal(text(), "Look");
    assert.deepEqual(cellSelection(visual()), { from: 3, to: 3 });
    assert.equal(press(visual(), "y"), true);
    assert.equal(text(), "Lk");
    assert.deepEqual(cellSelection(visual()), { from: 1, to: 1 });
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Visual typing retries are quiet after a stale paint stops typing", async t => {
    const show = await enter(t), view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    visual.focus();
    setCellSelection(visual, 2);
    assert.equal(hook.nativePeer.format({ beat: "r1", cell: "visual" }, 0, 4, { kind: "plain", mark: "b", on: true }).kind, "written");
    typeKeys(visual, "x");
    assert.equal(visual.textContent, "Loxok");
    for (const key of "yz") typeKeys(visual, key);
    assert.equal(visual.textContent, "Loxok");
    assert.equal(hook.read().app.rows[0].visualText, "Look");
    assert.equal(hook.read().peer.rows[0].visualText, "<strong>Look</strong>");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
  });

  test(name + ": joined Visual text accepts typing at the start of the inherited member", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "One" }, { id: "r2", audioText: "Two", visualText: "Look" }], joined);
    const view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    visual.focus();
    setCellSelection(visual, 0);
    typeKeys(visual, "x");
    await Promise.resolve();
    const { app, peer } = hook.read();
    assert.equal(app.rows[0].visualText, "xLook");
    assert.deepEqual(app, peer);
    assert.equal(show.mock.callCount(), 0);
    assert.deepEqual(hook.leave(), { ok: true });
  });

  for (const [keys, split, writer] of [
    ["", "<em><u>XYC</u></em>", "<em><u>XYC</u></em>"],
    ["i", "<em>XY<u>C</u></em>", "<u>XY</u><em><u>C</u></em>"],
    ["u", "<u>XY</u><em><u>C</u></em>", "<em>XY<u>C</u></em>"],
    ["b", "<strong>XY</strong><em><u>C</u></em>", "<strong><em><u>XY</u></em></strong><em><u>C</u></em>"],
    ["ii", "<em><u>XYC</u></em>", "<em><u>XYC</u></em>"]
  ]) test(name + ": typing after a joined Visual break with " + (keys || "no shortcut"), async t => {
    const first = "A<strong><em>B</em></strong>", second = "<em><u>C</u></em>D";
    const show = await enter(t, [
      { id: "r1", audioText: "One", visualText: first }, { id: "r2", audioText: "Two", visualText: second }
    ], joined, undefined, true);
    const view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = () => document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    visual().focus();
    setCellSelection(visual(), 3);
    for (const key of keys) assert.equal(press(visual(), key), true);
    typeKeys(visual(), "X");
    typeKeys(visual(), "Y");
    const typed = (name === "Writer" ? writer : split) + "D";
    for (const key of [null, "z", "y"]) {
      if (key) assert.equal(press(visual(), key), true);
      await flushed();
      const { app, peer } = hook.read(), caret = key === "z" ? 3 : 5;
      assert.deepEqual(app.rows.map(r => [r.audioText, r.visualText]), [["One Two", first + "<br>" + (key === "z" ? second : typed)]]);
      assert.deepEqual(peer, app);
      assert.deepEqual(hook.nativePeer.freshSnapshot("peer"), app);
      assert.equal(document.activeElement, visual());
      assert.deepEqual(cellSelection(visual()), { from: caret, to: caret });
    }
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a peer making the next Visual letter bold keeps the pending italic shortcut", async t => {
    const first = "AB<br>", second = "<em><u>C</u></em>D";
    const show = await enter(t, [
      { id: "r1", audioText: "One", visualText: "AB" }, { id: "r2", audioText: "Two", visualText: second }
    ], joined, undefined, true);
    const view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = () => document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    visual().focus();
    setCellSelection(visual(), 3);
    assert.equal(press(visual(), "i"), true);
    const other = hook.nativePeer;
    assert.equal(other.format({ beat: "r2", cell: "visual" }, 0, 1, { kind: "plain", mark: "b", on: true }).kind, "written");
    const bold = "<strong><em><u>C</u></em></strong>D";
    const typed = name === "Writer" ? "<strong><u>X</u><em><u>C</u></em></strong>D" : "<em>X</em>" + bold;
    async function check(text, at) {
      await flushed();
      const { app, peer } = hook.read();
      assert.deepEqual(app.rows.map(r => [r.audioText, r.visualText]), [["One Two", first + text]]);
      assert.deepEqual(peer, app);
      for (const side of ["app", "peer"]) assert.deepEqual(other.freshSnapshot(side), app);
      assert.equal(document.activeElement, visual());
      assert.deepEqual(cellSelection(visual()), { from: at, to: at });
    }
    await check(bold, 3);
    typeKeys(visual(), "X");
    await check(typed, 4);
    assert.equal(press(visual(), "z"), true);
    await check(bold, 3);
    assert.equal(other.undoPeer().kind, "written");
    await check(second, 3);
    assert.equal(other.redoPeer().kind, "written");
    await check(bold, 3);
    assert.equal(press(visual(), "y"), true);
    await check(typed, 4);
    assert.equal(show.mock.callCount(), 0);
  });

  for (const line of [false, true]) test(name + ": " + (line ? "Shift+Enter" : "plain paste") + " replaces a selection after buffered typing", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "Hello" }, { id: "r2", audioText: "World" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 2);
    typeKeys(kind.surface(), "x");
    kind.caret(view, "r1", 1, 4);
    assert.equal(hook.nativePeer.type("r2", 0, "Y").kind, "written");
    compose(kind.surface(), "start", "");
    const invoke = () => {
      if (line) return press(kind.surface(), "Enter", { ctrlKey: false, shiftKey: true });
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { types: ["text/plain"], getData: () => "Z" } });
      kind.surface().dispatchEvent(event);
      return event.defaultPrevented;
    };
    assert.equal(invoke(), true);
    assert.equal(app(), "Hexllo");
    compose(kind.surface(), "end", "");
    kind.caret(view, "r1", 1, 4);
    assert.equal(invoke(), true);
    assert.equal(app(), line ? "H<br>lo" : "HZlo");
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
    assert.equal(press(document.activeElement, "z"), true);
    assert.equal(app(), "Hexllo");
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), line ? "H<br>lo" : "HZlo");
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
    assert.equal(hook.read().app.rows[1].audioText, "YWorld");
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
  });

  for (const field of ["audioText", "visualText"]) test(name + ": undo the whole replacement word in " + field, async t => {
    await enter(t, [{ id: "r1", audioText: "Near door", visualText: "Near door" }]);
    const view = kind.open(t);
    const visual = field === "visualText";
    if (visual && view) view.flow.openVisual("r1");
    const host = () => !visual ? kind.surface() : document.querySelector(view ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    if (visual) {
      host().focus();
      setCellSelection(host(), 5, 9);
    } else kind.caret(view, "r1", 5, 9);
    const check = async (text, from, to) => {
      await flushed();
      const { app, peer } = hook.read();
      assert.deepEqual(app, peer);
      assert.equal(app.rows[0][field], text);
      assert.equal(document.activeElement, host());
      if (visual) assert.deepEqual(cellSelection(host()), { from, to });
      else assert.deepEqual(kind.at(view), ["r1", from, to]);
    };
    typeKeys(host(), "w");
    await check("Near w", 6, 6);
    for (const key of "all") typeKeys(host(), key);
    await check("Near wall", 9, 9);
    assert.equal(press(host(), "z"), true);
    await check("Near door", 5, 9);
    assert.equal(press(host(), "y"), true);
    await check("Near wall", 9, 9);
  });

  test(name + ": replacing a selection across inline formatting keeps its opening marks", async t => {
    await enter(t, [{ id: "r1", audioText: "<strong>Hel</strong>lo" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 1, 4);
    typeKeys(kind.surface(), "X");
    await flushed();
    assert.equal(app(), "<strong>HX</strong>o");
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
    assert.equal(press(document.activeElement, "z"), true);
    assert.equal(app(), "<strong>Hel</strong>lo");
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), "<strong>HX</strong>o");
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
  });

  test(name + ": Replace all skips changed and deleted matches, keeps unseen matches and publishes once", async t => {
    const rows = [
      { id: "r1", audioText: "cup cup" }, { id: "r2", audioText: "cup" }, { id: "r3", audioText: "cup" },
      ...Array.from({ length: 12 }, (_, index) => ({ id: "b" + index, audioText: "cup cup" })),
      { id: "r4", audioText: "Other" }
    ];
    await enter(t, rows);
    const view = kind.open(t);
    kind.caret(view, "r1", 0);
    const field = search(t, "cup", "mug");
    assert.equal(hook.nativePeer.type("r1", 0, "cup ").kind, "written");
    assert.equal(hook.nativePeer.type("r2", 1, "X").kind, "written");
    assert.equal(hook.nativePeer.delete("r3", 0, 3).kind, "written");
    assert.equal(hook.nativePeer.type("r4", 0, "Peer ").kind, "written");
    let published = 0;
    const stop = onSessionChange(() => { published++; });
    t.after(stop);
    document.getElementById("find-replace-all").click();
    const texts = () => hook.read().app.rows.map(row => row.audioText);
    const after = ["cup mug mug", "cXup", "", ...Array(12).fill("mug mug"), "Peer Other"];
    const before = ["cup cup cup", "cXup", "", ...Array(12).fill("cup cup"), "Peer Other"];
    assert.deepEqual(texts(), after);
    assert.equal(published, 1);
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.deepEqual(texts(), before);
    assert.deepEqual(kind.at(view), ["r1", 4, 7]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.deepEqual(texts(), after);
    assert.deepEqual(kind.at(view), ["r1", 7, 7]);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
  });

  for (const all of [false, true]) {
    const button = all ? "find-replace-all" : "find-replace", label = all ? "Replace all" : "Replace";
    test(name + ": " + label + " flushes typing and is refused during composition", async t => {
      const show = await enter(t, [{ id: "r1", audioText: "cup end" }]);
      const view = kind.open(t);
      search(t, "cup", "mug");
      kind.caret(view, "r1", 7);
      compose(kind.surface(), "start", "");
      document.getElementById(button).click();
      assert.equal(app(), "cup end");
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
      compose(kind.surface(), "end", "");
      typeKeys(kind.surface(), "x");
      assert.equal(app(), "cup end");
      document.getElementById(button).click();
      assert.equal(app(), "mug endx");
      assert.equal(press(document.activeElement, "z"), true);
      assert.equal(app(), "cup endx");
      assert.equal(press(document.activeElement, "z"), true);
      assert.equal(app(), "cup end");
    });

    test(name + ": " + label + " is quiet after typing stops", async t => {
      const show = await enter(t, [{ id: "r1", audioText: "cup end" }]);
      const view = kind.open(t);
      search(t, "cup", "mug");
      kind.caret(view, "r1", 7);
      assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
      typeKeys(kind.surface(), "x");
      document.getElementById(button).click();
      assert.equal(app(), "cup end");
      assert.equal(peer(), "Ycup end");
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
    });
  }
}

test("Split: removing a beat with a simultaneous peer insertion preserves the peer letters and undoes the removal", async t => {
  const show = await enter(t, twoBeats);
  const remove = () => menuItem("r1", "delete-row").click();
  views.Split.caret(null, "r1", 2);
  hook.nativePeer.hold();
  remove();
  assert.equal(app(), "Hello");
  remove();
  assert.deepEqual(hook.read().app.rows.map(row => row.id), ["r2"]);
  assert.equal(hook.nativePeer.type("r1", 2, "Y").kind, "written");
  hook.nativePeer.deliver();
  await Promise.resolve();
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(hook.read().app.rows.map(row => [row.id, row.audioText]), [["r1", "Y"], ["r2", "World"]]);
  assert.equal(cell("r1").textContent, "Y");
  assert.equal(cell("r2").textContent, "World");
  assert.equal(press(cell("r2"), "z"), true);
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["HeYllo", "World"]);
  assert.equal(views.Split.at(null)?.[0], "r1");
  await Promise.resolve();
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.equal(show.mock.callCount(), 0);
});

test("Split: scene controls add, rename and remove one heading in three undo steps", async t => {
  const show = await enter(t, twoBeats);
  const name = value => {
    const field = document.querySelector(".section-rename input");
    field.value = value;
    field.form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  };
  menuItem("r2", "add-section").click();
  name("Scene");
  const added = hook.read().app.sections[0];
  assert.equal(added.firstSceneId, "r2");
  const header = () => document.querySelector('.section-header[data-section-id="' + added.id + '"]');
  assert.equal(header().querySelector(".section-name").textContent, "Scene");
  header().querySelector('[data-section-action="rename"]').click();
  name("Changed");
  assert.equal(hook.read().app.sections[0].name, "Changed");
  header().querySelector('[data-section-action="remove"]').click();
  assert.equal(header(), null);
  assert.equal(hook.read().app.sections?.length ?? 0, 0);
  views.Split.caret(null, "r2", 0);
  assert.equal(press(cell("r2"), "z"), true);
  assert.equal(hook.read().app.sections[0].name, "Changed");
  assert.equal(press(cell("r2"), "z"), true);
  assert.deepEqual(hook.read().app.sections, [added]);
  assert.equal(press(cell("r2"), "z"), true);
  assert.equal(hook.read().app.sections?.length ?? 0, 0);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

test("Writer: renaming and removing a heading replay the heading caret", async t => {
  const show = await enter(t, twoBeats, undefined, [{ id: "section", name: "Scene", firstSceneId: "r2" }]);
  const view = writer(t), heading = () => root().querySelector(".wr-heading");
  const at = offset => ({ kind: "heading", sceneId: "section", offset });
  view.flow.place({ anchor: at(5), head: at(5) });
  typeKeys(root(), " two");
  assert.equal(heading().textContent, "Scene two");
  assert.equal(hook.read().app.sections[0].name, "Scene two");
  assert.deepEqual(view.flow.selection().head, at(9));
  view.flow.place({ anchor: at(0), head: at(0) });
  assert.equal(press(root(), "Backspace", { ctrlKey: false }), true);
  assert.equal(heading(), null);
  assert.equal(press(root(), "z"), true);
  assert.equal(heading().textContent, "Scene two");
  assert.deepEqual(view.flow.selection().head, at(0));
  assert.equal(press(root(), "z"), true);
  assert.equal(heading().textContent, "Scene tw");
  assert.deepEqual(view.flow.selection().head, at(8));
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

test("Writer: a peer insertion inside the selected words stops composition after a pending deletion", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "abcdef" }]), view = writer(t);
  view.caret("r1", 3);
  assert.equal(deleteIn(root(), beat(), 2, 3), true);
  view.caret("r1", 4, 2);
  assert.equal(hook.nativePeer.type("r1", 4, "X").kind, "written");
  const refused = compose(root(), "start", "");
  if (!refused) compose(root(), "end", "Q");
  await flushed();
  assert.deepEqual([app(), peer()], ["abdXef", "abdXef"]);
  assert.equal(refused, true);
  assert.equal(show.mock.callCount(), 1);
  assert.equal(press(root(), "z"), true);
  await flushed();
  assert.deepEqual([app(), peer()], ["abcdXef", "abcdXef"]);
});

test("Split: composition can restart at the rebased caret when a peer prefix replaces the editor", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "abcdef" }]);
  const original = cell();
  original.focus();
  setCellSelection(original, 3, 3);
  assert.equal(deleteIn(original, original, 2, 3), true);
  assert.equal(hook.nativePeer.type("r1", 0, "Pre ").kind, "written");
  assert.equal(compose(original, "start", ""), true);
  assert.equal(original.isConnected, false);
  await flushed();
  assert.deepEqual([app(), peer()], ["Pre abdef", "Pre abdef"]);
  assert.deepEqual(cellSelection(cell()), { from: 6, to: 6 });
  assert.equal(show.mock.callCount(), 1);
  assert.equal(compose(cell(), "start", ""), false);
  cell().firstChild.insertData(6, "Q");
  compose(cell(), "end", "Q");
  await flushed();
  assert.deepEqual([app(), peer()], ["Pre abQdef", "Pre abQdef"]);
  assert.deepEqual(cellSelection(cell()), { from: 7, to: 7 });
  assert.equal(show.mock.callCount(), 1);
});

for (const direction of ["Forward", "Backward"]) for (const selected of [false, true]) {
  test("Writer: composition after a pending " + direction + " delete tracks a peer prefix, selection " + selected, async t => {
    const show = await enter(t, [{ id: "r1", audioText: "abcdef" }]), view = writer(t);
    view.caret("r1", direction === "Backward" ? 3 : 2);
    assert.equal(deleteIn(root(), beat(), 2, 3, direction), true);
    assert.equal(beat().textContent, "abdef");
    if (selected) view.caret("r1", 4, 3);
    assert.equal(hook.nativePeer.type("r1", 0, "Pre ").kind, "written");
    assert.equal(compose(root(), "start", ""), false);
    assert.deepEqual(view.at(), selected ? ["r1", 8, 7] : ["r1", 6, 6]);
    const text = "\u5b57", range = document.getSelection().getRangeAt(0), inserted = document.createTextNode(text);
    range.deleteContents();
    range.insertNode(inserted);
    document.getSelection().collapse(inserted, 1);
    compose(root(), "update", text);
    root().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true, data: text }));
    compose(root(), "end", text);
    await flushed();
    const expected = selected ? "Pre abd" + text + "f" : "Pre ab" + text + "def";
    const caret = selected ? 8 : 7;
    assert.deepEqual([app(), peer()], [expected, expected]);
    assert.deepEqual(view.at(), ["r1", caret, caret]);
    assert.equal(press(root(), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["Pre abdef", "Pre abdef"]);
    assert.deepEqual(view.at(), selected ? ["r1", 8, 7] : ["r1", 6, 6]);
    assert.equal(press(root(), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["Pre abcdef", "Pre abcdef"]);
    assert.equal(press(root(), "y"), true);
    assert.equal(press(root(), "y"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [expected, expected]);
    assert.deepEqual(view.at(), ["r1", caret, caret]);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Writer: heading composition commits once, survives peer typing, and cancels without an edit", async t => {
  const show = await enter(t, twoBeats, undefined, [{ id: "section", name: "Scene", firstSceneId: "r2" }]);
  const view = writer(t), at = offset => ({ kind: "heading", sceneId: "section", offset });
  const composition = (type, data = "") => root().dispatchEvent(new window.CompositionEvent(type, { bubbles: true, data }));
  const shown = () => root().querySelector(".wr-heading");
  view.flow.place({ anchor: at(1), head: at(3) });
  composition("compositionstart");
  shown().textContent = "SIMEne";
  composition("compositionupdate", "IME");
  assert.equal(hook.read().app.sections[0].name, "Scene");
  assert.equal(hook.nativePeer.type("r1", 0, "!").kind, "written");
  composition("compositionend", "IME");
  await flushed();
  assert.equal(hook.read().app.sections[0].name, "SIMEne");
  assert.equal(hook.read().peer.sections[0].name, "SIMEne");
  assert.equal(shown().textContent, "SIMEne");
  assert.deepEqual(view.flow.selection(), { anchor: at(4), head: at(4) });
  assert.equal(press(root(), "z"), true);
  assert.equal(shown().textContent, "Scene");
  assert.deepEqual(view.flow.selection(), { anchor: at(1), head: at(3) });
  composition("compositionstart");
  shown().textContent = "Sdraftne";
  composition("compositionend");
  assert.equal(shown().textContent, "Scene");
  assert.deepEqual(view.flow.selection(), { anchor: at(1), head: at(3) });
  assert.equal(app(), "!Hello");
  assert.equal(show.mock.callCount(), 0);
});

test("Writer: a stale heading cannot supply the range for a rename", async t => {
  const show = await enter(t, twoBeats, undefined, [{ id: "section", name: "Scene", firstSceneId: "r2" }]);
  const view = writer(t);
  const heading = root().querySelector(".wr-heading");
  heading.textContent = "Stale";
  const at = { kind: "heading", sceneId: "section", offset: 2 };
  view.flow.place({ anchor: at, head: at });
  const before = hook.read();
  assert.equal(beforeInput(root(), "insertText", "X"), true);
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
});

test("Split: Visual Ctrl+Enter matches standalone and replays its selection", async t => {
  const visual = id => document.querySelector('#rows .cell-editable[data-id="' + id + '"][data-field="visualText"]');
  const insert = () => {
    const prior = visual("r1");
    prior.focus();
    setCellSelection(prior, 1, 3);
    assert.equal(press(prior, "Enter"), true);
  };
  const at = id => {
    const target = visual(id), selection = cellSelection(target);
    assert.equal(document.activeElement, target);
    return [id, selection.from, selection.to];
  };
  const original = ["r1"], rows = [{ id: "r1", audioText: "Hello", visualText: "Look" }];
  adoptReplacement(migrateRows({ title: "Standalone Visual", rows }));
  insert();
  const local = documentReader.current();
  const expected = insertSnapshot(local, original, at(local.rows[1].id));
  const show = await enter(t, rows);
  insert();
  const [, created] = rowOrder();
  assert.deepEqual(insertSnapshot(hook.read().app, original, at(created)), expected);
  assert.equal(press(visual(created), "z"), true);
  assert.deepEqual(rowOrder(), original);
  assert.deepEqual(at("r1"), ["r1", 1, 3]);
  assert.equal(press(visual("r1"), "y"), true);
  assert.deepEqual(insertSnapshot(hook.read().app, original, at(created)), expected);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

const threeBeats = () => [...twoBeats, { id: "r3", audioText: "Again" }];
const fourBeats = () => [...threeBeats(), { id: "r4", audioText: "Last" }];
const rowOrder = () => hook.read().app.rows.map(row => row.id);

async function keepAdjacentAfterPeerMove(t, open, move) {
  const show = await enter(t, fourBeats()), view = open(t);
  assert.equal(hook.nativePeer.moveBeat("r3", null).kind, "written");
  assert.deepEqual(rowOrder(), ["r1", "r2", "r3", "r4"]);
  move(view);
  await Promise.resolve();
  assert.deepEqual(rowOrder(), ["r2", "r1", "r4", "r3"]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
}

test("Split: the move-down menu accepts the same neighbour after an unseen peer move", t => {
  return keepAdjacentAfterPeerMove(t, views.Split.open, () => {
    menuItem("r1", "move-down").click();
  });
});

test("Split: move-down and a row drag use native history", async t => {
  const show = await enter(t, threeBeats());
  menuItem("r1", "move-down").click();
  assert.deepEqual(rowOrder(), ["r2", "r1", "r3"]);
  dragBeat("r2", "r3");
  assert.deepEqual(rowOrder(), ["r1", "r3", "r2"]);
  views.Split.caret(null, "r1", 0);
  assert.equal(press(cell(), "z"), true);
  assert.deepEqual(rowOrder(), ["r2", "r1", "r3"]);
  assert.equal(press(document.activeElement, "z"), true);
  assert.deepEqual(rowOrder(), ["r1", "r2", "r3"]);
  assert.equal(show.mock.callCount(), 0);
});

function dragBeat(source, destination) {
  const row = document.querySelector('#rows .row[data-id="' + source + '"]');
  const drag = (target, type, clientY = 0) => target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientY }));
  row.setAttribute("draggable", "true");
  drag(row, "dragstart");
  drag(cell(destination), "dragover", 200);
  drag(cell(destination), "drop", 200);
}

for (const [route, move] of [
  ["menu move", () => menuItem("r1", "move-down").click()],
  ["drag", () => dragBeat("r1", "r2")]
]) test("Split: a " + route + " refuses an unseen change to its destination", async t => {
  const show = await enter(t, threeBeats());
  assert.equal(hook.nativePeer.moveBeat("r2", null).kind, "written");
  move();
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
  await Promise.resolve();
  assert.deepEqual(rowOrder(), ["r1", "r3", "r2"]);
  assert.deepEqual(hook.read().peer, hook.read().app);
});

const twoScenes = () => [{ id: "s1", name: "One", firstSceneId: "r1" }, { id: "s2", name: "Two", firstSceneId: "r3" }];
const sceneOrder = (doc = hook.read().app) => doc.rows.flatMap(row =>
  [...(doc.sections ?? []).filter(scene => scene.firstSceneId === row.id).map(scene => "#" + scene.id), row.id]);
const sceneMenu = (id, action) => () => document.querySelector('.section-header[data-section-id="' + id + '"] [data-section-action="' + action + '"]').click();

function dragScene(source, destination, clientY) {
  const grip = document.querySelector('.section-header[data-section-id="' + source + '"] .section-grip');
  const target = destination === null ? document.querySelector(".add-row-bar")
    : document.querySelector('.section-header[data-section-id="' + destination + '"]');
  const drag = (node, type) => node.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientY }));
  const request = globalThis.requestAnimationFrame, cancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  try {
    drag(grip, "dragstart");
    assert.equal(drag(target, "dragover"), false);
    assert.equal(drag(target, "drop"), false);
  } finally {
    drag(grip, "dragend");
    globalThis.requestAnimationFrame = request;
    globalThis.cancelAnimationFrame = cancel;
  }
}

for (const [route, move, moved] of [
  ["menu Up", sceneMenu("s2", "up"), ["#s2", "r3", "r4", "#s1", "r1", "r2"]],
  ["menu Down", sceneMenu("s1", "down"), ["#s2", "r3", "r4", "#s1", "r1", "r2"]],
  ["drag above", () => dragScene("s2", "s1", -1), ["#s2", "r3", "r4", "#s1", "r1", "r2"]],
  ["drag below", () => dragScene("s1", null, 200), ["#s2", "r3", "r4", "#s1", "r1", "r2"]]
]) test("Split: a scene " + route + " moves the heading and its beats as in standalone, in one native undo step", async t => {
  adoptReplacement(migrateRows({ schema: 2, title: "Standalone scenes", rows: fourBeats(), sections: twoScenes() }));
  move();
  const standalone = documentReader.current();
  assert.deepEqual(sceneOrder(standalone), moved);
  const show = await enter(t, fourBeats(), undefined, twoScenes());
  const original = hook.read().app;
  move();
  assert.deepEqual(sceneOrder(), moved);
  assert.deepEqual(hook.read().app.sections, standalone.sections);
  assert.deepEqual(hook.read().app.rows.map(row => [row.id, row.audioText, row.paragraphStart]),
    standalone.rows.map(row => [row.id, row.audioText, row.paragraphStart]));
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  views.Split.caret(null, "r1", 0);
  assert.equal(press(cell(), "z"), true);
  assert.deepEqual(sceneOrder(), sceneOrder(original));
  assert.equal(press(cell(), "y"), true);
  assert.deepEqual(sceneOrder(), moved);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

test("Split: a scene move carries a co-writer's beat added before the press; one added at the same moment stays where it was added", async t => {
  const show = await enter(t, fourBeats(), undefined, twoScenes());
  assert.equal(hook.nativePeer.split("r4", 2).kind, "written");
  await Promise.resolve();
  const [added] = rowOrder().filter(id => !/^r\d$/.test(id));
  assert.ok(added);
  hook.nativePeer.hold();
  assert.equal(hook.nativePeer.split("r3", 2).kind, "written");
  sceneMenu("s2", "up")();
  hook.nativePeer.deliver();
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  const order = sceneOrder(), [held] = rowOrder().filter(id => !/^r\d$/.test(id) && id !== added);
  assert.ok(held);
  assert.deepEqual(order, ["#s2", "r3", "r4", added, "#s1", "r1", "r2", held]);
  assert.equal(show.mock.callCount(), 0);
});

test("Split: a scene move and a co-writer's beat move out of it keep the beat once on both copies", async t => {
  const show = await enter(t, fourBeats(), undefined, twoScenes());
  hook.nativePeer.hold();
  assert.equal(hook.nativePeer.moveBeat("r4", { kind: "heading", id: "s2" }).kind, "written");
  sceneMenu("s2", "up")();
  hook.nativePeer.deliver();
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.deepEqual(sceneOrder().filter(id => id !== "r4"), ["#s2", "r3", "#s1", "r1", "r2"]);
  assert.deepEqual(rowOrder().toSorted(), ["r1", "r2", "r3", "r4"]);
  assert.equal(show.mock.callCount(), 0);
});

test("Split: a scene move refuses an unseen change to its destination and moves once the change is shown", async t => {
  const show = await enter(t, fourBeats(), undefined, twoScenes());
  assert.equal(hook.nativePeer.moveBeat("r4", { kind: "heading", id: "s2" }).kind, "written");
  sceneMenu("s1", "down")();
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
  await Promise.resolve();
  assert.deepEqual(sceneOrder(), ["#s1", "r1", "r2", "r4", "#s2", "r3"]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  sceneMenu("s1", "down")();
  assert.deepEqual(sceneOrder(), ["#s2", "r3", "#s1", "r1", "r2", "r4"]);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 1);
});

test("Writer: Alt+Down with a cross-beat selection in standalone", t => {
  adoptReplacement(migrateRows({ schema: 2, title: "Standalone script", rows: threeBeats() }));
  const view = writer(t);
  const range = { anchor: { kind: "beat", rowId: "r1", offset: 1 }, head: { kind: "beat", rowId: "r2", offset: 2 } };
  view.flow.place(range);
  assert.equal(press(root(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
  assert.deepEqual(rowOrder(), ["r1", "r3", "r2"]);
  assert.deepEqual(view.flow.selection(), range);
});

for (const [key, anchor, head, moved] of [
  ["ArrowDown", "r1", "r2", ["r1", "r3", "r2"]],
  ["ArrowUp", "r2", "r1", ["r1", "r3", "r2"]]
]) {
  test("Writer: Alt+" + key + " moves the head's beat and replays both ends through peer typing and history", async t => {
    const rows = threeBeats();
    if (key === "ArrowUp") rows.unshift(rows.pop());
    const show = await enter(t, rows), view = writer(t);
    const original = rows.map(row => row.id);
    let repaints = 0;
    t.after(liveSession().subscribe(change => {
      if (change.changes.rowsMoved) {
        repaints++;
        document.getSelection().removeAllRanges();
      }
    }));
    const place = (a, h) => {
      const from = posToDom(beat(anchor), a), to = posToDom(beat(head), h);
      document.getSelection().setBaseAndExtent(from.node, from.offset, to.node, to.offset);
      document.dispatchEvent(new window.Event("selectionchange"));
    };
    const check = async (order, a, h, count) => {
      assert.deepEqual(rowOrder(), order);
      assert.equal(repaints, count);
      assert.equal(document.activeElement, root());
      const selection = document.getSelection();
      assert.equal(selection.rangeCount, 1);
      assert.equal(domToPos(beat(anchor), selection.anchorNode, selection.anchorOffset), a);
      assert.equal(domToPos(beat(head), selection.focusNode, selection.focusOffset), h);
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    };
    view.caret(anchor, 1);
    typeKeys(root(), "X");
    place(2, 2);
    assert.equal(hook.nativePeer.type(anchor, 0, "!").kind, "written");
    assert.equal(hook.nativePeer.type(head, 0, "?").kind, "written");
    assert.equal(press(root(), key, { altKey: true, ctrlKey: false }), true);
    await check(moved, 3, 3, 1);
    assert.equal(hook.nativePeer.type(head, 0, "+").kind, "written");
    await Promise.resolve();
    view.caret("r3", 1);
    assert.equal(press(root(), "z"), true);
    await check(original, 3, 4, 2);
    view.caret("r3", 1);
    assert.equal(press(root(), "y"), true);
    await check(moved, 3, 4, 3);
    assert.equal(show.mock.callCount(), 0);
  });
}

for (const endpoint of ["anchor", "head"]) {
  test("Writer: a pending peer insertion in repeated text rebases the cross-beat " + endpoint, async t => {
    const rows = threeBeats();
    rows[1] = { ...rows[1], audioText: "aaaaa" };
    const show = await enter(t, rows), view = writer(t);
    const [anchor, head, moved] = endpoint === "anchor"
      ? ["r2", "r1", ["r2", "r1", "r3"]]
      : ["r1", "r2", ["r1", "r3", "r2"]];
    const check = (order, editedOffset) => {
      const live = document.getSelection();
      assert.deepEqual(rowOrder(), order);
      assert.equal(live.rangeCount, 1);
      assert.equal(domToPos(beat(anchor), live.anchorNode, live.anchorOffset), endpoint === "anchor" ? editedOffset : 2);
      assert.equal(domToPos(beat(head), live.focusNode, live.focusOffset), endpoint === "head" ? editedOffset : 2);
    };
    view.caret("r1", 1);
    typeKeys(root(), "X");
    const from = posToDom(beat(anchor), 2), to = posToDom(beat(head), 2);
    document.getSelection().setBaseAndExtent(from.node, from.offset, to.node, to.offset);
    document.dispatchEvent(new window.Event("selectionchange"));
    assert.equal(hook.nativePeer.type("r2", 0, "a").kind, "written");
    assert.equal(app(1), "aaaaa");
    assert.equal(press(root(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
    check(moved, 3);
    assert.equal(hook.nativePeer.type("r2", 0, "a").kind, "written");
    await Promise.resolve();
    view.caret("r3", 1);
    assert.equal(press(root(), "z"), true);
    check(["r1", "r2", "r3"], 4);
    view.caret("r3", 1);
    assert.equal(press(root(), "y"), true);
    check(moved, 4);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Writer: a cross-beat move with untracked peer paint leaves the selection and draft untouched", async t => {
  const rows = threeBeats();
  rows[1] = { ...rows[1], audioText: "aaaaa" };
  const show = await enter(t, rows), view = writer(t);
  view.caret("r1", 1);
  typeKeys(root(), "X");
  assert.equal(hook.nativePeer.type("r2", 0, "a").kind, "written");
  const from = posToDom(beat("r1"), 2), to = posToDom(beat("r2"), 2), live = document.getSelection();
  live.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
  document.dispatchEvent(new window.Event("selectionchange"));
  assert.equal(press(root(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
  assert.deepEqual(rowOrder(), ["r1", "r2", "r3"]);
  assert.deepEqual([live.anchorNode, live.anchorOffset, live.focusNode, live.focusOffset], [from.node, from.offset, to.node, to.offset]);
  assert.deepEqual([app(0), app(1), peer(0), peer(1)], ["Hello", "aaaaa", "Hello", "aaaaaa"]);
  assert.equal(beat("r1").textContent.replace(/\u200b/g, ""), "HXello");
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
});

function selectAcrossWriter(view) {
  view.flow.place({ anchor: { kind: "beat", rowId: "r1", offset: 2 }, head: { kind: "beat", rowId: "r2", offset: 2 } });
  document.dispatchEvent(new window.Event("selectionchange"));
}

test("Writer: a cross-beat selection without a draft retains no narration paint", async t => {
  await enter(t, threeBeats());
  const view = writer(t), paint = t.mock.method(NativeScriptReader.prototype, "narrationPaint");
  selectAcrossWriter(view);
  assert.equal(hook.nativePeer.type("r3", 0, "x").kind, "written");
  assert.deepEqual(paint.mock.calls.filter(call => call.arguments[1]).map(call => call.arguments[0]), []);
  await Promise.resolve();
  assert.equal(press(root(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
  assert.deepEqual(rowOrder(), ["r1", "r3", "r2"]);
  assert.deepEqual(paint.mock.calls.filter(call => call.arguments[1]).map(call => call.arguments[0]), []);
});

test("Writer: focusing Close drops the cross-beat paint before the draft settles", async t => {
  await enter(t, threeBeats(), undefined, undefined, false, { legacy: true });
  const view = writer(t), paint = t.mock.method(NativeScriptReader.prototype, "narrationPaint");
  view.caret("r1", 1);
  typeKeys(root(), "X");
  selectAcrossWriter(view);
  const close = document.getElementById("wr-close");
  close.focus();
  assert.equal(document.activeElement, close);
  assert.equal(hook.nativePeer.type("r3", 0, "x").kind, "written");
  assert.deepEqual(paint.mock.calls.filter(call => call.arguments[1]).map(call => call.arguments[0]), ["r1"]);
  await Promise.resolve();
  assert.equal(app(), "HXello");
});

test("Native Split attaches no move paint listener and Writer removes its listener on close", async t => {
  const added = t.mock.method(document, "addEventListener"), removed = t.mock.method(document, "removeEventListener");
  const moveListeners = spy => spy.mock.calls.filter(call => call.arguments[0] === "selectionchange"
    && call.arguments[1].name === "trackMovePaint").map(call => call.arguments[1]);
  await enter(t, threeBeats());
  assert.deepEqual(moveListeners(added), []);
  writer(t);
  const [listener] = moveListeners(added);
  assert.equal(moveListeners(added).length, 1);
  writerControls().closeWriter();
  assert.deepEqual(moveListeners(removed), [listener]);
});

function insertSnapshot(doc, original, selection) {
  const key = id => original.includes(id) ? id : "blank";
  return {
    rows: doc.rows.map(row => [key(row.id), row.audioText, row.visualText, row.status, !!row.paragraphStart]),
    sections: doc.sections?.map(scene => [scene.id, key(scene.firstSceneId)]),
    selection: selection && [key(selection[0]), selection[1], selection[2]]
  };
}

const sceneEdges = [{ id: "s1", name: "First", firstSceneId: "r2" }, { id: "s2", name: "Second", firstSceneId: "r4" }];

for (const [name, id, offset, keys, index, stays] of [
  ["Split", "r3", 2, {}, 3, false],
  ["Split", "r3", 2, { ctrlKey: false, metaKey: true, shiftKey: true }, 3, false],
  ["Writer", "r2", 0, { ctrlKey: false }, 1, true],
  ["Writer", "r2", 0, {}, 1, true],
  ["Writer", "r3", 5, { ctrlKey: false, metaKey: true, shiftKey: true }, 3, false],
  ["Writer", "r3", 0, {}, 3, false]
]) {
  const visualOnly = name === "Writer" && id === "r3" && offset === 0;
  test(name + ": Enter insertion matches standalone " + id + " at " + offset + " " + JSON.stringify(keys), async t => {
    const rows = structuredClone(fourBeats());
    rows[1].paragraphStart = true;
    if (visualOnly) { rows[2].audioText = ""; rows[2].visualText = "Look"; }
    const original = rows.map(row => row.id), kind = views[name];
    adoptReplacement(migrateRows({ title: "Standalone script", rows, sections: sceneEdges, paragraphsDecided: true }));
    const local = kind.open(t);
    kind.caret(local, id, offset);
    assert.equal(press(kind.surface(id), "Enter", keys), true);
    const expected = insertSnapshot(documentReader.current(), original, kind.at(local, documentReader.current().rows[stays ? index + 1 : index].id));
    assert.equal(expected.rows[index][0], "blank");
    if (name === "Writer") writerControls().closeWriter();
    const show = await enter(t, rows, undefined, sceneEdges), view = kind.open(t);
    kind.caret(view, id, offset);
    const before = insertSnapshot(hook.read().app, original, kind.at(view, id));
    assert.equal(press(kind.surface(id), "Enter", keys), true);
    const created = rowOrder()[index], landing = stays ? id : created;
    assert.deepEqual(insertSnapshot(hook.read().app, original, kind.at(view, landing)), expected);
    assert.equal(press(kind.surface(landing), "z"), true);
    assert.deepEqual(insertSnapshot(hook.read().app, original, kind.at(view, id)), before);
    assert.equal(press(kind.surface(id), "y"), true);
    assert.deepEqual(insertSnapshot(hook.read().app, original, kind.at(view, landing)), expected);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Split: clicking Insert beat keeps menu focus and records the narration selection for undo and redo", async t => {
  const kind = views.Split, original = ["r1", "r2"];
  const menu = () => document.querySelector('#rows .row-more[data-id="r1"]');
  const mouseClick = button => {
    button.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true }));
    button.focus();
    button.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 1 }));
  };
  const choose = () => {
    mouseClick(menu());
    const insert = document.querySelector('#rows .row-menu:not([hidden]) [data-action="insert-below"][data-id="r1"]');
    assert.equal(insert.textContent.trim(), "Insert beat");
    mouseClick(insert);
    assert.equal(document.activeElement, insert);
    return insert;
  };
  adoptReplacement(migrateRows({ title: "Standalone script", rows: twoBeats }));
  kind.caret(null, "r1", 1, 3);
  choose();
  const expected = insertSnapshot(documentReader.current(), original, null);
  const selected = document.getSelection().toString();
  mouseClick(menu());
  const show = await enter(t, twoBeats);
  kind.caret(null, "r1", 1, 3);
  const insert = choose();
  assert.deepEqual(insertSnapshot(hook.read().app, original, null), expected);
  assert.equal(document.getSelection().toString(), selected);
  insert.blur();
  assert.equal(press(document.body, "z"), true);
  assert.deepEqual(rowOrder(), original);
  assert.deepEqual(kind.at(null), ["r1", 1, 3]);
  assert.equal(document.getSelection().toString(), "el");
  assert.equal(press(cell(), "y"), true);
  assert.deepEqual(kind.at(null), ["r1", 1, 3]);
  assert.deepEqual(insertSnapshot(hook.read().app, original, null), expected);
  assert.equal(show.mock.callCount(), 0);
});

for (const atTop of [false, true]) {
  test("Writer: Enter at a heading start matches standalone " + (atTop ? "at the top" : "before a later heading"), async t => {
    const rows = atTop ? [{ id: "r1", audioText: "Hello" }] : twoBeats;
    const sections = [{ id: "s1", name: "Scene", firstSceneId: atTop ? "r1" : "r2" }];
    const original = rows.map(row => row.id), point = { kind: "heading", sceneId: "s1", offset: 0 };
    adoptReplacement(migrateRows({ title: "Standalone heading", rows, sections, paragraphsDecided: true }));
    const local = writer(t);
    local.flow.place({ anchor: point, head: point });
    assert.equal(press(root(), "Enter", { ctrlKey: false }), true);
    const expected = insertSnapshot(documentReader.current(), original, local.at());
    assert.equal(expected.rows[atTop ? 0 : 1][0], "blank");
    assert.equal(expected.sections[0][1], sections[0].firstSceneId);
    writerControls().closeWriter();
    const show = await enter(t, rows, undefined, sections), view = writer(t);
    view.flow.place({ anchor: point, head: point });
    assert.equal(press(root(), "Enter", { ctrlKey: false }), true);
    assert.deepEqual(insertSnapshot(hook.read().app, original, view.at()), expected);
    assert.equal(press(root(), "z"), true);
    assert.deepEqual(rowOrder(), original);
    assert.deepEqual(view.flow.selection().head, point);
    assert.equal(press(root(), "y"), true);
    assert.deepEqual(insertSnapshot(hook.read().app, original, view.at()), expected);
    assert.equal(show.mock.callCount(), 0);
  });
}

for (const [from, to] of [[0, 2], [3, 5]]) {
  test("Writer: Enter over a selection inserts an adjacent blank as one edit " + from, async t => {
    adoptReplacement(migrateRows({ title: "Standalone selection", rows: twoBeats, paragraphsDecided: true }));
    const local = writer(t);
    local.caret("r1", from, to);
    assert.equal(press(root(), "Enter", { ctrlKey: false }), true);
    const original = ["r1", "r2"], expected = insertSnapshot(documentReader.current(), original, local.at());
    assert.deepEqual(expected.rows.map(row => row[1]), from === 0 ? ["", "llo", "World"] : ["Hel", "", "World"]);
    writerControls().closeWriter();
    const show = await enter(t, twoBeats), view = writer(t);
    view.caret("r1", from, to);
    assert.equal(press(root(), "Enter", { ctrlKey: false }), true);
    assert.deepEqual(insertSnapshot(hook.read().app, original, view.at()), expected);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(press(root(), "z"), true);
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Hello", "World"]);
    assert.deepEqual(view.at(), ["r1", from, to]);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Writer: a co-writer's text in the next beat survives starting and undoing a paragraph", async t => {
  const show = await enter(t, twoBeats), native = writer(t);
  native.caret("r1", 5);
  assert.equal(markdownEnter(), true);
  const blank = hook.read().app.rows[1].id;
  await Promise.resolve();
  assert.equal(hook.nativePeer.type("r2", 0, "New ").kind, "written");
  await Promise.resolve();
  native.caret(blank, 0);
  assert.equal(markdownEnter(), true);
  await Promise.resolve();
  assert.deepEqual(hook.read().app.rows.map(row => [row.id, row.audioText, !!row.paragraphStart]),
    [["r1", "Hello", false], ["r2", "New World", true]]);
  assert.deepEqual(native.at(), ["r2", 0, 0]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(press(root(), "z"), true);
  await Promise.resolve();
  assert.deepEqual(rowOrder(), ["r1", blank, "r2"]);
  assert.equal(hook.read().app.rows[2].audioText, "New World");
  assert.deepEqual(native.at(), [blank, 0, 0]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

for (const backward of [true, false]) for (const upgraded of [true, false]) {
  const key = backward ? "Backspace" : "Delete";
  test("Writer: " + key + " clears a paragraph break without joining the beats" + (upgraded ? " after upgrade" : ""), async t => {
    const rows = [{ id: "r1", audioText: "Hello" }, { id: "r2", audioText: "World", paragraphStart: true, visualText: "Lamp" }];
    const show = await enter(t, rows, undefined, undefined, upgraded), view = writer(t);
    const id = backward ? "r2" : "r1", offset = backward ? 0 : 5;
    const check = async (paragraph, text) => {
      await Promise.resolve();
      const { app, peer } = hook.read();
      assert.deepEqual(peer, app);
      assert.deepEqual(app.rows.map(row => [row.id, row.audioText, row.visualText, !!row.paragraphStart]),
        [["r1", "Hello", "", false], ["r2", text, "Lamp", paragraph]]);
      assert.deepEqual(view.at(), [id, offset, offset]);
    };
    view.caret(id, offset);
    await check(true, "World");
    if (upgraded) assert.equal(press(root(), key, { ctrlKey: false }), true);
    else assert.equal(beforeInput(root(), backward ? "deleteContentBackward" : "deleteContentForward"), true);
    await check(false, "World");
    assert.equal(hook.nativePeer.type("r2", 5, "!").kind, "written");
    await Promise.resolve();
    assert.equal(press(root(), "z"), true);
    await check(true, "World!");
    assert.equal(press(root(), "y"), true);
    await check(false, "World!");
    assert.equal(show.mock.callCount(), 0);
  });
}

for (const repeatEnter of [true, false]) {
  test("Writer: " + (repeatEnter ? "second Enter between beats starts the following paragraph as in standalone" : "Enter over Wo deletes and starts a paragraph as in standalone"), async t => {
    adoptReplacement(migrateRows({ title: "Standalone paragraph", rows: twoBeats, paragraphsDecided: true }));
    const local = writer(t);
    const enterKey = () => assert.equal(press(root(), "Enter", { ctrlKey: false }), true);
    if (repeatEnter) {
      local.caret("r1", 5);
      enterKey();
      assert.deepEqual(documentReader.current().rows.map(row => row.audioText), ["Hello", "", "World"]);
    } else local.caret("r2", 0, 2);
    enterKey();
    assert.deepEqual(documentReader.current().rows.map(row => [row.id, row.audioText, !!row.paragraphStart]), [
      ["r1", "Hello", false], ["r2", repeatEnter ? "World" : "rld", true]
    ]);
    assert.deepEqual(local.at(), ["r2", 0, 0]);
    writerControls().closeWriter();

    const show = await enter(t, twoBeats), native = writer(t);
    const snapshot = () => hook.read().app.rows.map(row => [row.id, row.audioText, !!row.paragraphStart]);
    if (repeatEnter) {
      native.caret("r1", 5);
      enterKey();
      const first = hook.read().app.rows[1].id;
      assert.deepEqual(snapshot(), [["r1", "Hello", false], [first, "", false], ["r2", "World", false]]);
      assert.deepEqual(native.at(), [first, 0, 0]);
    } else native.caret("r2", 0, 2);
    const before = hook.read().app, selection = native.at();
    enterKey();
    assert.deepEqual(snapshot(), [["r1", "Hello", false], ["r2", repeatEnter ? "World" : "rld", true]]);
    assert.deepEqual(native.at(), ["r2", 0, 0]);
    assert.equal(document.activeElement, root());
    const after = hook.read().app;
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, after);
    assert.equal(press(root(), "z"), true);
    if (repeatEnter) assert.deepEqual(hook.read().app, before);
    else {
      assert.deepEqual(insertSnapshot(hook.read().app, ["r1", "r2"], native.at()), insertSnapshot(before, ["r1", "r2"], selection));
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
    assert.deepEqual(native.at(), selection);
    assert.equal(document.getSelection().toString(), repeatEnter ? "" : "Wo");
    assert.equal(press(root(), "y"), true);
    assert.deepEqual(hook.read().app, after);
    assert.deepEqual(native.at(), ["r2", 0, 0]);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, after);
    assert.equal(show.mock.callCount(), 0);
  });
}

for (const [name, kind] of Object.entries(views)) {
  test(name + ": insertion flushes buffered typing with a peer edit and gives insertion a separate undo step", async t => {
    const show = await enter(t, twoBeats), view = kind.open(t);
    const writerEnd = name === "Writer", offset = writerEnd ? 5 : 2;
    kind.caret(view, "r1", offset);
    typeKeys(kind.surface(), "X");
    assert.equal(app(), "Hello");
    assert.equal(hook.nativePeer.type("r1", 0, "P").kind, "written");
    assert.equal(press(kind.surface(), "Enter"), true);
    const text = writerEnd ? "PHelloX" : "PHeXllo";
    assert.equal(app(), text);
    const created = rowOrder()[1];
    assert.deepEqual(rowOrder(), ["r1", created, "r2"]);
    assert.notEqual(created, "r2");
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    assert.equal(press(kind.surface(created), "z"), true);
    assert.deepEqual(rowOrder(), ["r1", "r2"]);
    assert.equal(app(), text);
    assert.deepEqual(kind.at(view, "r1"), ["r1", offset + 2, offset + 2]);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "PHello");
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });

  for (const remove of [false, true]) {
    test(name + ": insertion refuses when a peer " + (remove ? "removed the shown anchor" : "changed the shown neighbour"), async t => {
      const show = await enter(t, threeBeats()), view = kind.open(t);
      kind.caret(view, "r1", 5);
      const peerEdit = remove ? hook.nativePeer.removeBeat("r1") : hook.nativePeer.moveBeat("r2", null);
      assert.equal(peerEdit.kind, "written");
      assert.deepEqual(rowOrder(), ["r1", "r2", "r3"]);
      assert.equal(press(kind.surface(), "Enter"), true);
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [remove ? STALE : UNAVAILABLE]);
      await Promise.resolve();
      assert.deepEqual(rowOrder(), remove ? ["r2", "r3"] : ["r1", "r3", "r2"]);
      assert.deepEqual(hook.read().peer, hook.read().app);
    });
  }

  test(name + ": insertion shortcuts cancel during an open composition", async t => {
    const show = await enter(t, twoBeats), view = kind.open(t);
    kind.caret(view, "r1", 2);
    assert.equal(compose(kind.surface(), "start", ""), false);
    const before = kind.at(view, "r1");
    for (const shiftKey of [false, true]) assert.equal(press(kind.surface(), "Enter", { shiftKey }), true);
    assert.deepEqual(rowOrder(), ["r1", "r2"]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
    assert.deepEqual(kind.at(view, "r1"), before);
    compose(kind.surface(), "end", "");
  });

  test(name + ": Alt+Enter splits only in Split", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 2);
    assert.equal(press(kind.surface(), "Enter", { altKey: true, ctrlKey: false }), true);
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), name === "Split" ? ["He", "llo"] : ["Hello"]);
    await Promise.resolve();
    assert.deepEqual(hook.read().app, hook.read().peer);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Alt+Down refuses when an unseen peer move changed the adjacent beat", async t => {
    const show = await enter(t, threeBeats()), view = kind.open(t);
    kind.caret(view, "r1", 2);
    assert.equal(hook.nativePeer.moveBeat("r2", null).kind, "written");
    assert.deepEqual(rowOrder(), ["r1", "r2", "r3"]);
    assert.equal(press(kind.surface(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
    await Promise.resolve();
    assert.deepEqual(rowOrder(), ["r1", "r3", "r2"]);
    assert.deepEqual(hook.read().peer, hook.read().app);
  });

  test(name + ": Alt+Down accepts the same neighbour after an unseen peer move", t => {
    return keepAdjacentAfterPeerMove(t, kind.open, view => {
      kind.caret(view, "r1", 2);
      assert.equal(press(kind.surface(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
    });
  });

  test(name + ": Alt+Down restores both selection ends after a repaint, undo and redo", async t => {
    const show = await enter(t, threeBeats()), view = kind.open(t);
    let repaints = 0;
    const stop = liveSession().subscribe(change => {
      if (change.changes.rowsMoved) {
        repaints++;
        document.getSelection().removeAllRanges();
      }
    });
    t.after(stop);
    kind.caret(view, "r1", 1, 4);
    assert.equal(press(kind.surface(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
    assert.deepEqual(rowOrder(), ["r2", "r1", "r3"]);
    assert.equal(repaints, 1);
    const live = readSelection(kind.host("r1"), document.getSelection());
    assert.deepEqual(live && [live.anchor, live.head], [1, 4]);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    kind.caret(view, "r2", 2);
    assert.equal(press(document.activeElement, "z"), true);
    assert.equal(repaints, 2);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    kind.caret(view, "r2", 3);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(repaints, 3);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Alt+Down rebases a caret placed before buffered typing", async t => {
    const show = await enter(t, threeBeats()), view = kind.open(t);
    kind.caret(view, "r1", 3);
    typeKeys(kind.surface(), "X");
    assert.equal(app(), "Hello");
    kind.caret(view, "r1", 1);
    assert.equal(press(kind.surface(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
    assert.deepEqual(rowOrder(), ["r2", "r1", "r3"]);
    assert.equal(app(1), "HelXlo");
    assert.deepEqual(kind.at(view), ["r1", 1, 1]);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "HelXlo");
    assert.deepEqual(kind.at(view), ["r1", 1, 1]);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Alt+Arrow moves the beat, replays its caret and converges with a competing move", async t => {
    const show = await enter(t, threeBeats()), view = kind.open(t);
    kind.caret(view, "r2", 2);
    const move = key => press(document.activeElement, key, { altKey: true, ctrlKey: false });
    assert.equal(move("ArrowUp"), true);
    assert.deepEqual(rowOrder(), ["r2", "r1", "r3"]);
    assert.deepEqual(kind.at(view, "r2"), ["r2", 2, 2]);
    assert.equal(press(document.activeElement, "z"), true);
    assert.deepEqual(rowOrder(), ["r1", "r2", "r3"]);
    assert.deepEqual(kind.at(view, "r2"), ["r2", 2, 2]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.deepEqual(rowOrder(), ["r2", "r1", "r3"]);
    assert.deepEqual(kind.at(view, "r2"), ["r2", 2, 2]);
    assert.equal(press(document.activeElement, "z"), true);
    await Promise.resolve();
    hook.nativePeer.hold();
    assert.equal(move("ArrowUp"), true);
    assert.equal(hook.nativePeer.moveBeat("r2", null).kind, "written");
    hook.nativePeer.deliver();
    await Promise.resolve();
    const order = rowOrder().join(",");
    assert.ok(order === "r2,r1,r3" || order === "r1,r3,r2", order);
    assert.deepEqual(hook.read().peer, hook.read().app);
    const selector = name === "Split" ? "#rows .row" : "#writer-doc .wr-beat";
    assert.equal([...document.querySelectorAll(selector)].map(el => el.dataset.id).join(","), order);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Backspace removes a blank beat and undo restores it", async t => {
    const show = await enter(t, [twoBeats[0], { id: "r2", audioText: "" }]), view = kind.open(t);
    kind.caret(view, "r2", 0);
    assert.equal(press(document.activeElement, "Backspace", { ctrlKey: false }), true);
    assert.deepEqual(hook.read().app.rows.map(row => row.id), ["r1"]);
    assert.deepEqual(kind.at(view), ["r1", 5, 5]);
    await Promise.resolve();
    assert.equal(hook.nativePeer.type("r2", 0, "X").kind, "refused");
    assert.equal(press(kind.surface(), "z"), true);
    assert.deepEqual(hook.read().app.rows.map(row => row.id), ["r1", "r2"]);
    assert.deepEqual(kind.at(view, "r2"), ["r2", 0, 0]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.deepEqual(kind.at(view), ["r1", 5, 5]);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });
  const splitKey = { ctrlKey: false, altKey: name === "Split" };
  test(name + ": the split shortcut removes selected letters from a rejoin in one step", async t => {
    const { view, id, rows, before, visuals } = await rejoinedWriter(t);
    if (name === "Split") writerControls().closeWriter();
    kind.caret(view, id, 8, 10);
    assert.equal(press(kind.surface(id), "Enter", splitKey), true);
    const after = [["abc / dh", visuals], ["eef", ""]];
    assert.deepEqual(rows(), after);
    const created = hook.read().app.rows[1].id;
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    assert.equal(press(document.activeElement, "z"), true);
    assert.deepEqual(rows(), before);
    assert.deepEqual(kind.at(view, id), [id, 8, 10]);
    assert.equal(press(document.activeElement, "y"), true);
    await Promise.resolve();
    assert.deepEqual(rows(), after);
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    assert.deepEqual(hook.read().peer, hook.read().app);
  });

  test(name + ": Alt+Down after splitting a rejoin keeps both rows and the moved caret through Undo", async t => {
    const { view, id, rows, visuals } = await rejoinedWriter(t);
    if (name === "Split") writerControls().closeWriter();
    kind.caret(view, id, 1);
    assert.equal(press(kind.surface(id), "Enter", splitKey), true);
    const before = [["a", visuals], ["bc / dhereef", ""]];
    assert.deepEqual(rows(), before);
    kind.caret(view, id, 1);
    async function check(expected) {
      await Promise.resolve();
      assert.deepEqual(rows(), expected);
      assert.deepEqual(hook.read().peer, hook.read().app);
      assert.deepEqual(kind.at(view, id), [id, 1, 1]);
    }
    assert.equal(press(kind.surface(id), "ArrowDown", { altKey: true, ctrlKey: false }), true);
    await check(before.toReversed());
    assert.equal(press(document.activeElement, "z"), true);
    await check(before);
    assert.equal(press(document.activeElement, "y"), true);
    await check(before.toReversed());
  });

  test(name + ": splitting after a Visual and a rejoin replays the words, Visuals and both carets", async t => {
    const { view, id, rows, before, visuals } = await rejoinedWriter(t);
    if (name === "Split") writerControls().closeWriter();
    kind.caret(view, id, 1);
    assert.equal(press(kind.surface(id), "Enter", splitKey), true);
    const created = hook.read().app.rows[1].id;
    async function check(expected, beat, offset) {
      await Promise.resolve();
      assert.deepEqual(rows(), expected);
      assert.deepEqual(hook.read().peer, hook.read().app);
      assert.deepEqual(kind.at(view, beat), [beat, offset, offset]);
    }
    const after = [["a", visuals], ["bc / dhereef", ""]];
    await check(after, created, 0);
    assert.equal(press(document.activeElement, "z"), true);
    await check(before, id, 1);
    assert.equal(press(document.activeElement, "y"), true);
    await check(after, created, 0);
  });

  test(name + ": the split shortcut flushes typing, splits once and replays both carets", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 2);
    typeKeys(kind.surface(), "x");
    assert.equal(app(), "Hello");
    assert.equal(press(kind.surface(), "Enter", splitKey), true);
    const { app: local } = hook.read();
    const created = local.rows[1].id;
    assert.deepEqual(local.rows.map(row => row.audioText), ["Hex", "llo"]);
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    assert.equal(kind.host(created).textContent.replace(/\u200b/g, ""), "llo");
    assert.equal(press(document.activeElement, "z"), true);
    assert.equal(app(), "Hexllo");
    assert.deepEqual(kind.at(view), ["r1", 3, 3]);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello");
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(press(kind.surface(), "y"), true);
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": the split shortcut deletes the selection and splits with one undo step after buffered typing", async t => {
    const show = await enter(t, twoBeats), view = kind.open(t);
    kind.caret(view, "r1", 2);
    typeKeys(kind.surface(), "x");
    kind.caret(view, "r1", 1, 4);
    assert.equal(hook.nativePeer.type("r2", 0, "Y").kind, "written");
    assert.equal(press(kind.surface(), "Enter", splitKey), true);
    const created = hook.read().app.rows[1].id;
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["H", "lo", "YWorld"]);
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    assert.equal(press(document.activeElement, "z"), true);
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Hexllo", "YWorld"]);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["H", "lo", "YWorld"]);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Enter refuses a selection during composition", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 1, 3);
    compose(kind.surface(), "start", "");
    assert.equal(press(kind.surface(), "Enter", { ctrlKey: false }), true);
    assert.equal(beforeInput(kind.surface(), "insertParagraph", null), true);
    compose(kind.surface(), "end", "");
    assert.equal(app(), "Hello");
    assert.equal(show.mock.callCount(), 1);
  });

  test(name + ": recognised structure keys cancel the browser default during composition", async t => {
    const show = await enter(t, twoBeats), view = kind.open(t);
    kind.caret(view, "r1", 5);
    assert.equal(compose(kind.surface(), "start", ""), false);
    const before = hook.read();
    for (const signal of [{ isComposing: true }, { keyCode: 229 }]) {
      assert.equal(press(kind.surface(), "Enter", { ctrlKey: false, ...signal }), true);
      assert.equal(press(kind.surface(), "Delete", { ctrlKey: false, ...signal }), true);
      assert.equal(press(kind.surface(), "ArrowDown", { altKey: true, ctrlKey: false, ...signal }), true);
    }
    assert.deepEqual(hook.read(), before);
    assert.equal(show.mock.callCount(), 0);
    compose(kind.surface(), "end", "X");
    assert.equal(app(), "HelloX");
  });

  test(name + ": Enter refuses stale narration and leaves the peer edit intact", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 2);
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    assert.equal(press(kind.surface(), "Enter", { ctrlKey: false }), true);
    await Promise.resolve();
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["YHello"]);
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
  });

  test(name + ": Enter after a stale typing stop is consumed silently", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 2);
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    typeKeys(kind.surface(), "x");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
    assert.equal(press(kind.surface(), "Enter", { ctrlKey: false }), true);
    assert.equal(press(kind.surface(), "Enter", { ctrlKey: false }), true);
    assert.equal(beforeInput(kind.surface(), "insertParagraph", null), true);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Hello"]);
    assert.equal(kind.host("r1").textContent.replace(/\u200b/g, ""), "Hexllo");
    assert.equal(peer(), "YHello");
  });

  for (const peerSplits of [true, false]) {
    test(name + ": the split shortcut converges with a simultaneous peer " + (peerSplits ? "split" : "insertion"), async t => {
      const show = await enter(t), view = kind.open(t);
      hook.nativePeer.hold();
      kind.caret(view, "r1", 2);
      assert.equal(press(kind.surface(), "Enter", splitKey), true);
      const other = peerSplits ? hook.nativePeer.split("r1", 4) : hook.nativePeer.type("r1", 3, "Y");
      assert.equal(other.kind, "written");
      hook.nativePeer.deliver();
      await Promise.resolve();
      const { app: local, peer: remote } = hook.read();
      const expected = peerSplits ? ["He", "ll", "o"] : ["He", "lYlo"];
      assert.deepEqual(remote, local);
      assert.deepEqual(local.rows.map(row => row.audioText), expected);
      assert.deepEqual(local.rows.map(row => kind.host(row.id).textContent.replace(/\u200b/g, "")), expected);
      assert.equal(show.mock.callCount(), 0);
    });
  }

  for (const backwards of [true, false]) for (const upgraded of [false, true]) {
    test(name + ": " + (backwards ? "Backspace" : "Delete") + " joins beats and replays the seam" + (upgraded ? " after upgrade" : ""), async t => {
      const show = await enter(t, twoBeats, undefined, undefined, upgraded), view = kind.open(t);
      const id = backwards ? "r2" : "r1", offset = backwards ? 0 : 5;
      kind.caret(view, id, offset);
      assert.equal(press(document.activeElement, backwards ? "Backspace" : "Delete", { ctrlKey: false }), true);
      assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Hello World"]);
      assert.equal(kind.host("r1").textContent.replace(/\u200b/g, ""), "Hello World");
      assert.deepEqual(kind.at(view), ["r1", 6, 6]);
      assert.equal(press(kind.surface(), "z"), true);
      assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Hello", "World"]);
      assert.deepEqual(kind.at(view, id), [id, offset, offset]);
      assert.equal(press(document.activeElement, "y"), true);
      assert.deepEqual(kind.at(view), ["r1", 6, 6]);
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
      assert.equal(show.mock.callCount(), 0);
    });
  }

  test(name + ": Ctrl+Z takes back each typed word with the caret where it began, and Ctrl+Y and Ctrl+Shift+Z put them back", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), " big");
    await flushed();
    assert.equal(app(), "Hello big");
    const steps = [["z", {}, "Hello ", 6], ["z", {}, "Hello", 5], ["y", {}, "Hello ", 6], ["z", { shiftKey: true }, "Hello big", 9]];
    for (const [key, extra, expected, caret] of steps) {
      assert.equal(press(kind.surface(), key, extra), true);
      assert.equal(app(), expected);
      assert.deepEqual(kind.at(view), ["r1", caret, caret], key + " " + JSON.stringify(extra));
      await Promise.resolve();
      assert.equal(peer(), expected);
      assert.equal(kind.host("r1").textContent.replace(/\u200b/g, ""), expected);
    }
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": undo after a peer edit in the same beat keeps the peer's letters and moves the caret with them", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), " big");
    await flushed();
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    await Promise.resolve();
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "YHello ");
    assert.deepEqual(kind.at(view), ["r1", 7, 7]);
    await Promise.resolve();
    assert.equal(peer(), "YHello ");
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(app(), "YHello big");
    assert.deepEqual(kind.at(view), ["r1", 10, 10]);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a press with letters still buffered sends them first and takes back only them", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), "1 abc");
    assert.equal(app(), "Hello1 ");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello1 ");
    assert.deepEqual(kind.at(view), ["r1", 7, 7]);
    await Promise.resolve();
    assert.equal(peer(), "Hello1 ");
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(app(), "Hello1 abc");
    assert.deepEqual(kind.at(view), ["r1", 10, 10]);
    await flushed();
    assert.equal(app(), "Hello1 abc");
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": undo in a joined row returns the caret in the row's own offsets", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "Hello" }, { id: "r2", audioText: "World" }], joined);
    const view = kind.open(t);
    assert.equal(app(), "Hello World");
    kind.caret(view, "r1", 8);
    typeKeys(kind.surface(), "XY");
    await flushed();
    assert.equal(app(), "Hello WoXYrld");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello World");
    assert.deepEqual(kind.at(view), ["r1", 8, 8]);
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(app(), "Hello WoXYrld");
    assert.deepEqual(kind.at(view), ["r1", 10, 10]);
    await Promise.resolve();
    assert.equal(peer(), "Hello WoXYrld");
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": undo of a replaced selection selects nothing new and puts the caret back at the selection's end on redo", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 1, 4);
    typeKeys(kind.surface(), "ipp");
    await flushed();
    assert.equal(app(), "Hippo");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello");
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(app(), "Hippo");
    assert.deepEqual(kind.at(view), ["r1", 4, 4]);
    assert.equal(show.mock.callCount(), 0);
  });

  for (const [key, direction, start, first, second, remaining, end] of [
    ["Backspace", "Backward", 4, 3, 2, "Heo", 2],
    ["Delete", "Forward", 1, 1, 1, "Hlo", 1]
  ]) {
    test(name + ": held " + key + " is one undo step and replays the run's endpoint carets", async t => {
      const show = await enter(t), view = kind.open(t);
      kind.caret(view, "r1", start);
      for (const [index, from] of [first, second].entries()) {
        assert.equal(press(kind.surface(), key, { ctrlKey: false, repeat: index > 0 }), false);
        assert.equal(deleteIn(kind.surface(), kind.host("r1"), from, from + 1, direction), true);
      }
      await flushed();
      assert.equal(app(), remaining);
      assert.deepEqual(kind.at(view), ["r1", end, end]);
      await replayDeletion(kind, view, "z", "Hello", start);
      await replayDeletion(kind, view, "y", remaining, end);
      assert.equal(show.mock.callCount(), 0);
    });
  }

  test(name + ": switching from Backspace to Delete starts a new undo step", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 3);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 2, 3), true);
    await flushed();
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 2, 3, "Forward"), true);
    await flushed();
    assert.equal(app(), "Heo");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Helo");
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello");
    assert.deepEqual(kind.at(view), ["r1", 3, 3]);
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(app(), "Helo");
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
    await Promise.resolve();
    assert.equal(peer(), "Helo");
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a letter typed immediately after a deletion run has its own undo step", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 4);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 4), true);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 2, 3), true);
    typeKeys(kind.surface(), "x");
    await flushed();
    assert.equal(app(), "Hexo");
    await replayDeletion(kind, view, "z", "Heo", 2);
    await replayDeletion(kind, view, "z", "Hello", 4);
    await replayDeletion(kind, view, "y", "Heo", 2);
    await replayDeletion(kind, view, "y", "Hexo", 3);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a one-second pause between deletions starts a new undo step", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 4);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 4), true);
    await flushed();
    t.mock.timers.tick(999);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 2, 3), true);
    await flushed();
    t.mock.timers.tick(1000);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 1, 2), true);
    await flushed();
    assert.equal(app(), "Ho");
    await replayDeletion(kind, view, "z", "Heo", 2);
    await replayDeletion(kind, view, "z", "Hello", 4);
    await replayDeletion(kind, view, "y", "Heo", 2);
    await replayDeletion(kind, view, "y", "Ho", 1);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": moving the caret away and back ends a deletion run", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 4);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 4), true);
    await flushed();
    press(kind.surface(), "ArrowLeft", { ctrlKey: false });
    kind.caret(view, "r1", 2);
    press(kind.surface(), "ArrowRight", { ctrlKey: false });
    kind.caret(view, "r1", 3);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 2, 3), true);
    await flushed();
    assert.equal(app(), "Heo");
    await replayDeletion(kind, view, "z", "Helo", 3);
    await replayDeletion(kind, view, "z", "Hello", 4);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": undo and redo of a deletion run keep a peer edit made between deletions", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 4);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 4), true);
    await flushed();
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    await Promise.resolve();
    assert.equal(app(), "YHelo");
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 4), true);
    await flushed();
    assert.equal(app(), "YHeo");
    await replayDeletion(kind, view, "z", "YHello", 5);
    await replayDeletion(kind, view, "y", "YHeo", 3);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a press with nothing to undo is silent and leaves the caret where it is", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 3);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(app(), "Hello");
    assert.deepEqual(kind.at(view), ["r1", 3, 3]);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a press during an open composition is refused with the notice and writes nothing", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), "ab");
    await flushed();
    assert.equal(compose(kind.surface(), "start", ""), false);
    assert.equal(press(kind.surface(), "z", { isComposing: true }), true);
    assert.equal(app(), "Helloab");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
    assert.equal(compose(kind.surface(), "end", "c"), false);
    await flushed();
    assert.equal(app(), "Helloabc");
  });

  test(name + ": a press from outside the text while a composition is open is refused with the notice and writes nothing", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), "ab");
    await flushed();
    assert.equal(compose(kind.surface(), "start", ""), false);
    press(document.body, "z");
    assert.equal(app(), "Helloab");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
    assert.equal(compose(kind.surface(), "end", "c"), false);
    await flushed();
    assert.equal(app(), "Helloabc");
  });

  test(name + ": a press after the buffer stopped on a stale paint writes nothing, adds no notice and keeps the unsent letter on screen", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), "ab");
    await flushed();
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    kind.caret(view, "r1", 2);
    assert.equal(beforeInput(kind.surface(), "insertText", "x"), true);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(show.mock.callCount(), 1);
    assert.equal(app(), "Helloab");
    assert.equal(kind.host("r1").textContent.replace(/\u200b/g, ""), "Hexlloab");
  });

  test(name + ": repeated Backspace is quiet after a stale paint stops a deletion", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 4);
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    for (const from of [3, 2, 2]) assert.equal(deleteIn(kind.surface(), kind.host("r1"), from, from + 1), true);
    assert.equal(app(), "Hello");
    assert.equal(kind.host("r1").textContent.replace(/\u200b/g, ""), "Helo");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
  });

  test(name + ": a one-second pause between typed letters ends the undo step", async t => {
    const show = await enter(t), view = kind.open(t);
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), "a");
    await flushed();
    t.mock.timers.tick(999);
    typeKeys(kind.surface(), "b");
    await flushed();
    t.mock.timers.tick(1000);
    typeKeys(kind.surface(), "c");
    await flushed();
    assert.equal(app(), "Helloabc");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Helloab");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello");
    assert.equal(show.mock.callCount(), 0);
  });

  for (const gesture of name === "Split" ? ["pointerdown", "ArrowRight"] : ["pointerdown"]) {
    test(name + ": " + gesture + " at an unchanged caret preserves the typing group", async t => {
      const show = await enter(t), view = kind.open(t);
      kind.caret(view, "r1", 5);
      typeKeys(kind.surface(), "x");
      await flushed();
      if (gesture === "pointerdown") kind.surface().dispatchEvent(new window.MouseEvent(gesture, { bubbles: true }));
      else press(kind.surface(), gesture, { ctrlKey: false });
      assert.deepEqual(kind.at(view), ["r1", 6, 6]);
      typeKeys(kind.surface(), "y");
      await flushed();
      assert.equal(app(), "Helloxy");
      await replayDeletion(kind, view, "z", "Hello", 5);
      assert.equal(show.mock.callCount(), 0);
    });
  }

  for (const boundary of ["cancelled composition", "focus departure"]) {
    test(name + ": a " + boundary + " ends a pending deletion run", async t => {
      const show = await enter(t), view = kind.open(t);
      kind.caret(view, "r1", 4);
      assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 4), true);
      if (boundary === "cancelled composition") {
        assert.equal(compose(kind.surface(), "start", ""), false);
        assert.equal(compose(kind.surface(), "end", ""), false);
      } else {
        document.getElementById("doc-title").focus();
        await Promise.resolve();
        kind.caret(view, "r1", 3);
      }
      assert.equal(deleteIn(kind.surface(), kind.host("r1"), 2, 3), true);
      await flushed();
      assert.equal(app(), "Heo");
      await replayDeletion(kind, view, "z", "Helo", 3);
      await replayDeletion(kind, view, "z", "Hello", 4);
      assert.equal(show.mock.callCount(), 0);
    });
  }

  for (const buffered of [true, false]) {
    test(name + ": a command boundary " + (buffered ? "with letters still buffered" : "after the letters were sent") + " ends the undo step", async t => {
      const show = await enter(t), view = kind.open(t);
      kind.caret(view, "r1", 5);
      typeKeys(kind.surface(), "ab");
      if (!buffered) await flushed();
      breakUndoGroup();
      await flushed();
      typeKeys(kind.surface(), "cd");
      await flushed();
      assert.equal(app(), "Helloabcd");
      assert.equal(press(kind.surface(), "z"), true);
      assert.equal(app(), "Helloab");
      assert.deepEqual(kind.at(view), ["r1", 7, 7]);
      assert.equal(press(kind.surface(), "z"), true);
      assert.equal(app(), "Hello");
      assert.equal(show.mock.callCount(), 0);
    });
  }

  test(name + ": the keys undo and redo a status change and a posted comment one at a time and leave the caret alone", async t => {
    const show = await enter(t);
    const status = doc => doc.rows[0].status, comments = doc => doc.comments.map(item => item.body);
    const anchored = doc => /cmt-anchor/.test(doc.rows[0].audioText);
    document.querySelector('#rows [data-action="cycle-status"][data-id="r1"]').click();
    await Promise.resolve();
    cell().focus();
    setCellSelection(cell(), 0, 5);
    cell().closest(".field-wrap").querySelector('[data-cmd="comment"]').click();
    document.getElementById("comment-body-editable").textContent = "Check this";
    document.getElementById("comment-post").click();
    await Promise.resolve();
    const both = () => { const { app: mine, peer: theirs } = hook.read(); return [mine, theirs]; };
    for (const copy of both()) assert.deepEqual([status(copy), comments(copy), anchored(copy)], ["ready", ["Check this"], true]);
    const view = kind.open(t);
    kind.caret(view, "r1", 3);
    const steps = [["z", "ready", [], false], ["z", "todo", [], false], ["y", "ready", [], false], ["y", "ready", ["Check this"], true]];
    for (const [key, expectedStatus, expectedComments, expectedAnchor] of steps) {
      assert.equal(press(kind.surface(), key), true);
      await Promise.resolve();
      for (const copy of both()) assert.deepEqual([status(copy), comments(copy), anchored(copy)], [expectedStatus, expectedComments, expectedAnchor], key);
      assert.deepEqual(kind.at(view), ["r1", 3, 3], key);
    }
    assert.equal(show.mock.calls.filter(call => call.arguments[1] === "warn").length, 0);
  });

  test(name + ": the browser's own history input steps the session like the keys", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), "!");
    await flushed();
    assert.equal(beforeInput(kind.surface(), "historyUndo", null), true);
    assert.equal(app(), "Hello");
    assert.deepEqual(kind.at(view), ["r1", 5, 5]);
    assert.equal(beforeInput(kind.surface(), "historyRedo", null), true);
    assert.equal(app(), "Hello!");
    assert.deepEqual(kind.at(view), ["r1", 6, 6]);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a deletion with nothing in its range is refused with the notice and changes nothing", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 3);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 3), true);
    await flushed();
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
    assert.equal(app(), "Hello");
    assert.equal(kind.host("r1").textContent.replace(/\u200b/g, ""), "Hello");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello");
  });
}

test("Writer: a burst of 200 keys reaches both copies whole with the caret after the last key", async t => {
  const show = await enter(t), view = writer(t);
  view.caret("r1", 5);
  const keys = Array.from({ length: 200 }, (_, index) => index % 7 === 6 ? " " : String.fromCharCode(97 + index % 26));
  typeKeys(root(), keys);
  await flushed();
  const expected = "Hello" + keys.join("");
  assert.equal(app(), expected);
  assert.equal(beat().textContent.replace(/\u200b/g, ""), expected);
  assert.deepEqual(view.at(), ["r1", 205, 205]);
  await Promise.resolve();
  assert.equal(peer(), expected);
  assert.equal(show.mock.callCount(), 0);
});

const boldPeerEdits = [
  ["inserting before the range", peer => peer.type("r1", 0, "X"), [2, 4], "Xabcd"],
  ["inserting inside the range", peer => peer.type("r1", 2, "X"), [1, 4], "abXcd"],
  ["inserting after the range", peer => peer.type("r1", 4, "X"), [1, 3], "abcdX"],
  ["deleting the character before the range", peer => peer.delete("r1", 0, 1), [0, 2], "bcd"],
  ["deleting part of the range", peer => peer.delete("r1", 1, 2), [1, 2], "acd"]
];

for (const [name, change, [from, to], text] of boldPeerEdits) for (const peerFirst of [false, true]) {
  test(`Writer: bold selection replay after a peer edits by ${name}, peer first=${peerFirst}`, async t => {
    await enter(t, [{ id: "r1", audioText: "abcd" }]);
    const view = writer(t), other = hook.nativePeer;
    if (peerFirst) {
      assert.equal(change(other).kind, "written");
      await Promise.resolve();
    } else other.hold();
    view.caret("r1", peerFirst ? from : 1, peerFirst ? to : 3);
    assert.equal(press(root(), "b"), true);
    assert.match(app(), /<strong>/);
    if (!peerFirst) {
      assert.equal(change(other).kind, "written");
      other.deliver();
      await Promise.resolve();
    }
    for (const key of ["z", "y", "z"]) {
      assert.equal(press(root(), key), true);
      assert.deepEqual(view.flow.selection(), {
        anchor: { kind: "beat", rowId: "r1", offset: from },
        head: { kind: "beat", rowId: "r1", offset: to }
      });
      if (key === "z") assert.equal(app(), text);
      else assert.match(app(), /<strong>/);
      await Promise.resolve();
      assert.equal(peer(), app());
    }
  });
}

test("Writer: append to a 120,000-character beat and replay the caret through undo and redo", async t => {
  const original = "a".repeat(120000);
  await enter(t, [{ id: "r1", audioText: original }]);
  const view = writer(t);
  view.caret("r1", original.length);
  typeKeys(root(), "x");
  assert.equal(press(root(), "z"), true);
  assert.equal(app(), original);
  assert.deepEqual(view.flow.selection(), {
    anchor: { kind: "beat", rowId: "r1", offset: 120000 },
    head: { kind: "beat", rowId: "r1", offset: 120000 }
  });
  assert.equal(press(root(), "y"), true);
  assert.equal(app(), original + "x");
  assert.deepEqual(view.flow.selection(), {
    anchor: { kind: "beat", rowId: "r1", offset: 120001 },
    head: { kind: "beat", rowId: "r1", offset: 120001 }
  });
  await Promise.resolve();
  assert.equal(peer(), original + "x");
});

test("Writer: a peer edit in the same beat while letters are buffered keeps both", async t => {
  const show = await enter(t), view = writer(t);
  view.caret("r1", 5);
  typeKeys(root(), "ab");
  assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
  typeKeys(root(), "c");
  await flushed();
  assert.equal(app(), "YHelloabc");
  assert.equal(beat().textContent.replace(/\u200b/g, ""), "YHelloabc");
  assert.deepEqual(view.at(), ["r1", 9, 9]);
  await Promise.resolve();
  assert.equal(peer(), "YHelloabc");
  assert.equal(show.mock.callCount(), 0);
});

test("Writer: buffered letters are sent when focus leaves the page text or the page hides", async t => {
  await enter(t);
  const view = writer(t);
  view.caret("r1", 5);
  typeKeys(root(), "ab");
  root().dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
  await Promise.resolve();
  assert.equal(app(), "Helloab");
  view.caret("r1", 7);
  typeKeys(root(), "c");
  window.dispatchEvent(new window.Event("pagehide"));
  assert.equal(app(), "Helloabc");
});

test("a buffered write records its after-selection only when the session wrote it", t => {
  const doc = migrateRows({ title: "Native script", rows: [{ id: "r1", audioText: "Hello" }] });
  adoptReplacement(doc);
  const native = openNativeSession({ kind: "state", state: nativeBytes(doc) }, { actor: "Writer", sanitize: sanitizeHtml });
  t.after(native.close);
  const recorded = t.mock.fn(), results = [{ kind: "unchanged" }, { kind: "written" }];
  const typeText = Object.assign(() => assert.fail("a write without a recorded selection"),
    { withSelection: () => ({ result: results.shift(), recordAfter: recorded }) });
  const input = mountNativeSharedInput({
    native: { ...native, commands: { ...native.commands, typeText } }, report: assert.fail,
    editAttribution: () => ({ by: "Writer", at: "now" }), session: { admit: () => null, refuse: t.mock.fn(), subscribe: () => () => {} }
  });
  t.after(() => { input.dispose(); cell().textContent = "Hello"; });
  cell().focus();
  setCellSelection(cell(), 2);
  assert.equal(beforeInput(cell(), "insertText", "x"), true);
  assert.equal(input.finish(), null);
  assert.equal(recorded.mock.callCount(), 0);
  setCellSelection(cell(), 2);
  assert.equal(beforeInput(cell(), "insertText", "y"), true);
  assert.equal(input.finish(), null);
  assert.equal(recorded.mock.callCount(), 1);
});

const twoBeats = [{ id: "r1", audioText: "Hello" }, { id: "r2", audioText: "World" }];

test("Writer: moving between beats shows no notice, and a beat sync that changes the text is still refused", async t => {
  const show = await enter(t, twoBeats), view = writer(t);
  view.caret("r1", 2);
  view.caret("r2", 3);
  view.caret("r1", 1);
  assert.equal(show.mock.callCount(), 0);
  beat("r1").textContent = "Changed";
  view.caret("r2", 1);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
  assert.deepEqual([app(0), app(1)], ["Hello", "World"]);
  await Promise.resolve();
  assert.deepEqual([peer(0), peer(1)], ["Hello", "World"]);
});

async function openFixture(t) {
  const fixture = entrySwitchFixture(), refused = t.mock.fn();
  const ports = { ...fixture.ports, commandRefused: refused };
  let native;
  assert.deepEqual(await enterSharedSession(ports, (doc, failed) => {
    const actor = ports.editor();
    native = openNativeSession({ kind: "document", document: doc,
      conversion: { cells: scriptCellOf, creation: doc.docId, at: new Date(ports.now()).toISOString(), by: actor }
    }, { actor, sanitize: sanitizeHtml, noticeJournal: true, sizeLimit: 4096, sizeMinimumStep: 64 });
    return bindNativeEditor(ports, native, failed).backend;
  }), { ok: true });
  t.after(cleanSession);
  return { native, refused };
}

const fixtureViews = {
  Split: {
    open: () => null,
    surface: () => cell("R1"),
    caret: (_view, offset) => { cell("R1").focus(); setCellSelection(cell("R1"), offset); },
    host: () => cell("R1")
  },
  Writer: {
    open: t => writer(t),
    surface: () => root(),
    caret: (view, offset) => { view.caret("R1", offset); },
    host: () => beat("R1")
  }
};

for (const [name, kind] of Object.entries(fixtureViews)) {
  test(name + ": insertion shortcuts stay quiet after native typing stops", async t => {
    const { native, refused } = await openFixture(t), view = kind.open(t);
    kind.caret(view, 8);
    assert.equal(compose(kind.surface(), "start", ""), false);
    native.close();
    await Promise.resolve();
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), [["native-input-pending"]]);
    for (const shiftKey of [false, true]) assert.equal(press(kind.surface(), "Enter", { shiftKey }), true);
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), [["native-input-pending"]]);
    assert.equal(kind.host().textContent.replace(/\u200b/g, ""), "Captured words");
  });

  test(name + ": retries share a single refusal during composition and at the size ceiling", async t => {
    const { native, refused } = await openFixture(t), view = kind.open(t), filler = new Doc();
    t.after(() => filler.destroy());
    search(t, "Captured", "New");
    const replace = () => document.getElementById("find-replace-all").click();
    const line = () => press(kind.surface(), "Enter", { ctrlKey: false, shiftKey: true });
    kind.caret(view, 4);
    assert.equal(compose(kind.surface(), "start", ""), false);
    for (let i = 0; i < 2; i++) { replace(); assert.equal(line(), true); }
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), [["native-input-pending"]]);
    assert.equal(compose(kind.surface(), "end", ""), false);
    filler.getMap("sizeFixture").set("payload", "x".repeat(Math.ceil(native.sizeLimits.limit * 1.06)));
    assert.equal(applyNativePeerUpdate(native, encodeStateAsUpdate(filler)), true);
    await Promise.resolve();
    assert.equal(native.size, "full");
    kind.caret(view, 4);
    const revision = native.revision();
    for (let i = 0; i < 2; i++) { replace(); assert.equal(line(), true); }
    assert.equal(native.revision(), revision);
    assert.equal(kind.host().textContent, "Captured words");
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), [["native-input-pending"], ["full"]]);
    typeKeys(kind.surface(), "  x");
    assert.equal(native.revision(), revision);
    assert.equal(kind.host().textContent, "Capt ured words");
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), [["native-input-pending"], ["full"]]);
  });

  test(name + ": closed editor and Find retries stay quiet without reading the native projection", async t => {
    const { native, refused } = await openFixture(t), view = kind.open(t);
    const field = search(t, "Captured", "New");
    kind.caret(view, 4);
    native.close();
    await Promise.resolve();
    const reads = t.mock.method(NativeScriptReader.prototype, "document", () => { assert.fail("closed native projection was read"); });
    try {
      field.dispatchEvent(new window.Event("input", { bubbles: true }));
      for (let i = 0; i < 2; i++) {
        assert.equal(press(kind.surface(), "Enter", { ctrlKey: false, shiftKey: true }), true);
        document.getElementById("find-replace").click();
        document.getElementById("find-replace-all").click();
      }
      assert.equal(reads.mock.callCount(), 0);
      assert.equal(kind.host().textContent, "Captured words");
      assert.equal(refused.mock.callCount(), 0);
    } finally { reads.mock.restore(); }
  });

  test(name + ": an undo press at the size ceiling with a letter buffered is silent and keeps the letter on screen", async t => {
    const { native, refused } = await openFixture(t), view = kind.open(t), filler = new Doc();
    t.after(() => filler.destroy());
    kind.caret(view, 8);
    assert.equal(beforeInput(kind.surface(), "insertText", "!"), true);
    filler.getMap("sizeFixture").set("payload", "x".repeat(native.sizeLimits.limit));
    assert.equal(applyNativePeerUpdate(native, encodeStateAsUpdate(filler)), true);
    await Promise.resolve();
    assert.equal(native.size, "full");
    const revision = native.revision();
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(native.revision(), revision);
    assert.equal(native.narrationHtml("R1"), "Captured words");
    assert.equal(kind.host().textContent.replace(/\u200b/g, ""), "Captured! words");
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), []);
  });

  test(name + ": an undo press after the session stopped during a composition adds nothing to the stop notice", async t => {
    const { native, refused } = await openFixture(t), view = kind.open(t);
    kind.caret(view, 8);
    assert.equal(compose(kind.surface(), "start", ""), false);
    native.close();
    await Promise.resolve();
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), [["native-input-pending"]]);
    assert.equal(press(kind.surface(), "z", { isComposing: true }), true);
    press(document.body, "z");
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), [["native-input-pending"]]);
    assert.equal(kind.host().textContent.replace(/\u200b/g, ""), "Captured words");
  });
}

for (const to of [2, 3]) test("Split: plain Enter matches standalone with " + (to === 2 ? "a caret" : "a selection"), async t => {
  const rows = [{ id: "r1", audioText: "Hello" }];
  const from = to === 2 ? 2 : 1;
  for (const native of [false, true]) {
    if (native) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Split", rows: structuredClone(rows) }));
    views.Split.caret(null, "r1", from, to);
    assert.equal(press(cell(), "Enter", { ctrlKey: false }), true);
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), [to === 2 ? "He<br>llo" : "H<br>lo"]);
    assert.deepEqual(views.Split.at(null), ["r1", from + 1, from + 1]);
    if (native) {
      assert.equal(press(cell(), "z"), true);
      assert.equal(app(), "Hello");
      assert.deepEqual(views.Split.at(null), ["r1", from, to]);
      assert.equal(press(cell(), "y"), true);
      assert.equal(app(), to === 2 ? "He<br>llo" : "H<br>lo");
      assert.deepEqual(views.Split.at(null), ["r1", from + 1, from + 1]);
    }
  }
});
function crossBeatSelection(backward) {
  const start = posToDom(beat("r1"), 2), end = posToDom(beat("r2"), 2);
  const [anchor, head] = backward ? [end, start] : [start, end];
  document.getSelection().setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
  document.dispatchEvent(new window.Event("selectionchange"));
}

for (const backward of [false, true]) {
  for (const [gesture, tag, apply] of [
    ["shortcut", "strong", () => press(root(), "b")],
    ["browser command", "u", () => beforeInput(root(), "formatUnderline", null)],
    ["toolbar", "em", () => document.querySelector('.writer-bar .wr-fmt[data-cmd="italic"]').click()]
  ]) {
    test(`Upgraded Writer: a ${gesture} formats both beats and replays the selection, backward ${backward}`, async t => {
      const show = await enter(t, twoBeats, undefined, undefined, true), view = writer(t);
      crossBeatSelection(backward);
      const range = backward ? ["r2", 2, 2] : ["r1", 2, 2];
      const html = text => "<" + tag + ">" + text + "</" + tag + ">";
      const marked = ["He" + html("llo"), html("Wo") + "rld"];
      async function check(expected) {
        await Promise.resolve();
        assert.deepEqual([app(0), app(1)], expected);
        assert.deepEqual(hook.read().app, hook.read().peer);
        assert.deepEqual(view.at(), range);
        assert.equal(view.flow.selection().head.rowId, backward ? "r1" : "r2");
        assert.equal(show.mock.callCount(), 0);
      }
      apply();
      await check(marked);
      assert.equal(press(root(), "z"), true);
      await check(["Hello", "World"]);
      assert.equal(press(root(), "y"), true);
      await check(marked);
      apply();
      await check(["Hello", "World"]);
    });
  }
}

for (const backward of [false, true]) for (const above of [false, true]) {
  test(`Upgraded Writer: formatting up to a heading restores both endpoints, backward ${backward}, above ${above}`, async t => {
    const sections = [{ id: "s1", name: "Intro", firstSceneId: "r2" }];
    const show = await enter(t, twoBeats, undefined, sections, true), view = writer(t);
    const heading = { kind: "heading", sceneId: "s1", offset: 2 };
    const point = { kind: "beat", rowId: above ? "r1" : "r2", offset: 2 };
    const selected = above !== backward ? { anchor: point, head: heading } : { anchor: heading, head: point };
    view.flow.place(selected);
    const marked = above ? ["He<strong>llo</strong>", "World"] : ["Hello", "<strong>Wo</strong>rld"];
    for (const key of ["b", "z", "y"]) {
      assert.equal(press(root(), key), true);
      await Promise.resolve();
      assert.deepEqual([app(0), app(1)], key === "z" ? ["Hello", "World"] : marked);
      assert.equal(hook.read().app.sections[0].name, "Intro");
      assert.deepEqual(hook.read().app, hook.read().peer);
      assert.deepEqual(view.flow.selection(), selected);
      assert.equal(show.mock.callCount(), 0);
    }
  });
}

test("Upgraded Writer: undoing a cross-beat mark preserves peer typing and follows the selected words", async t => {
  const show = await enter(t, twoBeats, undefined, undefined, true), view = writer(t);
  hook.nativePeer.hold();
  assert.equal(hook.nativePeer.type("r2", 1, "X").kind, "written");
  crossBeatSelection(false);
  assert.equal(press(root(), "b"), true);
  hook.nativePeer.deliver();
  await Promise.resolve();
  const marked = ["He<strong>llo</strong>", "<strong>WXo</strong>rld"];
  assert.deepEqual([app(0), app(1)], marked);
  assert.deepEqual(hook.read().app, hook.read().peer);
  for (const key of ["z", "y"]) {
    assert.equal(press(root(), key), true);
    await Promise.resolve();
    assert.deepEqual([app(0), app(1)], key === "z" ? ["Hello", "WXorld"] : marked);
    assert.deepEqual(hook.read().app, hook.read().peer);
    assert.deepEqual(view.flow.selection(), {
      anchor: { kind: "beat", rowId: "r1", offset: 2 }, head: { kind: "beat", rowId: "r2", offset: 3 }
    });
    assert.equal(show.mock.callCount(), 0);
  }
});

test("Upgraded Writer: formatting across beats replays in Split without moving the caret to the first beat", async t => {
  await enter(t, twoBeats, undefined, undefined, true);
  writer(t);
  crossBeatSelection(false);
  assert.equal(press(root(), "b"), true);
  assert.deepEqual([app(0), app(1)], ["He<strong>llo</strong>", "<strong>Wo</strong>rld"]);
  writerControls().closeWriter();
  for (const key of ["z", "y", "z"]) {
    assert.equal(press(document.activeElement, key), true);
    await Promise.resolve();
    assert.deepEqual([app(0), app(1)], key === "y" ? ["He<strong>llo</strong>", "<strong>Wo</strong>rld"] : ["Hello", "World"]);
    assert.deepEqual(hook.read().app, hook.read().peer);
    assert.deepEqual(views.Split.at(null, "r2"), ["r2", 2, 2]);
  }
});

test("Writer: paste keeps usable letters around controls across a backward beat selection", async t => {
  const show = await enter(t, twoBeats);
  const view = writer(t);
  crossBeatSelection(true);
  const before = view.flow.selection();
  assert.equal(pastePlain(root(), "\u200bMap\u0001"), true);
  await flushed();
  for (const copy of [hook.read().app, hook.read().peer]) assert.deepEqual(copy.rows.map(row => row.audioText), ["HeMap", "rld"]);
  assert.deepEqual(view.at(), ["r1", 5, 5]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  assert.deepEqual(view.flow.selection(), before);
  for (const copy of [hook.read().app, hook.read().peer]) assert.deepEqual(copy.rows.map(row => row.audioText), ["Hello", "World"]);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
});

for (const wire of [false, true]) {
  test("Writer: paste with no usable text keeps a backward selection across beats " + wire, t => {
    adoptReplacement(migrateRows({ title: "Keep both", rows: twoBeats, paragraphsDecided: true }));
    const view = writer(t);
    crossBeatSelection(true);
    const before = view.flow.selection();
    const text = "\u0001\u200b\ufffc";
    if (wire) {
      const type = "application/x-splitpage-flow";
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      const clip = { format: "splitpage-flow", version: 1, text, wholeIds: [], headers: [], beats: null };
      Object.defineProperty(event, "clipboardData", { value: { types: [type], getData: () => JSON.stringify(clip) } });
      assert.equal(root().dispatchEvent(event), false);
    } else assert.equal(pastePlain(root(), text), true);
    assert.deepEqual(documentReader.current().rows.map(row => row.audioText), ["Hello", "World"]);
    assert.deepEqual(view.flow.selection(), before);
  });
}

function crossBeatInput(inputType, data) {
  const target = document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
  Object.defineProperty(event, "getTargetRanges", { value: () => [target] });
  return !root().dispatchEvent(event);
}

for (const [gesture, act, backward] of [
  ["cut", clipboard => {
    const event = new window.Event("cut", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { setData: (type, value) => clipboard.set(type, value) } });
    return !root().dispatchEvent(event);
  }, true],
  ["typing", () => crossBeatInput("insertText", "X"), false],
  ["replacement", () => crossBeatInput("insertReplacementText", "X"), true],
  ["deletion", () => crossBeatInput("deleteContentForward"), true],
  ["plain paste", () => pastePlain(root(), "X"), false],
  ["multiline paste", () => pastePlain(root(), "one\r\ntwo\nthree"), true],
  ["Shift+Enter", () => press(root(), "Enter", { ctrlKey: false, shiftKey: true }), false],
  ["Enter", () => markdownEnter(), true],
  ["beforeinput Enter", () => crossBeatInput("insertParagraph"), false]
]) {
  test(`Writer: cross-beat ${gesture} matches standalone and replays the directed selection`, async t => {
    const rows = [{ id: "r1", audioText: "Hello" }, { id: "r2", audioText: "World" }];
    const ids = rows.map(row => row.id);
    const point = value => ({ ...value, rowId: ids.includes(value.rowId) ? value.rowId : "new" });
    const snapshot = (doc, range) => ({
      rows: doc.rows.map(row => [ids.includes(row.id) ? row.id : "new", row.audioText, !!row.paragraphStart]),
      selection: range && { anchor: point(range.anchor), head: point(range.head) }
    });

    adoptReplacement(migrateRows({ title: "Standalone range", rows, paragraphsDecided: true }));
    const local = writer(t), localClipboard = new Map();
    crossBeatSelection(backward);
    const selected = local.flow.selection();
    assert.deepEqual(selected, {
      anchor: { kind: "beat", rowId: backward ? "r2" : "r1", offset: 2 },
      head: { kind: "beat", rowId: backward ? "r1" : "r2", offset: 2 }
    });
    assert.equal(act(localClipboard), true);
    const expected = snapshot(documentReader.current(), local.flow.selection());
    const original = snapshot(migrateRows({ title: "Standalone range", rows }), selected);
    assert.notDeepEqual(expected.rows, original.rows);
    writerControls().closeWriter();

    const show = await enter(t, rows), native = writer(t), clipboard = new Map();
    crossBeatSelection(backward);
    assert.deepEqual(native.flow.selection(), selected);
    assert.equal(act(clipboard), true);
    if (gesture === "cut") {
      assert.equal(clipboard.get("text/plain"), "llo Wo");
      assert.equal(clipboard.get("text/plain"), localClipboard.get("text/plain"));
      const wire = JSON.parse(clipboard.get("application/x-splitpage-flow"));
      assert.deepEqual([wire.text, wire.wholeIds, wire.headers], ["llo Wo", [], []]);
      assert.match(clipboard.get("text/html"), /data-splitpage-flow/);
    }
    await Promise.resolve();
    assert.deepEqual(snapshot(hook.read().app, native.flow.selection()), expected);
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(press(root(), "z"), true);
    await Promise.resolve();
    assert.deepEqual(snapshot(hook.read().app, native.flow.selection()), original);
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(press(root(), "y"), true);
    await Promise.resolve();
    assert.deepEqual(snapshot(hook.read().app, native.flow.selection()), expected);
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Writer: copying a heading selection leaves the document, selection and undo history intact", async t => {
  const show = await enter(t, twoBeats, undefined, [{ id: "s1", name: "Intro", firstSceneId: "r1" }]);
  const view = writer(t), value = new Map(), before = hook.read();
  const selected = { anchor: { kind: "heading", sceneId: "s1", offset: 3 }, head: { kind: "heading", sceneId: "s1", offset: 0 } };
  view.flow.place(selected);
  const copy = new window.Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(copy, "clipboardData", { value: { setData: (type, text) => value.set(type, text) } });
  assert.equal(root().dispatchEvent(copy), false);
  assert.equal(value.get("text/plain"), "Int");
  assert.equal(JSON.parse(value.get("application/x-splitpage-flow")).text, "Int");
  assert.deepEqual(view.flow.selection(), selected);
  assert.deepEqual(hook.read(), before);
  assert.equal(show.mock.callCount(), 0);
});

for (const backward of [false, true]) for (const input of ["deleteContentBackward", "insertText", "insertReplacementText"]) {
  test(`Writer: ${input} in a heading restores both endpoints on Undo, backward ${backward}`, async t => {
    const show = await enter(t, twoBeats, undefined, [{ id: "s1", name: "Title", firstSceneId: "r1" }], true);
    const view = writer(t), at = offset => ({ kind: "heading", sceneId: "s1", offset });
    const selection = backward ? { anchor: at(3), head: at(1) } : { anchor: at(1), head: at(3) };
    const text = input === "deleteContentBackward" ? "" : "ab";
    const after = { anchor: at(1 + text.length), head: at(1 + text.length) };
    const check = async (name, range) => {
      await flushed();
      assert.equal(hook.read().app.sections[0].name, name);
      assert.deepEqual(hook.read().app, hook.read().peer);
      assert.deepEqual(view.flow.selection(), range);
    };
    view.flow.place(selection);
    assert.deepEqual(view.flow.selection(), selection);
    assert.equal(crossBeatInput(input, text || null), true);
    await check("T" + text + "le", after);
    assert.equal(press(root(), "z"), true);
    await check("Title", selection);
    assert.equal(press(root(), "y"), true);
    await check("T" + text + "le", after);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Writer: middle-heading Enter and multiline paste keep the suffix and end Enter moves to narration", async t => {
  const show = await enter(t, twoBeats, undefined, [{ id: "s1", name: "Intro title", firstSceneId: "r1" }]);
  const view = writer(t), before = hook.read();
  const heading = offset => ({ kind: "heading", sceneId: "s1", offset });
  const at = offset => ({ anchor: heading(offset), head: heading(offset) });
  view.flow.place(at(5));
  assert.equal(markdownEnter(), true);
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(view.flow.selection(), at(5));
  assert.equal(pastePlain(root(), "One\nTwo"), true);
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(view.flow.selection(), at(5));
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE, UNAVAILABLE]);
  view.flow.place(at(11));
  assert.equal(markdownEnter(), true);
  assert.deepEqual(view.at(), ["r1", 0, 0]);
  assert.deepEqual(hook.read(), before);
});

test("Writer: Copy includes selected typing still in the buffer without flushing it", async t => {
  const show = await enter(t, twoBeats), view = writer(t), value = new Map();
  view.caret("r1", 5);
  typeKeys(root(), "X");
  view.caret("r1", 6, 5);
  const copy = new window.Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(copy, "clipboardData", { value: { setData: (type, text) => value.set(type, text) } });
  assert.equal(root().dispatchEvent(copy), false);
  assert.equal(value.get("text/plain"), "X");
  assert.equal(JSON.parse(value.get("application/x-splitpage-flow")).text, "X");
  assert.deepEqual([app(), peer()], ["Hello", "Hello"]);
  assert.deepEqual(view.at(), ["r1", 6, 5]);
  await flushed();
  assert.deepEqual([app(), peer()], ["HelloX", "HelloX"]);
  assert.equal(show.mock.callCount(), 0);
});

for (const htmlOnly of [false, true]) {
  test("Writer: pasting a copied whole beat keeps its marks and Visual on both peers via " + (htmlOnly ? "HTML" : "custom MIME"), async t => {
    const rows = [{ id: "r1", audioText: "<strong>Hello</strong>", visualText: "Shot" }, { id: "r2", audioText: "World" }];
    const show = await enter(t, rows), view = writer(t), values = new Map();
    const data = {
      get types() { return [...values.keys()]; },
      setData: (type, value) => values.set(type, value),
      getData: type => values.get(type) ?? ""
    };
    const send = type => {
      const event = new window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: data });
      assert.equal(root().dispatchEvent(event), false);
    };
    view.flow.place({ anchor: { kind: "beat", rowId: "r1", offset: 0 }, head: { kind: "beat", rowId: "r2", offset: 0 } });
    send("copy");
    assert.deepEqual(JSON.parse(data.getData("application/x-splitpage-flow")).wholeIds, ["r1"]);
    if (htmlOnly) values.delete("application/x-splitpage-flow");
    view.caret("r2", 0);
    send("paste");
    const check = async texts => {
      await Promise.resolve();
      const { app, peer } = hook.read();
      assert.deepEqual(app.rows.map(row => [row.audioText, row.visualText]), texts);
      assert.deepEqual(peer, app);
    };
    const copied = ["<strong>Hello</strong>", "Shot"], target = ["World", ""];
    await check([copied, copied, target]);
    press(root(), "z");
    await check([copied, target]);
    press(root(), "y");
    await check([copied, copied, target]);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Writer: a cross-beat cut leaves the selection and both replicas intact when the clipboard throws", async t => {
  const show = await enter(t, twoBeats), view = writer(t);
  crossBeatSelection(true);
  const before = hook.read(), selection = view.flow.selection();
  const cut = new window.Event("cut", { bubbles: true, cancelable: true });
  Object.defineProperty(cut, "clipboardData", { value: { setData() { throw new Error("Clipboard unavailable"); } } });
  assert.equal(root().dispatchEvent(cut), false);
  await Promise.resolve();
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(view.flow.selection(), selection);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
});

for (const legacy of [false, true]) test("Writer: refusing a beat with a conflict preserves both copies and stages its " +
  (legacy ? "legacy picture" : "picture bytes") + " until paste succeeds", async t => {
  const show = await enter(t, twoBeats), view = writer(t);
  const before = hook.read();
  view.caret("r1", 3, 1);
  const selected = view.flow.selection(), event = new window.Event("paste", { bubbles: true, cancelable: true });
  const width = legacy ? 9 : 7;
  const bytes = Buffer.from([255,216,255,192,0,17,8,0,2,0,width,3,1,34,0,2,17,1,3,17,1,255,217]);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const imageRef = { sha256: sha, width, height: 2, mime: "image/jpeg" }, url = "data:image/jpeg;base64," + bytes.toString("base64");
  const payload = { format: "splitpage-flow", version: 1, text: "New", wholeIds: ["r"], headers: [],
    beats: { format: "splitpage-scenes", version: 1, rows: [{ id: "r", audioText: "New", ...(legacy ? { visualImage: url } : { imageRef }) }],
      blobs: legacy ? {} : { [sha]: url },
      comments: [{ id: "note", rowId: "r", kind: "conflict", body: "Keep this note", author: "Anne" }] } };
  Object.defineProperty(event, "clipboardData", { value: { types: ["application/x-splitpage-flow", "text/plain"],
    getData: type => type === "application/x-splitpage-flow" ? JSON.stringify(payload) : type === "text/plain" ? "New" : "" } });
  assert.equal(bytesForSync(sha), null);
  assert.equal(root().dispatchEvent(event), false);
  assert.deepEqual(view.flow.selection(), selected);
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
  assert.equal(bytesForSync(sha), null);
  delete payload.beats.comments[0].kind;
  view.caret("r1", 0);
  assert.equal(root().dispatchEvent(event), false);
  await Promise.resolve();
  assert.deepEqual(hook.read().app.rows[0].imageRef, imageRef);
  assert.deepEqual(hook.read().peer.rows[0].imageRef, imageRef);
  assert.equal(hook.read().app.comments[0].rowId, hook.read().app.rows[0].id);
  assert.equal(hook.read().app.comments[0].body, "Keep this note");
  assert.deepEqual(hook.read().peer.comments, hook.read().app.comments);
  assert.deepEqual(bytesForSync(sha), new Uint8Array(bytes));
});

const outOfScope = [
  ["formatting a selection across two beats", () => crossBeatSelection(false), () => press(root(), "b"), { legacy: true }]
];
for (const [situation, place, act, options] of outOfScope) {
  test("Writer: " + situation + " is refused with the notice and loses nothing", async t => {
    const show = await enter(t, twoBeats, undefined, undefined, false, options), view = writer(t);
    view.caret("r1", 5);
    typeKeys(root(), "!");
    await flushed();
    place(view);
    const before = show.mock.callCount();
    assert.equal(act(), true);
    await flushed();
    assert.deepEqual(show.mock.calls.slice(before).map(call => call.arguments), [UNAVAILABLE]);
    assert.deepEqual([app(0), app(1)], ["Hello!", "World"]);
    assert.deepEqual([beat("r1").textContent, beat("r2").textContent].map(text => text.replace(/\u200b/g, "")), ["Hello!", "World"]);
    await Promise.resolve();
    assert.deepEqual([peer(0), peer(1)], ["Hello!", "World"]);
  });
}

test("Writer: an HTML-only paste goes in with its formatting and undoes in one step", async t => {
  const show = await enter(t, twoBeats), view = writer(t);
  view.caret("r1", 5);
  typeKeys(root(), "!");
  await flushed();
  view.caret("r1", 2);
  const before = show.mock.callCount(), event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    types: ["text/html"], getData: type => type === "text/html" ? "<strong>New</strong>" : ""
  } });
  root().dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  await flushed();
  assert.equal(show.mock.callCount(), before);
  assert.deepEqual([app(0), app(1)], ["He<strong>New</strong>llo!", "World"]);
  await Promise.resolve();
  assert.deepEqual([peer(0), peer(1)], ["He<strong>New</strong>llo!", "World"]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  assert.deepEqual([app(0), app(1), peer(0), peer(1)], ["Hello!", "World", "Hello!", "World"]);
});

const USED_UP = direction => ["That step could not be " + direction + " because someone else changed it.", "warn"];

test("Split: Ctrl+Z passing over a step a co-writer removed says so once and undoes the step before it", async t => {
  const show = await enter(t, twoBeats);
  views.Split.caret(null, "r1", 5);
  typeKeys(cell("r1"), "!");
  await flushed();
  breakUndoGroup();
  views.Split.caret(null, "r2", 5);
  typeKeys(cell("r2"), "?");
  await flushed();
  await Promise.resolve();
  assert.deepEqual([peer(0), peer(1)], ["Hello!", "World?"]);
  assert.equal(hook.nativePeer.delete("r2", 5, 6).kind, "written");
  await Promise.resolve();
  assert.deepEqual([app(0), app(1)], ["Hello!", "World"]);
  assert.equal(press(cell("r2"), "z"), true);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [USED_UP("undone")]);
  await Promise.resolve();
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual([app(0), app(1)], ["Hello", "World"]);
  assert.equal(press(cell("r1"), "z", { shiftKey: true }), true);
  await Promise.resolve();
  assert.deepEqual([app(0), peer(0)], ["Hello!", "Hello!"]);
  assert.equal(show.mock.callCount(), 1);
});

test("Split: Ctrl+Z whose only step a co-writer removed changes nothing and says so; an empty Ctrl+Z stays quiet", async t => {
  const show = await enter(t, twoBeats);
  assert.equal(press(cell("r1"), "z"), true);
  assert.equal(show.mock.callCount(), 0);
  views.Split.caret(null, "r2", 5);
  typeKeys(cell("r2"), "?");
  await flushed();
  await Promise.resolve();
  assert.equal(hook.nativePeer.delete("r2", 5, 6).kind, "written");
  await Promise.resolve();
  const before = structuredClone(hook.read().app);
  assert.equal(press(cell("r2"), "z"), true);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [USED_UP("undone")]);
  assert.deepEqual(hook.read().app, before);
  assert.equal(press(cell("r2"), "z"), true);
  assert.equal(show.mock.callCount(), 1);
});

test("Split: Ctrl+Shift+Z on a deletion a co-writer already made again changes nothing and says so", async t => {
  const show = await enter(t, twoBeats);
  views.Split.caret(null, "r1", 5);
  assert.equal(deleteIn(cell("r1"), cell("r1"), 3, 5), true);
  await flushed();
  assert.equal(app(), "Hel");
  assert.equal(press(cell("r1"), "z"), true);
  await Promise.resolve();
  assert.deepEqual([app(), peer()], ["Hello", "Hello"]);
  assert.equal(hook.nativePeer.delete("r1", 3, 5).kind, "written");
  await Promise.resolve();
  assert.equal(app(), "Hel");
  assert.equal(press(cell("r1"), "z", { shiftKey: true }), true);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [USED_UP("redone")]);
  await Promise.resolve();
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.equal(app(), "Hel");
});

const MOVED_ON = ["Something else has changed since — Ctrl+Z undoes one step at a time.", "warn"];
const shown = () => documentReader.current().rows.map(row => row.audioText);

function deleteNotice(t, id = "r2") {
  const action = t.mock.method(notices, "showAction");
  document.activeElement?.blur();
  selectBeats(id);
  assert.equal(press(document.body, "Delete", { ctrlKey: false }), true);
  assert.deepEqual(action.mock.calls.map(call => call.arguments.slice(0, 3)), [["1 beat deleted.", "ok", "Undo"]]);
  action.mock.restore();
  return action.mock.calls[0].arguments[3];
}

async function typeFirst(text) {
  views.Split.caret(null, "r1", 0);
  typeKeys(cell("r1"), text);
  await flushed();
}

for (const later of ["another shared script", "the same shared script entered again"]) {
  test(`Split: a shared delete notice's Undo clicked in ${later} warns and leaves its first step alone`, async t => {
    await enter(t, twoBeats);
    const undo = deleteNotice(t);
    const snapshot = hook.snapshot();
    assert.equal(hook.leave().ok, true);
    const show = later === "another shared script" ? await enter(t, [{ id: "r1", audioText: "Other" }])
      : t.mock.method(notices, "show", () => {});
    if (later !== "another shared script") {
      assert.deepEqual(await hook.enterFrom(snapshot), { ok: true });
      t.after(cleanSession);
    }
    const before = app();
    await typeFirst("X");
    undo();
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [MOVED_ON]);
    await Promise.resolve();
    assert.deepEqual([app(), peer()], ["X" + before, "X" + before]);
  });
}

test("Split: a shared delete notice's Undo clicked after leaving warns and leaves the standalone copy alone", async t => {
  await enter(t, twoBeats);
  const undo = deleteNotice(t);
  assert.equal(hook.leave().ok, true);
  const show = t.mock.method(notices, "show", () => {});
  views.Split.caret(null, "r1", 0);
  editSplitText(0, 0, "X");
  undo();
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [MOVED_ON]);
  assert.deepEqual(shown(), ["XHello"]);
});

test("Split: a standalone delete notice's Undo clicked after sharing warns and leaves the shared script alone", async t => {
  adoptReplacement(migrateRows({ schema: 2, title: "Native script", rows: structuredClone(twoBeats) }));
  const undo = deleteNotice(t);
  const show = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(cleanSession);
  await typeFirst("X");
  undo();
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [MOVED_ON]);
  await Promise.resolve();
  assert.deepEqual([app(), peer()], ["XHello", "XHello"]);
});

test("Split Visual: paste keeps usable letters around controls in plain and rich text", async t => {
  const show = await enter(t);
  const target = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
  for (const html of ["", "<strong>Desk</strong>"]) {
    target().focus();
    setCellSelection(target(), 1, 3);
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      files: [], types: html ? ["text/html", "text/plain"] : ["text/plain"],
      getData: type => type === "text/html" ? html : type === "text/plain" ? "\u0001De\u200bsk" : ""
    } });
    assert.equal(target().dispatchEvent(event), false);
    await flushed();
    assert.equal(hook.read().app.rows[0].visualText, html ? "L<strong>Desk</strong>k" : "LDeskk");
    assert.deepEqual(hook.read().app, hook.read().peer);
    assert.deepEqual(cellSelection(target()), { from: 5, to: 5 });
    assert.equal(press(target(), "z"), true);
    await flushed();
    assert.equal(hook.read().app.rows[0].visualText, "Look");
    assert.deepEqual(hook.read().app, hook.read().peer);
    assert.deepEqual(cellSelection(target()), { from: 1, to: 3 });
  }
  assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
});

for (const shared of [false, true]) test("Writer Visual ignores unusable paste over selected words, shared=" + shared, async t => {
  const rows = [{ id: "r1", audioText: "Hello", visualText: "Look" }];
  if (shared) await enter(t, rows);
  else adoptReplacement(migrateRows({ title: "Keep visual", rows, paragraphsDecided: true }));
  const { flow } = writer(t);
  flow.openVisual("r1");
  const target = document.querySelector(".wr-flow-visual-text");
  target.focus();
  const selection = document.getSelection();
  selection.setBaseAndExtent(target.firstChild, 3, target.firstChild, 1);
  function paste(html, plain) {
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      files: [], types: html ? ["text/html", "text/plain"] : ["text/plain"],
      getData: type => type === "text/html" ? html : type === "text/plain" ? plain : ""
    } });
    assert.equal(target.dispatchEvent(event), false);
  }
  const image = '<img src="cid:desk">';
  const video = '<a class="video-embed-card" href="https://youtu.be/abc">Watch</a>';
  for (const [html, text] of [["", ""], ["", "\u0001\u200b"], [image, ""], [image + " ", ""], [video, ""], ['<video src="https://example.org/a.mp4"></video>', ""]]) {
    paste(html, text);
    await flushed();
    assert.equal(documentReader.current().rows[0].visualText, "Look");
    assert.equal(target.innerHTML, "Look");
    assert.equal(document.activeElement, target);
    assert.equal(selection.toString(), "oo");
    assert.deepEqual([selection.anchorOffset, selection.focusOffset], [3, 1]);
    if (shared) assert.deepEqual(hook.read().peer, hook.read().app);
  }
  for (const [html, plain, expected, at] of [
    ['<video src="https://example.org/a.mp4"></video><strong>Desk</strong>', "Desk", "L<strong>Desk</strong>k", 5],
    ['<video src="https://example.org/a.mp4"></video>', "Desk", "LDeskk", 5],
    ['<video><source src="clip.mp4">Desk</video>', "movie", "LDeskk", 5],
    ['<picture><img src="cid:desk">Desk</picture>', "pic", "LDeskk", 5],
    ["", "\u0001Desk", "LDeskk", 5],
    ["<strong>Desk</strong>", "\u0001Desk", "L<strong>Desk</strong>k", 5],
    [image, "Desk", "LDeskk", 5],
    [image + " ", "Desk", "LDeskk", 5],
    ["<strong>Desk</strong> ", "Desk ", "L<strong>Desk</strong> k", 6],
    ["<span>\u200b</span> ", "Desk ", "LDesk k", 6],
    ["<span>\u0001</span> ", "Desk ", "LDesk k", 6],
    [image, "Desk https://youtu.be/abc",
      'LDesk <a href="https://youtu.be/abc" target="_blank" rel="noopener">https://youtu.be/abc</a>k', 26],
    [image + '<a href="https://youtu.be/abc">Desk</a>', "Desk",
      'L<a href="https://youtu.be/abc" target="_blank" rel="noopener">Desk</a>k', 5],
    [video + "<strong>Desk</strong>", "Watch Desk", "L<strong>Desk</strong>k", 5],
    ["", "\n", "L<br>k", 2]
  ]) {
    flow.openVisual("r1");
    target.focus();
    setCellSelection(target, 1, 3);
    paste(html, plain);
    await flushed();
    assert.equal(documentReader.current().rows[0].visualText, expected);
    assert.deepEqual(cellSelection(target), { from: at, to: at });
    if (shared) assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(press(target, "z"), true);
    await flushed();
    assert.equal(documentReader.current().rows[0].visualText, "Look");
    if (shared) assert.deepEqual(hook.read().peer, hook.read().app);
  }
});

for (const shared of [false, true]) for (const field of ["audioText", "visualText"]) for (const mode of ["copy", "cut"]) {
  test("Split keeps the space after a formatted word on " + mode + " in " + field + ", shared=" + shared, async t => {
    const rows = [{ id: "r1", [field]: "<strong>Desk</strong> work" }, { id: "r2", [field]: "work" }];
    if (shared) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Spacing", rows, paragraphsDecided: true }));
    const target = id => document.querySelector('#rows .cell-editable[data-id="' + id + '"][data-field="' + field + '"]');
    const parts = new Map();
    const data = {
      files: [], get types() { return [...parts.keys()]; },
      getData: type => parts.get(type) ?? "", setData: (type, value) => parts.set(type, value)
    };
    function transfer(type, id, to) {
      const cell = target(id);
      cell.focus();
      setCellSelection(cell, 0, to);
      const event = new window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: data });
      assert.equal(cell.dispatchEvent(event), false);
    }
    transfer(mode, "r1", 5);
    await flushed();
    assert.equal(data.getData("text/plain"), "Desk ");
    transfer("paste", "r2", 0);
    await flushed();
    assert.equal(documentReader.current().rows[1][field], "<strong>Desk</strong> work");
    assert.deepEqual(cellSelection(target("r2")), { from: 5, to: 5 });
    if (shared) assert.deepEqual(hook.read().app, hook.read().peer);
    assert.equal(press(target("r2"), "z"), true);
    await flushed();
    assert.equal(documentReader.current().rows[1][field], "work");
    if (shared) assert.deepEqual(hook.read().app, hook.read().peer);
  });
}

for (const field of ["audioText", "visualText"]) for (const caption of [false, true]) {
  test("Split video URL paste in " + field + " keeps the selected words unless a caption replaces them, caption=" + caption, async t => {
    await enter(t);
    const href = "https://example.org/film.mp4";
    const plain = (caption ? "Desk " : "") + href;
    const target = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="' + field + '"]');
    const row = () => hook.read().app.rows[0];
    const old = row()[field];
    target().focus();
    document.getSelection().setBaseAndExtent(target().firstChild, 3, target().firstChild, 1);
    assert.equal(pastePlain(target(), plain), true);
    await flushed();
    const expected = caption
      ? old.slice(0, 1) + 'Desk <a href="' + href + '" target="_blank" rel="noopener">' + href + "</a>" + old.slice(3) : old;
    const selection = () => {
      const range = readSelection(target(), document.getSelection());
      return [range?.anchor, range?.head];
    };
    const after = caption ? [plain.length + 1, plain.length + 1] : [3, 1];
    assert.equal(row()[field], expected);
    assert.deepEqual(row().imageLinks, [{ href, poster: true }]);
    assert.deepEqual(selection(), after);
    assert.deepEqual(hook.read().peer, hook.read().app);
    if (!caption) {
      assert.equal(pastePlain(target(), plain), true);
      await flushed();
      assert.deepEqual(selection(), after);
    }
    assert.equal(press(target(), "z"), true);
    await flushed();
    assert.equal(row()[field], old);
    assert.equal(row().imageLinks?.length ?? 0, 0);
    assert.deepEqual(selection(), [3, 1]);
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(press(target(), "y"), true);
    await flushed();
    assert.equal(row()[field], expected);
    assert.deepEqual(row().imageLinks, [{ href, poster: true }]);
    assert.deepEqual(selection(), after);
    assert.deepEqual(hook.read().peer, hook.read().app);
  });
}

for (const end of [2, 4]) test("Visual paste keeps a whole emoji at a partial selection ending at " + end, async t => {
  const face = String.fromCodePoint(0x1f600);
  await enter(t, [{ id: "r1", audioText: "Line", visualText: "a" + face + "bc" }]);
  const visual = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
  visual.focus();
  document.getSelection().setBaseAndExtent(visual.firstChild, 2, visual.firstChild, end);
  assert.equal(pastePlain(visual, "P"), true);
  await flushed();
  assert.equal(hook.read().app.rows[0].visualText, end === 2 ? "a" + face + "Pbc" : "aPc");
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(press(document.activeElement, "z"), true);
  assert.equal(hook.read().app.rows[0].visualText, "a" + face + "bc");
});

test("typing in a Visual cell re-enables the dismissed tag suggestion", async t => {
  await enter(t);
  const visual = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
  visual.focus();
  setCellSelection(visual, 4, 4);
  focusMemory().mutePrompt(visual);
  typeKeys(visual, "!");
  assert.equal(hook.read().app.rows[0].visualText, "Look!");
  assert.equal(focusMemory().promptMutedFor(), null);
});

test("Gallery Undo keeps newer typing and the pasted video", async t => {
  const show = await enter(t);
  const action = t.mock.method(notices, "showAction", () => {});
  views.Split.caret(null, "r1", 0);
  const href = "https://example.org/clip.mp4";
  assert.equal(pastePlain(cell(), href), true);
  assert.equal(action.mock.callCount(), 1);
  views.Split.caret(null, "r1", 0);
  typeKeys(cell(), "X");
  action.mock.calls[0].arguments[3]();
  assert.match(show.mock.calls.at(-1).arguments[0], /Something else has changed/);
  await flushed();
  assert.equal(app(), "XHello");
  assert.deepEqual(hook.read().app.rows[0].imageLinks, [{ href, poster: true }]);
  assert.deepEqual(hook.read().peer, hook.read().app);
});

for (const caption of [false, true]) test("Split pastes a video hyperlink with a named caption=" + caption, async t => {
  await enter(t);
  const action = t.mock.method(notices, "showAction", () => {});
  const href = "https://example.org/clip.mp4", label = caption ? "Desk" : href;
  const html = '<a href="' + href + '">' + label + '</a>';
  const target = cell();
  target.focus();
  setCellSelection(target, 1, 4);
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { types: ["text/html", "text/plain"],
    getData: type => type === "text/html" ? html : type === "text/plain" ? label : "" } });
  assert.equal(target.dispatchEvent(event), false);
  await flushed();
  const expected = caption ? 'H<a href="' + href + '" target="_blank" rel="noopener">Desk</a>o' : "Hello";
  assert.equal(app(), expected);
  assert.deepEqual(action.mock.calls.map(call => call.arguments.slice(0, 3)), [["Video added to beat A.1", "ok", "Undo"]]);
  assert.deepEqual(hook.read().app.rows[0].imageLinks, [{ href, poster: true }]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(press(cell(), "z"), true);
  await flushed();
  assert.equal(app(), "Hello");
  assert.equal(hook.read().app.rows[0].imageLinks?.length ?? 0, 0);
  assert.deepEqual(hook.read().peer, hook.read().app);
});
