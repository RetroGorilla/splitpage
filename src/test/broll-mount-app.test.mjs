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

test("Rename in script changes only the edited characters, keeps the line's tag and comment, and undoes in one step", async () => {
  const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
  const key = '<span class="broll-key" data-broll-id="b_line" contenteditable="false">B-roll:</span>';
  const tag = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="toothpick" contenteditable="false">toothpick</span>';
  const cmt = '<span class="cmt-anchor" data-cmt="c1">shutter</span>';
  documentTransitions().open({
    from: { raw: {
      schema: 2, docId: "d" + "e".repeat(32), title: "B-roll rename",
      rows: [{ id: "r1", status: "todo", visualText: "Desk<br>" + key + " the " + cmt + " and the " + tag, audioText: "One" }],
      productionTags: [{ id: "t1", cat: "prop", name: "toothpick", status: "needed" }],
      comments: [{ id: "c1", rowId: "r1", field: "visualText", text: "Check the light", author: "A", createdAt: "2026-11-30T00:00:00.000Z" }],
      brollShots: [{ id: "b_line", name: "the shutter and the toothpick", origin: "script", status: "shot", notes: "Soft focus", props: [] }]
    } },
    reason: "broll-rename"
  });
  render();
  const visual = () => currentDocument().rows[0].visualText;
  const before = visual();
  const owner = mountBrollFeature();
  try {
    openBrollPanel();
    fire(document.querySelector('.broll-row-main[data-id="b_line"]'), "click");
    fire(document.querySelector('.broll-card[data-id="b_line"] [data-action="broll-menu"]'), "click");
    fire(document.querySelector('.broll-card[data-id="b_line"] [data-action="broll-rename"]'), "click");
    const box = document.querySelector('.broll-rename-input[data-id="b_line"]');
    assert.equal(box.value, "the shutter and the toothpick");
    box.value = "The shutter and the toothpick";
    undoOwner().flush();
    const steps = undoOwner().sizes().undo;
    fire(document.querySelector('[data-action="broll-rename-save"][data-id="b_line"]'), "click");
    assert.equal(visual(), before.replace(" the " + cmt, " The " + cmt));
    const shot = currentDocument().brollShots.find((s) => s.id === "b_line");
    assert.deepEqual([shot.name, shot.status, shot.notes], ["The shutter and the toothpick", "shot", "Soft focus"]);
    undoOwner().flush();
    assert.equal(undoOwner().sizes().undo, steps + 1);
    undoOwner().undo();
    assert.equal(visual(), before);
    assert.equal(currentDocument().brollShots.find((s) => s.id === "b_line").name, "the shutter and the toothpick");
  } finally {
    owner.dispose();
  }
});

for (const [label, line, oldName, newName] of [
  ["a bold key", '<b><span class="broll-key" data-broll-id="b_kept" contenteditable="false">B-roll:</span></b> the gulls', "the gulls", "the terns"],
  ["a bold legacy key", '<b><span class="broll-key" data-broll-id="b_kept" contenteditable="false">B-roll: Wide</span></b> desk', "Wide desk", "Tight desk"],
  ["a typed marker before a key", 'B-roll:<span class="broll-key" data-broll-id="b_kept" contenteditable="false">B-roll: Mid</span> desk', "B-roll: Mid desk", "B-roll: Mid desks"]
]) {
  test("Rename in script on " + label + " keeps the same record, notes and status", async () => {
    const { currentBrollRecords } = await import("../bootstrap/wiring/broll.ts");
    documentTransitions().open({
      from: { raw: {
        schema: 2, docId: "d" + "f".repeat(32), title: "B-roll bold rename",
        rows: [{ id: "r1", status: "todo", visualText: "Desk<br>" + line, audioText: "One" }],
        brollShots: [{ id: "b_kept", name: oldName, origin: "script", status: "shot", notes: "Low tide", props: [] }]
      } },
      reason: "broll-rename-bold"
    });
    render();
    const owner = mountBrollFeature();
    try {
      openBrollPanel();
      const panelEntries = () => currentBrollRecords().brollEntries().map((e) => [e.id, e.name, e.status, e.notes, e.rowId]);
      assert.deepEqual(panelEntries(), [["b_kept", oldName, "shot", "Low tide", "r1"]]);
      fire(document.querySelector('.broll-row-main[data-id="b_kept"]'), "click");
      fire(document.querySelector('.broll-card[data-id="b_kept"] [data-action="broll-menu"]'), "click");
      fire(document.querySelector('.broll-card[data-id="b_kept"] [data-action="broll-rename"]'), "click");
      const box = document.querySelector('.broll-rename-input[data-id="b_kept"]');
      assert.equal(box.value, oldName);
      box.value = newName;
      fire(document.querySelector('[data-action="broll-rename-save"][data-id="b_kept"]'), "click");
      assert.deepEqual(panelEntries(), [["b_kept", newName, "shot", "Low tide", "r1"]]);
      assert.deepEqual(currentDocument().brollShots.map((s) => [s.id, s.name, s.status, s.notes]), [["b_kept", newName, "shot", "Low tide"]]);
      assert.ok(document.querySelector('#broll-panel .broll-row-main[data-id="b_kept"]'));
    } finally {
      owner.dispose();
    }
  });
}

test("a refused Rename in script keeps the box open with the typed name and shows the notice", async () => {
  const { currentBrollRecords } = await import("../bootstrap/wiring/broll.ts");
  documentTransitions().open({
    from: { raw: {
      schema: 2, docId: "d" + "a".repeat(32), title: "B-roll refused rename",
      rows: [{ id: "r1", status: "todo", visualText: "Desk<br>B-roll: the gulls", audioText: "One" }],
      brollShots: []
    } },
    reason: "broll-rename-refused"
  });
  render();
  const owner = mountBrollFeature();
  try {
    openBrollPanel();
    const [entry] = currentBrollRecords().brollEntries();
    const id = entry.id, visual = currentDocument().rows[0].visualText;
    fire(document.querySelector('.broll-row-main[data-id="' + id + '"]'), "click");
    fire(document.querySelector('.broll-card[data-id="' + id + '"] [data-action="broll-menu"]'), "click");
    fire(document.querySelector('.broll-card[data-id="' + id + '"] [data-action="broll-rename"]'), "click");
    document.querySelector('.broll-rename-input[data-id="' + id + '"]').value = "the terns";
    fire(document.querySelector('[data-action="broll-rename-save"][data-id="' + id + '"]'), "click");
    assert.equal(currentDocument().rows[0].visualText, visual);
    const box = document.querySelector('#broll-panel .broll-rename-input[data-id="' + id + '"]');
    assert.ok(box, "the rename box stays open");
    assert.equal(box.value, "the terns");
    assert.match(document.body.textContent, /This shot's name can't be changed here\. Edit it in the script\./);
  } finally {
    owner.dispose();
  }
});
