import { test } from "node:test";
import assert from "node:assert/strict";
import { applyBrollRecords, brollEntries, planBrollRecords } from "../../../src/core/production/broll.ts";
import type { BrollShot } from "../../../src/core/production/broll.ts";
import { migratedThenSet } from "../migrate-ports.ts";
import { B, T, countingIds, mapDecoder, plainTextOf, readersOver } from "./cells.ts";

const cells = mapDecoder();
const readers = readersOver(cells);
const empty = cells.html([]);

test("seeded keyed renames preserve every line's stored shot before and after reconciliation", () => {
  for (const seed of [1, 7]) {
    let value = seed;
    const draw = (count: number) => {
      value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
      return Math.floor(value * count / 0x100000000);
    };
    const names = ["gulls", "terns", "pier", "quay", "Gulls"];
    for (let sequence = 0; sequence < 300; sequence++) {
      const count = 2 + draw(5);
      const lines = Array.from({ length: count }, (_, index) => ({
        id: "bs" + index, name: names[draw(names.length)] ?? "", shape: draw(5)
      }));
      const visual = () => cells.html(lines.flatMap(({ id, name, shape }, index) => [
        T(index ? "\n" : ""),
        T(shape === 4 ? "B-roll: " : ""),
        B(id, shape === 3 ? "B-roll: Wide" : "B-roll:", shape === 1 ? { cmt: ["c1"] } : shape === 2 || shape === 3 ? { b: true } : {}),
        T(" " + name)
      ]));
      const shots: BrollShot[] = lines.map(({ id, name }) => ({ id, name, status: "shot", notes: id }));
      const beat = { id: "r1", visualText: visual(), audioText: empty };
      const state = migratedThenSet({ rows: [beat], brollShots: shots, productionTags: [] });
      const ids = countingIds();
      const associations = () => brollEntries(state, readers, ids, plainTextOf)
        .filter(entry => entry.rowId).map(({ rec, notes }) => [rec.id, notes]);
      const expected = lines.map(({ id }) => [id, id]);
      for (let edit = 0; edit < 4; edit++) {
        const line = lines[draw(count)];
        assert.ok(line);
        line.name = (names[draw(names.length)] ?? "") + (edit % 2 ? " wide" : "");
        beat.visualText = visual();
        const label = `seed ${seed}, document ${sequence}, edit ${edit}`;
        assert.deepEqual(associations(), expected, label);
        applyBrollRecords(state.brollShots, planBrollRecords(state, readers, ids, plainTextOf, null));
        assert.deepEqual(associations(), expected, label);
        assert.equal(state.brollShots.find(shot => shot.id === line.id)?.name, line.name, label);
      }
    }
  }
});
