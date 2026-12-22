import { swapBeatsCommand } from "../../../src/application/commands/rows.ts";
import "../../../src/test/_dom.mjs";
import { fakeCapabilities, fakeStandaloneGallery, fakeStandaloneRecords } from "../fakes.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFlowWriter } from "../../../src/features/writer/flow-writer.ts";
import { beatPos } from "../../../src/core/flow/flow.ts";
import type { FlowSelectionPair } from "../../../src/core/flow/flow.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fromHtml } from "../../../src/bootstrap/richtext.ts";
import { createEditorSelection } from "../../../src/application/editing/selection.ts";
import { createCellEditing } from "../../../src/application/editing/cell-editing.ts";
import { createWholeFieldTextCommit } from "../../../src/application/editing/whole-field-text.ts";
import { createPaintGuard } from "../../../src/application/editing/paint-guard.ts";
import type { Command, CommandOutcome } from "../../../src/application/session/document-session.ts";
import { createProductionIndex } from "../../../src/application/production/production-index.ts";
import { deepFreeze } from "../../../src/core/document/freeze.ts";
import { acceptTagGhost, maybeAutoTagShortcut, startProductionTags, tagGhost, updateTagGhost } from "../../../src/features/tags/production-tags.ts";
import { fakeDocument, fakeEdits, fakeNotices } from "../fakes.ts";
import { cellSelection, setCellSelection } from "../../../src/features/common/cell-selection.ts";
import { clipboardOfCell } from "../../../src/features/clipboard/cell-clipboard.ts";
import { pastedTagWords } from "../../../src/core/production/tag-rename.ts";
import type { Run } from "../../../src/core/text/runs.ts";

function harness(changeBeforePlan = false, refusePaste = false, tagged = false, refusal?: Extract<CommandOutcome, { kind: "rejected" }>,
  visualPasteTags?: (runs: readonly Run[]) => readonly Run[]) {
  Object.assign(globalThis, { MutationObserver: window.MutationObserver, CSS: { escape: (s: string) => s } });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  document.body.innerHTML = '<div id="writer-doc" contenteditable="true"></div>' + (tagged ? '<div id="tag-ghost"></div>' : "");
  const root = document.getElementById("writer-doc") as HTMLElement;
  const migration = fakeMigration();
  let doc = migrateRows({
    rows: [{ id: "a", audioText: "Alpha" }, { id: "b", audioText: "Bravo" }],
    ...(tagged ? { productionTags: [{ id: "t_kettle", cat: "prop", name: "Kettle" }] } : {})
  }, migration.ports);
  let epoch = 1;
  let breaks = 0;
  let placements = 0;
  const left: string[] = [];
  const leaves: string[] = [];
  const inputs: string[] = [], warnings: string[] = [];
  let recorded: FlowSelectionPair | undefined;
  const guard = createPaintGuard();
  const text = { cells: fromHtml, clock: { nowIso: () => "2026-11-04T12:00:00.000Z" }, editor: { name: () => "Editor" } };
  const run = (command: Command): CommandOutcome => {
    if (refusal) return refusal;
    if (changeBeforePlan) {
      const [first, second] = doc.rows;
      assert.ok(first && second);
      second.audioText = "Live narration";
      first.audioText = "Live Alpha";
    }
    const plan = command.plan(doc, fakeCapabilities());
    if (!plan || "refused" in plan) return { kind: "noop" };
    recorded = plan.selection;
    plan.apply(doc);
    return { kind: "applied", generation: 1, changes: plan.changes };
  };
  const cells = createCellEditing<Element>({
    page: {
      address: cell => ({ rowId: cell.getAttribute("data-id"), field: cell.getAttribute("data-field") }),
      attached: cell => cell.isConnected, html: cell => cell.innerHTML, selection: () => null,
      write: (cell, html) => { cell.innerHTML = html; }, focus: () => {}
    },
    document: () => doc, run, text, gallery: fakeStandaloneGallery(), wholeFieldText: createWholeFieldTextCommit({ run, text }), decode: { text: fromHtml, withMedia: fromHtml },
    undo: { applying: () => false, breakCoalescing: () => {}, flush: () => {}, latest: () => null },
    stale: () => false, painted: () => {}, shown: edit => edit(), announce: () => {}
  });
  const tags = tagged ? startProductionTags({
    sharedCommands: { refuseUnsupported: () => false },
    document: fakeDocument(doc).document, edits: fakeEdits().edits, shared: fakeStandaloneRecords(),
    refresh: { request: () => {}, cancel: () => {} }, stamping: { stamp: () => { throw new Error("No stamp expected"); } },
    text: { cellOf: () => [], scriptCellOf: () => [], productionReaders: migration.ports.readers, inertBody: () => document.body, sanitizeHtml: html => String(html ?? "") },
    production: () => createProductionIndex(migration.ports.readers, deepFreeze),
    editing: { cells: () => cells, focus: () => ({ promptMutedFor: () => null }) },
    undo: { breakCoalescing: () => {} }, view: () => ({ writerOpen: () => true }),
    notices: fakeNotices().notices, ids: migration.ids
  }) : null;
  const writer = createFlowWriter({
    root, doc: () => doc,
    ...(refusePaste ? { clipboard: { mount: () => () => {}, copy: () => {}, paste: () => ({ refused: "Paste refused" }) } } : {}),
    ...(visualPasteTags ? { visualPasteTags } : {}),
    lifetime: { epoch: () => epoch },
    heldSelection: createEditorSelection({ epoch: () => epoch, order: () => [], keys: () => null }),
    flow: { cells: html => fromHtml(html ?? ""), newId: () => "new", hasVisual: () => false },
    decode: fromHtml, storedHtml: html => html,
    moveBeat: swapBeatsCommand,
    run,
    shown: edit => edit(),
    editingBlocked: () => guard.painting(),
    text,
    wholeFieldText: createWholeFieldTextCommit({ run, text }),
    visualInput: tagged
      ? (event, cell) => { maybeAutoTagShortcut(event, cell); updateTagGhost(cell); }
      : (_event, cell) => { inputs.push(cell.innerHTML); cells.sync(cell); },
    visualKeydown: (event, cell) => {
      if (event.key === "Tab" && tagGhost?.cellEl === cell && acceptTagGhost()) { event.preventDefault(); return true; }
      return false;
    },
    visualLeave: cell => { leaves.push(cell.innerHTML); cells.sync(cell); },
    undo: { step: () => {}, flush: () => {}, breakCoalescing: () => { breaks++; }, last: () => null, nextRedo: () => null },
    caretAfterStep: () => 0, replayPlacement: () => null, notice: (text, kind) => { if (kind === "warn") warnings.push(text); }, changed: () => {}, selectionMoved: () => {},
    selectionPlaced: () => { placements++; },
    plainVisual: () => "", beatInput: () => {}, typeAtBeatEdge: () => false,
    beatKeydown: () => false, beatSelection: () => {}, leaveBeat: beat => { left.push(beat.dataset.id ?? ""); },
    newCommentId: () => "c", openComment: () => {}
  });
  return { writer, root, tags, left, leaves, inputs, warnings, painting: guard.whilePainting, breaks: () => breaks, placements: () => placements, doc: () => doc, recorded: () => recorded, replace: () => {
    epoch++;
    doc = migrateRows({ rows: [{ id: "a", audioText: "Replacement" }] }, fakeMigration().ports);
  } };
}

