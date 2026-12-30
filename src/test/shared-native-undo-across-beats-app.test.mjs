import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { flushed, press, root, hook, markdownEnter, enter, writer, nativeBytes, rejoinedWriter, pastePlain, beat, app, typeKeys, PENDING, peer, cell, joined, views, editSplitText, deleteIn, search, UNAVAILABLE, STALE, twoBeats, rowOrder, keepAdjacentAfterPeerMove, threeBeats } from "./_shared-native-undo.mjs";
import { adoptReplacement, liveSession } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { focusMemory } from "../bootstrap/wiring/editor-owners.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { posToDom, readSelection } from "../features/common/cell-dom.ts";
import { openNativeSession } from "../adapters/collab/native/session.ts";
import { NativeScriptReader } from "../adapters/collab/native/reader.ts";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { bytesForSync } from "../adapters/storage/02c-blobs.ts";
import { scriptCellOf, sanitizeHtml } from "../bootstrap/richtext.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { enterSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { bindNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { nativeEntrySwitchFixture as entrySwitchFixture } from "../../tests/bootstrap/native-entry-switch-support.ts";
import { beforeInput, cleanSession, compose } from "./_native-input.mjs";
import { breakUndoGroup } from "../bootstrap/wiring/undo.ts";
import { mountNativeSharedInput } from "../bootstrap/wiring/native-shared-input.ts";
import { documentReader } from "../bootstrap/wiring/ports/document.ts";
import { selectBeats } from "../features/clipboard/beat-select.ts";

async function replayDeletion(kind, view, key, text, caret) {
  assert.equal(press(kind.surface(), key), true);
  assert.equal(app(), text);
  assert.deepEqual(kind.at(view), ["r1", caret, caret]);
  await Promise.resolve();
  assert.equal(peer(), text);
}

