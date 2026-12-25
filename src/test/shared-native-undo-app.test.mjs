import assert from "node:assert/strict";
import { test } from "node:test";
import { assignWriterVisual, flushed, press, root, hook, markdownEnter, enter, writer, nativeBytes, rejoinedWriter, pastePlain, beat, app, typeKeys, PENDING, peer, cell, joined, visualClipboard, views } from "./_shared-native-undo.mjs";
import { adoptReplacement } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { cellSelection, setCellSelection } from "../features/common/cell-selection.ts";
import { posToDom, readSelection } from "../features/common/cell-dom.ts";
import { convertJoinHead } from "../adapters/collab/native/convert-joins.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { beforeInput, cleanSession, compose } from "./_native-input.mjs";

async function nestedVisuals(t, shared, words) {
  const rows = words.map((audioText, i) => ({ id: "r" + (i + 1), audioText }));
  if (shared) await enter(t, rows, undefined, undefined, true);
  else adoptReplacement(migrateRows({ schema: 2, title: "Split", rows }));
  const view = writer(t);
  const select = (index, from, to = from) => {
    root().focus();
    view.caret(hook.read().app.rows[index].id, from, to);
  };
  const join = async index => {
    select(index, 0);
    assert.equal(press(root(), "Backspace", { ctrlKey: false, altKey: true }), true);
    await flushed();
  };
  const check = expected => {
    const { app, peer } = hook.read();
    assert.deepEqual(app.rows.map(row => [row.audioText, row.visualText || ""]), expected);
    if (shared) assert.deepEqual(app, peer);
  };
  return { view, select, join, check };
}

