import { legacyNativeState } from "./_legacy-native-state.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { enterPeerTyping, flush, written } from "./_peer-typing.mjs";
import { stopNativeCaretWait, waitForNativeCaret } from "../bootstrap/wiring/native-switch-caret.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { beatPos } from "../core/flow/flow.ts";

const ROWS = [["r1", "opening words"], ["r2", "four five six"], ["r3", "Last"]];
const WHOLE = [["r1", "opening words four five six"], ["r2", "Last"]];

function peerTypes(f, beat, offset, text) {
  const at = f.peer.commands.anchorText({ beat, cell: "narration" }, offset);
  written(f.peer.commands.typeText(at.range, text, {}));
}

async function deliver(f) {
  f.send(f.peer, f.local);
  await Promise.resolve();
}

function peerPastes(f, offset) {
  f.peerSplits(offset);
  peerTypes(f, "r1", offset, "one");
  f.peerSplits(offset + 3);
  peerTypes(f, f.peer.document().rows[1].id, 0, "two");
}

for (const legacy of [false, true]) for (const view of ["Split", "Writer"]) {
  const name = `${view}${legacy ? ", old format" : ""}`;
  const stored = legacy ? legacyNativeState : undefined;

  async function joined(t) {
    const f = await enterPeerTyping(t, view, ROWS, stored);
    written(f.peer.commands.joinRow("r2", "r1", " "));
    f.send(f.peer, f.local);
    await f.agree(["opening words four five six", "Last"]);
    return f;
  }

  for (const [spot, offset, row, landed, expected] of [
    ["inside the lower words", 23, 1, 9, ["opening words", "four five! six", "Last"]],
    ["at the end of the lower words", 27, 1, 13, ["opening words", "four five six!", "Last"]],
    ["at the start of the lower words", 14, 1, 0, ["opening words", "!four five six", "Last"]],
    ["at the end of the upper words", 13, 0, 13, ["opening words!", "four five six", "Last"]],
    ["inside the upper words", 7, 0, 7, ["opening! words", "four five six", "Last"]]
  ]) test(`${name}: a caret at rest ${spot} keeps its words when a co-writer undoes a join`, async t => {
    const f = await joined(t);
    f.place("r1", offset);
    written(f.peer.commands.undo());
    await deliver(f);
    assert.deepEqual(f.caret(), { row, anchor: landed, head: landed });
    f.type("!");
    await f.agree(expected);
    assert.deepEqual(f.show.mock.calls, []);
  });

  test(`${name}: a held word stays selected when a co-writer undoes the join above it`, async t => {
    const f = await joined(t);
    f.place("r1", 19, 23);
    written(f.peer.commands.undo());
    await deliver(f);
    assert.deepEqual(f.caret(), { row: 1, anchor: 5, head: 9 });
    f.press("deleteContentBackward");
    await f.agree(["opening words", "four  six", "Last"]);
  });

  test(`${name}: a caret at rest follows its words when a co-writer pastes paragraphs above it`, async t => {
    const f = await enterPeerTyping(t, view, WHOLE, stored);
    f.place("r1", 23);
    peerPastes(f, 8);
    await deliver(f);
    assert.deepEqual(f.caret(), { row: 2, anchor: 15, head: 15 });
    f.type("!");
    await f.agree(["opening one", "two", "words four five! six", "Last"]);
  });

  for (const [spot, offset, row, landed] of [["below the split", 20, 1, 7], ["at the split", 13, 0, 13], ["above the split", 9, 0, 9]]) {
    test(`${name}: a caret at rest ${spot} keeps its place when a co-writer splits just before a space`, async t => {
      const f = await enterPeerTyping(t, view, WHOLE, stored);
      f.place("r1", offset);
      f.peerSplits(13);
      await deliver(f);
      assert.deepEqual(f.caret(), { row, anchor: landed, head: landed });
    });
  }

  test(`${name}: a caret whose word a co-writer deletes stays where the word was`, async t => {
    const f = await enterPeerTyping(t, view, WHOLE, stored);
    f.place("r1", 18);
    const at = f.peer.commands.anchorText({ beat: "r1", cell: "narration" }, 14, 18);
    written(f.peer.commands.deleteText(at.range));
    peerTypes(f, "r1", 0, "The ");
    await deliver(f);
    assert.deepEqual(f.caret(), { row: 0, anchor: 18, head: 18 });
    f.type("!");
    await f.agree(["The opening words ! five six", "Last"]);
  });

  test(`${name}: a caret stays at its word when a co-writer writes the whole beat anew`, async t => {
    const f = await enterPeerTyping(t, view, WHOLE, stored);
    f.place("r1", 18);
    written(f.peer.commands.deleteText(f.peer.commands.anchorText({ beat: "r1", cell: "narration" }, 0, 27).range));
    peerTypes(f, "r1", 0, "The opening words four five six");
    await deliver(f);
    assert.deepEqual(f.caret(), { row: 0, anchor: 22, head: 22 });
    f.type("!");
    await f.agree(["The opening words four! five six", "Last"]);
  });

  for (const change of ["types", "deletes"]) test(`${name}: a held word stays selected when a co-writer ${change} earlier in the beat`, async t => {
    const f = await enterPeerTyping(t, view, WHOLE, stored);
    f.place("r1", 19, 23);
    if (change === "types") peerTypes(f, "r1", 7, " all these");
    else written(f.peer.commands.deleteText(f.peer.commands.anchorText({ beat: "r1", cell: "narration" }, 0, 8).range));
    await deliver(f);
    const moved = change === "types" ? 10 : -8;
    assert.deepEqual(f.caret(), { row: 0, anchor: 19 + moved, head: 23 + moved });
    f.press("deleteContentBackward");
    await f.agree([change === "types" ? "opening all these words four  six" : "words four  six", "Last"]);
  });

  test(`${name}: a co-writer's typing inside a held selection joins it`, async t => {
    const f = await enterPeerTyping(t, view, WHOLE, stored);
    f.place("r1", 23, 14);
    peerTypes(f, "r1", 18, " or");
    await deliver(f);
    assert.deepEqual(f.caret(), { row: 0, anchor: 26, head: 14 });
    f.type("x");
    await f.agree(["opening words x six", "Last"]);
  });

  test(`${name}: a held selection becomes a caret when a co-writer deletes the words at its end`, async t => {
    const f = await enterPeerTyping(t, view, WHOLE, stored);
    f.place("r1", 14, 23);
    written(f.peer.commands.deleteText(f.peer.commands.anchorText({ beat: "r1", cell: "narration" }, 14, 18).range));
    await deliver(f);
    assert.deepEqual(f.caret(), { row: 0, anchor: 19, head: 19 });
    f.type("!");
    await f.agree(["opening words  five! six", "Last"]);
  });

  for (const change of ["deletes", "joins"]) test(`${name}: typing at the end of the last beat goes on when a co-writer ${change} the beat above`, async t => {
    const f = await enterPeerTyping(t, view, ROWS, stored);
    f.place("r3", 4);
    written(change === "joins" ? f.peer.commands.joinRow("r2", "r1", " ") : f.peer.commands.removeRows(["r2"]));
    await deliver(f);
    assert.deepEqual(f.caret(), { row: 1, anchor: 4, head: 4 });
    f.type("!");
    await f.agree([change === "joins" ? "opening words four five six" : "opening words", "Last!"]);
    assert.deepEqual(f.show.mock.calls, []);
  });

  for (const moved of [false, true]) test(`${name}: a caret at rest follows a co-writer's join${moved ? " of a moved beat" : ""}`, async t => {
    const f = await enterPeerTyping(t, view, ROWS, stored);
    const id = moved ? "r3" : "r2";
    if (moved) {
      written(f.peer.commands.moveBlocks([{ kind: "beat", id }], { kind: "beat", id: "r2" }));
      await deliver(f);
    }
    f.place(id, 2);
    written(f.peer.commands.joinRow(id, "r1", " "));
    await deliver(f);
    assert.deepEqual(f.caret(), { row: 0, anchor: 16, head: 16 });
    f.type("!");
    await f.agree(moved ? ["opening words La!st", "four five six"] : ["opening words fo!ur five six", "Last"]);
  });

  test(`${name}: a co-writer's typing at the caret does not carry it along`, async t => {
    const f = await enterPeerTyping(t, view, WHOLE, stored);
    f.place("r1", 13);
    peerTypes(f, "r1", 13, ",");
    await deliver(f);
    assert.deepEqual(f.caret(), { row: 0, anchor: 13, head: 13 });
  });

  test(`${name}: a co-writer's edit places no caret in text a view switch left without one`, async t => {
    const f = await enterPeerTyping(t, view, WHOLE, stored);
    f.place("r1", 20);
    waitForNativeCaret(view === "Writer" ? "writer" : undefined);
    f.select("r1", 20);
    f.peerSplits(8);
    peerTypes(f, "r1", 8, "one");
    await deliver(f);
    assert.equal(document.body.hasAttribute("data-native-caret-unplaced"), true);
    stopNativeCaretWait();
  });
}

