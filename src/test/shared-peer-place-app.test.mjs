import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, sharedRecoverySession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { closeWorkspace, openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);
const hook = window.__sharedTest;
const find = selector => document.querySelector(selector);
const cell = () => find('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
const ghost = () => document.getElementById("tag-ghost");

async function enter(t) {
  adoptReplacement(migrateRows({
    schema: 2, title: "Peer place", paragraphsDecided: true,
    rows: ["Above", "Hello [Cam", "Third", "Fourth"].map((audioText, i) => ({ id: "r" + i, audioText, visualText: "" })),
    productionTags: [{ id: "t_camera", cat: "prop", name: "Camera" }], people: [{ id: "p_ann", name: "Ann" }, { id: "p_bo", name: "Bo" }]
  }));
  const show = t.mock.method(notices, "show", () => ({ dismiss() {} }));
  assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => {
    document.activeElement?.blur();
    closeWorkspace();
    if (sharedSession()) hook.leave();
  });
  return show;
}

function scrolled() {
  document.dispatchEvent(new window.Event("scroll", { bubbles: true }));
}

function layout(t, scrollTop) {
  const page = document.documentElement;
  const rect = window.Element.prototype.getBoundingClientRect;
  const rangeRect = window.Range.prototype.getBoundingClientRect, rangeRects = window.Range.prototype.getClientRects;
  const at = el => [...document.querySelectorAll('#rows .cell-editable[data-field="audioText"]')].indexOf(el);
  const box = top => ({ x: 40, y: top, left: 40, right: 140, top, bottom: top + 18, width: 100, height: 18 });
  const caret = function () {
    const node = this.startContainer;
    const held = (node.nodeType === 3 ? node.parentElement : node).closest?.(".cell-editable");
    return box(held ? 205 + at(held) * 100 - page.scrollTop : 0);
  };
  Object.defineProperty(page, "scrollTop", { configurable: true, get: scrollTop });
  window.Element.prototype.getBoundingClientRect = function () {
    return this.matches("#rows .cell-editable") ? box(200 + at(this) * 100 - page.scrollTop) : rect.call(this);
  };
  window.Range.prototype.getBoundingClientRect = caret;
  window.Range.prototype.getClientRects = function () { return [caret.call(this)]; };
  t.after(() => {
    delete page.scrollTop;
    window.Element.prototype.getBoundingClientRect = rect;
    window.Range.prototype.getBoundingClientRect = rangeRect;
    window.Range.prototype.getClientRects = rangeRects;
  });
}

test("a co-writer's removal above keeps the tag suggestions open beside the caret in Split, and your own scroll closes them", async t => {
  await enter(t);
  let y = 100;
  layout(t, () => y);
  const scrollBy = window.scrollBy;
  window.scrollBy = options => { y += options.top; setTimeout(scrolled, 100); };
  t.after(() => { window.scrollBy = scrollBy; });
  cell().focus();
  window.getSelection().collapse(cell().firstChild, cell().textContent.length);
  cell().dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "e" }));
  await delay(60);
  assert.ok(ghost().classList.contains("is-visible"), "the suggestions opened");
  const before = y, gap = parseFloat(ghost().style.top) - cell().getBoundingClientRect().top;

  assert.equal(hook.nativePeer.removeBeat("r0").kind, "written");
  await delay(200);
  assert.notEqual(y, before, "Split scrolled to hold the place");
  assert.ok(ghost().classList.contains("is-visible"), "the suggestions stay open");
  assert.equal(parseFloat(ghost().style.top) - cell().getBoundingClientRect().top, gap);

  y += 60;
  scrolled();
  assert.equal(ghost().classList.contains("is-visible"), false);
});

test("a co-writer's removal above keeps a beat's own menu open while its number changes", async t => {
  await enter(t);
  const row = () => find('#rows .row[data-id="r2"]');
  row().querySelector(".row-more").click();
  const number = row().querySelector(".row-num").textContent;
  assert.equal(row().querySelector(".row-menu").hidden, false);

  assert.equal(hook.nativePeer.removeBeat("r0").kind, "written");
  await delay(80);
  assert.notEqual(row().querySelector(".row-num").textContent, number);
  assert.equal(row().querySelector(".row-menu").hidden, false);
  assert.equal(row().querySelector(".row-more").getAttribute("aria-expanded"), "true");
  assert.ok(row().classList.contains("has-menu-open"));
});

test("a co-writer's status change keeps a beat's menu and the keyboard in it, and removing the beat moves focus beside it", async t => {
  await enter(t);
  const row = id => find('#rows .row[data-id="' + id + '"]');
  row("r2").querySelector(".row-more").click();
  row("r2").querySelector('[data-action="insert-below"]').focus();
  const gutter = row("r2").querySelector(".gutter");

  assert.equal(hook.nativePeer.field({ kind: "beat", id: "r2", field: "status" }, "shot").kind, "written");
  await delay(80);
  assert.notEqual(row("r2").querySelector(".gutter"), gutter, "the gutter was rebuilt");
  assert.equal(row("r2").querySelector(".row-menu").hidden, false);
  assert.ok(row("r2").classList.contains("has-menu-open"));
  assert.equal(document.activeElement, row("r2").querySelector('[data-action="insert-below"]'));

  assert.equal(hook.nativePeer.removeBeat("r2").kind, "written");
  await delay(80);
  assert.equal(row("r2"), null);
  assert.equal(document.activeElement, row("r3").querySelector(".row-more"));
});

test("a page moved by a co-writer's repaint keeps the selected beats' menu open, and your own scroll closes it", async t => {
  await enter(t);
  let own = 0;
  layout(t, () => own + (document.querySelectorAll("#rows .row[data-id]").length < 4 ? 40 : 100));
  window.__sceneSelectTest.select("r2", "r3");
  window.__sceneSelectTest.openMenu(20, 20);
  assert.equal(find("#scene-menu").hidden, false);
  assert.equal(hook.nativePeer.removeBeat("r0").kind, "written");
  for (let turn = 0; currentDocument().rows.length === 4 && turn < 100; turn++) await delay(1);
  await delay(100);
  scrolled();
  assert.equal(find("#scene-menu").hidden, false);

  await delay(30);
  own = 60;
  scrolled();
  assert.equal(find("#scene-menu").hidden, true);
});

test("an owner the app refuses is not left in the Inspector's menu, and an accepted one is", async t => {
  const show = await enter(t);
  openWorkspace("production", "prep");
  openWorkspaceInspector("prop camera");
  const menu = () => find('#workspace .tag-insp select[data-field="owner"]');
  const choose = async value => {
    menu().focus();
    menu().value = value;
    menu().dispatchEvent(new window.Event("change", { bubbles: true }));
    await delay(50);
  };
  const stored = () => currentDocument().productionTags[0].owner || "";
  const release = sharedRecoverySession().hold("test-hold");
  await choose("p_bo");
  assert.ok(show.mock.callCount() > 0, "the refusal is announced");
  assert.equal(stored(), "");
  assert.equal(menu().value, "");

  release();
  await choose("p_ann");
  assert.equal(stored(), "p_ann");
  assert.equal(menu().value, "p_ann");
});