for (const shared of [false, true]) test("Writer: Enter inside nested rejoined Visuals preserves both spaces, shared=" + shared, async t => {
  const { view, select, join, check } = await nestedVisuals(t, shared, ["abc", "def"]);
  const first = async label => {
    select(0, 0, 1);
    assignWriterVisual(label);
    await flushed();
  };
  await first("First");
  select(0, 0);
  assert.equal(press(root(), "ArrowDown", { altKey: true, ctrlKey: false }), true);
  await flushed();
  await first("Desk");
  await join(2);
  await join(1);
  await first("Top");
  await join(1);
  const visual = "Top<br>Desk<br>First", before = [["b  c a", visual], ["def", ""]];
  check(before);
  const id = hook.read().app.rows[0].id;
  select(0, 1);
  markdownEnter();
  await flushed();
  const after = [["b", visual], ["  c a", ""], ["def", ""]];
  check(after);
  const tail = hook.read().app.rows[1].id;
  assert.deepEqual(view.at(), [tail, 0, 0]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  check(before);
  assert.deepEqual(view.at(), [id, 1, 1]);
  assert.equal(press(root(), "y"), true);
  await flushed();
  check(after);
  assert.deepEqual(view.at(), [tail, 0, 0]);
});

for (const shared of [false, true]) test("Writer: rejoin after nested Visuals keeps the following split rows intact, shared=" + shared, async t => {
  const { view, select, join, check } = await nestedVisuals(t, shared, ["abc", "def", "ghi"]);
  await join(1);
  await join(1);
  check([["abc def ghi", ""]]);
  select(0, 5);
  markdownEnter();
  await flushed();
  select(1, 1);
  markdownEnter();
  await flushed();
  select(0, 0, 2);
  assignWriterVisual("Left");
  await flushed();
  select(0, 0, 1);
  assignWriterVisual("Right");
  await flushed();
  const tail = [["e", ""], ["f ghi", ""]];
  const before = [["a", "Right"], ["b", "Left"], ["c d", ""], ...tail];
  const after = [["a", "Right"], ["b c d", "Left"], ...tail];
  check(before);
  const id = hook.read().app.rows[1].id;
  await join(2);
  check(after);
  assert.deepEqual(view.at(), [id, 2, 2]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  check(before);
  assert.equal(press(root(), "y"), true);
  await flushed();
  check(after);
  assert.deepEqual(view.at(), [id, 2, 2]);
});

for (const shared of [false, true]) for (const from of [0, 1]) test(`Writer: a nested Visual from ${from} stays above its rejoined owner, shared=${shared}`, async t => {
  const { view, select, join, check } = await nestedVisuals(t, shared, ["def", "abc"]);
  select(0, 0, 2);
  assignWriterVisual("Desk");
  await join(2);
  select(1, 2, 4);
  assignWriterVisual("Lamp");
  await join(1);
  const tail = [["ab", "Lamp"], ["c", ""]];
  check([["de f ", "Desk"], ...tail]);
  select(0, 0, 4);
  assignWriterVisual("First");
  await flushed();
  const before = [["de f", "First"], [" ", "Desk"], ...tail];
  const upper = from === 0 ? [["de", "Next"], [" f", "First"]] : [["d", "First"], ["e", "Next"], [" f", ""]];
  const after = [...upper, [" ", "Desk"], ...tail];
  check(before);
  const id = hook.read().app.rows[0].id;
  select(0, 2, from);
  assignWriterVisual("Next");
  await flushed();
  check(after);
  root().focus();
  assert.equal(press(root(), "z"), true);
  await flushed();
  check(before);
  assert.deepEqual(view.at(), [id, 2, from]);
  assert.equal(press(root(), "y"), true);
  await flushed();
  check(after);
});

for (const shared of [false, true]) test("Writer: rejoining two nested Visuals keeps both spaces and the following row, shared=" + shared, async t => {
  const { view, select, join, check } = await nestedVisuals(t, shared, ["abc", "def", "ghi"]);
  await join(2);
  await join(1);
  select(0, 1);
  markdownEnter();
  await flushed();
  select(1, 0, 2);
  assignWriterVisual("Desk");
  await join(2);
  select(1, 4);
  markdownEnter();
  await flushed();
  select(1, 0, 1);
  assignWriterVisual("Lamp");
  await flushed();
  const before = [["a", ""], ["b", "Lamp"], ["c  ", "Desk"], ["def ghi", ""]];
  const after = [["a", ""], ["b c  ", "Lamp<br>Desk"], ["def ghi", ""]];
  check(before);
  const id = hook.read().app.rows[1].id;
  await join(2);
  check(after);
  assert.deepEqual(view.at(), [id, 2, 2]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  check(before);
  assert.equal(press(root(), "y"), true);
  await flushed();
  check(after);
  assert.deepEqual(view.at(), [id, 2, 2]);
});

for (const shared of [false, true]) test("Writer: joining the second Visual back leaves the first above it, shared=" + shared, async t => {
  const { view, select, join, check } = await nestedVisuals(t, shared, ["abc", "def", "ghi"]);
  await join(2);
  await join(1);
  select(0, 4, 5);
  assignWriterVisual("Desk");
  await join(1);
  check([["abc d", "Desk"], ["ef ghi", ""]]);
  select(0, 0, 3);
  assignWriterVisual("Lamp");
  await flushed();
  select(1, 0, 1);
  assignWriterVisual("Next");
  await flushed();
  const before = [["abc", "Lamp"], [" ", "Next"], ["d", "Desk"], ["ef ghi", ""]];
  const after = [["abc", "Lamp"], [" d", "Next<br>Desk"], ["ef ghi", ""]];
  check(before);
  const id = hook.read().app.rows[1].id;
  await join(2);
  check(after);
  assert.deepEqual(view.at(), [id, 1, 1]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  check(before);
  assert.equal(press(root(), "y"), true);
  await flushed();
  check(after);
  assert.deepEqual(view.at(), [id, 1, 1]);
});

for (const shared of [false, true]) test("Writer: assigning across a split and rejoin keeps both separators selected, shared=" + shared, async t => {
  const { view, select, join, check } = await nestedVisuals(t, shared, ["abc", "def", "ghi"]);
  await join(2);
  select(1, 1);
  markdownEnter();
  await flushed();
  await join(2);
  await join(1);
  select(0, 1, 2);
  assignWriterVisual("First");
  await flushed();
  const before = [["a", ""], ["b", "First"], ["c d ef ghi", ""]];
  const after = [["a", ""], ["b", "First"], ["c", ""], [" d ", "Next"], ["ef ghi", ""]];
  check(before);
  const original = hook.read().app.rows[2].id;
  select(2, 4, 1);
  assignWriterVisual("Next");
  await flushed();
  check(after);
  const assigned = hook.read().app.rows[3].id;
  root().focus();
  assert.deepEqual(view.at(), [assigned, 0, 3]);
  assert.equal(press(root(), "z"), true);
  await flushed();
  check(before);
  assert.deepEqual(view.at(), [original, 4, 1]);
  assert.equal(press(root(), "y"), true);
  await flushed();
  check(after);
  assert.deepEqual(view.at(), [assigned, 0, 3]);
});

test("Writer: multiline paste across a rejoin restores the backwards selection in one Undo", async t => {
  const { view, id, before, visuals, check } = await rejoinedWriter(t);
  view.caret(id, 9, 1);
  assert.equal(pastePlain(root(), "one\r\n\r\ntwo"), true);
  const last = hook.read().app.rows.at(-1).id;
  const after = [["aone", visuals], ["tworeef", ""]];
  await check(after, [last, 3, 3]);
  assert.equal(press(root(), "z"), true);
  await check(before, [id, 9, 1]);
  assert.equal(press(root(), "y"), true);
  await check(after, [last, 3, 3]);
});

for (const [from, to] of [[0, 1], [9, 1], [9, 13]]) {
  test("Writer: assigning another Visual after a rejoin restores the directed selection " + from + " to " + to, async t => {
    const { view, id, before, visuals, check } = await rejoinedWriter(t);
    view.caret(id, from, to);
    assignWriterVisual("Again");
    const created = hook.read().app.rows.find(row => row.visualText === "Again").id;
    const after = from === 0 ? [["a", "Again"], ["bc / dhereef", visuals]] :
      to === 1 ? [["a", visuals], ["bc / dhe", "Again"], ["reef", ""]] : [["abc / dhe", visuals], ["reef", "Again"]];
    await check(after, [created, 0, Math.abs(to - from)]);
    root().focus();
    assert.equal(press(root(), "z"), true);
    await check(before, [id, from, to]);
    assert.equal(press(root(), "y"), true);
    await check(after, [created, 0, Math.abs(to - from)]);
  });
}

for (const [from, to, expected] of [
  [0, 3, [["ab ", "Desk"], ["/ cd", ""]]],
  [0, 6, [["ab / c", "Desk"], ["d", ""]]],
  [6, 1, [["a", ""], ["b / c", "Desk"], ["d", ""]]]
]) test("Writer assigns a Visual on upgraded joined words " + from + " to " + to, async t => {
  const doc = migrateRows({ schema: 2, title: "Joined", rows: [{ id: "r1", audioText: "ab" }, { id: "r2", audioText: "cd" }] });
  adoptReplacement(doc);
  const source = nativeBytes(doc, native => assert.equal(native.commands.joinRow("r2", "r1", " / ").kind, "written"));
  const show = t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook.enterFrom(convertJoinHead(source).state), { ok: true });
  t.after(cleanSession);
  const view = writer(t);
  view.caret("r1", from, to);
  assignWriterVisual("Desk");
  async function check(words, selection) {
    await Promise.resolve();
    const { app, peer } = hook.read();
    assert.deepEqual(app, peer);
    assert.deepEqual(app.rows.map(row => [row.audioText, row.visualText || ""]), words);
    assert.deepEqual(view.at(), selection);
    assert.equal(show.mock.callCount(), 0);
  }
  const id = hook.read().app.rows.find(row => row.visualText === "Desk").id;
  await check(expected, [id, 0, Math.abs(to - from)]);
  root().focus();
  press(root(), "z");
  await check([["ab / cd", ""]], ["r1", from, to]);
  press(root(), "y");
  await check(expected, [id, 0, Math.abs(to - from)]);
});

function typeMarkdown(text) {
  for (const key of text) {
    const input = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: key });
    Object.defineProperty(input, "getTargetRanges", { value: () => [] });
    if (!root().dispatchEvent(input)) continue;
    const selection = document.getSelection(), range = selection.getRangeAt(0);
    const inserted = document.createTextNode(key);
    range.deleteContents();
    range.insertNode(inserted);
    selection.setBaseAndExtent(inserted, key.length, inserted, key.length);
    root().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: key }));
  }
}

