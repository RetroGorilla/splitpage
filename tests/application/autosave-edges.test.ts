import { test } from "node:test";
import assert from "node:assert/strict";
import { createAutoSavePolicy } from "../../src/application/save/autosave.ts";
import type { AutoSavePolicy } from "../../src/application/save/autosave.ts";
import { MAY_EDIT } from "./plan-views.ts";

interface Rig {
  policy: AutoSavePolicy;
  started: number[];
  stopped: unknown[];
}

function rig(): Rig {
  const started: number[] = [];
  const stopped: unknown[] = [];
  const policy = createAutoSavePolicy({
    capability: MAY_EDIT,
    timers: {
      start: function (_run: () => void, ms: number) { started.push(ms); return started.length; },
      stop: function (handle: unknown) { stopped.push(handle); }
    },
    enabledAtStart: function () { return true; },
    due: function () {},
    changed: function () {}
  });
  return { policy: policy, started: started, stopped: stopped };
}

test("turning autosave on while a save is already pending leaves the pending timers running", () => {
  const { policy, started, stopped } = rig();
  policy.schedule("file");
  assert.deepEqual(started, [2000, 15000]);
  policy.setEnabled(true);
  assert.equal(policy.pending(), true);
  assert.deepEqual(stopped, []);
  policy.setEnabled(false);
  assert.equal(policy.pending(), false);
  assert.deepEqual(stopped, [1, 2]);
});
