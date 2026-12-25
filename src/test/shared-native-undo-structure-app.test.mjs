import assert from "node:assert/strict";
import { test } from "node:test";
import { flushed, press, root, hook, markdownEnter, enter, writer, rejoinedWriter, pastePlain, beat, app, typeKeys, PENDING, peer, cell, joined, visualClipboard, views, deleteIn, search, UNAVAILABLE, STALE, twoBeats, rowOrder, keepAdjacentAfterPeerMove, fourBeats, threeBeats } from "./_shared-native-undo.mjs";
import { menuItem } from "./_row-menu.mjs";
import { adoptReplacement, liveSession, onSessionChange } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { domToPos, posToDom } from "../features/common/cell-dom.ts";
import { NativeScriptReader } from "../adapters/collab/native/reader.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { beforeInput, cleanSession, compose } from "./_native-input.mjs";
import { documentReader } from "../bootstrap/wiring/ports/document.ts";

const renderNotice = notices.show;

for (const [name, kind] of Object.entries(views)) {

  test(name + ": spelling correction keeps the comment on the corrected word through sync, Undo and Redo", async t => {
    const marked = 'Say <span class="cmt-anchor" data-cmt="c1">teh</span> now';
    adoptReplacement(migrateRows({
      schema: 2, title: "Spelling", rows: [{ id: "r1", audioText: marked }],
      comments: [{ id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", body: "Check", quotedText: "teh",
        author: "Ann", createdAt: "2026-11-13T10:00:00.000Z", resolved: false, replies: [] }]
    }));
    assert.deepEqual(await hook.enter(), { ok: true });
    t.after(cleanSession);
    const view = kind.open(t);
    kind.caret(view, "r1", 7);
    const host = kind.host("r1"), start = posToDom(host, 4), end = posToDom(host, 7), range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    const event = new window.InputEvent("beforeinput", {
      bubbles: true, cancelable: true, inputType: "insertReplacementText", data: "the"
    });
    Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
    assert.equal(kind.surface().dispatchEvent(event), false);
    await flushed();
    const corrected = marked.replace("teh", "the");
    assert.deepEqual([app(), peer()], [corrected, corrected]);
    assert.equal(press(kind.surface(), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [marked, marked]);
    assert.equal(press(kind.surface(), "y"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [corrected, corrected]);
    assert.equal(hook.read().peer.comments[0].anchorId, "c1");
    kind.caret(view, "r1", 4, 7);
    assert.equal(beforeInput(kind.surface(), "insertReplacementText", "this"), true);
    typeKeys(kind.surface(), "!");
    await flushed();
    const followed = marked.replace("teh", "this").replace(" now", "! now");
    assert.deepEqual([app(), peer()], [followed, followed]);
    kind.caret(view, "r1", 4, 8);
    typeKeys(kind.surface(), "x");
    await flushed();
    const replaced = marked.replace("teh", "x").replace(" now", "! now");
    assert.deepEqual([app(), peer()], [replaced, replaced]);
  });

  for (const payload of ["data", "dataTransfer"]) test(name + ": a spelling replacement via " + payload + " keeps typing marks, syncs and undoes", { timeout: 10000 }, async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 2);
    assert.equal(press(kind.surface(), "b"), true);
    typeKeys(kind.surface(), "xy");
    await flushed();
    assert.deepEqual([app(), peer()], ["He<strong>xy</strong>llo", "He<strong>xy</strong>llo"]);
    kind.caret(view, "r1", 2, 4);
    const event = new window.InputEvent("beforeinput", {
      bubbles: true, cancelable: true, inputType: "insertReplacementText", data: payload === "data" ? "z" : null
    });
    if (payload === "dataTransfer") Object.defineProperty(event, "dataTransfer", {
      value: { getData: type => type === "text/plain" ? "z" : "" }
    });
    assert.equal(kind.surface().dispatchEvent(event), false);
    await flushed();
    assert.deepEqual([app(), peer()], ["He<strong>z</strong>llo", "He<strong>z</strong>llo"]);
    assert.equal(press(kind.surface(), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["He<strong>xy</strong>llo", "He<strong>xy</strong>llo"]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  for (const multiline of [false, true]) test(name + ": paste keeps usable letters around controls, multiline=" + multiline, async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 1, 4);
    const text = multiline ? "ab\u200b\r\nc\u0001" : "ab\u200bc\u0001";
    const expected = multiline ? name === "Writer" ? ["Hab", "co"] : ["Hab<br>co"] : ["Habco"];
    assert.equal(pastePlain(kind.surface(), text), true);
    await flushed();
    const { app: pasted, peer: received } = hook.read();
    assert.deepEqual(pasted.rows.map(row => row.audioText), expected);
    assert.deepEqual(pasted, received);
    const at = multiline ? name === "Writer" ? 1 : 5 : 4;
    assert.deepEqual(kind.at(view), [pasted.rows.at(-1).id, at, at]);
    assert.equal(press(kind.surface(pasted.rows.at(-1).id), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["Hello", "Hello"]);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(kind.surface(), "y"), true);
    await flushed();
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), expected);
    assert.deepEqual(hook.read().app, hook.read().peer);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  test(name + ": control-only paste and typing leave the selection intact", async t => {
    adoptReplacement(migrateRows({ title: "Inline", rows: [{ id: "r1", audioText: "Hello" }] }));
    const standalone = kind.open(t);
    kind.caret(standalone, "r1", 1, 4);
    assert.equal(pastePlain(kind.surface(), "\u0001"), true);
    assert.equal(app(), "Hello");
    assert.deepEqual(kind.at(standalone), ["r1", 1, 4]);
    writerControls().closeWriter();
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 1, 4);
    const before = hook.read();
    assert.equal(pastePlain(kind.surface(), "\u0001"), true);
    assert.equal(beforeInput(kind.surface(), "insertText", "\u0001"), true);
    await flushed();
    assert.deepEqual(hook.read(), before);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE, UNAVAILABLE]);
  });

  test(name + ": cut and multiline paste sync with the peer and undo restores the selection", async t => {
    const show = await enter(t), view = kind.open(t);
    const before = hook.read(), clipboardWrites = t.mock.fn();
    kind.caret(view, "r1", 1, 4);
    const cut = new window.Event("cut", { bubbles: true, cancelable: true });
    Object.defineProperty(cut, "clipboardData", { value: { setData: clipboardWrites } });
    assert.equal(kind.surface().dispatchEvent(cut), false);
    const copied = Object.fromEntries(clipboardWrites.mock.calls.map(call => call.arguments));
    assert.equal(copied["text/plain"], "ell");
    if (name === "Writer") {
      const wire = JSON.parse(copied["application/x-splitpage-flow"]);
      assert.deepEqual([wire.text, wire.wholeIds, wire.headers], ["ell", [], []]);
      assert.match(copied["text/html"], /data-splitpage-flow/);
    } else assert.equal(copied["text/html"], "ell");
    await flushed();
    assert.deepEqual([app(), peer()], ["Ho", "Ho"]);
    assert.equal(pastePlain(kind.surface(), "one\r\ntwo"), true);
    await flushed();
    const paragraphs = name === "Writer" ? ["Hone", "twoo"] : ["Hone<br>twoo"];
    for (const copy of [hook.read().app, hook.read().peer]) assert.deepEqual(copy.rows.map(row => row.audioText), paragraphs);
    assert.equal(press(kind.surface(), "z"), true);
    assert.equal(app(), "Ho");
    assert.equal(press(kind.surface(), "z"), true);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    kind.caret(view, "r1", 2);
    assert.equal(press(kind.surface(), "b"), true);
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
    await flushed();
    assert.deepEqual([app(), peer()], [before.app.rows[0].audioText, before.peer.rows[0].audioText]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  test(name + ": paste and Shift+Enter match standalone markup across inline formatting", async t => {
    const rows = [{ id: "r1", audioText: "<strong>Hel</strong>lo" }];
    for (const action of ["paste", "line"]) {
      const apply = async native => {
        if (native) await enter(t, rows);
        else adoptReplacement(migrateRows({ title: "Inline", rows: structuredClone(rows) }));
        const view = kind.open(t);
        kind.caret(view, "r1", 1, 4);
        assert.equal(action === "paste" ? pastePlain(kind.surface(), "X") :
          press(kind.surface(), "Enter", { ctrlKey: false, shiftKey: true }), true);
        const result = { html: app(), selection: kind.at(view) };
        writerControls().closeWriter();
        if (native) assert.deepEqual(hook.leave(), { ok: true });
        return result;
      };
      const standalone = await apply(false);
      const inserted = action === "paste" ? "X" : "<br>";
      assert.equal(standalone.html, name === "Writer" ? "<strong>H</strong>" + inserted + "o" : "<strong>H" + inserted + "</strong>o");
      assert.deepEqual(await apply(true), standalone);
    }
  });

  test(name + ": Find follows the selected match after typing a prefix", async t => {
    await enter(t, [{ id: "r1", audioText: "cup cup cup" }]);
    const view = kind.open(t);
    search(t, "cup", "mug");
    document.getElementById("find-next").click();
    const count = () => document.getElementById("find-count").textContent;
    assert.equal(count(), "2 of 3");
    kind.surface().focus();
    kind.caret(view, "r1", 0);
    assert.equal(beforeInput(kind.surface(), "insertText", "cup "), true);
    for (let tries = 0; tries < 30 && count() !== "3 of 4"; tries++) await flushed();
    assert.equal(count(), "3 of 4");
    document.getElementById("find-replace").click();
    assert.equal(app(), "cup cup mug cup");
    await flushed();
    assert.equal(peer(), app());
  });

  test(name + ": Replace and Replace all undo independently and keep a concurrent peer prefix", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "a cup of tea" }, { id: "r2", audioText: "one cup" }]);
    show.mock.mockImplementation(renderNotice);
    const toasts = () => [...document.querySelectorAll("#toast-host .toast:not(.is-leaving)")];
    for (const toast of toasts()) if (toast.textContent === "Replaced 1 match") toast.dismiss();
    kind.open(t);
    const field = search(t, "cup", "mug");
    const read = () => hook.read().app.rows.map(row => row.audioText);
    const expectText = async expected => {
      await Promise.resolve();
      assert.deepEqual(read(), expected);
      assert.deepEqual(hook.read().app, hook.read().peer);
    };
    document.getElementById("find-replace").click();
    await expectText(["a mug of tea", "one cup"]);
    hook.nativePeer.hold();
    document.getElementById("find-replace-all").click();
    assert.equal(hook.nativePeer.type("r2", 0, "X").kind, "written");
    hook.nativePeer.deliver();
    await expectText(["a mug of tea", "Xone mug"]);
    assert.deepEqual(toasts().filter(toast => toast.textContent === "Replaced 1 match").map(toast => toast.textContent), ["Replaced 1 match"]);
    field.blur();
    assert.equal(press(document.body, "z"), true);
    await expectText(["a mug of tea", "Xone cup"]);
    assert.equal(press(document.body, "z"), true);
    await expectText(["a cup of tea", "Xone cup"]);
    writerControls().closeWriter();
    assert.deepEqual(hook.leave(), { ok: true });
    assert.deepEqual(read(), ["a cup of tea", "Xone cup"]);
  });

  test(name + ": Replace all retains an intact captured pair after a peer shifts adjacent matches", async t => {
    adoptReplacement(migrateRows({ title: "Find", rows: [{ id: "r1", audioText: "aaa" }] }));
    kind.open(t);
    search(t, "aa", "X");
    document.getElementById("find-replace-all").click();
    assert.equal(app(), "Xa");
    document.getElementById("find-close").click();
    writerControls().closeWriter();
    await enter(t, [{ id: "r1", audioText: "aaaa" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 0);
    const field = search(t, "aa", "X");
    assert.equal(hook.nativePeer.delete("r1", 0, 1).kind, "written");
    document.getElementById("find-replace-all").click();
    assert.equal(app(), "aX");
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.equal(app(), "aaa");
    assert.deepEqual(kind.at(view), ["r1", 1, 3]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), "aX");
    await Promise.resolve();
    assert.deepEqual(hook.read().app, hook.read().peer);
  });

  for (const all of [false, true]) test(name + ": Find " + (all ? "Replace all skips" : "Replace refuses") + " identical peer replacement text", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "abc abc" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 0);
    const field = search(t, "abc", "X");
    const peer = hook.nativePeer;
    peer.hold();
    assert.equal(peer.type("r1", 1, "abc").kind, "written");
    assert.equal(peer.delete("r1", 4, 6).kind, "written");
    assert.equal(peer.delete("r1", 0, 1).kind, "written");
    peer.deliver();
    assert.equal(hook.read().peer.rows[0].audioText, "abc abc");
    document.getElementById(all ? "find-replace-all" : "find-replace").click();
    await Promise.resolve();
    assert.equal(app(), all ? "abc X" : "abc abc");
    assert.deepEqual(hook.read().app, hook.read().peer);
    if (!all) {
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [["This line changed. Try replacing again.", "warn"]]);
      return;
    }
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.equal(app(), "abc abc");
    assert.deepEqual(kind.at(view), ["r1", 4, 7]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), "abc X");
  });

  test(name + ": Find Replace and Replace all preserve rendered formatting", async t => {
    for (const native of [false, true]) for (const all of [false, true]) {
      const rows = [{ id: "r1", audioText: "<em>cupcup</em>" }];
      if (native) await enter(t, rows);
      else adoptReplacement(migrateRows({ title: "Find", rows }));
      kind.open(t);
      search(t, "cup", "mug");
      document.getElementById(all ? "find-replace-all" : "find-replace").click();
      const expected = all ? "mugmug" : "mugcup";
      assert.equal(app(), "<em>" + expected + "</em>");
      assert.equal(kind.host("r1").querySelector("em")?.textContent, expected);
      document.getElementById("find-close").click();
      writerControls().closeWriter();
      if (native) assert.deepEqual(hook.leave(), { ok: true });
    }
  });

  test(name + ": Replace all preserves rendered marks after a peer types inside a captured match", async t => {
    await enter(t, [{ id: "r1", audioText: "<strong>cu</strong>p<em>cup</em> c<strong>up</strong>" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 0);
    const field = search(t, "cup", "mug");
    assert.equal(hook.nativePeer.type("r1", 2, "X").kind, "written");
    document.getElementById("find-replace-all").click();
    const host = kind.host("r1");
    assert.equal(host.textContent, "cuXpmug mug");
    assert.equal(host.querySelector("strong")?.textContent, "cu");
    assert.equal(host.querySelector("em")?.textContent, "mug");
    assert.equal(host.querySelectorAll("strong").length, 1);
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.equal(kind.host("r1").textContent, "cuXpcup cup");
    assert.equal(kind.host("r1").querySelector("em")?.textContent, "cup");
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(kind.host("r1").textContent, "cuXpmug mug");
    assert.equal(kind.host("r1").querySelector("em")?.textContent, "mug");
    await Promise.resolve();
    assert.deepEqual(hook.read().app, hook.read().peer);
  });

  test(name + ": Find replaces the displayed match after a peer inserts before it", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "one <strong>cup</strong> and cup" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 0);
    const field = search(t, "cup", "mug");
    assert.equal(hook.nativePeer.type("r1", 0, "cup ").kind, "written");
    document.getElementById("find-replace").click();
    assert.equal(app(), "cup one <strong>mug</strong> and cup");
    assert.equal(document.activeElement, field);
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.equal(app(), "cup one <strong>cup</strong> and cup");
    assert.deepEqual(kind.at(view), ["r1", 8, 11]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), "cup one <strong>mug</strong> and cup");
    assert.deepEqual(kind.at(view), ["r1", 11, 11]);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Find refuses a changed single match instead of replacing the next one", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "cup and cup" }]);
    kind.open(t);
    search(t, "cup", "mug");
    assert.equal(hook.nativePeer.delete("r1", 0, 1).kind, "written");
    document.getElementById("find-replace").click();
    await Promise.resolve();
    assert.equal(app(), "up and cup");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [["This line changed. Try replacing again.", "warn"]]);
    assert.equal(document.getElementById("find-count").textContent, "1 of 1");
    document.getElementById("find-replace").click();
    assert.equal(app(), "up and mug");
  });

  test(name + ": Find replaces Visual matches and replays the Visual selection", async t => {
    await enter(t, [{ id: "r1", audioText: "Narration", visualText: "cup and cup" }]);
    kind.open(t);
    const field = search(t, "cup", "mug");
    if (name === "Writer" && document.getElementById("find-visuals").getAttribute("aria-pressed") === "false") {
      document.getElementById("find-visuals").click();
    }
    assert.equal(document.getElementById("find-count").textContent, "1 of 2");
    const visual = () => hook.read().app.rows[0].visualText;
    document.getElementById("find-replace").click();
    assert.equal(visual(), "mug and cup");
    document.getElementById("find-replace-all").click();
    assert.equal(visual(), "mug and mug");
    if (name === "Writer") assert.equal(document.querySelector(".wr-flow-visual-text").textContent, "mug and mug");
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.equal(visual(), "mug and cup");
    assert.deepEqual(cellSelection(document.activeElement), { from: 8, to: 11 });
    assert.equal(press(document.activeElement, "z"), true);
    assert.equal(visual(), "cup and cup");
    assert.deepEqual(cellSelection(document.activeElement), { from: 0, to: 3 });
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(visual(), "mug and cup");
    assert.deepEqual(cellSelection(document.activeElement), { from: 3, to: 3 });
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(visual(), "mug and mug");
    assert.deepEqual(cellSelection(document.activeElement), { from: 11, to: 11 });
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
  });

  for (const action of ["Find", "paste", "composition"]) test(name + ": " + action + " inside an upgraded separator", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "ab" }, { id: "r2", audioText: "cd" }],
      native => assert.equal(native.commands.joinRow("r2", "r1", " / ").kind, "written"), undefined, true);
    const view = kind.open(t);
    kind.caret(view, "r1", 3, 4);
    if (action === "Find") {
      const field = search(t, "/", "X");
      assert.equal(document.getElementById("find-count").textContent, "1 of 1");
      document.getElementById("find-replace-all").click();
      field.blur();
    } else if (action === "composition") {
      compose(kind.surface(), "start", "");
      kind.host("r1").textContent = "ab X cd";
      compose(kind.surface(), "update", "X");
      compose(kind.surface(), "end", "X");
    } else {
      const data = { "text/plain": "X", "text/html": "<strong>X</strong>" };
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { types: Object.keys(data), getData: key => data[key] ?? "" } });
      assert.equal(kind.surface().dispatchEvent(event), false);
    }
    const next = action === "paste" ? "ab <strong>X</strong> cd" : "ab X cd";
    await flushed();
    assert.deepEqual([app(), peer()], [next, next]);
    assert.equal(press(document.activeElement, "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["ab / cd", "ab / cd"]);
    if (action !== "Find") assert.deepEqual(kind.at(view), ["r1", 3, 4]);
    assert.equal(press(document.activeElement, "y"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [next, next]);
    if (action !== "Find") assert.deepEqual(kind.at(view), ["r1", 4, 4]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), action === "Find" ? [["Replaced 1 match", "ok"]] : []);
  });

  for (const outcome of ["commit", "cancel", "conflict"]) {
    test(name + ": composition across a rejoin with peer typing, " + outcome, async t => {
      const { view, id, rows, visuals, show } = await rejoinedWriter(t);
      if (name === "Split") writerControls().closeWriter();
      show.mock.resetCalls();
      const surface = kind.surface(id);
      if (name === "Split") kind.caret(view, id, 1, 9);
      else view.caret(id, 9, 1);
      assert.equal(compose(surface, "start", ""), false);
      const conflict = outcome === "conflict";
      assert.equal(hook.nativePeer.type(id, conflict ? 2 : 0, "P").kind, "written");
      kind.host(id).textContent = "a字reef";
      compose(surface, "update", "字");
      if (outcome === "cancel") kind.host(id).textContent = "abc / dhereef";
      compose(surface, "end", outcome === "cancel" ? "" : "字");
      async function check(audio) {
        await flushed();
        assert.deepEqual(rows(), [[audio, visuals]]);
        assert.deepEqual(hook.read().peer, hook.read().app);
        assert.equal(kind.host(id).textContent, audio);
      }
      await check(conflict ? "abPc / dhereef" : outcome === "cancel" ? "Pabc / dhereef" : "Pa字reef");
      assert.equal(show.mock.callCount(), conflict ? 1 : 0);
      assert.equal(press(kind.surface(id), "z"), true);
      if (outcome !== "commit") {
        await check(conflict ? "abPc / d ef" : "Pabc / d ef");
        return;
      }
      await check("Pabc / dhereef");
      assert.deepEqual(kind.at(view, id), name === "Split" ? [id, 2, 10] : [id, 10, 2]);
      assert.equal(press(kind.surface(id), "y"), true);
      await check("Pa字reef");
      assert.deepEqual(kind.at(view, id), [id, 3, 3]);
    });
  }

  test(name + ": Replace all follows the joined narration members around synthetic glue", async t => {
    await enter(t, [{ id: "r1", audioText: "cup" }, { id: "r2", audioText: "cup cup" }], joined);
    kind.open(t);
    const field = search(t, "cup", "mug");
    assert.equal(document.getElementById("find-count").textContent, "1 of 3");
    document.getElementById("find-replace-all").click();
    assert.equal(app(), "mug mug mug");
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.equal(app(), "cup cup cup");
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), "mug mug mug");
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
  });

  test(name + ": a plain format command flushes typing and replays the selection", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "Hello" }, { id: "r2", audioText: "World" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 2);
    typeKeys(kind.surface(), "x");
    kind.caret(view, "r1", 1, 4);
    assert.equal(hook.nativePeer.type("r2", 0, "Y").kind, "written");
    assert.equal(press(kind.surface(), "b"), true);
    assert.equal(app(), "H<strong>exl</strong>lo");
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(document.activeElement, "z"), true);
    assert.equal(app(), "Hexllo");
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), "H<strong>exl</strong>lo");
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    compose(kind.surface(), "start", "");
    assert.equal(press(kind.surface(), "i"), true);
    assert.equal(app(), "H<strong>exl</strong>lo");
    compose(kind.surface(), "end", "");
    await Promise.resolve();
    assert.equal(hook.read().app.rows[1].audioText, "YWorld");
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
  });

  for (const visual of name === "Split" ? [false, true] : [true]) {
    test(name + ": copy across a join in " + (visual ? "Visual" : "Audio") + " keeps rich text and the separator", async t => {
      const show = await enter(t, [
        { id: "r1", audioText: "See <strong>Red</strong>", visualText: "See <strong>Red</strong>" },
        { id: "r2", audioText: "Fox now", visualText: "Fox now" }
      ], joined);
      const view = kind.open(t);
      if (name === "Writer") view.flow.openVisual("r1");
      const target = visual ? document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
        : '#rows .cell-editable[data-id="r1"][data-field="visualText"]') : kind.surface();
      target.focus();
      setCellSelection(target, 4, 11);
      const before = hook.read();
      const data = new Map();
      const event = new window.Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { setData: (type, value) => data.set(type, value) } });
      assert.equal(target.dispatchEvent(event), false);
      assert.equal(data.get("text/plain"), visual ? "Red\nFox" : "Red Fox");
      assert.equal(data.get("text/html"), visual ? "<strong>Red</strong><br>Fox" : "<strong>Red</strong> Fox");
      assert.deepEqual(cellSelection(target), { from: 4, to: 11 });
      assert.deepEqual(hook.read(), before);
      assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
    });
  }

  test(name + ": a formatted cut across a Visual join pastes in the other view and replays both edits", async t => {
    const show = await enter(t, [
      { id: "r1", audioText: "One", visualText: "A<strong>bc</strong>" },
      { id: "r2", audioText: "Two", visualText: "<em>de</em>F" },
      { id: "r3", audioText: "Three", visualText: "Look" }
    ], joined, undefined, true);
    const { clipboard, transfer } = visualClipboard();
    function selectVisual(inWriter, id, from, to) {
      if (inWriter) writer(t).flow.openVisual(id);
      const field = document.querySelector(inWriter ? ".wr-flow-visual-text" :
        '#rows .cell-editable[data-id="' + id + '"][data-field="visualText"]');
      field.focus();
      setCellSelection(field, from, to);
      return field;
    }
    async function check(source, destination) {
      await flushed();
      assert.deepEqual(hook.read().app.rows.map(row => [row.audioText, row.visualText]),
        [["One Two", source], ["Three", destination]]);
      assert.deepEqual(hook.read().app, hook.read().peer);
      assert.equal(show.mock.callCount(), 0);
    }
    const piece = "<strong>bc</strong><br><em>de</em>";
    const original = "A" + piece + "F", pasted = "L" + piece + "k";
    await check(original, "Look");
    transfer(selectVisual(name === "Writer", "r1", 1, 6), "cut");
    assert.deepEqual(Object.fromEntries(clipboard), { "text/plain": "bc\nde", "text/html": piece });
    await check("AF", "Look");
    if (name === "Writer") writerControls().closeWriter();
    transfer(selectVisual(name === "Split", "r3", 1, 3), "paste");
    await check("AF", pasted);
    assert.deepEqual(cellSelection(document.activeElement), { from: 6, to: 6 });
    for (const [key, source, destination, from, to] of [
      ["z", "AF", "Look", 1, 3], ["z", original, "Look", 1, 6],
      ["y", "AF", "Look", 1, 1], ["y", "AF", pasted, 6, 6]
    ]) {
      assert.equal(press(document.activeElement, key), true);
      await check(source, destination);
      assert.deepEqual(cellSelection(document.activeElement), { from, to });
    }
  });

  test(name + ": a formatted Visual selection survives cut, paste over another selection, and undo on both peers", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "Hello", visualText: "A<strong>bc</strong>D" }]);
    const view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const field = () => document.querySelector(name === "Writer" ? ".wr-flow-visual-text" :
      '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    const { clipboard, transfer } = visualClipboard();
    const agreed = async html => {
      await Promise.resolve();
      assert.equal(hook.read().app.rows[0].visualText, html);
      assert.equal(hook.read().peer.rows[0].visualText, html);
    };
    field().focus();
    setCellSelection(field(), 1, 3);
    transfer(field(), "cut");
    assert.deepEqual(Object.fromEntries(clipboard), { "text/html": "<strong>bc</strong>", "text/plain": "bc" });
    await agreed("AD");
    setCellSelection(field(), 1, 2);
    transfer(field(), "paste");
    await agreed("A<strong>bc</strong>");
    assert.deepEqual(cellSelection(field()), { from: 3, to: 3 });
    assert.equal(press(field(), "z"), true);
    await agreed("AD");
    assert.deepEqual(cellSelection(field()), { from: 1, to: 2 });
    assert.equal(press(field(), "z"), true);
    await agreed("A<strong>bc</strong>D");
    assert.deepEqual(cellSelection(field()), { from: 1, to: 3 });
    assert.equal(show.mock.callCount(), 0);
  });

  for (const [fieldName, fieldKey, from] of [["narration", "audioText", 6], ["visual", "visualText", 5]]) {
    if (name === "Writer" && fieldName === "narration") continue;
    test(name + ": a failed clipboard write preserves the selected formatted " + fieldName, async t => {
      const source = { id: "r1", audioText: "Hello <strong>bold</strong> world", visualText: "Look <strong>bold</strong> here" };
      await enter(t, [source]);
      const view = kind.open(t);
      if (name === "Writer") view.flow.openVisual("r1");
      const field = name === "Writer" ? document.querySelector('.wr-flow-visual-text[data-id="r1"]')
        : document.querySelector('#rows .cell-editable[data-id="r1"][data-field="' + fieldKey + '"]');
      field.focus();
      setCellSelection(field, from, from + 4);
      const event = new window.Event("cut", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { setData: () => { throw new Error("clipboard write failed"); } } });
      const reportError = error => { error.preventDefault(); };
      window.addEventListener("error", reportError);
      try { field.dispatchEvent(event); } finally { window.removeEventListener("error", reportError); }
      assert.equal(hook.read().app.rows[0][fieldKey], source[fieldKey]);
      assert.equal(hook.read().peer.rows[0][fieldKey], source[fieldKey]);
      assert.deepEqual(cellSelection(field), { from, to: from + 4 });
    });
  }

  test(name + ": Visual typing and composition replay their selections without undoing peer narration", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "Hello", visualText: "Look" }]);
    const view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = () => name === "Writer" ? document.querySelector(".wr-flow-visual-text")
      : document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    const text = () => hook.read().app.rows[0].visualText;
    visual().focus();
    setCellSelection(visual(), 2);
    typeKeys(visual(), "x");
    assert.equal(text(), "Loxok");
    assert.deepEqual(cellSelection(visual()), { from: 3, to: 3 });
    setCellSelection(visual(), 1, 4);
    assert.equal(compose(visual(), "start", ""), false);
    assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
    compose(visual(), "end", "字");
    assert.equal(text(), "L字k");
    assert.deepEqual(cellSelection(visual()), { from: 2, to: 2 });
    assert.equal(press(visual(), "z"), true);
    assert.equal(text(), "Loxok");
    assert.deepEqual(cellSelection(visual()), { from: 1, to: 4 });
    assert.equal(press(visual(), "y"), true);
    assert.equal(text(), "L字k");
    assert.deepEqual(cellSelection(visual()), { from: 2, to: 2 });
    assert.equal(app(), "YHello");
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": repeated Visual Backspace shares one undo step and replays the caret", async t => {
    const show = await enter(t), view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = () => document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    const text = () => hook.read().app.rows[0].visualText;
    visual().focus();
    setCellSelection(visual(), 3);
    for (const from of [2, 1]) assert.equal(deleteIn(visual(), visual(), from, from + 1), true);
    assert.equal(text(), "Lk");
    assert.equal(press(visual(), "z"), true);
    assert.equal(text(), "Look");
    assert.deepEqual(cellSelection(visual()), { from: 3, to: 3 });
    assert.equal(press(visual(), "y"), true);
    assert.equal(text(), "Lk");
    assert.deepEqual(cellSelection(visual()), { from: 1, to: 1 });
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": Visual typing retries are quiet after a stale paint stops typing", async t => {
    const show = await enter(t), view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    visual.focus();
    setCellSelection(visual, 2);
    assert.equal(hook.nativePeer.format({ beat: "r1", cell: "visual" }, 0, 4, { kind: "plain", mark: "b", on: true }).kind, "written");
    typeKeys(visual, "x");
    assert.equal(visual.textContent, "Loxok");
    for (const key of "yz") typeKeys(visual, key);
    assert.equal(visual.textContent, "Loxok");
    assert.equal(hook.read().app.rows[0].visualText, "Look");
    assert.equal(hook.read().peer.rows[0].visualText, "<strong>Look</strong>");
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
  });

  test(name + ": joined Visual text accepts typing at the start of the inherited member", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "One" }, { id: "r2", audioText: "Two", visualText: "Look" }], joined);
    const view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    visual.focus();
    setCellSelection(visual, 0);
    typeKeys(visual, "x");
    await Promise.resolve();
    const { app, peer } = hook.read();
    assert.equal(app.rows[0].visualText, "xLook");
    assert.deepEqual(app, peer);
    assert.equal(show.mock.callCount(), 0);
    assert.deepEqual(hook.leave(), { ok: true });
  });

  for (const [keys, split, writer] of [
    ["", "<em><u>XYC</u></em>", "<em><u>XYC</u></em>"],
    ["i", "<em>XY<u>C</u></em>", "<u>XY</u><em><u>C</u></em>"],
    ["u", "<u>XY</u><em><u>C</u></em>", "<em>XY<u>C</u></em>"],
    ["b", "<strong>XY</strong><em><u>C</u></em>", "<strong><em><u>XY</u></em></strong><em><u>C</u></em>"],
    ["ii", "<em><u>XYC</u></em>", "<em><u>XYC</u></em>"]
  ]) test(name + ": typing after a joined Visual break with " + (keys || "no shortcut"), async t => {
    const first = "A<strong><em>B</em></strong>", second = "<em><u>C</u></em>D";
    const show = await enter(t, [
      { id: "r1", audioText: "One", visualText: first }, { id: "r2", audioText: "Two", visualText: second }
    ], joined, undefined, true);
    const view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = () => document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    visual().focus();
    setCellSelection(visual(), 3);
    for (const key of keys) assert.equal(press(visual(), key), true);
    typeKeys(visual(), "X");
    typeKeys(visual(), "Y");
    const typed = (name === "Writer" ? writer : split) + "D";
    for (const key of [null, "z", "y"]) {
      if (key) assert.equal(press(visual(), key), true);
      await flushed();
      const { app, peer } = hook.read(), caret = key === "z" ? 3 : 5;
      assert.deepEqual(app.rows.map(r => [r.audioText, r.visualText]), [["One Two", first + "<br>" + (key === "z" ? second : typed)]]);
      assert.deepEqual(peer, app);
      assert.deepEqual(hook.nativePeer.freshSnapshot("peer"), app);
      assert.equal(document.activeElement, visual());
      assert.deepEqual(cellSelection(visual()), { from: caret, to: caret });
    }
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": a peer making the next Visual letter bold keeps the pending italic shortcut", async t => {
    const first = "AB<br>", second = "<em><u>C</u></em>D";
    const show = await enter(t, [
      { id: "r1", audioText: "One", visualText: "AB" }, { id: "r2", audioText: "Two", visualText: second }
    ], joined, undefined, true);
    const view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = () => document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    visual().focus();
    setCellSelection(visual(), 3);
    assert.equal(press(visual(), "i"), true);
    const other = hook.nativePeer;
    assert.equal(other.format({ beat: "r2", cell: "visual" }, 0, 1, { kind: "plain", mark: "b", on: true }).kind, "written");
    const bold = "<strong><em><u>C</u></em></strong>D";
    const typed = name === "Writer" ? "<strong><u>X</u><em><u>C</u></em></strong>D" : "<em>X</em>" + bold;
    async function check(text, at) {
      await flushed();
      const { app, peer } = hook.read();
      assert.deepEqual(app.rows.map(r => [r.audioText, r.visualText]), [["One Two", first + text]]);
      assert.deepEqual(peer, app);
      for (const side of ["app", "peer"]) assert.deepEqual(other.freshSnapshot(side), app);
      assert.equal(document.activeElement, visual());
      assert.deepEqual(cellSelection(visual()), { from: at, to: at });
    }
    await check(bold, 3);
    typeKeys(visual(), "X");
    await check(typed, 4);
    assert.equal(press(visual(), "z"), true);
    await check(bold, 3);
    assert.equal(other.undoPeer().kind, "written");
    await check(second, 3);
    assert.equal(other.redoPeer().kind, "written");
    await check(bold, 3);
    assert.equal(press(visual(), "y"), true);
    await check(typed, 4);
    assert.equal(show.mock.callCount(), 0);
  });

  for (const line of [false, true]) test(name + ": " + (line ? "Shift+Enter" : "plain paste") + " replaces a selection after buffered typing", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "Hello" }, { id: "r2", audioText: "World" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 2);
    typeKeys(kind.surface(), "x");
    kind.caret(view, "r1", 1, 4);
    assert.equal(hook.nativePeer.type("r2", 0, "Y").kind, "written");
    compose(kind.surface(), "start", "");
    const invoke = () => {
      if (line) return press(kind.surface(), "Enter", { ctrlKey: false, shiftKey: true });
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { types: ["text/plain"], getData: () => "Z" } });
      kind.surface().dispatchEvent(event);
      return event.defaultPrevented;
    };
    assert.equal(invoke(), true);
    assert.equal(app(), "Hexllo");
    compose(kind.surface(), "end", "");
    kind.caret(view, "r1", 1, 4);
    assert.equal(invoke(), true);
    assert.equal(app(), line ? "H<br>lo" : "HZlo");
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
    assert.equal(press(document.activeElement, "z"), true);
    assert.equal(app(), "Hexllo");
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), line ? "H<br>lo" : "HZlo");
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
    assert.equal(hook.read().app.rows[1].audioText, "YWorld");
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
  });

  for (const field of ["audioText", "visualText"]) test(name + ": undo the whole replacement word in " + field, async t => {
    await enter(t, [{ id: "r1", audioText: "Near door", visualText: "Near door" }]);
    const view = kind.open(t);
    const visual = field === "visualText";
    if (visual && view) view.flow.openVisual("r1");
    const host = () => !visual ? kind.surface() : document.querySelector(view ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    if (visual) {
      host().focus();
      setCellSelection(host(), 5, 9);
    } else kind.caret(view, "r1", 5, 9);
    const check = async (text, from, to) => {
      await flushed();
      const { app, peer } = hook.read();
      assert.deepEqual(app, peer);
      assert.equal(app.rows[0][field], text);
      assert.equal(document.activeElement, host());
      if (visual) assert.deepEqual(cellSelection(host()), { from, to });
      else assert.deepEqual(kind.at(view), ["r1", from, to]);
    };
    typeKeys(host(), "w");
    await check("Near w", 6, 6);
    for (const key of "all") typeKeys(host(), key);
    await check("Near wall", 9, 9);
    assert.equal(press(host(), "z"), true);
    await check("Near door", 5, 9);
    assert.equal(press(host(), "y"), true);
    await check("Near wall", 9, 9);
  });

  test(name + ": replacing a selection across inline formatting keeps its opening marks", async t => {
    await enter(t, [{ id: "r1", audioText: "<strong>Hel</strong>lo" }]);
    const view = kind.open(t);
    kind.caret(view, "r1", 1, 4);
    typeKeys(kind.surface(), "X");
    await flushed();
    assert.equal(app(), "<strong>HX</strong>o");
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
    assert.equal(press(document.activeElement, "z"), true);
    assert.equal(app(), "<strong>Hel</strong>lo");
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.equal(app(), "<strong>HX</strong>o");
    assert.deepEqual(kind.at(view), ["r1", 2, 2]);
  });

  test(name + ": Replace all skips changed and deleted matches, keeps unseen matches and publishes once", async t => {
    const rows = [
      { id: "r1", audioText: "cup cup" }, { id: "r2", audioText: "cup" }, { id: "r3", audioText: "cup" },
      ...Array.from({ length: 12 }, (_, index) => ({ id: "b" + index, audioText: "cup cup" })),
      { id: "r4", audioText: "Other" }
    ];
    await enter(t, rows);
    const view = kind.open(t);
    kind.caret(view, "r1", 0);
    const field = search(t, "cup", "mug");
    assert.equal(hook.nativePeer.type("r1", 0, "cup ").kind, "written");
    assert.equal(hook.nativePeer.type("r2", 1, "X").kind, "written");
    assert.equal(hook.nativePeer.delete("r3", 0, 3).kind, "written");
    assert.equal(hook.nativePeer.type("r4", 0, "Peer ").kind, "written");
    let published = 0;
    const stop = onSessionChange(() => { published++; });
    t.after(stop);
    document.getElementById("find-replace-all").click();
    const texts = () => hook.read().app.rows.map(row => row.audioText);
    const after = ["cup mug mug", "cXup", "", ...Array(12).fill("mug mug"), "Peer Other"];
    const before = ["cup cup cup", "cXup", "", ...Array(12).fill("cup cup"), "Peer Other"];
    assert.deepEqual(texts(), after);
    assert.equal(published, 1);
    field.blur();
    assert.equal(press(document.body, "z"), true);
    assert.deepEqual(texts(), before);
    assert.deepEqual(kind.at(view), ["r1", 4, 7]);
    assert.equal(press(document.activeElement, "y"), true);
    assert.deepEqual(texts(), after);
    assert.deepEqual(kind.at(view), ["r1", 7, 7]);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
  });

  for (const all of [false, true]) {
    const button = all ? "find-replace-all" : "find-replace", label = all ? "Replace all" : "Replace";
    test(name + ": " + label + " flushes typing and is refused during composition", async t => {
      const show = await enter(t, [{ id: "r1", audioText: "cup end" }]);
      const view = kind.open(t);
      search(t, "cup", "mug");
      kind.caret(view, "r1", 7);
      compose(kind.surface(), "start", "");
      document.getElementById(button).click();
      assert.equal(app(), "cup end");
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
      compose(kind.surface(), "end", "");
      typeKeys(kind.surface(), "x");
      assert.equal(app(), "cup end");
      document.getElementById(button).click();
      assert.equal(app(), "mug endx");
      assert.equal(press(document.activeElement, "z"), true);
      assert.equal(app(), "cup endx");
      assert.equal(press(document.activeElement, "z"), true);
      assert.equal(app(), "cup end");
    });

    test(name + ": " + label + " is quiet after typing stops", async t => {
      const show = await enter(t, [{ id: "r1", audioText: "cup end" }]);
      const view = kind.open(t);
      search(t, "cup", "mug");
      kind.caret(view, "r1", 7);
      assert.equal(hook.nativePeer.type("r1", 0, "Y").kind, "written");
      typeKeys(kind.surface(), "x");
      document.getElementById(button).click();
      assert.equal(app(), "cup end");
      assert.equal(peer(), "Ycup end");
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
    });
  }
}

