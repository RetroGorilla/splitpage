import { test } from "node:test";
import assert from "node:assert/strict";
import { keepCompetingThreadText } from "../../../src/application/recovery/competing-threads.ts";
import type { ValidatedDocument } from "../../../src/core/document/validated.ts";
import { mergeComments } from "../../../src/core/merge/rows.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";

function threeSides() {
  const base = migrateRows({ rows: [{ id: "scene", audioText: "Script." }],
    comments: [{ id: "thread", rowId: "scene", body: "Original note", author: "Ada",
      replies: [{ id: "reply", body: "Original reply", author: "Bo" }] }] },
  fakeMigration().ports);
  return { base, mine: structuredClone(base), disk: structuredClone(base) };
}

function thread(doc: ValidatedDocument) {
  const [comment] = doc.comments;
  assert.ok(comment);
  return comment;
}

function mergedTexts(base: ValidatedDocument | null, mine: ValidatedDocument, disk: ValidatedDocument): string[] {
  return mergeComments(base, mine, disk, "prepared-draft").flatMap(c => [String(c.body), ...(c.replies || []).map(r => String(r.body))]).sort();
}

test("a thread whose edits the merge already combines is left as it is", () => {
  const { base, mine, disk } = threeSides();
  thread(mine).body = "Draft note";
  thread(mine).replies?.push({ id: "mine-reply", body: "Draft added" });
  thread(disk).replies?.push({ id: "disk-reply", body: "Disk added" });
  thread(disk).resolved = true;
  const before = JSON.stringify([base, mine, disk]);
  assert.equal(keepCompetingThreadText(base, mine, disk), mine);
  assert.equal(JSON.stringify([base, mine, disk]), before);
});

test("text the merge would drop joins the draft's copy of the same thread as replies", () => {
  const { base, mine, disk } = threeSides();
  thread(mine).replies = [{ id: "reply", body: "Draft reply", author: "Bo", createdAt: "2026-11-02T09:00:00.000Z" }];
  thread(mine).updatedAt = "2026-11-04T09:00:00.000Z";
  thread(disk).body = "Disk note";
  thread(disk).updatedAt = "2026-11-03T09:00:00.000Z";
  const before = JSON.stringify([base, mine, disk]);
  const got = keepCompetingThreadText(base, mine, disk);
  assert.equal(JSON.stringify([base, mine, disk]), before);
  assert.equal(thread(got).id, "thread");
  assert.equal(thread(got).body, thread(mine).body);
  const added = (thread(got).replies || []).slice(1);
  assert.deepEqual(added.map(r => [r.body, r.author, r.createdAt]), [
    ["Disk note", "Ada", "2026-11-03T09:00:00.000Z"], ["Draft reply", "Bo", "2026-11-02T09:00:00.000Z"]
  ]);
  assert.equal(new Set([...(thread(got).replies || []), ...(thread(disk).replies || [])].map(r => r.id)).size, 3);
  assert.deepEqual(mergedTexts(base, got, disk), ["Disk note", "Draft reply", "Original note", "Original reply"]);
  assert.deepEqual(keepCompetingThreadText(base, mine, disk), got);
});

test("a merged result fed back as the disk side adds nothing more", () => {
  const { base, mine, disk } = threeSides();
  thread(mine).body = "Draft note";
  thread(mine).replies = [{ id: "reply", body: "Draft reply" }];
  thread(disk).body = "Disk note";
  thread(disk).replies = [{ id: "reply", body: "Disk reply" }];
  const got = keepCompetingThreadText(base, mine, disk);
  assert.deepEqual(mergedTexts(base, got, disk), ["Disk note", "Disk reply", "Draft note", "Draft reply"]);
  const saved = structuredClone(disk);
  saved.comments = mergeComments(base, got, disk, "prepared-draft") as typeof saved.comments;
  assert.equal(keepCompetingThreadText(base, mine, saved), mine);
});

test("with no ancestor thread, differing text on both sides counts as changed", () => {
  const { base, mine, disk } = threeSides();
  thread(mine).replies = [{ id: "reply", body: "Draft reply" }];
  thread(disk).body = "Disk note";
  for (const ancestor of [null, { ...base, comments: [] }]) {
    const got = keepCompetingThreadText(ancestor, mine, disk);
    assert.deepEqual(mergedTexts(ancestor, got, disk).filter(text => text !== "Original note"),
      ["Disk note", "Draft reply", "Original reply"]);
  }
});
