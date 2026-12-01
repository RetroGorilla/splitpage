import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";

window.Element.prototype.scrollIntoView = function () {};
await bootApp();
const { openBrollPanel, openBrollPage } = await import("../features/broll/panel.ts");
const { mountBrollEventsFeature: mountBrollFeature } = await import("../bootstrap/wiring/production.ts");
const { documentTransitions } = await import("../bootstrap/wiring/transition-owners.ts");
const { render } = await import("../features/rows/render.ts");
after(closeApp);

function open() {
  documentTransitions().open({
    from: { raw: {
      schema: 2, docId: "dbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", title: "B-roll lifetime",
      rows: [{ id: "r1", status: "todo", visualText: "Scene", audioText: "One" }],
      brollShots: [{ id: "b_one", name: "First shot", origin: "list", status: "unshot", notes: "", props: [] }]
    } },
    reason: "broll-lifetime"
  });
  render();
  openBrollPanel();
}

function fire(target, type, props = {}) {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(props)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
  return event;
}

for (const scenario of ["dispose and reopen", "same-ID document replacement", "stale callback after remount", "normal callback"]) {
  test("b-roll app: retained handler, " + scenario, async () => {
    open();
    mountBrollFeature().dispose();
    const button = document.getElementById("broll-add-save");
    const previous = button.addEventListener;
    let held;
    button.addEventListener = function (type, fn, options) {
      if (type === "click") held = fn;
      return previous.call(this, type, fn, options);
    };
    const owner = mountBrollFeature();
    button.addEventListener = previous;
    openBrollPanel();
    assert.equal(typeof held, "function");
    let replacement;
    try {
      if (scenario !== "normal callback") owner.dispose();
      if (scenario === "dispose and reopen" || scenario === "same-ID document replacement") {
        const before = currentDocument();
        open();
        assert.notEqual(currentDocument(), before);
        assert.equal(currentDocument().docId, before.docId);
      }
      if (scenario === "stale callback after remount" || scenario === "dispose and reopen") {
        replacement = mountBrollFeature();
        openBrollPanel();
      }
      document.getElementById("broll-add-input").value = "Held shot";
      const before = JSON.stringify(currentDocument());
      const panel = document.getElementById("broll-panel");
      const html = panel.innerHTML;
      held(new window.Event("click"));
      await Promise.resolve();
      if (scenario === "normal callback") assert.equal(currentDocument().brollShots.filter((shot) => shot.name === "Held shot").length, 1);
      else {
        assert.equal(JSON.stringify(currentDocument()), before);
        assert.equal(panel.innerHTML, html);
        assert.equal(document.getElementById("broll-add-input").value, "Held shot");
      }
    } finally {
      owner.dispose();
      replacement?.dispose();
    }
  });
}

test("b-roll app: remount adds once, and disposal clears menus, selection and page focus resources", () => {
  open();
  const owner = mountBrollFeature();
  openBrollPanel();
  fire(document.querySelector('.broll-row-main[data-id="b_one"]'), "click", { ctrlKey: true });
  assert.deepEqual(window.__brollTest.selected(), ["b_one"]);
  fire(document.querySelector('[data-action="broll-group-menu"]'), "click");
  assert.ok(document.querySelector(".broll-group-menu"));
  openBrollPage();
  assert.equal(document.body.classList.contains("broll-page-open"), true);
  owner.dispose();
  assert.deepEqual(window.__brollTest.selected(), []);
  assert.equal(document.getElementById("broll-page").hidden, true);
  assert.equal(document.getElementById("broll-panel").hidden, true);
  assert.equal(document.body.classList.contains("broll-page-open"), false);
  const replacement = mountBrollFeature();
  try {
    openBrollPanel();
    assert.equal(document.querySelector(".broll-group-menu"), null);
    assert.equal(document.querySelector(".broll-card"), null);
    document.getElementById("broll-add-input").value = "Once after remount";
    fire(document.getElementById("broll-add-save"), "click");
    assert.equal(currentDocument().brollShots.filter((shot) => shot.name === "Once after remount").length, 1);
  } finally {
    replacement.dispose();
  }
});

