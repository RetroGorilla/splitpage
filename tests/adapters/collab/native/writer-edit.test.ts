import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import type { NativeWriterEdit } from "../../../../src/adapters/collab/native/writer-edit.ts";
import { writerEditPlan } from "../../../../src/bootstrap/wiring/native-writer-edit.ts";
import { storedSceneName } from "../../../../src/core/document/scenes.ts";
import { setVisualForRange } from "../../../../src/core/flow/visual.ts";
import { beatPos, caretAt, enterInHeading, headingPos, pasteFlowRange, pasteText, replaceRange, setMarkAcross } from "../../../../src/core/flow/flow.ts";
import type { FlowDoc, FlowOutcome, FlowPorts, FlowRange } from "../../../../src/core/flow/flow.ts";
import { createFlowLoadRuntime } from "../../../core/flow/load.ts";
import { compoundSeed } from "./compound-harness.ts";
import { convertedScript } from "./helpers.ts";
import { noticeCopy, noticeDeliver, noticeRange } from "./notice-harness.ts";
import { structureScript } from "./structure-harness.ts";

const stamp = { by: "writer", at: "2026-12-02T00:00:00.000Z" };

test("a joined replacement refuses a peer prefix received on transaction entry even without pictures", t => {
  const seed = noticeCopy(compoundSeed({ A: "Hello", B: "there" }), 2);
  assert.equal(seed.commands.joinRow("B", "A", " ").kind, "written");
  const state = seed.encodeState();
  const writer = noticeCopy(state, 3), peer = noticeCopy(state, 4);
  t.after(() => { writer.close(); peer.close(); seed.close(); });
  assert.equal(peer.commands.replaceText(noticeRange(peer, "A", "narration", 0), [{ text: "Z", marks: {} }]).kind, "written");
  writer.ydoc.once("beforeTransaction", () => noticeDeliver(peer, writer));
  const result = writer.commands.writerEdit({
    splices: [{ id: "A", name: false, from: 2, to: 8, insert: [{ runs: [{ text: "Desk", marks: {} }] }] }],
    marks: [], create: [], order: [], paragraphs: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: ["A"]
  }, stamp);
  assert.deepEqual(result, { kind: "refused", reason: "range" });
  assert.equal(writer.document().rows[0]?.audioText, "ZHello there");
  assert.deepEqual(writer.encodeState(), peer.encodeState());
});

test("a shared paste validates every comment and reply before inserting any beats", t => {
  const seed = convertedScript(structureScript({ A: "Original" }));
  const state = Y.encodeStateAsUpdate(seed.doc);
  seed.close();
  const session = openNativeSession({ kind: "state", state }, { actor: "writer", sanitize: html => String(html).replace("unsafe", "") });
  t.after(session.close);
  const plan: NativeWriterEdit = {
    order: [{ kind: "beat", id: "A" }, { kind: "beat", id: "B" }],
    create: [{ id: "B", narration: [{ text: "Pasted", marks: {} }], visual: [], fields: {} }],
    marks: [], paragraphs: [], splices: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: []
  };
  const reply = { id: "rp", author: "Sam", body: "Ready" };
  const note = { id: "c", anchorId: "c", rowId: "B", kind: "anchor", field: "audioText", author: "Pat", body: "Note", replies: [reply] };
  const first = { ...note, id: "first", anchorId: "first" };
  const before = session.encodeState();
  for (const invalid of [
    { id: "first", anchorId: "first" }, { anchorId: "other" }, { rowId: "A" }, { field: "title" }, { kind: "conflict" },
    { body: "unsafe" }, { replies: [{ ...reply, body: "unsafe" }] }, { replies: [reply, reply] }
  ]) {
    const pastedComments = { copies: [first, { ...note, ...invalid }], moves: [] };
    assert.equal(session.commands.writerEdit({ ...plan, pastedComments }, stamp).kind, "refused");
    assert.deepEqual(session.encodeState(), before);
    assert.equal(session.commands.undo().kind, "unchanged");
  }
  const pastedComments = { copies: [first, note], moves: [] };
  assert.equal(session.commands.writerEdit({ ...plan, pastedComments }, stamp).kind, "written");
  assert.deepEqual(session.document().comments, [first, note]);
  assert.equal(session.commands.undo().kind, "written");
  assert.deepEqual(session.document().comments, []);
  assert.deepEqual(session.document().rows.map(r => r.id), ["A"]);
});

