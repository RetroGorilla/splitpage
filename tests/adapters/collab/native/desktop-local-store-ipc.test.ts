import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { desktopFixture, desktopTestCipher, replicasAt } from "./desktop-local-store-fixture.ts";
import { eventResult } from "./indexeddb-fixture.ts";
import { STORED } from "./local-store-fixture.ts";
import { RELAY_MAX_PAYLOAD_BYTES } from "../../../../shared/collaboration-transfer.ts";

const require = createRequire(import.meta.url);
const { MAX_REPLICA_UPDATE_BYTES }: { MAX_REPLICA_UPDATE_BYTES: number } = require("../../../../desktop/native-replica-files.ts");
const locked = { kind: "failed", reason: "locked" };
const closed = { kind: "failed", reason: "closed" };
const bytes = new Uint8Array([0, 0]);

test("desktop main validates every argument before accepting a replica request", async t => {
  const { directory, main, first } = await desktopFixture(t);
  const id = "valid";
  const opened = await first.invoke(["open", id]);
  assert.equal(opened.kind, "opened");
  const { lease } = opened;
  for (const request of [
    null, { op: "open", name: id }, [], ["initialize", id], ["open"], ["open", id, null],
    ["delete", id, "bytes"], ["delete", id, null, null], ["delete", false], ["open", ""], ["open", "a".repeat(65)],
    ["open", "name\n"], ["open", "../outside"], ["open", "a/../b"], ["open", "a/b/c"], ["open", "/name"],
    ["open", "a\\b"], ["open", "c:name"], ["open", "a\0b"], ["close", id, lease, false],
    ["close", id, lease.toUpperCase() + "!"], ["read", id, false, null], ["read", id, lease],
    ["read", id, lease, -1], ["read", id, lease, 1.5], ["read", id, lease, Infinity], ["read", id, lease, "1"],
    ["write", id, lease, 0, false, bytes], ["write", id, lease, 2 ** 53, false, bytes],
    ["write", id, lease, 1, 0, bytes], ["write", id, lease, 1, false, "bytes"],
    ["write", id, lease, 1, false, []], ["write", id, lease, 1, false, new Uint8Array()],
    ["write", id, lease, 1, false, bytes.buffer], ["write", id, lease, 1, false, new Uint8ClampedArray(2)],
    ["write", id, lease, 1, false, new Uint8Array(new SharedArrayBuffer(2))],
    ["write", id, lease, 1, false, new DataView(bytes.buffer)], ["write", id, lease, 1, false, new Uint16Array(2)],
    ["write", id, lease, 1, false, new Uint8Array(MAX_REPLICA_UPDATE_BYTES + 1).subarray(0, 1)], ["write", id, lease, 1, false, bytes, 0],
    ["write", id, lease, 1, false, bytes, new Uint8Array()],
    ["write", id, lease, 1, false, bytes, new Uint8Array(16_000_001).subarray(0, 1)],
    ["write", id, lease, 1, false, bytes, bytes, 0],
    ["read-journal", id, lease, null], ["read-journal", "../outside"],
    ["write-journal", id, lease],
    ["write-journal", id, lease, "bytes"],
    ["write-journal", id, lease, new Uint8Array()],
    ["write-journal", id, lease, new Uint8Array(new SharedArrayBuffer(2))],
    ["write-journal", id, lease, new Uint8Array(16_000_001).subarray(0, 1)],
    ["write-journal", id, lease, bytes, 0]
  ]) {
    await assert.rejects(main.handle(first.sender, request), /Invalid native replica request/);
  }
  assert.deepEqual(await readdir(directory), []);
  assert.deepEqual(await first.invoke(["read", id, lease, 0]), { kind: "read", entries: [] });
  assert.deepEqual(await first.invoke(["read-journal", id, lease]), { kind: "journal", bytes: null });
  const journalBytes = new Uint8Array([123, 125]);
  assert.deepEqual(await first.invoke(["write", id, lease, 1, false, bytes, journalBytes]), STORED);
  assert.deepEqual(await first.invoke(["read", id, lease, null]), {
    kind: "read", entries: [{ generation: 1, checkpoint: false, bytes }]
  });
  assert.deepEqual(await first.invoke(["read-journal", id, lease]), { kind: "journal", bytes: journalBytes });
  const updatedJournal = new Uint8Array([91, 93]);
  assert.deepEqual(await first.invoke(["write-journal", id, lease, updatedJournal]), STORED);
  assert.deepEqual(await first.invoke(["read-journal", id, lease]), { kind: "journal", bytes: updatedJournal });
  assert.deepEqual(await first.invoke(["write-journal", id, lease, new Uint8Array(16_000_001)]), { kind: "failed", reason: "quota" });
  const invalidGeneration = await first.invoke(["write", id, lease, 1, false, bytes]);
  assert.deepEqual(invalidGeneration, { kind: "failed", reason: "io" });
  assert.deepEqual(await first.invoke(["close", id, lease]), STORED);
});

