import "../../../src/test/_dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPaintGuard, createUndoGuard } from "../../../src/application/editing/paint-guard.ts";
import { createEditorSelection } from "../../../src/application/editing/selection.ts";
import { changeSet } from "../../../src/application/session/change-set.ts";
import type { RowsRenderPorts } from "../../../src/features/rows/render-ports.ts";
import { startRowsRender } from "../../../src/features/rows/render.ts";
import { fakeDocument, fakeNotices, fakePictures, fakeTextServices } from "../fakes.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { rowMenuKeydown, toggleRowMenu } from "../../../src/features/rows/row-menu.ts";

function fixture(withBeat = false) {
  const doc = fakeDocument(migrateRows({ schema: 2, title: "Render mount", rows: withBeat ? [{ id: "r1", audioText: "One" }] : [] }, fakeMigration().ports));
  const notices = fakeNotices();
  const paint = createPaintGuard();
  const selection = createEditorSelection<Element, Range, Element>({ epoch: () => 0, order: () => [], keys: () => [] });
  let tracks = 0;
  const ports: RowsRenderPorts = {
    document: doc.document,
    edits: { allowed: () => true },
    text: {
      ...fakeTextServices(document).text,
      productionReaders: { cellOf: () => [], tagsInField: () => [], cueNamesInField: () => [], brollInField: () => [], brollPropsInField: () => [], wordCount: () => 0, whoInField: () => ({ names: [], pairs: [] }) }
    },
    video: { card: () => document.createElement("a"), hostLabel: () => "File" },
    sharedMedia: { active: () => false, desktop: () => false },
    editing: {
      cells: () => ({ edit: () => null, sync: () => {} }),
      selection: () => selection, paint: () => paint, undo: () => createUndoGuard()
    },
    draft: { appendMedia: () => null, model: () => ({ cell: [], media: { markThroughout: () => false, toggleMark: () => [] } }), edit: () => null, isDraft: () => false, isScript: () => false },
    undo: { track: () => { tracks++; } },
    hiding: () => ({ groups: rows => rows.map((row, index) => ({ row, index })) }),
    scenes: () => ({ folded: () => false }),
    pictures: fakePictures().pictures,
    personColors: { personColor: () => "#000000" },
    preferences: () => ({ clock: () => "24h" }),
    view: () => ({ writerOpen: () => false }),
    readingPlace: { paintMovedPage: () => {} },
    notices: notices.notices,
    actions: { invoke: (id) => ({ kind: "unknown", id }) },
    deletes: () => ({ armedId: () => null, disarm: () => {} }),
    peer: { isPeerProjection: () => false },
    tagPanel: { setTagAddingPerson: () => {} },
    ids: { id: () => "id" },
    production: { stats: () => ({ derived: 0, flushes: 0 }), resetStats: () => {}, scan: () => {} }
  };
  return { ports, paint, tracks: () => tracks };
}

test("sectionless rendering never requests the fold owner", () => {
  document.body.innerHTML = '<div id="rows"></div><input id="doc-title">';
  const first = fixture(true);
  let folds = 0;
  const mounted = startRowsRender({ ...first.ports, scenes: () => { folds++; return { folded: () => false }; } });
  try {
    assert.equal(mounted.renderFirstDraw(), true);
    assert.equal(folds, 0);
  } finally { mounted.dispose(); }
});

test("paragraph bookkeeping inside an already painted edit queues no additional row or full render", () => {
  document.body.innerHTML = '<div id="rows"></div><input id="doc-title">';
  const first = fixture(true);
  const mounted = startRowsRender({ ...first.ports, hiding: () => ({ groups: () => [] }) });
  try {
    const listeners = mounted.screenListeners();
    mounted.renderFirstDraw();
    let paints = 0;
    const off = mounted.onPainted(() => { paints++; });
    first.paint.whileShown(() => {
      listeners.session({ kind: "edit", epoch: 0, generation: 1, changes: changeSet({ rowsRemoved: ["previous"],
        cells: [{ rowId: "r1", field: "paragraphStart" }] }) });
    });
    assert.equal(paints, 0);
    off();
  } finally { mounted.dispose(); }
});

