import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import { createTabSuspension } from "../tab-suspension.ts";

const accessible = async () => true;

function fixture() {
  let attached = false;
  const calls = [];
  const contents = {
    isDestroyed: () => false,
    isDevToolsOpened: () => false,
    debugger: {
      isAttached: () => attached,
      attach: () => { attached = true; },
      detach: () => { attached = false; },
      sendCommand: async (method, options) => { calls.push(options?.state ?? method); }
    }
  };
  return { contents, calls, suspension: createTabSuspension(5) };
}

test("suspension checks eligibility again when the tab has been idle", async () => {
  const { contents, calls, suspension } = fixture();
  let eligible = true;
  suspension.idle(contents, () => eligible, accessible);
  eligible = false;
  await wait(15);
  assert.deepEqual(calls, []);
});

test("activation cancels a pending freeze", async () => {
  const { contents, calls, suspension } = fixture();
  suspension.idle(contents, () => true, accessible);
  await suspension.wake(contents);
  await wait(15);
  assert.deepEqual(calls, []);
});

test("activation during the file check prevents that check from freezing the tab", async () => {
  const { contents, calls, suspension } = fixture();
  const started = Promise.withResolvers();
  const checked = Promise.withResolvers();
  suspension.idle(contents, () => true, () => {
    started.resolve();
    return checked.promise;
  });
  const keepAlive = wait(20);
  await started.promise;
  await suspension.wake(contents);
  checked.resolve(true);
  await keepAlive;
  assert.deepEqual(calls, []);
});

test("a hidden eligible tab freezes and wakes without replacing the renderer", async () => {
  const { contents, calls, suspension } = fixture();
  suspension.idle(contents, () => true, accessible);
  await wait(15);
  assert.deepEqual(calls, ["frozen", "HeapProfiler.collectGarbage"]);
  await suspension.wake(contents);
  assert.deepEqual(calls, ["frozen", "HeapProfiler.collectGarbage", "active"]);
  assert.equal(contents.debugger.isAttached(), false);
});

test("excluded tabs stay awake for their renderer lifetime", async () => {
  const { contents, calls, suspension } = fixture();
  suspension.idle(contents, () => true, accessible);
  await wait(15);
  await suspension.exclude(contents);
  suspension.idle(contents, () => true, accessible);
  await wait(15);
  assert.deepEqual(calls, ["frozen", "HeapProfiler.collectGarbage", "active"]);
});