test("Delete from list is offered only for shots with no line in the script, and never resets a scripted shot", () => {
  const key = (id) => `<span class="broll-key" data-broll-id="${id}" contenteditable="false">B-roll:</span>`;
  documentTransitions().open({
    from: { raw: {
      schema: 2, docId: "dccccccccccccccccccccccccccccccc", title: "B-roll delete",
      rows: [{ id: "r1", status: "todo", visualText: "Desk<br>" + key("b_line") + " the toothpick lifting", audioText: "One" }],
      brollShots: [
        { id: "b_line", name: "the toothpick lifting", origin: "script", status: "shot", reshoot: true, notes: "Soft focus", props: [] },
        { id: "b_list", name: "Typed in the list", origin: "list", status: "unshot", notes: "", props: [] },
        { id: "b_gone", name: "Line deleted", origin: "script", status: "unshot", notes: "", props: [] }
      ]
    } },
    reason: "broll-delete"
  });
  render();
  const owner = mountBrollFeature();
  try {
    openBrollPanel();
    const menuOf = (id) => {
      fire(document.querySelector(`.broll-row-main[data-id="${id}"]`), "click");
      fire(document.querySelector(`.broll-card[data-id="${id}"] [data-action="broll-menu"]`), "click");
      return [...document.querySelectorAll(`.broll-card[data-id="${id}"] .broll-more-menu [data-action]`)].map((el) => el.getAttribute("data-action"));
    };
    assert.deepEqual(menuOf("b_line"), ["broll-rename"]);
    assert.deepEqual(menuOf("b_list"), ["broll-delete"]);
    assert.deepEqual(menuOf("b_gone"), ["broll-delete"]);

    const before = JSON.stringify(currentDocument());
    const stale = document.createElement("button");
    stale.setAttribute("data-action", "broll-delete");
    stale.setAttribute("data-id", "b_line");
    document.getElementById("broll-list").appendChild(stale);
    fire(stale, "click");
    assert.equal(JSON.stringify(currentDocument()), before, "a scripted shot keeps its record");

    const toasts = () => [...document.querySelectorAll("#toast-host .toast:not(.is-leaving)")].map((el) => el.textContent);
    menuOf("b_list");
    fire(document.querySelector('.broll-card[data-id="b_list"] [data-action="broll-delete"]'), "click");
    assert.deepEqual(currentDocument().brollShots.map((shot) => shot.id), ["b_line", "b_gone"]);
    assert.ok(toasts().includes("Removed from the list."), toasts().join(" | "));
    const line = currentDocument().brollShots[0];
    assert.deepEqual([line.status, line.reshoot, line.notes], ["shot", true, "Soft focus"]);
  } finally {
    owner.dispose();
  }
});

const keyed = (id, text = "B-roll:") => `<span class="broll-key" data-broll-id="${id}" contenteditable="false">${text}</span>`;