test("pasting a cut thread back keeps what a co-writer did to it before receiving the cut", t => {
  const seed = convertedScript(structureScript({ A: "Original" }));
  const state = Y.encodeStateAsUpdate(seed.doc);
  seed.close();
  const ports = { actor: "Pat", sanitize: (html: unknown) => String(html) };
  const writer = openNativeSession({ kind: "state", state }, ports);
  t.after(writer.close);
  const beats = (id: string): NativeWriterEdit => ({
    order: [{ kind: "beat", id: "A" }, { kind: "beat", id }],
    create: [{ id, narration: [{ text: "Pasted", marks: { cmt: ["c"] } }], visual: [], fields: {} }],
    marks: [], paragraphs: [], splices: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: []
  });
  const note = { id: "c", anchorId: "c", rowId: "B", kind: "anchor", field: "audioText", author: "Pat", body: "Note",
    resolved: false, replies: [{ id: "rp", author: "Sam", body: "Ready" }] };
  assert.equal(writer.commands.writerEdit({ ...beats("B"), pastedComments: { copies: [note], moves: [] } }, stamp).kind, "written");
  const peer = openNativeSession({ kind: "state", state: writer.encodeState() }, ports);
  t.after(peer.close);
  assert.equal(writer.commands.writerEdit({ ...beats("B"), order: [], create: [], removeBeats: ["B"], removeComments: ["c"] }, stamp).kind, "written");
  assert.equal(peer.commands.setCommentBody({ comment: "c" }, "Changed").kind, "written");
  assert.equal(peer.commands.resolveComment({ comment: "c" }, { by: "Sam", at: stamp.at }).kind, "written");
  noticeDeliver(peer, writer);
  noticeDeliver(writer, peer);
  assert.equal(writer.commands.writerEdit({ ...beats("C"), pastedComments: { copies: [{ ...note, rowId: "C" }], moves: [] } }, stamp).kind, "written");
  noticeDeliver(writer, peer);
  assert.deepEqual(writer.document(), peer.document());
  const [thread] = writer.document().comments;
  assert.deepEqual([thread?.rowId, thread?.body, thread?.resolved, thread?.resolvedBy], ["C", "Changed", true, "Sam"]);
  assert.deepEqual(thread?.replies, note.replies);
});
test("pasted Production records validate together and resolve concurrent imports of the same prop", t => {
  const seed = convertedScript(structureScript({ A: "Original" }));
  const state = Y.encodeStateAsUpdate(seed.doc);
  seed.close();
  const a = noticeCopy(state, 2), b = noticeCopy(state, 3);
  t.after(a.close);
  t.after(b.close);
  const person = { id: "p1", name: "Pat" };
  const prop = { id: "t_mug", name: "Mug", cat: "prop", notes: "Blue <b-cam>", owner: person.id, status: "have" };
  const shot = { id: "original", name: "gulls", origin: "script", owner: person.id, props: [{ id: prop.id, name: prop.name }] };
  const production = { tags: [prop], people: [person], shots: [shot] };
  const plan = (id: string): NativeWriterEdit => ({
    order: [{ kind: "beat", id: "A" }, { kind: "beat", id }],
    create: [{ id, narration: [], visual: [{ atom: "broll", id: shot.id, text: "B-roll:", marks: {} },
      { text: " gulls", marks: {} }], fields: {} }],
    marks: [], paragraphs: [], splices: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: [],
    pastedProduction: production
  });
  const before = a.encodeState(), original = structuredClone(production);
  for (const invalid of [
    { people: [person, { ...person, id: "p2", name: "PAT" }] }, { people: [] }, { people: [{ ...person, name: "" }] },
    { tags: [prop, prop] }, { tags: [prop, { ...prop, id: "t_cup", name: "mug" }] },
    ...[{ cat: "unknown" }, { status: "lost" }, { name: "" }, { owner: "missing" }, { notes: "Unsafe\u0007" }].map(change => ({ tags: [{ ...prop, ...change }] })),
    { shots: [{ ...shot, props: [{ id: "t_wrong", name: "Mug" }] }] }
  ]) {
    const pastedProduction = { ...production, ...invalid };
    assert.equal(a.commands.writerEdit({ ...plan("B"), pastedProduction }, stamp).kind, "refused", JSON.stringify(invalid));
    assert.deepEqual(a.encodeState(), before);
    assert.equal(a.commands.undo().kind, "unchanged");
  }
  assert.equal(a.commands.writerEdit(plan("B"), stamp).kind, "written");
  assert.equal(b.commands.writerEdit(plan("C"), stamp).kind, "written");
  assert.deepEqual(production, original);
  assert.notEqual(a.document().productionTags[1]?.id, b.document().productionTags[1]?.id);
  noticeDeliver(b, a);
  noticeDeliver(a, b);
  const both = a.document();
  assert.deepEqual(both, b.document());
  assert.equal(both.productionTags.length, 2);
  assert.equal(both.productionTags[0]?.name, "lamp");
  assert.equal(both.productionTags[1]?.name, "Mug");
  assert.equal(both.brollShots.length, 2);
  for (const item of both.brollShots) {
    assert.ok(both.people.some(person => person.id === item.owner && person.name === "Pat"));
    assert.deepEqual(item.props, [{ id: both.productionTags[1]?.id, name: "Mug" }]);
  }
  assert.equal(a.commands.undo().kind, "written");
  noticeDeliver(a, b);
  assert.deepEqual(a.document(), b.document());
  assert.equal(a.document().brollShots.length, 1);
  assert.equal(a.document().productionTags[1]?.notes, "Blue <b-cam>");
  assert.equal(a.commands.redo().kind, "written");
  noticeDeliver(a, b);
  assert.deepEqual(a.document(), both);
  assert.deepEqual(b.document(), both);
});

