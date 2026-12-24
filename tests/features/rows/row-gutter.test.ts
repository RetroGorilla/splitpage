import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { gutterParts } from "../../../src/features/rows/row-gutter.ts";

const parts = (updatedAt: unknown) => gutterParts({ id: "r1", status: "todo", updatedBy: "Sam", updatedAt }, undefined, "#80bdfb", "24");

test("a beat whose edit time is damaged is drawn with its editor and no time", () => {
  for (const damaged of [JSON.parse('{"toString":1,"valueOf":1}'), JSON.parse('[{"toString":1}]'), {}, "yesterday"]) {
    const drawn = parts(damaged);
    assert.equal(drawn.stampExpires, Infinity);
    assert.match(drawn.meta, /title="Edited by Sam"/);
  }
});

test("a beat's edit time is drawn from a date or a number, and says when it goes out of date", () => {
  const hour = 3_600_000, at = Date.now() - 50 * hour;
  for (const edited of [at, new Date(at).toISOString()]) {
    const drawn = parts(edited);
    assert.match(drawn.meta, /title="Edited by Sam on .+".*>2 days</);
    assert.equal(drawn.stampExpires, at + 72 * hour);
  }
});
