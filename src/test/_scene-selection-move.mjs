import test from "node:test";
import assert from "node:assert/strict";

export const THREE = [{ id: "SA", name: "Alpha", firstSceneId: "r1" }, { id: "SB", name: "Bravo", firstSceneId: "r3" }, { id: "SC", name: "Charlie", firstSceneId: "r4" }];
export const WIDE = [{ id: "SA", name: "Alpha", firstSceneId: "r1" }, { id: "SB", name: "Bravo", firstSceneId: "r3" }, { id: "SC", name: "Charlie", firstSceneId: "r5" }];
export const HELD = "Press again to remove the scene header";

export function fixture(count, sections) {
  return {
    schema: 2, title: "Scenes",
    rows: Array.from({ length: count }, (_, i) => ({ id: "r" + (i + 1), visualText: "V" + i, audioText: "Words " + i + ".", status: "todo" })),
    sections
  };
}

export function sceneMoveDriver({ currentDocument, cellEditing, breakUndoGroup }) {
  const cellOf = id => document.querySelector('#rows .cell-editable[data-id="' + id + '"][data-field="audioText"]');
  const rowOf = id => document.querySelector('#rows .row[data-id="' + id + '"]');
  const driver = {
    state: () => JSON.stringify(currentDocument()),
    view: () => ({ rows: currentDocument().rows.map(row => row.id), scenes: (currentDocument().sections ?? []).map(scene => scene.name + ":" + scene.firstSceneId) }),
    hint: id => document.querySelector('#rows [data-section-id="' + id + '"] .section-hint')?.textContent ?? "",
    select(...ids) {
      window.__sceneSelectTest.clear();
      for (const id of ids) for (const type of ["mousedown", "mouseup", "click"]) {
        cellOf(id).dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ctrlKey: true, detail: 1 }));
      }
      assert.deepEqual(window.__sceneSelectTest.ids(), ids);
    },
    alt(key) {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true }));
    },
    undo() {
      document.activeElement?.blur?.();
      document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
    },
    menuItem(rowId, action) {
      const menu = document.getElementById("scene-menu");
      if (!menu || menu.hidden) {
        cellOf(rowId).dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
      }
      const shown = document.getElementById("scene-menu");
      assert.equal(shown.hidden, false);
      const button = shown.querySelector('[data-scene-action="' + action + '"]');
      for (const type of ["pointerdown", "mousedown", "mouseup", "click"]) {
        button.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail: 1 }));
      }
      return shown;
    },
    drag(fromId, drop) {
      rowOf(fromId).querySelector('[data-action="drag-grip"]').dispatchEvent(new window.MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }));
      rowOf(fromId).dispatchEvent(new window.Event("dragstart", { bubbles: true, cancelable: true }));
      drop();
    },
    dropOnRow(id, after) {
      const row = rowOf(id);
      row.classList.add(after ? "drop-after" : "drop-before");
      row.dispatchEvent(new window.Event("drop", { bubbles: true, cancelable: true }));
    },
    dropOnHeader(id) {
      document.querySelector('#rows .section-header[data-section-id="' + id + '"]').dispatchEvent(new window.Event("drop", { bubbles: true, cancelable: true }));
    },
    moveRow(id, target, after) {
      breakUndoGroup();
      cellEditing().moveRow(id, target, after);
    }
  };
  return driver;
}

