import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import {
  adoptReplacement, currentDocument, onDocumentReplaced, onRefresh, projectedSession, sharedSession
} from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { forceLeaveSharedSession, nativeEditorActive } from "../bootstrap/wiring/shared-session.ts";
import { mountSharedSessionFeature, stopSharedSessionFeature } from "../bootstrap/wiring/shared-startup.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { onPainted } from "../features/rows/render.ts";
import { setTimeout as delay } from "node:timers/promises";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;

function resetToLegacy(rows = [
  { id: "r1", audioText: "Hello", visualText: "Look" },
  { id: "r2", audioText: "There", visualText: "" }
]) {
  if (sharedSession() && !hook.leave().ok) forceLeaveSharedSession();
  if (projectedSession() && !sharedSession()) hook.leaveSoloFormat4();
  const allowed = () => ({ allowed: true });
  adoptReplacement(
    migrateRows({ schema: 2, title: "Solo script", rows }),
    createSessionCapabilities("standalone", { edit: allowed, comment: allowed })
  );
}

function typeInCell(cell, text) {
  const selection = window.getSelection();
  const node = cell.firstChild;
  const range = document.createRange();
  const end = node && node.nodeType === 3 ? node.data.length : cell.childNodes.length;
  range.setStart(node ?? cell, end);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  const input = new window.InputEvent("beforeinput", {
    bubbles: true, cancelable: true, inputType: "insertText", data: text
  });
  cell.dispatchEvent(input);
}

test("enterSoloFormat4 rolls back cleanly when a replacement listener throws", t => {
  resetToLegacy();
  t.after(resetToLegacy);
  t.mock.method(console, "error", () => {});
  let armed = true;
  const stop = onDocumentReplaced(() => {
    if (!armed) return;
    armed = false;
    throw new Error("replacement boom");
  });
  t.after(stop);
  const outcome = hook.enterSoloFormat4();
  assert.deepEqual(outcome, { ok: false, reason: "enter-failed" });
  assert.equal(projectedSession(), false);
  assert.equal(nativeEditorActive(), false);
  assert.equal(currentDocument()?.title, "Solo script");
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  assert.deepEqual(hook.leaveSoloFormat4(), { ok: true });
});

test("shared entry refuses while solo Format 4 is active and replacement releases the solo backend", async t => {
  resetToLegacy();
  t.after(resetToLegacy);
  t.mock.method(notices, "show", () => {});
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  assert.equal(nativeEditorActive(), true);
  assert.deepEqual(await hook.enter(), { ok: false, reason: "projected" });
  assert.equal(projectedSession(), true);
  assert.equal(sharedSession(), false);
  adoptReplacement(migrateRows({ schema: 2, title: "Replaced", rows: [{ id: "r9", audioText: "New", visualText: "" }] }));
  assert.equal(projectedSession(), false);
  assert.equal(nativeEditorActive(), false);
  assert.deepEqual(hook.leaveSoloFormat4(), { ok: false, reason: "not-solo-format4" });
  assert.equal(currentDocument()?.title, "Replaced");
});

test("solo Format 4 Split typing uses the already-shown fast path and schedules throttled production refresh", async t => {
  resetToLegacy();
  t.after(resetToLegacy);
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  let screens = 0;
  const refreshed = [];
  t.after(onPainted(kind => { if (kind === "screen") screens++; }));
  t.after(onRefresh(jobs => { refreshed.push(...jobs); }));
  const cell = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
  assert.ok(cell);
  cell.focus();
  typeInCell(cell, " ");
  assert.equal(screens, 0);
  assert.equal(currentDocument()?.rows[0]?.audioText, "Hello ");
  typeInCell(cell, "world ");
  assert.equal(screens, 0);
  assert.equal(currentDocument()?.rows[0]?.audioText, "Hello world ");
  await delay(250);
  assert.ok(refreshed.includes("production"));
  assert.deepEqual(hook.leaveSoloFormat4(), { ok: true });
});