test("Writer reports completed explicit placements and leaves repaint selections alone", () => {
  const h = harness();
  try {
    h.writer.repaint();
    const missing = beatPos("gone", 0);
    h.writer.place({ anchor: missing, head: missing });
    assert.equal(h.placements(), 0);

    const point = beatPos("a", 2);
    h.writer.place({ anchor: point, head: point });
    assert.equal(h.placements(), 1);

    const row = h.doc().rows[0];
    assert.ok(row);
    row.audioText = "Alpha extended";
    h.writer.repaint();
    assert.deepEqual(h.writer.selection(), { anchor: point, head: point });
    assert.equal(h.placements(), 1);
  } finally { h.writer.dispose(); }
});

for (const [change, first, second, from, to] of [
  ["typing before the selection", "We open at dawn. The red mug falls.", "Bravo", [21, 28], [21, 28]],
  ["typing inside the selection", "We open. The red tin mug falls.", "Bravo", [13, 24], [13, 24]],
  ["typing at both edges of the selection", "We open. The Xred mugY falls.", "Bravo", [14, 21], [14, 21]],
  ["a deletion before the selection", "Open. The red mug falls.", "Bravo", [10, 17], [10, 17]]
] as const) for (const backward of [false, true]) {
  test(`a held ${backward ? "backward " : ""}Writer selection keeps its words through outside ${change}`, () => {
    const h = harness();
    try {
      const [a, b] = h.doc().rows;
      assert.ok(a && b);
      a.audioText = "We open. The red mug falls.";
      h.writer.repaint();
      const [start, end] = [beatPos("a", 13), beatPos("a", 20)];
      h.writer.place(backward ? { anchor: end, head: start } : { anchor: start, head: end });
      assert.equal(window.getSelection()?.toString(), "red mug");
      a.audioText = first;
      b.audioText = second;
      h.writer.repaint();
      const [left, right] = [beatPos("a", from[0]), beatPos("a", to[1])];
      assert.deepEqual(h.writer.selection(), backward ? { anchor: right, head: left } : { anchor: left, head: right });
    } finally { h.writer.dispose(); }
  });
}

