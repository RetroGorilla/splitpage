import assert from "node:assert/strict";
import { test } from "node:test";
import { flushed, press, root, hook, enter, writer, pastePlain, app, typeKeys, peer, cell, joined, visualClipboard, views, editSplitText, deleteIn, search } from "./_shared-native-undo.mjs";
import { adoptReplacement } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { posToDom, readSelection } from "../features/common/cell-dom.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { cleanSession } from "./_native-input.mjs";
import { breakUndoGroup } from "../bootstrap/wiring/undo.ts";

function openLink(wrap) {
  wrap.querySelector('[data-cmd="link"]').click();
  const input = wrap.querySelector(".link-popover input");
  assert.equal(document.activeElement === input, true);
  return input;
}

for (const shared of [false, true]) test("An identical paste over a join leaves the Writer cut next to undo, shared=" + shared, async t => {
  if (shared) {
    await enter(t, ["abc", "def", "ghi", "jkl"].map((audioText, i) => ({ id: "r" + (i + 1), audioText })), native => {
      assert.equal(native.commands.joinRow("r2", "r1", " / ").kind, "written");
      assert.equal(native.commands.joinRow("r4", "r3", " / ").kind, "written");
    }, undefined, true);
  } else adoptReplacement(migrateRows({ schema: 2, title: "Slashes", rows: [
    { id: "r1", audioText: "abc / def" }, { id: "r3", audioText: "ghi / jkl" }
  ] }));
  const { clipboard, transfer } = visualClipboard();
  const view = writer(t);
  view.caret("r1", 5, 4);
  transfer(root(), "cut");
  assert.equal(clipboard.get("text/plain"), "/");
  await flushed();
  assert.equal(app(), "abc  def");
  writerControls().closeWriter();
  const target = cell("r3");
  target.focus();
  const start = posToDom(target, 5), end = posToDom(target, 4);
  document.getSelection().setBaseAndExtent(start.node, start.offset, end.node, end.offset);
  const before = hook.read().app;
  const bytes = shared && hook.snapshot();
  transfer(target, "paste");
  await flushed();
  assert.deepEqual(hook.read().app, before);
  if (shared) assert.deepEqual(hook.snapshot(), bytes);
  assert.deepEqual(views.Split.at(null, "r3"), ["r3", 5, 5]);
  for (const key of ["z", "y"]) {
    assert.equal(press(document.activeElement, key), true);
    await flushed();
    const undo = key === "z";
    const { app, peer } = hook.read();
    assert.deepEqual(app.rows.map(r => r.audioText), [undo ? "abc / def" : "abc  def", "ghi / jkl"]);
    const range = readSelection(cell(), document.getSelection());
    assert.equal(document.activeElement, cell());
    assert.deepEqual([range.anchor, range.head], undo ? [5, shared ? 4 : 5] : [4, 4]);
    if (shared) {
      assert.deepEqual(peer, app);
      assert.deepEqual(hook.nativePeer.freshSnapshot("peer"), app);
    }
  }
  if (shared) {
    assert.equal(hook.nativePeer.unjoin("r4").kind, "written");
    await flushed();
    assert.deepEqual(hook.read().app.rows.map(r => r.audioText), ["abc  def", "ghi", "jkl"]);
    assert.equal(hook.nativePeer.join("r4", "r3", " ").kind, "written");
    await flushed();
    assert.deepEqual(hook.read().app.rows.map(r => r.audioText), ["abc  def", "ghi jkl"]);
    assert.deepEqual(hook.nativePeer.freshSnapshot("peer"), hook.read().app);
  }
});

