import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { cellOf } from "../../../../src/bootstrap/richtext.ts";
import type { Frozen } from "../../../../src/core/document/freeze.ts";
import { createProductionReaders } from "../../../../src/core/production/readers.ts";
import { seed, written } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

const OLD = "Zoom in";
const readers = createProductionReaders(cellOf, <T>(value: T) => value as Frozen<T>);

test("splitting a beat inside an effect keeps its details on both halves, each half is marked by itself, and joining keeps both marks", () => {
  const state = upgradeNativeToFormat4(seed({
    rows: [{ id: "A", audioText: `see <span class="tag-anchor" data-tag-cat="vfx" data-tag-name="${OLD}">zoom in fast</span> now`, visualText: "Wide" }],
    productionTags: [{ id: "t_zoom", cat: "vfx", name: OLD, status: "sourcing", notes: "keep" }]
  }));
  const session = openFormat4LiveSession({ kind: "state", state }, { actor: "Ann", sanitize: value => String(value), noticeJournal: true });
  const places = () => {
    const document = session.document();
    return document.rows.flatMap(row => readers.tagsInField(row.audioText).map(tag => {
      const item = document.productionTags.find(entry => entry?.name === tag.name);
      return [row.id === "A" ? "A" : "new", tag.text, item?.status, item?.notes];
    }));
  };
  try {
    const found = session.commands.anchorText({ beat: "A", cell: "narration" }, 11);
    assert.ok(found.kind === "anchored");
    const split = written(session.commands.splitRow(found.range));
    assert.ok("created" in split && split.created);
    assert.deepEqual(places(), [["A", "zoom in", "sourcing", "keep"], ["new", "fast", "sourcing", "keep"]]);
    written(session.commands.changeRegistry({
      kind: "updatePlaces", places: [{ cat: "vfx", name: OLD, rowId: split.created, field: "audioText", ordinal: 0 }], tags: [], fields: { status: "have" }
    }));
    assert.deepEqual(places(), [["A", "zoom in", "sourcing", "keep"], ["new", "fast", "have", "keep"]]);
    written(session.commands.joinRow(split.created, "A", " "));
    assert.deepEqual(places(), [["A", "zoom in", "sourcing", "keep"], ["A", "fast", "have", "keep"]]);
    written(session.commands.undo());
    assert.deepEqual(places(), [["A", "zoom in", "sourcing", "keep"], ["new", "fast", "have", "keep"]]);
  } finally { session.close(); }
});