test("Split: removing a beat with a simultaneous peer insertion preserves the peer letters and undoes the removal", async t => {
  const show = await enter(t, twoBeats);
  const remove = () => menuItem("r1", "delete-row").click();
  views.Split.caret(null, "r1", 2);
  hook.nativePeer.hold();
  remove();
  assert.equal(app(), "Hello");
  remove();
  assert.deepEqual(hook.read().app.rows.map(row => row.id), ["r2"]);
  assert.equal(hook.nativePeer.type("r1", 2, "Y").kind, "written");
  hook.nativePeer.deliver();
  await Promise.resolve();
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(hook.read().app.rows.map(row => [row.id, row.audioText]), [["r1", "Y"], ["r2", "World"]]);
  assert.equal(cell("r1").textContent, "Y");
  assert.equal(cell("r2").textContent, "World");
  assert.equal(press(cell("r2"), "z"), true);
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["HeYllo", "World"]);
  assert.equal(views.Split.at(null)?.[0], "r1");
  await Promise.resolve();
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.equal(show.mock.callCount(), 0);
});

test("Split: scene controls add, rename and remove one heading in three undo steps", async t => {
  const show = await enter(t, twoBeats);
  const name = value => {
    const field = document.querySelector(".section-rename input");
    field.value = value;
    field.form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  };
  menuItem("r2", "add-section").click();
  name("Scene");
  const added = hook.read().app.sections[0];
  assert.equal(added.firstSceneId, "r2");
  const header = () => document.querySelector('.section-header[data-section-id="' + added.id + '"]');
  assert.equal(header().querySelector(".section-name").textContent, "Scene");
  header().querySelector('[data-section-action="rename"]').click();
  name("Changed");
  assert.equal(hook.read().app.sections[0].name, "Changed");
  header().querySelector('[data-section-action="remove"]').click();
  assert.equal(header(), null);
  assert.equal(hook.read().app.sections?.length ?? 0, 0);
  views.Split.caret(null, "r2", 0);
  assert.equal(press(cell("r2"), "z"), true);
  assert.equal(hook.read().app.sections[0].name, "Changed");
  assert.equal(press(cell("r2"), "z"), true);
  assert.deepEqual(hook.read().app.sections, [added]);
  assert.equal(press(cell("r2"), "z"), true);
  assert.equal(hook.read().app.sections?.length ?? 0, 0);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

test("Writer: renaming and removing a heading replay the heading caret", async t => {
  const show = await enter(t, twoBeats, undefined, [{ id: "section", name: "Scene", firstSceneId: "r2" }]);
  const view = writer(t), heading = () => root().querySelector(".wr-heading");
  const at = offset => ({ kind: "heading", sceneId: "section", offset });
  view.flow.place({ anchor: at(5), head: at(5) });
  typeKeys(root(), " two");
  assert.equal(heading().textContent, "Scene two");
  assert.equal(hook.read().app.sections[0].name, "Scene two");
  assert.deepEqual(view.flow.selection().head, at(9));
  view.flow.place({ anchor: at(0), head: at(0) });
  assert.equal(press(root(), "Backspace", { ctrlKey: false }), true);
  assert.equal(heading(), null);
  assert.equal(press(root(), "z"), true);
  assert.equal(heading().textContent, "Scene two");
  assert.deepEqual(view.flow.selection().head, at(0));
  assert.equal(press(root(), "z"), true);
  assert.equal(heading().textContent, "Scene tw");
  assert.deepEqual(view.flow.selection().head, at(8));
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

test("Writer: a peer insertion inside the selected words stops composition after a pending deletion", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "abcdef" }]), view = writer(t);
  view.caret("r1", 3);
  assert.equal(deleteIn(root(), beat(), 2, 3), true);
  view.caret("r1", 4, 2);
  assert.equal(hook.nativePeer.type("r1", 4, "X").kind, "written");
  const refused = compose(root(), "start", "");
  if (!refused) compose(root(), "end", "Q");
  await flushed();
  assert.deepEqual([app(), peer()], ["abdXef", "abdXef"]);
  assert.equal(refused, true);
  assert.equal(show.mock.callCount(), 1);
  assert.equal(press(root(), "z"), true);
  await flushed();
  assert.deepEqual([app(), peer()], ["abcdXef", "abcdXef"]);
});