function markdownSnapshot() {
  const { rows, sections } = hook.read().app;
  const selection = document.getSelection();
  const point = selection.focusNode?.parentElement?.closest(".wr-beat");
  assert.ok(point && document.activeElement === root());
  const { anchor, head } = readSelection(point, selection);
  const original = id => /^r[12]$/.test(id) ? id : "new";
  return {
    rows: rows.map(row => [original(row.id), row.audioText ?? "", row.visualText ?? "", row.paragraphStart === true]),
    headings: (sections ?? []).map(({ name, firstSceneId }) => [name, rows.findIndex(row => row.id === firstSceneId)]),
    caret: [rows.findIndex(row => row.id === point.dataset.id), { anchor, head }]
  };
}

test("Writer: a committed composition arms a Markdown heading in either mode", async t => {
  const rows = [{ id: "r1", audioText: "Intro", visualText: "Desk" }];
  for (const native of [false, true]) {
    if (native) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows) }));
    const view = writer(t);
    view.caret("r1", 0);
    compose(root(), "start", "");
    if (!native) {
      beat().firstChild.insertData(0, "# ");
      window.getSelection().collapse(beat().firstChild, 2);
      beat().dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", data: "# ", isComposing: true }));
    }
    assert.equal(beat().classList.contains("is-pending-heading"), false);
    compose(root(), "end", "# ");
    assert.equal(beat().classList.contains("is-pending-heading"), true);
    view.caret("r1", 7);
    assert.equal(markdownEnter(), true);
    assert.deepEqual(markdownSnapshot(), {
      rows: [["r1", "", "Desk", false]], headings: [["Intro", 0]], caret: [0, { anchor: 0, head: 0 }]
    });
    if (native) {
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
    writerControls().closeWriter();
  }
});

test("Writer: Escape flushes typing and finalizes a pending Markdown heading in either mode", async t => {
  const rows = [{ id: "r1", audioText: "Intro", visualText: "Desk" }];
  for (const native of [false, true]) {
    if (native) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows) }));
    const view = writer(t);
    view.caret("r1", 0);
    typeMarkdown("# ");
    view.caret("r1", 7);
    typeMarkdown("!");
    press(root(), "Escape", { ctrlKey: false });
    assert.equal(writerControls().writerFlowControl(), null);
    assert.equal(hook.read().app.sections?.[0]?.name, "Intro!");
    assert.equal(app(), "");
    if (native) {
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
  }
});

test("Writer: a Markdown candidate waits for mouseup and is styled and rearmed after undo in either mode", async t => {
  const rows = [{ id: "r1", audioText: "Intro" }, { id: "r2", audioText: "Body", paragraphStart: true }];
  for (const native of [false, true]) {
    if (native) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows) }));
    const view = writer(t);
    view.caret("r1", 0);
    typeMarkdown("# ");
    assert.equal(beat().classList.contains("is-pending-heading"), true);
    beat().dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
    view.flow.place({ anchor: { kind: "beat", rowId: "r1", offset: 4 }, head: { kind: "beat", rowId: "r2", offset: 2 } });
    document.dispatchEvent(new window.Event("selectionchange"));
    assert.deepEqual(hook.read().app.sections ?? [], []);
    window.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true }));
    assert.equal(hook.read().app.sections?.[0]?.name, "Intro");
    assert.equal(press(root(), "z"), true);
    assert.equal(beat().classList.contains("is-pending-heading"), true);
    view.caret("r1", 7);
    view.caret("r2", 2);
    assert.equal(hook.read().app.sections?.[0]?.name, "Intro");
    assert.deepEqual(view.at(), ["r2", 2, 2]);
    if (native) {
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
    writerControls().closeWriter();
  }
});

