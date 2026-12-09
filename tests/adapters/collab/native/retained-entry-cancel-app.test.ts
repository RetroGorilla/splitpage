import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { bootApp, closeApp } from "../../../../src/test/_app-boot.mjs";
import { DB_NAME, seedSession } from "./local-store-fixture.ts";
import { eventResult } from "./indexeddb-fixture.ts";
import type { RetainedSharedScript } from "../../../../src/bootstrap/wiring/retained-shared-script.ts";
import type { SharedSwitchOutcome } from "../../../../src/bootstrap/wiring/shared-session.ts";
import { notices } from "../../../../src/bootstrap/wiring/ports/effects.ts";
import { collaborationSnapshot } from "../../../../src/bootstrap/wiring/collaboration-owner.ts";
import { draftRecoveryPorts } from "../../../../src/bootstrap/wiring/drafts.ts";

function hook() {
  return (window as unknown as { __sharedTest: {
    enterRetained: (entry: RetainedSharedScript, signal?: AbortSignal) => Promise<SharedSwitchOutcome>;
    leave: () => SharedSwitchOutcome | Promise<SharedSwitchOutcome>;
  } }).__sharedTest;
}

function invitation() {
  const source = seedSession({ A: "Retained narration" });
  try { return { token: randomBytes(32).toString("base64url"), state: source.encodeState() }; }
  finally { source.close(); }
}

before(async () => {
  localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
  await bootApp();
  const { localFilesOwner } = await import("../../../../src/bootstrap/wiring/local-files.ts");
  await localFilesOwner().tryResumeLastProject();
});
after(closeApp);

test("a retry straight after cancelling an entry whose device copy is still opening waits for that open", { timeout: 20_000 }, async t => {
  const shown: unknown[] = [];
  t.mock.method(notices, "show", (message: unknown) => { shown.push(message); return { dismiss() {} }; });
  const factory = window.indexedDB, open = factory.open.bind(factory);
  const reached = eventResult<undefined>(), gate = eventResult<undefined>();
  const hold = t.mock.method(factory, "open", (name: string, version?: number) => {
    const request = open(name, version);
    if (name === DB_NAME) request.addEventListener("success", event => {
      const success = request.onsuccess;
      request.onsuccess = null;
      reached.resolve(undefined);
      void gate.promise.then(() => { success?.call(request, event); });
    });
    return request;
  });
  const entry = { deployment: "local-fixture", script: "cancel-retry", connect: () => () => {} };
  const cancel = new AbortController();
  const first = hook().enterRetained({ ...entry, invitation: invitation() }, cancel.signal);
  await reached.promise;
  hold.mock.restore();
  cancel.abort();
  assert.deepEqual(await first, { ok: false, reason: "opening-pending" });

  const retry = hook().enterRetained({ ...entry, invitation: invitation() });
  gate.resolve(undefined);
  assert.deepEqual(await retry, { ok: true });
  t.after(async () => { if (collaborationSnapshot().active) await hook().leave(); });
  assert.equal(collaborationSnapshot().active, true);
  assert.deepEqual(shown.filter(message => message === "This shared script is already open in another tab."), []);
});

test("a rejected opening after cancellation does not block retrying or entering again", { timeout: 20_000 }, async t => {
  const entry = { deployment: "local-fixture", script: "cancel-rejected-open", invitation: invitation() };
  const reached = eventResult<undefined>(), opening = eventResult<DOMException>();
  const failure = new DOMException();
  // why: ordinary lock rejections become failure outcomes, so inject an error that escapes classification.
  Object.defineProperty(failure, "name", { get() { throw new Error("Open rejected"); } });
  const locks = navigator.locks, request = locks.request.bind(locks);
  let opens = 0;
  t.mock.method(locks, "request", (name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) => {
    if (name === `${DB_NAME}:${entry.deployment}/${entry.script}` && ++opens === 1) {
      reached.resolve(undefined);
      return opening.promise.then(error => { throw error; });
    }
    return request(name, options, callback);
  });
  t.after(async () => { if (collaborationSnapshot().active) await hook().leave(); });
  const cancel = new AbortController();
  const first = hook().enterRetained(entry, cancel.signal);
  let retry: Promise<SharedSwitchOutcome>;
  try {
    await reached.promise;
    cancel.abort();
    assert.deepEqual(await first, { ok: false, reason: "opening-pending" });
    const flush = t.mock.method(draftRecoveryPorts().drafts, "flush", async () => ({ ok: true as const }));
    retry = hook().enterRetained(entry);
    await nextTurn();
    assert.equal(flush.mock.callCount(), 1);
    assert.equal(opens, 1);
    flush.mock.restore();
  } finally {
    opening.resolve(failure);
  }
  const retried = await retry;
  const retryOpens = opens;
  if (retried.ok) assert.deepEqual(await hook().leave(), { ok: true });
  const following = await hook().enterRetained(entry);
  assert.deepEqual({ retried, retryOpens, following, opens }, {
    retried: { ok: true }, retryOpens: 2, following: { ok: true }, opens: 3
  });
});