for (const [label, line, stored, oldName, newName] of [
  ["a bold key", "<b>" + keyed("b_kept") + "</b> the gulls", "the gulls", "the gulls", "the terns"],
  ["a bold legacy key", "<b>" + keyed("b_kept", "B-roll: Wide") + "</b> gulls", "Wide gulls", "Wide gulls", "Wide terns"]
]) {
  test("editing the name on " + label + " in the script keeps the same record, status and notes", async () => {
    const { currentBrollRecords } = await import("../bootstrap/wiring/broll.ts");
    const { cellRuns, cellTextCommand } = await import("../application/commands/cell-text.ts");
    const { scriptCellOf } = await import("../bootstrap/richtext.ts");
    const { runCommand, sessionTextPorts } = await import("../bootstrap/wiring/session-owner.ts");
    documentTransitions().open({
      from: { raw: {
        schema: 2, docId: "d" + "f".repeat(32), title: "B-roll script edit",
        rows: [{ id: "r1", status: "todo", visualText: "Desk<br>" + line, audioText: "One" }],
        brollShots: [{ id: "b_kept", name: stored, origin: "script", status: "shot", notes: "Low tide", props: [] }]
      } },
      reason: "broll-script-edit"
    });
    render();
    const owner = mountBrollFeature();
    try {
      openBrollPanel();
      const panelEntries = () => currentBrollRecords().brollEntries().map((e) => [e.id, e.name, e.status, e.notes, e.rowId]);
      assert.deepEqual(panelEntries(), [["b_kept", oldName, "shot", "Low tide", "r1"]]);
      const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
      const visual = currentDocument().rows[0].visualText, shots = JSON.stringify(currentDocument().brollShots);
      undoOwner().flush();
      runCommand(cellTextCommand("r1", "visualText", cellRuns(scriptCellOf(visual.replace("gulls", "terns"))), sessionTextPorts));
      assert.match(currentDocument().rows[0].visualText, /data-broll-id="b_kept"/);
      assert.deepEqual(panelEntries(), [["b_kept", newName, "shot", "Low tide", "r1"]]);
      assert.deepEqual(currentDocument().brollShots.map((s) => [s.id, s.name, s.status, s.notes]), [["b_kept", newName, "shot", "Low tide"]]);
      undoOwner().flush();
      undoOwner().undo();
      assert.equal(currentDocument().rows[0].visualText, visual);
      assert.equal(JSON.stringify(currentDocument().brollShots), shots);
      assert.deepEqual(panelEntries(), [["b_kept", oldName, "shot", "Low tide", "r1"]]);
    } finally {
      owner.dispose();
    }
  });
}

async function renameInScript(raw, from, to) {
  const { currentBrollRecords } = await import("../bootstrap/wiring/broll.ts");
  const { cellRuns, cellTextCommand } = await import("../application/commands/cell-text.ts");
  const { scriptCellOf } = await import("../bootstrap/richtext.ts");
  const { runCommand, sessionTextPorts } = await import("../bootstrap/wiring/session-owner.ts");
  documentTransitions().open({ from: { raw }, reason: "broll-script-edit" });
  render();
  const owner = mountBrollFeature();
  try {
    openBrollPanel();
    const panel = () => currentBrollRecords().brollEntries().map((e) => [e.id, e.name, e.status, e.notes, e.rowId]);
    const opened = { panel: panel(), doc: JSON.parse(JSON.stringify(currentDocument())) };
    const visual = currentDocument().rows[0].visualText;
    runCommand(cellTextCommand("r1", "visualText", cellRuns(scriptCellOf(visual.replace(from, to))), sessionTextPorts));
    return { opened, panel: panel(), doc: JSON.parse(JSON.stringify(currentDocument())) };
  } finally {
    owner.dispose();
  }
}

const shotsOf = (doc) => doc.brollShots.map((s) => [s.id, s.name, s.status, s.notes]);

test("renaming a line whose key names a record the line is not on leaves that record alone, through a merge and a reopen", async () => {
  const { mergeStates } = await import("../bootstrap/wiring/document-merge.ts");
  const { migrateRows } = await import("../bootstrap/document-ports.ts");
  const { opened, panel, doc } = await renameInScript({
    schema: 2, docId: "d" + "e".repeat(32), title: "Saved with a renamed key line",
    rows: [{ id: "r1", status: "todo", visualText: "Desk<br><b>" + keyed("bsGull") + "</b> Tern", audioText: "One" }],
    brollShots: [
      { id: "bsGull", name: "Gull", origin: "script", status: "shot", notes: "Low tide", props: [] },
      { id: "bsTern", name: "Tern", origin: "script", status: "unshot", notes: "Tide table", props: [] }
    ]
  }, "Tern", "Egret");
  assert.deepEqual(opened.panel, [["bsTern", "Tern", "unshot", "Tide table", "r1"], ["bsGull", "Gull", "shot", "Low tide", null]]);
  assert.match(doc.rows[0].visualText, /data-broll-id="bsGull"/);
  const shots = shotsOf(doc), egret = panel[0]?.[0];
  assert.deepEqual(shots, [["bsGull", "Gull", "shot", "Low tide"], ["bsTern", "Tern", "unshot", "Tide table"]]);
  assert.ok(egret !== "bsGull" && egret !== "bsTern");
  assert.deepEqual(panel, [[egret, "Egret", "unshot", "", "r1"], ["bsGull", "Gull", "shot", "Low tide", null], ["bsTern", "Tern", "unshot", "Tide table", null]]);
  const theirs = migrateRows({ ...opened.doc, rows: [{ ...opened.doc.rows[0], audioText: "Two" }] });
  const { merged } = mergeStates(migrateRows(opened.doc), migrateRows(doc), theirs);
  assert.equal(merged.rows[0].visualText, doc.rows[0].visualText);
  assert.equal(merged.rows[0].audioText, "Two");
  const stored = shotsOf(merged), egretRecord = stored[2]?.[0];
  assert.deepEqual(stored, [...shots, [egretRecord, "Egret", "unshot", ""]]);
  assert.ok(egretRecord !== "bsGull" && egretRecord !== "bsTern");
  assert.deepEqual(shotsOf(migrateRows(JSON.parse(JSON.stringify(merged)))), stored);
});