for (const upgraded of [false, true]) for (const [glue, at, title, tail] of [
  [" ", 7, "Intro", " Body"],
  [" / ", 8, "Intro", "/ Body"],
  [" ", 10, "Intro Bo", "dy"],
  ["", 11, "IntroBody", ""]
]) test("Writer: a joined Markdown heading matches solo at " + at + (upgraded ? " after upgrade" : ""), async t => {
  const original = "Intro" + glue + "Body";
  const show = await enter(t, [{ id: "r1", audioText: "Intro" }, { id: "r2", audioText: "Body" }],
    native => assert.equal(native.commands.joinRow("r2", "r1", glue).kind, "written"), undefined, upgraded);
  const view = writer(t);
  view.caret("r1", 0);
  typeMarkdown("# ");
  view.caret("r1", at);
  assert.equal(markdownEnter(), true);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), []);
  const converted = markdownSnapshot();
  assert.equal(hook.read().app.sections?.[0]?.name, title);
  assert.equal(app(), tail);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(press(root(), "z"), true);
  assert.equal(app(), "# " + original);
  assert.deepEqual(view.at(), ["r1", at, at]);
  assert.deepEqual(hook.read().app.sections ?? [], []);
  assert.equal(press(root(), "y"), true);
  assert.deepEqual(markdownSnapshot(), converted);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  writerControls().closeWriter();
  assert.deepEqual(hook.leave(), { ok: true });
  adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: [{ id: "r1", audioText: original }] }));
  const standalone = writer(t);
  standalone.caret("r1", 0);
  typeMarkdown("# ");
  standalone.caret("r1", at);
  assert.equal(markdownEnter(), true);
  assert.deepEqual(markdownSnapshot(), converted);
});

test("Writer: synchronous Markdown input and its conversion take two standalone undos and three native undos", async t => {
  const rows = [{ id: "r1", audioText: "Body" }];
  for (const native of [false, true]) {
    if (native) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows) }));
    writer(t).caret("r1", 0);
    typeMarkdown("# Intro");
    assert.equal(markdownEnter(), true);
    assert.equal(hook.read().app.sections?.[0]?.name, "Intro");
    for (const narration of native ? ["# IntroBody", "# Body", "Body"] : ["# IntroBody", "Body"]) {
      assert.equal(press(root(), "z"), true);
      assert.deepEqual(hook.read().app.sections ?? [], []);
      assert.equal(app(), narration);
    }
    writerControls().closeWriter();
  }
});

for (const [name, rows, sections, offset, expected] of [
  ["first beat with a follower", [{ id: "r1", audioText: "Intro" }, { id: "r2", audioText: "Body", paragraphStart: true }],
    [], 7, { rows: [["r2", "Body", "", false]], headings: [["Intro", 0]], caret: [0, { anchor: 0, head: 0 }] }],
  ["only beat", [{ id: "r1", audioText: "Intro" }],
    [], 7, { rows: [["new", "", "", false]], headings: [["Intro", 0]], caret: [0, { anchor: 0, head: 0 }] }],
  ["narration after the caret", [{ id: "r1", audioText: "IntroBody" }],
    [], 7, { rows: [["r1", "Body", "", false]], headings: [["Intro", 0]], caret: [0, { anchor: 0, head: 0 }] }],
  ["the sole beat of an existing scene", [{ id: "r1", audioText: "Intro" }],
    [{ id: "s1", name: "Earlier", firstSceneId: "r1" }], 7,
    { rows: [["new", "", "", false], ["new", "", "", false]], headings: [["Earlier", 0], ["Intro", 1]], caret: [1, { anchor: 0, head: 0 }] }],
  ["a retained Visual under an existing heading", [{ id: "r1", audioText: "Intro", visualText: "Desk" }],
    [{ id: "s1", name: "Earlier", firstSceneId: "r1" }], 7,
    { rows: [["new", "", "", false], ["r1", "", "Desk", false]], headings: [["Earlier", 0], ["Intro", 1]], caret: [1, { anchor: 0, head: 0 }] }]
]) test("Writer: Markdown heading matches standalone with " + name, async t => {
  for (const native of [false, true]) {
    if (native) await enter(t, rows, null, sections);
    else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows), sections: structuredClone(sections) }));
    const view = writer(t);
    view.caret("r1", 0);
    typeMarkdown("# ");
    view.caret("r1", offset);
    const before = markdownSnapshot();
    assert.equal(markdownEnter(), true);
    assert.deepEqual(markdownSnapshot(), expected);
    assert.equal(press(root(), "z"), true);
    assert.deepEqual(markdownSnapshot(), before);
    assert.equal(press(root(), "y"), true);
    assert.deepEqual(markdownSnapshot(), expected);
    if (native) {
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
    writerControls().closeWriter();
  }
});

for (const [offset, marker] of [[2, "# "], [0, "## "], [0, "### "]]) {
  test("Writer: " + JSON.stringify(marker) + " at offset " + offset + " stays narration", async t => {
    const rows = [{ id: "r1", audioText: "Intro" }, { id: "r2", audioText: "Body", paragraphStart: true }];
    for (const native of [false, true]) {
      if (native) await enter(t, rows);
      else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows) }));
      const view = writer(t);
      view.caret("r1", offset);
      typeMarkdown(marker);
      view.caret("r2", 0);
      await flushed();
      const { rows: shown, headings, caret } = markdownSnapshot();
      assert.deepEqual(headings, []);
      assert.equal(shown[0][1], "Intro".slice(0, offset) + marker + "Intro".slice(offset));
      assert.deepEqual(caret, [1, { anchor: 0, head: 0 }]);
      if (native) assert.deepEqual(hook.read().peer, hook.read().app);
      writerControls().closeWriter();
    }
  });
}

