import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { mountFindEvents, startFind } from "../../../src/features/find/find.ts";
import { fakeDocument, fakeFindPresent, fakeFindSelection, fakeNotices, fakeSharedCommands } from "../fakes.ts";

const PAGE = '<button id="opener">Find</button><div id="findbar" hidden><input id="find-input"><input id="replace-input">' +
  '<span id="find-count"></span><button id="find-close"></button></div><div id="find-tag-row" hidden></div><button id="find-tag"></button>';

function finder() {
  (globalThis as unknown as Record<string, unknown>).CSS = window.CSS;
  document.body.innerHTML = PAGE;
  const doc = migrateRows({ rows: [{ id: "r1", visualText: "needle", audioText: "" }] }, fakeMigration().ports);
  const mounted = startFind({
    sharedCommands: fakeSharedCommands(),
    document: fakeDocument(doc).document,
    requestRefresh: () => {},
    edits: { edit: () => true, stamps: { clock: { nowIso: () => "2026-12-09T00:00:00.000Z" }, editor: { name: () => "Test" } } },
    text: {
      cellOf: (html) => [{ text: String(html || ""), marks: {} }],
      scriptCellOf: (html) => [{ text: String(html || ""), marks: {} }],
      inertBody: () => document.body,
      sanitizeHtml: (html) => String(html)
    },
    shotHiding: () => ({ reveal: () => {} }), undo: { breakCoalescing: () => {} }, notices: fakeNotices().notices,
    flags: { setFindOpen: () => {} }, options: { matchesCase: () => false }, bulkTag: () => ({ hits: 0, inTags: 0, skipped: 0 }),
    present: fakeFindPresent().present,
    selection: fakeFindSelection()
  });
  const events = mountFindEvents({ matchesCase: () => false, setMatchCase: () => {} });
  const opener = document.getElementById("opener") as HTMLButtonElement;
  const input = document.getElementById("find-input") as HTMLInputElement;
  return { mounted, opener, input, dispose: () => { events.dispose(); mounted.dispose(); } };
}

test("Esc with no match gives the keyboard back to what opened Find", () => {
  const find = finder();
  try {
    find.opener.focus();
    find.mounted.openFindBar();
    assert.equal(document.activeElement, find.input);
    find.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal((document.getElementById("findbar") as HTMLElement).hidden, true);
    assert.equal(document.activeElement, find.opener);
  } finally { find.dispose(); }
});

test("the close button gives the keyboard back to what opened Find", () => {
  const find = finder();
  try {
    find.opener.focus();
    find.mounted.openFindBar();
    const close = document.getElementById("find-close") as HTMLButtonElement;
    close.focus();
    close.click();
    assert.equal((document.getElementById("findbar") as HTMLElement).hidden, true);
    assert.equal(document.activeElement, find.opener);
  } finally { find.dispose(); }
});

test("closing Find while the keyboard is elsewhere leaves it there", () => {
  const find = finder();
  try {
    find.opener.focus();
    find.mounted.openFindBar();
    const tag = document.getElementById("find-tag") as HTMLButtonElement;
    tag.focus();
    find.mounted.closeFindBar();
    assert.equal(document.activeElement, tag);
  } finally { find.dispose(); }
});
