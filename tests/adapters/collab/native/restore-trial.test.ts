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
const trialsPerClass = 100;
const beatIds = ["A", "B", "C", "D", "E", "F", "G"];
const textBeats = ["A", "B", "G"];
const tags = ["t_lamp", "t_card", "t_desk"];

interface TrialCommands {
  readonly key: readonly unknown[];
  readonly writeHead: (session: RestoreTestSession) => void;
  readonly editGuest: (session: RestoreTestSession, sawHead: boolean) => void;
}

function seededRandom(seed: number): () => number {
  let state = Math.imul(seed + 1, 0x9e3779b9);
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}

function choose<T>(random: () => number, entries: readonly T[]): T {
  const chosen = entries[Math.floor(random() * entries.length)];
  assert.ok(chosen !== undefined);
  return chosen;
}

function type(session: RestoreTestSession, id: string, offset: number, text: string, cell: "narration" | "visual" = "narration") {
  written(session.commands.typeText(anchor(session, offset, offset, id, cell), text, {}));
}

function move(session: RestoreTestSession, id: string, before: string) {
  written(session.commands.moveBlocks([beat(id)], beat(before)));
}

function trialVersion(): { old: Uint8Array; shots: readonly string[] } {
  const base = open(seed({
    rows: [
      { id: "A", audioText: "abcdefghijklmnop", visualText: "visual" },
      { id: "B", audioText: "qrstuvwxyz", visualText: "camera" },
      { id: "C", audioText: "0123456789" },
      { id: "D", audioText: "ABCDEF" },
      { id: "E", audioText: "GHIJKL" },
      { id: "F", audioText: "MNOPQR" },
      { id: "G", audioText: "STUVWXYZ", visualText: "lights" }
    ],
    productionTags: [
      { id: "t_lamp", name: "Lamp", cat: "prop" },
      { id: "t_card", name: "Card", cat: "prop" },
      { id: "t_desk", name: "Desk", cat: "prop" }
    ],
    people: [{ id: "crew", name: "Crew" }]
  }));
  try {
    for (const [id, name] of [["C", "Window"], ["D", "Stairs"], ["E", "Door"], ["F", "Hall"]] as const) {
      type(base, id, 0, `B-roll: ${name}`, "visual");
      written(base.commands.closeBroll(id));
    }
    const shots = base.document().brollShots.map(shot => {
      assert.ok(shot);
      written(base.commands.changeRegistry({ kind: "addProp", id: shot.id, prop: "Lamp" }));
      written(base.commands.changeRegistry({ kind: "addProp", id: shot.id, prop: "Card" }));
      return shot.id;
    });
    return { old: base.encodeState(), shots };
  } finally { base.close(); }
}

function ordinaryTyping(random: () => number): TrialCommands {
  const cell = choose(random, ["narration", "visual"] as const), id = choose(random, textBeats);
  const at = choose(random, [1, 2, 3, 4]), replace = choose(random, [false, true]);
  return {
    key: [id, cell, at, replace],
    writeHead: session => type(session, id, 0, "!", cell),
    editGuest(session, sawHead) {
      const from = at + Number(sawHead);
      if (replace) written(session.commands.replaceText(anchor(session, from, from + 1, id, cell), [{ text: "{}", marks: {} }]));
      else type(session, id, from, "{}", cell);
    }
  };
}

function overlappingTyping(random: () => number): TrialCommands {
  const id = choose(random, textBeats), at = choose(random, [2, 3, 4, 5, 6]);
  const variant = choose(random, [0, 1, 2, 3]), key = [id, at, variant];
  switch (variant) {
    case 0: return {
      key,
      writeHead: session => type(session, id, at, "!!"),
      editGuest: (session, sawHead) => type(session, id, at + Number(sawHead), "{}")
    };
    case 1: return {
      key,
      writeHead: session => type(session, id, at, "!"),
      editGuest: (session, sawHead) => written(session.commands.replaceText(
        anchor(session, at - 1, at + 1 + Number(sawHead), id), [{ text: "{}", marks: {} }]))
    };
    case 2: return {
      key,
      writeHead: session => written(session.commands.deleteText(anchor(session, at, at + 2, id))),
      editGuest: (session, sawHead) => type(session, id, at + 2 * Number(!sawHead), "{}")
    };
    default: return {
      key,
      writeHead: session => type(session, id, at, "!!"),
      editGuest: (session, sawHead) => written(session.commands.deleteText(anchor(session, at - 1, at + 1 + 2 * Number(sawHead), id)))
    };
  }
}