for (const [name, surface] of Object.entries(views)) {
  test(name + ": pasting the selected words across a join preserves a concurrent deletion", async t => {
    const show = await enter(t, [{ id: "r1", audioText: "abc" }, { id: "r2", audioText: "def" }], joined, undefined, true);
    const view = surface.open(t);
    surface.caret(view, "r1", 2, 5);
    hook.nativePeer.hold("updates");
    assert.equal(hook.nativePeer.delete("r2", 1, 2).kind, "written");
    assert.equal(peer(), "abc ef");
    const before = hook.snapshot();
    assert.equal(pastePlain(surface.surface("r1"), "c d"), true);
    await flushed();
    assert.deepEqual(surface.at(view), ["r1", 5, 5]);
    assert.equal(app(), "abc def");
    const after = hook.snapshot();
    hook.nativePeer.deliver();
    await flushed();
    assert.equal(app(), "abc ef");
    assert.deepEqual(after, before);
    assert.deepEqual(hook.nativePeer.freshSnapshot("peer"), hook.read().app);
    for (const [command, text] of [["undoPeer", "abc def"], ["redoPeer", "abc ef"]]) {
      assert.equal(hook.nativePeer[command]().kind, "written");
      await flushed();
      assert.equal(app(), text);
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
    assert.equal(show.mock.callCount(), 0);
  });

  test(name + ": pasting an identical word within a joined member keeps Redo available", async t => {
    await enter(t, [{ id: "r1", audioText: "abc" }, { id: "r2", audioText: "def" }], joined, undefined, true);
    const view = surface.open(t);
    surface.caret(view, "r1", 0);
    const target = () => surface.surface("r1");
    assert.equal(pastePlain(target(), "X"), true);
    await flushed();
    assert.equal(app(), "Xabc def");
    assert.equal(press(target(), "z"), true);
    await flushed();
    assert.equal(app(), "abc def");
    surface.caret(view, "r1", 4, 7);
    const before = hook.snapshot();
    assert.equal(pastePlain(target(), "def"), true);
    await flushed();
    assert.deepEqual(surface.at(view), ["r1", 7, 7]);
    assert.deepEqual(hook.snapshot(), before);
    assert.equal(press(target(), "y"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["Xabc def", "Xabc def"]);
    assert.deepEqual(surface.at(view), ["r1", 1, 1]);
  });
}

test("Split: pasting the same joined words with different marks remains undoable", async t => {
  await enter(t, [{ id: "r1", audioText: "abc" }, { id: "r2", audioText: "def" }], joined, undefined, true);
  views.Split.caret(null, "r1", 2, 5);
  const { clipboard, transfer } = visualClipboard();
  clipboard.set("text/plain", "c d");
  clipboard.set("text/html", "<strong>c d</strong>");
  transfer(cell(), "paste");
  for (const key of [null, "z", "y"]) {
    if (key) assert.equal(press(cell(), key), true);
    await flushed();
    assert.equal(app(), key === "z" ? "abc def" : "ab<strong>c d</strong>ef");
    assert.deepEqual(views.Split.at(), ["r1", key === "z" ? 2 : 5, 5]);
    assert.deepEqual(hook.read().peer, hook.read().app);
  }
});

for (const backward of [true, false]) for (const across of [true, false]) {
  test("Split Audio copy while typing preserves selection " + JSON.stringify({ backward, across }), async t => {
    const rows = across ? [{ id: "r1", audioText: "See Red" }, { id: "r2", audioText: "Fox now" }]
      : [{ id: "r1", audioText: "See Red Fox now" }];
    const show = await enter(t, rows, across ? joined : undefined);
    views.Split.caret(null, "r1", 0);
    typeKeys(cell(), "X");
    const start = posToDom(cell(), 5), end = posToDom(cell(), 12);
    const [anchor, head] = backward ? [end, start] : [start, end];
    document.getSelection().setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
    if (across) assert.equal(hook.nativePeer.type("r1", 3, " more").kind, "written");
    const data = new Map();
    const event = new window.Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { setData: (type, value) => data.set(type, value) } });
    assert.equal(cell().dispatchEvent(event), false);
    assert.equal(data.get("text/plain"), "Red Fox");
    assert.equal(data.get("text/html"), "Red Fox");
    await flushed();
    const offset = across ? 10 : 5;
    const taken = readSelection(cell(), document.getSelection());
    assert.deepEqual([taken.anchor, taken.head], backward ? [offset + 7, offset] : [offset, offset + 7]);
    assert.equal(document.activeElement === cell(), true);
    assert.equal(app(), across ? "XSee more Red Fox now" : "XSee Red Fox now");
    assert.equal(peer(), app());
    assert.equal(press(cell(), "z"), true);
    await flushed();
    assert.equal(app(), across ? "See more Red Fox now" : "See Red Fox now");
    assert.equal(peer(), app());
    assert.deepEqual(show.mock.calls, []);
  });
}

for (const direction of ["Backward", "Forward"]) {
  test("Split: standalone keeps held " + direction + " deletions together", () => {
    adoptReplacement(migrateRows({ title: "Hold", rows: [{ id: "r1", audioText: "abcdefg" }] }));
    views.Split.caret(null, "r1", direction === "Backward" ? 4 : 2);
    for (const from of direction === "Backward" ? [3, 2] : [2, 2]) editSplitText(from, from + 1, "", direction);
    assert.equal(app(), "abefg");
    assert.equal(press(cell(), "z"), true);
    assert.equal(app(), "abcdefg");
    const start = direction === "Backward" ? 4 : 2;
    assert.deepEqual(cellSelection(cell()), { from: start, to: start });
    assert.equal(press(cell(), "y"), true);
    assert.equal(app(), "abefg");
    assert.deepEqual(cellSelection(cell()), { from: 2, to: 2 });
  });
}