test("Writer: leaving a typed Markdown line preserves the receiving caret through history", async t => {
  const rows = [{ id: "r1", audioText: "Intro" }, { id: "r2", audioText: "Body", paragraphStart: true }];
  for (const native of [false, true]) {
    if (native) await enter(t, rows);
    else adoptReplacement(migrateRows({ title: "Markdown", paragraphsDecided: true, rows: structuredClone(rows) }));
    const view = writer(t);
    view.caret("r1", 0);
    typeMarkdown("# ");
    view.caret("r2", 2);
    const landed = markdownSnapshot();
    assert.deepEqual(landed.headings, [["Intro", 0]]);
    assert.deepEqual(landed.caret, [0, { anchor: 2, head: 2 }]);
    assert.equal(press(root(), "z"), true);
    assert.deepEqual(view.at(), ["r2", 2, 2]);
    assert.equal(app(), "# Intro");
    assert.equal(press(root(), "y"), true);
    assert.deepEqual(markdownSnapshot(), landed);
    if (native) {
      await Promise.resolve();
      assert.deepEqual(hook.read().peer, hook.read().app);
    }
    writerControls().closeWriter();
  }
});

test("Writer: Enter converts a typed Markdown heading and replays the narration caret", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "Intro", visualText: "Look" }]);
  const view = writer(t);
  view.caret("r1", 0);
  typeKeys(root(), "# ");
  view.caret("r1", 7);
  typeKeys(root(), "!");
  assert.equal(markdownEnter(), true);
  assert.deepEqual(hook.read().app.sections.map(({ name, firstSceneId }) => [name, firstSceneId]), [["Intro!", "r1"]]);
  assert.equal(app(), "");
  assert.equal(hook.read().app.rows[0].visualText, "Look");
  assert.deepEqual(view.at(), ["r1", 0, 0]);
  assert.equal(press(root(), "z"), true);
  assert.equal(app(), "# Intro!");
  assert.deepEqual(view.at(), ["r1", 8, 8]);
  assert.equal(press(root(), "y"), true);
  assert.equal(app(), "");
  assert.deepEqual(view.at(), ["r1", 0, 0]);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

test("Writer: Markdown Enter cannot run during composition or after a stale typing stop", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "Intro" }]);
  const view = writer(t);
  view.caret("r1", 0);
  typeKeys(root(), "# ");
  await flushed();
  view.caret("r1", 7);
  compose(root(), "start", "");
  assert.equal(markdownEnter(), true);
  assert.equal(beforeInput(root(), "insertParagraph", null), true);
  assert.equal(app(), "# Intro");
  assert.deepEqual(hook.read().app.sections ?? [], []);
  assert.deepEqual(show.mock.calls.map(call => call.arguments), [PENDING]);
  assert.deepEqual(hook.read().peer, hook.read().app);
  compose(root(), "end", "");
  view.caret("r1", 7);
  assert.equal(hook.nativePeer.type("r1", 7, "!").kind, "written");
  assert.equal(markdownEnter(), true);
  await Promise.resolve();
  assert.equal(app(), "# Intro!");
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.deepEqual(hook.read().app.sections ?? [], []);
  beat("r1").textContent = "# Intro!?";
  view.caret("r1", 8);
  typeKeys(root(), "x");
  const noticesBefore = show.mock.callCount();
  assert.equal(markdownEnter(), true);
  assert.equal(beforeInput(root(), "insertParagraph", null), true);
  assert.equal(show.mock.callCount(), noticesBefore);
  await Promise.resolve();
  assert.equal(peer(), "# Intro!");
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.deepEqual(hook.read().app.sections ?? [], []);
});

