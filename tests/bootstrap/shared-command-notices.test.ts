import test from "node:test";
import assert from "node:assert/strict";
import { sharedCommandRefusalNotice } from "../../src/bootstrap/wiring/ports/shared-command-notices.ts";
import { fakeNotices } from "../features/fakes.ts";
import { TAG_RENAME_REFUSALS } from "../../src/core/production/tag-rename.ts";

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
      const notices = fakeNotices();
      const warn = t.mock.method(console, "warn", () => {});
      const refuse = sharedCommandRefusalNotice(notices.notices, () => shared);
      refuse(reason);
      assert.deepEqual(notices.shown.map(item => [item.message, item.kind]), [[message, "warn"]]);
      assert.deepEqual(warn.mock.calls.map(call => call.arguments), [["Editor input refused", reason]]);
    });
  }
}