test("Split: typing and erasing a letter leaves no undo step", () => {
  adoptReplacement(migrateRows({ title: "Correction", rows: [{ id: "r1", audioText: "abcdefg" }] }));
  views.Split.caret(null, "r1", 2);
  editSplitText(2, 2, "x");
  assert.equal(app(), "abxcdefg");
  editSplitText(2, 3, "");
  assert.equal(app(), "abcdefg");
  assert.equal(press(cell(), "z"), true);
  assert.equal(app(), "abcdefg");
});

for (const html of ["a<strong>b</strong>c", "a<br>c"]) {
  test("Split: forward Delete restores the caret before " + html + " in both modes", async t => {
    const rows = [{ id: "r1", audioText: html }];
    for (const native of [false, true]) {
      if (native) await enter(t, rows);
      else adoptReplacement(migrateRows({ title: "Delete", rows: structuredClone(rows) }));
      views.Split.caret(null, "r1", 1);
      if (!deleteIn(cell(), cell(), 1, 2, "Forward")) {
        cell().children[0].remove();
        setCellSelection(cell(), 1);
        cell().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentForward" }));
      }
      if (native) await flushed();
      assert.equal(app(), "ac");
      assert.equal(press(cell(), "z"), true);
      assert.equal(app(), html);
      assert.deepEqual(cellSelection(cell()), { from: 1, to: 1 });
      assert.equal(press(cell(), "y"), true);
      assert.equal(app(), "ac");
      assert.deepEqual(cellSelection(cell()), { from: 1, to: 1 });
    }
  });
}

const splitDeletionHistories = [
  ["Backspace then Delete", 3, ["abdefg", "abefg"], [
    () => editSplitText(2, 3, ""), () => editSplitText(2, 3, "", "Forward")
  ]],
  ["moving the caret between deletions", 4, ["abcefg", "acefg"], [
    () => editSplitText(3, 4, ""), () => {
      press(cell(), "ArrowLeft", { ctrlKey: false });
      setCellSelection(cell(), 2);
      editSplitText(1, 2, "");
    }
  ]],
  ["moving away and back between deletions", 4, ["abcefg", "abefg"], [
    () => editSplitText(3, 4, ""), () => {
      press(cell(), "ArrowLeft", { ctrlKey: false });
      setCellSelection(cell(), 2);
      press(cell(), "ArrowRight", { ctrlKey: false });
      setCellSelection(cell(), 3);
      editSplitText(2, 3, "");
    }
  ]],
  ["clicking away and back between deletions", 4, ["abcefg", "abefg"], [
    () => editSplitText(3, 4, ""), () => {
      for (const at of [2, 3]) {
        for (const type of ["pointerdown", "mousedown"]) cell().dispatchEvent(new window.MouseEvent(type, { bubbles: true, button: 0 }));
        setCellSelection(cell(), at);
      }
      editSplitText(2, 3, "");
    }
  ]],
  ["deleting a selection then pressing Backspace", 2, ["abefg", "aefg"], [
    () => { setCellSelection(cell(), 2, 4); editSplitText(2, 4, ""); }, () => editSplitText(1, 2, "")
  ]],
  ["Backspace, a typed letter, then Delete", 3, ["abdefg", "abxdefg", "abxefg"], [
    () => editSplitText(2, 3, ""), () => editSplitText(2, 2, "x"), () => editSplitText(3, 4, "", "Forward")
  ]],
  ["Find Replace between deletions", 3, ["abdefg", "abdXYg", "abXYg"], [
    () => editSplitText(2, 3, ""), t => {
      search(t, "ef", "XY");
      document.getElementById("find-replace").click();
    }, () => { views.Split.caret(null, "r1", 3); editSplitText(2, 3, ""); }
  ]]
];

for (const [name, offset, states, edits] of splitDeletionHistories) {
  test(`Split: ${name} undoes each action separately in both modes`, async t => {
    const initial = "abcdefg", rows = [{ id: "r1", audioText: initial }];
    for (const native of [false, true]) {
      if (native) await enter(t, rows);
      else adoptReplacement(migrateRows({ title: "Deletion history", rows: structuredClone(rows) }));
      views.Split.caret(null, "r1", offset);
      for (const [index, edit] of edits.entries()) {
        edit(t);
        if (native) await flushed();
        assert.equal(app(), states[index]);
      }
      const history = [initial, ...states.slice(0, -1)].reverse();
      for (const expected of history) {
        assert.equal(press(cell(), "z"), true);
        assert.equal(app(), expected);
      }
      for (const expected of states) {
        assert.equal(press(cell(), "y"), true);
        assert.equal(app(), expected);
      }
    }
  });
}

