import assert from "node:assert/strict";
import { test } from "node:test";
import { splitBeatCommand, textCut } from "../../../../src/application/commands/split-join.ts";
import { scriptCellOf } from "../../../../src/bootstrap/richtext.ts";
import { addBeatCommand } from "../../../../src/application/commands/rows.ts";
import { createSessionCapabilities } from "../../../../src/application/session/capabilities.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { sceneForBeat } from "../../../../src/core/document/scenes.ts";
import { beatPos, caretAt, enterAt } from "../../../../src/core/flow/flow.ts";
import type { FlowDoc } from "../../../../src/core/flow/flow.ts";
import { shownDuring } from "./compound-harness.ts";
import { sharedState } from "./helpers.ts";
import { noticeCopy, noticeDeliver, noticeRange } from "./notice-harness.ts";
import { structureScript } from "./structure-harness.ts";

const source = structureScript({ A: "Alpha", B: "Beta", C: "Gamma", D: "Delta" }, { B: "Look" }, [
  { id: "first", name: "First scene", before: "A" },
  { id: "second", name: "Second scene", before: "C" }
]);
const stamp = { by: "Writer", at: "2026-11-20T00:00:00.000Z" };
const bytes = sharedState(source);

const ids = (copy: ReturnType<typeof noticeCopy>) => copy.document().rows.map(row => row.id);
const allowed = () => ({ allowed: true } as const);
const capability = createSessionCapabilities("standalone", { edit: allowed, comment: allowed });

for (const [left, right, from, to] of [
  ["", "", 0, 0], ["Wide", "", 0, 0], ["Wide", "", 4, 4], ["Wide", "", 1, 3],
  ["<strong>Wide</strong><br>shot", "", 2, 2],
  ['A <span class="broll-key" data-broll-id="S1" contenteditable="false">B-roll:</span> lamp', "", 2, 2],
  ['A <span class="tag-anchor" data-tag-cat="prop" data-tag-name="lamp" contenteditable="false">lamp</span>', "", 4, 4],
  ['Go <a class="video-embed-card" href="https://youtu.be/abc" contenteditable="false">Watch</a>', "", 2, 2],
  ["Wide", "shot", 2, 2], ["Wide", "shot", 4, 4], ["Wide", "shot", 5, 5],
  ["Wide", "shot", 6, 6], ["Wide", "shot", 1, 7]
] as const) {
  test(`Visual split matches standalone at ${from}..${to} in ${left} / ${right}`, t => {
    const source = structureScript({ A: "Alpha", B: "Beta", C: "Gamma" }, { B: right });
    assert.ok(source.rows[0]);
    source.rows[0].visualText = left;
    const writer = noticeCopy(sharedState(source), 2);
    t.after(writer.close);
    if (right) assert.equal(writer.commands.joinRow("B", "A", " ").kind, "written");
    const before = writer.document(), visual = before.rows[0]?.visualText ?? "";
    if (left.includes("video-embed-card")) assert.match(visual, /video-embed-card/);
    else assert.equal(visual, right ? left + "<br>" + right : left);
    const result = writer.commands.splitVisual("A", visual, from, to, stamp);
    assert.equal(result.kind, "written");
    const standalone = migrateRows(structuredClone({ ...before, rows: before.rows.map(row => ({ ...row, visualText: "" })) }));
    assert.ok(standalone.rows[0]);
    standalone.rows[0].visualText = visual;
    const command = splitBeatCommand("A", "visualText", textCut(from, to), result.created, {
      cells: scriptCellOf, editor: { name: () => stamp.by }, clock: { nowIso: () => stamp.at }
    });
    const plan = command.plan(standalone, capability);
    assert.ok(plan && "apply" in plan && plan.apply);
    plan.apply(standalone);
    const after = writer.document();
    assert.deepEqual(after.rows.map(row => row.visualText), standalone.rows.map(row => row.visualText));
    assert.deepEqual(after.rows.map(row => [row.id, row.audioText, row.status, row.updatedBy, row.updatedAt]),
      standalone.rows.map(row => [row.id, row.audioText, row.status, row.updatedBy, row.updatedAt]));
    assert.equal(writer.commands.undo().kind, "written");
    assert.deepEqual(writer.document(), { ...before, rows: before.rows.map(row => row.id === "A"
      ? { ...row, updatedBy: stamp.by, updatedAt: stamp.at } : row) });
    assert.equal(writer.commands.redo().kind, "written");
    assert.deepEqual(writer.document(), after);
  });
}