test("a held Writer selection across beats keeps its words through outside typing in both beats", () => {
  const h = harness();
  try {
    const [a, b] = h.doc().rows;
    assert.ok(a && b);
    h.writer.repaint();
    h.writer.place({ anchor: beatPos("b", 3), head: beatPos("a", 2) });
    a.audioText = "The Alpha";
    b.audioText = "A Bravo";
    h.writer.repaint();
    assert.deepEqual(h.writer.selection(), { anchor: beatPos("b", 5), head: beatPos("a", 6) });
    b.audioText = "A avo";
    a.audioText = "Alpha";
    h.writer.repaint();
    assert.deepEqual(h.writer.selection(), { anchor: beatPos("b", 3), head: beatPos("a", 2) });
  } finally { h.writer.dispose(); }
});

for (const [change, text, start, end, now, landed] of [
  ["rewrites its letters in place", "Alpha", 2, 5, "ALPHA", [2, 5]],
  ["types before a selected emoji", "Go 😀 now", 3, 5, "Go on 😀 now", [6, 8]],
  ["deletes its first word", "We open. The red mug falls.", 13, 20, "We open. mug falls.", { forward: 12, backward: 9 }],
  ["deletes its last word", "We open. The red mug falls.", 13, 20, "We open. The red falls.", { forward: 17, backward: 13 }],
  ["cuts the beat inside it", "Alpha", 2, 5, "A", { forward: 1, backward: 1 }]
] as const) for (const backward of [false, true]) {
  test(`a ${backward ? "backward" : "forward"} Writer selection holds only its own words when an outside edit ${change}`, () => {
    const h = harness();
    try {
      const a = h.doc().rows[0];
      assert.ok(a);
      a.audioText = text;
      h.writer.repaint();
      const range = (from: number, to: number) => backward ? { anchor: beatPos("a", to), head: beatPos("a", from) }
        : { anchor: beatPos("a", from), head: beatPos("a", to) };
      h.writer.place(range(start, end));
      a.audioText = now;
      h.writer.repaint();
      const caret = "forward" in landed ? landed[backward ? "backward" : "forward"] : null;
      assert.deepEqual(h.writer.selection(), "forward" in landed ? range(caret ?? 0, caret ?? 0) : range(landed[0], landed[1]));
    } finally { h.writer.dispose(); }
  });
}

test("a held Writer selection that stops at a beat's start leaves out what is typed there", () => {
  const h = harness();
  try {
    const [a, b] = h.doc().rows;
    assert.ok(a && b);
    h.writer.repaint();
    h.writer.place({ anchor: beatPos("a", 5), head: beatPos("b", 0) });
    a.audioText = "The Alpha";
    b.audioText = "XBravo";
    h.writer.repaint();
    assert.deepEqual(h.writer.selection(), { anchor: beatPos("a", 9), head: beatPos("b", 0) });
  } finally { h.writer.dispose(); }
});

for (const [offset, landed] of [[5, 5], [2, 2]] as const) {
  test(`a caret at ${offset} in a paragraph's last beat stays in the beat when the beat above it goes`, () => {
    const h = harness();
    try {
      h.writer.repaint();
      h.writer.caret("b", offset);
      const placed = h.placements();
      h.doc().rows.shift();
      h.writer.repaint();
      const selection = window.getSelection();
      assert.equal(selection?.focusNode?.parentElement?.closest(".wr-beat")?.getAttribute("data-id"), "b");
      assert.deepEqual(h.writer.selection(), { anchor: beatPos("b", landed), head: beatPos("b", landed) });
      assert.equal(h.placements(), placed);
    } finally { h.writer.dispose(); }
  });
}

test("Alt+Enter does not edit the writer", () => {
  const h = harness();
  try {
    h.writer.repaint();
    h.writer.caret("a", 2);
    const before = JSON.stringify(h.doc());
    const key = new window.KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true, cancelable: true });
    h.root.dispatchEvent(key);
    assert.equal(key.defaultPrevented, true);
    assert.equal(JSON.stringify(h.doc()), before);
    assert.deepEqual(h.writer.selection(), { anchor: beatPos("a", 2), head: beatPos("a", 2) });
  } finally { h.writer.dispose(); }
});

test("a retired writer never sends its beat departure to the current document's services", () => {
  const h = harness();
  try {
    h.writer.repaint();
    h.writer.place({ anchor: beatPos("a", 2), head: beatPos("a", 2) });
    h.replace();
    h.writer.place({ anchor: beatPos("b", 2), head: beatPos("b", 2) });
    assert.deepEqual(h.left, []);
    assert.equal(h.doc().rows[0]?.audioText, "Replacement");
  } finally { h.writer.dispose(); }
});