for (const all of [false, true]) test("Writer: Find replaces a phrase across beats once per match, all=" + all, async t => {
  const rows = [
    { id: "r1", audioText: "Red fox" }, { id: "r2", audioText: "jumps red", visualText: "Desk" },
    { id: "r3", audioText: "fox jumps", paragraphStart: true }
  ];
  await enter(t, rows);
  writer(t);
  const field = search(t, "fox jumps", "cat");
  assert.equal(document.getElementById("find-count").textContent, "1 of 2");
  document.getElementById(all ? "find-replace-all" : "find-replace").click();
  const words = () => hook.read().app.rows.map(row => row.audioText);
  assert.deepEqual(words(), ["Red cat", " red", all ? "cat" : "fox jumps"]);
  assert.equal(hook.read().app.rows[1].visualText, "Desk");
  await flushed();
  assert.deepEqual(hook.read().app, hook.read().peer);
  field.blur();
  assert.equal(press(document.body, "z"), true);
  assert.deepEqual(words(), rows.map(row => row.audioText));
  assert.equal(press(document.activeElement, "y"), true);
  assert.deepEqual(words(), ["Red cat", " red", all ? "cat" : "fox jumps"]);
});

test("Writer: Find replaces across an empty beat without editing its Visual", async t => {
  await enter(t, [{ id: "r1", audioText: "Red fox" }, { id: "r2", audioText: "", visualText: "Desk" },
    { id: "r3", audioText: "jumps" }]);
  writer(t);
  search(t, "fox jumps", "cat");
  assert.equal(document.getElementById("find-count").textContent, "1 of 1");
  document.getElementById("find-replace").click();
  await flushed();
  const { app, peer } = hook.read();
  assert.deepEqual(app.rows.map(row => row.audioText), ["Red cat", "", ""]);
  assert.equal(app.rows[1].visualText, "Desk");
  assert.deepEqual(app, peer);
});

test("Writer: Find skips an entire cross-beat match when a peer inserts at its seam", async t => {
  await enter(t, [{ id: "r1", audioText: "Red fox" }, { id: "r2", audioText: "jumps" },
    { id: "r3", audioText: "fox jumps", paragraphStart: true }]);
  writer(t);
  search(t, "fox jumps", "cat");
  assert.equal(hook.nativePeer.type("r2", 0, "also ").kind, "written");
  document.getElementById("find-replace-all").click();
  await flushed();
  assert.deepEqual(hook.read().app.rows.map(row => row.audioText), ["Red fox", "also jumps", "cat"]);
  assert.deepEqual(hook.read().app, hook.read().peer);
});

test("Writer: Find replaces heading and narration matches in one undo step", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "cup" }], null, [{ id: "s1", name: "cup cup", firstSceneId: "r1" }]);
  writer(t);
  const field = search(t, "cup", "mug");
  assert.equal(document.getElementById("find-count").textContent, "1 of 3");
  document.getElementById("find-replace-all").click();
  assert.equal(app(), "mug");
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Replaced 3 matches", "ok"]]);
  const heading = () => hook.read().app.sections[0].name;
  assert.equal(heading(), "mug mug");
  await flushed();
  assert.deepEqual(hook.read().app, hook.read().peer);
  field.blur();
  assert.equal(press(document.body, "z"), true);
  assert.equal(app(), "cup");
  assert.equal(heading(), "cup cup");
  field.dispatchEvent(new window.Event("input", { bubbles: true }));
  document.getElementById("find-replace").click();
  assert.equal(heading(), "mug cup");
  field.blur();
  assert.equal(press(document.body, "z"), true);
  assert.equal(heading(), "cup cup");
  assert.equal(document.getSelection().toString(), "cup");
  assert.equal(press(document.activeElement, "y"), true);
  assert.equal(heading(), "mug cup");
  assert.equal(document.getSelection().focusOffset, 3);
});

test("Split: Find bulk tags eligible Visual mentions in one shared undo step", async t => {
  const show = await enter(t, [
    { id: "r1", audioText: "cup", visualText: "Cup <strong>cu</strong>p cups" },
    { id: "r2", audioText: "Hello", visualText: '<a href="https://example.com/">cup</a> cup' }
  ]);
  search(t, "cup", "mug");
  document.getElementById("find-tag").click();
  assert.equal(document.getElementById("find-tag-row").hidden, false);
  assert.match(document.getElementById("find-tag-ask").textContent, /^Tag 3 mentions of cup as Prop\?/);
  const before = hook.read().app.rows.map(row => row.visualText);
  document.getElementById("find-tag-go").click();
  assert.equal(document.getElementById("find-tag-row").hidden, true);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [["Tagged 3 as Prop · 1 skipped", "ok"]]);
  const after = hook.read().app;
  assert.deepEqual(after.rows.map(row => row.audioText), ["cup", "Hello"]);
  assert.deepEqual(after.productionTags.map(tag => [tag.cat, tag.name]), [["prop", "cup"]]);
  assert.match(after.rows[0].visualText, /data-tag-name="cup" contenteditable="false"><strong>cu<\/strong>p<\/span> cups/);
  await flushed();
  assert.deepEqual(hook.read().peer, after);
  document.activeElement.blur();
  assert.equal(press(document.body, "z"), true);
  await flushed();
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(hook.read().app.rows.map(row => row.visualText), before);
  assert.deepEqual(hook.read().app.productionTags, after.productionTags);
  assert.equal(press(document.body, "y"), true);
  await flushed();
  assert.deepEqual(hook.read().app, after);
  assert.deepEqual(hook.read().peer, after);
});

