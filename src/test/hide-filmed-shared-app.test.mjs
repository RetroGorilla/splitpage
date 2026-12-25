import { legacyNativeState } from "./_legacy-native-state.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { enterPeerTyping, written } from "./_peer-typing.mjs";
import { filmedClock } from "./_hide-filmed.mjs";
import { setHideShotBeats } from "../bootstrap/wiring/hide-shot.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";

const shown = () => [...document.querySelectorAll("#rows > .row, #rows > .hidden-shot-strip")].map(el =>
  el.classList.contains("row") ? el.dataset.id : "[" + el.dataset.ids + "]").join(" ");

async function filmed(f, id) {
  written(f.peer.commands.setField({ kind: "beat", id, field: "status" }, "shot"));
  written(f.peer.commands.typeText(f.peer.commands.anchorText({ beat: "r3", cell: "narration" }, 0).range, "x", {}));
  f.send(f.peer, f.local);
  await Promise.resolve();
}

test("Hide filmed, shared: a co-writer marking the beat you type in Filmed does not collapse it until you leave", async t => {
  const f = await enterPeerTyping(t, "Split", [["r1", "one"], ["r2", "two"], ["r3", "three"]]);
  const settled = filmedClock(t.mock.timers);
  setHideShotBeats(true);
  t.after(() => { setHideShotBeats(false); });
  f.place("r2", 3);
  await filmed(f, "r2");
  await filmed(f, "r1");
  assert.equal(shown(), "[r1] r2 r3");
  f.type(" more");
  await settled();
  f.type(" words");
  assert.equal(shown(), "[r1] r2 r3");
  f.place("r3", 0);
  assert.equal(shown(), "[r1] r2 r3");
  await settled();
  assert.equal(shown(), "[r1,r2] r3");
  assert.equal(document.activeElement, f.cell("r3"));
  assert.equal(f.local.document().rows[1].audioText, "two more words");
});

test("Hide filmed, shared: a beat marked Filmed by a co-writer collapses after you leave it, with no other change", async t => {
  const f = await enterPeerTyping(t, "Split", [["r1", "one"], ["r2", "two"]]);
  const settled = filmedClock(t.mock.timers);
  setHideShotBeats(true);
  t.after(() => { setHideShotBeats(false); });
  f.place("r1", 1);
  written(f.peer.commands.setField({ kind: "beat", id: "r1", field: "status" }, "shot"));
  f.send(f.peer, f.local);
  await Promise.resolve();
  document.activeElement.blur();
  assert.equal(shown(), "r1 r2");
  await settled();
  assert.equal(shown(), "[r1] r2");
});

test("Hide filmed, shared: a join, yours or a co-writer's, that takes the beat you type in keeps the beat it went into open", async t => {
  for (const mine of [true, false]) await t.test(mine ? "yours" : "a co-writer's", async t => {
    const f = await enterPeerTyping(t, "Split", [["r1", "one"], ["r2", "two"], ["r3", "three"]]);
    const settled = filmedClock(t.mock.timers);
    setHideShotBeats(true);
    t.after(() => { setHideShotBeats(false); });
    f.place("r2", mine ? 0 : 1);
    await filmed(f, "r2");
    assert.equal(shown(), "r1 r2 r3");
    if (mine) f.press("deleteContentBackward");
    else {
      written(f.peer.commands.joinRow("r2", "r1", " "));
      f.send(f.peer, f.local);
      await Promise.resolve();
    }
    assert.equal(f.local.document().rows[0].status, "shot");
    assert.equal(shown(), "r1 r3");
    assert.equal(document.activeElement, f.cell("r1"));
    await settled();
    f.type("X");
    await f.agree([mine ? "one Xtwo" : "one tXwo", "xthree"]);
    assert.equal(shown(), "r1 r3");
  });
});

test("Hide filmed, shared: a co-writer joining your beat into one that is already hidden opens that one", async t => {
  const f = await enterPeerTyping(t, "Split", [["r1", "one"], ["r2", "two"], ["r3", "three"]]);
  setHideShotBeats(true);
  t.after(() => { setHideShotBeats(false); });
  f.place("r2", 3);
  await filmed(f, "r1");
  assert.equal(shown(), "[r1] r2 r3");
  written(f.peer.commands.joinRow("r2", "r1", " "));
  f.send(f.peer, f.local);
  await Promise.resolve();
  assert.equal(shown(), "r1 r3");
  assert.equal(document.activeElement, f.cell("r1"));
  f.type("X");
  await f.agree(["one twoX", "xthree"]);
});

for (const [format, stored] of [["Format 4", undefined], ["an earlier format", legacyNativeState]]) {
  test("Hide filmed, shared, " + format + ": undo and redo open the hidden beat they put the caret in", async t => {
    const f = await enterPeerTyping(t, "Split", [["r1", "one"], ["r2", "two"], ["r3", "three"]], stored);
    const settled = filmedClock(t.mock.timers);
    const press = direction => { sharedUndoRoute().replay(direction); };
    setHideShotBeats(true);
    t.after(() => { setHideShotBeats(false); });
    f.place("r2", 0);
    await filmed(f, "r1");
    f.press("deleteContentBackward");
    assert.equal(document.activeElement, f.cell("r1"));
    f.type("X");
    const leave = async () => {
      f.place("r3", 0);
      await settled();
      assert.equal(shown().startsWith("[r1]"), true, shown());
    };
    await leave();
    press("undo");
    assert.equal(shown(), "r1 r3");
    assert.equal(document.activeElement, f.cell("r1"));
    await leave();
    press("undo");
    assert.equal(shown(), "[r1] r2 r3");
    assert.equal(document.activeElement, f.cell("r2"));
    await leave();
    press("redo");
    assert.equal(shown(), "r1 r3");
    assert.equal(document.activeElement, f.cell("r1"));
    f.type("Y");
    await f.agree(["one Ytwo", "xthree"]);
  });
}