test("scene menus place Add Scene Header between Insert beat and Delete and include it in keyboard navigation", () => {
  document.body.innerHTML = '<div id="rows"></div><input id="doc-title">';
  const mounted = startRowsRender(fixture(true).ports);
  try {
    assert.equal(mounted.renderFirstDraw(), true);
    const more = document.querySelector<HTMLElement>(".row-more");
    assert.ok(more);
    toggleRowMenu(more, true);
    const items = Array.from(document.querySelectorAll<HTMLButtonElement>(".row-menu-item"));
    assert.deepEqual(items.map(item => item.textContent), ["Move up", "Move down", "Insert beat", "Add Scene Header", "Archive", "Delete"]);
    const insert = items[2], scene = items[3], archive = items[4], remove = items[5];
    assert.ok(insert && scene && archive && remove);
    assert.equal(scene.getAttribute("role"), "menuitem");
    assert.equal(scene.getAttribute("data-id"), "r1");
    assert.equal(scene.querySelector(".mi-icon use")?.getAttribute("href"), "#i-plus");
    const down = (target: Element) => rowMenuKeydown({ target, key: "ArrowDown", preventDefault() {} } as unknown as KeyboardEvent);
    insert.focus();
    assert.equal(down(insert), true);
    assert.equal(document.activeElement, scene);
    assert.equal(down(scene), true);
    assert.equal(document.activeElement, archive);
    assert.equal(down(archive), true);
    assert.equal(document.activeElement, remove);
  } finally { mounted.dispose(); }
});

test("after-paint callback faults do not hold a successfully drawn screen stale (#513)", () => {
  document.body.innerHTML = '<div id="rows"></div><input id="doc-title">';
  const h = fixture(true);
  const mounted = startRowsRender(h.ports);
  let queued = false;
  let continued = 0;
  const off = mounted.onPainted(() => {
    if (queued) return;
    queued = true;
    h.paint.afterThisPaint(() => { throw new Error("callback failed"); });
    h.paint.afterThisPaint(() => { continued++; });
  });
  try {
    assert.equal(mounted.renderFirstDraw(), true);
    assert.equal(mounted.screenIsStale(), false);
    assert.equal(continued, 1);
    assert.equal(document.body.classList.contains("is-stale-screen"), false);
    assert.ok(document.querySelector('#rows .row[data-id="r1"]'));
  } finally { off(); mounted.dispose(); }
});

test("render mounts without drawing and a disposed queued paint cannot reach the replacement", () => {
  document.body.innerHTML = '<div id="rows"></div><input id="doc-title">';
  const first = fixture();
  const mounted = startRowsRender(first.ports);
  assert.equal(first.tracks(), 0);
  assert.equal(mounted.renderFirstDraw(), true);
  assert.equal(first.tracks(), 1);
  let paints = 0;
  const painted = () => { paints++; };
  const oldOff = mounted.onPainted(painted);
  const listeners = mounted.screenListeners();
  mounted.renderFirstDraw();
  const second = fixture();
  let replacement = mounted;
  paints = 0;
  first.paint.whileShown(() => {
    listeners.session({ kind: "amend", epoch: 0, generation: 1, changes: changeSet({ cells: [{ rowId: "r1", field: "status" }] }) });
    mounted.dispose();
    replacement = startRowsRender(second.ports);
  });
  assert.equal(second.tracks(), 0);
  const replacementOff = replacement.onPainted(painted);
  oldOff();
  oldOff();
  mounted.dispose();
  assert.equal(replacement.renderFirstDraw(), true);
  assert.equal(second.tracks(), 1);
  assert.equal(paints, 2);
  replacementOff();
  replacement.renderFirstDraw();
  assert.equal(paints, 2, "the replacement subscriber owns its own cleanup");
  replacement.dispose();
});

test("disposing a stale screen removes its event gate and retires the retained Redraw action", () => {
  document.body.innerHTML = '<div id="rows"></div><input id="doc-title">';
  const first = fixture();
  let redraw = () => {};
  const failure = new Error("draw failure");
  const ports: RowsRenderPorts = {
    ...first.ports,
    undo: { track: () => { throw failure; } },
    notices: {
      ...first.ports.notices,
      showAction: (_message, _kind, _label, action) => {
        redraw = action;
        const notice = document.createElement("div");
        notice.innerHTML = '<button class="toast-action">Redraw</button>';
        document.body.appendChild(notice);
        return Object.assign(notice, { dismiss: () => { notice.remove(); } });
      }
    }
  };
  const mounted = startRowsRender(ports);
  const oldError = console.error;
  console.error = () => {};
  try { assert.equal(mounted.renderFirstDraw(), false); } finally { console.error = oldError; }
  const target = document.getElementById("rows");
  assert.ok(target);
  const blocked = new window.Event("keydown", { bubbles: true, cancelable: true });
  target.dispatchEvent(blocked);
  assert.equal(blocked.defaultPrevented, true);
  mounted.dispose();
  const allowed = new window.Event("keydown", { bubbles: true, cancelable: true });
  target.dispatchEvent(allowed);
  assert.equal(allowed.defaultPrevented, false);
  assert.equal(target.hasAttribute("inert"), false);
  const second = fixture();
  const replacement = startRowsRender(second.ports);
  redraw();
  assert.equal(second.tracks(), 0);
  replacement.dispose();
});

function twoBeats(rows = [{ id: "r1", audioText: "One" }, { id: "r2", audioText: "Two" }]) {
  return migrateRows({ schema: 2, title: "Open controls", rows }, fakeMigration().ports);
}

