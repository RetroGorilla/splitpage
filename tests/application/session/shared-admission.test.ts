import { test } from "node:test";
import assert from "node:assert/strict";
import { UNSUPPORTED, fakeReplica, sharedCommand, sharedHarness } from "./shared-session-support.ts";

function fixture() {
  const replica = fakeReplica({ title: "Admission", rows: [{ id: "R1", audioText: "ab" }] });
  return { ...sharedHarness(replica.port), command: sharedCommand("length") };
}

const REACHED = { kind: "rejected", reason: UNSUPPORTED };

test("local admission refusal and failure come before the command itself; unregister lets the same command through", () => {
  const h = fixture(), error = new Error("admission failure");
  try {
    const stop = h.session.beforeCommand(() => false);
    assert.deepEqual(h.session.run(h.command), { kind: "rejected", reason: "buffer-pending" });
    assert.equal(h.undo.length, 0);
    stop(); stop();
    const stopFailure = h.session.beforeCommand(() => { throw error; });
    assert.deepEqual(h.session.run(h.command), { kind: "failed", error });
    assert.equal(h.undo.length, 0);
    stopFailure();
    assert.deepEqual(h.session.run(h.command), REACHED);
  } finally { h.session.dispose(); }
});

test("a listener that announces its refusal marks the refusal notified, and a silent one leaves it for the caller", () => {
  const h = fixture();
  try {
    const stopAnnounced = h.session.beforeCommand(() => "announced");
    assert.deepEqual(h.session.run(h.command), { kind: "rejected", reason: "buffer-pending", notified: true });
    assert.deepEqual(h.session.admit(), { kind: "rejected", reason: "buffer-pending", notified: true });
    stopAnnounced();
    const stopSilent = h.session.beforeCommand(() => false);
    assert.deepEqual(h.session.admit(), { kind: "rejected", reason: "buffer-pending" });
    stopSilent();
    assert.equal(h.session.admit(), null);
  } finally { h.session.dispose(); }
});

test("admission can run a command before the waiting one without recursively calling itself", () => {
  const h = fixture(), order: string[] = [];
  try {
    h.session.beforeCommand(() => {
      order.push("admit");
      assert.deepEqual(h.session.run(h.command), REACHED);
      order.push("typing");
      return true;
    });
    assert.deepEqual(h.session.run(h.command), REACHED);
    order.push("next");
    assert.deepEqual(order, ["admit", "typing", "next"]);
  } finally { h.session.dispose(); }
});

test("disposing during admission refuses the waiting command and clears admissions", () => {
  const h = fixture();
  let calls = 0;
  h.session.beforeCommand(() => { calls++; h.session.dispose(); return true; });
  assert.deepEqual(h.session.run(h.command), { kind: "rejected", reason: "disposed" });
  h.session.beforeCommand(() => { assert.fail("A disposed session must not register an admission"); });
  assert.deepEqual(h.session.run(h.command), { kind: "rejected", reason: "disposed" });
  assert.equal(calls, 1);
});
