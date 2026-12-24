import { bootApp, closeApp } from "./_app-boot.mjs";
import { menuItem } from "./_row-menu.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { soloUndo } from "./_solo-undo.mjs";
import { checkRowsReference } from "./_rows-reference.mjs";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { adoptReplacement, currentDocument, liveSession, sessionStamps, sharedSession } =
  await import("../bootstrap/wiring/session-owner.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { deleteConfirmation } = await import("../bootstrap/wiring/production-editing-owners.ts");
const { edits } = await import("../bootstrap/wiring/ports/editing.ts");
const { addBeatCommand, archiveBeatCommand, deleteBeatCommand, moveBeatCommand, moveBeatsCommand } =
  await import("../application/commands/rows.ts");
const { moveSceneCommand, addSceneCommand, removeSceneCommand } = await import("../application/commands/scenes.ts");
const { render } = await import("../features/rows/render.ts");

const IDS = ["a", "b", "c", "d", "e", "f"];
const SECTIONS = [{ id: "one", name: "Opening", firstSceneId: "a" }, { id: "two", name: "Ending", firstSceneId: "d" }];

const beats = (ids = IDS, changes = {}) => ids.map(id => ({
  id, audioText: "One " + id, visualText: "", lengthSeconds: IDS.indexOf(id) + 1, status: "todo", ...changes[id]
}));
const row = id => document.querySelector('#rows .row[data-id="' + id + '"]');
const part = (id, selector) => row(id).querySelector(selector);
const number = id => part(id, ".row-num").textContent;
const order = () => currentDocument().rows.map(r => r.id);

async function open(sections) {
  const file = new File([JSON.stringify({ schema: 2, title: "Render", rows: beats(), sections })], "render.splitpage");
  await openDocument({ kind: "file", file, handle: null, options: { skipSnapshot: true } });
  soloUndo.flush();
}

test("each beat control references a single-shape decorative icon", async () => {
  await open(SECTIONS);
  for (const [control, id] of [
    [".row-grip", "i-grip"],
    [".row-more", "i-more"],
    [".image-clip", "i-file-plus"]
  ]) {
    const icon = part("a", control + " svg");
    const symbol = document.getElementById(id);
    assert.equal(icon.getAttribute("aria-hidden"), "true");
    assert.equal(icon.querySelector("use").getAttribute("href"), "#" + id);
    assert.deepEqual(Array.from(symbol.children, child => child.localName), ["path"]);
  }
});

function run(command) {
  const outcome = liveSession().run(command);
  assert.equal(outcome.kind, "applied", command.name);
}

function shown() {
  return Array.from(document.querySelectorAll("#rows > .row"), el => ({
    id: el.dataset.id, cls: el.className, gutter: el.querySelector(".gutter").outerHTML,
    length: el.querySelector(".row-rail").outerHTML
  }));
}

function matchesFreshRender(step) {
  const patched = shown();
  const old = Array.from(document.querySelectorAll("#rows > .row"));
  old.forEach(el => { delete el.__splitpageRowSig; });
  render();
  assert.ok(old.every(el => !el.isConnected), step + ": the reference render rebuilt every beat");
  assert.deepEqual(patched, shown(), step);
}

const facts = () => new Map(currentDocument().rows.map(r => [r.id, [r.status, r.updatedBy, r.updatedAt].join("|")]));

function keepsGutters(step, change) {
  const before = new Map(Array.from(document.querySelectorAll("#rows > .row"), el => [el.dataset.id, {
    gutter: el.querySelector(".gutter"), number: el.querySelector(".row-num").textContent
  }]));
  const held = facts();
  change();
  const now = facts();
  let renumbered = 0;
  for (const [id, was] of before) {
    if (!now.has(id) || now.get(id) !== held.get(id)) continue;
    assert.ok(part(id, ".gutter") === was.gutter, step + ": " + id + " kept its gutter");
    if (number(id) !== was.number) renumbered++;
  }
  assert.ok(renumbered > 0, step + ": some beat was renumbered");
  matchesFreshRender(step);
}

test("renumbering keeps controls and labels attached to their beat", async () => {
  await open();
  const gutter = part("b", ".gutter");
  const cell = part("b", ".cell-editable");
  const check = n => {
    assert.equal(number("b"), "A." + n);
    assert.equal(part("b", ".row-more").getAttribute("aria-label"), "Beat A." + n + " actions");
    assert.equal(part("b", ".row-menu").getAttribute("aria-label"), "Beat A." + n);
    assert.equal(part("b", ".status-btn").getAttribute("aria-label"), "Beat A." + n + " status: To do. Change status");
    for (const el of row("b").querySelectorAll(".gutter [data-id]")) assert.equal(el.dataset.id, "b");
    assert.ok(part("b", ".cell-editable") === cell);
    assert.ok(part("b", ".gutter") === gutter);
  };
  run(moveBeatCommand("a", "d", true));
  check(1);
  run(moveBeatCommand("a", "b", false));
  check(2);
});

const CHANGES = [
  ["insert", () => addBeatCommand("a", "new", sessionStamps)],
  ["delete", () => deleteBeatCommand("b")],
  ["move", () => moveBeatCommand("a", "c", true)],
  ["move across a heading", () => moveBeatCommand("b", "e", true)],
  ["move several beats", () => moveBeatsCommand(["a", "b"], "f", true)],
  ["move a scene", () => moveSceneCommand("two", "one", false)],
  ["add a scene", () => addSceneCommand("b", "extra", "Middle")],
  ["remove a scene", () => removeSceneCommand("two")],
  ["archive", () => archiveBeatCommand("b")]
];

for (const [name, command] of CHANGES) {
  test(name + ", undo and redo keep renumbered gutters and match a fresh render", async () => {
    await open(SECTIONS);
    const before = order();
    keepsGutters(name, () => { run(command()); });
    const changed = order();
    soloUndo.flush();
    keepsGutters("undo " + name, () => { soloUndo.undo(); });
    assert.deepEqual(order(), before);
    keepsGutters("redo " + name, () => { soloUndo.redo(); });
    assert.deepEqual(order(), changed);
  });
}

test("restoring an archived beat keeps renumbered gutters and matches a fresh render", async () => {
  await open(SECTIONS);
  run(archiveBeatCommand("b"));
  assert.equal(row("b"), null);
  keepsGutters("restore", () => { run(archiveBeatCommand("b", true)); });
  assert.ok(row("b"));
});

test("a status or edit-mark change that comes with a new number repaints the whole gutter", async () => {
  await open();
  const stamp = { updatedBy: "Ann", updatedAt: "2026-01-02T03:04:05.000Z" };
  const gutters = new Map(IDS.map(id => [id, part(id, ".gutter")]));
  adoptReplacement(migrateRows({ schema: 2, title: "Render",
    rows: beats(["f", "a", "b", "c", "d", "e"], { b: { status: "shot" }, c: stamp }) }));
  assert.deepEqual(IDS.map(number), ["A.2", "A.3", "A.4", "A.5", "A.6", "A.1"]);
  assert.deepEqual(IDS.filter(id => part(id, ".gutter") !== gutters.get(id)), ["b", "c"]);
  assert.ok(row("b").classList.contains("is-shot"));
  assert.ok(part("b", ".status-check"));
  assert.match(part("b", ".status-btn").getAttribute("aria-label"), /^Beat A\.3 status: (?!To do)/);
  assert.match(part("c", ".row-meta").title, /^Edited by Ann/);
  matchesFreshRender("status and edit mark");
});

test("a gutter that lost a labelled control is rebuilt instead of patched", async () => {
  await open();
  const gutter = part("c", ".gutter");
  part("c", ".status-btn").remove();
  run(deleteBeatCommand("a"));
  assert.ok(part("c", ".gutter") !== gutter);
  matchesFreshRender("missing control");
});

for (const control of [".row-more", ".status-btn"]) {
  test("keyboard focus stays on the same " + control + " while its beat is renumbered", async () => {
    await open();
    const button = part("c", control);
    button.focus();
    let blurs = 0;
    button.addEventListener("blur", () => { blurs++; });
    run(moveBeatCommand("a", "f", true));
    assert.equal(number("c"), "A.2");
    assert.ok(document.activeElement === button);
    assert.equal(blurs, 0);
    assert.match(button.getAttribute("aria-label"), /^Beat A\.2 /);
  });
}

test("an open beat menu closes when its beat is renumbered, and opens again from the new button", async () => {
  await open();
  part("c", ".row-more").click();
  assert.equal(part("c", ".row-menu").hidden, false);
  const other = part("d", ".gutter");
  run(deleteBeatCommand("a"));
  assert.equal(part("c", ".row-menu").hidden, true);
  assert.equal(part("c", ".row-more").getAttribute("aria-expanded"), "false");
  assert.equal(row("c").classList.contains("has-menu-open"), false);
  assert.ok(part("d", ".gutter") === other, "only the beat with the open menu is rebuilt");
  part("c", ".row-more").click();
  assert.equal(part("c", ".row-menu").hidden, false);
  assert.equal(row("c").classList.contains("has-menu-open"), true);
});

test("Move down from an open menu closes it and returns focus to the moved beat's button", async () => {
  await open();
  part("b", ".row-more").click();
  const item = part("b", '[data-action="move-down"]');
  item.focus();
  item.click();
  assert.deepEqual(order().slice(0, 3), ["a", "c", "b"]);
  assert.equal(number("b"), "A.3");
  assert.equal(document.querySelectorAll("#rows .row-menu:not([hidden])").length, 0);
  assert.ok(document.activeElement === part("b", ".row-more"));
});

test("renumbering an armed beat disarms its Delete button, and the next press only asks again", async () => {
  await open();
  menuItem("c", "delete-row").click();
  assert.equal(deleteConfirmation().armedId("row"), "c");
  run(deleteBeatCommand("a"));
  assert.equal(part("c", ".row-menu").hidden, true);
  assert.equal(deleteConfirmation().armedId("row"), null);
  const button = menuItem("c", "delete-row");
  assert.equal(button.classList.contains("armed"), false);
  assert.equal(button.querySelector(".row-menu-label").textContent, "Delete");
  button.click();
  assert.ok(order().includes("c"));
  assert.equal(deleteConfirmation().armedId("row"), "c");
  button.click();
  assert.ok(!order().includes("c"));
});

test("turning read-only while beats are renumbered locks the cells and keeps the gutters", async t => {
  await open();
  const gutters = new Map(IDS.map(id => [id, part(id, ".gutter")]));
  t.mock.method(edits, "allowed", () => false);
  adoptReplacement(migrateRows({ schema: 2, title: "Render", rows: beats(["f", "a", "b", "c", "d", "e"]) }));
  assert.deepEqual(IDS.map(number), ["A.2", "A.3", "A.4", "A.5", "A.6", "A.1"]);
  for (const id of IDS) {
    assert.ok(part(id, ".gutter") === gutters.get(id));
    assert.notEqual(part(id, ".cell-editable").getAttribute("contenteditable"), "true");
  }
  matchesFreshRender("read-only");
});

const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };

