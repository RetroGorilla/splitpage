import assert from "node:assert/strict";
import { test } from "node:test";
import { enterPeerTyping, flush, replica, written } from "./_peer-typing.mjs";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { openFormat4LiveSession } from "../adapters/collab/format4/live-session.ts";
import { sanitizeHtml, scriptCellOf } from "../bootstrap/richtext.ts";
import { leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";

const ROWS = [["r1", "Lead"], ["r2", "Opening", "a slow"], ["r3", "Tail"]];
const UPPER = ["LeadOpening", "a slow"];

function joinWhileVisualIsTyped(ann, bob) {
  const at = bob.commands.anchorText({ beat: "r2", cell: "visual" }, 6);
  written(bob.commands.typeText(at.range, " pan", {}));
  written(ann.commands.joinRow("r2", "r1", ""));
  const typed = bob.encodeState();
  applyNativePeerUpdate(bob, ann.encodeState());
  applyNativePeerUpdate(ann, typed);
}

function storedBroken(document) {
  const options = { actor: "Ann", sanitize: sanitizeHtml };
  const ann = openFormat4LiveSession({ kind: "document", document,
    conversion: { cells: scriptCellOf, creation: document.docId, at: "2026-12-22", by: "Ann" } }, options);
  const bob = replica(ann);
  joinWhileVisualIsTyped(ann, bob);
  const state = ann.encodeState();
  ann.close();
  bob.close();
  return state;
}

for (const view of ["Split", "Writer"]) for (const stored of [false, true]) {
  const name = `${view}, ${stored ? "a stored script" : "a live join"}`;
  async function enter(t) {
    const f = await enterPeerTyping(t, view, ROWS, stored ? storedBroken : undefined);
    if (!stored) joinWhileVisualIsTyped(f.peer, f.local);
    const [upper, ...rest] = f.local.document().rows;
    assert.deepEqual([upper.audioText, rest[0].id, rest[0].audioText], ["LeadOpening", "r2", ""]);
    await Promise.resolve();
    f.show.mock.resetCalls();
    return f;
  }

  test(`${name}: typing in a beat that kept only its Visual is stored and Undo takes it back`, async t => {
    const f = await enter(t);
    f.place("r2", 0);
    f.type("Hi");
    assert.deepEqual(f.show.mock.calls, []);
    flush();
    await f.agree([UPPER, ["Hi", " pan"], "Tail"]);
    assert.deepEqual(f.caret(), { row: 1, anchor: 2, head: 2 });
    assert.equal(sharedUndoRoute().actions.undo().ok, true);
    await f.agree([UPPER, ["", " pan"], "Tail"]);
    f.place("r2", 0);
    f.type("Yo");
    await f.agree([UPPER, ["Yo", " pan"], "Tail"]);
    f.place("r3", 4);
    f.type("!");
    await f.agree([UPPER, ["Yo", " pan"], "Tail!"]);
    assert.deepEqual(f.show.mock.calls, []);
    assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  });

  test(`${name}: Enter splits a beat that kept only its Visual`, async t => {
    const f = await enter(t);
    f.place("r2", 0);
    assert.equal(f.key("Enter", view === "Split" ? { altKey: true } : {}), true);
    assert.equal(f.local.document().rows.length, 4);
    assert.deepEqual(f.show.mock.calls, []);
    f.type("New");
    flush();
    assert.equal(f.local.document().rows.filter(row => row.audioText === "New").length, 1);
    f.send(f.local, f.peer);
    assert.deepEqual(f.peer.document().rows, f.local.document().rows);
  });

  test(`${name}: Backspace joins a beat that kept only its Visual to the beat above`, async t => {
    const f = await enter(t);
    f.place("r2", 0);
    assert.equal(f.key("Backspace"), true);
    assert.deepEqual(f.show.mock.calls.map(call => call.arguments[0]), ["Joined the beats and kept both visuals."]);
    await f.agree([["LeadOpening", "a slow<br> pan"], "Tail"]);
    assert.deepEqual(f.caret(), { row: 0, anchor: 11, head: 11 });
    assert.equal(sharedUndoRoute().actions.undo().ok, true);
    await f.agree([UPPER, ["", " pan"], "Tail"]);
    f.place("r2", 0);
    f.type("Hi");
    await f.agree([UPPER, ["Hi", " pan"], "Tail"]);
  });
}

test("two writers typing at once in a beat that kept only its Visual both keep their words", async t => {
  const f = await enterPeerTyping(t, "Split", ROWS, storedBroken);
  f.place("r2", 0);
  f.type("Hi");
  const at = f.peer.commands.anchorText({ beat: "r2", cell: "narration" }, 0);
  assert.equal(at.kind, "anchored");
  written(f.peer.commands.typeText(at.range, "Yo", {}));
  flush();
  f.send(f.local, f.peer);
  f.send(f.peer, f.local);
  const text = f.local.document().rows[1].audioText;
  assert.equal(["HiYo", "YoHi"].includes(text), true, text);
  await f.agree([UPPER, [text, " pan"], "Tail"]);
});
