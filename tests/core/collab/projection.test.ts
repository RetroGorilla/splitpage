import assert from "node:assert/strict";
import { test } from "node:test";
import { projectSharedBeatFields, projectSharedRegistryFields } from "../../../src/core/collab/projection/fields.ts";

test("field assembly retains zero length, null stamp attribution, unknown values and empty gallery", () => {
  assert.deepEqual(projectSharedBeatFields("R", { lengthSeconds: 0, stamp: { at: "", by: null }, extra: '{"z":null,"a":false}' }, "todo", []),
    { z: null, a: false, id: "R", status: "todo", lengthSeconds: 0, updatedAt: "", updatedBy: null });
});
test("props is opaque JSON on people and tags, and decoded nested membership only on shots", () => {
  assert.deepEqual(projectSharedRegistryFields("people", { id: "P", props: [1, { kept: true }] }), { id: "P", props: [1, { kept: true }] });
  assert.deepEqual(projectSharedRegistryFields("tags", { id: "P", props: [1, { kept: true }] }), { id: "P", owner: "", props: [1, { kept: true }] });
  assert.deepEqual(projectSharedRegistryFields("shots", { id: "S", props: [{ key: "P", fields: { id: "P", name: "Cup", rank: "0" } }] }), { id: "S", owner: "", props: [{ id: "P", name: "Cup" }] });
});

test("shot projection cleans its own identifier", () => {
  assert.deepEqual(projectSharedRegistryFields("shots", { id: "S!1", name: "Cup" }), { id: "S1", name: "Cup", owner: "" });
});

test("a tag or shot with no stored owner projects as owner \"\", as a migrated document has; a stored owner is kept and people get none", () => {
  assert.deepEqual(projectSharedRegistryFields("tags", { id: "T", owner: "p1" }), { id: "T", owner: "p1" });
  assert.deepEqual(projectSharedRegistryFields("shots", { id: "S", owner: "p1" }), { id: "S", owner: "p1" });
  assert.deepEqual(projectSharedRegistryFields("people", { id: "P", name: "Ann" }), { id: "P", name: "Ann" });
});
