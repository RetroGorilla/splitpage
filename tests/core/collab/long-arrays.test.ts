import assert from "node:assert/strict";
import { test } from "node:test";
import { projectSharedJoinGroups, projectSharedJoinedUnits } from "../../../src/core/collab/projection/joins.ts";
import type { SharedProjectionBeatStructure } from "../../../src/core/collab/projection/joins.ts";
import type { SharedProjectionUnit } from "../../../src/core/collab/projection/tag-extents.ts";

const LONG = 300000;
const units = (count: number, value = "x"): SharedProjectionUnit[] => Array.from({ length: count }, () => ({ value, marks: [] }));

test("a joined row whose parts hold 300,000 units joins them as the same row of 3 units does, scaled", () => {
  const joined = (size: number) => projectSharedJoinedUnits([{ units: units(size), glue: "" }, { units: units(size, "y"), glue: "" }], [], false);
  assert.deepEqual(joined(3), [...units(3), ...units(3, "y")]);
  const long = joined(LONG);
  assert.equal(long.length, 2 * LONG);
  assert.deepEqual(long, [...units(LONG), ...units(LONG, "y")]);
});

function star(size: number): SharedProjectionBeatStructure[] {
  return [{ id: "R", removed: false, joins: [] }, ...Array.from({ length: size }, (_, index) => ({ id: "C" + String(index).padStart(6, "0"), removed: false,
    joins: [{ id: "j" + index, into: "R", glue: "" as const }] }))];
}
function ring(size: number): SharedProjectionBeatStructure[] {
  return Array.from({ length: size }, (_, index) => ({ id: "C" + String(index).padStart(6, "0"), removed: false,
    joins: [{ id: "j" + index, into: "C" + String((index + 1) % size).padStart(6, "0"), glue: "" as const }] }));
}
const ids = (size: number, from = 0) => Array.from({ length: size - from }, (_, index) => "C" + String(index + from).padStart(6, "0"));

test("a root with 300,000 rows joined into it groups them in the same order as a root with 3 does, scaled", () => {
  const order = (size: number) => projectSharedJoinGroups(star(size)).map(group => group.members.map(member => member.id));
  assert.deepEqual(order(3), [["R", ...ids(3)]]);
  assert.deepEqual(order(LONG), [["R", ...ids(LONG)]]);
});

test("a cycle of 300,000 joined rows groups them in the same order as a cycle of 3 does, scaled", () => {
  const order = (size: number) => projectSharedJoinGroups(ring(size)).map(group => [group.cyclic, group.members.map(member => member.id)]);
  assert.deepEqual(order(3), [[true, ids(3)]]);
  assert.deepEqual(order(LONG), [[true, ids(LONG)]]);
});