test("a full repaint keeps the new scene-name box above its beat with its text and focus, and drops it once the beat is gone", () => {
  document.body.innerHTML = '<div id="rows"></div><input id="doc-title">';
  const doc = fakeDocument(twoBeats());
  const mounted = startRowsRender({ ...fixture().ports, document: doc.document });
  try {
    mounted.renderFirstDraw();
    const beat = document.querySelector('#rows > .row[data-id="r2"]');
    assert.ok(beat);
    const form = document.createElement("form");
    form.className = "section-rename";
    const input = document.createElement("input");
    form.append(input);
    beat.before(form);
    input.value = "Cold open";
    input.focus();
    input.setSelectionRange(4, 4);
    doc.replace(twoBeats([{ id: "r0", audioText: "Zero" }, { id: "r1", audioText: "One!" }, { id: "r2", audioText: "Two" }]));
    mounted.render();
    assert.equal(form.isConnected, true);
    assert.equal(form.nextElementSibling?.getAttribute("data-id"), "r2");
    assert.equal(document.activeElement, input);
    assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], ["Cold open", 4, 4]);
    doc.replace(twoBeats([{ id: "r1", audioText: "One" }]));
    mounted.render();
    assert.equal(form.isConnected, false);
  } finally { mounted.dispose(); }
});

function armedRows() {
  document.body.innerHTML = '<div id="rows"></div><input id="doc-title">';
  const doc = fakeDocument(twoBeats());
  const held = { armed: null as string | null, peer: false };
  const mounted = startRowsRender({ ...fixture().ports, document: doc.document,
    peer: { isPeerProjection: () => held.peer },
    deletes: () => ({ armedId: (area) => area === "row" ? held.armed : null, disarm: (area) => { if (area === "row") held.armed = null; } }) });
  const button = () => {
    const more = document.querySelector('#rows .row[data-id="r2"] .row-more');
    if (more?.getAttribute("aria-expanded") === "false") toggleRowMenu(more, false, id => held.armed === id);
    return document.querySelector('#rows .row[data-id="r2"] [data-action="delete-row"]');
  };
  const listeners = mounted.screenListeners();
  mounted.renderFirstDraw();
  const arm = () => { held.armed = "r2"; button()?.classList.add("armed"); };
  return { doc, held, mounted, button, listeners, arm, looks: () => document.querySelectorAll("#rows .armed").length };
}

test("a co-writer's full repaint keeps a beat's Delete confirmation while its armed button is drawn; other full repaints disarm it", () => {
  const h = armedRows();
  const typed = changeSet({ cells: [{ rowId: "r1", field: "audioText" }] });
  try {
    h.arm();
    h.doc.replace(twoBeats([{ id: "r1", audioText: "One!" }, { id: "r2", audioText: "Two" }]));
    h.held.peer = true;
    h.listeners.session({ kind: "remote", epoch: 0, generation: 1, changes: typed });
    assert.equal(h.held.armed, "r2");
    assert.equal(h.button()?.classList.contains("armed"), true);
    h.held.peer = false;
    h.listeners.session({ kind: "remote", epoch: 0, generation: 1, changes: typed });
    assert.equal(h.held.armed, null, "the user's own change, published as remote in a shared script, disarms");
    assert.equal(h.looks(), 0);
    h.arm();
    h.listeners.session({ kind: "edit", epoch: 0, generation: 1, changes: typed });
    assert.equal(h.held.armed, null, "a local edit's full repaint still disarms");
    assert.equal(h.looks(), 0);
    h.arm();
    h.held.peer = true;
    h.doc.replace(twoBeats([{ id: "r1", audioText: "One!" }, { id: "r3", audioText: "Two" }]));
    h.listeners.session({ kind: "remote", epoch: 0, generation: 1, changes: changeSet({ rowsRemoved: ["r2"], rowsInserted: ["r3"] }) });
    assert.equal(h.held.armed, null, "the armed beat is gone");
  } finally { h.mounted.dispose(); }
});

test("a co-writer's change to the armed beat's text disarms it, with no look left behind", () => {
  const h = armedRows();
  try {
    h.arm();
    h.held.peer = true;
    h.doc.replace(twoBeats([{ id: "r1", audioText: "One" }, { id: "r2", audioText: "Two!" }]));
    h.listeners.session({ kind: "remote", epoch: 0, generation: 1, changes: changeSet({ cells: [{ rowId: "r2", field: "audioText" }] }) });
    assert.equal(h.held.armed, null);
    assert.equal(h.looks(), 0);
  } finally { h.mounted.dispose(); }
});