test("concurrent pastes of one B-roll beat own distinct shots through Undo and Redo", t => {
  const seed = convertedScript(structureScript({ A: "Original" }));
  const state = Y.encodeStateAsUpdate(seed.doc);
  seed.close();
  const a = noticeCopy(state, 2), b = noticeCopy(state, 3);
  t.after(a.close);
  t.after(b.close);
  const shot = { id: "original", name: "gulls", origin: "script", notes: "Dusk", props: [] };
  const plan = (id: string): NativeWriterEdit => ({
    order: [{ kind: "beat", id: "A" }, { kind: "beat", id }],
    create: [{ id, narration: [], visual: [{ atom: "broll", id: shot.id, text: "B-roll:", marks: {} },
      { text: " gulls", marks: {} }], fields: {} }],
    marks: [], paragraphs: [], splices: [], removeBeats: [], removeHeadings: [], removeComments: [], stamped: [],
    pastedProduction: { shots: [shot], people: [], tags: [] }
  });
  const before = a.encodeState();
  for (const pastedShots of [[shot, shot], [{ ...shot, id: "missing" }], [{ ...shot, owner: "absent" }], [{ ...shot, props: [null] }]]) {
    assert.equal(a.commands.writerEdit({ ...plan("B"), pastedProduction: { shots: pastedShots, people: [], tags: [] } }, stamp).kind, "refused");
    assert.deepEqual(a.encodeState(), before);
  }
  assert.equal(a.commands.writerEdit(plan("B"), stamp).kind, "written");
  assert.equal(b.commands.writerEdit(plan("C"), stamp).kind, "written");
  const left = a.document().brollShots[0]?.id, right = b.document().brollShots[0]?.id;
  assert.ok(left && right && left !== right);
  noticeDeliver(b, a);
  noticeDeliver(a, b);
  const both = a.document();
  assert.deepEqual(both, b.document());
  assert.equal(both.brollShots.length, 2);
  for (const [id, key] of [["B", left], ["C", right]]) {
    assert.ok(both.rows.find(row => row.id === id)?.visualText?.includes('data-broll-id="' + key + '"'));
  }
  assert.equal(a.commands.undo().kind, "written");
  noticeDeliver(a, b);
  assert.deepEqual(a.document(), b.document());
  assert.deepEqual(a.document().brollShots.map(item => item.id), [right]);
  assert.equal(a.commands.redo().kind, "written");
  noticeDeliver(a, b);
  assert.deepEqual(a.document(), both);
  assert.deepEqual(b.document(), both);
});

function content(doc: { readonly rows: FlowDoc["rows"]; readonly sections?: unknown }) {
  return {
    rows: doc.rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => key !== "updatedAt" && key !== "updatedBy"))),
    sections: doc.sections
  };
}