test("comment jumps follow the surviving narration mark instead of a stale comment row", () => {
  const h = harness();
  const row = h.doc().rows[1];
  assert.ok(row);
  row.audioText = 'Bravo <span class="cmt-anchor" data-cmt="c">marked</span> tail';
  try {
    h.writer.repaint();
    h.writer.jumpComment("c", "a", "audioText");
    assert.deepEqual(h.writer.selection(), { anchor: beatPos("b", 6), head: beatPos("b", 6) });
    assert.equal(h.root.querySelector('.cmt-anchor[data-cmt="c"]')?.classList.contains("flash"), true);
    assert.equal(h.recorded(), undefined);
  } finally { h.writer.dispose(); }
});

test("a visual comment jumps to its beat without changing the narration", () => {
  const h = harness();
  try {
    h.writer.repaint();
    h.writer.jumpComment("visual-comment", "b", "visualText");
    assert.deepEqual(h.writer.selection(), { anchor: beatPos("b", 0), head: beatPos("b", 0) });
    assert.equal(h.doc().rows[1]?.audioText, "Bravo");
    assert.equal(h.recorded(), undefined);
  } finally { h.writer.dispose(); }
});

function visualCell(): HTMLElement {
  const cell = document.querySelector<HTMLElement>(".wr-flow-visual-text");
  assert.ok(cell);
  return cell;
}

function typeVisual(html: string): void {
  const cell = visualCell();
  cell.innerHTML = html;
  const last = cell.lastChild;
  if (last && last.nodeType === 3) window.getSelection()?.setBaseAndExtent(last, (last as Text).length, last, (last as Text).length);
  cell.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: html.slice(-1) }));
}

function withCaretRects<T>(run: () => T): T {
  const proto = window.Range.prototype as unknown as { getClientRects: () => unknown[] };
  const original = proto.getClientRects;
  proto.getClientRects = () => [{ right: 0, top: 0 }];
  try { return run(); } finally { proto.getClientRects = original; }
}

function pressVisual(key: string): void {
  visualCell().dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

function openWithOld(h: ReturnType<typeof harness>): void {
  const row = h.doc().rows[0];
  assert.ok(row);
  row.visualText = "Old";
  h.writer.repaint();
  h.writer.openVisual("a");
}

test("the Writer Visual box keeps pasted emphasis without a page background", { timeout: 5000 }, () => {
  const h = harness();
  try {
    openWithOld(h);
    const cell = visualCell();
    const old = cell.firstChild as Text;
    window.getSelection()?.setBaseAndExtent(old, 0, old, old.length);
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      getData: (type: string) => type === "text/html"
        ? '<span style="background-color: rgb(32, 33, 36); font-style: italic;">New</span>'
        : "New"
    } });
    cell.dispatchEvent(event);
    assert.equal(h.doc().rows[0]?.visualText, "<em>New</em>");
  } finally { h.writer.dispose(); }
});

test("a numbered list pasted into the Writer Visual box keeps its item numbers", { timeout: 5000 }, () => {
  const h = harness();
  try {
    openWithOld(h);
    const cell = visualCell();
    const old = cell.firstChild as Text;
    window.getSelection()?.setBaseAndExtent(old, 0, old, old.length);
    const html = "<ol><li>Open</li><li>Close</li></ol>";
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      getData: (type: string) => type === "text/html" ? html : "Open\nClose"
    } });
    cell.dispatchEvent(event);
    assert.equal(h.doc().rows[0]?.visualText, "1. Open<br>2. Close");
  } finally { h.writer.dispose(); }
});

test("bulleted and lettered lists pasted into the Writer Visual box keep their markers", { timeout: 5000 }, () => {
  const h = harness();
  try {
    assert.equal(pasteVisualAt(h, "", 0, "<ul><li>Open</li><li>Close</li></ul>", "Open\nClose").stored, "• Open<br>• Close");
    assert.equal(pasteVisualAt(h, "", 0, '<ol type="i"><li>Open</li><li>Close</li></ol>', "Open\nClose").stored, "i. Open<br>ii. Close");
  } finally { h.writer.dispose(); }
});

test("pasting into the Writer Visual box keeps highlights from Google Docs, Word and Splitpage", { timeout: 5000 }, () => {
  const h = harness();
  try {
    openWithOld(h);
    const cell = visualCell();
    const old = cell.firstChild as Text;
    window.getSelection()?.setBaseAndExtent(old, 0, old, old.length);
    const html = '<div style="background:#202124"><span style="background:#202124">plain</span> ' +
      '<span style="background-color:#ffff00">Docs</span> <span style="background:white;mso-highlight:yellow">Word</span> ' +
      '<mark>Splitpage</mark></div>';
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      getData: (type: string) => type === "text/html" ? html : "plain Docs Word Splitpage"
    } });
    cell.dispatchEvent(event);
    assert.equal(h.doc().rows[0]?.visualText, "plain <mark>Docs</mark> <mark>Word</mark> <mark>Splitpage</mark>");
  } finally { h.writer.dispose(); }
});

