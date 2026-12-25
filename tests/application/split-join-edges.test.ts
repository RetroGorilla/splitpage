import { test } from "node:test";
import assert from "node:assert/strict";
import { splitBeatCommand, textCut } from "../../src/application/commands/split-join.ts";
import type { CellTextPorts } from "../../src/application/session/ports.ts";
import { deepFreeze } from "../../src/core/document/freeze.ts";
import type { Run } from "../../src/core/text/runs.ts";
import { idsIn, docOf as liveOf, planOf, docOf as viewOf } from "./plan-views.ts";

const ports: CellTextPorts = {
  clock: { nowIso: function () { return "2026-10-30T10:00:00.000Z"; } },
  editor: { name: function () { return "Adam"; } },
  cells: function (html: string) { return deepFreeze([{ text: html, marks: {} } as Run]); }
};

function rows(spec: readonly [string, string, string][]): Record<string, unknown>[] {
  return spec.map(function ([id, visual, audio]) { return { id: id, visualText: visual, audioText: audio, status: "todo" }; });
}

test("a split is named and needs edit capability", () => {
  const split = splitBeatCommand("r1", "audioText", textCut(0, 0), "n1", ports);
  assert.deepEqual([split.name, split.needs], ["split-scene", "edit"]);
});

test("a split of a field that holds no string makes two empty halves", () => {
  const strict: CellTextPorts = { ...ports, cells: function (html: string) { assert.equal(typeof html, "string"); return ports.cells(html); } };
  for (const held of [undefined, 5]) {
    const doc = { rows: [{ id: "r1", visualText: held, audioText: "Hello", status: "todo" }] };
    const live = liveOf(doc);
    planOf(splitBeatCommand("r1", "visualText", textCut(0, 0), "n1", strict), viewOf(doc)).apply(live);
    assert.deepEqual(live.rows.map(row => row.visualText), ["", ""], String(held));
  }
});

test("a split whose scene left before the write fails, naming the scene, and adds nothing", () => {
  const planned = planOf(splitBeatCommand("r1", "audioText", textCut(2, 2), "n1", ports), viewOf({ rows: rows([["r1", "V", "Hello"]]) }));
  const live = liveOf({ rows: rows([["r2", "V", "Hello"]]) });
  assert.throws(() => planned.apply(live), { message: "scene r1 left the document before it was split" });
  assert.deepEqual(idsIn(live), ["r2"]);
});
