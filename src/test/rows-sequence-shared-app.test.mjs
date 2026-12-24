import assert from "node:assert/strict";
import test from "node:test";
import { sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { assertEveryEdit, open, sequence } from "./_rows-sequence.mjs";

test("the table matches a fresh one through 330 random shared edits with a co-writer", async t => {
  const shared = window.__sharedTest, done = new Set();
  t.after(() => { if (sharedSession()) shared.leave(); });
  for (const seed of [0x5a17, 0x33c1, 0x0b2d]) {
    if (sharedSession()) shared.leave();
    open();
    assert.deepEqual(await shared.enter(), { ok: true });
    await sequence(t, seed, shared.nativePeer, done);
  }
  assertEveryEdit(done, true);
});