const comparisons: {
  name: string;
  range: FlowRange;
  run: (doc: FlowDoc, range: FlowRange, ports: FlowPorts) => FlowOutcome;
}[] = [
  ...([[2, 4], [0, 4], [2, 6], [6, 0]] as const).map(([a, b]) => ({
    name: "Visual on narration selection " + a + " to " + b,
    range: { anchor: beatPos("A", a), head: beatPos("A", b) },
    run: (doc: FlowDoc, range: FlowRange, ports: FlowPorts) => setVisualForRange(doc, range, "new shot", ports)
  })),
  { name: "backward cross-beat cut", range: { anchor: beatPos("D", 2), head: beatPos("A", 2) },
    run: (doc, range, ports) => replaceRange(doc, range, [], ports) },
  { name: "Enter at the start of the first heading", range: caretAt(headingPos("intro", 0)),
    run: (doc, range, ports) => enterInHeading(doc, range.head, ports) },
  { name: "multiline paste in narration", range: { anchor: beatPos("A", 2), head: beatPos("A", 4) },
    run: (doc, range, ports) => pasteText(doc, range, ["first", "second", "third"], ports) },
  { name: "structured paste with a heading in narration", range: caretAt(beatPos("A", 2)),
    run: (doc, range, ports) => pasteFlowRange(doc, range, {
      text: "in", wholeIds: ["inserted"], rows: [{ id: "inserted", audioText: "<strong>in</strong>", visualText: "insert shot" }],
      headers: [{ scene: { id: "copied", firstSceneId: "inserted", name: "Inserted heading" }, index: 0 }]
    }, ports) },
  { name: "cross-beat bold", range: { anchor: beatPos("A", 2), head: beatPos("B", 3) },
    run: (doc, range, ports) => setMarkAcross(doc, range, "b", ports) }
];

for (const [writerId, peerId] of [[2, 3], [3, 2]] as const) {
  test("refusing interior heading Enter preserves the peer's concurrent suffix deletion " + writerId, t => {
    const seed = convertedScript(structureScript({ A: "Narration" }, {}, [{ id: "intro", name: "Intro title", before: "A" }]));
    const state = Y.encodeStateAsUpdate(seed.doc);
    seed.close();
    const writer = noticeCopy(state, writerId), peer = noticeCopy(state, peerId);
    t.after(writer.close);
    t.after(peer.close);
    const doc = writer.document(), range = caretAt(headingPos("intro", 5));
    const ports = { ...createFlowLoadRuntime().ports, operations: { id: "writer", by: stamp.by } };
    const outcome = enterInHeading(doc, range.head, ports);
    assert.ok(outcome && "rows" in outcome);
    assert.equal(outcome.rows[0]?.audioText, " title");
    assert.equal(writerEditPlan(doc, outcome, range, ports), null);
    assert.equal(peer.commands.renameHeading(noticeRange(peer, "intro", "name", 5, 11), "").kind, "written");
    noticeDeliver(peer, writer);
    noticeDeliver(writer, peer);
    assert.deepEqual(writer.document(), peer.document());
    assert.deepEqual(writer.document().rows.map(row => row.audioText), ["Narration"]);
    assert.equal(storedSceneName(writer.document(), "intro"), "Intro");
    assert.equal(writer.commands.undo().kind, "unchanged");
  });
}

for (const { name, range, run } of comparisons) {
  test("native Writer matches standalone for " + name, t => {
    const seed = convertedScript(structureScript({ A: "abcdef", B: "<em>ghij</em>kl", C: "mnopqr", D: "stuvwx", E: "yz" },
      { A: "opening shot", C: "cutaway", D: "closing shot" },
      [{ id: "intro", name: "Intro title", before: "A" }, { id: "body", name: "Body", before: "C" }]));
    const state = Y.encodeStateAsUpdate(seed.doc);
    seed.close();
    const writer = noticeCopy(state, 2), peer = noticeCopy(state, 3);
    t.after(() => { writer.close(); peer.close(); });
    const original = writer.document();
    const before: FlowDoc = { rows: original.rows, sections: original.sections, comments: [] };
    const { ports } = createFlowLoadRuntime();
    const expected = run(before, range, ports);
    assert.ok(expected && "rows" in expected);
    const traced = { ...createFlowLoadRuntime().ports, operations: { id: "writer", by: stamp.by } };
    const nativeResult = run(before, range, traced);
    assert.ok(nativeResult && "rows" in nativeResult && nativeResult.ops);
    assert.deepEqual(content(nativeResult), content(expected));
    const plan = writerEditPlan(before, nativeResult, range, traced);
    assert.ok(plan);
    assert.deepEqual(writer.commands.writerEdit(plan, stamp), { kind: "written" });
    assert.deepEqual(content(writer.document()), content(expected));
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.deepEqual(peer.commands.undo(), { kind: "unchanged" });
    assert.equal(writer.commands.undo().kind, "written");
    assert.deepEqual(content(writer.document()), content(original));
    assert.deepEqual(writer.commands.undo(), { kind: "unchanged" });
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
    assert.equal(writer.commands.redo().kind, "written");
    assert.deepEqual(content(writer.document()), content(expected));
    noticeDeliver(writer, peer);
    assert.deepEqual(peer.document(), writer.document());
  });
}