test("Split Find skips an interrupted word and replaces the highlighted match without removing its picture", async t => {
  const ref = { sha256: "a".repeat(64), width: 10, height: 10, mime: "image/png" };
  await enter(t, [{ id: "r1", audioText: "cup cup" }], native => {
    const at = native.commands.anchorText({ beat: "r1", cell: "narration" }, 2);
    assert.equal(at.kind, "anchored");
    assert.equal(native.commands.replaceText(at.range, [{ atom: "image", ref, text: "", marks: {} }]).kind, "written");
  });
  assert.ok(cell().querySelector("img"));
  const highlights = new Map();
  class Highlight {
    constructor(range) { this.range = range; }
  }
  const original = [window.CSS?.highlights, window.Highlight, globalThis.Highlight];
  window.CSS.highlights = highlights;
  window.Highlight = globalThis.Highlight = Highlight;
  t.after(() => { [window.CSS.highlights, window.Highlight, globalThis.Highlight] = original; });
  search(t, "cup", "mug");
  assert.equal(document.getElementById("find-count").textContent, "1 of 1");
  assert.equal(highlights.get("splitpage-find-match")?.range.toString(), "cup");
  assert.equal(highlights.get("splitpage-find-match")?.range.startOffset, 2);
  document.getElementById("find-replace").click();
  await Promise.resolve();
  assert.equal(cell().textContent, "cup mug");
  assert.ok(cell().querySelector("img"));
  assert.deepEqual(hook.read().app, hook.read().peer);
});

const findMedia = [
  ["a picture", '<img class="comment-img" data-blob="' + "a".repeat(64) + '" data-w="10" data-h="10" data-mime="image/png">',
    { atom: "image", ref: { sha256: "a".repeat(64), width: 10, height: 10, mime: "image/png" }, text: "", marks: {} }],
  ["a video card", sanitizeHtml('<a class="video-embed-card" href="https://youtu.be/abc" contenteditable="false">Watch</a>'),
    { atom: "video", href: "https://youtu.be/abc", host: "youtu.be", text: "", marks: {} }]
];

const pictureLayouts = [
  ["inside the first word", 2, ["cu", "p mug"], ["cu", "p mug"]],
  ["before the first word", 0, ["", "mug cup"], ["", "mug mug"]],
  ["after the first word", 3, ["mug", " cup"], ["mug", " mug"]]
];

for (const [media, PICTURE, run] of findMedia) for (const [where, offset, replaced, all] of pictureLayouts) for (const every of [false, true]) {
  test(`Split Find ${every ? "Replace all" : "Replace"} with ${media} ${where} keeps it, standalone and shared alike, and Undo restores it`, async t => {
    const results = [];
    for (const native of [false, true]) {
      if (native) {
        await enter(t, [{ id: "r1", audioText: "cup cup" }], session => {
          const at = session.commands.anchorText({ beat: "r1", cell: "narration" }, offset);
          assert.equal(at.kind, "anchored");
          assert.equal(session.commands.replaceText(at.range, [run]).kind, "written");
        });
      } else {
        adoptReplacement(migrateRows({ title: "Media", rows: [{ id: "r1", audioText: "cup cup" }] }));
        cell().focus();
        cell().innerHTML = "cup cup".slice(0, offset) + PICTURE + "cup cup".slice(offset);
        cell().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "" }));
        breakUndoGroup();
      }
      const before = app();
      assert.equal(before, "cup cup".slice(0, offset) + PICTURE + "cup cup".slice(offset));
      const field = search(t, "cup", "mug");
      document.getElementById(every ? "find-replace-all" : "find-replace").click();
      await Promise.resolve();
      const [head, tail] = every ? all : replaced;
      assert.equal(app(), head + PICTURE + tail);
      results.push(app());
      if (native) assert.deepEqual(hook.read().app, hook.read().peer);
      field.blur();
      assert.equal(press(document.body, "z"), true);
      await Promise.resolve();
      assert.equal(app(), before);
      if (native) assert.deepEqual(hook.read().app, hook.read().peer);
      document.getElementById("find-close").click();
      if (native) assert.deepEqual(hook.leave(), { ok: true });
    }
    assert.equal(results[0], results[1]);
  });
}