test("a key whose id is also in an audio cell does not carry its record across a rename", async () => {
  const { opened, panel, doc } = await renameInScript({
    schema: 2, docId: "d" + "c".repeat(32), title: "A key in the audio",
    rows: [
      { id: "r1", status: "todo", visualText: "Desk<br><b>" + keyed("b_dup") + "</b> the gulls", audioText: "One" },
      { id: "r2", status: "todo", visualText: "Shore", audioText: "Two " + keyed("b_dup") }
    ],
    brollShots: [{ id: "b_dup", name: "the gulls", origin: "script", status: "shot", notes: "Low tide", props: [] }]
  }, "gulls", "terns");
  assert.deepEqual(opened.panel, [["b_dup", "the gulls", "shot", "Low tide", "r1"]]);
  assert.match(doc.rows[1].audioText, /data-broll-id="b_dup"/);
  const terns = panel[0]?.[0];
  assert.deepEqual(shotsOf(doc), [["b_dup", "the gulls", "shot", "Low tide"]]);
  assert.notEqual(terns, "b_dup");
  assert.deepEqual(panel, [[terns, "the terns", "unshot", "", "r1"], ["b_dup", "the gulls", "shot", "Low tide", null]]);
});

test("export capture keeps the owner's live scope with the panel stopped", async () => {
  const { brollView } = await import("../bootstrap/wiring/ports/preferences.ts");
  const { localFileMenuControls } = await import("../bootstrap/wiring/local-files.ts");
  const { stopBrollPanelStateFeature, mountBrollPanelStateFeature } = await import("../bootstrap/wiring/broll.ts");
  const saved = brollView.current();
  open();
  try {
    brollView.setFilter("flagged");
    brollView.setPageGroup("person");
    stopBrollPanelStateFeature();
    assert.ok(currentDocument());
    const captured = localFileMenuControls().exportRequest("b-roll csv");
    assert.deepEqual(captured.options.brollView, { filter: "flagged", group: "person" });
    brollView.setFilter("shot");
    assert.deepEqual(captured.options.brollView, { filter: "flagged", group: "person" });
    assert.deepEqual(localFileMenuControls().exportRequest("b-roll csv").options.brollView, { filter: "shot", group: "person" });
    assert.deepEqual(localFileMenuControls().exportRequest("b-roll csv", { brollView: { filter: "all", group: "scene" } }).options.brollView, { filter: "all", group: "scene" });
  } finally {
    brollView.setFilter(saved.filter);
    brollView.setGroup(saved.group);
    brollView.setPageGroup(saved.pageGroup);
    mountBrollPanelStateFeature();
  }
});

test("records lookup follows the booted instance, replacement and stop", async () => {
  const { currentBrollRecords, mountBrollFeature: mountRecords, stopBrollFeature: stopRecords } = await import("../bootstrap/wiring/broll.ts");
  const first = currentBrollRecords();
  assert.ok(first);
  try {
    const second = mountRecords();
    assert.notEqual(first, second);
    assert.equal(currentBrollRecords(), second);
    stopRecords();
    assert.equal(currentBrollRecords(), null);
  } finally {
    const replacement = mountRecords();
    assert.equal(currentBrollRecords(), replacement);
    assert.notEqual(currentBrollRecords(), first);
  }
});
