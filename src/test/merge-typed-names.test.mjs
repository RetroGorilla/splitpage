import "./_dom.mjs";
import "./_preferences-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import "./_merge-started.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { mergeStates } from "../bootstrap/wiring/document-merge.ts";
import { cloneState } from "../core/document/clone.ts";

function script() {
  return migrateRows({
    title: "Kitchen",
    rows: ["One", "Two", "Three", "Four"].map((word, i) => ({ id: "r" + (i + 1), audioText: word, visualText: "" })),
    sections: [{ id: "s1", name: "Kitchen", firstSceneId: "r1" }],
    productionTags: [{ id: "t1", cat: "prop", name: "Kettle", owner: "", notes: "", status: "needed" }]
  });
}

const merge = (change, other) => {
  const base = script(), mine = cloneState(base), theirs = cloneState(base);
  change(mine);
  other(theirs);
  return JSON.stringify(mergeStates(base, mine, theirs));
};

const heading = (name, firstSceneId) => doc => { doc.sections.push({ id: "s2", name, firstSceneId }); };
const without = id => doc => { doc.rows = doc.rows.filter(row => row.id !== id); };

test("a scene heading renamed in both copies keeps both names somewhere in the merged script", () => {
  const merged = merge(doc => { doc.sections[0].name = "Back garden"; }, doc => { doc.sections[0].name = "Front porch"; });
  assert.ok(merged.includes("Front porch"), "the file's name");
  assert.ok(merged.includes("Back garden"), "my name");
});

test("a tag renamed in both copies keeps both names somewhere in the merged script", () => {
  const merged = merge(doc => { doc.productionTags[0].name = "Teapot"; }, doc => { doc.productionTags[0].name = "Samovar"; });
  assert.ok(merged.includes("Samovar"), "the file's name");
  assert.ok(merged.includes("Teapot"), "my name");
});

for (const [who, first, second] of [
  ["I put on the last beat survives the other copy deleting", heading("Back garden", "r4"), without("r4")],
  ["the other copy put on the last beat survives my deleting", without("r4"), heading("Back garden", "r4")]
]) test(`a heading ${who} that beat`, () => {
  assert.ok(merge(first, second).includes("Back garden"));
});

test("a heading on a beat I also reworded survives the other copy deleting that beat", () => {
  const mine = doc => { heading("Back garden", "r4")(doc); doc.rows[3].audioText = "Four more"; };
  assert.ok(merge(mine, without("r4")).includes("Back garden"));
});

test("a heading I put on a beat survives the other copy moving that beat into the next scene", () => {
  const later = doc => { doc.sections.push({ id: "s3", name: "Attic", firstSceneId: "r3" }); };
  const base = script();
  later(base);
  const mine = cloneState(base), theirs = cloneState(base);
  heading("Back garden", "r2")(mine);
  theirs.rows.splice(2, 0, theirs.rows.splice(1, 1)[0]);
  assert.ok(JSON.stringify(mergeStates(base, mine, theirs)).includes("Back garden"));
});
