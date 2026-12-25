import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeReplica, sharedHarness } from "./shared-session-support.ts";

const SET = { whole: false, cells: [], rowsInserted: [], rowsRemoved: [], rowsMoved: false, runsMoved: false, docFields: [], derive: [], saveNow: false };

function script(parts: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 2, title: "Title", docId: "d1",
    rows: [{ id: "R1", status: "todo", audioText: "ab" }, { id: "R2", status: "todo", audioText: "cd" }, { id: "R3", status: "todo", audioText: "ef" }],
    comments: [], people: [], productionTags: [], brollShots: [], rev: 0,
    ...parts
  };
}

test("after a projection that threw, the next change is compared with the held document", () => {
  const replica = fakeReplica(script()), h = sharedHarness(replica.port);
  replica.fail(new Error("projection"));
  replica.write("remote", script({ title: "Missed" }));
  replica.fail(null);
  replica.write("remote", script({ title: "Missed", rows: [{ id: "R1", status: "ready", audioText: "ab" }, { id: "R2", status: "todo", audioText: "cd" }, { id: "R3", status: "todo", audioText: "ef" }] }));
  replica.write("remote", script({ title: "Seen" }));
  assert.deepEqual(h.published.map(change => change.changes), [
    { ...SET, cells: [{ rowId: "R1", field: "status" }], docFields: ["title"] }, { ...SET, cells: [{ rowId: "R1", field: "status" }], docFields: ["title"] }
  ]);
});

test("subscribers added while a change is delivered are told from the next change on", () => {
  const replica = fakeReplica(script()), h = sharedHarness(replica.port), told: string[] = [];
  const stop = h.session.subscribe(() => {
    stop();
    h.session.subscribe(change => { told.push("change:" + change.kind); });
  });
  replica.write("remote", script({ title: "First" }));
  assert.deepEqual(told, []);
  replica.write("remote", script({ title: "Second" }));
  assert.deepEqual(told, ["change:remote"]);
});
