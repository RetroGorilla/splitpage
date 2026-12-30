import "./_legacy-solo.mjs";
import { legacyNativeState } from "./_legacy-native-state.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { renderComments } from "../features/comments/comments.ts";

await bootApp(undefined, { onboarded: true });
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

async function enter(t, legacy = false) {
  adoptReplacement(script());
  const show = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await (legacy ? hook.enterFrom(legacyNativeState()) : hook.enter()), { ok: true });
  t.after(() => { if (sharedSession()) hook.leave(); });
  return show;
}

for (const [edit, from, to, peer, expected] of [
  ["splits before the selection", ["r1", 6], ["r1", 12], p => p.split("r1", 6), doc => doc.rows[1].id],
  ["joins the selected beat into the previous beat", ["r2", 0], ["r2", 6], p => p.join("r2", "r1"), () => "r1"],
  ["splits inside the selection", ["r1", 6], ["r1", 12], p => p.split("r1", 9), () => "r1"],
  ["types in another beat", ["r1", 6], ["r1", 12], p => p.type("r2", 0, "Peer "), () => "r1"]
]) {
  test(`a pending shared comment can be posted after a co-writer ${edit}`, async t => {
    const show = await enter(t);
    openWriter(t)(from, to).comment();
    assert.equal(find("#comment-modal").hidden, false);
    assert.equal(peer(hook.nativePeer).kind, "written");
    await until(agreed);
    const rowId = expected(currentDocument());
    post("Keep this note");
    await until(() => currentDocument().comments.length === 1 && agreed());
    assert.equal(currentDocument().comments[0].rowId, rowId);
    assert.equal(currentDocument().comments[0].body, "Keep this note");
    assert.equal(find("#comment-modal").hidden, true);
    assert.equal(show.mock.calls.filter(call => call.arguments[1] === "warn").length, 0);
  });
}

for (const [edit, peer] of [
  ["deletes the selection", p => p.delete("r2", 0, 6)],
  ["removes the beat", p => p.removeBeat("r2")]
]) {
  test(`a pending comment is available to copy after a co-writer ${edit}`, async t => {
    const show = await enter(t);
    openWriter(t)(["r2", 0], ["r2", 6]).comment();
    assert.equal(peer(hook.nativePeer).kind, "written");
    await until(agreed);
    post("Keep this note");
    assert.equal(currentDocument().comments.length, 0);
    assert.equal(find("#comment-modal").hidden, true);
    assert.match(find("#comments-list .typed-unsaved-text").value, /Keep this note/);
    assert.match(show.mock.calls.at(-1).arguments[0], /selected words could no longer be found/);
  });
}

test("a pending Split Visual comment follows its words when a co-writer joins the beat", async t => {
  await enter(t);
  assert.equal(hook.nativePeer.type("r2", 0, "Closer", "visualText").kind, "written");
  const cell = '#rows .cell-editable[data-id="r2"][data-field="visualText"]';
  await until(() => find(cell)?.textContent === "Closer");
  find(cell).focus();
  window.getSelection().selectAllChildren(find(cell));
  find(cell).parentElement.querySelector('button[data-cmd="comment"]').click();
  assert.equal(find("#comment-modal").hidden, false);
  assert.equal(hook.nativePeer.join("r2", "r1").kind, "written");
  await until(agreed);
  post("Check this shot");
  await until(() => currentDocument().comments.length === 1 && agreed());
  assert.match(currentDocument().rows[0].visualText, /class="cmt-anchor"[^>]*>Closer<\/span>/);
  assert.deepEqual(threads(currentDocument()).map(({ rowId, field, quotedText }) => [rowId, field, quotedText]),
    [["r1", "visualText", "Closer"]]);
});

for (const [edit, peer, where, state] of [
  ["joined the beat", p => p.join("r2", "r1"), /^Beat \D*1 · Visual$/, "No longer marked in script"],
  ["deleted the beat", p => p.removeBeat("r2"), /^Deleted beat · Visual$/, "No longer in script"]
]) test("the card of a comment posted while a co-writer " + edit + " says what happened to its words", async t => {
  await enter(t);
  assert.equal(hook.nativePeer.type("r2", 0, "Closer", "visualText").kind, "written");
  const cell = '#rows .cell-editable[data-id="r2"][data-field="visualText"]';
  await until(() => find(cell)?.textContent === "Closer" && agreed());
  hook.nativePeer.hold();
  assert.equal(peer(hook.nativePeer).kind, "written");
  find(cell).focus();
  window.getSelection().selectAllChildren(find(cell));
  find(cell).parentElement.querySelector('button[data-cmd="comment"]').click();
  post("Check this shot");
  await until(() => currentDocument().comments.length === 1);
  hook.nativePeer.deliver();
  await until(agreed);
  renderComments();
  assert.match(find("#comments-list .comment-loc").textContent, where);
  assert.equal(find("#comments-list .comment-quote-words").textContent, "Closer");
  assert.equal(find("#comments-list .comment-state-tag").textContent, state);
  assert.equal(find("#comments-list .jump-link"), null);
});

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