test("native Writer multiline paste keeps a concurrent edit in the split suffix", t => {
  const state = compoundSeed({ A: "abcdef", B: "next" });
  const writer = noticeCopy(state, 2), peer = noticeCopy(state, 3);
  t.after(() => { writer.close(); peer.close(); });
  const before: FlowDoc = { rows: writer.document().rows, comments: [] };
  const range = caretAt(beatPos("A", 2));
  const { ports } = createFlowLoadRuntime();
  const traced = { ...ports, operations: { id: "writer", by: stamp.by } };
  const outcome = pasteText(before, range, ["first", "second"], traced);
  assert.ok(outcome && "rows" in outcome);
  const plan = writerEditPlan(before, outcome, range, traced);
  assert.ok(plan);
  assert.equal(writer.commands.writerEdit(plan, stamp).kind, "written");
  assert.equal(peer.commands.replaceText(noticeRange(peer, "A", "narration", 4), [{ text: "!", marks: {} }]).kind, "written");
  noticeDeliver(writer, peer);
  noticeDeliver(peer, writer);
  assert.deepEqual(writer.document(), peer.document());
  assert.deepEqual(writer.document().rows.map(row => row.audioText), ["abfirst", "secondcd!ef", "next"]);
  assert.equal(writer.commands.undo().kind, "written");
  noticeDeliver(writer, peer);
  assert.deepEqual(writer.document(), peer.document());
  assert.deepEqual(writer.document().rows.map(row => row.audioText), ["abcd!ef", "next"]);
});

test("native Writer multiline paste matches standalone at and across joined narration seams", t => {
  const state = compoundSeed({ A: "ab", B: "cd", C: "ef" });
  const seed = noticeCopy(state, 2);
  t.after(seed.close);
  assert.equal(seed.commands.joinRow("B", "A", " / ").kind, "written");
  assert.equal(seed.commands.joinRow("C", "B", " ").kind, "written");
  const joined = seed.encodeState();
  const before: FlowDoc = { rows: seed.document().rows, comments: [] };
  assert.deepEqual(before.rows.map(row => row.audioText), ["ab / cd ef"]);
  const ports = { ...createFlowLoadRuntime().ports, operations: { id: "writer", by: stamp.by } };
  const ranges = [[2, 2], [3, 3], [4, 4], [5, 5], [1, 6], [4, 7], [5, 8]] as const;
  for (const [from, to, first] of [...ranges.map(([from, to]) => [from, to, "One"] as const), [5, 5, ""] as const]) {
    const writer = noticeCopy(joined, 3);
    try {
      const range = { anchor: beatPos("A", from), head: beatPos("A", to) };
      const outcome = pasteText(before, range, [first, "Two", "Three"], ports);
      assert.ok(outcome && "rows" in outcome);
      const plan = writerEditPlan(before, outcome, range, ports);
      assert.ok(plan);
      assert.equal(writer.commands.writerEdit(plan, stamp).kind, "written");
      assert.deepEqual(content(writer.document()), content(outcome), `${from} to ${to}`);
    } finally {
      writer.close();
    }
  }
});