for (const [name, kind] of Object.entries(views)) {
  test(name + ": insertion flushes buffered typing with a peer edit and gives insertion a separate undo step", async t => {
    const show = await enter(t, twoBeats), view = kind.open(t);
    const writerEnd = name === "Writer", offset = writerEnd ? 5 : 2;
    kind.caret(view, "r1", offset);
    typeKeys(kind.surface(), "X");
    assert.equal(app(), "Hello");
    assert.equal(hook.nativePeer.type("r1", 0, "P").kind, "written");
    assert.equal(press(kind.surface(), "Enter"), true);
    const text = writerEnd ? "PHelloX" : "PHeXllo";
    assert.equal(app(), text);
    const created = rowOrder()[1];
    assert.deepEqual(rowOrder(), ["r1", created, "r2"]);
    assert.notEqual(created, "r2");
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    assert.equal(press(kind.surface(created), "z"), true);
    assert.deepEqual(rowOrder(), ["r1", "r2"]);
    assert.equal(app(), text);
    assert.deepEqual(kind.at(view, "r1"), ["r1", offset + 2, offset + 2]);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "PHello");
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });

  for (const remove of [false, true]) {
    test(name + ": insertion refuses when a peer " + (remove ? "removed the shown anchor" : "changed the shown neighbour"), async t => {
      const show = await enter(t, threeBeats()), view = kind.open(t);
      kind.caret(view, "r1", 5);
      const peerEdit = remove ? hook.nativePeer.removeBeat("r1") : hook.nativePeer.moveBeat("r2", null);
      assert.equal(peerEdit.kind, "written");
      assert.deepEqual(rowOrder(), ["r1", "r2", "r3"]);
      assert.equal(press(kind.surface(), "Enter"), true);
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [remove ? STALE : UNAVAILABLE]);
      await Promise.resolve();
      assert.deepEqual(rowOrder(), remove ? ["r2", "r3"] : ["r1", "r3", "r2"]);
      assert.deepEqual(hook.read().peer, hook.read().app);
    });
  }

  test(name + ": insertion shortcuts cancel during an open composition", async t => {
    const show = await enter(t, twoBeats), view = kind.open(t);
    kind.caret(view, "r1", 2);
    assert.equal(compose(kind.surface(), "start", ""), false);
    const before = kind.at(view, "r1");
    for (const shiftKey of [false, true]) assert.equal(press(kind.surface(), "Enter", { shiftKey }), true);
    assert.deepEqual(rowOrder(), ["r1", "r2"]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
    assert.deepEqual(kind.at(view, "r1"), before);
    compose(kind.surface(), "end", "");
  });

  test(name + ": Alt+Enter splits only in Split", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 2);
    assert.equal(press(kind.surface(), "Enter", { altKey: true, ctrlKey: false }), true);
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), name === "Split" ? ["He", "llo"] : ["Hello"]);
    await Promise.resolve();
    assert.deepEqual(hook.read().app, hook.read().peer);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Alt+Down refuses when an unseen peer move changed the adjacent beat", async t => {
    const show = await enter(t, threeBeats()), view = kind.open(t);
    kind.caret(view, "r1", 2);
    assert.equal(hook.nativePeer.moveBeat("r2", null).kind, "written");
    assert.deepEqual(rowOrder(), ["r1", "r2", "r3"]);
    assert.equal(press(kind.surface(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
    await Promise.resolve();
    assert.deepEqual(rowOrder(), ["r1", "r3", "r2"]);
    assert.deepEqual(hook.read().peer, hook.read().app);
  });

  test(name + ": Alt+Down accepts the same neighbour after an unseen peer move", t => {
    return keepAdjacentAfterPeerMove(t, kind.open, view => {
      kind.caret(view, "r1", 2);
      assert.equal(press(kind.surface(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
    });
  });

  test(name + ": Alt+Down restores both selection ends after a repaint, undo and redo", async t => {
    const show = await enter(t, threeBeats()), view = kind.open(t);
    let repaints = 0;
    const stop = liveSession().subscribe(change => {
      if (change.changes.rowsMoved) {
        repaints++;
        document.getSelection().removeAllRanges();
      }
    });
    t.after(stop);
    kind.caret(view, "r1", 1, 4);
    assert.equal(press(kind.surface(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
    assert.deepEqual(rowOrder(), ["r2", "r1", "r3"]);
    assert.equal(repaints, 1);
    const live = readSelection(kind.host("r1"), document.getSelection());
    assert.deepEqual(live && [live.anchor, live.head], [1, 4]);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    kind.caret(view, "r2", 2);
    assert.equal(press(document.activeElement, "z"), true);
    assert.equal(repaints, 2);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    kind.caret(view, "r2", 3);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(repaints, 3);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Alt+Down rebases a caret placed before buffered typing", async t => {
    const show = await enter(t, threeBeats()), view = kind.open(t);
    kind.caret(view, "r1", 3);
    typeKeys(kind.surface(), "X");
    assert.equal(app(), "Hello");
    kind.caret(view, "r1", 1);
    assert.equal(press(kind.surface(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
    assert.deepEqual(rowOrder(), ["r2", "r1", "r3"]);
    assert.equal(app(1), "HelXlo");
    assert.deepEqual(kind.at(view), ["r1", 1, 1]);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "HelXlo");
    assert.deepEqual(kind.at(view), ["r1", 1, 1]);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Alt+Arrow moves the beat, replays its caret and converges with a competing move", async t => {
    const show = await enter(t, threeBeats()), view = kind.open(t);
    kind.caret(view, "r2", 2);
    const move = key => press(document.activeElement, key, { altKey: true, ctrlKey: false });
    assert.equal(move("ArrowUp"), true);
    assert.deepEqual(rowOrder(), ["r2", "r1", "r3"]);
    assert.deepEqual(kind.at(view, "r2"), ["r2", 2, 2]);
    assert.equal(press(document.activeElement, "z"), true);
    assert.deepEqual(rowOrder(), ["r1", "r2", "r3"]);
    assert.deepEqual(kind.at(view, "r2"), ["r2", 2, 2]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.deepEqual(rowOrder(), ["r2", "r1", "r3"]);
    assert.deepEqual(kind.at(view, "r2"), ["r2", 2, 2]);
    assert.equal(press(document.activeElement, "z"), true);
    await Promise.resolve();
    hook.nativePeer.hold();
    assert.equal(move("ArrowUp"), true);
    assert.equal(hook.nativePeer.moveBeat("r2", null).kind, "written");
    hook.nativePeer.deliver();
    await Promise.resolve();
    const order = rowOrder().join(",");
    assert.ok(order === "r2,r1,r3" || order === "r1,r3,r2", order);
    assert.deepEqual(hook.read().peer, hook.read().app);
    const selector = name === "Split" ? "#rows .row" : "#writer-doc .wr-beat";
    assert.equal([...document.querySelectorAll(selector)].map(el => el.dataset.id).join(","), order);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Backspace removes a blank beat and undo restores it", async t => {
    const show = await enter(t, [twoBeats[0], { id: "r2", audioText: "" }]), view = kind.open(t);
    kind.caret(view, "r2", 0);
    assert.equal(press(document.activeElement, "Backspace", { ctrlKey: false }), true);
    assert.deepEqual(hook.read().app.rows.map(row => row.id), ["r1"]);
    assert.deepEqual(kind.at(view), ["r1", 5, 5]);
    await Promise.resolve();
    assert.equal(hook.nativePeer.type("r2", 0, "X").kind, "refused");
    assert.equal(press(kind.surface(), "z"), true);
    assert.deepEqual(hook.read().app.rows.map(row => row.id), ["r1", "r2"]);
    assert.deepEqual(kind.at(view, "r2"), ["r2", 0, 0]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.deepEqual(kind.at(view), ["r1", 5, 5]);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });
  const splitKey = { ctrlKey: false, altKey: name === "Split" };
  test(name + ": the split shortcut removes selected letters from a rejoin in one step", async t => {
    const { view, id, rows, before, visuals } = await rejoinedWriter(t);
    if (name === "Split") writerControls().closeWriter();
    kind.caret(view, id, 8, 10);
    assert.equal(press(kind.surface(id), "Enter", splitKey), true);
    const after = [["abc / dh", visuals], ["eef", ""]];
    assert.deepEqual(rows(), after);
    const created = hook.read().app.rows[1].id;
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    assert.equal(press(document.activeElement, "z"), true);
    assert.deepEqual(rows(), before);
    assert.deepEqual(kind.at(view, id), [id, 8, 10]);
    assert.equal(press(document.activeElement, "y"), true);
    await Promise.resolve();
    assert.deepEqual(rows(), after);
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    assert.deepEqual(hook.read().peer, hook.read().app);
  });

  test(name + ": Alt+Down after splitting a rejoin keeps both rows and the moved caret through Undo", async t => {
    const { view, id, rows, visuals } = await rejoinedWriter(t);
    if (name === "Split") writerControls().closeWriter();
    kind.caret(view, id, 1);
    assert.equal(press(kind.surface(id), "Enter", splitKey), true);
    const before = [["a", visuals], ["bc / dhereef", ""]];
    assert.deepEqual(rows(), before);
    kind.caret(view, id, 1);
    async function check(expected) {
      await Promise.resolve();
      assert.deepEqual(rows(), expected);
      assert.deepEqual(hook.read().peer, hook.read().app);
      assert.deepEqual(kind.at(view, id), [id, 1, 1]);
    }
    assert.equal(press(kind.surface(id), "ArrowDown", { altKey: true, ctrlKey: false }), true);
    await check(before.toReversed());
    assert.equal(press(document.activeElement, "z"), true);
    await check(before);
    assert.equal(press(document.activeElement, "y"), true);
    await check(before.toReversed());
  });

  test(name + ": splitting after a Visual and a rejoin replays the words, Visuals and both carets", async t => {
    const { view, id, rows, before, visuals } = await rejoinedWriter(t);
    if (name === "Split") writerControls().closeWriter();
    kind.caret(view, id, 1);
    assert.equal(press(kind.surface(id), "Enter", splitKey), true);
    const created = hook.read().app.rows[1].id;
    async function check(expected, beat, offset) {
      await Promise.resolve();
      assert.deepEqual(rows(), expected);
      assert.deepEqual(hook.read().peer, hook.read().app);
      assert.deepEqual(kind.at(view, beat), [beat, offset, offset]);
    }
    const after = [["a", visuals], ["bc / dhereef", ""]];
    await check(after, created, 0);
    assert.equal(press(document.activeElement, "z"), true);
    await check(before, id, 1);
    assert.equal(press(document.activeElement, "y"), true);
    await check(after, created, 0);
  });

  test(name + ": the split shortcut flushes typing, splits once and replays both carets", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 2);
    typeKeys(kind.surface(), "x");
    assert.equal(app(), "Hello");
    assert.equal(press(kind.surface(), "Enter", splitKey), true);
    const { app: local } = hook.read();
    const created = local.rows[1].id;
    assert.deepEqual(local.rows.map(row => row.audioText), ["Hex", "llo"]);
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    assert.equal(kind.host(created).textContent.replace(/\u200b/g, ""), "llo");
    assert.equal(press(document.activeElement, "z"), true);
    assert.equal(app(), "Hexllo");
    assert.deepEqual(kind.at(view), ["r1", 3, 3]);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello");
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(press(kind.surface(), "y"), true);
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": the split shortcut deletes the selection and splits with one undo step after buffered typing", async t => {
    const show = await enter(t, twoBeats), view = kind.open(t);
    kind.caret(view, "r1", 2);
    typeKeys(kind.surface(), "x");
    kind.caret(view, "r1", 1, 4);
    assert.equal(hook.nativePeer.type("r2", 0, "Y").kind, "written");
    assert.equal(press(kind.surface(), "Enter", splitKey), true);
    const created = hook.read().app.rows[1].id;
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["H", "lo", "YWorld"]);
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    assert.equal(press(document.activeElement, "z"), true);
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Hexllo", "YWorld"]);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.deepEqual(kind.at(view, created), [created, 0, 0]);
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["H", "lo", "YWorld"]);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Enter refuses a selection during composition", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 1, 3);
    compose(kind.surface(), "start", "");
    assert.equal(press(kind.surface(), "Enter", { ctrlKey: false }), true);
    assert.equal(beforeInput(kind.surface(), "insertParagraph", null), true);
    compose(kind.surface(), "end", "");
    assert.equal(app(), "Hello");
    assert.equal(show.mock.callCount(), 1);
  });

  test(name + ": recognised structure keys cancel the browser default during composition", async t => {
    const show = await enter(t, twoBeats), view = kind.open(t);
    kind.caret(view, "r1", 5);
    assert.equal(compose(kind.surface(), "start", ""), false);
    const before = hook.read();
    for (const signal of [{ isComposing: true }, { keyCode: 229 }]) {
      assert.equal(press(kind.surface(), "Enter", { ctrlKey: false, ...signal }), true);
      assert.equal(press(kind.surface(), "Delete", { ctrlKey: false, ...signal }), true);
      assert.equal(press(kind.surface(), "ArrowDown", { altKey: true, ctrlKey: false, ...signal }), true);
    }
    assert.deepEqual(hook.read(), before);
    assert.equal(show.mock.callCount(), 0);
    compose(kind.surface(), "end", "X");
    assert.equal(app(), "HelloX");
  });

  test(name + ": Enter refuses stale narration and leaves the peer edit intact", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 2);
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    assert.equal(press(kind.surface(), "Enter", { ctrlKey: false }), true);
    await Promise.resolve();
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["YHello"]);
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
  });

  test(name + ": Enter after a stale typing stop is consumed silently", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 2);
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    typeKeys(kind.surface(), "x");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
    assert.equal(press(kind.surface(), "Enter", { ctrlKey: false }), true);
    assert.equal(press(kind.surface(), "Enter", { ctrlKey: false }), true);
    assert.equal(beforeInput(kind.surface(), "insertParagraph", null), true);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Hello"]);
    assert.equal(kind.host("r1").textContent.replace(/\u200b/g, ""), "Hexllo");
    assert.equal(peer(), "YHello");
  });

  for (const peerSplits of [true, false]) {
    test(name + ": the split shortcut converges with a simultaneous peer " + (peerSplits ? "split" : "insertion"), async t => {
      const show = await enter(t), view = kind.open(t);
      hook.nativePeer.hold();
      kind.caret(view, "r1", 2);
      assert.equal(press(kind.surface(), "Enter", splitKey), true);
      const other = peerSplits ? hook.nativePeer.split("r1", 4) : hook.nativePeer.type("r1", 3, "Y");
      assert.equal(other.kind, "written");
      hook.nativePeer.deliver();
      await Promise.resolve();
      const { app: local, peer: remote } = hook.read();
      const expected = peerSplits ? ["He", "ll", "o"] : ["He", "lYlo"];
      assert.deepEqual(remote, local);
      assert.deepEqual(local.rows.map(row => row.audioText), expected);
      assert.deepEqual(local.rows.map(row => kind.host(row.id).textContent.replace(/\u200b/g, "")), expected);
      assert.equal(show.mock.callCount(), 0);
    });
  }

  for (const backwards of [true, false]) {
    test(name + ": " + (backwards ? "Backspace" : "Delete") + " joins beats and replays the seam", async t => {
      const show = await enter(t, twoBeats), view = kind.open(t);
      const id = backwards ? "r2" : "r1", offset = backwards ? 0 : 5;
      kind.caret(view, id, offset);
      assert.equal(press(document.activeElement, backwards ? "Backspace" : "Delete", { ctrlKey: false }), true);
      assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Hello World"]);
      assert.equal(kind.host("r1").textContent.replace(/\u200b/g, ""), "Hello World");
      assert.deepEqual(kind.at(view), ["r1", 6, 6]);
      assert.equal(press(kind.surface(), "z"), true);
      assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Hello", "World"]);
      assert.deepEqual(kind.at(view, id), [id, offset, offset]);
      assert.equal(press(document.activeElement, "y"), true);
      assert.deepEqual(kind.at(view), ["r1", 6, 6]);
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
      assert.equal(show.mock.callCount(), 0);
    });
  }

  test(name + ": Ctrl+Z takes back each typed word with the caret where it began, and Ctrl+Y and Ctrl+Shift+Z put them back", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), " big");
    await flushed();
    assert.equal(app(), "Hello big");
    const steps = [["z", {}, "Hello ", 6], ["z", {}, "Hello", 5], ["y", {}, "Hello ", 6], ["z", { shiftKey: true }, "Hello big", 9]];
    for (const [key, extra, expected, caret] of steps) {
      assert.equal(press(kind.surface(), key, extra), true);
      assert.equal(app(), expected);
      assert.deepEqual(kind.at(view), ["r1", caret, caret], key + " " + JSON.stringify(extra));
      await Promise.resolve();
      assert.equal(peer(), expected);
      assert.equal(kind.host("r1").textContent.replace(/\u200b/g, ""), expected);
    }
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": undo after a peer edit in the same beat keeps the peer's letters and moves the caret with them", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), " big");
    await flushed();
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    await Promise.resolve();
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "YHello ");
    assert.deepEqual(kind.at(view), ["r1", 7, 7]);
    await Promise.resolve();
    assert.equal(peer(), "YHello ");
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(app(), "YHello big");
    assert.deepEqual(kind.at(view), ["r1", 10, 10]);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a press with letters still buffered sends them first and takes back only them", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), "1 abc");
    assert.equal(app(), "Hello1 ");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello1 ");
    assert.deepEqual(kind.at(view), ["r1", 7, 7]);
    await Promise.resolve();
    assert.equal(peer(), "Hello1 ");
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(app(), "Hello1 abc");
    assert.deepEqual(kind.at(view), ["r1", 10, 10]);
    await flushed();
    assert.equal(app(), "Hello1 abc");
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": undo in a joined row returns the caret in the row's own offsets", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "Hello" }, { id: "r2", audioText: "World" }], joined);
    const view = kind.open(t);
    assert.equal(app(), "Hello World");
    kind.caret(view, "r1", 8);
    typeKeys(kind.surface(), "XY");
    await flushed();
    assert.equal(app(), "Hello WoXYrld");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello World");
    assert.deepEqual(kind.at(view), ["r1", 8, 8]);
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(app(), "Hello WoXYrld");
    assert.deepEqual(kind.at(view), ["r1", 10, 10]);
    await Promise.resolve();
    assert.equal(peer(), "Hello WoXYrld");
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": undo of a replaced selection selects nothing new and puts the caret back at the selection's end on redo", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 1, 4);
    typeKeys(kind.surface(), "ipp");
    await flushed();
    assert.equal(app(), "Hippo");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello");
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(app(), "Hippo");
    assert.deepEqual(kind.at(view), ["r1", 4, 4]);
    assert.equal(show.mock.callCount(), 0);
  });

  for (const [key, direction, start, first, second, remaining, end] of [
    ["Backspace", "Backward", 4, 3, 2, "Heo", 2],
    ["Delete", "Forward", 1, 1, 1, "Hlo", 1]
  ]) {
    test(name + ": held " + key + " is one undo step and replays the run's endpoint carets", async t => {
      const show = await enter(t), view = kind.open(t);
      kind.caret(view, "r1", start);
      for (const [index, from] of [first, second].entries()) {
        assert.equal(press(kind.surface(), key, { ctrlKey: false, repeat: index > 0 }), false);
        assert.equal(deleteIn(kind.surface(), kind.host("r1"), from, from + 1, direction), true);
      }
      await flushed();
      assert.equal(app(), remaining);
      assert.deepEqual(kind.at(view), ["r1", end, end]);
      await replayDeletion(kind, view, "z", "Hello", start);
      await replayDeletion(kind, view, "y", remaining, end);
      assert.equal(show.mock.callCount(), 0);
    });
  }

  test(name + ": switching from Backspace to Delete starts a new undo step", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 3);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 2, 3), true);
    await flushed();
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 2, 3, "Forward"), true);
    await flushed();
    assert.equal(app(), "Heo");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Helo");
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello");
    assert.deepEqual(kind.at(view), ["r1", 3, 3]);
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(app(), "Helo");
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
    await Promise.resolve();
    assert.equal(peer(), "Helo");
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a letter typed immediately after a deletion run has its own undo step", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 4);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 4), true);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 2, 3), true);
    typeKeys(kind.surface(), "x");
    await flushed();
    assert.equal(app(), "Hexo");
    await replayDeletion(kind, view, "z", "Heo", 2);
    await replayDeletion(kind, view, "z", "Hello", 4);
    await replayDeletion(kind, view, "y", "Heo", 2);
    await replayDeletion(kind, view, "y", "Hexo", 3);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a one-second pause between deletions starts a new undo step", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 4);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 4), true);
    await flushed();
    t.mock.timers.tick(999);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 2, 3), true);
    await flushed();
    t.mock.timers.tick(1000);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 1, 2), true);
    await flushed();
    assert.equal(app(), "Ho");
    await replayDeletion(kind, view, "z", "Heo", 2);
    await replayDeletion(kind, view, "z", "Hello", 4);
    await replayDeletion(kind, view, "y", "Heo", 2);
    await replayDeletion(kind, view, "y", "Ho", 1);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": moving the caret away and back ends a deletion run", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 4);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 4), true);
    await flushed();
    press(kind.surface(), "ArrowLeft", { ctrlKey: false });
    kind.caret(view, "r1", 2);
    press(kind.surface(), "ArrowRight", { ctrlKey: false });
    kind.caret(view, "r1", 3);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 2, 3), true);
    await flushed();
    assert.equal(app(), "Heo");
    await replayDeletion(kind, view, "z", "Helo", 3);
    await replayDeletion(kind, view, "z", "Hello", 4);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": undo and redo of a deletion run keep a peer edit made between deletions", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 4);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 4), true);
    await flushed();
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    await Promise.resolve();
    assert.equal(app(), "YHelo");
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 4), true);
    await flushed();
    assert.equal(app(), "YHeo");
    await replayDeletion(kind, view, "z", "YHello", 5);
    await replayDeletion(kind, view, "y", "YHeo", 3);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a press with nothing to undo is silent and leaves the caret where it is", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 3);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(press(kind.surface(), "y"), true);
    assert.equal(app(), "Hello");
    assert.deepEqual(kind.at(view), ["r1", 3, 3]);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a press during an open composition is refused with the notice and writes nothing", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), "ab");
    await flushed();
    assert.equal(compose(kind.surface(), "start", ""), false);
    assert.equal(press(kind.surface(), "z", { isComposing: true }), true);
    assert.equal(app(), "Helloab");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
    assert.equal(compose(kind.surface(), "end", "c"), false);
    await flushed();
    assert.equal(app(), "Helloabc");
  });

  test(name + ": a press from outside the text while a composition is open is refused with the notice and writes nothing", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), "ab");
    await flushed();
    assert.equal(compose(kind.surface(), "start", ""), false);
    press(document.body, "z");
    assert.equal(app(), "Helloab");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
    assert.equal(compose(kind.surface(), "end", "c"), false);
    await flushed();
    assert.equal(app(), "Helloabc");
  });

  test(name + ": a press after the buffer stopped on a stale paint writes nothing, adds no notice and keeps the unsent letter on screen", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), "ab");
    await flushed();
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    kind.caret(view, "r1", 2);
    assert.equal(beforeInput(kind.surface(), "insertText", "x"), true);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(show.mock.callCount(), 1);
    assert.equal(app(), "Helloab");
    assert.equal(kind.host("r1").textContent.replace(/\u200b/g, ""), "Hexlloab");
  });

  test(name + ": repeated Backspace is quiet after a stale paint stops a deletion", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 4);
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    for (const from of [3, 2, 2]) assert.equal(deleteIn(kind.surface(), kind.host("r1"), from, from + 1), true);
    assert.equal(app(), "Hello");
    assert.equal(kind.host("r1").textContent.replace(/\u200b/g, ""), "Helo");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
  });

  test(name + ": a one-second pause between typed letters ends the undo step", async t => {
    const show = await enter(t), view = kind.open(t);
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), "a");
    await flushed();
    t.mock.timers.tick(999);
    typeKeys(kind.surface(), "b");
    await flushed();
    t.mock.timers.tick(1000);
    typeKeys(kind.surface(), "c");
    await flushed();
    assert.equal(app(), "Helloabc");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Helloab");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello");
    assert.equal(show.mock.callCount(), 0);
  });

  for (const gesture of name === "Split" ? ["pointerdown", "ArrowRight"] : ["pointerdown"]) {
    test(name + ": " + gesture + " at an unchanged caret preserves the typing group", async t => {
      const show = await enter(t), view = kind.open(t);
      kind.caret(view, "r1", 5);
      typeKeys(kind.surface(), "x");
      await flushed();
      if (gesture === "pointerdown") kind.surface().dispatchEvent(new window.MouseEvent(gesture, { bubbles: true }));
      else press(kind.surface(), gesture, { ctrlKey: false });
      assert.deepEqual(kind.at(view), ["r1", 6, 6]);
      typeKeys(kind.surface(), "y");
      await flushed();
      assert.equal(app(), "Helloxy");
      await replayDeletion(kind, view, "z", "Hello", 5);
      assert.equal(show.mock.callCount(), 0);
    });
  }

  for (const boundary of ["cancelled composition", "focus departure"]) {
    test(name + ": a " + boundary + " ends a pending deletion run", async t => {
      const show = await enter(t), view = kind.open(t);
      kind.caret(view, "r1", 4);
      assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 4), true);
      if (boundary === "cancelled composition") {
        assert.equal(compose(kind.surface(), "start", ""), false);
        assert.equal(compose(kind.surface(), "end", ""), false);
      } else {
        document.getElementById("doc-title").focus();
        await Promise.resolve();
        kind.caret(view, "r1", 3);
      }
      assert.equal(deleteIn(kind.surface(), kind.host("r1"), 2, 3), true);
      await flushed();
      assert.equal(app(), "Heo");
      await replayDeletion(kind, view, "z", "Helo", 3);
      await replayDeletion(kind, view, "z", "Hello", 4);
      assert.equal(show.mock.callCount(), 0);
    });
  }

  for (const buffered of [true, false]) {
    test(name + ": a command boundary " + (buffered ? "with letters still buffered" : "after the letters were sent") + " ends the undo step", async t => {
      const show = await enter(t), view = kind.open(t);
      kind.caret(view, "r1", 5);
      typeKeys(kind.surface(), "ab");
      if (!buffered) await flushed();
      breakUndoGroup();
      await flushed();
      typeKeys(kind.surface(), "cd");
      await flushed();
      assert.equal(app(), "Helloabcd");
      assert.equal(press(kind.surface(), "z"), true);
      assert.equal(app(), "Helloab");
      assert.deepEqual(kind.at(view), ["r1", 7, 7]);
      assert.equal(press(kind.surface(), "z"), true);
      assert.equal(app(), "Hello");
      assert.equal(show.mock.callCount(), 0);
    });
  }

  test(name + ": the keys undo and redo a status change and a posted comment one at a time and leave the caret alone", async t => {
    const show = await enter(t);
    const status = doc => doc.rows[0].status, comments = doc => doc.comments.map(item => item.body);
    const anchored = doc => /cmt-anchor/.test(doc.rows[0].audioText);
    document.querySelector('#rows [data-action="cycle-status"][data-id="r1"]').click();
    await Promise.resolve();
    cell().focus();
    setCellSelection(cell(), 0, 5);
    cell().closest(".field-wrap").querySelector('[data-cmd="comment"]').click();
    document.getElementById("comment-body-editable").textContent = "Check this";
    document.getElementById("comment-post").click();
    await Promise.resolve();
    const both = () => { const { app: mine, peer: theirs } = hook.read(); return [mine, theirs]; };
    for (const copy of both()) assert.deepEqual([status(copy), comments(copy), anchored(copy)], ["ready", ["Check this"], true]);
    const view = kind.open(t);
    kind.caret(view, "r1", 3);
    const steps = [["z", "ready", [], false], ["z", "todo", [], false], ["y", "ready", [], false], ["y", "ready", ["Check this"], true]];
    for (const [key, expectedStatus, expectedComments, expectedAnchor] of steps) {
      assert.equal(press(kind.surface(), key), true);
      await Promise.resolve();
      for (const copy of both()) assert.deepEqual([status(copy), comments(copy), anchored(copy)], [expectedStatus, expectedComments, expectedAnchor], key);
      assert.deepEqual(kind.at(view), ["r1", 3, 3], key);
    }
    assert.equal(show.mock.calls.filter(call => call.arguments[1] === "warn").length, 0);
  });

  test(name + ": the browser's own history input steps the session like the keys", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 5);
    typeKeys(kind.surface(), "!");
    await flushed();
    assert.equal(beforeInput(kind.surface(), "historyUndo", null), true);
    assert.equal(app(), "Hello");
    assert.deepEqual(kind.at(view), ["r1", 5, 5]);
    assert.equal(beforeInput(kind.surface(), "historyRedo", null), true);
    assert.equal(app(), "Hello!");
    assert.deepEqual(kind.at(view), ["r1", 6, 6]);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a deletion with nothing in its range is refused with the notice and changes nothing", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 3);
    assert.equal(deleteIn(kind.surface(), kind.host("r1"), 3, 3), true);
    await flushed();
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
    assert.equal(app(), "Hello");
    assert.equal(kind.host("r1").textContent.replace(/\u200b/g, ""), "Hello");
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Hello");
  });
}