test("a Word paste with review comments brings neither the comment marks nor the comments into the Writer Visual box", { timeout: 5000 }, () => {
  const h = harness();
  try {
    openWithOld(h);
    const cell = visualCell();
    const old = cell.firstChild as Text;
    window.getSelection()?.setBaseAndExtent(old, 0, old, old.length);
    const html = '<html><body><!--StartFragment--><p class=MsoNormal>Hello<span class=MsoCommentReference>' +
      '<span style="mso-special-character:comment">&nbsp;<a style="mso-comment-reference:AS_1">[AS1]</a></span></span> world</p>' +
      '<div style="mso-element:comment-list"><div style="mso-element:comment"><p class=MsoCommentText>Reviewer note</p></div></div>' +
      "<!--EndFragment--></body></html>";
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      getData: (type: string) => type === "text/html" ? html : "Hello world"
    } });
    cell.dispatchEvent(event);
    assert.equal(h.doc().rows[0]?.visualText, "Hello world");
  } finally { h.writer.dispose(); }
});

test("a Word clipboard of review comments alone pastes nothing into the Writer Visual box", { timeout: 5000 }, () => {
  const h = harness();
  try {
    openWithOld(h);
    const cell = visualCell();
    const old = cell.firstChild as Text;
    window.getSelection()?.setBaseAndExtent(old, 0, old, old.length);
    const html = '<html><body><!--StartFragment--><p class=MsoNormal><span class=MsoCommentReference>' +
      '<span style="mso-special-character:comment">&nbsp;<a style="mso-comment-reference:AS_1">[AS1]</a></span></span></p>' +
      '<div style="mso-element:comment-list"><div style="mso-element:comment"><p class=MsoCommentText>Reviewer note</p></div></div>' +
      "<!--EndFragment--></body></html>";
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      getData: (type: string) => type === "text/html" ? html : "[AS1]Reviewer note"
    } });
    cell.dispatchEvent(event);
    assert.equal(h.doc().rows[0]?.visualText, "Old");
    assert.equal(cell.textContent, "Old");
  } finally { h.writer.dispose(); }
});

test("the Writer Visual box keeps a whole-selection dark Google Docs highlight", { timeout: 5000 }, () => {
  const h = harness();
  try {
    openWithOld(h);
    const cell = visualCell();
    const old = cell.firstChild as Text;
    window.getSelection()?.setBaseAndExtent(old, 0, old, old.length);
    const html = '<b style="font-weight:normal" id="docs-internal-guid-x">' +
      '<span style="background-color:#003366">A whole sentence.</span></b>';
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      getData: (type: string) => type === "text/html" ? html : "A whole sentence."
    } });
    cell.dispatchEvent(event);
    assert.equal(h.doc().rows[0]?.visualText, "<mark>A whole sentence.</mark>");
  } finally { h.writer.dispose(); }
});

test("the Writer Visual box keeps no tab after a pasted row's last filled cell or markup indentation in a cell", { timeout: 5000 }, () => {
  const h = harness();
  try {
    openWithOld(h);
    const cell = visualCell();
    const old = cell.firstChild as Text;
    window.getSelection()?.setBaseAndExtent(old, 0, old, old.length);
    const html = "<table><tr><td>A</td><td></td></tr><tr><td>Line one<br>\r\n    indented</td><td>B</td></tr></table>";
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      getData: (type: string) => type === "text/html" ? html : "A\t\nLine one\nindented\tB"
    } });
    cell.dispatchEvent(event);
    assert.equal(h.doc().rows[0]?.visualText, "A<br>Line one<br>indented\tB");
  } finally { h.writer.dispose(); }
});

test("the Writer Visual box puts pasted headings, list items and table rows on their own lines", { timeout: 5000 }, () => {
  const h = harness();
  try {
    openWithOld(h);
    const cell = visualCell();
    const old = cell.firstChild as Text;
    window.getSelection()?.setBaseAndExtent(old, 0, old, old.length);
    const html = "<h2>One</h2><ul><li>Two</li></ul><table><tr><td><p>A</p></td><td><p>B</p></td></tr></table>";
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: {
      getData: (type: string) => type === "text/html" ? html : "One\nTwo\nA\tB"
    } });
    cell.dispatchEvent(event);
    assert.equal(h.doc().rows[0]?.visualText, "One<br>• Two<br>A\tB");
  } finally { h.writer.dispose(); }
});