for (const operation of ["cut", "paste"] as const) {
  test(`native Writer cross-beat ${operation} matches standalone at every pair of joined offsets`, t => {
    const seed = noticeCopy(compoundSeed({ A: "ab", B: "cd", C: "ef", D: "gh" }), 2);
    t.after(seed.close);
    assert.equal(seed.commands.joinRow("B", "A", " / ").kind, "written");
    assert.equal(seed.commands.joinRow("D", "C", " / ").kind, "written");
    const state = seed.encodeState(), original = seed.document();
    const before: FlowDoc = { rows: original.rows, comments: [] };
    assert.deepEqual(before.rows.map(row => row.audioText), ["ab / cd", "ef / gh"]);
    const ports = { ...createFlowLoadRuntime().ports, operations: { id: "writer", by: stamp.by } };
    for (let from = 0; from <= 7; from++) for (let to = 0; to <= 7; to++) {
      const writer = noticeCopy(state, 3), peer = noticeCopy(state, 4);
      try {
        const a = beatPos("A", from), c = beatPos("C", to);
        const range = (from + to) % 2 ? { anchor: c, head: a } : { anchor: a, head: c };
        const outcome = operation === "cut" ? replaceRange(before, range, [], ports) : pasteText(before, range, ["One", "Two"], ports);
        assert.ok(outcome && "rows" in outcome);
        const plan = writerEditPlan(before, outcome, range, ports);
        assert.ok(plan);
        const noOp = operation === "cut" && from === 7 && to === 0;
        assert.equal(writer.commands.writerEdit(plan, stamp).kind, noOp ? "unchanged" : "written", `${from} to ${to}`);
        noticeDeliver(writer, peer);
        assert.deepEqual(peer.document(), writer.document());
        assert.deepEqual(content(writer.document()), content(outcome), `${from} to ${to}`);
        if (!noOp) assert.equal(writer.commands.undo().kind, "written");
        assert.deepEqual(writer.commands.undo(), { kind: "unchanged" });
        noticeDeliver(writer, peer);
        assert.deepEqual(peer.document(), writer.document());
        assert.deepEqual(content(writer.document()), content(original));
      } finally {
        writer.close();
        peer.close();
      }
    }
  });
}

for (const inline of [false, true]) for (const [writerId, peerId] of [[3, 4], [4, 3]] as const) {
  test(`native Writer split carries peer typing in an empty ${inline ? "inline" : "segment-head"} suffix (${writerId}, ${peerId})`, t => {
    const seed = noticeCopy(inline ? compoundSeed({ A: "ab" }) : compoundSeed({ A: "ab", B: "" }, { B: "shot" }), 2);
    let suffix = "B";
    if (inline) {
      const split = seed.commands.splitRow(noticeRange(seed, "A", "narration", 2));
      assert.equal(split.kind, "written");
      suffix = split.created;
      assert.equal(seed.commands.replaceText(noticeRange(seed, suffix, "visual", 0), [{ text: "shot", marks: {} }]).kind, "written");
    }
    assert.equal(seed.commands.joinRow(suffix, "A", " / ").kind, "written");
    const state = seed.encodeState();
    seed.close();
    const writer = noticeCopy(state, writerId), peer = noticeCopy(state, peerId);
    t.after(() => { writer.close(); peer.close(); });
    const before: FlowDoc = { rows: writer.document().rows, comments: [] };
    const range = caretAt(beatPos("A", 1));
    const ports = { ...createFlowLoadRuntime().ports, operations: { id: "writer", by: stamp.by } };
    const outcome = pasteText(before, range, ["One", "Two"], ports);
    assert.ok(outcome && "rows" in outcome);
    const plan = writerEditPlan(before, outcome, range, ports);
    assert.ok(plan);
    assert.equal(writer.commands.writerEdit(plan, stamp).kind, "written");
    assert.deepEqual(content(writer.document()), content(outcome));
    assert.equal(peer.commands.replaceText(noticeRange(peer, suffix, "narration", 0), [{ text: "!", marks: {} }]).kind, "written");
    noticeDeliver(peer, writer);
    noticeDeliver(writer, peer);
    assert.deepEqual(writer.document(), peer.document());
    assert.deepEqual(writer.document().rows.map(row => [row.audioText, row.visualText]), [["aOne", "shot"], ["Twob / !", ""]]);
    assert.equal(writer.commands.undo().kind, "written");
    assert.deepEqual(writer.commands.undo(), { kind: "unchanged" });
    noticeDeliver(writer, peer);
    assert.deepEqual(writer.document(), peer.document());
    assert.deepEqual(writer.document().rows.map(row => [row.audioText, row.visualText]), [["ab / !", "shot"]]);
    assert.equal(writer.commands.redo().kind, "written");
    noticeDeliver(writer, peer);
    assert.deepEqual(writer.document(), peer.document());
    assert.deepEqual(writer.document().rows.map(row => [row.audioText, row.visualText]), [["aOne", "shot"], ["Twob / !", ""]]);
  });
}

