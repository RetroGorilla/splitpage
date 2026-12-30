import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { adoptReplacement, currentDocument, liveSession, sharedSession } = await import("../bootstrap/wiring/session-owner.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { deleteConfirmation } = await import("../bootstrap/wiring/production-editing-owners.ts");
const { deleteBeatCommand } = await import("../application/commands/rows.ts");
const { render } = await import("../features/rows/render.ts");

const IDS = ["a", "b", "c", "d", "e", "f"];
const LABELS = ["Move up", "Move down", "Insert beat", "Add Scene Header", "Archive", "Delete"];
const rows = () => IDS.map(id => ({ id, audioText: "One " + id, visualText: "", status: "todo" }));
const part = (id, selector) => document.querySelector('#rows .row[data-id="' + id + '"] ' + selector);
const items = () => Array.from(document.querySelectorAll("#rows .row-menu-item"));
const order = () => currentDocument().rows.map(row => row.id);

async function open() {
  const file = new File([JSON.stringify({ schema: 2, title: "Menus", rows: rows() })], "menus.splitpage");
  await openDocument({ kind: "file", file, handle: null, options: { skipSnapshot: true } });
}

function press(target, key) {
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

function mouse(target) {
  target.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 }));
}

beforeEach(() => { mouse(document.body); });

test("a drawn script holds no beat menu items, and every closed menu keeps its name and role", async () => {
  await open();
  assert.equal(items().length, 0);
  for (const id of IDS) {
    const menu = part(id, ".row-menu");
    assert.equal(menu.getAttribute("role"), "menu");
    assert.match(menu.getAttribute("aria-label"), /^Beat A\.\d$/);
    assert.equal(menu.hidden, true);
    assert.equal(part(id, ".row-more").getAttribute("aria-haspopup"), "menu");
  }
});

test("the first press opens a full menu for its own beat", async () => {
  await open();
  mouse(part("c", ".row-more"));
  assert.equal(part("c", ".row-menu").hidden, false);
  assert.deepEqual(items().map(item => item.textContent), LABELS);
  for (const item of items()) {
    assert.equal(item.dataset.id, "c");
    assert.equal(item.getAttribute("role"), "menuitem");
    assert.ok(item.title);
  }
});

test("opening every beat's menu twice leaves one menu's items, then none", async () => {
  await open();
  const elements = document.querySelectorAll("#rows *").length;
  for (let visit = 0; visit < 2; visit++) {
    for (const id of IDS) {
      mouse(part(id, ".row-more"));
      assert.equal(items().length, LABELS.length);
      assert.ok(items().every(item => item.dataset.id === id));
    }
  }
  mouse(document.body);
  assert.equal(items().length, 0);
  assert.equal(document.querySelectorAll("#rows *").length, elements);
});

test("the keyboard opens the menu on its first item, and Escape returns to the button and drops the items", async () => {
  await open();
  const more = part("b", ".row-more");
  more.focus();
  assert.equal(press(more, "ArrowDown").defaultPrevented, true);
  assert.ok(document.activeElement === items()[0]);
  press(document.activeElement, "End");
  assert.ok(document.activeElement === items().at(-1));
  press(document.activeElement, "Escape");
  assert.ok(document.activeElement === more);
  assert.equal(more.getAttribute("aria-expanded"), "false");
  assert.equal(items().length, 0);
});

test("Escape closes a menu opened by a press and nothing behind it, wherever the press left the focus", async t => {
  await open();
  const panel = document.getElementById("comments-panel");
  document.getElementById("btn-comments").click();
  t.after(() => { if (!panel.hidden) document.getElementById("btn-comments").click(); });
  const more = part("b", ".row-more");
  for (const from of [() => more, () => document.body]) {
    document.activeElement.blur();
    mouse(more);
    if (from() === more) more.focus();
    assert.equal(part("b", ".row-menu").hidden, false);
    assert.equal(press(from(), "Escape").defaultPrevented, true);
    assert.equal(part("b", ".row-menu").hidden, true);
    assert.equal(panel.hidden, false, "the panel behind the menu stays");
    assert.ok(document.activeElement === more);
  }
  press(document.body, "Escape");
  assert.equal(panel.hidden, true, "with no menu open, Escape still closes the panel");
});

test("Tab leaves the focused item in place until focus has moved on", async () => {
  await open();
  const more = part("b", ".row-more");
  more.focus();
  press(more, "ArrowDown");
  const item = document.activeElement;
  assert.equal(press(item, "Tab").defaultPrevented, false);
  assert.equal(part("b", ".row-menu").hidden, true);
  assert.ok(item.isConnected, "the browser still needs the item to find the next stop");
  part("b", ".status-btn").focus();
  assert.equal(items().length, 0);
});

test("deleting the beat whose menu is open takes the items with it", async () => {
  await open();
  mouse(part("b", ".row-more"));
  assert.equal(liveSession().run(deleteBeatCommand("b")).kind, "applied");
  assert.equal(items().length, 0);
  mouse(part("c", ".row-more"));
  assert.deepEqual(items().map(item => item.textContent), LABELS);
});

test("a menu reopened while its beat is armed shows the question before a press can delete", async () => {
  await open();
  mouse(part("c", ".row-more"));
  mouse(items().at(-1));
  assert.equal(items().at(-1).textContent, "Click again to delete");
  mouse(document.body);
  assert.equal(deleteConfirmation().armedId("row"), "c");
  mouse(part("d", ".row-more"));
  assert.equal(items().at(-1).textContent, "Delete", "another beat's menu is not armed");
  mouse(part("c", ".row-more"));
  assert.equal(items().at(-1).textContent, "Click again to delete");
  assert.ok(items().at(-1).classList.contains("armed"));
  mouse(items().at(-1));
  assert.ok(!order().includes("c"));
});

test("opening by keyboard also shows an armed Delete", async () => {
  await open();
  mouse(part("c", ".row-more"));
  mouse(items().at(-1));
  mouse(document.body);
  press(part("c", ".row-more"), "ArrowDown");
  assert.equal(items().at(-1).textContent, "Click again to delete");
  render();
  assert.equal(items().at(-1).textContent, "Delete", "the user's own repaint still disarms");
});

test("a co-writer's edit elsewhere keeps a beat armed while its menu is closed", async t => {
  adoptReplacement(migrateRows({ schema: 2, paragraphsDecided: true, title: "Shared menus", rows: rows() }));
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  t.after(() => { if (sharedSession()) window.__sharedTest.leave(); });
  mouse(part("c", ".row-more"));
  mouse(items().at(-1));
  mouse(document.body);
  assert.equal(window.__sharedTest.nativePeer.split("a", 2).kind, "written");
  for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(deleteConfirmation().armedId("row"), "c");
  mouse(part("c", ".row-more"));
  assert.equal(items().at(-1).textContent, "Click again to delete");
});