test("Split: composition can restart at the rebased caret when a peer prefix replaces the editor", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "abcdef" }]);
  const original = cell();
  original.focus();
  setCellSelection(original, 3, 3);
  assert.equal(deleteIn(original, original, 2, 3), true);
  assert.equal(hook.nativePeer.type("r1", 0, "Pre ").kind, "written");
  assert.equal(compose(original, "start", ""), true);
  assert.equal(original.isConnected, false);
  await flushed();
  assert.deepEqual([app(), peer()], ["Pre abdef", "Pre abdef"]);
  assert.deepEqual(cellSelection(cell()), { from: 6, to: 6 });
  assert.equal(show.mock.callCount(), 1);
  assert.equal(compose(cell(), "start", ""), false);
  cell().firstChild.insertData(6, "Q");
  compose(cell(), "end", "Q");
  await flushed();
  assert.deepEqual([app(), peer()], ["Pre abQdef", "Pre abQdef"]);
  assert.deepEqual(cellSelection(cell()), { from: 7, to: 7 });
  assert.equal(show.mock.callCount(), 1);
});

for (const direction of ["Forward", "Backward"]) for (const selected of [false, true]) {
  test("Writer: composition after a pending " + direction + " delete tracks a peer prefix, selection " + selected, async t => {
    const show = await enter(t, [{ id: "r1", audioText: "abcdef" }]), view = writer(t);
    view.caret("r1", direction === "Backward" ? 3 : 2);
    assert.equal(deleteIn(root(), beat(), 2, 3, direction), true);
    assert.equal(beat().textContent, "abdef");
    if (selected) view.caret("r1", 4, 3);
    assert.equal(hook.nativePeer.type("r1", 0, "Pre ").kind, "written");
    assert.equal(compose(root(), "start", ""), false);
    assert.deepEqual(view.at(), selected ? ["r1", 8, 7] : ["r1", 6, 6]);
    const text = "\u5b57", range = document.getSelection().getRangeAt(0), inserted = document.createTextNode(text);
    range.deleteContents();
    range.insertNode(inserted);
    document.getSelection().collapse(inserted, 1);
    compose(root(), "update", text);
    root().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true, data: text }));
    compose(root(), "end", text);
    await flushed();
    const expected = selected ? "Pre abd" + text + "f" : "Pre ab" + text + "def";
    const caret = selected ? 8 : 7;
    assert.deepEqual([app(), peer()], [expected, expected]);
    assert.deepEqual(view.at(), ["r1", caret, caret]);
    assert.equal(press(root(), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["Pre abdef", "Pre abdef"]);
    assert.deepEqual(view.at(), selected ? ["r1", 8, 7] : ["r1", 6, 6]);
    assert.equal(press(root(), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["Pre abcdef", "Pre abcdef"]);
    assert.equal(press(root(), "y"), true);
    assert.equal(press(root(), "y"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [expected, expected]);
    assert.deepEqual(view.at(), ["r1", caret, caret]);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Writer: heading composition commits once, survives peer typing, and cancels without an edit", async t => {
  const show = await enter(t, twoBeats, undefined, [{ id: "section", name: "Scene", firstSceneId: "r2" }]);
  const view = writer(t), at = offset => ({ kind: "heading", sceneId: "section", offset });
  const composition = (type, data = "") => root().dispatchEvent(new window.CompositionEvent(type, { bubbles: true, data }));
  const shown = () => root().querySelector(".wr-heading");
  view.flow.place({ anchor: at(1), head: at(3) });
  composition("compositionstart");
  shown().textContent = "SIMEne";
  composition("compositionupdate", "IME");
  assert.equal(hook.read().app.sections[0].name, "Scene");
  assert.equal(hook.nativePeer.type("r1", 0, "!").kind, "written");
  composition("compositionend", "IME");
  await flushed();
  assert.equal(hook.read().app.sections[0].name, "SIMEne");
  assert.equal(hook.read().peer.sections[0].name, "SIMEne");
  assert.equal(shown().textContent, "SIMEne");
  assert.deepEqual(view.flow.selection(), { anchor: at(4), head: at(4) });
  assert.equal(press(root(), "z"), true);
  assert.equal(shown().textContent, "Scene");
  assert.deepEqual(view.flow.selection(), { anchor: at(1), head: at(3) });
  composition("compositionstart");
  shown().textContent = "Sdraftne";
  composition("compositionend");
  assert.equal(shown().textContent, "Scene");
  assert.deepEqual(view.flow.selection(), { anchor: at(1), head: at(3) });
  assert.equal(app(), "!Hello");
  assert.equal(show.mock.callCount(), 0);
});

test("Writer: a stale heading cannot supply the range for a rename", async t => {
  const show = await enter(t, twoBeats, undefined, [{ id: "section", name: "Scene", firstSceneId: "r2" }]);
  const view = writer(t);
  const heading = root().querySelector(".wr-heading");
  heading.textContent = "Stale";
  const at = { kind: "heading", sceneId: "section", offset: 2 };
  view.flow.place({ anchor: at, head: at });
  const before = hook.read();
  assert.equal(beforeInput(root(), "insertText", "X"), true);
  assert.deepEqual(hook.read(), before);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
});

test("Split: Visual Ctrl+Enter matches standalone and replays its selection", async t => {
  const visual = id => document.querySelector('#rows .cell-editable[data-id="' + id + '"][data-field="visualText"]');
  const insert = () => {
    const prior = visual("r1");
    prior.focus();
    setCellSelection(prior, 1, 3);
    assert.equal(press(prior, "Enter"), true);
  };
  const at = id => {
    const target = visual(id), selection = cellSelection(target);
    assert.equal(document.activeElement, target);
    return [id, selection.from, selection.to];
  };
  const original = ["r1"], rows = [{ id: "r1", audioText: "Hello", visualText: "Look" }];
  adoptReplacement(migrateRows({ title: "Standalone Visual", rows }));
  insert();
  const local = documentReader.current();
  const expected = insertSnapshot(local, original, at(local.rows[1].id));
  const show = await enter(t, rows);
  insert();
  const [, created] = rowOrder();
  assert.deepEqual(insertSnapshot(hook.read().app, original, at(created)), expected);
  assert.equal(press(visual(created), "z"), true);
  assert.deepEqual(rowOrder(), original);
  assert.deepEqual(at("r1"), ["r1", 1, 3]);
  assert.equal(press(visual("r1"), "y"), true);
  assert.deepEqual(insertSnapshot(hook.read().app, original, at(created)), expected);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

test("Split: the move-down menu accepts the same neighbour after an unseen peer move", t => {
  return keepAdjacentAfterPeerMove(t, views.Split.open, () => {
    menuItem("r1", "move-down").click();
  });
});

test("Split: move-down and a row drag use native history", async t => {
  const show = await enter(t, threeBeats());
  menuItem("r1", "move-down").click();
  assert.deepEqual(rowOrder(), ["r2", "r1", "r3"]);
  dragBeat("r2", "r3");
  assert.deepEqual(rowOrder(), ["r1", "r3", "r2"]);
  views.Split.caret(null, "r1", 0);
  assert.equal(press(cell(), "z"), true);
  assert.deepEqual(rowOrder(), ["r2", "r1", "r3"]);
  assert.equal(press(document.activeElement, "z"), true);
  assert.deepEqual(rowOrder(), ["r1", "r2", "r3"]);
  assert.equal(show.mock.callCount(), 0);
});

function dragBeat(source, destination) {
  const row = document.querySelector('#rows .row[data-id="' + source + '"]');
  const drag = (target, type, clientY = 0) => target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientY }));
  row.setAttribute("draggable", "true");
  drag(row, "dragstart");
  drag(cell(destination), "dragover", 200);
  drag(cell(destination), "drop", 200);
}