test("Writer: a burst of 200 keys reaches both copies whole with the caret after the last key", async t => {
  const show = await enter(t), view = writer(t);
  view.caret("r1", 5);
  const keys = Array.from({ length: 200 }, (_, index) => index % 7 === 6 ? " " : String.fromCharCode(97 + index % 26));
  typeKeys(root(), keys);
  await flushed();
  const expected = "Hello" + keys.join("");
  assert.equal(app(), expected);
  assert.equal(beat().textContent.replace(/\u200b/g, ""), expected);
  assert.deepEqual(view.at(), ["r1", 205, 205]);
  await Promise.resolve();
  assert.equal(peer(), expected);
  assert.equal(show.mock.callCount(), 0);
});

const boldPeerEdits = [
  ["inserting before the range", peer => peer.type("r1", 0, "X"), [2, 4], "Xabcd"],
  ["inserting inside the range", peer => peer.type("r1", 2, "X"), [1, 4], "abXcd"],
  ["inserting after the range", peer => peer.type("r1", 4, "X"), [1, 3], "abcdX"],
  ["deleting the character before the range", peer => peer.delete("r1", 0, 1), [0, 2], "bcd"],
  ["deleting part of the range", peer => peer.delete("r1", 1, 2), [1, 2], "acd"]
];

