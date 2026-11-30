import { test } from "node:test";
import assert from "node:assert/strict";
import { separateCompetingThreads } from "../../../src/application/recovery/competing-threads.ts";
import { sha256Hex } from "../../../src/core/document/ids.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

function threeSides() {
  const base = migrateRows({ rows: [{ id: "scene", audioText: "Script." }],
    comments: [{ id: "thread", rowId: "scene", body: "Original note", replies: [{ id: "reply", body: "Original reply" }] }] },
  fakeMigration().ports);
  return { base, mine: structuredClone(base), disk: structuredClone(base) };
}

test("a thread whose edits the merge combines without losing text is left as it is", () => {
  const { base, mine, disk } = threeSides();
  const [mineThread] = mine.comments, [diskThread] = disk.comments;
  assert.ok(mineThread && diskThread);
  mineThread.body = "Draft note";
  mineThread.replies?.push({ id: "mine-reply", body: "Draft added" });
  diskThread.replies?.push({ id: "disk-reply", body: "Disk added" });
  diskThread.resolved = true;
  const before = JSON.stringify([base, mine, disk]);
  assert.equal(separateCompetingThreads(base, mine, disk), mine);
  assert.equal(separateCompetingThreads(null, mine, disk), mine);
  assert.equal(JSON.stringify([base, mine, disk]), before);
});

test("the draft's copy of a thread whose text the merge would drop gets its own reserved id", () => {
  const { base, mine, disk } = threeSides();
  const wanted = "c-recovery-" + sha256Hex("thread\u0000thread").slice(0, 24);
  base.comments.push({ id: wanted, rowId: "scene", body: "Taken" });
  const [mineThread] = mine.comments, [diskThread] = disk.comments;
  assert.ok(mineThread && diskThread);
  mineThread.replies = [{ id: "reply", body: "Draft reply" }];
  diskThread.body = "Disk note";
  const before = JSON.stringify([base, mine, disk]);
  const got = separateCompetingThreads(base, mine, disk);
  assert.equal(JSON.stringify([base, mine, disk]), before);
  assert.notEqual(got, mine);
  assert.deepEqual(got.comments.map(c => c.id), [wanted + "-1"]);
  assert.deepEqual(got.comments[0], { ...mineThread, id: wanted + "-1" });
  assert.deepEqual(got.rows, mine.rows);
});

test("a disk-only note edit the newer draft copy would hide counts as lost text", () => {
  const { base, mine, disk } = threeSides();
  const [mineThread] = mine.comments, [diskThread] = disk.comments;
  assert.ok(mineThread && diskThread);
  mineThread.updatedAt = "2026-11-30T09:00:00.000Z";
  mineThread.replies?.push({ id: "mine-reply", body: "Draft added" });
  diskThread.body = "Disk note";
  assert.notEqual(separateCompetingThreads(base, mine, disk).comments[0]?.id, "thread");
});
