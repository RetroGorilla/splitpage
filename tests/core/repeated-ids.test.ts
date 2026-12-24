import { test } from "node:test";
import assert from "node:assert/strict";
import { separateMergeSides, separateRepeatedIds } from "../../src/core/repeated-ids.ts";
import type { DocumentShape } from "../../src/core/document/validated.ts";

const noCells = () => [];

interface Parts {
  readonly shots?: readonly (readonly [string, string, string?])[];
  readonly comments?: readonly (readonly [string, string])[];
}

function doc({ shots = [], comments = [] }: Parts): DocumentShape {
  return {
    title: "Repeats", docId: "d" + "5".repeat(32), rev: 0, schema: 5, rows: [], people: [], productionTags: [],
    brollShots: shots.map(([id, name, notes = ""]) => ({ id, name, notes })),
    comments: comments.map(([id, body]) => ({ id, body }))
  };
}

const shots = (side: DocumentShape) => side.brollShots.map(shot => [shot.id, shot.name, shot["notes"]].join(" "));
const comments = (side: DocumentShape) => side.comments.map(comment => [comment.id, comment["body"]].join(" "));
const damaged = () => doc({ shots: [["s", "Steam", "a"], ["s", "Hands", "b"]], comments: [["c", "first"], ["c", "second"]] });
const repaired = () => doc({ shots: [["s-1", "Steam", "a"], ["s", "Hands", "b"]], comments: [["c", "first"], ["c-1", "second"]] });

test("sides without a repeated id come back as the same objects", () => {
  const base = repaired(), mine = repaired(), theirs = repaired();
  const sides = separateMergeSides(base, mine, theirs, noCells);
  assert.equal(sides.base, base);
  assert.equal(sides.mine, mine);
  assert.equal(sides.theirs, theirs);
  assert.equal(separateRepeatedIds(base, noCells), base);
  assert.equal(separateMergeSides(null, mine, theirs, noCells).base, null);
});

test("three damaged copies of one file get the same ids, the same ones every time", () => {
  const sides = separateMergeSides(damaged(), damaged(), damaged(), noCells);
  assert.deepEqual(shots(sides.mine), ["s Steam a", "s-1 Hands b"]);
  assert.deepEqual(comments(sides.mine), ["c first", "c-1 second"]);
  assert.deepEqual(sides.base, sides.mine);
  assert.deepEqual(sides.theirs, sides.mine);
  assert.deepEqual(separateMergeSides(damaged(), damaged(), damaged(), noCells), sides);
});

test("a damaged base and file follow the ids the open copy already has", () => {
  const sides = separateMergeSides(damaged(), repaired(), damaged(), noCells);
  assert.deepEqual(shots(sides.base), shots(repaired()));
  assert.deepEqual(shots(sides.theirs), shots(repaired()));
  assert.deepEqual(comments(sides.theirs), comments(repaired()));
});

test("a damaged open copy follows a file that was repaired meanwhile", () => {
  const sides = separateMergeSides(damaged(), damaged(), repaired(), noCells);
  assert.deepEqual(shots(sides.mine), shots(repaired()));
  assert.deepEqual(shots(sides.base), shots(repaired()));
});

test("a record edited outside keeps the id its untouched neighbour leaves over", () => {
  const theirs = doc({ shots: [["s", "Kettle", "new"], ["s", "Hands", "b"]], comments: [["c", "first, edited"], ["c", "second"]] });
  const sides = separateMergeSides(damaged(), repaired(), theirs, noCells);
  assert.deepEqual(shots(sides.theirs), ["s-1 Kettle new", "s Hands b"]);
  assert.deepEqual(comments(sides.theirs), ["c first, edited", "c-1 second"]);
});

test("a third record added under a repeated id gets an id no side uses", () => {
  const theirs = doc({ comments: [["c", "first"], ["c", "second"], ["c", "third"]] });
  const sides = separateMergeSides(damaged(), repaired(), theirs, noCells);
  assert.deepEqual(comments(sides.theirs), ["c first", "c-1 second", "c-2 third"]);
});

test("a record that holds a suffixed id of its own does not lend it to a repeat", () => {
  const theirs = doc({ comments: [["c", "new one"], ["c", "new two"], ["c-1", "its own"]] });
  const sides = separateMergeSides(null, repaired(), theirs, noCells);
  assert.deepEqual(comments(sides.theirs), ["c new one", "c-2 new two", "c-1 its own"]);
});
