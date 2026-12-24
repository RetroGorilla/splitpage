import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { bootNativeEntrySwitchFixture, stopNativeEntrySwitchFixture, nativeEntrySwitchFixture } from "./native-entry-switch-support.ts";
import { setSoloFormat4Enabled } from "../../src/bootstrap/wiring/solo-format4.ts";
import { leaveRunningSharedSession, activeBackend } from "../../src/bootstrap/wiring/shared-session.ts";
import { adoptReplacement, projectedSession } from "../../src/bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../../src/bootstrap/document-ports.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

before(async () => {
  await bootNativeEntrySwitchFixture();
  setSoloFormat4Enabled(true);
});
after(stopNativeEntrySwitchFixture);

async function collect(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    gc();
  }
}

async function shareAndLeave(n: number): Promise<WeakRef<object>[]> {
  const f = nativeEntrySwitchFixture();
  adoptReplacement(migrateRows({ title: "Solo " + n, rows: [{ id: "R" + n, audioText: "Words " + n }] }));
  assert.equal(projectedSession(), true);
  const solo = new WeakRef<object>(activeBackend() as object);
  const { outcome } = await f.enterNative();
  assert.deepEqual(outcome, { ok: true });
  const shared = new WeakRef<object>(activeBackend() as object);
  assert.deepEqual(leaveRunningSharedSession(), { ok: true });
  assert.deepEqual(f.errors, []);
  return [solo, shared];
}

test("sharing and leaving one script after another leaves no earlier session held", async () => {
  const earlier: WeakRef<object>[] = [];
  for (let n = 1; n <= 4; n++) earlier.push(...await shareAndLeave(n));
  adoptReplacement(migrateRows({ title: "Last", rows: [{ id: "R9", audioText: "Last words" }] }));
  await collect();
  assert.equal(earlier.filter(ref => ref.deref() !== undefined).length, 0, "earlier sessions still held, of " + earlier.length);
});