test("a checkpoint larger than one relay transfer survives the IPC write and a restarted main process", async t => {
  const { first, restart } = await desktopFixture(t);
  const opened = await first.invoke(["open", "large"]);
  assert.equal(opened.kind, "opened");
  const large = new Uint8Array(RELAY_MAX_PAYLOAD_BYTES + 1).fill(7);
  assert.deepEqual(await first.invoke(["write", "large", opened.lease, 1, true, large]), STORED);
  assert.deepEqual(await first.invoke(["close", "large", opened.lease]), STORED);
  const reopened = restart();
  const lease = await reopened.invoke(["open", "large"]);
  assert.equal(lease.kind, "opened");
  const read = await reopened.invoke(["read", "large", lease.lease, null]);
  assert.equal(read.kind, "read");
  const [entry, ...others] = read.entries;
  assert.ok(entry);
  assert.deepEqual(others, []);
  assert.equal(entry.checkpoint, true);
  assert.equal(entry.bytes.byteLength, large.byteLength);
  assert.ok(entry.bytes.every((value: number) => value === 7));
});

test("leases belong to the claiming window and expire when a replacement opens", async t => {
  const { first, second } = await desktopFixture(t);
  const id = "lease";
  const opened = await first.invoke(["open", id]);
  assert.equal(opened.kind, "opened");
  const { lease } = opened;
  assert.deepEqual(await second.invoke(["open", id]), locked);
  assert.deepEqual(await second.invoke(["read", id, lease, null]), closed);
  assert.deepEqual(await second.invoke(["read-journal", id, lease]), closed);
  assert.deepEqual(await second.invoke(["read-journal", id]), locked);
  assert.deepEqual(await second.invoke(["write", id, lease, 1, false, bytes]), closed);
  assert.deepEqual(await second.invoke(["write-journal", id, lease, bytes]), closed);
  assert.deepEqual(await second.invoke(["close", id, lease]), closed);
  assert.deepEqual(await first.invoke(["close", id, lease]), STORED);
  const replacement = await first.invoke(["open", id]);
  assert.equal(replacement.kind, "opened");
  assert.deepEqual(await first.invoke(["read", id, lease, null]), closed);
  assert.deepEqual(await first.invoke(["read-journal", id, lease]), closed);
  assert.deepEqual(await first.invoke(["close", id, replacement.lease]), STORED);
});

test("a copy that belongs to a tab is neither read nor deleted from the list, even while that tab holds no lease", async t => {
  const { main, first } = await desktopFixture(t);
  const id = "attached";
  const opened = await first.invoke(["open", id]);
  assert.equal(opened.kind, "opened");
  assert.deepEqual(await first.invoke(["write-journal", id, opened.lease, bytes]), STORED);
  assert.deepEqual(await first.invoke(["close", id, opened.lease]), STORED);
  let attached = true;
  const catalogue = { note: async () => true, attached: () => attached, forgot: async () => {}, detached: async () => true, focus: () => false };
  const ask = (request: unknown[]) => main.handle(first.sender, request, undefined, catalogue);
  assert.deepEqual([await ask(["read-journal", id]), await ask(["delete", id])], [locked, locked]);
  attached = false;
  assert.deepEqual([await ask(["read-journal", id]), await ask(["delete", id])], [{ kind: "journal", bytes }, STORED]);
  assert.deepEqual(await ask(["read-journal", id]), { kind: "journal", bytes: null });
});