for (const [name, change, [from, to], text] of boldPeerEdits) for (const peerFirst of [false, true]) {
  test(`Writer: bold selection replay after a peer edits by ${name}, peer first=${peerFirst}`, async t => {
    await enter(t, [{ id: "r1", audioText: "abcd" }]);
    const view = writer(t), other = hook.nativePeer;
    if (peerFirst) {
      assert.equal(change(other).kind, "written");
      await Promise.resolve();
    } else other.hold();
    view.caret("r1", peerFirst ? from : 1, peerFirst ? to : 3);
    assert.equal(press(root(), "b"), true);
    assert.match(app(), /<strong>/);
    if (!peerFirst) {
      assert.equal(change(other).kind, "written");
      other.deliver();
      await Promise.resolve();
    }
    for (const key of ["z", "y", "z"]) {
      assert.equal(press(root(), key), true);
      assert.deepEqual(view.flow.selection(), {
        anchor: { kind: "beat", rowId: "r1", offset: from },
        head: { kind: "beat", rowId: "r1", offset: to }
      });
      if (key === "z") assert.equal(app(), text);
      else assert.match(app(), /<strong>/);
      await Promise.resolve();
      assert.equal(peer(), app());
    }
  });
}

test("Writer: append to a 120,000-character beat and replay the caret through undo and redo", async t => {
  const original = "a".repeat(120000);
  await enter(t, [{ id: "r1", audioText: original }]);
  const view = writer(t);
  view.caret("r1", original.length);
  typeKeys(root(), "x");
  assert.equal(press(root(), "z"), true);
  assert.equal(app(), original);
  assert.deepEqual(view.flow.selection(), {
    anchor: { kind: "beat", rowId: "r1", offset: 120000 },
    head: { kind: "beat", rowId: "r1", offset: 120000 }
  });
  assert.equal(press(root(), "y"), true);
  assert.equal(app(), original + "x");
  assert.deepEqual(view.flow.selection(), {
    anchor: { kind: "beat", rowId: "r1", offset: 120001 },
    head: { kind: "beat", rowId: "r1", offset: 120001 }
  });
  await Promise.resolve();
  assert.equal(peer(), original + "x");
});

test("Writer: a peer edit in the same beat while letters are buffered keeps both", async t => {
  const show = await enter(t), view = writer(t);
  view.caret("r1", 5);
  typeKeys(root(), "ab");
  assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
  typeKeys(root(), "c");
  await flushed();
  assert.equal(app(), "YHelloabc");
  assert.equal(beat().textContent.replace(/\u200b/g, ""), "YHelloabc");
  assert.deepEqual(view.at(), ["r1", 9, 9]);
  await Promise.resolve();
  assert.equal(peer(), "YHelloabc");
  assert.equal(show.mock.callCount(), 0);
});

test("Writer: buffered letters are sent when focus leaves the page text or the page hides", async t => {
  await enter(t);
  const view = writer(t);
  view.caret("r1", 5);
  typeKeys(root(), "ab");
  root().dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
  await Promise.resolve();
  assert.equal(app(), "Helloab");
  view.caret("r1", 7);
  typeKeys(root(), "c");
  window.dispatchEvent(new window.Event("pagehide"));
  assert.equal(app(), "Helloabc");
});

test("a buffered write records its after-selection only when the session wrote it", t => {
  const doc = migrateRows({ title: "Native script", rows: [{ id: "r1", audioText: "Hello" }] });
  adoptReplacement(doc);
  const native = openNativeSession({ kind: "state", state: nativeBytes(doc) }, { actor: "Writer", sanitize: sanitizeHtml });
  t.after(native.close);
  const recorded = t.mock.fn(), results = [{ kind: "unchanged" }, { kind: "written" }];
  const typeText = Object.assign(() => assert.fail("a write without a recorded selection"),
    { withSelection: () => ({ result: results.shift(), recordAfter: recorded }) });
  const input = mountNativeSharedInput({
    native: { ...native, commands: { ...native.commands, typeText } }, report: assert.fail,
    editAttribution: () => ({ by: "Writer", at: "now" }), session: { admit: () => null, refuse: t.mock.fn(), subscribe: () => () => {} }
  });
  t.after(() => { input.dispose(); cell().textContent = "Hello"; });
  cell().focus();
  setCellSelection(cell(), 2);
  assert.equal(beforeInput(cell(), "insertText", "x"), true);
  assert.equal(input.finish(), null);
  assert.equal(recorded.mock.callCount(), 0);
  setCellSelection(cell(), 2);
  assert.equal(beforeInput(cell(), "insertText", "y"), true);
  assert.equal(input.finish(), null);
  assert.equal(recorded.mock.callCount(), 1);
});

test("Writer: moving between beats shows no notice, and a beat sync that changes the text is still refused", async t => {
  const show = await enter(t, twoBeats), view = writer(t);
  view.caret("r1", 2);
  view.caret("r2", 3);
  view.caret("r1", 1);
  assert.equal(show.mock.callCount(), 0);
  beat("r1").textContent = "Changed";
  view.caret("r2", 1);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
  assert.deepEqual([app(0), app(1)], ["Hello", "World"]);
  await Promise.resolve();
  assert.deepEqual([peer(0), peer(1)], ["Hello", "World"]);
});

async function openFixture(t, bound = session => session, rows) {
  const fixture = entrySwitchFixture(), refused = t.mock.fn();
  const ports = { ...fixture.ports, commandRefused: refused };
  if (rows) adoptReplacement(migrateRows({ schema: 2, title: "Paint", paragraphsDecided: true, rows }));
  let native;
  assert.deepEqual(await enterSharedSession(ports, (doc, failed) => {
    const actor = ports.editor();
    native = openNativeSession({ kind: "document", document: doc,
      conversion: { cells: scriptCellOf, creation: doc.docId, at: new Date(ports.now()).toISOString(), by: actor }
    }, { actor, sanitize: sanitizeHtml, noticeJournal: true });
    return bindNativeEditor(ports, bound(native), failed).backend;
  }), { ok: true });
  t.after(cleanSession);
  return { native, refused };
}

async function paintedBeats(t) {
  const kept = [];
  const { native } = await openFixture(t, session => ({ ...session, trackNarrationPaint: row => {
    const paint = session.trackNarrationPaint(row);
    kept.push(row);
    return { ...paint, dispose: () => { kept.splice(kept.indexOf(row), 1); paint.dispose(); } };
  } }), threeBeats());
  const other = openNativeSession({ kind: "state", state: native.encodeState() }, { actor: "Other", sanitize: sanitizeHtml });
  t.after(() => other.close());
  const at = other.commands.anchorText({ beat: "r3", cell: "narration" }, 0);
  assert.equal(other.commands.typeText(at.range, "x", {}).kind, "written");
  return { kept, native, peerTypes: () => assert.equal(applyNativePeerUpdate(native, other.encodeState()), true) };
}

function selectAcrossWriter(view) {
  view.flow.place({ anchor: { kind: "beat", rowId: "r1", offset: 2 }, head: { kind: "beat", rowId: "r2", offset: 2 } });
  document.dispatchEvent(new window.Event("selectionchange"));
}

