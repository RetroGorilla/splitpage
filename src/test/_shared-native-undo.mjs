import "./_legacy-solo.mjs";
import assert from "node:assert/strict";
import { after } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { adoptReplacement } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { posToDom } from "../features/common/cell-dom.ts";
import { convertJoinHead } from "../adapters/collab/native/convert-joins.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { scriptCellOf, sanitizeHtml } from "../bootstrap/richtext.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { beforeInput, cleanSession } from "./_native-input.mjs";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);
export const hook = window.__sharedTest;
export const STALE = ["The editor lost your place. Click where you want to edit and try again.", "warn"];
export const PENDING = ["An edit is still in progress. Finish it before trying again.", "warn"];
export const UNAVAILABLE = ["This is not available in a shared session yet.", "warn"];
export const cell = (id = "r1") => document.querySelector('#rows .cell-editable[data-id="' + id + '"][data-field="audioText"]');
export const beat = (id = "r1") => document.querySelector('#writer-doc .wr-beat[data-id="' + id + '"]');
export const root = () => document.getElementById("writer-doc");
export const app = (index = 0) => hook.read().app.rows[index].audioText;
export const peer = (index = 0) => hook.read().peer.rows[index].audioText;
export const flushed = () => delay(55);
export function deleteIn(target, host, from, to, direction = "Backward") {
  const start = posToDom(host, from), end = posToDom(host, to), range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContent" + direction });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}
export function press(target, key, extra = {}) {
  const event = new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ctrlKey: true, ...extra });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}
export function typeKeys(target, keys) {
  for (const key of keys) assert.equal(beforeInput(target, "insertText", key), true, "key " + JSON.stringify(key));
}
export function pastePlain(target, text) {
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { types: ["text/plain"], getData: type => type === "text/plain" ? text : "" } });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}
export function nativeBytes(doc, command) {
  const native = openNativeSession({ kind: "document", document: doc, conversion: {
    cells: scriptCellOf, creation: doc.docId, at: "2026-11-20", by: "Writer"
  } }, { actor: "Writer", sanitize: sanitizeHtml });
  try {
    command?.(native);
    return native.encodeState();
  } finally { native.close(); }
}
export async function enter(t, rows = [{ id: "r1", audioText: "Hello", visualText: "Look" }], command, sections, upgraded = false, { legacy = false } = {}) {
  const doc = migrateRows({ schema: 2, title: "Native script", rows, sections });
  adoptReplacement(doc);
  const show = t.mock.method(notices, "show", () => {});
  const bytes = command || upgraded || legacy ? nativeBytes(doc, command) : null;
  assert.deepEqual(await (bytes ? hook.enterFrom(upgraded ? convertJoinHead(bytes).state : bytes) : hook.enter()), { ok: true });
  t.after(cleanSession);
  return show;
}
export const joined = native => assert.equal(native.commands.joinRow("r2", "r1", " ").kind, "written");
export function writer(t) {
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
export const markdownEnter = () => press(root(), "Enter", { ctrlKey: false });
export function assignWriterVisual(text) {
  document.getElementById("wr-visual").click();
  const target = document.querySelector(".wr-flow-visual-text");
  assert.equal(document.activeElement, target);
  target.textContent = text;
  target.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  document.querySelector(".wr-flow-visual-close").click();
}
export async function rejoinedWriter(t) {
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
  async function check(expected, selection) {
    await Promise.resolve();
    assert.deepEqual(rows(), expected);
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.deepEqual(view.at(), selection);
  }
  return { view, id, rows, before, visuals, show, check };
}
export function visualClipboard() {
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
export const views = {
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
export function editSplitText(from, to, text, direction = "Backward") {
  const target = cell();
  const inputType = text ? "insertText" : "deleteContent" + direction;
  if (text ? beforeInput(target, inputType, text) : deleteIn(target, target, from, to, direction)) return;
  const old = target.textContent;
  target.textContent = old.slice(0, from) + text + old.slice(to);
  setCellSelection(target, from + text.length);
  target.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType, data: text || null }));
}
export function search(t, needle, replacement) {
  assert.equal(appActions.invoke("find", "menu").kind, "ran");
  t.after(() => document.getElementById("find-close").click());
  const field = document.getElementById("find-input");
  field.value = needle;
  field.dispatchEvent(new window.Event("input", { bubbles: true }));
  document.getElementById("replace-input").value = replacement;
  return field;
}
export const threeBeats = () => [...twoBeats, { id: "r3", audioText: "Again" }];
export const fourBeats = () => [...threeBeats(), { id: "r4", audioText: "Last" }];
export const rowOrder = () => hook.read().app.rows.map(row => row.id);
export async function keepAdjacentAfterPeerMove(t, open, move) {
  const show = await enter(t, fourBeats()), view = open(t);
  assert.equal(hook.nativePeer.moveBeat("r3", null).kind, "written");
  assert.deepEqual(rowOrder(), ["r1", "r2", "r3", "r4"]);
  move(view);
  await Promise.resolve();
  assert.deepEqual(rowOrder(), ["r2", "r1", "r4", "r3"]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
}
export const twoBeats = [{ id: "r1", audioText: "Hello" }, { id: "r2", audioText: "World" }];