for (const from of [0, 2]) {
  test("a Visual split at " + from + " preserves a peer deletion inside the selected narration", t => {
    const state = compoundSeed({ A: "abcdef" });
    const writer = noticeCopy(state, 2), peer = noticeCopy(state, 3);
    t.after(() => { writer.close(); peer.close(); });
    const before: FlowDoc = { rows: writer.document().rows, comments: [] };
    const range = { anchor: beatPos("A", from), head: beatPos("A", 5) };
    const ports = { ...createFlowLoadRuntime().ports, operations: { id: "writer", by: stamp.by } };
    const result = setVisualForRange(before, range, "Desk", ports);
    assert.ok(result && "rows" in result);
    const plan = writerEditPlan(before, result, range, ports);
    assert.ok(plan);
    assert.equal(writer.commands.writerEdit(plan, stamp).kind, "written");
    assert.equal(peer.commands.deleteText(noticeRange(peer, "A", "narration", 3, 4)).kind, "written");
    noticeDeliver(writer, peer);
    noticeDeliver(peer, writer);
    assert.deepEqual(writer.document(), peer.document());
    assert.equal(writer.document().rows.find(row => row.visualText === "Desk")?.audioText, from ? "ce" : "abce");
    assert.equal(writer.commands.undo().kind, "written");
    noticeDeliver(writer, peer);
    assert.deepEqual(writer.document(), peer.document());
    assert.deepEqual(writer.document().rows.map(row => row.audioText), ["abcef"]);
  });
}

test("native Writer cross-beat bold preserves a concurrent deletion of a selected letter", t => {
  const state = compoundSeed({ A: "abcdef", B: "ghijkl" });
  const writer = noticeCopy(state, 2), peer = noticeCopy(state, 3);
  t.after(() => { writer.close(); peer.close(); });
  const before: FlowDoc = { rows: writer.document().rows, comments: [] };
  const range = { anchor: beatPos("A", 2), head: beatPos("B", 3) };
  const { ports } = createFlowLoadRuntime();
  const traced = { ...ports, operations: { id: "writer", by: stamp.by } };
  const outcome = setMarkAcross(before, range, "b", traced);
  assert.ok(outcome && "rows" in outcome);
  const plan = writerEditPlan(before, outcome, range, traced);
  assert.ok(plan);
  assert.equal(writer.commands.writerEdit(plan, stamp).kind, "written");
  assert.equal(peer.commands.deleteText(noticeRange(peer, "A", "narration", 3, 4)).kind, "written");
  noticeDeliver(writer, peer);
  noticeDeliver(peer, writer);
  assert.deepEqual(writer.document(), peer.document());
  assert.deepEqual(writer.document().rows.map(row => row.audioText), ["ab<strong>cef</strong>", "<strong>ghi</strong>jkl"]);
  assert.equal(writer.commands.undo().kind, "written");
  noticeDeliver(writer, peer);
  assert.deepEqual(writer.document(), peer.document());
  assert.deepEqual(writer.document().rows.map(row => row.audioText), ["abcef", "ghijkl"]);
});

test("native writer splice preserves structured runs as one undoable peer update", t => {
  const state = compoundSeed({ A: "abcdef", B: "ghijkl" });
  const writer = noticeCopy(state, 2), peer = noticeCopy(state, 3);
  t.after(() => { writer.close(); peer.close(); });
  const original = writer.document();
  const edit = {
    splices: [{ id: "A", name: false, from: 2, to: 4, insert: [{ runs: [
      { text: "bold", marks: { b: true as const } },
      { text: " link", marks: { href: "https://example.com/" } }
    ] }] }],
    marks: [], removeBeats: [], removeHeadings: [], removeComments: [], create: [], order: [], paragraphs: [], stamped: ["A"]
  };
  assert.deepEqual(writer.commands.writerEdit(edit, stamp), { kind: "written" });
  noticeDeliver(writer, peer);
  assert.deepEqual(peer.document(), writer.document());
  assert.match(writer.document().rows[0]?.audioText ?? "", /<strong>bold<\/strong>/);
  assert.match(writer.document().rows[0]?.audioText ?? "", /<a href=/);
  assert.equal(writer.commands.undo().kind, "written");
  noticeDeliver(writer, peer);
  assert.deepEqual(writer.document().rows.map(row => row.audioText), original.rows.map(row => row.audioText));
  assert.deepEqual(peer.document().rows.map(row => row.audioText), original.rows.map(row => row.audioText));
});

test("native writer refuses an invalid later splice without applying an earlier splice", t => {
  const state = compoundSeed({ A: "abcdef", B: "ghijkl" });
  const writer = noticeCopy(state, 2), peer = noticeCopy(state, 3);
  t.after(() => { writer.close(); peer.close(); });
  const original = writer.encodeState();
  const edit = {
    splices: [
      { id: "A", name: false, from: 1, to: 2, insert: [{ runs: [{ text: "X", marks: {} }] }] },
      { id: "B", name: false, from: 0, to: 99, insert: [{ runs: [{ text: "Y", marks: {} }] }] }
    ],
    marks: [], removeBeats: [], removeHeadings: [], removeComments: [], create: [], order: [], paragraphs: [], stamped: []
  };
  assert.deepEqual(writer.commands.writerEdit(edit, stamp), { kind: "refused", reason: "range" });
  assert.deepEqual(writer.encodeState(), original);
  assert.deepEqual(writer.commands.undo(), { kind: "unchanged" });
});