test("Writer: a cross-beat selection without a draft retains no narration paint", async t => {
  const { kept, native, peerTypes } = await paintedBeats(t), view = writer(t);
  selectAcrossWriter(view);
  peerTypes();
  assert.deepEqual(kept, []);
  await Promise.resolve();
  assert.equal(press(root(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
  assert.deepEqual(native.document().rows.map(row => row.id), ["r1", "r3", "r2"]);
  assert.deepEqual(kept, []);
});

test("Writer: focusing Close drops the cross-beat paint before the draft settles", async t => {
  const { kept, native, peerTypes } = await paintedBeats(t), view = writer(t);
  view.caret("r1", 1);
  typeKeys(root(), "X");
  selectAcrossWriter(view);
  const close = document.getElementById("wr-close");
  close.focus();
  assert.equal(document.activeElement, close);
  peerTypes();
  assert.deepEqual(kept, ["r1"]);
  await Promise.resolve();
  assert.equal(native.narrationHtml("r1"), "HXello");
});

const fixtureViews = {
  Split: {
    open: () => null,
    surface: () => cell("R1"),
    caret: (_view, offset) => { cell("R1").focus(); setCellSelection(cell("R1"), offset); },
    host: () => cell("R1")
  },
  Writer: {
    open: t => writer(t),
    surface: () => root(),
    caret: (view, offset) => { view.caret("R1", offset); },
    host: () => beat("R1")
  }
};

for (const [name, kind] of Object.entries(fixtureViews)) {
  test(name + ": insertion shortcuts stay quiet after native typing stops", async t => {
    const { native, refused } = await openFixture(t), view = kind.open(t);
    kind.caret(view, 8);
    assert.equal(compose(kind.surface(), "start", ""), false);
    native.close();
    await Promise.resolve();
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), [["native-input-pending"]]);
    for (const shiftKey of [false, true]) assert.equal(press(kind.surface(), "Enter", { shiftKey }), true);
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), [["native-input-pending"]]);
    assert.equal(kind.host().textContent.replace(/\u200b/g, ""), "Captured words");
  });

  test(name + ": retries during composition share a single refusal", async t => {
    const { refused } = await openFixture(t), view = kind.open(t);
    search(t, "Captured", "New");
    const replace = () => document.getElementById("find-replace-all").click();
    const line = () => press(kind.surface(), "Enter", { ctrlKey: false, shiftKey: true });
    kind.caret(view, 4);
    assert.equal(compose(kind.surface(), "start", ""), false);
    for (let i = 0; i < 2; i++) { replace(); assert.equal(line(), true); }
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), [["native-input-pending"]]);
    assert.equal(compose(kind.surface(), "end", ""), false);
  });

  test(name + ": closed editor and Find retries stay quiet without reading the native projection", async t => {
    const { native, refused } = await openFixture(t), view = kind.open(t);
    const field = search(t, "Captured", "New");
    kind.caret(view, 4);
    native.close();
    await Promise.resolve();
    const reads = t.mock.method(NativeScriptReader.prototype, "document", () => { assert.fail("closed native projection was read"); });
    try {
      field.dispatchEvent(new window.Event("input", { bubbles: true }));
      for (let i = 0; i < 2; i++) {
        assert.equal(press(kind.surface(), "Enter", { ctrlKey: false, shiftKey: true }), true);
        document.getElementById("find-replace").click();
        document.getElementById("find-replace-all").click();
      }
      assert.equal(reads.mock.callCount(), 0);
      assert.equal(kind.host().textContent, "Captured words");
      assert.equal(refused.mock.callCount(), 0);
    } finally { reads.mock.restore(); }
  });

  test(name + ": an undo press whose buffered letter is refused is silent and keeps the letter on screen", async t => {
    const write = t.mock.fn(() => ({ result: { kind: "refused", reason: "text" }, recordAfter: assert.fail }));
    const typeText = Object.assign(() => assert.fail("a write without a recorded selection"), { withSelection: write });
    const { native, refused } = await openFixture(t, session => ({ ...session, commands: { ...session.commands, typeText } }));
    const view = kind.open(t);
    kind.caret(view, 8);
    assert.equal(beforeInput(kind.surface(), "insertText", "!"), true);
    const revision = native.revision();
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(write.mock.callCount(), 1);
    assert.equal(native.revision(), revision);
    assert.equal(native.narrationHtml("R1"), "Captured words");
    assert.equal(kind.host().textContent.replace(/\u200b/g, ""), "Captured! words");
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), []);
  });

  test(name + ": an undo press after the session stopped during a composition adds nothing to the stop notice", async t => {
    const { native, refused } = await openFixture(t), view = kind.open(t);
    kind.caret(view, 8);
    assert.equal(compose(kind.surface(), "start", ""), false);
    native.close();
    await Promise.resolve();
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), [["native-input-pending"]]);
    assert.equal(press(kind.surface(), "z", { isComposing: true }), true);
    press(document.body, "z");
    assert.deepEqual(refused.mock.calls.map(call => call.arguments), [["native-input-pending"]]);
    assert.equal(kind.host().textContent.replace(/\u200b/g, ""), "Captured words");
  });
}

for (const to of [2, 3]) test("Split: plain Enter matches standalone with " + (to === 2 ? "a caret" : "a selection"), async t => {
  const rows = [{ id: "r1", audioText: "Hello" }];
  const from = to === 2 ? 2 : 1;
  for (const native of [false, true]) {
    if (native) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Split", rows: structuredClone(rows) }));
    views.Split.caret(null, "r1", from, to);
    assert.equal(press(cell(), "Enter", { ctrlKey: false }), true);
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), [to === 2 ? "He<br>llo" : "H<br>lo"]);
    assert.deepEqual(views.Split.at(null), ["r1", from + 1, from + 1]);
    if (native) {
      assert.equal(press(cell(), "z"), true);
      assert.equal(app(), "Hello");
      assert.deepEqual(views.Split.at(null), ["r1", from, to]);
      assert.equal(press(cell(), "y"), true);
      assert.equal(app(), to === 2 ? "He<br>llo" : "H<br>lo");
      assert.deepEqual(views.Split.at(null), ["r1", from + 1, from + 1]);
    }
  }
});

function crossBeatSelection(backward) {
  const start = posToDom(beat("r1"), 2), end = posToDom(beat("r2"), 2);
  const [anchor, head] = backward ? [end, start] : [start, end];
  document.getSelection().setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
  document.dispatchEvent(new window.Event("selectionchange"));
}

for (const backward of [false, true]) {
  for (const [gesture, tag, apply] of [
    ["shortcut", "strong", () => press(root(), "b")],
    ["browser command", "u", () => beforeInput(root(), "formatUnderline", null)],
    ["toolbar", "em", () => document.querySelector('.writer-bar .wr-fmt[data-cmd="italic"]').click()]
  ]) {
    test(`Upgraded Writer: a ${gesture} formats both beats and replays the selection, backward ${backward}`, async t => {
      const show = await enter(t, twoBeats), view = writer(t);
      crossBeatSelection(backward);
      const range = backward ? ["r2", 2, 2] : ["r1", 2, 2];
      const html = text => "<" + tag + ">" + text + "</" + tag + ">";
      const marked = ["He" + html("llo"), html("Wo") + "rld"];
      async function check(expected) {
        await Promise.resolve();
        assert.deepEqual([app(0), app(1)], expected);
        assert.deepEqual(hook.read().app, hook.read().peer);
        assert.deepEqual(view.at(), range);
        assert.equal(view.flow.selection().head.rowId, backward ? "r1" : "r2");
        assert.equal(show.mock.callCount(), 0);
      }
      apply();
      await check(marked);
      assert.equal(press(root(), "z"), true);
      await check(["Hello", "World"]);
      assert.equal(press(root(), "y"), true);
      await check(marked);
      apply();
      await check(["Hello", "World"]);
    });
  }
}

for (const backward of [false, true]) for (const above of [false, true]) {
  test(`Upgraded Writer: formatting up to a heading restores both endpoints, backward ${backward}, above ${above}`, async t => {
    const sections = [{ id: "s1", name: "Intro", firstSceneId: "r2" }];
    const show = await enter(t, twoBeats, undefined, sections), view = writer(t);
    const heading = { kind: "heading", sceneId: "s1", offset: 2 };
    const point = { kind: "beat", rowId: above ? "r1" : "r2", offset: 2 };
    const selected = above !== backward ? { anchor: point, head: heading } : { anchor: heading, head: point };
    view.flow.place(selected);
    const marked = above ? ["He<strong>llo</strong>", "World"] : ["Hello", "<strong>Wo</strong>rld"];
    for (const key of ["b", "z", "y"]) {
      assert.equal(press(root(), key), true);
      await Promise.resolve();
      assert.deepEqual([app(0), app(1)], key === "z" ? ["Hello", "World"] : marked);
      assert.equal(hook.read().app.sections[0].name, "Intro");
      assert.deepEqual(hook.read().app, hook.read().peer);
      assert.deepEqual(view.flow.selection(), selected);
      assert.equal(show.mock.callCount(), 0);
    }
  });
}

test("Upgraded Writer: undoing a cross-beat mark preserves peer typing and follows the selected words", async t => {
  const show = await enter(t, twoBeats), view = writer(t);
  hook.nativePeer.hold();
  assert.equal(hook.nativePeer.type("r2", 1, "X").kind, "written");
  crossBeatSelection(false);
  assert.equal(press(root(), "b"), true);
  hook.nativePeer.deliver();
  await Promise.resolve();
  const marked = ["He<strong>llo</strong>", "<strong>WXo</strong>rld"];
  assert.deepEqual([app(0), app(1)], marked);
  assert.deepEqual(hook.read().app, hook.read().peer);
  for (const key of ["z", "y"]) {
    assert.equal(press(root(), key), true);
    await Promise.resolve();
    assert.deepEqual([app(0), app(1)], key === "z" ? ["Hello", "WXorld"] : marked);
    assert.deepEqual(hook.read().app, hook.read().peer);
    assert.deepEqual(view.flow.selection(), {
      anchor: { kind: "beat", rowId: "r1", offset: 2 }, head: { kind: "beat", rowId: "r2", offset: 3 }
    });
    assert.equal(show.mock.callCount(), 0);
  }
});

test("Upgraded Writer: formatting across beats replays in Split without moving the caret to the first beat", async t => {
  await enter(t, twoBeats);
  writer(t);
  crossBeatSelection(false);
  assert.equal(press(root(), "b"), true);
  assert.deepEqual([app(0), app(1)], ["He<strong>llo</strong>", "<strong>Wo</strong>rld"]);
  writerControls().closeWriter();
  for (const key of ["z", "y", "z"]) {
    assert.equal(press(document.activeElement, key), true);
    await Promise.resolve();
    assert.deepEqual([app(0), app(1)], key === "y" ? ["He<strong>llo</strong>", "<strong>Wo</strong>rld"] : ["Hello", "World"]);
    assert.deepEqual(hook.read().app, hook.read().peer);
    assert.deepEqual(views.Split.at(null, "r2"), ["r2", 2, 2]);
  }
});

