import assert from "node:assert/strict";
import test from "node:test";
import type { Marks } from "../../../../src/core/text/runs.ts";
import { prepareNativeRuns } from "../../../../src/adapters/collab/native/inline.ts";
import { NATIVE_PENDING_EDITS_SCHEMA_VERSION, decodeNativePendingEdits } from "../../../../src/adapters/collab/native/pending-edits.ts";
import type { NativePendingEditsData } from "../../../../src/adapters/collab/native/pending-edits.ts";
import { base } from "./notice-histories.ts";
import { noticeCopy, noticeSeed } from "./notice-harness.ts";

const VALID = {
  b: true, i: true, u: true, s: true, hl: true, dir: true, cue: true,
  href: "https://example.com/", tag: "t:prop:lamp", innerTags: ["t:prop:rope"], cmt: ["c1"]
} as const satisfies Required<Marks>;

const SCENE_ORDER = ["A", "B", "C", "D"];

function wrongValues(valid: unknown): unknown[] {
  if (valid === true) return [false, 1, "true", null];
  if (typeof valid === "string") return [5, "", ["x"], null];
  return [5, "c1", [5], [""], {}];
}

function beat(id: string, text: string, marks: unknown) {
  return { id, row: id, narration: [{ text, marks }], visual: [{ text: "frame", marks }], fields: {}, joined: null };
}

function journal(marks: unknown): Uint8Array {
  const data = {
    through: 2,
    orders: [SCENE_ORDER],
    entries: [
      {
        id: "B", first: 1, last: 1, peer: true, before: beat("B", "old", {}), landing: null,
        after: { ...beat("B", "kept words", marks), placement: { scene: null, left: "A", right: "C", order: 0 } },
        periods: { start: beat("B", "kept words", marks), settled: {}, peer: true }
      },
      {
        id: "C", first: 2, last: 2, peer: true, before: beat("C", "was", {}), landing: null,
        after: { ...beat("C", "other edit", { b: true }), placement: { scene: null, left: "B", right: "D", order: 0 } }
      }
    ]
  };
  return new TextEncoder().encode(JSON.stringify({ version: NATIVE_PENDING_EDITS_SCHEMA_VERSION, data }));
}

function savedBeat(data: NativePendingEditsData, id: string) {
  const entry = data.entries.find(item => item.id === id);
  assert.ok(entry?.after);
  const { scene, left, right, order } = entry.after.placement;
  return { ...entry.after, placement: { scene, left, right, sceneOrder: data.orders?.[order] ?? [] } };
}

test("the mark walk covers marks Put it back accepts", () => {
  assert.ok(prepareNativeRuns([{ text: "kept words", marks: VALID }]));
  const data = decodeNativePendingEdits(journal(VALID));
  assert.deepEqual(savedBeat(data, "B").narration, [{ text: "kept words", marks: VALID }]);
});

for (const [field, valid] of Object.entries(VALID)) {
  for (const wrong of wrongValues(valid)) {
    test(`a saved edit whose ${field} mark is ${JSON.stringify(wrong)} keeps its text and can be put back`, { timeout: 20000 }, () => {
      const data = decodeNativePendingEdits(journal({ ...VALID, [field]: wrong }));
      const saved = savedBeat(data, "B"), other = savedBeat(data, "C");
      assert.deepEqual(other.narration, [{ text: "other edit", marks: { b: true } }]);
      for (const cell of [saved.narration, saved.visual, data.entries[0]?.periods?.start?.narration ?? []]) {
        assert.equal(cell.length, 1);
        assert.ok(prepareNativeRuns(cell), JSON.stringify(cell));
        const marks = cell[0]?.marks as Record<string, unknown>;
        for (const [name, value] of Object.entries(VALID)) {
          if (name === field || field === "tag" && name === "innerTags") continue;
          assert.deepEqual(marks[name], value, name);
        }
      }
      assert.equal(saved.narration[0]?.text, "kept words");
      const copy = noticeCopy(noticeSeed(base), 2, true);
      try {
        const result = copy.commands.putBack(saved);
        assert.equal(result.kind, "written", JSON.stringify(result));
      } finally { copy.close(); }
    });
  }
}