export function sceneSelectionMoveTests(engine, { open, reopen, removeBeat, deleteSelectedBeats, removeHeader, archiveBeat, restoredRows, movedOutKeepsName, currentDocument, cellEditing, breakUndoGroup }) {
  const d = sceneMoveDriver({ currentDocument, cellEditing, breakUndoGroup });

  test(engine + ": Alt+Up on the selected only beat of a scene waits for a second press, then removes the header; one Undo restores it", async () => {
    await open(fixture(4, THREE));
    const before = d.state();
    d.select("r3");
    d.alt("ArrowUp");
    assert.equal(d.state(), before);
    assert.equal(d.hint("SB"), HELD);
    d.alt("ArrowUp");
    assert.deepEqual(d.view(), { rows: ["r1", "r3", "r2", "r4"], scenes: ["Alpha:r1", "Charlie:r4"] });
    assert.deepEqual(window.__sceneSelectTest.ids(), ["r3"]);
    d.undo();
    assert.equal(d.state(), before);
  });

  test(engine + ": Alt+Down on a selection of a whole scene waits for a second press before the beats join the next scene", async () => {
    await open(fixture(5, WIDE));
    const before = d.state();
    d.select("r3", "r4");
    d.alt("ArrowDown");
    assert.equal(d.state(), before);
    assert.equal(d.hint("SB"), HELD);
    d.alt("ArrowDown");
    assert.deepEqual(d.view(), { rows: ["r1", "r2", "r5", "r3", "r4"], scenes: ["Alpha:r1", "Charlie:r5"] });
    d.undo();
    assert.equal(d.state(), before);
  });

  test(engine + ": Move beats up in the selection menu waits for a second click with the menu still open", async () => {
    await open(fixture(4, THREE));
    const before = d.state();
    d.select("r3");
    const menu = d.menuItem("r3", "move-up");
    assert.equal(d.state(), before);
    assert.equal(d.hint("SB"), HELD);
    assert.equal(menu.hidden, false);
    d.menuItem("r3", "move-up");
    assert.equal(menu.hidden, true);
    assert.deepEqual(d.view(), { rows: ["r1", "r3", "r2", "r4"], scenes: ["Alpha:r1", "Charlie:r4"] });
    d.undo();
    assert.equal(d.state(), before);
  });

  test(engine + ": a selection move that empties no scene happens on the first press", async () => {
    await open(fixture(4, THREE));
    d.select("r2");
    d.alt("ArrowDown");
    assert.deepEqual(d.view(), { rows: ["r1", "r3", "r2", "r4"], scenes: ["Alpha:r1", "Bravo:r3", "Charlie:r4"] });
    assert.equal(d.hint("SB"), "");
  });

  test(engine + ": dragging one beat or a selection out of its scene removes the header at once, as Undo can bring it back", async () => {
    const cases = [
      { count: 4, scenes: THREE, select: [], from: "r3", drop: () => d.dropOnRow("r1", true), expected: { rows: ["r1", "r3", "r2", "r4"], scenes: ["Alpha:r1", "Charlie:r4"] } },
      { count: 5, scenes: WIDE, select: ["r3", "r4"], from: "r3", drop: () => d.dropOnRow("r1", true), expected: { rows: ["r1", "r3", "r4", "r2", "r5"], scenes: ["Alpha:r1", "Charlie:r5"] } },
      { count: 5, scenes: WIDE, select: ["r3", "r4"], from: "r4", drop: () => d.dropOnHeader("SC"), expected: { rows: ["r1", "r2", "r3", "r4", "r5"], scenes: ["Alpha:r1", "Charlie:r3"] } }
    ];
    for (const { count, scenes, select, from, drop, expected } of cases) {
      await open(fixture(count, scenes));
      const before = d.state();
      if (select.length) d.select(...select);
      d.drag(from, drop);
      assert.deepEqual(d.view(), expected);
      d.undo();
      assert.equal(d.state(), before);
    }
  });

  test(engine + ": a scene emptied by a move stays gone when a beat is later dropped above the next scene", async () => {
    await open(fixture(4, THREE));
    const before = d.state();
    d.select("r3");
    d.alt("ArrowUp");
    d.alt("ArrowUp");
    const moved = d.state();
    window.__sceneSelectTest.clear();
    d.moveRow("r3", "r4", false);
    assert.deepEqual(d.view(), { rows: ["r1", "r2", "r3", "r4"], scenes: ["Alpha:r1", "Charlie:r4"] });
    d.undo();
    assert.equal(d.state(), moved);
    d.undo();
    assert.equal(d.state(), before);
  });

  if (movedOutKeepsName) test(engine + ": a beat restored from the archive is in its scene after the scene's last shown beat was moved out", async () => {
    await open(fixture(5, WIDE));
    archiveBeat("r3");
    d.moveRow("r4", "r5", true);
    assert.deepEqual(d.view(), { rows: ["r1", "r2", "r5", "r4"], scenes: ["Alpha:r1", "Charlie:r5"] });
    const moved = d.state();
    archiveBeat("r3", true);
    assert.deepEqual(d.view(), { rows: ["r1", "r2", "r3", "r5", "r4"], scenes: ["Alpha:r1", "Bravo:r3", "Charlie:r5"] });
    d.undo();
    assert.equal(d.state(), moved);
  });

  test(engine + ": a scene emptied by deleting its beat stays gone when a beat is dropped above the next scene or at the end", async () => {
    await open(fixture(4, THREE));
    removeBeat("r3");
    assert.deepEqual(d.view(), { rows: ["r1", "r2", "r4"], scenes: ["Alpha:r1", "Charlie:r4"] });
    d.moveRow("r2", "r4", false);
    assert.deepEqual(d.view(), { rows: ["r1", "r2", "r4"], scenes: ["Alpha:r1", "Charlie:r4"] });
    d.moveRow("r1", "r4", false);
    assert.deepEqual(d.view(), { rows: ["r2", "r1", "r4"], scenes: ["Alpha:r2", "Charlie:r4"] });
    await open(fixture(3, [{ id: "SA", name: "Alpha", firstSceneId: "r1" }, { id: "SB", name: "Bravo", firstSceneId: "r3" }]));
    removeBeat("r3");
    d.moveRow("r1", "r2", true);
    assert.deepEqual(d.view(), { rows: ["r2", "r1"], scenes: ["Alpha:r2"] });
  });

  for (const [between, change, rows] of [
    ["nothing", () => {}, ["r1", "r2", "r4"]],
    ["a reopen", () => reopen(), ["r1", "r2", "r4"]],
    ["a beat move", () => d.moveRow("r1", "r4", false), ["r2", "r1", "r4"]]
  ]) test(engine + ": removing a header puts its beats in the visible scene above, not in one emptied by deleting its beat, with " + between + " between", async () => {
    await open(fixture(4, THREE));
    const before = d.state();
    removeBeat("r3");
    await change();
    const emptied = d.state();
    removeHeader("SC");
    assert.deepEqual(d.view(), { rows, scenes: ["Alpha:" + rows[0]] });
    d.undo();
    assert.equal(d.state(), emptied);
    if (between !== "nothing") return;
    d.undo();
    assert.equal(d.state(), before);
  });

  test(engine + ": removing a header after a whole selected scene was deleted in one step puts its beats in the scene above", async () => {
    await open(fixture(5, WIDE));
    const before = d.state();
    d.select("r3", "r4");
    deleteSelectedBeats();
    removeHeader("SC");
    assert.deepEqual(d.view(), { rows: ["r1", "r2", "r5"], scenes: ["Alpha:r1"] });
    d.undo();
    d.undo();
    assert.equal(d.state(), before);
  });

  test(engine + ": removing a header puts its beats in the visible scene above, not in one whose only beat is archived", async () => {
    await open(fixture(4, THREE));
    archiveBeat("r3");
    const archived = d.state();
    removeHeader("SC");
    assert.deepEqual(d.view(), { rows: ["r1", "r2", "r4"], scenes: ["Alpha:r1"] });
    d.undo();
    assert.equal(d.state(), archived);
  });

  for (const reopened of [false, true]) test(engine + ": a scene's only beat restored from the archive after the header below was removed is back in its scene" + (reopened ? ", also after a reopen" : ""), async () => {
    await open(fixture(4, THREE));
    archiveBeat("r3");
    removeHeader("SC");
    const joined = d.view();
    if (reopened) await reopen();
    assert.deepEqual(d.view(), joined);
    archiveBeat("r3", true);
    assert.deepEqual(d.view(), { rows: restoredRows, scenes: ["Alpha:r1", "Bravo:r3"] });
  });
}