test("Visual split refuses stale or invalid text without a partial beat", t => {
  const writer = noticeCopy(bytes, 2);
  t.after(writer.close);
  const original = writer.encodeState();
  for (const [expected, from, to] of [["Lost", 2, 2], ["Look", 3, 2], ["Look", -1, 0], ["Look", 1, 6]] as const) {
    assert.equal(writer.commands.splitVisual("B", expected, from, to).kind, "refused");
    assert.deepEqual(writer.encodeState(), original);
  }
});

for (const [anchor, side, index] of [
  ["A", "above", 0],
  ["B", "below", 2],
  ["C", "above", 2],
  ["D", "below", 4]
] as const) {
  test(`insert ${side} ${anchor}: position, standalone result, one shown change and selection-aware undo and redo`, async t => {
    const writer = noticeCopy(bytes, 2), { commands } = writer;
    t.after(writer.close);
    const before = writer.document();
    const events: string[] = [];
    writer.subscribe(event => events.push(event.kind));
    let step: ReturnType<typeof commands.insertAdjacentBeat.withSelection> | undefined;
    const shown = shownDuring(writer, () => {
      step = commands.insertAdjacentBeat.withSelection(noticeRange(writer, anchor, "narration", 2), anchor, side, stamp);
    });
    assert.ok(step?.result.kind === "written");
    const { created } = step.result;
    step.recordAfter(noticeRange(writer, created, "narration", 0));
    await Promise.resolve();
    assert.deepEqual(shown, [before, writer.document()]);
    assert.deepEqual(events, ["changed"]);
    assert.equal(ids(writer)[index], created);
    const after = writer.document();
    assert.equal(sceneForBeat(after, created)?.id, sceneForBeat(before, anchor)?.id);
    const standalone = migrateRows(structuredClone(before));
    if (side === "below") {
      const command = addBeatCommand(anchor, created, { editor: { name: () => stamp.by }, clock: { nowIso: () => stamp.at } });
      const plan = command.plan(standalone, capability);
      assert.ok(plan && "apply" in plan && plan.apply);
      plan.apply(standalone);
      assert.deepEqual(migrateRows(structuredClone(after)), standalone);
    } else {
      const position = caretAt(beatPos(anchor, 0));
      const plan = enterAt(standalone as unknown as FlowDoc, position, {
        cells: text => text ? [{ text, marks: {} }] : [], hasVisual: () => false, newId: () => created
      });
      assert.ok(plan && "rows" in plan);
      assert.deepEqual(migrateRows({ ...standalone, rows: plan.rows.map(row => row.id === created
        ? { ...row, updatedBy: stamp.by, updatedAt: stamp.at } : row), sections: plan.sections }), migrateRows(structuredClone(after)));
    }
    const point = (beat: string, offset: number) => ({ target: { beat, cell: "narration" }, offset });
    const undone = commands.undo();
    assert.equal(undone.kind, "written");
    assert.deepEqual(undone.selection, { anchor: point(anchor, 2), head: point(anchor, 2) });
    assert.deepEqual(writer.document(), before);
    assert.deepEqual(commands.undo(), { kind: "unchanged" });
    const redone = commands.redo();
    assert.equal(redone.kind, "written");
    assert.deepEqual(redone.selection, { anchor: point(created, 0), head: point(created, 0) });
    assert.deepEqual(writer.document(), after);
    assert.deepEqual(commands.redo(), { kind: "unchanged" });
  });
}