for (const unjoin of [true, false]) test("Split: a link in a later Visual checks its joined row, unjoin " + unjoin, async t => {
  const show = await enter(t, [{ id: "r1", audioText: "First", visualText: "See Red" }, { id: "r2", audioText: "Second", visualText: "Fox now" }], joined);
  const visual = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
  visual().focus();
  setCellSelection(visual(), 9, 11);
  const wrap = visual().closest(".field-wrap");
  const input = openLink(wrap);
  input.value = "example.org/script";
  if (unjoin) assert.equal(hook.nativePeer.unjoin("r2").kind, "written");
  await flushed();
  const before = hook.read();
  press(input, "Enter", { ctrlKey: false });
  await flushed();
  if (unjoin) {
    assert.deepEqual(hook.read(), before);
    assert.equal(show.mock.calls.length, 1);
    return;
  }
  const linked = 'See Red<br>F<a href="https://example.org/script" target="_blank" rel="noopener">ox</a> now';
  assert.equal(hook.read().app.rows[0].visualText, linked);
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(cellSelection(visual()), { from: 11, to: 11 });
  assert.equal(press(visual(), "z"), true);
  await flushed();
  assert.deepEqual(hook.read().app, before.app);
  assert.deepEqual(cellSelection(visual()), { from: 9, to: 11 });
  assert.equal(press(visual(), "y"), true);
  await flushed();
  assert.equal(hook.read().app.rows[0].visualText, linked);
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(cellSelection(visual()), { from: 11, to: 11 });
  assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
});

test("Split: links across a joined Visual retain the line break", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "First", visualText: "See Red" }, { id: "r2", audioText: "Second", visualText: "Fox now" }], joined);
  const visual = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="visualText"]');
  visual().focus();
  setCellSelection(visual(), 4, 11);
  const wrap = visual().closest(".field-wrap");
  const input = openLink(wrap);
  input.value = "example.org/script";
  assert.equal(press(input, "Enter", { ctrlKey: false }), true);
  await flushed();
  const linked = text => '<a href="https://example.org/script" target="_blank" rel="noopener">' + text + '</a>';
  const expected = "See " + linked("Red") + "<br>" + linked("Fox") + " now";
  assert.equal(hook.read().app.rows[0].visualText, expected);
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(cellSelection(visual()), { from: 11, to: 11 });
  assert.equal(press(visual(), "z"), true);
  await flushed();
  assert.equal(hook.read().app.rows[0].visualText, "See Red<br>Fox now");
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(cellSelection(visual()), { from: 4, to: 11 });
  assert.equal(press(visual(), "y"), true);
  await flushed();
  assert.equal(hook.read().app.rows[0].visualText, expected);
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
});