function pasteVisualAt(h: ReturnType<typeof harness>, existing: string, at: number, html: string, plain: string) {
  const row = h.doc().rows[0];
  assert.ok(row);
  row.visualText = existing;
  h.writer.repaint();
  h.writer.openVisual("a");
  const cell = visualCell();
  setCellSelection(cell, at, at);
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    getData: (type: string) => type === "text/html" ? html : plain
  } });
  cell.dispatchEvent(event);
  return { stored: h.doc().rows[0]?.visualText, caret: cellSelection(visualCell()) };
}

const VISUAL_BLOCKS_IN_A_LINE: readonly (readonly [string, string, number, string, number])[] = [
  ["a list before text", "<ul><li>a</li><li>b</li></ul>", 0, "• a<br>• b<br>Hello there", 7],
  ["a table after text", "<table><tr><td>A</td><td>B</td></tr></table>", 11, "Hello there<br>A\tB", 15],
  ["a heading inside a word", "<h2>Scene</h2>", 5, "Hello<br>Scene<br> there", 11]
];

for (const [block, html, at, expected, caret] of VISUAL_BLOCKS_IN_A_LINE) {
  test(`${block} pasted into the Writer Visual box sits on its own line`, { timeout: 5000 }, () => {
    const h = harness();
    try {
      assert.deepEqual(pasteVisualAt(h, "Hello there", at, html, ""), { stored: expected, caret: { from: caret, to: caret } });
    } finally { h.writer.dispose(); }
  });
}

test("a Google Docs selection ending in a list pastes into the Writer Visual box without an empty last line", { timeout: 5000 }, () => {
  const h = harness();
  try {
    const html = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span>Intro</span></p>' +
      '<ul><li dir="ltr"><p dir="ltr"><span>One</span></p></li><li dir="ltr"><p dir="ltr"><span>Two</span></p></li></ul></b>';
    assert.equal(pasteVisualAt(h, "", 0, html, "").stored, "Intro<br>• One<br>• Two");
  } finally { h.writer.dispose(); }
});

const VISUAL_KEPT_AS_ON_MAIN: readonly (readonly [string, string, string])[] = [
  ["text before a paragraph keeps its space", "First <div>Second</div>", "First Second"],
  ["text before a quote ends its line", "First <blockquote>Second</blockquote>", "First<br>Second"],
  ["preserved spaces after the last paragraph stay", '<div style="white-space:pre-wrap"><p>One</p>  <p>Two</p>    </div>',
    "One<br>  Two<br>    "],
  ["a Google Docs list item keeps its own last break", '<meta charset="utf-8"><b style="font-weight:normal;" ' +
    'id="docs-internal-guid-1"><ul><li dir="ltr">One</li><li dir="ltr">Two<br></li></ul></b>', "• One<br>• Two<br>"],
  ["a heading keeps its own last break", "<h2>Title<br></h2>", "Title<br>"]
];

for (const [source, html, expected] of VISUAL_KEPT_AS_ON_MAIN) {
  test(`pasting into the Writer Visual box: ${source}`, { timeout: 5000 }, () => {
    const h = harness();
    try {
      assert.equal(pasteVisualAt(h, "", 0, html, "").stored, expected);
    } finally { h.writer.dispose(); }
  });
}

test("copied scenes pasted into the middle of the Writer Visual box go in at the caret as before", { timeout: 5000 }, () => {
  const h = harness();
  try {
    const html = '<table data-splitpage-scenes="x"><tr><th>Visual</th><th>Audio</th></tr>' +
      "<tr><td>Wide<br>  shot</td><td></td></tr></table>";
    assert.deepEqual(pasteVisualAt(h, "Hello there", 6, html, ""),
      { stored: "Hello Visual\tAudio<br>Wide<br>  shot\tthere", caret: { from: 31, to: 31 } });
  } finally { h.writer.dispose(); }
});

const VISUAL_OWN_CELL ='Say <strong>hi</strong> to <span class="tag-anchor" data-tag-cat="prop" data-tag-name="mug" ' +
  'contenteditable="false">mug</span> <span class="cmt-anchor" data-cmt="c1">here</span><br>' +
  'see <a href="https://example.com/" target="_blank" rel="noopener">site</a> <mark>now</mark>';

test("a copied or cut Splitpage cell pastes into the middle of the Writer Visual box as before", { timeout: 5000 }, () => {
  const copied = clipboardOfCell(fromHtml(VISUAL_OWN_CELL));
  const cut = clipboardOfCell(fromHtml(VISUAL_OWN_CELL), { keepComments: true, nonce: "n1" });
  const got = [copied, cut].map(clip => {
    const h = harness();
    try { return pasteVisualAt(h, "Hello there", 6, clip.html, clip.text); } finally { h.writer.dispose(); }
  });
  const caret = { from: 37, to: 37 };
  assert.deepEqual(got, [
    { stored: "Hello " + VISUAL_OWN_CELL.replace('<span class="cmt-anchor" data-cmt="c1">here</span>', "here") + "there", caret },
    { stored: "Hello " + VISUAL_OWN_CELL + "there", caret }
  ]);
});

