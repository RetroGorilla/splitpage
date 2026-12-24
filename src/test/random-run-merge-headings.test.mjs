import "./_dom.mjs";
import "./_preferences-started.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { mergeStates } from "../bootstrap/wiring/document-merge.ts";
import "./_merge-started.mjs";
import { cloneState } from "../core/document/clone.ts";

const script = sections => migrateRows({ title: "Headings", docId: "d" + "1".repeat(32), sections,
  rows: ["r1", "r2", "r3"].map(id => ({ id, audioText: id + " words", visualText: "", paragraphStart: id === "r1" })) });
const opening = { id: "s1", name: "Opening", firstSceneId: "r1" };
const merged = (base, mine, theirs) => JSON.stringify(mergeStates(base && cloneState(base), cloneState(mine), cloneState(theirs)).merged);

test("two copies that head the same beat keep both names somewhere", () => {
  const out = merged(script([opening]), script([opening, { id: "sm", name: "Interview", firstSceneId: "r2" }]),
    script([opening, { id: "st", name: "Rooftop", firstSceneId: "r2" }]));
  assert.ok(out.includes("Rooftop"), "the other copy's heading");
  assert.ok(out.includes("Interview"), "this copy's heading");
});

test("a heading added here survives a merge that has no common copy", () => {
  const out = merged(null, script([opening, { id: "sm", name: "Interview", firstSceneId: "r2" }]), script([opening]));
  assert.ok(out.includes("Interview"));
});
