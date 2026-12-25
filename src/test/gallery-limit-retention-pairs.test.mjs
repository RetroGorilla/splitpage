import test from "node:test";
import assert from "node:assert/strict";
import { seededCase, expectedGallery, load, edit, assertGallery, reopen } from "./_gallery-limit.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { mergeStates } from "../bootstrap/wiring/document-merge.ts";

test("A5 and A7: 3,000 seeded pairs keep both copies' additions and reach a migration and file fixpoint", () => {
  let full = 0, fullLinks = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    const c = seededCase(seed);
    const expected = expectedGallery(c);
    if (expected.pictures.length >= 61) full++;
    if (expected.links.length >= 20) fullLinks++;
    const base = load(c.row), mine = edit(base, c.mine), theirs = edit(base, c.theirs);
    for (const ancestor of [base, null]) {
      for (const [left, right] of [[mine, theirs], [theirs, mine]]) {
        const { merged } = mergeStates(ancestor, left, right);
        assertGallery(merged, expected, seed);
        assert.deepEqual(migrateRows(structuredClone(merged)), merged, "migration fixpoint, seed " + seed);
        assert.deepEqual(reopen(merged), merged, "file fixpoint, seed " + seed);
      }
    }
  }
  assert.ok(full >= 100, full + " galleries reached the item limit");
  assert.ok(fullLinks >= 100, fullLinks + " galleries reached the link limit");
});