const PASTED_PROP = (name: string, words: string) =>
  '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="' + name + '" contenteditable="false">' + words + "</span>";

test("a mention pasted into the Writer Visual box is written as its item's name, and the caret lands after it", { timeout: 5000 }, () => {
  const registry = [{ id: "t_mug", cat: "prop", name: "blue mug" }];
  const h = harness(false, false, false, undefined, runs => pastedTagWords(runs, registry));
  try {
    assert.deepEqual(pasteVisualAt(h, "Hello there", 6, PASTED_PROP("blue mug", "cup"), "cup"),
      { stored: "Hello " + PASTED_PROP("blue mug", "blue mug") + "there", caret: { from: 14, to: 14 } });
  } finally { h.writer.dispose(); }
});

test("typing in the Visual box while editing is blocked changes neither the document nor the box", () => {
  const h = harness();
  try {
    openWithOld(h);
    h.painting(() => { typeVisual("Seen"); });
    assert.equal(h.doc().rows[0]?.visualText, "Old");
    assert.equal(visualCell().innerHTML, "Old");
    h.painting(() => { pressVisual("Enter"); });
    assert.equal(h.doc().rows[0]?.visualText, "Old");
    assert.equal(visualCell().innerHTML, "Old");
  } finally { h.writer.dispose(); }
});

test("typing a tag shortcut in the Visual box while editing is blocked creates no tag", () => {
  const h = harness(false, false, true);
  try {
    h.writer.repaint();
    h.writer.openVisual("a");
    h.painting(() => { typeVisual("[kettle]"); });
    assert.equal(h.doc().rows[0]?.visualText ?? "", "");
    assert.equal(visualCell().innerHTML, "");
    typeVisual("[kettle]");
    assert.match(h.doc().rows[0]?.visualText ?? "", /tag-anchor/);
  } finally { h.tags?.dispose(); h.writer.dispose(); }
});

for (const [typed, cat] of [["[kettle]", "prop"], ["^Maya^", "cast"], ["|rain|", "sound"]] as const) {
  test(`typing ${typed} in the Writer's Visual box makes a ${cat} tag`, () => {
    const h = harness(false, false, true);
    try {
      h.writer.repaint();
      h.writer.openVisual("a");
      typeVisual(typed);
      const tag = visualCell().querySelector(".tag-anchor");
      assert.equal(tag?.getAttribute("data-tag-cat"), cat);
      assert.equal(tag?.textContent, typed.slice(1, -1));
    } finally { h.tags?.dispose(); h.writer.dispose(); }
  });
}

test("Tab in the Visual box while editing is blocked does not accept the tag completion", () => {
  const h = harness(false, false, true);
  try {
    withCaretRects(() => {
      h.writer.repaint();
      h.writer.openVisual("a");
      typeVisual("[ke");
      assert.equal(document.getElementById("tag-ghost")?.classList.contains("is-visible"), true);
      h.painting(() => { pressVisual("Tab"); });
      assert.equal(h.doc().rows[0]?.visualText, "[ke");
      assert.equal(visualCell().innerHTML, "[ke");
      assert.equal(document.querySelector<HTMLElement>(".wr-flow-visual-box")?.hidden, false);
      pressVisual("Tab");
      assert.match(h.doc().rows[0]?.visualText ?? "", /tag-anchor/);
    });
  } finally { h.tags?.dispose(); h.writer.dispose(); }
});

test("closing a clean Visual box while editing is blocked does not write its stale text over the document", () => {
  const h = harness();
  try {
    openWithOld(h);
    const row = h.doc().rows[0];
    assert.ok(row);
    row.visualText = "Restored";
    h.painting(() => { pressVisual("Escape"); });
    assert.equal(document.querySelector<HTMLElement>(".wr-flow-visual-box")?.hidden, true);
    assert.deepEqual(h.leaves, []);
    assert.equal(h.doc().rows[0]?.visualText, "Restored");
  } finally { h.writer.dispose(); }
});

test("the Visual box types, saves and closes as before once editing is allowed again", () => {
  const h = harness();
  try {
    openWithOld(h);
    h.painting(() => { typeVisual("Seen"); });
    typeVisual("New");
    assert.equal(h.doc().rows[0]?.visualText, "New");
    assert.deepEqual(h.inputs, ["New"]);
    pressVisual("Escape");
    assert.deepEqual(h.leaves, ["New"]);
    assert.equal(h.doc().rows[0]?.visualText, "New");
  } finally { h.writer.dispose(); }
});

