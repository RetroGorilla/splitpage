import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fromHtml } from "../../../src/bootstrap/richtext.ts";
import { createCellEditing } from "../../../src/application/editing/cell-editing.ts";
import { createWholeFieldTextCommit } from "../../../src/application/editing/whole-field-text.ts";
import type { Command, CommandOutcome } from "../../../src/application/session/document-session.ts";
import { createProductionIndex } from "../../../src/application/production/production-index.ts";
import { deepFreeze } from "../../../src/core/document/freeze.ts";
import { hideTagGhostForScroll, maybeAutoTagShortcut, startProductionTags, tagGhost, tagGhostKeys, updateTagGhost } from "../../../src/features/tags/production-tags.ts";
import { typedTagListKeydown } from "../../../src/features/common/tag-completion-keys.ts";
import { tagPickMemory } from "../../../src/features/tags/plain-tags.ts";
import { fakeCapabilities, fakeDocument, fakeEdits, fakeNotices, fakeStandaloneGallery, fakeStandaloneRecords } from "../fakes.ts";

const tag = (cat: string, name: string, text = name) =>
  '<span class="tag-anchor" data-tag-cat="' + cat + '" data-tag-name="' + name + '" contenteditable="false">' + text + "</span>";

function harness() {
  Object.assign(globalThis, { CSS: { escape: (s: string) => s } });
  tagPickMemory().recent.clear();
  document.body.innerHTML = '<div class="cell-editable" contenteditable="true" data-id="a" data-field="visualText"></div>' +
    '<div class="tag-typed-list" id="tag-ghost"></div>';
  const cell = document.querySelector<HTMLElement>(".cell-editable") as HTMLElement;
  const migration = fakeMigration();
  const doc = migrateRows({
    rows: [{ id: "a", visualText: "", audioText: "" }, { id: "b", visualText: "The " + tag("prop", "blue mug") + " and " + tag("cast", "Blue Maya"), audioText: "" }],
    productionTags: [
      { id: "t_mug", cat: "prop", name: "blue mug" }, { id: "t_rack", cat: "prop", name: "blue mug rack" },
      { id: "t_maya", cat: "cast", name: "Blue Maya" }
    ]
  }, migration.ports);
  const ran: string[] = [];
  const text = { cells: fromHtml, clock: { nowIso: () => "2026-12-09T12:00:00.000Z" }, editor: { name: () => "Editor" } };
  const run = (command: Command): CommandOutcome => {
    const plan = command.plan(doc, fakeCapabilities());
    if (!plan || "refused" in plan) return { kind: "noop" };
    ran.push(command.name);
    plan.apply(doc);
    return { kind: "applied", generation: ran.length, changes: plan.changes };
  };
  const cells = createCellEditing<Element>({
    page: {
      address: c => ({ rowId: c.getAttribute("data-id"), field: c.getAttribute("data-field") }),
      attached: c => c.isConnected, html: c => c.innerHTML, selection: () => null,
      write: (c, html) => { c.innerHTML = html; }, focus: () => {}
    },
    document: () => doc, run, text, gallery: fakeStandaloneGallery(), wholeFieldText: createWholeFieldTextCommit({ run, text }),
    decode: { text: fromHtml, withMedia: fromHtml },
    undo: { applying: () => false, breakCoalescing: () => {}, flush: () => {}, latest: () => null },
    stale: () => false, painted: () => {}, shown: edit => edit(), announce: () => {}
  });
  const tags = startProductionTags({
    sharedCommands: { refuseUnsupported: () => false },
    document: fakeDocument(doc).document, edits: fakeEdits().edits, shared: fakeStandaloneRecords(),
    refresh: { request: () => {}, cancel: () => {} }, stamping: { stamp: () => { throw new Error("No stamp expected"); } },
    text: { cellOf: () => [], scriptCellOf: () => [], productionReaders: migration.ports.readers, inertBody: () => document.body, sanitizeHtml: html => String(html ?? "") },
    production: () => createProductionIndex(migration.ports.readers, deepFreeze),
    editing: { cells: () => cells, focus: () => ({ promptMutedFor: () => null }) },
    undo: { breakCoalescing: () => {} }, view: () => ({ writerOpen: () => false }),
    notices: fakeNotices().notices, ids: migration.ids
  });
  const proto = window.Range.prototype as unknown as { getClientRects: () => unknown[] };
  const rects = proto.getClientRects;
  proto.getClientRects = () => [{ left: 40, right: 40, top: 100, bottom: 118, width: 0, height: 18 }];
  function type(chars: string): void {
    cell.focus();
    for (const ch of chars) {
      let node = cell.lastChild;
      if (!node || node.nodeType !== 3) node = cell.appendChild(document.createTextNode(""));
      const textNode = node as Text;
      textNode.data += ch;
      window.getSelection()?.setBaseAndExtent(textNode, textNode.length, textNode, textNode.length);
      const event = new window.InputEvent("input", { inputType: "insertText", data: ch });
      maybeAutoTagShortcut(event, cell);
      cells.sync(cell);
      updateTagGhost(cell);
    }
  }
  function press(key: string): KeyboardEvent {
    const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    typedTagListKeydown(event, tagGhost?.cellEl === cell, tagGhostKeys);
    return event;
  }
  const list = () => document.getElementById("tag-ghost") as HTMLElement;
  const rows = () => list().classList.contains("is-visible")
    ? [...list().querySelectorAll(".tag-field-row")].map(row => (row.classList.contains("is-on") ? ">" : "") +
      (row.classList.contains("tag-field-new") ? row.querySelector(".tag-field-name")?.textContent : row.querySelector(".tag-sample")?.textContent))
    : [];
  const stored = () => doc.rows[0]?.visualText ?? "";
  const keys = () => [...list().querySelectorAll(".tag-field-keys span")].map(k => k.textContent).join("|");
  return {
    cell, ran, type, press, rows, stored, keys,
    dispose: () => { proto.getClientRects = rects; tags.dispose(); }
  };
}