for (const [from, to, quote] of [[6, 12, "bright"], [19, 25, "Second"], [13, 25, "world Second"]]) {
  test("Writer comments on " + quote + " in a joined beat follow the selected words through peer typing and Undo", async t => {
    const show = await enter(t);
    assert.equal(hook.nativePeer.join("r2", "r1").kind, "written");
    await until(() => agreed() && hook.read().app.rows.length === 1);
    const before = hook.read();
    openWriter(t)(["r1", from], ["r1", to]).comment();
    assert.equal(find("#comment-modal")?.hidden, false);
    assert.deepEqual(hook.read(), before);
    assert.equal(hook.nativePeer.type("r1", 0, "Oh ").kind, "written");
    await until(() => agreed() && hook.read().app.rows[0].audioText.startsWith("Oh "));
    const unmarked = hook.read().app;
    post("Brighter?");
    await until(() => hook.read().peer.comments.length === 1 && agreed());
    const app = hook.read().app;
    assert.deepEqual(threads(app), [{ rowId: "r1", field: "audioText", quotedText: quote, body: "Brighter?", anchored: true }]);
    const box = document.createElement("div");
    box.innerHTML = app.rows[0].audioText;
    assert.equal([...box.querySelectorAll(".cmt-anchor")].map(node => node.textContent).join(" "), quote);
    assert.equal(box.textContent, "Oh Hello bright world Second beat");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
    assert.equal(hook.nativePeer.step("undo").kind, "written");
    await until(() => agreed() && hook.read().app.comments.length === 0);
    assert.deepEqual(hook.read().app, unmarked);
    assert.equal(hook.nativePeer.step("redo").kind, "written");
    await until(() => agreed() && hook.read().app.comments.length === 1);
    assert.deepEqual(hook.read().app, app);
  });
}

for (const visual of [false, true]) {
  test("Split " + (visual ? "Visual" : "Audio") + " marks words on both sides of a join with the same thread", async t => {
    const show = await enter(t);
    if (visual) assert.equal(hook.nativePeer.type("r2", 0, "Closer", "visualText").kind, "written");
    assert.equal(hook.nativePeer.join("r2", "r1", " / ").kind, "written");
    await until(() => agreed() && hook.read().app.rows.length === 1);
    const before = hook.read().app;
    const field = visual ? "visualText" : "audioText";
    const wrap = find('#rows .row[data-id="r1"] .' + (visual ? "visual" : "audio") + '-cell');
    const cell = wrap.querySelector(".cell-editable");
    cell.focus();
    const selection = window.getSelection();
    selection.selectAllChildren(cell);
    wrap.querySelector('button[data-cmd="comment"]').click();
    assert.equal(find("#comment-modal")?.hidden, false);
    post("Check both parts");
    await until(() => agreed() && hook.read().app.comments.length === 1);
    const app = hook.read().app;
    const [comment] = app.comments;
    assert.equal(comment.rowId, "r1");
    assert.equal(comment.field, field);
    const box = document.createElement("div");
    box.innerHTML = app.rows[0][field];
    const marked = [...box.querySelectorAll(".cmt-anchor")];
    assert.equal(marked.every(node => node.dataset.cmt === comment.id), true);
    assert.equal(marked.map(node => node.textContent).join(""), visual ? "LookCloser" : "Hello bright world / Second beat");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
    assert.equal(hook.nativePeer.step("undo").kind, "written");
    await until(() => agreed() && hook.read().app.comments.length === 0);
    assert.deepEqual(hook.read().app, before);
    assert.equal(hook.nativePeer.step("redo").kind, "written");
    await until(() => agreed() && hook.read().app.comments.length === 1);
    assert.deepEqual(hook.read().app, app);
  });
}

test("a peer unjoining the selected words before posting leaves both beats untouched", async t => {
  const show = await enter(t, true);
  assert.equal(hook.nativePeer.join("r2", "r1").kind, "written");
  await until(() => agreed() && hook.read().app.rows.length === 1);
  openWriter(t)(["r1", 13], ["r1", 25]).comment();
  assert.equal(find("#comment-modal")?.hidden, false);
  assert.equal(hook.nativePeer.unjoin("r2").kind, "written");
  await until(() => agreed() && hook.read().app.rows.length === 2);
  const before = hook.read();
  post("Brighter?");
  await settle();
  assert.deepEqual(hook.read(), before);
  assert.equal(show.mock.calls.at(-1)?.arguments[1], "warn");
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
