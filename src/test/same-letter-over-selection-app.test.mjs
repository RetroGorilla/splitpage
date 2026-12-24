import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo } from "./_solo-format4.mjs";
import { currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);
const hook = window.__sharedTest;
const wait = () => new Promise(resolve => { setTimeout(resolve, 40); });
const TEXT = "Middle part";
const FIELDS = ["Split title", "Writer title", "Writer heading"];

async function open(t, shared, field) {
  openSolo(t, { title: TEXT, rows: [{ id: "r1", audioText: "One", visualText: "" }],
    sections: [{ id: "s1", name: TEXT, firstSceneId: "r1" }] });
  if (shared) {
    assert.deepEqual(await hook.enter(), { ok: true });
    t.after(() => { if (sharedSession()) hook.leave(); });
  }
  t.mock.method(notices, "show", () => {});
  if (field.startsWith("Writer")) {
    writerControls().openWriter();
    t.after(() => writerControls().closeWriter());
  }
  await wait();
}

async function select(field, from, to) {
  if (field.endsWith("title")) {
    const input = document.getElementById(field === "Split title" ? "doc-title" : "writer-title");
    input.focus();
    input.setSelectionRange(from, to);
  } else {
    document.getElementById("writer-doc").focus();
    await wait();
    const point = offset => ({ kind: "heading", sceneId: "s1", offset });
    writerControls().writerFlowControl().place({ anchor: point(from), head: point(to) });
  }
  document.dispatchEvent(new window.Event("selectionchange"));
}

async function type(text) {
  const active = document.activeElement;
  const range = active instanceof window.HTMLInputElement ? null : document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: text });
  Object.defineProperty(event, "getTargetRanges", { value: () => range ? [range] : [] });
  if (active.dispatchEvent(event)) {
    active.setRangeText(text, active.selectionStart, active.selectionEnd, "end");
    active.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  }
  await wait();
}

async function paste(text) {
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { files: [], types: ["text/plain"],
    getData: kind => kind === "text/plain" ? text : "" } });
  document.activeElement.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  await wait();
}

const stored = field => field.endsWith("title") ? currentDocument().title : currentDocument().sections[0].name;

const CASES = [
  { name: "the selected letter", from: 10, to: 11, text: "t" },
  { name: "the selected word", from: 7, to: 11, text: "part" },
  { name: "a selection with its first letter", from: 7, to: 11, text: "p" },
  { name: "a selection with its last letter", from: 7, to: 11, text: "t" }
];

for (const shared of [false, true]) for (const field of FIELDS) for (const [way, enter] of [["typing", type], ["pasting", paste]]) {
  for (const { name, from, to, text } of CASES.filter(item => way === "pasting" || item.text.length === 1)) {
    test(`${shared ? "shared" : "solo"} ${field}: ${way} over ${name} leaves the caret after it`, async t => {
      await open(t, shared, field);
      await select(field, from, to);
      await enter(text);
      await type("X");
      await type("Y");
      assert.equal(stored(field), TEXT.slice(0, from) + text + "XY" + TEXT.slice(to));
    });
  }
}
