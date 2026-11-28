import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import * as Y from "yjs";
import { buildNativeRestoreUpdate } from "../../../../src/adapters/collab/native/restore.ts";
import { toPlainText } from "../../../../src/core/text/projections.ts";
import { anchor, open, receive, seed, view, written } from "./restore-harness.ts";
import type { RestoreTestSession } from "./restore-harness.ts";

const writerId = 1201;
const guestId = 1202;
const beat = (id: string) => ({ kind: "beat", id } as const);
const variants = 4;
const trialsPerClass = 100;

interface TrialCommands {
  readonly writeHead: (session: RestoreTestSession) => void;
  readonly editGuest: (session: RestoreTestSession, sawHead: boolean) => void;
}

function type(session: RestoreTestSession, id: string, offset: number, text: string, cell: "narration" | "visual" = "narration") {
  written(session.commands.typeText(anchor(session, offset, offset, id, cell), text, {}));
}

function move(session: RestoreTestSession, id: string, before: string) {
  written(session.commands.moveBlocks([beat(id)], beat(before)));
}

function trialVersion(): { old: Uint8Array; shot: string } {
  const base = open(seed({
    rows: [
      { id: "A", audioText: "abcdefghijklmnop", visualText: "visual" },
      { id: "B", audioText: "qrstuvwxyz" },
      { id: "C", audioText: "0123456789" },
      { id: "D", audioText: "ABCDEF" },
      { id: "E", audioText: "GHIJKL" },
      { id: "F", audioText: "MNOPQR" },
      { id: "G", audioText: "STUVWXYZ" }
    ],
    productionTags: [
      { id: "t_lamp", name: "Lamp", cat: "prop" },
      { id: "t_card", name: "Card", cat: "prop" },
      { id: "t_desk", name: "Desk", cat: "prop" }
    ],
    people: [{ id: "crew", name: "Crew" }]
  }));
  try {
    type(base, "C", 0, "B-roll: Window", "visual");
    written(base.commands.closeBroll("C"));
    const [shot] = base.document().brollShots;
    assert.ok(shot);
    written(base.commands.changeRegistry({ kind: "addProp", id: shot.id, prop: "Lamp" }));
    written(base.commands.changeRegistry({ kind: "addProp", id: shot.id, prop: "Card" }));
    return { old: base.encodeState(), shot: shot.id };
  } finally { base.close(); }
}

function ordinaryTyping(index: number): TrialCommands {
  const cell = index % variants < 2 ? "narration" : "visual";
  const at = 1 + Math.floor(index / variants) % 3;
  const token = `{${index}}`;
  return {
    writeHead: session => type(session, "A", 0, "!", cell),
    editGuest(session, sawHead) {
      const from = at + Number(sawHead);
      if (index % 2 === 0) type(session, "A", from, token, cell);
      else written(session.commands.replaceText(anchor(session, from, from + 1, "A", cell), [{ text: token, marks: {} }]));
    }
  };
}

function overlappingTyping(index: number): TrialCommands {
  const at = 2 + Math.floor(index / variants) % 8;
  const token = `{${index}}`;
  switch (index % variants) {
    case 0: return {
      writeHead: session => type(session, "A", at, "!!"),
      editGuest: (session, sawHead) => type(session, "A", at + Number(sawHead), token)
    };
    case 1: return {
      writeHead: session => type(session, "A", at, "!"),
      editGuest: (session, sawHead) => written(session.commands.replaceText(
        anchor(session, at - 1, at + 1 + Number(sawHead)), [{ text: token, marks: {} }]))
    };
    case 2: return {
      writeHead: session => written(session.commands.deleteText(anchor(session, at, at + 2))),
      editGuest: (session, sawHead) => type(session, "A", at + 2 * Number(!sawHead), token)
    };
    default: return {
      writeHead: session => type(session, "A", at, "!!"),
      editGuest: (session, sawHead) => written(session.commands.deleteText(anchor(session, at - 1, at + 1 + 2 * Number(sawHead))))
    };
  }
}