test("typing [blu lists only Props, in the script first, the first one highlighted, and New Prop last", () => {
  const h = harness();
  try {
    h.type("Grab the [b");
    assert.deepEqual(h.rows(), [">blue mug", "blue mug rack", "+New “b”"]);
    h.type("lu");
    assert.deepEqual(h.rows(), [">blue mug", "blue mug rack", "+New “blu”"]);
    assert.equal(h.cell.textContent, "Grab the [blu", "the list never changes the text while it is open");
  } finally { h.dispose(); }
});

test("inside an opened tag a typed symbol offers no list and makes no tag of its own", { timeout: 5000 }, () => {
  const h = harness();
  try {
    h.cell.innerHTML = tag("sound", "Weather", "rain on ").replace('contenteditable="false"', 'contenteditable="true" data-tag-editing=""');
    const words = h.cell.querySelector(".tag-anchor")?.firstChild as Text;
    for (const ch of "[blue mug]") {
      words.data += ch;
      window.getSelection()?.setBaseAndExtent(words, words.length, words, words.length);
      maybeAutoTagShortcut(new window.InputEvent("input", { inputType: "insertText", data: ch }), h.cell);
      updateTagGhost(h.cell);
      assert.deepEqual(h.rows(), []);
    }
    assert.equal(h.cell.textContent, "rain on [blue mug]");
    assert.equal(h.cell.querySelectorAll(".tag-anchor").length, 1);
    assert.deepEqual(h.ran, []);
  } finally { h.dispose(); }
});

test("the typed list's New row shows the same category mark as its item rows", { timeout: 5000 }, () => {
  const h = harness();
  try {
    h.type("Grab the [b");
    const list = document.getElementById("tag-ghost") as HTMLElement;
    const row = list.querySelector(".tag-field-new") as HTMLElement;
    const cat = row.querySelector(".tag-field-cat") as HTMLElement;
    assert.equal(cat.querySelector(".tag-cat-icon")?.getAttribute("data-tag-cat"), "prop");
    assert.equal(cat.querySelector(".tag-cat-label")?.textContent, "Prop");
    assert.equal(cat.querySelector(".tag-cat-wrap")?.textContent, "[ ]");
    assert.equal(row.querySelector(".tag-field-name")?.textContent, "+New “b”");
    assert.equal(row.getAttribute("aria-label"), "New Prop “b”");
  } finally { h.dispose(); }
});

test("the typed list shows the category by icon, label and wrap symbol, and has no outcome line", () => {
  const h = harness();
  try {
    h.type("Grab the ^Bl");
    const list = document.getElementById("tag-ghost") as HTMLElement;
    const cat = list.querySelector(".tag-field-row .tag-field-cat") as HTMLElement;
    assert.equal(cat.querySelector(".tag-cat-icon")?.getAttribute("data-tag-cat"), "cast");
    assert.equal(cat.querySelector(".tag-cat-label")?.textContent, "Cast");
    assert.equal(cat.querySelector(".tag-cat-wrap")?.textContent, "^ ^");
    assert.equal(list.querySelector(".tag-cat-dot"), null);
    assert.equal(list.querySelector(".tag-field-outcome"), null);
    assert.doesNotMatch(list.textContent ?? "", /Enter inserts|Enter adds/);
  } finally { h.dispose(); }
});