export async function appSceneSelectionMoveTests(engine, filePrefix, restoredRows, movedOutKeepsName) {
  const { migrateRows } = await import("../bootstrap/document-ports.ts");
  const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
  const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
  const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
  const { breakUndoGroup, undoOwner } = await import("../bootstrap/wiring/undo.ts");
  const { currentDocument, liveSession } = await import("../bootstrap/wiring/session-owner.ts");
  const { cellEditing } = await import("../bootstrap/wiring/editor-owners.ts");
  const { archiveBeatCommand, deleteBeatCommand } = await import("../application/commands/rows.ts");
  const { removeSceneCommand } = await import("../application/commands/scenes.ts");
  const { deleteSelectedBeats } = await import("../features/clipboard/beat-select.ts");

  let opened = 0;
  async function open(doc) {
    window.__sceneSelectTest.clear();
    const file = new File([buildSplitpageFile(exportDocumentOf(migrateRows(doc)))], filePrefix + (++opened) + ".splitpage", { lastModified: opened });
    await openDocument({ kind: "file", file, handle: null, options: { skipSnapshot: true } });
    undoOwner().flush();
  }

  function removeBeat(id) {
    assert.equal(liveSession().run(deleteBeatCommand(id)).kind, "applied");
  }

  function removeHeader(id) {
    breakUndoGroup();
    assert.equal(liveSession().run(removeSceneCommand(id)).kind, "applied");
  }

  function archiveBeat(id, restore = false) {
    assert.equal(liveSession().run(archiveBeatCommand(id, restore)).kind, "applied");
  }

  sceneSelectionMoveTests(engine, {
    open, reopen: () => open(JSON.parse(JSON.stringify(currentDocument()))), removeBeat, deleteSelectedBeats, removeHeader, archiveBeat, restoredRows, movedOutKeepsName,
    currentDocument, cellEditing, breakUndoGroup
  });
}