function beatMoves(random: () => number): TrialCommands {
  const headBeat = choose(random, beatIds);
  const headBefore = choose(random, beatIds.filter((id, i) => id !== headBeat && beatIds[i - 1] !== headBeat));
  const moved = beatIds.filter(id => id !== headBeat);
  moved.splice(moved.indexOf(headBefore), 0, headBeat);
  const guestBeat = choose(random, [headBeat, choose(random, beatIds.filter(id => id !== headBeat))]);
  const guestBefore = choose(random, beatIds.filter((id, i) =>
    id !== guestBeat && beatIds[i - 1] !== guestBeat && moved[moved.indexOf(id) - 1] !== guestBeat));
  return {
    key: [headBeat, headBefore, guestBeat, guestBefore],
    writeHead: session => move(session, headBeat, headBefore),
    editGuest: session => move(session, guestBeat, guestBefore)
  };
}

function formattingAndTags(random: () => number): TrialCommands {
  const id = choose(random, textBeats), at = choose(random, [2, 3, 4]);
  const from = at + choose(random, [-1, 0, 1]);
  const change = choose(random, [
    { kind: "plain", mark: "b", on: true },
    { kind: "plain", mark: "u", on: true },
    { kind: "tag", id: "t:prop:lamp", on: true },
    { kind: "tag", id: "t:prop:card", on: true }
  ] as const);
  return {
    key: [id, at, from, change],
    writeHead: session => written(session.commands.formatText(anchor(session, at, at + 3, id), { kind: "plain", mark: "i", on: true })),
    editGuest: session => written(session.commands.formatText(anchor(session, from, from + 3, id), change))
  };
}

function productionAndBroll(random: () => number, shots: readonly string[]): TrialCommands {
  const headShot = choose(random, shots), guestShot = choose(random, shots);
  if (choose(random, [0, 1, 2]) === 0) {
    const prop = choose(random, tags.slice(0, 2));
    return {
      key: ["props", headShot, guestShot, prop],
      writeHead: session => written(session.commands.changeRegistry({ kind: "removeProp", id: headShot, prop })),
      editGuest: session => written(session.commands.changeRegistry({ kind: "addProp", id: guestShot, prop: "Desk" }))
    };
  }

  const headCollection = choose(random, ["tags", "shots"] as const);
  const guestCollection = choose(random, ["tags", "shots"] as const);
  const headId = headCollection === "shots" ? headShot : choose(random, tags);
  const guestRecord = guestCollection === "shots" ? guestShot : choose(random, tags);
  const headField = choose(random, ["notes", "status"] as const);
  const guestField = headId === guestRecord ? "notes" : choose(random, ["notes", "status"] as const);
  return {
    key: [headCollection, headId, headField, guestCollection, guestRecord, guestField],
    writeHead: session => written(session.commands.changeRegistry({ kind: "set", collection: headCollection, ids: [headId],
      fields: { [headField]: headField === "notes" ? "First take" : headCollection === "tags" ? "sourcing" : "shot" } })),
    editGuest: session => written(session.commands.changeRegistry({ kind: "set", collection: guestCollection, ids: [guestRecord],
      fields: { [guestField]: guestField === "notes" ? "Second take" : guestCollection === "tags" ? "have" : "shot" } }))
  };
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

function runTrial(old: Uint8Array, commands: TrialCommands, sawHead: boolean, label: string, noop = false, removed = false): boolean {
  const live = open(old, writerId), oracle = open(old, guestId), observer = open(old, 1203);
  const before = Y.encodeStateVector(live.ydoc);
  const original = view(oracle);
  try {
    commands.writeHead(live);
    const headline = view(live);
    assert.equal(isDeepStrictEqual(headline, original), noop, `${label}, setup must distinguish a restore from its control`);
    const head = Y.encodeStateAsUpdate(live.ydoc, before);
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
    const { old, shots } = trialVersion();
    const misses: number[] = [];
    const distinct = new Set<string>();
    for (let index = 0; index < trialsPerClass; index++) {
      const random = seededRandom(index);
      const commands = scenario(random, shots), sawHead = random() < 0.5;
      distinct.add(JSON.stringify([commands.key, sawHead]));
      if (!runTrial(old, commands, sawHead, `${name} ${index + 1}`)) misses.push(index + 1);
    }
    context.diagnostic(`${name}: ${trialsPerClass - misses.length}/${trialsPerClass}, ${distinct.size} distinct cases, missed seeds: ${misses.join(", ") || "none"}`);
    assert.ok(misses.length <= trialsPerClass * 0.1, `${name} fell below 90%`);
  });
}