for (const [route, move] of [
  ["menu move", () => menuItem("r1", "move-down").click()],
  ["drag", () => dragBeat("r1", "r2")]
]) test("Split: a " + route + " refuses an unseen change to its destination", async t => {
  const show = await enter(t, threeBeats());
  assert.equal(hook.nativePeer.moveBeat("r2", null).kind, "written");
  move();
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
  await Promise.resolve();
  assert.deepEqual(rowOrder(), ["r1", "r3", "r2"]);
  assert.deepEqual(hook.read().peer, hook.read().app);
});

const twoScenes = () => [{ id: "s1", name: "One", firstSceneId: "r1" }, { id: "s2", name: "Two", firstSceneId: "r3" }];

const sceneOrder = (doc = hook.read().app) => doc.rows.flatMap(row =>
  [...(doc.sections ?? []).filter(scene => scene.firstSceneId === row.id).map(scene => "#" + scene.id), row.id]);

const sceneMenu = (id, action) => () => document.querySelector('.section-header[data-section-id="' + id + '"] [data-section-action="' + action + '"]').click();

function dragScene(source, destination, clientY) {
  const grip = document.querySelector('.section-header[data-section-id="' + source + '"] .section-grip');
  const target = destination === null ? document.querySelector(".add-row-bar")
    : document.querySelector('.section-header[data-section-id="' + destination + '"]');
  const drag = (node, type) => node.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientY }));
  const request = globalThis.requestAnimationFrame, cancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  try {
    drag(grip, "dragstart");
    assert.equal(drag(target, "dragover"), false);
    assert.equal(drag(target, "drop"), false);
  } finally {
    drag(grip, "dragend");
    globalThis.requestAnimationFrame = request;
    globalThis.cancelAnimationFrame = cancel;
  }
}