for (const view of ["Split", "Writer"]) for (const [name, options] of [["a", { ctrlKey: true }], ["PageDown", {}], ["PageUp", { shiftKey: true }]]) {
  test(`${view}: a selection made with ${options.ctrlKey ? "Ctrl+A" : name} right after a corrected letter stays`, async t => {
    const f = await enterPeerTyping(t, view, WHOLE);
    f.place("r1", 7);
    f.type("x");
    f.press("deleteContentBackward", null, [7, 8]);
    f.key(name, options);
    f.place("r1", 0, 27);
    flush();
    assert.deepEqual(f.caret(), { row: 0, anchor: 0, head: 27 });
    f.type("y");
    await f.agree(["y", "Last"]);
  });
}

test("the title keeps a selection made with Ctrl+A right after a corrected letter", async t => {
  await enterPeerTyping(t, "Split", WHOLE);
  const title = document.getElementById("doc-title"), shown = title.value;
  title.focus();
  title.setSelectionRange(3, 3);
  for (const [inputType, data] of [["insertText", "x"], ["deleteContentBackward", null]]) {
    title.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data }));
  }
  title.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "a", ctrlKey: true }));
  title.select();
  flush();
  assert.deepEqual([title.value, title.selectionStart, title.selectionEnd], [shown, 0, shown.length]);
});

test("Writer: a selection across beats keeps its words when a co-writer types in both", async t => {
  const f = await enterPeerTyping(t, "Writer", ROWS);
  document.getElementById("writer-doc").focus();
  const flow = writerControls().writerFlowControl();
  flow.place({ anchor: beatPos("r2", 9), head: beatPos("r1", 8) });
  peerTypes(f, "r1", 0, "The ");
  peerTypes(f, "r2", 4, " or");
  f.peerSplits(2, "r2");
  await deliver(f);
  const lower = f.rowAt(2);
  assert.deepEqual(flow.selection(), { anchor: beatPos(lower, 10), head: beatPos("r1", 12) });
});