test("Writer: paste keeps usable letters around controls across a backward beat selection", async t => {
  const show = await enter(t, twoBeats);
  const view = writer(t);
  crossBeatSelection(true);
  const before = view.flow.selection();
  assert.equal(pastePlain(root(), "\u200bMap\u0001"), true);
  await flushed();
  for (const copy of [hook.read().app, hook.read().peer]) assert.deepEqual(copy.rows.map(row => row.audioText), ["HeMap", "rld"]);
  assert.deepEqual(view.at(), ["r1", 5, 5]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  assert.deepEqual(view.flow.selection(), before);
  for (const copy of [hook.read().app, hook.read().peer]) assert.deepEqual(copy.rows.map(row => row.audioText), ["Hello", "World"]);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
});

for (const wire of [false, true]) {
  test("Writer: paste with no usable text keeps a backward selection across beats " + wire, t => {
    adoptReplacement(migrateRows({ title: "Keep both", rows: twoBeats, paragraphsDecided: true }));
    const view = writer(t);
    crossBeatSelection(true);
    const before = view.flow.selection();
    const text = "\u0001\u200b\ufffc";
    if (wire) {
      const type = "application/x-splitpage-flow";
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      const clip = { format: "splitpage-flow", version: 1, text, wholeIds: [], headers: [], beats: null };
      Object.defineProperty(event, "clipboardData", { value: { types: [type], getData: () => JSON.stringify(clip) } });
      assert.equal(root().dispatchEvent(event), false);
    } else assert.equal(pastePlain(root(), text), true);
    assert.deepEqual(documentReader.current().rows.map(row => row.audioText), ["Hello", "World"]);
    assert.deepEqual(view.flow.selection(), before);
  });
}

function crossBeatInput(inputType, data) {
  const target = document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
  Object.defineProperty(event, "getTargetRanges", { value: () => [target] });
  return !root().dispatchEvent(event);
}

for (const [gesture, act, backward] of [
  ["cut", clipboard => {
    const event = new window.Event("cut", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { setData: (type, value) => clipboard.set(type, value) } });
    return !root().dispatchEvent(event);
  }, true],
  ["typing", () => crossBeatInput("insertText", "X"), false],
  ["replacement", () => crossBeatInput("insertReplacementText", "X"), true],
  ["deletion", () => crossBeatInput("deleteContentForward"), true],
  ["plain paste", () => pastePlain(root(), "X"), false],
  ["multiline paste", () => pastePlain(root(), "one\r\ntwo\nthree"), true],
  ["Shift+Enter", () => press(root(), "Enter", { ctrlKey: false, shiftKey: true }), false],
  ["Enter", () => markdownEnter(), true],
  ["beforeinput Enter", () => crossBeatInput("insertParagraph"), false]
]) {
  test(`Writer: cross-beat ${gesture} matches standalone and replays the directed selection`, async t => {
    const rows = [{ id: "r1", audioText: "Hello" }, { id: "r2", audioText: "World" }];
    const ids = rows.map(row => row.id);
    const point = value => ({ ...value, rowId: ids.includes(value.rowId) ? value.rowId : "new" });
    const snapshot = (doc, range) => ({
      rows: doc.rows.map(row => [ids.includes(row.id) ? row.id : "new", row.audioText, !!row.paragraphStart]),
      selection: range && { anchor: point(range.anchor), head: point(range.head) }
    });

    adoptReplacement(migrateRows({ title: "Standalone range", rows, paragraphsDecided: true }));
    const local = writer(t), localClipboard = new Map();
    crossBeatSelection(backward);
    const selected = local.flow.selection();
    assert.deepEqual(selected, {
      anchor: { kind: "beat", rowId: backward ? "r2" : "r1", offset: 2 },
      head: { kind: "beat", rowId: backward ? "r1" : "r2", offset: 2 }
    });
    assert.equal(act(localClipboard), true);
    const expected = snapshot(documentReader.current(), local.flow.selection());
    const original = snapshot(migrateRows({ title: "Standalone range", rows }), selected);
    assert.notDeepEqual(expected.rows, original.rows);
    writerControls().closeWriter();

    const show = await enter(t, rows), native = writer(t), clipboard = new Map();
    crossBeatSelection(backward);
    assert.deepEqual(native.flow.selection(), selected);
    assert.equal(act(clipboard), true);
    if (gesture === "cut") {
      assert.equal(clipboard.get("text/plain"), "llo Wo");
      assert.equal(clipboard.get("text/plain"), localClipboard.get("text/plain"));
      const wire = JSON.parse(clipboard.get("application/x-splitpage-flow"));
      assert.deepEqual([wire.text, wire.wholeIds, wire.headers], ["llo Wo", [], []]);
      assert.match(clipboard.get("text/html"), /data-splitpage-flow/);
    }
    await Promise.resolve();
    assert.deepEqual(snapshot(hook.read().app, native.flow.selection()), expected);
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(press(root(), "z"), true);
    await Promise.resolve();
    assert.deepEqual(snapshot(hook.read().app, native.flow.selection()), original);
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(press(root(), "y"), true);
    await Promise.resolve();
    assert.deepEqual(snapshot(hook.read().app, native.flow.selection()), expected);
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Writer: copying a heading selection leaves the document, selection and undo history intact", async t => {
  const show = await enter(t, twoBeats, undefined, [{ id: "s1", name: "Intro", firstSceneId: "r1" }]);
  const view = writer(t), value = new Map(), before = hook.read();
  const selected = { anchor: { kind: "heading", sceneId: "s1", offset: 3 }, head: { kind: "heading", sceneId: "s1", offset: 0 } };
  view.flow.place(selected);
  const copy = new window.Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(copy, "clipboardData", { value: { setData: (type, text) => value.set(type, text) } });
  assert.equal(root().dispatchEvent(copy), false);
  assert.equal(value.get("text/plain"), "Int");
  assert.equal(JSON.parse(value.get("application/x-splitpage-flow")).text, "Int");
  assert.deepEqual(view.flow.selection(), selected);
  assert.deepEqual(hook.read(), before);
  assert.equal(show.mock.callCount(), 0);
});

for (const backward of [false, true]) for (const input of ["deleteContentBackward", "insertText", "insertReplacementText"]) {
  test(`Writer: ${input} in a heading restores both endpoints on Undo, backward ${backward}`, async t => {
    const show = await enter(t, twoBeats, undefined, [{ id: "s1", name: "Title", firstSceneId: "r1" }]);
    const view = writer(t), at = offset => ({ kind: "heading", sceneId: "s1", offset });
    const selection = backward ? { anchor: at(3), head: at(1) } : { anchor: at(1), head: at(3) };
    const text = input === "deleteContentBackward" ? "" : "ab";
    const after = { anchor: at(1 + text.length), head: at(1 + text.length) };
    const check = async (name, range) => {
      await flushed();
      assert.equal(hook.read().app.sections[0].name, name);
      assert.deepEqual(hook.read().app, hook.read().peer);
      assert.deepEqual(view.flow.selection(), range);
    };
    view.flow.place(selection);
    assert.deepEqual(view.flow.selection(), selection);
    assert.equal(crossBeatInput(input, text || null), true);
    await check("T" + text + "le", after);
    assert.equal(press(root(), "z"), true);
    await check("Title", selection);
    assert.equal(press(root(), "y"), true);
    await check("T" + text + "le", after);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Writer: middle-heading Enter and multiline paste keep the suffix and end Enter moves to narration", async t => {
  const show = await enter(t, twoBeats, undefined, [{ id: "s1", name: "Intro title", firstSceneId: "r1" }]);
  const view = writer(t), before = hook.read();
  const heading = offset => ({ kind: "heading", sceneId: "s1", offset });
  const at = offset => ({ anchor: heading(offset), head: heading(offset) });
  view.flow.place(at(5));
  assert.equal(markdownEnter(), true);
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(view.flow.selection(), at(5));
  assert.equal(pastePlain(root(), "One\nTwo"), true);
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(view.flow.selection(), at(5));
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE, UNAVAILABLE]);
  view.flow.place(at(11));
  assert.equal(markdownEnter(), true);
  assert.deepEqual(view.at(), ["r1", 0, 0]);
  assert.deepEqual(hook.read(), before);
});

test("Writer: Copy includes selected typing still in the buffer without flushing it", async t => {
  const show = await enter(t, twoBeats), view = writer(t), value = new Map();
  view.caret("r1", 5);
  typeKeys(root(), "X");
  view.caret("r1", 6, 5);
  const copy = new window.Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(copy, "clipboardData", { value: { setData: (type, text) => value.set(type, text) } });
  assert.equal(root().dispatchEvent(copy), false);
  assert.equal(value.get("text/plain"), "X");
  assert.equal(JSON.parse(value.get("application/x-splitpage-flow")).text, "X");
  assert.deepEqual([app(), peer()], ["Hello", "Hello"]);
  assert.deepEqual(view.at(), ["r1", 6, 5]);
  await flushed();
  assert.deepEqual([app(), peer()], ["HelloX", "HelloX"]);
  assert.equal(show.mock.callCount(), 0);
});

for (const htmlOnly of [false, true]) {
  test("Writer: pasting a copied whole beat keeps its marks and Visual on both peers via " + (htmlOnly ? "HTML" : "custom MIME"), async t => {
    const rows = [{ id: "r1", audioText: "<strong>Hello</strong>", visualText: "Shot" }, { id: "r2", audioText: "World" }];
    const show = await enter(t, rows), view = writer(t), values = new Map();
    const data = {
      get types() { return [...values.keys()]; },
      setData: (type, value) => values.set(type, value),
      getData: type => values.get(type) ?? ""
    };
    const send = type => {
      const event = new window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: data });
      assert.equal(root().dispatchEvent(event), false);
    };
    view.flow.place({ anchor: { kind: "beat", rowId: "r1", offset: 0 }, head: { kind: "beat", rowId: "r2", offset: 0 } });
    send("copy");
    assert.deepEqual(JSON.parse(data.getData("application/x-splitpage-flow")).wholeIds, ["r1"]);
    if (htmlOnly) values.delete("application/x-splitpage-flow");
    view.caret("r2", 0);
    send("paste");
    const check = async texts => {
      await Promise.resolve();
      const { app, peer } = hook.read();
      assert.deepEqual(app.rows.map(row => [row.audioText, row.visualText]), texts);
      assert.deepEqual(peer, app);
    };
    const copied = ["<strong>Hello</strong>", "Shot"], target = ["World", ""];
    await check([copied, copied, target]);
    press(root(), "z");
    await check([copied, target]);
    press(root(), "y");
    await check([copied, copied, target]);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Writer: a cross-beat cut leaves the selection and both replicas intact when the clipboard throws", async t => {
  const show = await enter(t, twoBeats), view = writer(t);
  crossBeatSelection(true);
  const before = hook.read(), selection = view.flow.selection();
  const cut = new window.Event("cut", { bubbles: true, cancelable: true });
  Object.defineProperty(cut, "clipboardData", { value: { setData() { throw new Error("Clipboard unavailable"); } } });
  assert.equal(root().dispatchEvent(cut), false);
  await Promise.resolve();
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(view.flow.selection(), selection);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
});