test("Writer: Markdown Enter rebases buffered typing around a peer edit in the same beat", async t => {
  const show = await enter(t, [{ id: "r1", audioText: "IntroBody", visualText: "Desk" }]);
  const view = writer(t);
  view.caret("r1", 0);
  typeKeys(root(), "# ");
  await flushed();
  view.caret("r1", 7);
  typeKeys(root(), "!");
  assert.equal(hook.nativePeer.type("r1", 3, "X").kind, "written");
  assert.equal(markdownEnter(), true);
  assert.deepEqual(hook.read().app.sections.map(section => section.name), ["IXntro!"]);
  assert.equal(app(), "Body");
  assert.equal(press(root(), "z"), true);
  assert.equal(app(), "# IXntro!Body");
  assert.deepEqual(view.at(), ["r1", 9, 9]);
  assert.equal(press(root(), "y"), true);
  assert.equal(app(), "Body");
  assert.deepEqual(view.at(), ["r1", 0, 0]);
  await Promise.resolve();
  assert.deepEqual(hook.read().peer, hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

for (const field of ["audioText", "visualText"]) for (const [edit, offset, left, right, italic] of [
  ["insert", 2, "A", "BQCD", true],
  ["delete", 2, "A", "BD", true],
  ["insert", 0, "QA", "BCD", true],
  ["insert", 1, "A", "QBCD", false],
  ["delete", 1, "A", "CD", false]
]) {
  test("Split: pending italic at 1 after peer " + edit + " at " + offset + " in " + field, async t => {
    const show = await enter(t, [{ id: "r1", audioText: "ABCD", visualText: "ABCD" }], undefined, undefined, true);
    const target = () => document.querySelector('#rows .cell-editable[data-id="r1"][data-field="' + field + '"]');
    const other = hook.nativePeer;
    target().focus();
    setCellSelection(target(), 1);
    assert.equal(press(target(), "i"), true);
    const change = edit === "insert" ? other.type("r1", offset, "Q", field) : other.delete("r1", offset, offset + 1, field);
    assert.equal(change.kind, "written");
    async function check(typed) {
      await flushed();
      const { app, peer } = hook.read();
      assert.deepEqual(app, peer);
      assert.deepEqual(other.freshSnapshot("peer"), app);
      const letter = italic ? "<em>X</em>" : "X";
      assert.equal(app.rows[0][field], left + (typed ? letter : "") + right);
      assert.equal(document.activeElement, target());
      const at = left.length + (typed ? 1 : 0);
      assert.deepEqual(cellSelection(target()), { from: at, to: at });
    }
    await check(false);
    typeKeys(target(), "X");
    await check(true);
    assert.equal(press(target(), "z"), true);
    await check(false);
    assert.equal(press(target(), "y"), true);
    await check(true);
    assert.equal(show.mock.callCount(), 0);
  });
}

for (const moved of [false, true]) test("Split: pending bold follows only the original caret after a peer reformat, moved=" + moved, async t => {
  const show = await enter(t);
  cell().focus();
  setCellSelection(cell(), 2);
  assert.equal(press(cell(), "b"), true);
  if (moved) setCellSelection(cell(), 3);
  const other = hook.nativePeer;
  assert.equal(other.format({ beat: "r1", cell: "narration" }, 4, 5, { kind: "plain", mark: "i", on: true }).kind, "written");
  await flushed();
  const at = moved ? 3 : 2;
  assert.equal(document.activeElement, cell());
  assert.deepEqual(cellSelection(cell()), { from: at, to: at });
  typeKeys(cell(), "X");
  await flushed();
  assert.equal(app(), moved ? "HelXl<em>o</em>" : "He<strong>X</strong>ll<em>o</em>");
  assert.deepEqual(hook.read().app, hook.read().peer);
  assert.equal(press(cell(), "z"), true);
  await flushed();
  assert.equal(app(), "Hell<em>o</em>");
  assert.deepEqual(cellSelection(cell()), { from: at, to: at });
  typeKeys(cell(), "Y");
  await flushed();
  assert.equal(app(), moved ? "HelYl<em>o</em>" : "HeYll<em>o</em>");
  assert.deepEqual(other.freshSnapshot("peer"), hook.read().app);
  assert.equal(show.mock.callCount(), 0);
});

for (const [view, type, field] of [
  ["Split", "drop", "audioText"], ["Split", "drop", "visualText"],
  ["Split", "paste", "visualText"], ["Writer", "paste", "visualText"]
]) test(view + " " + field + " " + type + " follows standalone link cleanup through replay", async t => {
  const rows = [{ id: "r1", audioText: "One", visualText: "Old" }, { id: "r2", audioText: "Two", visualText: "New" }];
  const href = "https://example.org/clip?utm_source=mail&amp;x=1#part";
  const linked = url => '<a href="' + url + '" target="_blank" rel="noopener"><strong>XY</strong></a>';
  const original = field === "audioText" ? "One Two" : "Old<br>New";
  const expected = original.slice(0, 1) + linked(view === "Split" && type === "paste" ? href.replace("utm_source=mail&amp;", "") : href) + original.slice(1);
  const saved = document.caretRangeFromPoint;
  t.after(() => { document.caretRangeFromPoint = saved; });
  for (const shared of [false, true]) {
    if (shared) await enter(t, rows, joined, undefined, true);
    else adoptReplacement(migrateRows({ schema: 2, title: "Links", rows: [{ id: "r1", audioText: "One Two", visualText: "Old<br>New" }] }));
    if (view === "Writer") writer(t).flow.openVisual("r1");
    const target = document.querySelector(view === "Writer" ? ".wr-flow-visual-text" :
      '#rows .cell-editable[data-id="r1"][data-field="' + field + '"]');
    target.focus();
    setCellSelection(target, 1, 1);
    document.caretRangeFromPoint = () => document.getSelection().getRangeAt(0).cloneRange();
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    const data = { "text/html": linked(href), "text/plain": "XY" };
    Object.defineProperty(event, type === "drop" ? "dataTransfer" : "clipboardData", {
      value: { files: [], types: Object.keys(data), getData: key => data[key] ?? "" }
    });
    assert.equal(target.dispatchEvent(event), false);
    for (const [key, html] of [["", expected], ["z", original], ["y", expected]]) {
      if (key) assert.equal(press(document.activeElement, key), true);
      await flushed();
      assert.equal(hook.read().app.rows[0][field], html);
      if (shared) assert.deepEqual(hook.read().peer, hook.read().app);
    }
    if (view === "Writer") writerControls().closeWriter();
  }
});

for (const shared of [false, true]) for (const fromWriter of [false, true]) {
  test(`A linked Visual comment moves only once between views, shared ${shared}, from Writer ${fromWriter}`, async t => {
    const link = '<a href="https://example.org/clip" target="_blank" rel="noopener"><strong>bc</strong></a>';
    const marked = '<span class="cmt-anchor" data-cmt="c1">' + link + '</span>';
    const doc = migrateRows({ schema: 2, title: "Cut comment", paragraphsDecided: true,
      rows: [{ id: "r1", audioText: "One", visualText: "A" + marked + "D" }, { id: "r2", audioText: "Two", visualText: "XY" }],
      comments: [{ id: "c1", rowId: "r1", field: "visualText", anchorId: "c1", body: "Check", quotedText: "bc",
        author: "Ann", createdAt: "2026-11-13T10:00:00.000Z", resolved: false, replies: [] }]
    });
    adoptReplacement(doc);
    if (shared) {
      assert.deepEqual(await hook.enterFrom(convertJoinHead(nativeBytes(doc)).state), { ok: true });
      t.after(cleanSession);
    }
    const { clipboard, transfer } = visualClipboard();
    const visual = (inWriter, id) => {
      if (inWriter) writer(t).flow.openVisual(id);
      const target = document.querySelector(inWriter ? ".wr-flow-visual-text" :
        '#rows .cell-editable[data-id="' + id + '"][data-field="visualText"]');
      target.focus();
      return target;
    };
    async function check(source, destination, rowId) {
      await flushed();
      const current = hook.read();
      assert.deepEqual(current.app.rows.map(row => row.visualText), [source, destination]);
      assert.deepEqual(current.app.comments.map(c => [c.rowId, c.field, c.anchorId, c.body]), [[rowId, "visualText", "c1", "Check"]]);
      if (shared) assert.deepEqual(current.app, current.peer);
    }
    const source = visual(fromWriter, "r1");
    setCellSelection(source, 1, 3);
    if (fromWriter && !shared) {
      const show = t.mock.method(notices, "show", () => {});
      const failed = new window.Event("cut", { bubbles: true, cancelable: true });
      Object.defineProperty(failed, "clipboardData", { value: { setData(type) {
        if (type === "text/plain") throw new Error("Clipboard unavailable");
      } } });
      assert.equal(source.dispatchEvent(failed), false);
      assert.equal(show.mock.callCount(), 1);
      await check("A" + marked + "D", "XY", "r1");
      assert.deepEqual(cellSelection(source), { from: 1, to: 3 });
    }
    transfer(source, "copy");
    assert.equal(clipboard.get("text/html"), link);
    transfer(source, "cut");
    assert.equal(clipboard.get("text/plain"), "bc");
    assert.ok(clipboard.get("text/html").includes(marked));
    await check("AD", "XY", "r1");
    if (fromWriter) writerControls().closeWriter();
    const target = visual(!fromWriter, "r2");
    setCellSelection(target, 1, 1);
    transfer(target, "paste");
    const pasted = "X" + marked + "Y", repeated = link + pasted;
    await check("AD", pasted, "r2");
    assert.deepEqual(cellSelection(document.activeElement), { from: 3, to: 3 });
    setCellSelection(document.activeElement, 0, 0);
    transfer(document.activeElement, "paste");
    await check("AD", repeated, "r2");
    for (const [key, html, id] of [["z", pasted, "r2"], ["z", "XY", "r1"], ["y", pasted, "r2"], ["y", repeated, "r2"]]) {
      assert.equal(press(document.activeElement, key), true);
      await check("AD", html, id);
    }
  });
}

for (const fromWriter of [false, true]) {
  test("Undo restores a cut link beside a narration comment across views, from Writer " + fromWriter, async t => {
    const link = '<a href="https://e.test/x" target="_blank" rel="noopener"><strong>de</strong></a>';
    const lead = 'A<span class="cmt-anchor" data-cmt="c1">bc</span>';
    const source = fromWriter ? views.Writer : views.Split, target = fromWriter ? views.Split : views.Writer;
    async function run(shared) {
      const rows = shared ? [{ id: "r1", audioText: lead }, { id: "r2", audioText: link + "F" }]
        : [{ id: "r1", audioText: lead + link + "F" }];
      const doc = migrateRows({ schema: 2, title: "Cut link", paragraphsDecided: true, rows,
        comments: [{ id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", body: "Check", quotedText: "bc",
          author: "Ann", createdAt: "2026-11-13T10:00:00.000Z", resolved: false, replies: [] }]
      });
      adoptReplacement(doc);
      if (shared) {
        const bytes = nativeBytes(doc, native => assert.equal(native.commands.joinRow("r2", "r1", "").kind, "written"));
        assert.deepEqual(await hook.enterFrom(convertJoinHead(bytes).state), { ok: true });
        t.after(cleanSession);
      }
      const { clipboard, transfer } = visualClipboard();
      let view = source.open(t);
      const check = async (expected, selection) => {
        await flushed();
        const current = hook.read();
        assert.equal(app(), expected);
        assert.equal(app().match(/data-cmt="c1"/g)?.length, 1);
        assert.deepEqual(current.app.comments.map(c => [c.rowId, c.anchorId, c.body]), [["r1", "c1", "Check"]]);
        if (shared) assert.deepEqual(current.app, current.peer);
        assert.deepEqual(views.Split.at(null) ?? views.Writer.at(view), ["r1", ...selection]);
      };
      source.caret(view, "r1", 3, 5);
      assert.equal(app(), lead + link + "F");
      transfer(source.surface("r1"), "cut");
      assert.equal(clipboard.get("text/plain"), "de");
      if (fromWriter) assert.equal(JSON.parse(clipboard.get("application/x-splitpage-flow")).beats.rows[0].audioText, link);
      else assert.ok(clipboard.get("text/html").includes(link));
      await check(lead + "F", [3, 3]);
      if (fromWriter) writerControls().closeWriter();
      else view = writer(t);
      target.caret(view, "r1", 3);
      transfer(target.surface("r1"), "paste");
      const pasted = app();
      assert.ok(pasted.startsWith(lead));
      assert.equal(target.host("r1").textContent, "AbcdeF");
      await check(pasted, [5, 5]);
      const step = async (key, text, selection) => {
        assert.equal(press(document.activeElement, key), true);
        await check(text, selection);
      };
      await step("z", lead + "F", [3, 3]);
      // why: standalone closes Writer at its history boundary before undoing the Split cut.
      if (!shared && !fromWriter) await step("z", lead + "F", [3, 3]);
      await step("z", lead + link + "F", shared ? [3, 5] : [5, 5]);
      await step("y", lead + "F", [3, 3]);
      await step("y", pasted, [5, 5]);
      writerControls().closeWriter();
      return pasted;
    }
    const standalone = await run(false);
    assert.equal(standalone, lead + "deF");
    assert.equal(await run(true), lead + (fromWriter ? "de" : link) + "F");
  });
}

for (const field of ["visualText", "audioText"]) for (const fromWriter of [false, true]) {
  const direction = fromWriter ? "Writer to Split" : "Split to Writer";
  test(`${direction}: a backward ${field} cut between linked comments replaces a second joined range`, async t => {
    const visual = field === "visualText", end = visual ? 6 : 5;
    const link = (path, text) => `<a href="https://e.test/${path}" target="_blank" rel="noopener">${text}</a>`;
    const marked = (id, text) => `<span class="cmt-anchor" data-cmt="${id}">${text}</span>`;
    const bold = text => link("x", "<strong>" + text + "</strong>");
    const italic = text => link("y", "<em>" + text + "</em>");
    const first = "A" + marked("c1", bold("bc")), second = marked("c2", italic("de")) + "F";
    const prefix = link("j", "<strong>XY</strong>"), third = prefix + link("k", "<em>Z</em>"), fourth = "<u>pq</u>r";
    const glue = visual ? "<br>" : " ";
    const original = first + glue + second, destination = third + glue + fourth;
    const cut = "A" + marked("c1", bold("b")) + (visual ? "" : marked("c2", italic("e"))) + "F";

    for (const shared of [false, true]) {
      // why: the old engine's Writer still pastes a Split cell's words plain
      const inserted = visual ? bold("c") + "<br>" + marked("c2", italic("de")) : shared && !fromWriter ? bold("c") + " " + italic("d") : "c d";
      const pasted = prefix + inserted + "<u>q</u>r";
      const row = (id, text, audioText = id) => visual ? { id, audioText, visualText: text } : { id, audioText: text };
      const rows = shared ? [row("r1", first), row("r2", second), row("r3", third), row("r4", fourth)]
        : [row("r1", original, "r1 r2"), row("r3", destination, "r3 r4")];
      const comments = ["bc", "de"].map((quotedText, i) => ({
        id: "c" + (i + 1), anchorId: "c" + (i + 1), rowId: shared && i === 1 ? "r2" : "r1", field,
        body: "Check " + quotedText, quotedText, author: "Ann", createdAt: "2026-11-13T10:00:00.000Z", replies: []
      }));
      const doc = migrateRows({ schema: 2, title: "Linked comments", paragraphsDecided: true, rows, comments });
      adoptReplacement(doc);
      if (shared) {
        const bytes = nativeBytes(doc, native => {
          joined(native);
          assert.equal(native.commands.joinRow("r4", "r3", " ").kind, "written");
        });
        assert.deepEqual(await hook.enterFrom(convertJoinHead(bytes).state), { ok: true });
        t.after(cleanSession);
      }
      const { clipboard, transfer } = visualClipboard();
      let view;
      function select(inWriter, id, anchor, head) {
        if (inWriter) view = writer(t);
        if (inWriter && !visual) {
          view.caret(id, anchor, head);
          return root();
        }
        if (inWriter) view.flow.openVisual(id);
        const target = document.querySelector(inWriter ? ".wr-flow-visual-text" :
          `#rows .cell-editable[data-id="${id}"][data-field="${field}"]`);
        target.focus();
        const a = posToDom(target, anchor), h = posToDom(target, head);
        document.getSelection().setBaseAndExtent(a.node, a.offset, h.node, h.offset);
        return target;
      }
      async function check(source, target, id, anchor, head, focusedField = field) {
        await flushed();
        const { app, peer } = hook.read();
        assert.deepEqual(app.rows.map(r => [r.id, r[field]]), [["r1", source], ["r3", target]]);
        assert.deepEqual(app.rows.map(r => visual ? r.audioText : r.visualText), visual ? ["r1 r2", "r3 r4"] : ["", ""]);
        assert.deepEqual(app.comments.map(c => [c.id, c.anchorId, c.rowId, c.field, c.body]), [
          ["c1", "c1", "r1", field, "Check bc"],
          ["c2", "c2", visual && target === pasted ? "r3" : "r1", field, "Check de"]
        ]);
        if (shared) {
          assert.deepEqual(peer, app);
          assert.deepEqual(hook.nativePeer.freshSnapshot("peer"), app);
        }
        const active = document.activeElement;
        if (active === root()) {
          assert.equal(focusedField, "audioText");
          assert.deepEqual(view.at(), [id, anchor, head]);
        } else {
          const range = readSelection(active, document.getSelection());
          assert.deepEqual([active.dataset.id, active.dataset.field, range.anchor, range.head], [id, focusedField, anchor, head]);
        }
      }
      const source = select(fromWriter, "r1", end, 2);
      await check(original, destination, "r1", end, 2);
      transfer(source, "cut");
      assert.equal(clipboard.get("text/plain"), visual ? "c\nde" : "c d");
      await check(cut, destination, "r1", 2, 2);
      if (fromWriter) writerControls().closeWriter();
      const target = select(!fromWriter, "r3", 5, 2);
      await check(cut, destination, "r3", 5, 2);
      transfer(target, "paste");
      await check(cut, pasted, "r3", end, end);
      const replay = key => assert.equal(press(document.activeElement, key), true);
      replay("z");
      if (!shared && !fromWriter && visual) {
        assert.equal(document.activeElement, root());
        await check(cut, destination, "r3", 0, 0, "audioText");
      } else await check(cut, destination, "r3", 5, shared || !fromWriter ? 2 : 5);
      if (!shared && !fromWriter) {
        replay("z");
        await flushed();
        assert.equal(writerControls().writerFlowControl(), null);
      }
      replay("z");
      await check(original, destination, "r1", end, shared ? 2 : end);
      replay("y");
      await check(cut, destination, "r1", 2, 2);
      replay("y");
      await check(cut, pasted, "r3", end, end);
      writerControls().closeWriter();
    }
  });
}