for (const [route, move, moved] of [
  ["menu Up", sceneMenu("s2", "up"), ["#s2", "r3", "r4", "#s1", "r1", "r2"]],
  ["menu Down", sceneMenu("s1", "down"), ["#s2", "r3", "r4", "#s1", "r1", "r2"]],
  ["drag above", () => dragScene("s2", "s1", -1), ["#s2", "r3", "r4", "#s1", "r1", "r2"]],
  ["drag below", () => dragScene("s1", null, 200), ["#s2", "r3", "r4", "#s1", "r1", "r2"]]
]) test("Split: a scene " + route + " moves the heading and its beats as in standalone, in one native undo step", async t => {
  adoptReplacement(migrateRows({ schema: 2, title: "Standalone scenes", rows: fourBeats(), sections: twoScenes() }));
  move();
  const standalone = documentReader.current();
  assert.deepEqual(sceneOrder(standalone), moved);
  const show = await enter(t, fourBeats(), undefined, twoScenes());
  const original = hook.read().app;
  move();
  assert.deepEqual(sceneOrder(), moved);
  assert.deepEqual(hook.read().app.sections, standalone.sections);
  assert.deepEqual(hook.read().app.rows.map(row => [row.id, row.audioText, row.paragraphStart]),
    standalone.rows.map(row => [row.id, row.audioText, row.paragraphStart]));
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  views.Split.caret(null, "r1", 0);
  assert.equal(press(cell(), "z"), true);
  assert.deepEqual(sceneOrder(), sceneOrder(original));
  assert.equal(press(cell(), "y"), true);
  assert.deepEqual(sceneOrder(), moved);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

test("Split: a scene move carries a co-writer's beat added before the press; one added at the same moment stays where it was added", async t => {
  const show = await enter(t, fourBeats(), undefined, twoScenes());
  assert.equal(hook.nativePeer.split("r4", 2).kind, "written");
  await Promise.resolve();
  const [added] = rowOrder().filter(id => !/^r\d$/.test(id));
  assert.ok(added);
  hook.nativePeer.hold();
  assert.equal(hook.nativePeer.split("r3", 2).kind, "written");
  sceneMenu("s2", "up")();
  hook.nativePeer.deliver();
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  const order = sceneOrder(), [held] = rowOrder().filter(id => !/^r\d$/.test(id) && id !== added);
  assert.ok(held);
  assert.deepEqual(order, ["#s2", "r3", "r4", added, "#s1", "r1", "r2", held]);
  assert.equal(show.mock.callCount(), 0);
});

test("Split: a scene move and a co-writer's beat move out of it keep the beat once on both copies", async t => {
  const show = await enter(t, fourBeats(), undefined, twoScenes());
  hook.nativePeer.hold();
  assert.equal(hook.nativePeer.moveBeat("r4", { kind: "heading", id: "s2" }).kind, "written");
  sceneMenu("s2", "up")();
  hook.nativePeer.deliver();
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.deepEqual(sceneOrder().filter(id => id !== "r4"), ["#s2", "r3", "#s1", "r1", "r2"]);
  assert.deepEqual(rowOrder().toSorted(), ["r1", "r2", "r3", "r4"]);
  assert.equal(show.mock.callCount(), 0);
});

test("Split: a scene move refuses an unseen change to its destination and moves once the change is shown", async t => {
  const show = await enter(t, fourBeats(), undefined, twoScenes());
  assert.equal(hook.nativePeer.moveBeat("r4", { kind: "heading", id: "s2" }).kind, "written");
  sceneMenu("s1", "down")();
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [UNAVAILABLE]);
  await Promise.resolve();
  assert.deepEqual(sceneOrder(), ["#s1", "r1", "r2", "r4", "#s2", "r3"]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  sceneMenu("s1", "down")();
  assert.deepEqual(sceneOrder(), ["#s2", "r3", "#s1", "r1", "r2", "r4"]);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 1);
});

test("Writer: Alt+Down with a cross-beat selection in standalone", t => {
  adoptReplacement(migrateRows({ schema: 2, title: "Standalone script", rows: threeBeats() }));
  const view = writer(t);
  const range = { anchor: { kind: "beat", rowId: "r1", offset: 1 }, head: { kind: "beat", rowId: "r2", offset: 2 } };
  view.flow.place(range);
  assert.equal(press(root(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
  assert.deepEqual(rowOrder(), ["r1", "r3", "r2"]);
  assert.deepEqual(view.flow.selection(), range);
});

for (const [key, anchor, head, moved] of [
  ["ArrowDown", "r1", "r2", ["r1", "r3", "r2"]],
  ["ArrowUp", "r2", "r1", ["r1", "r3", "r2"]]
]) {
  test("Writer: Alt+" + key + " moves the head's beat and replays both ends through peer typing and history", async t => {
    const rows = threeBeats();
    if (key === "ArrowUp") rows.unshift(rows.pop());
    const show = await enter(t, rows), view = writer(t);
    const original = rows.map(row => row.id);
    let repaints = 0;
    t.after(liveSession().subscribe(change => {
      if (change.changes.rowsMoved) {
        repaints++;
        document.getSelection().removeAllRanges();
      }
    }));
    const place = (a, h) => {
      const from = posToDom(beat(anchor), a), to = posToDom(beat(head), h);
      document.getSelection().setBaseAndExtent(from.node, from.offset, to.node, to.offset);
      document.dispatchEvent(new window.Event("selectionchange"));
    };
    const check = async (order, a, h, count) => {
      assert.deepEqual(rowOrder(), order);
      assert.equal(repaints, count);
      assert.equal(document.activeElement, root());
      const selection = document.getSelection();
      assert.equal(selection.rangeCount, 1);
      assert.equal(domToPos(beat(anchor), selection.anchorNode, selection.anchorOffset), a);
      assert.equal(domToPos(beat(head), selection.focusNode, selection.focusOffset), h);
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    };
    view.caret(anchor, 1);
    typeKeys(root(), "X");
    place(2, 2);
    assert.equal(hook.nativePeer.type(anchor, 0, "!").kind, "written");
    assert.equal(hook.nativePeer.type(head, 0, "?").kind, "written");
    assert.equal(press(root(), key, { altKey: true, ctrlKey: false }), true);
    await check(moved, 3, 3, 1);
    assert.equal(hook.nativePeer.type(head, 0, "+").kind, "written");
    await Promise.resolve();
    view.caret("r3", 1);
    assert.equal(press(root(), "z"), true);
    await check(original, 3, 4, 2);
    view.caret("r3", 1);
    assert.equal(press(root(), "y"), true);
    await check(moved, 3, 4, 3);
    assert.equal(show.mock.callCount(), 0);
  });
}

for (const endpoint of ["anchor", "head"]) {
  test("Writer: a pending peer insertion in repeated text rebases the cross-beat " + endpoint, async t => {
    const rows = threeBeats();
    rows[1] = { ...rows[1], audioText: "aaaaa" };
    const show = await enter(t, rows), view = writer(t);
    const [anchor, head, moved] = endpoint === "anchor"
      ? ["r2", "r1", ["r2", "r1", "r3"]]
      : ["r1", "r2", ["r1", "r3", "r2"]];
    const check = (order, editedOffset) => {
      const live = document.getSelection();
      assert.deepEqual(rowOrder(), order);
      assert.equal(live.rangeCount, 1);
      assert.equal(domToPos(beat(anchor), live.anchorNode, live.anchorOffset), endpoint === "anchor" ? editedOffset : 2);
      assert.equal(domToPos(beat(head), live.focusNode, live.focusOffset), endpoint === "head" ? editedOffset : 2);
    };
    view.caret("r1", 1);
    typeKeys(root(), "X");
    const from = posToDom(beat(anchor), 2), to = posToDom(beat(head), 2);
    document.getSelection().setBaseAndExtent(from.node, from.offset, to.node, to.offset);
    document.dispatchEvent(new window.Event("selectionchange"));
    assert.equal(hook.nativePeer.type("r2", 0, "a").kind, "written");
    assert.equal(app(1), "aaaaa");
    assert.equal(press(root(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
    check(moved, 3);
    assert.equal(hook.nativePeer.type("r2", 0, "a").kind, "written");
    await Promise.resolve();
    view.caret("r3", 1);
    assert.equal(press(root(), "z"), true);
    check(["r1", "r2", "r3"], 4);
    view.caret("r3", 1);
    assert.equal(press(root(), "y"), true);
    check(moved, 4);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Writer: a cross-beat move with untracked peer paint leaves the selection and draft untouched", async t => {
  const rows = threeBeats();
  rows[1] = { ...rows[1], audioText: "aaaaa" };
  const show = await enter(t, rows), view = writer(t);
  view.caret("r1", 1);
  typeKeys(root(), "X");
  assert.equal(hook.nativePeer.type("r2", 0, "a").kind, "written");
  const from = posToDom(beat("r1"), 2), to = posToDom(beat("r2"), 2), live = document.getSelection();
  live.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
  document.dispatchEvent(new window.Event("selectionchange"));
  assert.equal(press(root(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
  assert.deepEqual(rowOrder(), ["r1", "r2", "r3"]);
  assert.deepEqual([live.anchorNode, live.anchorOffset, live.focusNode, live.focusOffset], [from.node, from.offset, to.node, to.offset]);
  assert.deepEqual([app(0), app(1), peer(0), peer(1)], ["Hello", "aaaaa", "Hello", "aaaaaa"]);
  assert.equal(beat("r1").textContent.replace(/\u200b/g, ""), "HXello");
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [STALE]);
});

function selectAcrossWriter(view) {
  view.flow.place({ anchor: { kind: "beat", rowId: "r1", offset: 2 }, head: { kind: "beat", rowId: "r2", offset: 2 } });
  document.dispatchEvent(new window.Event("selectionchange"));
}

test("Writer: a cross-beat selection without a draft retains no narration paint", async t => {
  await enter(t, threeBeats());
  const view = writer(t), paint = t.mock.method(NativeScriptReader.prototype, "narrationPaint");
  selectAcrossWriter(view);
  assert.equal(hook.nativePeer.type("r3", 0, "x").kind, "written");
  assert.deepEqual(paint.mock.calls.filter(call => call.arguments[1]).map(call => call.arguments[0]), []);
  await Promise.resolve();
  assert.equal(press(root(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
  assert.deepEqual(rowOrder(), ["r1", "r3", "r2"]);
  assert.deepEqual(paint.mock.calls.filter(call => call.arguments[1]).map(call => call.arguments[0]), []);
});

test("Writer: focusing Close drops the cross-beat paint before the draft settles", async t => {
  await enter(t, threeBeats(), undefined, undefined, false, { legacy: true });
  const view = writer(t), paint = t.mock.method(NativeScriptReader.prototype, "narrationPaint");
  view.caret("r1", 1);
  typeKeys(root(), "X");
  selectAcrossWriter(view);
  const close = document.getElementById("wr-close");
  close.focus();
  assert.equal(document.activeElement, close);
  assert.equal(hook.nativePeer.type("r3", 0, "x").kind, "written");
  assert.deepEqual(paint.mock.calls.filter(call => call.arguments[1]).map(call => call.arguments[0]), ["r1"]);
  await Promise.resolve();
  assert.equal(app(), "HXello");
});

test("Native Split attaches no move paint listener and Writer removes its listener on close", async t => {
  const added = t.mock.method(document, "addEventListener"), removed = t.mock.method(document, "removeEventListener");
  const moveListeners = spy => spy.mock.calls.filter(call => call.arguments[0] === "selectionchange"
    && call.arguments[1].name === "trackMovePaint").map(call => call.arguments[1]);
  await enter(t, threeBeats());
  assert.deepEqual(moveListeners(added), []);
  writer(t);
  const [listener] = moveListeners(added);
  assert.equal(moveListeners(added).length, 1);
  writerControls().closeWriter();
  assert.deepEqual(moveListeners(removed), [listener]);
});

function insertSnapshot(doc, original, selection) {
  const key = id => original.includes(id) ? id : "blank";
  return {
    rows: doc.rows.map(row => [key(row.id), row.audioText, row.visualText, row.status, !!row.paragraphStart]),
    sections: doc.sections?.map(scene => [scene.id, key(scene.firstSceneId)]),
    selection: selection && [key(selection[0]), selection[1], selection[2]]
  };
}

const sceneEdges = [{ id: "s1", name: "First", firstSceneId: "r2" }, { id: "s2", name: "Second", firstSceneId: "r4" }];

for (const [name, id, offset, keys, index, stays] of [
  ["Split", "r3", 2, {}, 3, false],
  ["Split", "r3", 2, { ctrlKey: false, metaKey: true, shiftKey: true }, 3, false],
  ["Writer", "r2", 0, { ctrlKey: false }, 1, true],
  ["Writer", "r2", 0, {}, 1, true],
  ["Writer", "r3", 5, { ctrlKey: false, metaKey: true, shiftKey: true }, 3, false],
  ["Writer", "r3", 0, {}, 3, false]
]) {
  const visualOnly = name === "Writer" && id === "r3" && offset === 0;
  test(name + ": Enter insertion matches standalone " + id + " at " + offset + " " + JSON.stringify(keys), async t => {
    const rows = structuredClone(fourBeats());
    rows[1].paragraphStart = true;
    if (visualOnly) { rows[2].audioText = ""; rows[2].visualText = "Look"; }
    const original = rows.map(row => row.id), kind = views[name];
    adoptReplacement(migrateRows({ title: "Standalone script", rows, sections: sceneEdges, paragraphsDecided: true }));
    const local = kind.open(t);
    kind.caret(local, id, offset);
    assert.equal(press(kind.surface(id), "Enter", keys), true);
    const expected = insertSnapshot(documentReader.current(), original, kind.at(local, documentReader.current().rows[stays ? index + 1 : index].id));
    assert.equal(expected.rows[index][0], "blank");
    if (name === "Writer") writerControls().closeWriter();
    const show = await enter(t, rows, undefined, sceneEdges), view = kind.open(t);
    kind.caret(view, id, offset);
    const before = insertSnapshot(hook.read().app, original, kind.at(view, id));
    assert.equal(press(kind.surface(id), "Enter", keys), true);
    const created = rowOrder()[index], landing = stays ? id : created;
    assert.deepEqual(insertSnapshot(hook.read().app, original, kind.at(view, landing)), expected);
    assert.equal(press(kind.surface(landing), "z"), true);
    assert.deepEqual(insertSnapshot(hook.read().app, original, kind.at(view, id)), before);
    assert.equal(press(kind.surface(id), "y"), true);
    assert.deepEqual(insertSnapshot(hook.read().app, original, kind.at(view, landing)), expected);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Split: clicking Insert beat keeps menu focus and records the narration selection for undo and redo", async t => {
  const kind = views.Split, original = ["r1", "r2"];
  const menu = () => document.querySelector('#rows .row-more[data-id="r1"]');
  const mouseClick = button => {
    button.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true }));
    button.focus();
    button.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 1 }));
  };
  const choose = () => {
    mouseClick(menu());
    const insert = document.querySelector('#rows .row-menu:not([hidden]) [data-action="insert-below"][data-id="r1"]');
    assert.equal(insert.textContent.trim(), "Insert beat");
    mouseClick(insert);
    assert.equal(document.activeElement, insert);
    return insert;
  };
  adoptReplacement(migrateRows({ title: "Standalone script", rows: twoBeats }));
  kind.caret(null, "r1", 1, 3);
  choose();
  const expected = insertSnapshot(documentReader.current(), original, null);
  const selected = document.getSelection().toString();
  mouseClick(menu());
  const show = await enter(t, twoBeats);
  kind.caret(null, "r1", 1, 3);
  const insert = choose();
  assert.deepEqual(insertSnapshot(hook.read().app, original, null), expected);
  assert.equal(document.getSelection().toString(), selected);
  insert.blur();
  assert.equal(press(document.body, "z"), true);
  assert.deepEqual(rowOrder(), original);
  assert.deepEqual(kind.at(null), ["r1", 1, 3]);
  assert.equal(document.getSelection().toString(), "el");
  assert.equal(press(cell(), "y"), true);
  assert.deepEqual(kind.at(null), ["r1", 1, 3]);
  assert.deepEqual(insertSnapshot(hook.read().app, original, null), expected);
  assert.equal(show.mock.callCount(), 0);
});

for (const atTop of [false, true]) {
  test("Writer: Enter at a heading start matches standalone " + (atTop ? "at the top" : "before a later heading"), async t => {
    const rows = atTop ? [{ id: "r1", audioText: "Hello" }] : twoBeats;
    const sections = [{ id: "s1", name: "Scene", firstSceneId: atTop ? "r1" : "r2" }];
    const original = rows.map(row => row.id), point = { kind: "heading", sceneId: "s1", offset: 0 };
    adoptReplacement(migrateRows({ title: "Standalone heading", rows, sections, paragraphsDecided: true }));
    const local = writer(t);
    local.flow.place({ anchor: point, head: point });
    assert.equal(press(root(), "Enter", { ctrlKey: false }), true);
    const expected = insertSnapshot(documentReader.current(), original, local.at());
    assert.equal(expected.rows[atTop ? 0 : 1][0], "blank");
    assert.equal(expected.sections[0][1], sections[0].firstSceneId);
    writerControls().closeWriter();
    const show = await enter(t, rows, undefined, sections), view = writer(t);
    view.flow.place({ anchor: point, head: point });
    assert.equal(press(root(), "Enter", { ctrlKey: false }), true);
    assert.deepEqual(insertSnapshot(hook.read().app, original, view.at()), expected);
    assert.equal(press(root(), "z"), true);
    assert.deepEqual(rowOrder(), original);
    assert.deepEqual(view.flow.selection().head, point);
    assert.equal(press(root(), "y"), true);
    assert.deepEqual(insertSnapshot(hook.read().app, original, view.at()), expected);
    assert.equal(show.mock.callCount(), 0);
  });
}

for (const [from, to] of [[0, 2], [3, 5]]) {
  test("Writer: Enter over a selection inserts an adjacent blank as one edit " + from, async t => {
    adoptReplacement(migrateRows({ title: "Standalone selection", rows: twoBeats, paragraphsDecided: true }));
    const local = writer(t);
    local.caret("r1", from, to);
    assert.equal(press(root(), "Enter", { ctrlKey: false }), true);
    const original = ["r1", "r2"], expected = insertSnapshot(documentReader.current(), original, local.at());
    assert.deepEqual(expected.rows.map(row => row[1]), from === 0 ? ["", "llo", "World"] : ["Hel", "", "World"]);
    writerControls().closeWriter();
    const show = await enter(t, twoBeats), view = writer(t);
    view.caret("r1", from, to);
    assert.equal(press(root(), "Enter", { ctrlKey: false }), true);
    assert.deepEqual(insertSnapshot(hook.read().app, original, view.at()), expected);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, hook.read().app);
    assert.equal(press(root(), "z"), true);
    assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Hello", "World"]);
    assert.deepEqual(view.at(), ["r1", from, to]);
    assert.equal(show.mock.callCount(), 0);
  });
}

test("Writer: a co-writer's text in the next beat survives starting and undoing a paragraph", async t => {
  const show = await enter(t, twoBeats), native = writer(t);
  native.caret("r1", 5);
  assert.equal(markdownEnter(), true);
  const blank = hook.read().app.rows[1].id;
  await Promise.resolve();
  assert.equal(hook.nativePeer.type("r2", 0, "New ").kind, "written");
  await Promise.resolve();
  native.caret(blank, 0);
  assert.equal(markdownEnter(), true);
  await Promise.resolve();
  assert.deepEqual(hook.read().app.rows.map(row => [row.id, row.audioText, !!row.paragraphStart]),
    [["r1", "Hello", false], ["r2", "New World", true]]);
  assert.deepEqual(native.at(), ["r2", 0, 0]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(press(root(), "z"), true);
  await Promise.resolve();
  assert.deepEqual(rowOrder(), ["r1", blank, "r2"]);
  assert.equal(hook.read().app.rows[2].audioText, "New World");
  assert.deepEqual(native.at(), [blank, 0, 0]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

for (const backward of [true, false]) for (const upgraded of [true, false]) {
  const key = backward ? "Backspace" : "Delete";
  test("Writer: " + key + " clears a paragraph break without joining the beats" + (upgraded ? " after upgrade" : ""), async t => {
    const rows = [{ id: "r1", audioText: "Hello" }, { id: "r2", audioText: "World", paragraphStart: true, visualText: "Lamp" }];
    const show = await enter(t, rows, undefined, undefined, upgraded), view = writer(t);
    const id = backward ? "r2" : "r1", offset = backward ? 0 : 5;
    const check = async (paragraph, text) => {
      await Promise.resolve();
      const { app, peer } = hook.read();
      assert.deepEqual(peer, app);
      assert.deepEqual(app.rows.map(row => [row.id, row.audioText, row.visualText, !!row.paragraphStart]),
        [["r1", "Hello", "", false], ["r2", text, "Lamp", paragraph]]);
      assert.deepEqual(view.at(), [id, offset, offset]);
    };
    view.caret(id, offset);
    await check(true, "World");
    if (upgraded) assert.equal(press(root(), key, { ctrlKey: false }), true);
    else assert.equal(beforeInput(root(), backward ? "deleteContentBackward" : "deleteContentForward"), true);
    await check(false, "World");
    assert.equal(hook.nativePeer.type("r2", 5, "!").kind, "written");
    await Promise.resolve();
    assert.equal(press(root(), "z"), true);
    await check(true, "World!");
    assert.equal(press(root(), "y"), true);
    await check(false, "World!");
    assert.equal(show.mock.callCount(), 0);
  });
}

for (const repeatEnter of [true, false]) {
  test("Writer: " + (repeatEnter ? "second Enter between beats starts the following paragraph as in standalone" : "Enter over Wo deletes and starts a paragraph as in standalone"), async t => {
    adoptReplacement(migrateRows({ title: "Standalone paragraph", rows: twoBeats, paragraphsDecided: true }));
    const local = writer(t);
    const enterKey = () => assert.equal(press(root(), "Enter", { ctrlKey: false }), true);
    if (repeatEnter) {
      local.caret("r1", 5);
      enterKey();
      assert.deepEqual(documentReader.current().rows.map(row => row.audioText), ["Hello", "", "World"]);
    } else local.caret("r2", 0, 2);
    enterKey();
    assert.deepEqual(documentReader.current().rows.map(row => [row.id, row.audioText, !!row.paragraphStart]), [
      ["r1", "Hello", false], ["r2", repeatEnter ? "World" : "rld", true]
    ]);
    assert.deepEqual(local.at(), ["r2", 0, 0]);
    writerControls().closeWriter();

    const show = await enter(t, twoBeats), native = writer(t);
    const snapshot = () => hook.read().app.rows.map(row => [row.id, row.audioText, !!row.paragraphStart]);
    if (repeatEnter) {
      native.caret("r1", 5);
      enterKey();
      const first = hook.read().app.rows[1].id;
      assert.deepEqual(snapshot(), [["r1", "Hello", false], [first, "", false], ["r2", "World", false]]);
      assert.deepEqual(native.at(), [first, 0, 0]);
    } else native.caret("r2", 0, 2);
    const before = hook.read().app, selection = native.at();
    enterKey();
    assert.deepEqual(snapshot(), [["r1", "Hello", false], ["r2", repeatEnter ? "World" : "rld", true]]);
    assert.deepEqual(native.at(), ["r2", 0, 0]);
    assert.equal(document.activeElement, root());
    const after = hook.read().app;
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, after);
    assert.equal(press(root(), "z"), true);
    if (repeatEnter) assert.deepEqual(hook.read().app, before);
    else {
      assert.deepEqual(insertSnapshot(hook.read().app, ["r1", "r2"], native.at()), insertSnapshot(before, ["r1", "r2"], selection));
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
    assert.deepEqual(native.at(), selection);
    assert.equal(document.getSelection().toString(), repeatEnter ? "" : "Wo");
    assert.equal(press(root(), "y"), true);
    assert.deepEqual(hook.read().app, after);
    assert.deepEqual(native.at(), ["r2", 0, 0]);
    await Promise.resolve();
    assert.deepEqual(hook.read().peer, after);
    assert.equal(show.mock.callCount(), 0);
  });
}