test("writer operations plan after entering the command and carry the directed selection", () => {
  const h = harness(true);
  const writer = h.writer;
  const before = { anchor: beatPos("a", 4), head: beatPos("a", 1) };
  try {
    writer.repaint();
    writer.place(before);
    writer.format("bold");
    assert.equal(h.doc().rows[1]?.audioText, "Live narration");
    assert.equal(h.doc().rows[0]?.audioText, "L<strong>ive</strong> Alpha");
    assert.deepEqual(h.recorded()?.before, before);
    assert.deepEqual(h.recorded()?.after, before);
  } finally { writer.dispose(); }
});

test("closing keeps composed text that landed outside its beat, with no beat marked as touched", () => {
  const h = harness();
  try {
    h.writer.repaint();
    const beat = h.root.querySelector('.wr-beat[data-id="a"]');
    assert.ok(beat);
    h.root.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true }));
    const orphan = document.createTextNode("LOCAL");
    beat.after(orphan);
    window.getSelection()?.setBaseAndExtent(orphan, 5, orphan, 5);
    h.root.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true, data: "LOCAL" }));
    h.root.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true, data: "LOCAL" }));
    h.writer.finish();
    assert.equal(h.doc().rows[0]?.audioText, "AlphaLOCAL");
  } finally { h.writer.dispose(); }
});

test("closing a retired writer never repairs its old DOM into a replacement document", () => {
  const h = harness();
  try {
    h.writer.repaint();
    const beat = h.root.querySelector('.wr-beat[data-id="a"]');
    assert.ok(beat);
    beat.after(document.createTextNode("Stale"));
    h.replace();
    h.writer.finish();
    assert.equal(h.doc().rows[0]?.audioText, "Replacement");
  } finally { h.writer.dispose(); }
});

test("closing a retired writer never syncs its old DOM into a replacement document with reused beat ids", () => {
  const h = harness();
  try {
    h.writer.repaint();
    const beat = h.root.querySelector('.wr-beat[data-id="a"]');
    assert.ok(beat);
    beat.textContent = "Unsynced old document";
    h.replace();
    h.writer.finish();
    assert.equal(h.doc().rows[0]?.audioText, "Replacement");
  } finally { h.writer.dispose(); }
});

test("refused paste and join preserve the typing group", () => {
  const h = harness(false, true);
  try {
    h.doc().sections = [{ id: "s", name: "Scene", firstSceneId: "b" }];
    h.writer.repaint();
    h.writer.caret("b", 0);
    h.root.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Backspace", altKey: true, bubbles: true, cancelable: true }));
    assert.equal(h.breaks(), 0);
    const event = new window.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { types: ["text/plain"], getData: () => "X" } });
    h.root.dispatchEvent(event);
    assert.equal(h.breaks(), 0);
    assert.deepEqual(h.doc().rows.map(row => row.audioText), ["Alpha", "Bravo"]);
  } finally { h.writer.dispose(); }
});
test("Alt+Up and Alt+Down move the caret's beat through one command with its directed selection", () => {
  const h = harness();
  try {
    h.writer.repaint();
    const range = { anchor: beatPos("b", 4), head: beatPos("b", 1) };
    h.writer.place(range);
    h.root.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true, cancelable: true }));
    assert.deepEqual(h.doc().rows.map(row => row.id), ["b", "a"]);
    assert.deepEqual(h.writer.selection(), range);
    assert.deepEqual(h.recorded(), { before: range, after: range });
    assert.equal(h.breaks(), 1);
    h.root.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true, cancelable: true }));
    assert.deepEqual(h.doc().rows.map(row => row.id), ["b", "a"]);
    assert.equal(h.breaks(), 1);
    h.root.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, cancelable: true }));
    assert.deepEqual(h.doc().rows.map(row => row.id), ["a", "b"]);
    assert.deepEqual(h.writer.selection(), range);
    assert.equal(h.breaks(), 2);
  } finally { h.writer.dispose(); }
});
test("Ctrl+Shift+Enter retains the shipped beat split instead of inserting a line break", () => {
  const h = harness();
  try {
    h.writer.repaint();
    h.writer.caret("a", 2);
    h.root.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    assert.deepEqual(h.doc().rows.map(row => row.audioText), ["Al", "pha", "Bravo"]);
    assert.deepEqual(h.writer.selection(), { anchor: beatPos("new", 0), head: beatPos("new", 0) });
    assert.equal(h.breaks(), 1);
  } finally { h.writer.dispose(); }
});

test("Writer suppresses a refusal already announced by its session", () => {
  const h = harness(false, false, false, { kind: "rejected", reason: "read-only", notified: true });
  try {
    h.writer.repaint();
    h.writer.place({ anchor: beatPos("a", 1), head: beatPos("a", 3) });
    const before = JSON.stringify(h.doc());
    h.writer.format("bold");
    assert.deepEqual(h.warnings, []);
    assert.equal(JSON.stringify(h.doc()), before);
  } finally { h.writer.dispose(); }
});
