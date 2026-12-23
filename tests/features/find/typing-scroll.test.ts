import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { startFind } from "../../../src/features/find/find.ts";
import type { FindNativeAccess } from "../../../src/features/find/ports.ts";
import type { SessionListener } from "../../../src/application/session/document-session.ts";
import { NO_CHANGES } from "../../../src/application/session/change-set.ts";
import type { WriterFindAccess } from "../../../src/features/common/writer-find.ts";
import { beatPos } from "../../../src/core/flow/flow.ts";
import { fakeDocument, fakeFindNative, fakeFindPresent, fakeFindSelection, fakeFindWriter, fakeNotices, fakeSharedCommands } from "../fakes.ts";

const PAGE = '<div id="findbar" hidden><input id="find-input"><input id="replace-input"><span id="find-count"></span></div>' +
  '<div id="find-tag-row" hidden></div><button id="find-tag"></button><div id="rows"><div class="row" data-id="r1">' +
  '<div class="cell-editable" data-field="audioText" tabindex="0">needle</div></div></div>';

const cells: FindNativeAccess["cells"] = html => [{ text: String(html || ""), marks: {} }];
const settled = () => new Promise<void>(resolve => { setImmediate(resolve); });

function finder(writer: WriterFindAccess | null) {
  (globalThis as unknown as Record<string, unknown>).CSS = window.CSS;
  document.body.innerHTML = PAGE;
  const held = fakeDocument(migrateRows({ rows: [{ id: "r1", visualText: "", audioText: "needle" }] }, fakeMigration().ports));
  const listeners = new Set<SessionListener>();
  const reveals: string[] = [];
  const mounted = startFind({
    sharedCommands: fakeSharedCommands(),
    writer: fakeFindWriter(writer).writer,
    native: fakeFindNative({ cells, capture: () => () => null, captureBulkTags: () => Object.assign(() => null, { hits: 0 }) }).native,
    document: { ...held.document, onChange: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } },
    requestRefresh: () => {},
    edits: { edit: () => true, stamps: { clock: { nowIso: () => "2026-12-18T00:00:00.000Z" }, editor: { name: () => "Test" } } },
    text: { cellOf: cells, scriptCellOf: cells },
    shotHiding: () => ({ reveal: id => { reveals.push(id); } }), undo: { breakCoalescing: () => {} }, notices: fakeNotices().notices,
    flags: { setFindOpen: () => {} }, options: { matchesCase: () => false }, bulkTag: () => ({ hits: 0, inTags: 0, skipped: 0 }),
    present: fakeFindPresent().present,
    selection: fakeFindSelection()
  });
  const input = document.getElementById("find-input") as HTMLInputElement;
  input.value = "needle";
  mounted.openFindBar();
  return {
    mounted, input, reveals,
    cell: document.querySelector(".cell-editable") as HTMLElement,
    edited: async () => {
      for (const listener of [...listeners]) listener({ kind: "edit", epoch: 0, generation: 1, changes: { ...NO_CHANGES, whole: true } });
      await settled();
    }
  };
}

test("split view: typing in the script with Find open does not scroll to the match, typing in Find does", async t => {
  const scrolled = t.mock.method(window, "scrollTo", () => {});
  const find = finder(null);
  try {
    assert.equal(scrolled.mock.callCount(), 1);
    find.cell.focus();
    await find.edited();
    assert.equal(document.getElementById("find-count")?.textContent, "1 of 1");
    assert.deepEqual([scrolled.mock.callCount(), find.reveals], [1, ["r1"]]);
    find.input.focus();
    await find.edited();
    assert.deepEqual([scrolled.mock.callCount(), find.reveals], [2, ["r1", "r1"]]);
  } finally { find.mounted.dispose(); }
});

test("Writer: typing in the script with Find open marks the match without scrolling to it", async () => {
  const scrolls: (boolean | undefined)[] = [];
  const range = { anchor: beatPos("r1", 0), head: beatPos("r1", 6) };
  const find = finder({
    visuals: () => false, setVisuals: () => {}, search: () => ({ matches: [{ kind: "narration", range }], inTags: 0 }),
    reveal: (_match, scroll) => { scrolls.push(scroll); return null; },
    replace: () => false, leave: () => {}, drop: () => {}, hold: () => null, pickedText: () => "", firstFrom: () => 0
  });
  try {
    assert.deepEqual(scrolls, [true]);
    find.cell.focus();
    await find.edited();
    assert.deepEqual(scrolls, [true, false]);
    find.input.focus();
    await find.edited();
    assert.deepEqual(scrolls, [true, false, true]);
  } finally { find.mounted.dispose(); }
});