function beatMoves(index: number): TrialCommands {
  const moves = [
    ["B", "E", "B", "G"], ["E", "B", "E", "A"], ["B", "D", "E", "A"], ["F", "B", "C", "E"]
  ] as const;
  const scenario = moves[index % variants];
  assert.ok(scenario);
  const [headBeat, headBefore, guestBeat, guestBefore] = scenario;
  return {
    writeHead: session => move(session, headBeat, headBefore),
    editGuest: session => move(session, guestBeat, guestBefore)
  };
}

function formattingAndTags(index: number): TrialCommands {
  const at = 2 + Math.floor(index / variants) % 7;
  const from = index % 2 === 0 ? at - 1 : at + 1;
  const change = index % variants < 2
    ? { kind: "plain", mark: index % 2 === 0 ? "b" : "u", on: true } as const
    : { kind: "tag", id: "t:prop:lamp", on: true } as const;
  return {
    writeHead: session => written(session.commands.formatText(anchor(session, at, at + 3), { kind: "plain", mark: "i", on: true })),
    editGuest: session => written(session.commands.formatText(anchor(session, from, from + 3), change))
  };
}

function productionAndBroll(index: number, shot: string): TrialCommands {
  const notes = `Take ${index}`;
  switch (index % variants) {
    case 0: return {
      writeHead: session => written(session.commands.changeRegistry({ kind: "set", collection: "shots", ids: [shot], fields: { notes: "Old take" } })),
      editGuest: session => written(session.commands.changeRegistry({ kind: "set", collection: "shots", ids: [shot], fields: { notes } }))
    };
    case 1: return {
      writeHead: session => written(session.commands.changeRegistry({ kind: "set", collection: "tags", ids: ["t_lamp"], fields: { status: "have" } })),
      editGuest: session => written(session.commands.changeRegistry({ kind: "set", collection: "tags", ids: ["t_lamp"], fields: { notes } }))
    };
    case 2: return {
      writeHead: session => written(session.commands.changeRegistry({ kind: "removeProp", id: shot, prop: "t_lamp" })),
      editGuest: session => written(session.commands.changeRegistry({ kind: "addProp", id: shot, prop: "Desk" }))
    };
    default: return {
      writeHead: session => written(session.commands.changeRegistry({ kind: "create", collection: "people", fields: { name: "Later crew" } })),
      editGuest: session => written(session.commands.changeRegistry({ kind: "create", collection: "tags", fields: { name: notes, cat: "prop" } }))
    };
  }
}

function assertNoDoubledText(actual: ReturnType<typeof view>, baseline: ReturnType<typeof view>, expected: ReturnType<typeof view>, label: string) {
  const counts = (projection: ReturnType<typeof view>, cell: "narration" | "visual") => {
    const result = new Map<string, number>();
    for (const row of projection.rows) for (const letter of toPlainText(row?.[cell] ?? [])) {
      result.set(letter, (result.get(letter) ?? 0) + 1);
    }
    return result;
  };
  for (const cell of ["narration", "visual"] as const) {
    const original = counts(baseline, cell), intended = counts(expected, cell);
    for (const [letter, count] of counts(actual, cell)) {
      assert.ok(count <= Math.max(original.get(letter) ?? 0, intended.get(letter) ?? 0), `${label}, unexpected or doubled "${letter}" in ${cell}`);
    }
  }
  assert.equal(new Set(actual.document.rows.map(row => row.id)).size, actual.document.rows.length, `${label}, duplicate beat`);
}

