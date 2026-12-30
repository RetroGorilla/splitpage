import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { sharedState } from "./helpers.ts";
import { noticeCopy, noticeDeliver, noticeRange } from "./notice-harness.ts";

const LARGE_BEATS = 900;

export function largeState(): Uint8Array {
  const rows = Array.from({ length: LARGE_BEATS }, (_, index) => ({ id: "B" + index, status: "ready", audioText: "n".repeat(120), visualText: "v".repeat(48) }));
  const sections = rows.filter((_, index) => index % 90 === 0).map(row => ({ id: "H" + row.id.slice(1), name: "Scene " + row.id.slice(1), firstSceneId: row.id }));
  return sharedState(migrateRows({ schema: 2, title: "Large", docId: "doc-large", rev: 0, rows, sections, comments: [], people: [], productionTags: [], brollShots: [] }));
}

export function measureNoticeGrowth(state: Uint8Array, acrossBeats: boolean) {
  const copy = noticeCopy(state, 2, true), peer = noticeCopy(state, 3);
  const count = acrossBeats ? 900 : 10_000, touched = acrossBeats ? 900 : 1;
  const limit = acrossBeats ? 850_000 : 16_000;
  try {
    for (let index = 0; index < count; index++) {
      const id = acrossBeats ? "B" + index : "B451";
      assert.equal(copy.commands.typeText(noticeRange(copy, id, "narration", 60 + (acrossBeats ? 0 : index)), "x", {}).kind, "written");
    }
    assert.equal(peer.commands.setField({ kind: "beat", id: "B0", field: "lengthSeconds" }, 60).kind, "written");
    noticeDeliver(peer, copy);
    const start = performance.now(), result = copy.offlineNotice("returning"), comparisonMs = performance.now() - start;
    assert.deepEqual(result, []);
    const data = copy.pendingEdits?.data();
    assert.ok(data);
    assert.equal(data.through, count);
    assert.equal(data.entries.length, touched);
    const journalBytes = Buffer.byteLength(JSON.stringify(data)), documentBytes = copy.encodeState().byteLength;
    assert.ok(journalBytes < limit, `${journalBytes} bytes at ${count} edits, limit ${limit}`);
    return { count, touched, journalBytes, documentBytes, comparisonMs, limit };
  } finally {
    copy.close();
    peer.close();
  }
}
