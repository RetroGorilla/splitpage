import { legacyNativeState } from "./_legacy-native-state.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { enterPeerTyping, flush, written } from "./_peer-typing.mjs";
import { leaveRunningSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

const ROWS = [["r1", "one two"], ["r2", "three four five"], ["r3", "Last"]];
const JOINED = "one two three four five";
const REMOVED = ["Typing was discarded because a peer removed this beat.", "warn"];
const STALE = ["The editor lost your place. Click where you want to edit and try again.", "warn"];

for (const legacy of [false, true]) for (const view of ["Split", "Writer"]) {
  const name = `${view}${legacy ? ", old format" : ""}`;
  const enter = t => enterPeerTyping(t, view, ROWS, legacy ? legacyNativeState : undefined);
  const notices = f => f.show.mock.calls.map(call => call.arguments);

  function peerJoins(f, lower = "r2", upper = "r1") {
    written(f.peer.commands.joinRow(lower, upper, " "));
    f.send(f.peer, f.local);
  }

  test(`${name}: a held Backspace goes on in the joined beat when a co-writer joins its beat above`, async t => {
    const f = await enter(t);
    f.place("r2", 15);
    f.press("deleteContentBackward", null, [14, 15]);
    peerJoins(f);
    flush();
    assert.deepEqual(f.caret(), { row: 0, anchor: 22, head: 22 });
    f.press("deleteContentBackward", null, [21, 22]);
    f.type("x");
    await f.agree(["one two three four fix", "Last"]);
    assert.equal(sharedUndoRoute().actions.undo().ok, true);
    assert.equal(sharedUndoRoute().actions.undo().ok, true);
    await f.agree([JOINED, "Last"]);
    assert.deepEqual(notices(f), []);
    assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  });

  test(`${name}: Backspace pressed while the join arrives reaches the joined beat`, async t => {
    const f = await enter(t);
    f.place("r2", 10);
    f.press("deleteContentBackward", null, [9, 10]);
    peerJoins(f);
    f.press("deleteContentBackward", null, [8, 9]);
    await f.agree(["one two three fo five", "Last"]);
    assert.deepEqual(f.caret(), { row: 0, anchor: 16, head: 16 });
    assert.deepEqual(notices(f), []);
  });

  test(`${name}: a selected word waiting to be replaced when the join arrives is replaced there`, async t => {
    const f = await enter(t);
    f.place("r2", 6, 10);
    f.type("X");
    peerJoins(f);
    flush();
    assert.deepEqual(f.caret(), { row: 0, anchor: 15, head: 15 });
    f.type("YZ");
    await f.agree(["one two three XYZ five", "Last"]);
    assert.deepEqual(notices(f), []);
  });

  for (const [spot, offset, landed, expected] of [
    ["in the middle", 10, 19, "one two three fourABCD five"],
    ["at the start", 0, 9, "one two ABCDthree four five"],
    ["at the end", 15, 24, "one two three four fiveABCD"]
  ]) test(`${name}: typing ${spot} of a beat goes on there when a co-writer joins it above`, async t => {
    const f = await enter(t);
    f.place("r2", offset);
    f.type("A");
    peerJoins(f);
    flush();
    assert.deepEqual(f.caret(), { row: 0, anchor: landed, head: landed });
    f.type("BCD");
    await f.agree([expected, "Last"]);
    assert.deepEqual(notices(f), []);
  });

  test(`${name}: a waiting letter stays with its words when two joins arrive together`, async t => {
    const f = await enter(t);
    f.place("r2", 10);
    f.type("A");
    written(f.peer.commands.joinRow("r3", "r2", " "));
    peerJoins(f);
    flush();
    f.type("B");
    await f.agree(["one two three fourAB five Last"]);
    assert.deepEqual(notices(f), []);
  });

  test(`${name}: a waiting letter and the caret go to the beat a join and a split leave its words in`, async t => {
    const f = await enter(t);
    f.place("r2", 10);
    f.type("A");
    written(f.peer.commands.joinRow("r2", "r1", " "));
    f.peerSplits(legacy ? 6 : 14, legacy ? "r2" : "r1");
    f.send(f.peer, f.local);
    flush();
    assert.deepEqual(f.caret(), { row: 1, anchor: 5, head: 5 });
    f.type("B");
    await f.agree(["one two three ", "fourAB five", "Last"]);
    assert.deepEqual(notices(f), []);
  });

  test(`${name}: a waiting letter follows the join without taking the focus from the title`, async t => {
    const f = await enter(t), title = document.getElementById(view === "Writer" ? "writer-title" : "doc-title");
    f.place("r2", 10);
    f.type("A");
    peerJoins(f);
    title.focus();
    flush();
    assert.equal(document.activeElement, title);
    await f.agree(["one two three fourA five", "Last"]);
    assert.equal(document.activeElement, title);
    assert.deepEqual(notices(f), []);
  });

  test(`${name}: a letter typed and deleted before the join arrives leaves the caret with its words`, async t => {
    const f = await enter(t);
    f.place("r2", 10);
    f.type("A");
    f.press("deleteContentBackward", null, [10, 11]);
    peerJoins(f);
    flush();
    assert.deepEqual(f.caret(), { row: 0, anchor: 18, head: 18 });
    f.type("B");
    await f.agree(["one two three fourB five", "Last"]);
    assert.deepEqual(notices(f), []);
  });

  test(`${name}: composed text waiting when the join arrives lands in the joined beat`, async t => {
    const f = await enter(t);
    f.place("r2", 15);
    const host = f.cell("r2"), target = view === "Writer" ? document.getElementById("writer-doc") : host;
    target.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true, cancelable: true, data: "" }));
    host.append("\u00e9");
    setCellSelection(host, 16);
    peerJoins(f);
    target.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "\u00e9" }));
    assert.deepEqual(f.caret(), { row: 0, anchor: 24, head: 24 });
    f.type("!");
    await f.agree([JOINED + "\u00e9!", "Last"]);
    assert.deepEqual(notices(f), []);
  });

  test(`${name}: Enter pressed on a letter waiting for the join is refused once, and the next Enter splits`, async t => {
    const f = await enter(t), split = () => f.key("Enter", { altKey: view === "Split" });
    f.place("r2", 10);
    f.type("A");
    peerJoins(f);
    assert.equal(split(), true);
    await f.agree(["one two three fourA five", "Last"]);
    assert.deepEqual(f.caret(), { row: 0, anchor: 19, head: 19 });
    assert.deepEqual(notices(f), [STALE]);
    assert.equal(split(), true);
    await f.agree(["one two three fourA", " five", "Last"]);
    assert.deepEqual(notices(f), [STALE]);
  });

  for (const [key, press, selected, moved, again, expected] of [
    ["Backspace", f => f.press("deleteContentBackward", null, [9, 10]), [10],
      legacy ? { row: 1, anchor: 14, head: 14 } : { row: 1, anchor: 15, head: 15 },
      f => { const { head } = f.caret(); f.press("deleteContentBackward", null, [head - 1, head]); },
      legacy ? "Last three fo five" : "Last three fou five"],
    ["a letter over a selected word", f => f.type("X"), [6, 10],
      legacy ? { row: 1, anchor: 12, head: 12 } : { row: 1, anchor: 11, head: 15 },
      f => f.type("Y"), legacy ? "Last three XY five" : "Last three Y five"]
  ]) {
    test(`${name}: ${key} waiting when a co-writer joins a moved beat above leaves typing on`, async t => {
      const f = await enter(t);
      written(f.peer.commands.moveBlocks([{ kind: "beat", id: "r2" }], null));
      f.send(f.peer, f.local);
      await Promise.resolve();
      f.place("r2", ...selected);
      press(f);
      peerJoins(f, "r2", "r3");
      flush();
      assert.deepEqual(notices(f), legacy ? [] : [REMOVED]);
      assert.deepEqual(f.caret(), moved);
      again(f);
      await f.agree(["one two", expected]);
      assert.deepEqual(leaveRunningSharedSession(), { ok: true });
    });

    test(`${name}: ${key} waiting when a co-writer removes the beat leaves typing on`, async t => {
      const f = await enter(t);
      f.place("r2", ...selected);
      press(f);
      written(f.peer.commands.removeRows(["r2"]));
      f.send(f.peer, f.local);
      flush();
      assert.deepEqual(notices(f), [REMOVED]);
      f.place("r1", 7);
      f.type("!");
      await f.agree(["one two!", "Last"]);
      assert.deepEqual(notices(f), [REMOVED]);
      assert.deepEqual(leaveRunningSharedSession(), { ok: true });
    });
  }
}
