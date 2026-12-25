import assert from "node:assert/strict";
import { test } from "node:test";
import { projectSharedJoinedFields } from "../../../src/core/collab/projection/joins.ts";

test("joined fields keep the root's duration and select the status across members", () => {
  const root = { id: "First", lengthSeconds: 12, status: "ready" };
  const child = { id: "Last", lengthSeconds: 25, status: "shot" };
  assert.deepEqual(projectSharedJoinedFields(root, [root, child], []), {
    row: { id: "First", lengthSeconds: 12, status: "shot" }, overflow: []
  });
});