test("a journal whose replacement the disk refused is not given as this copy's answer, until a later write lands", async t => {
  const { first, intercept } = await desktopFixture(t);
  const id = "full-disk";
  const writeJournal = async (journal: Uint8Array) => {
    const opened = await first.invoke(["open", id]);
    assert.equal(opened.kind, "opened");
    const reply = await first.invoke(["write-journal", id, opened.lease, journal]);
    assert.deepEqual(await first.invoke(["close", id, opened.lease]), STORED);
    return reply;
  };
  const older = new Uint8Array([1]), newer = new Uint8Array([2]);
  assert.deepEqual(await writeJournal(older), STORED);
  assert.deepEqual(await first.invoke(["read-journal", id]), { kind: "journal", bytes: older });
  intercept("journal.new:write", async () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); });
  assert.deepEqual(await writeJournal(newer), { kind: "failed", reason: "quota" });
  assert.deepEqual(await first.invoke(["read-journal", id]), { kind: "journal", bytes: null });
  assert.deepEqual(await first.invoke(["delete", id, older]), locked);
  assert.deepEqual(await writeJournal(newer), STORED);
  assert.deepEqual(await first.invoke(["read-journal", id]), { kind: "journal", bytes: newer });
});

test("replica writes finish during a pending relay operation, and a stale result cannot replace membership",
  { timeout: 5000 }, async t => {
    const { directory } = await desktopFixture(t);
    const main = replicasAt(directory, undefined, desktopTestCipher(randomBytes(32)));
    const page = main.window();
    const name = "sharing";
    const opened = await page.invoke(["open", name]);
    assert.equal(opened.kind, "opened");
    const { lease } = opened;

    const guest = { role: "guest", token: "guest-fixture" } as const;
    const owner = { role: "owner", token: "owner-fixture" } as const;
    const request = ["membership", name, lease] as const;
    assert.deepEqual(await page.invoke(["join", name, lease, guest]), STORED);

    const entered = eventResult<undefined>(), release = eventResult<undefined>();
    const changing = main.handle(page.sender, [...request], async record => {
      assert.deepEqual(record, guest);
      entered.resolve(undefined);
      await release.promise;
      return owner;
    });
    await entered.promise;
    try {
      assert.deepEqual(await page.invoke(["write", name, lease, 1, false, bytes]), STORED);
      assert.deepEqual(await main.handle(page.sender, [...request], async () => owner), locked);
      assert.deepEqual(await page.invoke(["join", name, lease, owner]), STORED);
    } finally { release.resolve(undefined); }
    assert.deepEqual(await changing, closed);
    assert.deepEqual(await page.invoke([...request]), { kind: "membership", record: owner });
    const rotated = { ...owner, guestLinkToken: "new-guest-fixture" };
    assert.deepEqual(await main.handle(page.sender, [...request], async () => rotated), { kind: "membership", record: rotated });
    assert.deepEqual(await page.invoke([...request]), { kind: "membership", record: rotated });
    assert.deepEqual(await page.invoke(["close", name, lease]), STORED);
  });

for (const event of ["destroyed", "render-process-gone", "did-navigate"] as const) {
  test(`desktop keeps a lost renderer's lease until its active disk operation settles (${event})`, { timeout: 5000 }, async t => {
    const { first, second, intercept } = await desktopFixture(t);
    const id = "gone";
    const opened = await first.invoke(["open", id]);
    assert.equal(opened.kind, "opened");
    const entered = eventResult<undefined>(), finish = eventResult<undefined>();
    intercept("append:sync", async perform => {
      entered.resolve(undefined);
      await finish.promise;
      await perform();
    });
    const writing = first.invoke(["write", id, opened.lease, 1, false, bytes]);
    first.sender.emit(event);
    try {
      await entered.promise;
      assert.deepEqual(await second.invoke(["open", id]), locked);
      assert.deepEqual(await first.invoke(["read", id, opened.lease, null]), closed);
    } finally { finish.resolve(undefined); }
    assert.deepEqual(await writing, STORED);
    await setImmediate();
    const next = await second.invoke(["open", id]);
    assert.equal(next.kind, "opened");
    assert.deepEqual(await second.invoke(["read", id, next.lease, null]), {
      kind: "read", entries: [{ generation: 1, checkpoint: false, bytes }]
    });
    assert.deepEqual(await second.invoke(["close", id, next.lease]), STORED);
  });
}
