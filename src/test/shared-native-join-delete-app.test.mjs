import { legacyNativeState } from "./_legacy-native-state.mjs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createSessionCapabilities } from "../application/session/capabilities.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { appActions } from "../bootstrap/wiring/ports/actions.ts";
import { forceLeaveSharedSession } from "../bootstrap/wiring/shared-session.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { posToDom, readSelection } from "../features/common/cell-dom.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const splitCell = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
const writerBeat = () => document.querySelector('#writer-doc .wr-beat[data-id="r1"]');
const writerRoot = () => document.getElementById("writer-doc");
const shown = cell => cell.textContent.replace(/\u200b/g, "").replace(/\u00a0/g, " ");

async function enterJoined(t, first, second, visuals = ["", ""], glue = " ") {
  adoptReplacement(migrateRows({ title: "Script", rows: [
    { id: "r1", audioText: first, visualText: visuals[0] }, { id: "r2", audioText: second, visualText: visuals[1] }
  ] }));
  assert.deepEqual(await hook.enterFrom(legacyNativeState()), { ok: true });
  t.after(() => {
    if (!sharedSession() || hook.leave().ok) return;
    forceLeaveSharedSession();
    const allowed = () => ({ allowed: true });
    adoptReplacement(migrateRows({ title: "Standby", rows: [] }), createSessionCapabilities("standalone", { edit: allowed, comment: allowed }));
  });
  assert.equal(hook.nativePeer.join("r2", "r1", glue).kind, "written");
  await Promise.resolve();
  return t.mock.method(notices, "show", () => {});
}

function openEditor(t, name) {
  if (name === "Split") {
    return {
      cell: splitCell,
      surface: splitCell,
      select(from, to = from) {
        splitCell().focus();
        setCellSelection(splitCell(), from, to);
      },
      selection() {
        assert.equal(document.activeElement, splitCell());
        const { from, to } = cellSelection(splitCell());
        return [from, to];
      }
    };
  }
  const controls = writerControls();
  controls.openWriter();
  t.after(controls.closeWriter);
  return {
    cell: writerBeat,
    surface: writerRoot,
    select(from, to = from) {
      writerRoot().focus();
      controls.writerFlowControl().place({
        anchor: { kind: "beat", rowId: "r1", offset: from },
        head: { kind: "beat", rowId: "r1", offset: to }
      });
      document.dispatchEvent(new window.Event("selectionchange"));
    },
    selection() {
      assert.equal(document.activeElement, writerRoot());
      const { anchor, head } = controls.writerFlowControl().selection();
      assert.deepEqual([anchor.rowId, head.rowId], ["r1", "r1"]);
      return [anchor.offset, head.offset];
    }
  };
}

function press(editor, key, ctrlKey = false) {
  return !editor.surface().dispatchEvent(new window.KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }));
}

function erase(editor, from, to, afterKeyDown = () => {}) {
  editor.select(from, to);
  const cell = editor.cell(), start = posToDom(cell, from), end = posToDom(cell, to);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  if (press(editor, "Delete")) return;
  afterKeyDown();
  const inputType = "deleteContentForward";
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
  if (!cell.dispatchEvent(event)) return;
  range.deleteContents();
  document.getSelection().collapse(range.startContainer, range.startOffset);
  cell.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType }));
}

function type(editor, data) {
  assert.equal(editor.surface().dispatchEvent(new window.InputEvent("beforeinput", {
    inputType: "insertText", data, bubbles: true, cancelable: true
  })), false);
}

async function expectText(editor, text) {
  await Promise.resolve();
  const { app, peer } = hook.read();
  assert.deepEqual(app.rows.map(row => row.audioText), [text]);
  assert.deepEqual(peer.rows.map(row => row.audioText), [text]);
  assert.equal(shown(editor.cell()), text);
}

