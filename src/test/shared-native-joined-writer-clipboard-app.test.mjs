import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const peer = hook.nativePeer;
const root = () => document.getElementById("writer-doc");
const point = (rowId, offset) => ({ kind: "beat", rowId, offset });

async function openJoinedWriter(t) {
  adoptReplacement(migrateRows({ title: "Script", paragraphsDecided: true, rows: [
    { id: "r1", audioText: "ab" },
    { id: "r2", audioText: "cd", visualText: "shot" },
    { id: "r3", audioText: "ef", paragraphStart: true }
  ] }));
  const writer = writerControls();
  t.after(() => {
    writer.closeWriter();
    if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true });
  });
  assert.deepEqual(await hook.enter(), { ok: true });
  assert.equal(peer.join("r2", "r1", " ").kind, "written");
  await Promise.resolve();
  writer.openWriter();
  return t.mock.method(notices, "show", () => {});
}

function select(anchor, head = anchor) {
  root().focus();
  writerControls().writerFlowControl().place({ anchor, head });
  document.dispatchEvent(new window.Event("selectionchange"));
}

function clipboard(type, data) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: data });
  root().dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}

function replay(key) {
  const event = new window.KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true });
  root().dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}

async function assertRows(rows) {
  await Promise.resolve();
  const { app, peer } = hook.read();
  assert.deepEqual(app, peer);
  assert.deepEqual(app.rows.map(row => [row.audioText, row.visualText]), rows);
}

test("Writer Cut removes the whole joined beat and restores its members in one undo", async t => {
  await openJoinedWriter(t);
  select(point("r1", 0), point("r3", 0));
  peer.hold();
  assert.equal(peer.type("r3", 2, "!").kind, "written");
  const copied = new Map();
  clipboard("cut", { setData: (type, value) => copied.set(type, value) });
  assert.equal(copied.get("text/plain"), "ab cd");
  peer.deliver();
  await assertRows([["ef!", ""]]);
  replay("z");
  await assertRows([["ab cd", "shot"], ["ef!", ""]]);
  replay("y");
  await assertRows([["ef!", ""]]);
});

test("Writer multiline paste keeps the joined Visual and a concurrent edit in the split suffix", async t => {
  const show = await openJoinedWriter(t);
  select(point("r1", 1));
  peer.hold();
  assert.equal(peer.type("r2", 1, "!").kind, "written");
  assert.equal(peer.type("r2", 4, " wide", "visualText").kind, "written");
  clipboard("paste", { types: ["text/plain"], getData: type => type === "text/plain" ? "One\nTwo" : "" });
  peer.deliver();
  await assertRows([["aOne", "shot wide"], ["Twob c!d", ""], ["ef", ""]]);
  replay("z");
  await assertRows([["ab c!d", "shot wide"], ["ef", ""]]);
  replay("y");
  await assertRows([["aOne", "shot wide"], ["Twob c!d", ""], ["ef", ""]]);
  assert.equal(show.mock.callCount(), 0);
});
