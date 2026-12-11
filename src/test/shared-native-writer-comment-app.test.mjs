import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const find = selector => document.querySelector(selector);
const settle = () => new Promise(resolve => setImmediate(resolve));
const ROWS = [{ id: "r1", audioText: "Hello <strong>bright</strong> world", visualText: "Look" }, { id: "r2", audioText: "Second beat" }];
const agreed = () => JSON.stringify(hook.read().app) === JSON.stringify(hook.read().peer);
const anchorless = html => html.replace(/data-cmt="[^"]*"/g, 'data-cmt="X"');
const threads = doc => doc.comments.map(({ rowId, field, quotedText, body, anchorId, id }) => ({ rowId, field, quotedText, body, anchored: anchorId === id }));

async function until(predicate) {
  for (let tick = 0; tick < 40 && !predicate(); tick++) await settle();
  assert.ok(predicate(), "the expected editor update occurred");
}

function script() {
  return migrateRows(structuredClone({ schema: 2, title: "Writer comments", rows: ROWS }));
}

function openWriter(t) {
  const control = writerControls();
  control.openWriter();
  t.after(control.closeWriter);
  find("#writer-doc").focus();
  const flow = control.writerFlowControl();
  return (from, to) => {
    flow.place({ anchor: { kind: "beat", rowId: from[0], offset: from[1] }, head: { kind: "beat", rowId: to[0], offset: to[1] } });
    document.dispatchEvent(new window.Event("selectionchange"));
    return flow;
  };
}

function post(body) {
  const box = find("#comment-body-editable");
  assert.ok(box, "the comment composer opened");
  const name = find("#comment-name");
  if (name && !name.readOnly) name.value = "Ann";
  box.textContent = body;
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
  find("#comment-post").click();
}

async function enter(t) {
  adoptReplacement(script());
  const show = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => { if (sharedSession()) hook.leave(); });
  return show;
}

test("a Writer selection comment in a shared script anchors the words standalone anchors, for everyone, and Undo removes it whole", async t => {
  adoptReplacement(script());
  const soloSelect = openWriter(t);
  soloSelect(["r1", 6], ["r1", 12]).comment();
  post("Brighter?");
  const solo = { audio: anchorless(currentDocument().rows[0].audioText), threads: threads(currentDocument()) };
  writerControls().closeWriter();
  assert.match(solo.audio, /cmt-anchor/);
  assert.deepEqual(solo.threads, [{ rowId: "r1", field: "audioText", quotedText: "bright", body: "Brighter?", anchored: true }]);

  const show = await enter(t);
  const before = hook.read().app;
  openWriter(t)(["r1", 6], ["r1", 12]);
  const button = find('.writer-bar .wr-fmt[data-cmd="comment"]');
  assert.equal(button.disabled, false);
  button.click();
  assert.deepEqual(hook.read().app, before);
  post("Brighter?");
  await until(() => hook.read().peer.comments.length === 1 && agreed());
  const app = hook.read().app;
  assert.deepEqual({ audio: anchorless(app.rows[0].audioText), threads: threads(app) }, solo);
  assert.equal(show.mock.calls.filter(call => call.arguments[1] === "warn").length, 0);

  assert.equal(hook.nativePeer.step("undo").kind, "written");
  await until(() => hook.read().peer.comments.length === 0 && agreed());
  assert.deepEqual(hook.read().app, before);
  assert.equal(hook.nativePeer.step("redo").kind, "written");
  await until(() => hook.read().peer.comments.length === 1 && agreed());
  assert.equal(anchorless(hook.read().app.rows[0].audioText), solo.audio);
});

test("a Writer selection that crosses beats is refused in a shared script with standalone's notice", async t => {
  adoptReplacement(script());
  const soloShow = t.mock.method(notices, "show", () => {});
  const soloSelect = openWriter(t);
  const soloBefore = JSON.stringify(currentDocument());
  soloSelect(["r1", 6], ["r2", 3]).comment();
  assert.equal(JSON.stringify(currentDocument()), soloBefore);
  assert.equal(find("#comment-modal")?.hidden ?? true, true);
  const soloNotices = soloShow.mock.calls.map(call => call.arguments);
  writerControls().closeWriter();
  soloShow.mock.restore();
  assert.deepEqual(soloNotices, [["Select some text inside one beat, then add a comment.", "warn"]]);

  const show = await enter(t);
  const before = hook.read();
  openWriter(t)(["r1", 6], ["r2", 3]).comment();
  assert.deepEqual(hook.read(), before);
  assert.equal(find("#comment-modal")?.hidden ?? true, true);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), soloNotices);
});

test("in a beat a co-writer joined, the first part's words take a comment and the joined part's words are refused without a write", async t => {
  const show = await enter(t);
  assert.equal(hook.nativePeer.join("r2", "r1").kind, "written");
  await until(() => agreed() && hook.read().app.rows.length === 1);
  const select = openWriter(t);
  const before = hook.read();
  select(["r1", 19], ["r1", 25]).comment();
  assert.equal(find("#comment-modal")?.hidden ?? true, true);
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["This is not available in a shared session yet.", "warn"]]);
  select(["r1", 6], ["r1", 12]).comment();
  post("Brighter?");
  await until(() => hook.read().peer.comments.length === 1 && agreed());
  assert.deepEqual(threads(hook.read().app).map(thread => thread.quotedText), ["bright"]);
});

test("a co-writer typing in the beat while the Writer comment is open keeps every letter, and the comment lands on the chosen words", async t => {
  await enter(t);
  openWriter(t)(["r1", 6], ["r1", 12]).comment();
  assert.equal(hook.nativePeer.type("r1", 0, "Oh ").kind, "written");
  await until(() => hook.read().app.rows[0].audioText.startsWith("Oh "));
  hook.nativePeer.hold("updates");
  assert.equal(hook.nativePeer.type("r1", 3, "so ").kind, "written");
  post("Brighter?");
  await until(() => hook.read().app.comments.length === 1);
  hook.nativePeer.release("forward");
  await until(agreed);
  const app = hook.read().app;
  assert.equal(app.rows[0].audioText.replace(/<[^>]+>/g, ""), "Oh so Hello bright world");
  assert.match(app.rows[0].audioText, /<span class="cmt-anchor" data-cmt="[^"]+"><strong>bright<\/strong><\/span>|<strong><span class="cmt-anchor" data-cmt="[^"]+">bright<\/span><\/strong>/);
  assert.deepEqual(threads(app).map(thread => thread.quotedText), ["bright"]);
});
