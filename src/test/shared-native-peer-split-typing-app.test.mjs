import { legacyNativeState } from "./_legacy-native-state.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { enterPeerTyping, flush, written } from "./_peer-typing.mjs";
import { leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

const BEAT = "alpha beta gamma";

function enter(t, view, legacy, rows = [["r1", BEAT], ["r2", "Last"]]) {
  return enterPeerTyping(t, view, rows, legacy ? legacyNativeState : undefined);
}

for (const legacy of [false, true]) for (const view of ["Split", "Writer"]) {
  const name = `${view}${legacy ? ", old format" : ""}`;

  test(`${name}: a letter waiting when a co-writer splits the beat above it follows its words`, async t => {
    const f = await enter(t, view, legacy);
    f.place("r1", BEAT.length);
    f.type("!");
    f.peerSplits(6);
    f.send(f.peer, f.local);
    flush();
    assert.deepEqual(f.caret(), { row: 1, anchor: 11, head: 11 });
    f.type("?");
    await f.agree(["alpha ", "beta gamma!?", "Last"]);
    assert.deepEqual(f.show.mock.calls, []);
    assert.equal(sharedUndoRoute().actions.undo().ok, true);
    await f.agree(["alpha ", "beta gamma", "Last"]);
    assert.deepEqual(f.caret(), { row: 1, anchor: 10, head: 10 });
    assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  });

  test(`${name}: a letter waiting mid-word when the split arrives stays between its neighbours`, async t => {
    const f = await enter(t, view, legacy);
    f.place("r1", 8);
    f.type("x");
    f.peerSplits(3);
    f.send(f.peer, f.local);
    flush();
    assert.deepEqual(f.caret(), { row: 1, anchor: 6, head: 6 });
    f.type("y");
    await f.agree(["alp", "ha bexyta gamma", "Last"]);
    assert.deepEqual(f.show.mock.calls, []);
  });

  test(`${name}: Backspace right after a letter reaches the new beat when the split arrives between them`, async t => {
    const f = await enter(t, view, legacy);
    f.place("r1", BEAT.length);
    f.type("!");
    f.peerSplits(6);
    f.send(f.peer, f.local);
    f.press("deleteContentBackward", null, [BEAT.length - 1, BEAT.length + 1]);
    await f.agree(["alpha ", "beta gamm", "Last"]);
    assert.deepEqual(f.caret(), { row: 1, anchor: 9, head: 9 });
    f.type("a");
    await f.agree(["alpha ", "beta gamma", "Last"]);
    assert.deepEqual(f.show.mock.calls, []);
  });

  test(`${name}: a word waiting to be replaced below the split is replaced there`, async t => {
    const f = await enter(t, view, legacy);
    f.place("r1", 11, 16);
    f.type("delta");
    f.peerSplits(6);
    f.send(f.peer, f.local);
    flush();
    assert.deepEqual(f.caret(), { row: 1, anchor: 10, head: 10 });
    await f.agree(["alpha ", "beta delta", "Last"]);
    assert.equal(sharedUndoRoute().actions.undo().ok, true);
    await f.agree(["alpha ", "beta gamma", "Last"]);
    assert.deepEqual(f.show.mock.calls, []);
  });

  test(`${name}: a letter typed and deleted before the split arrives leaves the caret with its words`, async t => {
    const f = await enter(t, view, legacy);
    f.place("r1", 10);
    f.type("x");
    f.press("deleteContentBackward", null, [10, 11]);
    f.peerSplits(6);
    const start = f.peer.commands.anchorText({ beat: f.peer.document().rows[1].id, cell: "narration" }, 0);
    written(f.peer.commands.typeText(start.range, "Then ", {}));
    f.send(f.peer, f.local);
    flush();
    assert.deepEqual(f.caret(), { row: 1, anchor: 9, head: 9 });
    f.type("!");
    await f.agree(["alpha ", "Then beta! gamma", "Last"]);
    assert.deepEqual(f.show.mock.calls, []);
  });

  test(`${name}: typing over a selection the co-writer splits refuses that edit alone`, async t => {
    const f = await enter(t, view, legacy);
    f.place("r1", 3, 13);
    f.type("x");
    f.peerSplits(6);
    f.send(f.peer, f.local);
    flush();
    assert.deepEqual(f.show.mock.calls.map(call => call.arguments), [["Typing was discarded because a peer split this beat.", "warn"]]);
    await f.agree(["alpha ", "beta gamma", "Last"]);
    f.place(f.rowAt(1), 10);
    f.type("!");
    await f.agree(["alpha ", "beta gamma!", "Last"]);
    assert.equal(f.show.mock.calls.length, 1);
    assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  });

  test(`${name}: Undo takes back a letter that followed its words, and never an older edit in its place`, async t => {
    const f = await enter(t, view, legacy);
    f.place("r2", 4);
    f.type("?");
    flush();
    f.place("r1", BEAT.length);
    f.type("!");
    f.peerSplits(6);
    f.send(f.peer, f.local);
    assert.equal(sharedUndoRoute().actions.undo().ok, true);
    await f.agree(["alpha ", "beta gamma", "Last?"]);
    f.place("r1", 2, 6);
    f.type("x");
    f.peerSplits(3);
    f.send(f.peer, f.local);
    assert.equal(sharedUndoRoute().actions.undo().ok, false);
    await f.agree(["alp", "ha ", "beta gamma", "Last?"]);
  });

  test(`${name}: composed text waiting when a split arrives lands after its words`, async t => {
    const f = await enter(t, view, legacy);
    f.place("r1", BEAT.length);
    const host = f.cell("r1"), target = view === "Writer" ? document.getElementById("writer-doc") : host;
    target.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true, data: "" }));
    document.getSelection().focusNode.parentElement.closest(".wr-beat, .cell-editable").append("\u00e9");
    setCellSelection(host, BEAT.length + 1);
    f.peerSplits(6);
    f.send(f.peer, f.local);
    target.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "\u00e9" }));
    assert.deepEqual(f.caret(), { row: 1, anchor: 11, head: 11 });
    f.type("!");
    await f.agree(["alpha ", "beta gamma\u00e9!", "Last"]);
    assert.deepEqual(f.show.mock.calls, []);
  });

  test(`${name}: a letter waiting when a co-writer undoes a join follows its words`, async t => {
    const f = await enter(t, view, legacy, [["r1", "alpha"], ["r2", "beta"], ["r3", "Last"]]);
    written(f.peer.commands.joinRow("r2", "r1", " "));
    f.send(f.peer, f.local);
    await f.agree(["alpha beta", "Last"]);
    f.place("r1", 10);
    f.type("!");
    written(f.peer.commands.undo());
    f.send(f.peer, f.local);
    flush();
    assert.deepEqual(f.caret(), { row: 1, anchor: 5, head: 5 });
    f.type("?");
    await f.agree(["alpha", "beta!?", "Last"]);
    assert.deepEqual(f.show.mock.calls, []);
  });
}