test("Down and Up move the highlight round the list, and Enter tags with the highlighted name in one edit", () => {
  const h = harness();
  try {
    h.type("Grab the [blu");
    assert.equal(h.press("ArrowUp").defaultPrevented, true);
    assert.deepEqual(h.rows(), ["blue mug", "blue mug rack", ">+New “blu”"]);
    h.press("ArrowDown");
    h.press("ArrowDown");
    assert.deepEqual(h.rows(), ["blue mug", ">blue mug rack", "+New “blu”"]);
    const ran = h.ran.length;
    assert.equal(h.press("Enter").defaultPrevented, true);
    assert.equal(h.stored(), "Grab the " + tag("prop", "blue mug rack"));
    assert.equal(h.ran.length, ran + 1, "one finished tag is one edit");
    assert.deepEqual(h.rows(), []);
  } finally { h.dispose(); }
});

test("Tab tags with the highlighted name, and Enter on the New row tags exactly what was typed", () => {
  const h = harness();
  try {
    h.type("Grab the [blu");
    assert.equal(h.keys(), "↑↓ choose|Enter or Tab tag|] keep what you typed|Esc close the list");
    assert.equal(h.press("Tab").defaultPrevented, true);
    assert.equal(h.stored(), "Grab the " + tag("prop", "blue mug"));
    h.type(" then [bluish lamp");
    assert.deepEqual(h.rows(), [">+New “bluish lamp”"]);
    h.press("Enter");
    assert.equal(h.stored(), "Grab the " + tag("prop", "blue mug") + " then " + tag("prop", "bluish lamp"));
  } finally { h.dispose(); }
});

test("Enter keeps a longer typed name and the shorter suggestion stays reachable", () => {
  for (const existing of [false, true]) {
    const h = harness();
    try {
      h.type("Grab the [blue mug handle");
      assert.deepEqual(h.rows(), [">+New “blue mug handle”", "blue mug", "blue mug rack"]);
      if (existing) h.press("ArrowDown");
      assert.equal(h.press("Enter").defaultPrevented, true);
      assert.equal(h.stored(), "Grab the " + tag("prop", existing ? "blue mug" : "blue mug handle"));
    } finally { h.dispose(); }
  }
});

test("Tab on the New row adds no item, leaves the text, closes the list and is the editor's, as it was before the list", () => {
  for (const reach of ["no match", "arrowed to it"]) {
    const h = harness();
    try {
      h.type(reach === "no match" ? "Grab the [zeb" : "Grab the [blu");
      if (reach === "arrowed to it") h.press("ArrowUp");
      assert.match(h.rows().find(row => row.startsWith(">")) ?? "", /^>\+New “/, reach);
      assert.equal(h.keys(), "↑↓ choose|Enter tag|] keep what you typed|Esc close the list", reach);
      const html = h.cell.innerHTML, stored = h.stored(), ran = h.ran.length;
      assert.equal(h.press("Tab").defaultPrevented, false, reach);
      assert.deepEqual(h.rows(), [], reach);
      assert.equal(h.cell.innerHTML, html, reach);
      assert.equal(h.stored(), stored, reach);
      assert.equal(h.ran.length, ran, reach);
      assert.equal(h.press("Enter").defaultPrevented, false, reach + ": the closed list no longer takes Enter");
      h.type("r");
      assert.match(h.rows().at(-1) ?? "", /^>?\+New “/, reach + ": the next letter opens the list again");
    } finally { h.dispose(); }
  }
});

test("Enter on the New row still adds the item and tags it, wherever the highlight came from", () => {
  const h = harness();
  try {
    h.type("Grab the [blu");
    h.press("ArrowUp");
    assert.equal(h.press("Enter").defaultPrevented, true);
    assert.equal(h.stored(), "Grab the " + tag("prop", "blu"));
  } finally { h.dispose(); }
});

test("a name picked from the list ranks first next time, as recent picks do in the Tag field", () => {
  const h = harness();
  try {
    h.type("[blu");
    h.press("ArrowDown");
    h.press("Enter");
    h.type(" and [blu");
    assert.deepEqual(h.rows().slice(0, 2), [">blue mug rack", "blue mug"]);
  } finally { h.dispose(); }
});

test("an exact name is highlighted and the New row is left out", () => {
  const h = harness();
  try {
    h.type("[Blue Mug");
    assert.deepEqual(h.rows(), [">blue mug", "blue mug rack"]);
  } finally { h.dispose(); }
});