for (const side of ["above", "below"] as const) {
  for (const reverse of [false, true]) {
    test(`concurrent ${side} inserts both survive in the same order (reverse delivery: ${reverse})`, t => {
      const writer = noticeCopy(bytes, 2), peer = noticeCopy(bytes, 3);
      const forward = noticeCopy(bytes, 4), backward = noticeCopy(bytes, 5);
      const copies = [writer, peer, forward, backward];
      t.after(() => { for (const copy of copies) copy.close(); });
      const a = writer.commands.insertAdjacentBeat("B", side), b = peer.commands.insertAdjacentBeat("B", side);
      assert.equal(a.kind, "written");
      assert.equal(b.kind, "written");
      const merged = [a.created, b.created];
      assert.equal(new Set(merged).size, 2);
      const [first, second] = reverse ? [peer, writer] : [writer, peer];
      noticeDeliver(first, forward);
      noticeDeliver(second, forward);
      noticeDeliver(second, backward);
      noticeDeliver(first, backward);
      noticeDeliver(forward, first);
      noticeDeliver(backward, second);
      const final = forward.document();
      for (const copy of copies) assert.deepEqual(copy.document(), final);
      const at = side === "above" ? 1 : 2;
      assert.deepEqual(ids(writer).slice(at, at + 2).sort(), merged.sort());
      assert.deepEqual(ids(writer).filter(id => !merged.includes(id)), ["A", "B", "C", "D"]);
      for (const id of merged) assert.equal(sceneForBeat(final, id)?.id, "first");
      assert.equal(writer.commands.undo().kind, "written");
      noticeDeliver(writer, peer);
      assert.deepEqual(ids(peer), ids(writer));
      assert.ok(ids(peer).includes(b.created));
      assert.ok(!ids(peer).includes(a.created));
    });

  }

  test(`insert ${side} refuses a target removed by a peer without publishing`, t => {
    const writer = noticeCopy(bytes, 2), peer = noticeCopy(bytes, 3);
    t.after(() => { writer.close(); peer.close(); });
    assert.equal(peer.commands.removeRows(["B"]).kind, "written");
    noticeDeliver(peer, writer);
    const before = writer.encodeState();
    assert.deepEqual(writer.commands.insertAdjacentBeat("B", side), { kind: "refused", reason: "missing" });
    assert.deepEqual(writer.encodeState(), before);
    assert.deepEqual(writer.commands.undo(), { kind: "unchanged" });
  });
}

test("insert between the halves of a split places the blank at the gap and undo takes it away", t => {
  const writer = noticeCopy(bytes, 2), { commands } = writer;
  t.after(writer.close);
  const split = commands.splitRow(noticeRange(writer, "B", "narration", 2));
  assert.equal(split.kind, "written");
  const inserted = commands.insertAdjacentBeat(split.created, "above");
  assert.equal(inserted.kind, "written");
  assert.deepEqual(ids(writer), ["A", "B", inserted.created, split.created, "C", "D"]);
  assert.equal(commands.undo().kind, "written");
  assert.deepEqual(ids(writer), ["A", "B", split.created, "C", "D"]);
});

test("insert below a joined row keeps its members together", t => {
  const writer = noticeCopy(bytes, 2);
  t.after(writer.close);
  assert.equal(writer.commands.joinRow("B", "A", " ").kind, "written");
  const inserted = writer.commands.insertAdjacentBeat("A", "below");
  assert.equal(inserted.kind, "written");
  assert.deepEqual(ids(writer), ["A", inserted.created, "C", "D"]);
  assert.equal(writer.document().rows[0]?.audioText, "Alpha Beta");
});

test("a beat pushed down by an empty one stays in that beat's paragraph, and Undo gives it its start back", t => {
  const paragraphs = structureScript({ A: "Alpha", B: "Beta", C: "Gamma" });
  assert.ok(paragraphs.rows[1]);
  paragraphs.rows[1].paragraphStart = true;
  const writer = noticeCopy(sharedState(paragraphs), 2);
  t.after(writer.close);
  const starts = () => writer.document().rows.map(row => [row.id, row.paragraphStart === true]);
  const inserted = writer.commands.insertAdjacentBeat("B", "above", stamp, true);
  assert.equal(inserted.kind, "written");
  assert.deepEqual(starts(), [["A", false], [inserted.created, true], ["B", false], ["C", false]]);
  assert.equal(writer.commands.undo().kind, "written");
  assert.deepEqual(starts(), [["A", false], ["B", true], ["C", false]]);
});