for (const legacy of [false, true]) test("Writer: refusing a beat with a conflict preserves both copies and stages its " +
  (legacy ? "legacy picture" : "picture bytes") + " until paste succeeds", async t => {
  const show = await enter(t, twoBeats), view = writer(t);
  const before = hook.read();
  view.caret("r1", 3, 1);
  const selected = view.flow.selection(), event = new window.Event("paste", { bubbles: true, cancelable: true });
  const width = legacy ? 9 : 7;
  const bytes = Buffer.from([255,216,255,192,0,17,8,0,2,0,width,3,1,34,0,2,17,1,3,17,1,255,217]);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const imageRef = { sha256: sha, width, height: 2, mime: "image/jpeg" }, url = "data:image/jpeg;base64," + bytes.toString("base64");
  const payload = { format: "splitpage-flow", version: 1, text: "New", wholeIds: ["r"], headers: [],
    beats: { format: "splitpage-scenes", version: 1, rows: [{ id: "r", audioText: "New", ...(legacy ? { visualImage: url } : { imageRef }) }],
      blobs: legacy ? {} : { [sha]: url },
      comments: [{ id: "note", rowId: "r", kind: "conflict", body: "Keep this note", author: "Anne" }] } };
  Object.defineProperty(event, "clipboardData", { value: { types: ["application/x-splitpage-flow", "text/plain"],
    getData: type => type === "application/x-splitpage-flow" ? JSON.stringify(payload) : type === "text/plain" ? "New" : "" } });
  assert.equal(bytesForSync(sha), null);
  assert.equal(root().dispatchEvent(event), false);
  assert.deepEqual(view.flow.selection(), selected);
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
  assert.equal(bytesForSync(sha), null);
  delete payload.beats.comments[0].kind;
  view.caret("r1", 0);
  assert.equal(root().dispatchEvent(event), false);
  await Promise.resolve();
  assert.deepEqual(hook.read().app.rows[0].imageRef, imageRef);
  assert.deepEqual(hook.read().peer.rows[0].imageRef, imageRef);
  assert.equal(hook.read().app.comments[0].rowId, hook.read().app.rows[0].id);
  assert.equal(hook.read().app.comments[0].body, "Keep this note");
  assert.deepEqual(hook.read().peer.comments, hook.read().app.comments);
  assert.deepEqual(bytesForSync(sha), new Uint8Array(bytes));
});

test("Writer: formatting a selection across two beats is written after typing and loses nothing", async t => {
  const show = await enter(t, twoBeats), view = writer(t);
  view.caret("r1", 5);
  typeKeys(root(), "!");
  await flushed();
  crossBeatSelection(false);
  const before = show.mock.callCount();
  assert.equal(press(root(), "b"), true);
  await flushed();
  assert.equal(show.mock.callCount(), before);
  const bold = [app(0), app(1)];
  assert.equal(bold.every(text => text.includes("<strong>")), true);
  assert.deepEqual([beat("r1").textContent, beat("r2").textContent].map(text => text.replace(/\u200b/g, "")), ["Hello!", "World"]);
  await Promise.resolve();
  assert.deepEqual([peer(0), peer(1)], bold);
});

test("Writer: an HTML-only paste goes in with its formatting and undoes in one step", async t => {
  const show = await enter(t, twoBeats), view = writer(t);
  view.caret("r1", 5);
  typeKeys(root(), "!");
  await flushed();
  view.caret("r1", 2);
  const before = show.mock.callCount(), event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    types: ["text/html"], getData: type => type === "text/html" ? "<strong>New</strong>" : ""
  } });
  root().dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  await flushed();
  assert.equal(show.mock.callCount(), before);
  assert.deepEqual([app(0), app(1)], ["He<strong>New</strong>llo!", "World"]);
  await Promise.resolve();
  assert.deepEqual([peer(0), peer(1)], ["He<strong>New</strong>llo!", "World"]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  assert.deepEqual([app(0), app(1), peer(0), peer(1)], ["Hello!", "World", "Hello!", "World"]);
});

const USED_UP = direction => ["That step could not be " + direction + " because someone else changed it.", "warn"];

test("Split: Ctrl+Z passing over a step a co-writer removed says so once and undoes the step before it", async t => {
  const show = await enter(t, twoBeats);
  views.Split.caret(null, "r1", 5);
  typeKeys(cell("r1"), "!");
  await flushed();
  breakUndoGroup();
  views.Split.caret(null, "r2", 5);
  typeKeys(cell("r2"), "?");
  await flushed();
  await Promise.resolve();
  assert.deepEqual([peer(0), peer(1)], ["Hello!", "World?"]);
  assert.equal(hook.nativePeer.delete("r2", 5, 6).kind, "written");
  await Promise.resolve();
  assert.deepEqual([app(0), app(1)], ["Hello!", "World"]);
  assert.equal(press(cell("r2"), "z"), true);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [USED_UP("undone")]);
  await Promise.resolve();
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual([app(0), app(1)], ["Hello", "World"]);
  assert.equal(press(cell("r1"), "z", { shiftKey: true }), true);
  await Promise.resolve();
  assert.deepEqual([app(0), peer(0)], ["Hello!", "Hello!"]);
  assert.equal(show.mock.callCount(), 1);
});

test("Split: Ctrl+Z whose only step a co-writer removed changes nothing and says so; an empty Ctrl+Z stays quiet", async t => {
  const show = await enter(t, twoBeats);
  assert.equal(press(cell("r1"), "z"), true);
  assert.equal(show.mock.callCount(), 0);
  views.Split.caret(null, "r2", 5);
  typeKeys(cell("r2"), "?");
  await flushed();
  await Promise.resolve();
  assert.equal(hook.nativePeer.delete("r2", 5, 6).kind, "written");
  await Promise.resolve();
  const before = structuredClone(hook.read().app);
  assert.equal(press(cell("r2"), "z"), true);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [USED_UP("undone")]);
  assert.deepEqual(hook.read().app, before);
  assert.equal(press(cell("r2"), "z"), true);
  assert.equal(show.mock.callCount(), 1);
});

test("Split: Ctrl+Shift+Z on a deletion a co-writer already made again changes nothing and says so", async t => {
  const show = await enter(t, twoBeats);
  views.Split.caret(null, "r1", 5);
  assert.equal(deleteIn(cell("r1"), cell("r1"), 3, 5), true);
  await flushed();
  assert.equal(app(), "Hel");
  assert.equal(press(cell("r1"), "z"), true);
  await Promise.resolve();
  assert.deepEqual([app(), peer()], ["Hello", "Hello"]);
  assert.equal(hook.nativePeer.delete("r1", 3, 5).kind, "written");
  await Promise.resolve();
  assert.equal(app(), "Hel");
  assert.equal(press(cell("r1"), "z", { shiftKey: true }), true);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [USED_UP("redone")]);
  await Promise.resolve();
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.equal(app(), "Hel");
});

const MOVED_ON = ["Something else has changed since — Ctrl+Z undoes one step at a time.", "warn"];

const shown = () => documentReader.current().rows.map(row => row.audioText);

function deleteNotice(t, id = "r2") {
  const action = t.mock.method(notices, "showAction");
  document.activeElement?.blur();
  selectBeats(id);
  assert.equal(press(document.body, "Delete", { ctrlKey: false }), true);
  assert.deepEqual(action.mock.calls.map(call => call.arguments.slice(0, 3)), [["1 beat deleted.", "ok", "Undo"]]);
  action.mock.restore();
  return action.mock.calls[0].arguments[3];
}

async function typeFirst(text) {
  views.Split.caret(null, "r1", 0);
  typeKeys(cell("r1"), text);
  await flushed();
}

for (const later of ["another shared script", "the same shared script entered again"]) {
  test(`Split: a shared delete notice's Undo clicked in ${later} warns and leaves its first step alone`, async t => {
    await enter(t, twoBeats);
    const undo = deleteNotice(t);
    const snapshot = hook.snapshot();
    assert.equal(hook.leave().ok, true);
    const show = later === "another shared script" ? await enter(t, [{ id: "r1", audioText: "Other" }])
      : t.mock.method(notices, "show", () => {});
    if (later !== "another shared script") {
      assert.deepEqual(await hook.enterFrom(snapshot), { ok: true });
      t.after(cleanSession);
    }
    const before = app();
    await typeFirst("X");
    undo();
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [MOVED_ON]);
    await Promise.resolve();
    assert.deepEqual([app(), peer()], ["X" + before, "X" + before]);
  });
}

test("Split: a shared delete notice's Undo clicked after leaving warns and leaves the standalone copy alone", async t => {
  await enter(t, twoBeats);
  const undo = deleteNotice(t);
  assert.equal(hook.leave().ok, true);
  const show = t.mock.method(notices, "show", () => {});
  views.Split.caret(null, "r1", 0);
  editSplitText(0, 0, "X");
  undo();
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [MOVED_ON]);
  assert.deepEqual(shown(), ["XHello"]);
});

test("Split: a standalone delete notice's Undo clicked after sharing warns and leaves the shared script alone", async t => {
  adoptReplacement(migrateRows({ schema: 2, title: "Native script", rows: structuredClone(twoBeats) }));
  const undo = deleteNotice(t);
  const show = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(cleanSession);
  await typeFirst("X");
  undo();
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [MOVED_ON]);
  await Promise.resolve();
  assert.deepEqual([app(), peer()], ["XHello", "XHello"]);
});

test("Split Visual: paste keeps usable letters around controls in plain and rich text", async t => {
  const show = await enter(t);
  const target = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
  for (const html of ["", "<strong>Desk</strong>"]) {
    target().focus();
    setCellSelection(target(), 1, 3);
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      files: [], types: html ? ["text/html", "text/plain"] : ["text/plain"],
      getData: type => type === "text/html" ? html : type === "text/plain" ? "\u0001De\u200bsk" : ""
    } });
    assert.equal(target().dispatchEvent(event), false);
    await flushed();
    assert.equal(hook.read().app.rows[0].visualText, html ? "L<strong>Desk</strong>k" : "LDeskk");
    assert.deepEqual(hook.read().app, hook.read().peer);
    assert.deepEqual(cellSelection(target()), { from: 5, to: 5 });
    assert.equal(press(target(), "z"), true);
    await flushed();
    assert.equal(hook.read().app.rows[0].visualText, "Look");
    assert.deepEqual(hook.read().app, hook.read().peer);
    assert.deepEqual(cellSelection(target()), { from: 1, to: 3 });
  }
  assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
});