test("Esc closes the list, leaves the cell as typing left it, and the closing symbol still tags what was typed", () => {
  const h = harness();
  try {
    h.type("Grab the [blu");
    const html = h.cell.innerHTML, stored = h.stored(), ran = h.ran.length;
    const esc = h.press("Escape");
    assert.equal(esc.defaultPrevented, true);
    assert.deepEqual(h.rows(), []);
    assert.equal(h.cell.innerHTML, html);
    assert.equal(h.stored(), stored);
    assert.equal(h.ran.length, ran);
    h.type("e");
    assert.deepEqual(h.rows(), [], "the list stays closed for the rest of that wrap");
    assert.equal(h.press("Enter").defaultPrevented, false, "Enter is the editor's again");
    h.type("]");
    assert.equal(h.stored(), "Grab the " + tag("prop", "blue"));
    h.type(" [blu");
    assert.equal(h.rows().at(-1), "+New “blu”", "the next wrap opens the list again");
  } finally { h.dispose(); }
});

test("a symbol followed by a space, or ^ and | glued to a word, never open the list", () => {
  const h = harness();
  try {
    h.type("x^Bl");
    assert.deepEqual(h.rows(), []);
    h.type(" ^Bl");
    assert.deepEqual(h.rows(), [">Blue Maya", "+New “Bl”"]);
    h.type(" [ blu");
    assert.deepEqual(h.rows(), []);
  } finally { h.dispose(); }
});

test("revealing a clipped caret moves the list with it and keeps the highlighted choice", () => {
  const h = harness();
  try {
    h.cell.getBoundingClientRect = () => new window.DOMRect(0, 0, 300, 90);
    h.type("Grab the [blu");
    h.press("ArrowDown");
    const range = window.getSelection()?.getRangeAt(0);
    assert.ok(range);
    range.getClientRects = () => [new window.DOMRect(40, 70, 0, 18)] as unknown as DOMRectList;
    hideTagGhostForScroll(h.cell);
    assert.equal(h.rows()[1], ">blue mug rack");
    assert.equal(document.getElementById("tag-ghost")?.style.top, "92px");
    hideTagGhostForScroll(h.cell);
    assert.deepEqual(h.rows(), []);
  } finally { h.dispose(); }
});

test("scrolling after the selection leaves the typed phrase dismisses the list", () => {
  const h = harness();
  try {
    h.cell.getBoundingClientRect = () => new window.DOMRect(0, 0, 300, 90);
    h.type("Grab the [blu");
    assert.equal(h.rows()[0], ">blue mug");
    window.getSelection()?.collapse(h.cell.firstChild, 1);
    hideTagGhostForScroll(h.cell);
    assert.deepEqual(h.rows(), []);
  } finally { h.dispose(); }
});

test("a scroll that cannot carry the caret keeps the list open, and one that can closes it", () => {
  const h = harness();
  try {
    const box = document.createElement("div");
    box.style.position = "fixed";
    h.cell.before(box);
    box.append(h.cell);
    const panel = document.createElement("div");
    document.body.append(panel);
    h.type("Grab the [blu");
    hideTagGhostForScroll(document);
    assert.deepEqual(h.rows(), [">blue mug", "blue mug rack", "+New “blu”"], "the page scrolling behind a fixed box");
    hideTagGhostForScroll(panel);
    assert.deepEqual(h.rows(), [">blue mug", "blue mug rack", "+New “blu”"], "a panel that does not hold the cell");
    assert.equal(h.press("Tab").defaultPrevented, true);
    assert.equal(h.stored(), "Grab the " + tag("prop", "blue mug"));
    h.type(" and [blu");
    hideTagGhostForScroll(box);
    assert.deepEqual(h.rows(), [], "the fixed box's own scroll");
    assert.equal(h.press("Enter").defaultPrevented, false);
    h.type("e");
    assert.deepEqual(h.rows(), [">blue mug", "blue mug rack", "+New “blue”"], "the next letter opens it again at the caret");
    box.style.position = "";
    hideTagGhostForScroll(document);
    assert.deepEqual(h.rows(), [], "the page scrolling a cell in its flow");
  } finally { h.dispose(); }
});

test("a list whose caret has moved accepts nothing and leaves Enter to the editor", () => {
  const h = harness();
  try {
    h.type("Grab the [blu");
    const node = h.cell.lastChild as Text;
    window.getSelection()?.setBaseAndExtent(node, 2, node, 2);
    assert.equal(h.press("Enter").defaultPrevented, false);
    assert.equal(h.stored(), "Grab the [blu");
  } finally { h.dispose(); }
});