for (const [name, kind] of Object.entries(views)) {
  test(name + ": bold across a Visual join handles mixed formatting and restores the original marks", async t => {
    const rows = [{ id: "r1", audioText: "One", visualText: "See <strong>Red</strong>" }, { id: "r2", audioText: "Two", visualText: "Fox now" }];
    const show = await enter(t, rows, joined), view = kind.open(t);
    if (name === "Writer") view.flow.openVisual("r1");
    const visual = () => document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
      : '#rows .cell-editable[data-id="r1"][data-field="visualText"]');
    visual().focus();
    setCellSelection(visual(), 4, 11);
    const start = hook.read().app.rows[0].visualText;
    const bold = "See <strong>Red</strong><br><strong>Fox</strong> now";
    const plain = "See Red<br>Fox now";
    for (const [command, expected] of [["b", bold], ["b", plain], ["z", bold], ["z", start], ["y", bold], ["y", plain]]) {
      assert.equal(press(visual(), command), true);
      await flushed();
      assert.equal(hook.read().app.rows[0].visualText, expected);
      assert.deepEqual(hook.read().app, hook.read().peer);
      assert.deepEqual(cellSelection(visual()), { from: 4, to: 11 });
    }
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  for (const [key, tag] of [["b", "strong"], ["i", "em"], ["u", "u"]]) {
    for (const [glue, upgraded] of [["", false], [" / ", false], [" / ", true]]) test(name + ": toggle " + tag + " across a joined selection with " + JSON.stringify(glue) + (upgraded ? " after upgrade" : ""), async t => {
      const show = await enter(t, [{ id: "r1", audioText: "See Red" }, { id: "r2", audioText: "Fox now" }],
        native => assert.equal(native.commands.joinRow("r2", "r1", glue).kind, "written"), undefined, upgraded);
      const view = kind.open(t), end = 10 + glue.length;
      kind.caret(view, "r1", 4, end);
      const mark = text => "<" + tag + ">" + text + "</" + tag + ">";
      const marked = "See " + (glue && !upgraded ? mark("Red") + glue + mark("Fox") : mark("Red" + glue + "Fox")) + " now";
      const plain = "See Red" + glue + "Fox now";
      for (const [command, expected] of [[key, marked], [key, plain], ["z", marked], ["z", plain], ["y", marked], ["y", plain]]) {
        assert.equal(press(kind.surface(), command), true);
        await flushed();
        assert.deepEqual([app(), peer()], [expected, expected]);
        assert.deepEqual(kind.at(view), ["r1", 4, end]);
      }
      assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
    });
  }

  for (const action of ["apply", "prefix", "cancel", "unjoin"]) test(name + ": link inside a later joined beat after " + action, async t => {
    const show = await enter(t, [{ id: "r1", audioText: "See Red" }, { id: "r2", audioText: "Fox now" }], joined);
    const view = kind.open(t);
    kind.caret(view, "r1", 9, 11);
    const start = posToDom(kind.host("r1"), 9), end = posToDom(kind.host("r1"), 11);
    document.getSelection().setBaseAndExtent(end.node, end.offset, start.node, start.offset);
    const wrap = name === "Writer" ? document.querySelector(".writer-bar") : kind.surface().closest(".field-wrap");
    const input = openLink(wrap);
    input.value = "example.org/script";
    const prefix = action === "prefix" ? "Now " : "";
    if (prefix) assert.equal(hook.nativePeer.type("r1", 0, prefix).kind, "written");
    if (action === "unjoin") assert.equal(hook.nativePeer.unjoin("r2").kind, "written");
    await flushed();
    const before = hook.read();
    press(input, action === "cancel" ? "Escape" : "Enter", { ctrlKey: false });
    await flushed();
    if (action === "unjoin") {
      assert.deepEqual(hook.read(), before);
      assert.equal(show.mock.calls.length, 1);
      return;
    }
    const at = () => {
      assert.equal(document.activeElement === kind.surface(), true);
      const { anchor, head } = readSelection(kind.host("r1"), document.getSelection());
      return [anchor, head];
    };
    const last = 11 + prefix.length;
    if (action === "cancel") {
      assert.deepEqual(hook.read(), before);
      assert.deepEqual(at(), [11, 9]);
    } else {
      const linked = prefix + 'See Red F<a href="https://example.org/script" target="_blank" rel="noopener">ox</a> now';
      assert.deepEqual([app(), peer()], [linked, linked]);
      assert.deepEqual(at(), [last, last]);
      assert.equal(document.getSelection().anchorNode.parentElement.closest("a") === null, true);
      assert.equal(press(kind.surface(), "z"), true);
      await flushed();
      assert.deepEqual(hook.read().app, before.app);
      assert.deepEqual(hook.read().peer, before.peer);
      assert.deepEqual(at(), [last, last - 2]);
      assert.equal(press(kind.surface(), "y"), true);
      await flushed();
      assert.deepEqual([app(), peer()], [linked, linked]);
      assert.deepEqual(at(), [last, last]);
    }
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  for (const [glue, upgraded] of [["", false], [" ", false], [" ", true]]) test(name + ": add a link across joined words with separator " + JSON.stringify(glue) + (upgraded ? " after upgrade" : ""), async t => {
    const show = await enter(t, [{ id: "r1", audioText: "See Red" }, { id: "r2", audioText: "Fox now" }],
      native => assert.equal(native.commands.joinRow("r2", "r1", glue).kind, "written"), undefined, upgraded);
    const view = kind.open(t), end = 10 + glue.length;
    const original = "See Red" + glue + "Fox now";
    assert.equal(app(), original);
    kind.caret(view, "r1", 4, end);
    const wrap = name === "Writer" ? document.querySelector(".writer-bar") : kind.surface().closest(".field-wrap");
    const input = openLink(wrap);
    input.value = "example.org/script";
    assert.equal(press(input, "Enter", { ctrlKey: false }), true);
    await flushed();
    assert.equal(app(), peer());
    const box = document.createElement("div");
    box.innerHTML = app();
    assert.equal(box.textContent, original);
    const words = [...box.querySelectorAll('a[href="https://example.org/script"]')].map(node => node.textContent);
    assert.deepEqual(words, glue && !upgraded ? ["Red", "Fox"] : ["Red" + glue + "Fox"]);
    assert.deepEqual(kind.at(view), ["r1", end, end]);
    const linked = app();
    assert.equal(press(kind.surface(), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [original, original]);
    assert.deepEqual(kind.at(view), ["r1", 4, end]);
    assert.equal(press(kind.surface(), "y"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [linked, linked]);
    assert.deepEqual(kind.at(view), ["r1", end, end]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  for (const action of ["prefix", "unjoin", "insert", "cancel"]) test(name + ": joined link selection after " + action, async t => {
    const show = await enter(t, [{ id: "r1", audioText: "See Red" }, { id: "r2", audioText: "Fox now" }], joined);
    const view = kind.open(t);
    kind.caret(view, "r1", 4, 11);
    const wrap = name === "Writer" ? document.querySelector(".writer-bar") : kind.surface().closest(".field-wrap");
    const input = openLink(wrap);
    input.value = "example.org/script";
    if (action === "prefix") assert.equal(hook.nativePeer.type("r1", 0, "Now ").kind, "written");
    if (action === "unjoin") assert.equal(hook.nativePeer.unjoin("r2").kind, "written");
    if (action === "insert") assert.equal(hook.nativePeer.type("r2", 1, "X").kind, "written");
    await flushed();
    const before = hook.read();
    press(input, action === "cancel" ? "Escape" : "Enter", { ctrlKey: false });
    await flushed();
    if (action === "prefix") {
      assert.equal(app(), peer());
      assert.match(app(), /^Now See <a .*Red.*Fox.*<\/a> now$/);
      assert.deepEqual(kind.at(view), ["r1", 15, 15]);
      assert.equal(press(kind.surface(), "z"), true);
      await flushed();
      assert.equal(app(), "Now See Red Fox now");
      assert.deepEqual(kind.at(view), ["r1", 8, 15]);
    } else {
      assert.deepEqual(hook.read(), before);
      if (action === "cancel") assert.deepEqual(kind.at(view), ["r1", 4, 11]);
    }
    if (action === "prefix" || action === "cancel") assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  test(name + ": the link popover applies a link to the selected text and undo removes it", async t => {
    const show = await enter(t), view = kind.open(t);
    kind.caret(view, "r1", 1, 4);
    const wrap = name === "Writer" ? document.querySelector(".writer-bar") : kind.surface().closest(".field-wrap");
    wrap.querySelector('[data-cmd="link"]').click();
    const popover = wrap.querySelector(".link-popover"), input = popover.querySelector("input");
    assert.equal(popover.hidden, false);
    assert.equal(document.activeElement, input);
    input.value = "example.org/script";
    assert.equal(press(input, "Enter", { ctrlKey: false }), true);
    await flushed();
    const linked = 'H<a href="https://example.org/script" target="_blank" rel="noopener">ell</a>o';
    assert.deepEqual([app(), peer()], [linked, linked]);
    assert.deepEqual(kind.at(view), ["r1", 4, 4]);
    assert.equal(press(kind.surface(), "z"), true);
    await flushed();
    assert.deepEqual([app(), peer()], ["Hello", "Hello"]);
    assert.deepEqual(kind.at(view), ["r1", 1, 4]);
    assert.equal(press(kind.surface(), "y"), true);
    await flushed();
    assert.deepEqual([app(), peer()], [linked, linked]);
    assert.deepEqual(kind.at(view), ["r1", 4, 4]);
    assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  });

  for (const shared of [false, true]) for (const delayed of [false, true]) for (const visual of [false, true]) {
    test(name + ": Undo restores the typed word after autocorrection " + JSON.stringify({ shared, delayed, visual }), async t => {
      const field = visual ? "visualText" : "audioText";
      adoptReplacement(migrateRows({ title: "Correction", rows: [{ id: "r1", audioText: "Line", [field]: "Say " }] }));
      if (shared) {
        assert.deepEqual(await hook.enter(), { ok: true });
        t.after(cleanSession);
      }
      const view = kind.open(t);
      if (visual && name === "Writer") view.flow.openVisual("r1");
      const host = () => visual ? document.querySelector(name === "Writer" ? ".wr-flow-visual-text"
        : '#rows .cell-editable[data-id="r1"][data-field="visualText"]') : kind.host("r1");
      const target = () => visual ? host() : kind.surface();
      const caret = at => {
        if (!visual) kind.caret(view, "r1", at);
        else { host().focus(); setCellSelection(host(), at); }
      };
      function input(inputType, data, from, to) {
        const start = posToDom(host(), from), end = posToDom(host(), to), range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data });
        Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
        if (!target().dispatchEvent(event)) return;
        assert.equal(shared, false);
        const text = host().textContent;
        host().textContent = text.slice(0, from) + data + text.slice(to);
        caret(from + data.length);
        host().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType, data }));
      }
      caret(4);
      for (const [index, letter] of [..."teh"].entries()) input("insertText", letter, 4 + index, 4 + index);
      if (delayed) await flushed();
      assert.equal(host().textContent, "Say teh");
      input("insertReplacementText", "the", 4, 7);
      input("insertText", "!", 7, 7);
      for (const [key, expected] of [["", "Say the!"], ["z", "Say the"], ["z", "Say teh"], ["y", "Say the"], ["y", "Say the!"]]) {
        if (key) assert.equal(press(target(), key), true);
        await flushed();
        assert.equal(hook.read().app.rows[0][field], expected);
        if (shared) assert.equal(hook.read().peer.rows[0][field], expected);
      }
    });
  }
}