for (const shared of [false, true]) test("Writer Visual ignores unusable paste over selected words, shared=" + shared, async t => {
  const rows = [{ id: "r1", audioText: "Hello", visualText: "Look" }];
  if (shared) await enter(t, rows);
  else adoptReplacement(migrateRows({ title: "Keep visual", rows, paragraphsDecided: true }));
  const { flow } = writer(t);
  flow.openVisual("r1");
  const target = document.querySelector(".wr-flow-visual-text");
  target.focus();
  const selection = document.getSelection();
  selection.setBaseAndExtent(target.firstChild, 3, target.firstChild, 1);
  function paste(html, plain) {
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      files: [], types: html ? ["text/html", "text/plain"] : ["text/plain"],
      getData: type => type === "text/html" ? html : type === "text/plain" ? plain : ""
    } });
    assert.equal(target.dispatchEvent(event), false);
  }
  const image = '<img src="cid:desk">';
  const video = '<a class="video-embed-card" href="https://youtu.be/abc">Watch</a>';
  for (const [html, text] of [["", ""], ["", "\u0001\u200b"], [image, ""], [image + " ", ""], [video, ""], ['<video src="https://example.org/a.mp4"></video>', ""]]) {
    paste(html, text);
    await flushed();
    assert.equal(documentReader.current().rows[0].visualText, "Look");
    assert.equal(target.innerHTML, "Look");
    assert.equal(document.activeElement, target);
    assert.equal(selection.toString(), "oo");
    assert.deepEqual([selection.anchorOffset, selection.focusOffset], [3, 1]);
    if (shared) assert.deepEqual(hook.read().peer, hook.read().app);
  }
  for (const [html, plain, expected, at] of [
    ['<video src="https://example.org/a.mp4"></video><strong>Desk</strong>', "Desk", "L<strong>Desk</strong>k", 5],
    ['<video src="https://example.org/a.mp4"></video>', "Desk", "LDeskk", 5],
    ['<video><source src="clip.mp4">Desk</video>', "movie", "LDeskk", 5],
    ['<picture><img src="cid:desk">Desk</picture>', "pic", "LDeskk", 5],
    ["", "\u0001Desk", "LDeskk", 5],
    ["<strong>Desk</strong>", "\u0001Desk", "L<strong>Desk</strong>k", 5],
    [image, "Desk", "LDeskk", 5],
    [image + " ", "Desk", "LDeskk", 5],
    ["<strong>Desk</strong> ", "Desk ", "L<strong>Desk</strong> k", 6],
    ["<span>\u200b</span> ", "Desk ", "LDesk k", 6],
    ["<span>\u0001</span> ", "Desk ", "LDesk k", 6],
    [image, "Desk https://youtu.be/abc",
      'LDesk <a href="https://youtu.be/abc" target="_blank" rel="noopener">https://youtu.be/abc</a>k', 26],
    [image + '<a href="https://youtu.be/abc">Desk</a>', "Desk",
      'L<a href="https://youtu.be/abc" target="_blank" rel="noopener">Desk</a>k', 5],
    [video + "<strong>Desk</strong>", "Watch Desk", "L<strong>Desk</strong>k", 5],
    ["", "\n", "L<br>k", 2]
  ]) {
    flow.openVisual("r1");
    target.focus();
    setCellSelection(target, 1, 3);
    paste(html, plain);
    await flushed();
    assert.equal(documentReader.current().rows[0].visualText, expected);
    assert.deepEqual(cellSelection(target), { from: at, to: at });
    if (shared) assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(press(target, "z"), true);
    await flushed();
    assert.equal(documentReader.current().rows[0].visualText, "Look");
    if (shared) assert.deepEqual(hook.read().peer, hook.read().app);
  }
});

for (const shared of [false, true]) for (const field of ["audioText", "visualText"]) for (const mode of ["copy", "cut"]) {
  test("Split keeps the space after a formatted word on " + mode + " in " + field + ", shared=" + shared, async t => {
    const rows = [{ id: "r1", [field]: "<strong>Desk</strong> work" }, { id: "r2", [field]: "work" }];
    if (shared) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Spacing", rows, paragraphsDecided: true }));
    const target = id => document.querySelector('#rows .cell-editable[data-id="' + id + '"][data-field="' + field + '"]');
    const parts = new Map();
    const data = {
      files: [], get types() { return [...parts.keys()]; },
      getData: type => parts.get(type) ?? "", setData: (type, value) => parts.set(type, value)
    };
    function transfer(type, id, to) {
      const cell = target(id);
      cell.focus();
      setCellSelection(cell, 0, to);
      const event = new window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: data });
      assert.equal(cell.dispatchEvent(event), false);
    }
    transfer(mode, "r1", 5);
    await flushed();
    assert.equal(data.getData("text/plain"), "Desk ");
    transfer("paste", "r2", 0);
    await flushed();
    assert.equal(documentReader.current().rows[1][field], "<strong>Desk</strong> work");
    assert.deepEqual(cellSelection(target("r2")), { from: 5, to: 5 });
    if (shared) assert.deepEqual(hook.read().app, hook.read().peer);
    assert.equal(press(target("r2"), "z"), true);
    await flushed();
    assert.equal(documentReader.current().rows[1][field], "work");
    if (shared) assert.deepEqual(hook.read().app, hook.read().peer);
  });
}

for (const field of ["audioText", "visualText"]) for (const caption of [false, true]) {
  test("Split video URL paste in " + field + " keeps the selected words unless a caption replaces them, caption=" + caption, async t => {
    await enter(t);
    const href = "https://example.org/film.mp4";
    const plain = (caption ? "Desk " : "") + href;
    const target = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="' + field + '"]');
    const row = () => hook.read().app.rows[0];
    const old = row()[field];
    target().focus();
    document.getSelection().setBaseAndExtent(target().firstChild, 3, target().firstChild, 1);
    assert.equal(pastePlain(target(), plain), true);
    await flushed();
    const expected = caption
      ? old.slice(0, 1) + 'Desk <a href="' + href + '" target="_blank" rel="noopener">' + href + "</a>" + old.slice(3) : old;
    const selection = () => {
      const range = readSelection(target(), document.getSelection());
      return [range?.anchor, range?.head];
    };
    const after = caption ? [plain.length + 1, plain.length + 1] : [3, 1];
    assert.equal(row()[field], expected);
    assert.deepEqual(row().imageLinks, [{ href, poster: true }]);
    assert.deepEqual(selection(), after);
    assert.deepEqual(hook.read().peer, hook.read().app);
    if (!caption) {
      assert.equal(pastePlain(target(), plain), true);
      await flushed();
      assert.deepEqual(selection(), after);
    }
    assert.equal(press(target(), "z"), true);
    await flushed();
    assert.equal(row()[field], old);
    assert.equal(row().imageLinks?.length ?? 0, 0);
    assert.deepEqual(selection(), [3, 1]);
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(press(target(), "y"), true);
    await flushed();
    assert.equal(row()[field], expected);
    assert.deepEqual(row().imageLinks, [{ href, poster: true }]);
    assert.deepEqual(selection(), after);
    assert.deepEqual(hook.read().peer, hook.read().app);
  });
}

for (const end of [2, 4]) test("Visual paste keeps a whole emoji at a partial selection ending at " + end, async t => {
  const face = String.fromCodePoint(0x1f600);
  await enter(t, [{ id: "r1", audioText: "Line", visualText: "a" + face + "bc" }]);
  const visual = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
  visual.focus();
  document.getSelection().setBaseAndExtent(visual.firstChild, 2, visual.firstChild, end);
  assert.equal(pastePlain(visual, "P"), true);
  await flushed();
  assert.equal(hook.read().app.rows[0].visualText, end === 2 ? "a" + face + "Pbc" : "aPc");
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(press(document.activeElement, "z"), true);
  assert.equal(hook.read().app.rows[0].visualText, "a" + face + "bc");
});

test("typing in a Visual cell re-enables the dismissed tag suggestion", async t => {
  await enter(t);
  const visual = document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
  visual.focus();
  setCellSelection(visual, 4, 4);
  focusMemory().mutePrompt(visual);
  typeKeys(visual, "!");
  assert.equal(hook.read().app.rows[0].visualText, "Look!");
  assert.equal(focusMemory().promptMutedFor(), null);
});

test("Gallery Undo keeps newer typing and the pasted video", async t => {
  const show = await enter(t);
  const action = t.mock.method(notices, "showAction", () => {});
  views.Split.caret(null, "r1", 0);
  const href = "https://example.org/clip.mp4";
  assert.equal(pastePlain(cell(), href), true);
  assert.equal(action.mock.callCount(), 1);
  views.Split.caret(null, "r1", 0);
  typeKeys(cell(), "X");
  action.mock.calls[0].arguments[3]();
  assert.match(show.mock.calls.at(-1).arguments[0], /Something else has changed/);
  await flushed();
  assert.equal(app(), "XHello");
  assert.deepEqual(hook.read().app.rows[0].imageLinks, [{ href, poster: true }]);
  assert.deepEqual(hook.read().peer, hook.read().app);
});

for (const caption of [false, true]) test("Split pastes a video hyperlink with a named caption=" + caption, async t => {
  await enter(t);
  const action = t.mock.method(notices, "showAction", () => {});
  const href = "https://example.org/clip.mp4", label = caption ? "Desk" : href;
  const html = '<a href="' + href + '">' + label + '</a>';
  const target = cell();
  target.focus();
  setCellSelection(target, 1, 4);
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { types: ["text/html", "text/plain"],
    getData: type => type === "text/html" ? html : type === "text/plain" ? label : "" } });
  assert.equal(target.dispatchEvent(event), false);
  await flushed();
  const expected = caption ? 'H<a href="' + href + '" target="_blank" rel="noopener">Desk</a>o' : "Hello";
  assert.equal(app(), expected);
  assert.deepEqual(action.mock.calls.map(call => call.arguments.slice(0, 3)), [["Video added to beat A.1", "ok", "Undo"]]);
  assert.deepEqual(hook.read().app.rows[0].imageLinks, [{ href, poster: true }]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(press(cell(), "z"), true);
  await flushed();
  assert.equal(app(), "Hello");
  assert.equal(hook.read().app.rows[0].imageLinks?.length ?? 0, 0);
  assert.deepEqual(hook.read().peer, hook.read().app);
});