test("solo Format 4 Writer typing skips full screen and Writer repaints while updating the model and scheduling stats", async t => {
  resetToLegacy();
  t.after(resetToLegacy);
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  const control = writerControls();
  control.openWriter();
  t.after(() => { control.closeWriter(); });
  await Promise.resolve();
  const flow = control.writerFlowControl();
  const repaints = t.mock.method(flow, "repaint");
  let screens = 0;
  const refreshed = [];
  t.after(onPainted(kind => { if (kind === "screen") screens++; }));
  t.after(onRefresh(jobs => { refreshed.push(...jobs); }));
  const root = document.getElementById("writer-doc");
  const beat = root.querySelector('.wr-beat[data-id="r1"]');
  assert.ok(beat);
  root.focus();
  typeInCell(beat, " ");
  typeInCell(beat, "world ");
  assert.equal(screens, 0);
  assert.equal(repaints.mock.callCount(), 0);
  assert.equal(currentDocument()?.rows[0]?.audioText, "Hello world ");
  await delay(250);
  assert.ok(refreshed.includes("production"));
  assert.ok(refreshed.includes("writerStats"));
  control.closeWriter();
  assert.equal(document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]')?.textContent, "Hello world ");
  assert.deepEqual(hook.leaveSoloFormat4(), { ok: true });
});

test("solo Format 4 falls back to full screen paint when typing produces cue markup", t => {
  resetToLegacy([{ id: "r1", audioText: "SFX", visualText: "" }]);
  t.after(resetToLegacy);
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  let screens = 0;
  t.after(onPainted(kind => { if (kind === "screen") screens++; }));
  const cell = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
  assert.ok(cell);
  cell.focus();
  typeInCell(cell, ":");
  assert.ok(screens > 0);
  assert.match(currentDocument()?.rows[0]?.audioText ?? "", /cue/);
  assert.deepEqual(hook.leaveSoloFormat4(), { ok: true });
});

test("shared Format 4 Split and Writer typing use the fast path and update no-gap past empty and break-only beats", async t => {
  resetToLegacy([
    { id: "r1", audioText: "Alpha", visualText: "" },
    { id: "r2", audioText: "", visualText: "" },
    { id: "r2b", audioText: "<br>", visualText: "" },
    { id: "r3", audioText: "Beta", visualText: "" }
  ]);
  t.after(resetToLegacy);
  t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enter(), { ok: true });
  let screens = 0;
  t.after(onPainted(kind => { if (kind === "screen") screens++; }));
  const cell = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
  assert.ok(cell);
  cell.focus();
  typeInCell(cell, " ");
  assert.equal(screens, 0);
  assert.equal(currentDocument()?.rows[0]?.audioText, "Alpha ");
  const control = writerControls();
  control.openWriter();
  t.after(() => { control.closeWriter(); });
  await Promise.resolve();
  const flow = control.writerFlowControl();
  const repaints = t.mock.method(flow, "repaint");
  screens = 0;
  const root = document.getElementById("writer-doc");
  const beat1 = root.querySelector('.wr-beat[data-id="r1"]');
  const beat3 = root.querySelector('.wr-beat[data-id="r3"]');
  assert.ok(beat1 && beat3);
  assert.equal(beat3.classList.contains("no-gap"), true);
  root.focus();
  typeInCell(beat1, "x");
  await delay(50);
  assert.equal(screens, 0);
  assert.equal(repaints.mock.callCount(), 0);
  assert.equal(beat3.classList.contains("no-gap"), false);
  typeInCell(beat1, " ");
  assert.equal(screens, 0);
  assert.equal(repaints.mock.callCount(), 0);
  assert.equal(beat3.classList.contains("no-gap"), true);
  assert.deepEqual(hook.leave(), { ok: true });
});

test("stopping the shared-session feature during solo Format 4 lands a legacy standalone owner", t => {
  resetToLegacy();
  t.after(() => {
    mountSharedSessionFeature();
    resetToLegacy();
  });
  assert.deepEqual(hook.enterSoloFormat4(), { ok: true });
  assert.equal(projectedSession(), true);
  assert.equal(nativeEditorActive(), true);
  stopSharedSessionFeature();
  assert.equal(projectedSession(), false);
  assert.equal(nativeEditorActive(), false);
  assert.equal(currentDocument()?.title, "Solo script");
});