test("native Writer refuses a split without its boundary before applying any prepared writes", t => {
  const writer = noticeCopy(compoundSeed({ A: "abcdef" }), 2);
  t.after(writer.close);
  const original = writer.encodeState();
  const before: FlowDoc = { rows: writer.document().rows, comments: [] };
  const range = caretAt(beatPos("A", 2));
  const { ports } = createFlowLoadRuntime();
  const traced = { ...ports, operations: { id: "writer", by: stamp.by } };
  const outcome = pasteText(before, range, ["first", "second"], traced);
  assert.ok(outcome && "rows" in outcome);
  const plan = writerEditPlan(before, outcome, range, traced);
  assert.ok(plan);
  const splices = plan.splices.map(change => ({ ...change, insert: change.insert.filter(chunk => !chunk.boundary) }));
  assert.deepEqual(writer.commands.writerEdit({ ...plan, splices }, stamp), { kind: "refused", reason: "range" });
  assert.deepEqual(writer.encodeState(), original);
  assert.deepEqual(writer.commands.undo(), { kind: "unchanged" });
});

test("native Writer refuses an invalid later mark before formatting the earlier range", t => {
  const writer = noticeCopy(compoundSeed({ A: "abcdef", B: "ghijkl" }), 2);
  t.after(writer.close);
  const original = writer.encodeState();
  const before: FlowDoc = { rows: writer.document().rows, comments: [] };
  const range = { anchor: beatPos("A", 2), head: beatPos("B", 3) };
  const { ports } = createFlowLoadRuntime();
  const traced = { ...ports, operations: { id: "writer", by: stamp.by } };
  const outcome = setMarkAcross(before, range, "b", traced);
  assert.ok(outcome && "rows" in outcome);
  const plan = writerEditPlan(before, outcome, range, traced);
  assert.ok(plan);
  const marks = plan.marks.map(mark => mark.id === "B" ? { ...mark, on: "true" as unknown as boolean } : mark);
  assert.deepEqual(writer.commands.writerEdit({ ...plan, marks }, stamp), { kind: "refused", reason: "range" });
  assert.deepEqual(writer.encodeState(), original);
  assert.deepEqual(writer.commands.undo(), { kind: "unchanged" });
});

test("writer edit no-op does not create an undo entry", t => {
  const writer = noticeCopy(compoundSeed({ A: "abcdef" }), 2);
  t.after(writer.close);
  const edit = { splices: [], marks: [], removeBeats: [], removeHeadings: [], removeComments: [], create: [], order: [], paragraphs: [], stamped: [] };
  assert.deepEqual(writer.commands.writerEdit(edit, stamp), { kind: "unchanged" });
  assert.deepEqual(writer.commands.undo(), { kind: "unchanged" });
});

test("writer edit validates title against the document title policy and skips unchanged titles", t => {
  const writer = noticeCopy(compoundSeed({ A: "abcdef" }), 2);
  t.after(writer.close);
  const original = writer.encodeState();
  const base = { splices: [], marks: [], removeBeats: [], removeHeadings: [], removeComments: [], create: [], order: [], paragraphs: [], stamped: [] };
  const currentTitle = writer.document().title;
  assert.deepEqual(writer.commands.writerEdit({ ...base, title: currentTitle }, stamp), { kind: "unchanged" });
  assert.deepEqual(writer.commands.undo(), { kind: "unchanged" });
  const withBeat = {
    ...base,
    order: [{ kind: "beat" as const, id: "A" }, { kind: "beat" as const, id: "B" }],
    create: [{ id: "B", narration: [{ text: "Extra", marks: {} }], visual: [], fields: {} }],
    stamped: ["B"]
  };
  for (const invalidTitle of ["x".repeat(301), "Line\nBreak", "bad\u0007title"]) {
    assert.deepEqual(writer.commands.writerEdit({ ...withBeat, title: invalidTitle }, stamp), { kind: "refused", reason: "range" });
    assert.deepEqual(writer.encodeState(), original);
    assert.deepEqual(writer.commands.undo(), { kind: "unchanged" });
  }
});