function runTrial(old: Uint8Array, commands: TrialCommands, index: number, label: string, noop = false, removed = false): boolean {
  const live = open(old, writerId), oracle = open(old, guestId), observer = open(old, 1203);
  const before = Y.encodeStateVector(live.ydoc);
  const original = view(oracle);
  try {
    commands.writeHead(live);
    const headline = view(live);
    assert.equal(isDeepStrictEqual(headline, original), noop, `${label}, setup must distinguish a restore from its control`);
    const head = Y.encodeStateAsUpdate(live.ydoc, before);
    const sawHead = removed || Math.floor(index / variants) % 2 === 0;
    const guest = open(sawHead ? live.encodeState() : old, guestId);
    try {
      const guestBefore = Y.encodeStateVector(guest.ydoc);
      const beforeEdit = view(guest);
      commands.editGuest(guest, sawHead);
      assert.notDeepEqual(view(guest), beforeEdit, `${label}, guest command must have a visible effect`);
      const edit = Y.encodeStateAsUpdate(guest.ydoc, guestBefore);
      if (!removed) commands.editGuest(oracle, false);
      const intended = view(oracle);
      const restore = buildNativeRestoreUpdate(live.ydoc, old);
      assert.equal(restore === null, noop, `${label}, wrong restore/no-op decision`);
      const restores = restore ? [restore] : [];
      for (const update of [...restores, edit]) receive(live, update);
      for (const update of [head, ...restores, ...restores]) receive(guest, update);
      view(observer);
      for (const update of [edit, ...restores, head, edit]) receive(observer, update);
      const actual = view(live);
      assert.deepEqual(view(guest), actual, `${label}, guest diverged`);
      assert.deepEqual(view(observer), actual, `${label}, out-of-order receiver diverged`);
      const reopened = open(guest.encodeState(), 1204);
      try { assert.deepEqual(view(reopened), actual, `${label}, reopened reader diverged`); } finally { reopened.close(); }
      assertNoDoubledText(actual, original, intended, label);
      for (const row of actual.rows) {
        assert.ok(row);
        anchor(live, 0, 0, row.id);
        anchor(live, 0, 0, row.id, "visual");
      }
      return isDeepStrictEqual(actual, intended);
    } finally { guest.close(); }
  } finally { live.close(); oracle.close(); observer.close(); }
}

for (const [name, scenario] of [
  ["ordinary typing", ordinaryTyping],
  ["overlapping typing", overlappingTyping],
  ["beat moves", beatMoves],
  ["formatting and tags", formattingAndTags],
  ["Production and B-roll records", productionAndBroll]
] as const) {
  test(`restore trial: ${name}`, context => {
    const { old, shot } = trialVersion();
    const misses: number[] = [];
    for (let index = 0; index < trialsPerClass; index++) {
      if (!runTrial(old, scenario(index, shot), index, `${name} ${index + 1}`)) misses.push(index + 1);
    }
    context.diagnostic(`${name}: ${trialsPerClass - misses.length}/${trialsPerClass}, missed seeds: ${misses.join(", ") || "none"}`);
    assert.ok(misses.length <= trialsPerClass * 0.1, `${name} fell below 90%`);
  });
}

test("restore trial controls: both no-op and untouched edits survive on every delivery", context => {
  const { old } = trialVersion();
  let noops = 0, untouched = 0;
  for (let index = 0; index < trialsPerClass; index++) {
    const editGuest = (session: RestoreTestSession) => type(session, "F", index % 6, `{${index}}`);
    if (runTrial(old, {
      writeHead(session) {
        if (index % 2 === 0) return;
        type(session, "A", 0, "!");
        written(session.commands.undo());
      },
      editGuest
    }, index, `no-op control ${index + 1}`, true)) noops++;
    if (runTrial(old, {
      writeHead: session => written(session.commands.deleteText(anchor(session, 3, 5))),
      editGuest
    }, index, `untouched control ${index + 1}`)) untouched++;
  }
  context.diagnostic(`no-op: ${noops}/${trialsPerClass}, untouched: ${untouched}/${trialsPerClass}`);
  assert.equal(noops, trialsPerClass);
  assert.equal(untouched, trialsPerClass);
});

test("restore trial counts edits inside a removed beat separately", context => {
  const { old } = trialVersion();
  const removedCases = 20;
  let hidden = 0;
  for (let index = 0; index < removedCases; index++) {
    let added: string;
    const matchesOld = runTrial(old, {
      writeHead(session) {
        const id = written(session.commands.insertAdjacentBeat("D", "below")).created;
        assert.ok(id);
        added = id;
      },
      editGuest: session => type(session, added, 0, `{${index}}`, index % 2 === 0 ? "narration" : "visual")
    }, index, `removed beat ${index + 1}`, false, true);
    if (matchesOld) hidden++;
  }
  context.diagnostic(`edits inside a removed beat hidden: ${hidden}/${removedCases}, excluded from the five classes`);
  assert.equal(hidden, removedCases);
});
