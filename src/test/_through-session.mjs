import assert from "node:assert/strict";
import { liveSession } from "../bootstrap/wiring/session-owner.ts";
import { undoOwner } from "../bootstrap/wiring/undo.ts";

export async function oneEdit(gesture, afterStop) {
  const before = undoOwner().sizes();
  const generation = liveSession().generation();
  const seen = [];
  const stop = liveSession().subscribe((c) => seen.push(c));
  try {
    gesture();
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    stop();
  }
  afterStop?.();
  assert.equal(seen.length, 1, "one publication for one gesture");
  assert.equal(seen[0].kind, "edit");
  assert.equal(liveSession().generation(), generation + 1, "one generation");
  assert.equal(undoOwner().sizes().undo, before.undo + 1, "one undo entry");
  return seen[0].changes;
}

export async function throughSession(gesture, afterStop) {
  const changes = await oneEdit(gesture, afterStop);
  assert.equal(changes.whole, false, "the session is told exactly what changed, not just that something did");
  return changes;
}
