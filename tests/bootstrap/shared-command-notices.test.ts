import test from "node:test";
import assert from "node:assert/strict";
import { sharedCommandRefusalNotice, sharedCommandReport } from "../../src/bootstrap/wiring/ports/shared-command-notices.ts";
import { fakeReplica, sharedHarness } from "../application/session/shared-session-support.ts";
import { fakeNotices, fakeWriterBufferEffects } from "../features/fakes.ts";
import { TAG_RENAME_REFUSALS } from "../../src/core/production/tag-rename.ts";

for (const reason of ["visual-selection-unavailable", "buffer-heading-changed"]) {
  test(`rule 73: the shared buffer report maps ${reason} once without a write or standalone undo`, () => {
    const replica = fakeReplica({ rows: [{ id: "R1", audioText: "words" }] });
    const notices = fakeNotices(), fallback = fakeWriterBufferEffects();
    const h = sharedHarness(replica.port, { refused: sharedCommandRefusalNotice(notices.notices) });
    const report = sharedCommandReport(notices.notices, fallback.effects.report);
    try {
      const before = replica.port.project();
      report({ kind: "rejected", reason });
      assert.deepEqual(notices.shown.map(item => [item.message, item.kind]), [["This is not available in a shared session yet.", "warn"]]);
      assert.deepEqual(replica.port.project(), before);
      assert.deepEqual([h.undo, h.published, fallback.reports], [[], [], []]);
      report(h.session.refuse(reason));
      assert.equal(notices.shown.length, 2);
      assert.deepEqual(fallback.reports, []);
      const failure = { kind: "failed", error: new Error("Buffer failed") } as const;
      report(failure);
      assert.deepEqual(fallback.reports, [failure]);
      assert.equal(notices.shown.length, 2);
    } finally { h.session.dispose(); }
  });
}

for (const shared of [true, false]) {
  test(`a rename that a mention with hidden characters refuses says so in a ${shared ? "shared" : "solo"} script`, () => {
    const notices = fakeNotices();
    sharedCommandRefusalNotice(notices.notices, () => shared)(TAG_RENAME_REFUSALS.hidden);
    assert.deepEqual(notices.shown.map(item => [item.message, item.kind]),
      [["Not renamed: a mention of this tag holds hidden characters. Retype that mention, then rename again.", "warn"]]);
  });
}
for (const shared of [true, false]) {
  for (const [reason, message] of [
    ["native-selection-stale", "The editor lost your place. Click where you want to edit and try again."],
    ["native-input-pending", "An edit is still in progress. Finish it before trying again."]
  ] as const) {
    test((shared ? "shared" : "solo") + " input explains and logs " + reason + " once", t => {
      const notices = fakeNotices(), fallback = fakeWriterBufferEffects();
      const warn = t.mock.method(console, "warn", () => {});
      const refuse = sharedCommandRefusalNotice(notices.notices, () => shared);
      refuse(reason);
      sharedCommandReport(notices.notices, fallback.effects.report)({ kind: "rejected", reason, notified: true });
      assert.deepEqual(notices.shown.map(item => [item.message, item.kind]), [[message, "warn"]]);
      assert.deepEqual(warn.mock.calls.map(call => call.arguments), [["Editor input refused", reason]]);
      assert.deepEqual(fallback.reports, []);
    });
  }
}