test("a status repaint of the armed beat puts the look back for a co-writer's change and disarms for the user's own", () => {
  const h = armedRows();
  const status = changeSet({ cells: [{ rowId: "r2", field: "status" }] });
  const withStatus = (value: string) => twoBeats([{ id: "r1", audioText: "One" }, { id: "r2", audioText: "Two", status: value } as { id: string; audioText: string }]);
  try {
    h.arm();
    const before = h.button();
    h.held.peer = true;
    h.doc.replace(withStatus("shot"));
    h.listeners.session({ kind: "remote", epoch: 0, generation: 1, changes: status });
    assert.notEqual(h.button(), before, "the gutter was replaced");
    assert.equal(h.held.armed, "r2");
    assert.equal(h.button()?.classList.contains("armed"), true);
    assert.equal(h.button()?.textContent, "Click again to delete");
    h.held.peer = false;
    h.doc.replace(withStatus("ready"));
    h.listeners.session({ kind: "remote", epoch: 0, generation: 1, changes: status });
    assert.equal(h.held.armed, null);
    assert.equal(h.looks(), 0);
  } finally { h.mounted.dispose(); }
});

test("a co-writer's split above an open beat menu leaves it open on its beat with the keyboard in it", () => {
  const h = armedRows();
  try {
    h.button();
    const item = document.querySelector<HTMLElement>('#rows .row[data-id="r2"] [data-action="delete-row"]');
    item?.focus();
    assert.equal(document.activeElement, item);
    h.held.peer = true;
    h.doc.replace(twoBeats([{ id: "r1", audioText: "O" }, { id: "r3", audioText: "ne" }, { id: "r2", audioText: "Two" }]));
    h.listeners.session({ kind: "remote", epoch: 0, generation: 1, changes: changeSet({ rowsInserted: ["r3"], cells: [{ rowId: "r1", field: "audioText" }] }) });
    const row = document.querySelector('#rows .row[data-id="r2"]');
    assert.ok(row?.querySelector(".row-menu:not([hidden])"));
    assert.equal(row?.querySelector(".row-more")?.getAttribute("aria-expanded"), "true");
    assert.ok(item?.isConnected);
    assert.equal(document.activeElement, item);
  } finally { h.mounted.dispose(); }
});

test("a co-writer's removal of the beat under an open menu leaves focus on the next menu button", () => {
  const h = armedRows();
  try {
    h.button();
    document.querySelector<HTMLElement>('#rows .row[data-id="r2"] [data-action="delete-row"]')?.focus();
    h.held.peer = true;
    h.doc.replace(twoBeats([{ id: "r1", audioText: "One" }, { id: "r3", audioText: "Three" }]));
    h.listeners.session({ kind: "remote", epoch: 0, generation: 1, changes: changeSet({ rowsRemoved: ["r2"], rowsInserted: ["r3"] }) });
    assert.equal(document.querySelector("#rows .row-menu:not([hidden])"), null);
    assert.equal(document.activeElement, document.querySelector('#rows .row[data-id="r1"] .row-more'));
  } finally { h.mounted.dispose(); }
});

test("a legacy embedded picture draws in the gallery tile, not the empty Attach button (#1307)", () => {
  document.body.innerHTML = '<div id="rows"></div><input id="doc-title">';
  const legacy = "data:image/png;base64,iVBORw0KGgo=";
  const first = fixture(false);
  const doc = fakeDocument(migrateRows({ schema: 2, title: "Legacy", rows: [{ id: "r1", audioText: "One" }] }, fakeMigration().ports));
  (doc.document.current()?.rows[0] as { visualImage?: string }).visualImage = legacy;
  const mounted = startRowsRender({ ...first.ports, document: doc.document });
  try {
    mounted.renderFirstDraw();
    const tile = document.querySelector('#rows .row[data-id="r1"] .image-thumb-wrap .scene-gallery-tile');
    assert.ok(tile);
    assert.equal(tile.innerHTML.indexOf('<img src="' + legacy + '" alt="">'), 0);
    assert.equal(document.querySelector('#rows .row[data-id="r1"] .image-clip'), null);
  } finally { mounted.dispose(); }
});

test("a repaint during a beat drag keeps the drag and its drop marker", () => {
  const h = armedRows();
  try {
    const dragged = document.querySelector<HTMLElement>('#rows .row[data-id="r1"]');
    const target = document.querySelector<HTMLElement>('#rows .row[data-id="r2"]');
    assert.ok(dragged && target);
    dragged.setAttribute("draggable", "true");
    dragged.classList.add("is-dragging");
    target.classList.add("drop-after");
    target.classList.add("just-merged");
    h.mounted.render();
    assert.equal(dragged.isConnected && target.isConnected, true);
    assert.equal(dragged.getAttribute("draggable"), "true");
    assert.ok(dragged.classList.contains("is-dragging"));
    assert.ok(target.classList.contains("drop-after"));
    assert.equal(target.classList.contains("just-merged"), false);
  } finally { h.mounted.dispose(); }
});