test("restore trial controls: both no-op and untouched edits survive on every delivery", context => {
  const { old } = trialVersion();
  let noops = 0, untouched = 0;
  const noOpCases = new Set<string>(), untouchedCases = new Set<string>();
  for (let index = 0; index < trialsPerClass; index++) {
    const random = seededRandom(index), guestBeat = choose(random, textBeats);
    const at = choose(random, [0, 1, 2, 3, 4, 5, 6]);
    const sawHead = random() < 0.5, cancelled = random() < 0.5;
    const headBeat = choose(random, beatIds.filter(id => id !== guestBeat));
    const from = choose(random, [1, 2, 3, 4]);
    const noOpKey = [cancelled, cancelled ? headBeat : null, guestBeat, at];
    const untouchedKey = [headBeat, from, guestBeat, at];
    noOpCases.add(JSON.stringify([noOpKey, cancelled && sawHead]));
    untouchedCases.add(JSON.stringify([untouchedKey, sawHead]));
    const editGuest = (session: RestoreTestSession) => type(session, guestBeat, at, "{}");
    if (runTrial(old, {
      key: noOpKey,
      writeHead(session) {
        if (!cancelled) return;
        type(session, headBeat, 0, "!");
        written(session.commands.undo());
      },
      editGuest
    }, sawHead, `no-op control ${index + 1}`, true)) noops++;
    if (runTrial(old, {
      key: untouchedKey,
      writeHead: session => written(session.commands.deleteText(anchor(session, from, from + 2, headBeat))),
      editGuest
    }, sawHead, `untouched control ${index + 1}`)) untouched++;
  }
  context.diagnostic(`no-op: ${noops}/${trialsPerClass}, ${noOpCases.size} distinct cases`);
  context.diagnostic(`untouched: ${untouched}/${trialsPerClass}, ${untouchedCases.size} distinct cases`);
  assert.equal(noops, trialsPerClass);
  assert.equal(untouched, trialsPerClass);
});

test("restore trial counts edits inside a removed beat separately", context => {
  const { old } = trialVersion();
  const removedCases = 20;
  let hidden = 0;
  const distinct = new Set<string>();
  for (let index = 0; index < removedCases; index++) {
    const random = seededRandom(index), after = choose(random, beatIds);
    const cell = choose(random, ["narration", "visual"] as const), key = [after, cell];
    distinct.add(JSON.stringify(key));
    let added: string;
    const matchesOld = runTrial(old, {
      key,
      writeHead(session) {
        const id = written(session.commands.insertAdjacentBeat(after, "below")).created;
        assert.ok(id);
        added = id;
      },
      editGuest: session => type(session, added, 0, "{}", cell)
    }, true, `removed beat ${index + 1}`, false, true);
    if (matchesOld) hidden++;
  }
  context.diagnostic(`edits inside a removed beat hidden: ${hidden}/${removedCases}, ${distinct.size} distinct cases, excluded from the five classes`);
  assert.equal(hidden, removedCases);
});