async function share(t) {
  adoptReplacement(migrateRows({ schema: 2, paragraphsDecided: true, title: "Shared render", rows: beats() }));
  assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
  t.after(() => { if (sharedSession()) window.__sharedTest.leave(); });
}

test("a co-writer's split and join keep renumbered gutters and match a fresh render", async t => {
  await share(t);
  const peer = window.__sharedTest.nativePeer;
  for (const [step, act, n] of [["split", () => peer.split("a", 2), "A.4"], ["join", () => peer.join(order()[1], "a"), "A.3"]]) {
    const gutters = new Map(["b", "c", "d", "e", "f"].map(id => [id, part(id, ".gutter")]));
    assert.equal(act().kind, "written", step);
    await settle();
    assert.equal(number("c"), n, step);
    for (const [id, gutter] of gutters) assert.ok(part(id, ".gutter") === gutter, step + ": " + id);
    await checkRowsReference("co-writer " + step);
    matchesFreshRender(step);
  }
  assert.deepEqual(order(), IDS);
});

test("a co-writer renumbering the armed beat keeps its button armed, and the second press deletes that beat", async t => {
  await share(t);
  menuItem("c", "delete-row").click();
  assert.equal(window.__sharedTest.nativePeer.split("a", 2).kind, "written");
  await settle();
  assert.equal(number("c"), "A.4");
  assert.equal(deleteConfirmation().armedId("row"), "c");
  const button = menuItem("c", "delete-row");
  assert.equal(button.classList.contains("armed"), true);
  button.click();
  await settle();
  assert.ok(!order().includes("c"));
  assert.equal(order().length, 6);
});