for (const name of ["Writer", "Split"]) {
  for (const first of ["", "look"]) test(name + ": inherited Visual replacement edits the joined source against a concurrent Visual edit " + JSON.stringify(first), async t => {
    const warn = await enterJoined(t, "abcd", "ef", [first, "closeup"]);
    if (name === "Writer") {
      openEditor(t, name);
      writerControls().writerFlowControl().openVisual("r1");
    }
    const selector = name === "Writer" ? '.wr-flow-visual-text[data-id="r1"]'
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]';
    const visual = () => document.querySelector(selector);
    const prefix = first ? first + "<br>" : "", offset = first ? first.length + 1 : 0;
    const before = offset + 1, after = offset + 4;
    const assertVisual = async (value, from, to) => {
      await Promise.resolve();
      const { app, peer } = hook.read();
      assert.deepEqual(app, peer);
      assert.equal(app.rows[0].visualText, prefix + value);
      assert.equal(document.activeElement, visual());
      const { anchor, head } = readSelection(visual(), document.getSelection());
      assert.deepEqual([anchor, head], [from, to]);
    };
    visual().focus();
    const a = posToDom(visual(), after), b = posToDom(visual(), before);
    document.getSelection().setBaseAndExtent(a.node, a.offset, b.node, b.offset);
    const peer = hook.nativePeer;
    peer.hold();
    assert.equal(peer.type("r2", 7, "!", "visualText").kind, "written");
    type({ surface: visual }, "X");
    peer.deliver();
    await assertVisual("cXeup!", before + 1, before + 1);
    assert.equal(press({ surface: visual }, "z", true), true);
    await assertVisual("closeup!", after, before);
    assert.equal(press({ surface: visual }, "y", true), true);
    await assertVisual("cXeup!", before + 1, before + 1);
    assert.equal(warn.mock.callCount(), 0);
    assert.deepEqual(hook.leave(), { ok: true });
  });

  for (const offset of [3, 4]) test(name + ": typing inside a generated separator leaves no blocked preview at " + offset, async t => {
    const warn = await enterJoined(t, "ab", "cd", ["", ""], " / ");
    const editor = openEditor(t, name);
    editor.select(offset);
    type(editor, "X");
    await expectText(editor, "ab / cd");
    assert.deepEqual(editor.selection(), [offset, offset]);
    assert.equal(warn.mock.callCount(), 1);
    editor.select(5);
    type(editor, "Y");
    await delay(55);
    await expectText(editor, "ab / Ycd");
    assert.deepEqual(editor.selection(), [6, 6]);
    assert.equal(press(editor, "z", true), true);
    await expectText(editor, "ab / cd");
    assert.equal(warn.mock.callCount(), 1);
    assert.deepEqual(hook.leave(), { ok: true });
  });

  for (const [start, offset, expected] of [[1, 4, "aQb / cd"], [6, 3, "ab / cQd"]]) {
    test(name + ": buffered typing survives refusal inside the separator from " + start, async t => {
      const warn = await enterJoined(t, "ab", "cd", ["", ""], " / ");
      const editor = openEditor(t, name);
      editor.select(start);
      type(editor, "Q");
      editor.select(offset);
      type(editor, "X");
      await expectText(editor, expected);
      assert.deepEqual(editor.selection(), [offset, offset]);
      assert.equal(warn.mock.callCount(), 1);
      editor.select(0);
      type(editor, "Y");
      await delay(55);
      await expectText(editor, "Y" + expected);
      assert.equal(warn.mock.callCount(), 1);
      assert.deepEqual(hook.leave(), { ok: true });
    });
  }

  for (const onlySeparator of [true, false]) test(name + ": edits across the Visual separator and restores it on Undo " + onlySeparator, async t => {
    const warn = await enterJoined(t, "abcd", "ef", ["wide", "detail"]);
    let editor;
    if (name === "Writer") {
      openEditor(t, name);
      writerControls().writerFlowControl().openVisual("r1");
      editor = () => document.querySelector(".wr-flow-visual-text");
    } else editor = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    const from = onlySeparator ? 4 : 2, to = onlySeparator ? 5 : 7;
    const assertVisual = async (text, start, end) => {
      await Promise.resolve();
      const { app, peer } = hook.read();
      assert.deepEqual(app, peer);
      assert.equal(app.rows[0].visualText, text);
      assert.equal(app.rows[0].audioText, "abcd ef");
      assert.deepEqual(cellSelection(editor()), { from: start, to: end });
    };
    editor().focus();
    const a = posToDom(editor(), to), h = posToDom(editor(), from);
    document.getSelection().setBaseAndExtent(a.node, a.offset, h.node, h.offset);
    type({ surface: editor }, "X");
    const text = onlySeparator ? "wideXdetail" : "wiXtail";
    await assertVisual(text, from + 1, from + 1);
    assert.equal(press({ surface: editor }, "z", true), true);
    await assertVisual("wide<br>detail", from, to);
    const { anchor, head } = readSelection(editor(), document.getSelection());
    assert.deepEqual([anchor, head], [to, from]);
    assert.equal(press({ surface: editor }, "y", true), true);
    await assertVisual(text, from + 1, from + 1);
    assert.equal(warn.mock.callCount(), 0);
    assert.deepEqual(hook.leave(), { ok: true });
  });

  for (const glue of ["", " "]) for (const gesture of ["Delete", "type", "composition", "Cut", "Paste", "Replace", "Replace All"]) test(name + ": " + gesture + " crosses a join with glue " + JSON.stringify(glue) + " in one undo step", async t => {
    const warn = await enterJoined(t, "BCDab", "cdEF ab" + glue + "cd", ["", ""], glue);
    const editor = openEditor(t, name);
    const peer = hook.nativePeer;
    const find = gesture.startsWith("Replace"), removes = gesture === "Delete" || gesture === "Cut";
    const match = "ab" + glue + "cd", end = 3 + match.length;
    let base = "BCD" + match + "EF " + match, expected = "BCD" + (removes ? "" : "X") + "EF " + (gesture === "Replace All" ? "X" : match);
    if (find) {
      assert.equal(appActions.invoke("find", "menu").kind, "ran");
      const field = document.getElementById("find-input");
      field.value = match;
      field.dispatchEvent(new window.Event("input", { bubbles: true }));
      document.getElementById("replace-input").value = "X";
      assert.equal(peer.type("r2", 3, "!").kind, "written");
      base = "BCD" + match + "E!F " + match;
      expected = expected.replace("EF", "E!F");
      document.getElementById(gesture === "Replace All" ? "find-replace-all" : "find-replace").click();
      document.getElementById("find-close").click();
    } else if (gesture === "Delete") {
      erase(editor, 3, end);
    } else {
      editor.select(3, end);
      if (gesture === "composition") {
        const target = editor.surface();
        const compose = (phase, data) => target.dispatchEvent(new window.CompositionEvent("composition" + phase, {
          data, bubbles: true, cancelable: true
        }));
        assert.equal(compose("start", ""), true);
        assert.equal(peer.type("r2", 3, "!").kind, "written");
        base = "BCD" + match + "E!F " + match;
        expected = expected.replace("EF", "E!F");
        compose("update", "X");
        editor.cell().firstChild.replaceData(3, match.length, "X");
        target.dispatchEvent(new window.InputEvent("input", { inputType: "insertCompositionText", data: "X", isComposing: true, bubbles: true }));
        compose("end", "X");
      } else if (gesture === "Cut" || gesture === "Paste") {
        const data = new Map([["text/plain", "X"]]);
        const transfer = new window.Event(gesture.toLowerCase(), { bubbles: true, cancelable: true });
        Object.defineProperty(transfer, "clipboardData", { value: {
          types: ["text/plain"], setData: (kind, value) => data.set(kind, value), getData: kind => data.get(kind) ?? ""
        } });
        assert.equal(editor.surface().dispatchEvent(transfer), false);
        if (gesture === "Cut") assert.equal(data.get("text/plain"), match);
      } else type(editor, "X");
    }
    await expectText(editor, expected);
    if (find) document.activeElement?.blur();
    assert.equal(press(find ? { surface: () => document.body } : editor, "z", true), true);
    await expectText(editor, base);
    assert.deepEqual(editor.selection(), [3, end]);
    assert.equal(press(editor, "y", true), true);
    await expectText(editor, expected);
    assert.deepEqual(editor.selection(), removes ? [3, 3] : [4, 4]);
    assert.deepEqual(warn.mock.calls.map(call => call.arguments[1]), gesture === "Replace All" ? ["ok"] : []);
    assert.deepEqual(hook.leave(), { ok: true });
  });

  for (const from of [0, 4, 6]) for (const gesture of ["Delete", "Cut", "Replace", "Replace All"]) {
    test(name + ": " + gesture + " keeps the rest of the joined text at " + from, async t => {
      const warn = await enterJoined(t, "abc", "def", ["", ""], " / ");
      const editor = openEditor(t, name), to = from + (from === 4 ? 1 : 3);
      const original = "abc / def", selected = original.slice(from, to);
      const expected = original.slice(0, from) + original.slice(to);
      if (gesture.startsWith("Replace")) {
        assert.equal(appActions.invoke("find", "menu").kind, "ran");
        const field = document.getElementById("find-input");
        field.value = selected;
        field.dispatchEvent(new window.Event("input", { bubbles: true }));
        document.getElementById("replace-input").value = "";
        document.getElementById(gesture === "Replace All" ? "find-replace-all" : "find-replace").click();
        document.getElementById("find-close").click();
        document.activeElement?.blur();
      } else if (gesture === "Cut") {
        editor.select(from, to);
        const cut = new window.Event("cut", { bubbles: true, cancelable: true }), data = new Map();
        Object.defineProperty(cut, "clipboardData", { value: { setData: (kind, value) => data.set(kind, value) } });
        assert.equal(editor.surface().dispatchEvent(cut), false);
        assert.equal(data.get("text/plain"), selected);
      } else {
        erase(editor, from, to);
        await delay(55);
      }
      await expectText(editor, expected);
      assert.equal(press(gesture.startsWith("Replace") ? { surface: () => document.body } : editor, "z", true), true);
      await expectText(editor, "abc / def");
      assert.deepEqual(editor.selection(), [from, to]);
      assert.equal(press(editor, "y", true), true);
      await expectText(editor, expected);
      assert.deepEqual(editor.selection(), [from, from]);
      assert.deepEqual(warn.mock.calls.map(call => call.arguments[1]), gesture === "Replace All" ? ["ok"] : []);
    });
  }

  for (const from of [0, 4]) test(name + ": cutting a whole member leaves the Visual break at " + from, async t => {
    const warn = await enterJoined(t, "ab", "cd", ["abc", "def"]);
    if (name === "Writer") {
      openEditor(t, name);
      writerControls().writerFlowControl().openVisual("r1");
    }
    const surface = () => document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    surface().focus();
    setCellSelection(surface(), from, from + 3);
    const cut = new window.Event("cut", { bubbles: true, cancelable: true }), data = new Map();
    Object.defineProperty(cut, "clipboardData", { value: { setData: (kind, value) => data.set(kind, value) } });
    assert.equal(surface().dispatchEvent(cut), false);
    assert.equal(data.get("text/plain"), from ? "def" : "abc");
    for (const key of ["", "z", "y"]) {
      if (key) assert.equal(press({ surface }, key, true), true);
      await Promise.resolve();
      const { app, peer } = hook.read();
      assert.deepEqual(app, peer);
      assert.equal(app.rows[0].visualText, key === "z" ? "abc<br>def" : from ? "abc<br>" : "<br>def");
      assert.deepEqual(cellSelection(surface()), { from, to: key === "z" ? from + 3 : from });
    }
    assert.equal(warn.mock.callCount(), 0);
  });

  test(name + ": a current deletion inside a joined member remains undoable", async t => {
    const first = "abcd", second = "ef";
    const warn = await enterJoined(t, first, second);
    const editor = openEditor(t, name);
    const start = first.length + 1, deleted = first + " " + second.slice(1);

    erase(editor, start, start + 1);
    await delay(55);
    await expectText(editor, deleted);
    assert.equal(press(editor, "z", true), true);
    await expectText(editor, first + " " + second);
    assert.equal(press(editor, "y", true), true);
    await expectText(editor, deleted);
    assert.equal(warn.mock.callCount(), 0);
    assert.deepEqual(hook.leave(), { ok: true });
  });

  for (const buffered of [false, true]) {
    test(name + ": a stale deletion inside a joined member keeps the editor usable " + (buffered ? "with buffered typing" : "after a peer prefix"), async t => {
      const first = "abcd", second = "ef";
      const warn = await enterJoined(t, first, second);
      const editor = openEditor(t, name);
      const peer = hook.nativePeer;
      if (buffered) {
        editor.select(1);
        type(editor, "X");
      }
      peer.hold();
      const peerEdit = buffered ? peer.unjoin("r2") : peer.type("r1", 0, "P");
      assert.equal(peerEdit.kind, "written");
      erase(editor, buffered ? 6 : 1, buffered ? 7 : 2, () => peer.deliver());

      const base = buffered ? [first, second] : ["P" + first + " " + second];
      const expected = buffered ? [first[0] + "X" + first.slice(1), second] : base;
      const expectRows = async rows => {
        await Promise.resolve();
        for (const copy of [hook.read().app, hook.read().peer]) assert.deepEqual(copy.rows.map(row => row.audioText), rows);
        assert.equal(shown(editor.cell()), rows[0]);
      };
      await expectRows(expected);
      assert.equal(press(editor, "z", true), true);
      await expectRows(base);
      assert.equal(press(editor, "y", true), true);
      await expectRows(expected);
      assert.deepEqual(warn.mock.calls.map(call => call.arguments), [["This is not available in a shared session yet.", "warn"]]);

      editor.select(1);
      type(editor, "!");
      const entered = [expected[0][0] + "!" + expected[0].slice(1), ...expected.slice(1)];
      await delay(55);
      await expectRows(entered);
      assert.deepEqual(hook.leave(), { ok: true });
      assert.deepEqual(hook.read().app.rows.map(row => row.audioText), entered);
    });
  }

  for (const [description, first, second, from, to] of [
    ["Delete across a join", "abcd", "ef", 2, 6],
    ["Delete synthetic join space", "a ", " b", 2, 3]
  ]) {
    test(name + ": " + description + " leaves both copies and the editor usable", async t => {
      const warn = await enterJoined(t, first, second);
      const editor = openEditor(t, name);
      const joined = first + " " + second;
      const edited = joined.slice(0, from) + joined.slice(to);
      const entered = joined.slice(0, from) + "!" + joined.slice(from);

      erase(editor, from, to);
      await expectText(editor, edited);
      assert.deepEqual(editor.selection(), [from, from]);
      for (const key of ["z", "y", "z"]) {
        assert.equal(press(editor, key, true), true);
        await expectText(editor, key === "y" ? edited : joined);
        assert.deepEqual(editor.selection(), key === "y" ? [from, from] : [from, to]);
      }
      assert.equal(warn.mock.callCount(), 0);

      editor.select(from);
      type(editor, "!");
      await delay(55);
      await expectText(editor, entered);
      assert.deepEqual(editor.selection(), [from + 1, from + 1]);
      assert.equal(press(editor, "z", true), true);
      await expectText(editor, joined);
      assert.deepEqual(editor.selection(), [from, from]);
      assert.equal(press(editor, "y", true), true);
      await expectText(editor, entered);
      assert.deepEqual(editor.selection(), [from + 1, from + 1]);
      assert.deepEqual(hook.leave(), { ok: true });
      assert.deepEqual(hook.read().app.rows.map(row => row.audioText), [entered]);
    });
  }

  for (const peerFirst of [false, true]) {
    test(name + ": a joined deletion preserves peer typing delivered " + (peerFirst ? "before" : "after") + " beforeinput", async t => {
      const first = "abcd", second = "ef", added = "P";
      const warn = await enterJoined(t, first, second);
      const editor = openEditor(t, name);
      const peer = hook.nativePeer;
      peer.hold();
      const deliver = () => {
        assert.equal(peer.type("r2", 1, added).kind, "written");
        peer.deliver();
      };

      erase(editor, 2, first.length + 2, peerFirst ? deliver : undefined);
      if (!peerFirst) deliver();
      const before = first + " " + second.slice(0, 1) + added + second.slice(1);
      const after = "abPf";
      const text = peerFirst ? before : after;
      await expectText(editor, text);
      assert.equal(warn.mock.callCount(), peerFirst ? 1 : 0);
      if (!peerFirst) {
        assert.equal(press(editor, "z", true), true);
        await expectText(editor, before);
        assert.equal(press(editor, "y", true), true);
        await expectText(editor, after);
      }
      assert.deepEqual(hook.leave(), { ok: true });
      assert.deepEqual(hook.read().app.rows.map(row => row.audioText), [text]);
    });

    test(name + ": a joined deletion preserves a peer unjoin delivered " + (peerFirst ? "before" : "after") + " the edit", async t => {
      const first = "abcd", second = "ef", from = 2, to = 6;
      const warn = await enterJoined(t, first, second);
      const editor = openEditor(t, name);
      const peer = hook.nativePeer;
      const unjoin = () => assert.equal(peer.unjoin("r2").kind, "written");

      if (!peerFirst) peer.hold();
      erase(editor, from, to, peerFirst ? unjoin : undefined);
      if (!peerFirst) { unjoin(); peer.deliver(); }
      await Promise.resolve();
      for (const copy of [hook.read().app, hook.read().peer]) assert.deepEqual(copy.rows.map(row => row.audioText), peerFirst ? [first, second] : ["ab", "f"]);
      assert.equal(press(editor, "z", true), true);
      await Promise.resolve();
      for (const copy of [hook.read().app, hook.read().peer]) assert.deepEqual(copy.rows.map(row => row.audioText), [first, second]);
      assert.equal(shown(editor.cell()), first);
      assert.equal(warn.mock.callCount(), peerFirst ? 1 : 0);
      editor.select(from);
      type(editor, "!");
      const entered = first.slice(0, from) + "!" + first.slice(from);
      await delay(55);
      for (const copy of [hook.read().app, hook.read().peer]) assert.deepEqual(copy.rows.map(row => row.audioText), [entered, second]);
      assert.deepEqual(hook.leave(), { ok: true });
      assert.deepEqual(hook.read().app.rows.map(row => row.audioText), [entered, second]);
    });
  }
}
