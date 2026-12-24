import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo } from "./_solo-format4.mjs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { closeWorkspace, openWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { openProductionPanel, toggleCardSelection } from "../features/tags/panels.ts";
import { openBoxNames, writeOpenBoxes } from "../bootstrap/wiring/ports/open-boxes.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollTo = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const find = selector => document.querySelector(selector);
const script = () => ({ schema: 5, title: "Dropped words", rows: [{ id: "r1", audioText: "Hello", visualText: "" }],
  brollShots: [{ id: "b1", name: "Harbour", origin: "list", status: "unshot" }] });
function type(selector, value) {
  const box = find(selector);
  box.focus();
  box.value = value;
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
  return box;
}

function addPost(t) {
  openSolo(t, script());
  t.after(closeWorkspace);
  openWorkspace("post", "all");
  find('#workspace [data-add="start"]').click();
}

test("Post: Add with a link and no name keeps the form open with the link and goes to the name box", t => {
  addPost(t);
  type('#workspace [name="path"]', "https://example.com/lut.cube");
  find('#workspace [data-add-form] [type="submit"]').click();
  assert.equal(find('#workspace [name="path"]')?.value, "https://example.com/lut.cube");
  assert.equal(document.activeElement, find('#workspace [name="name"]'));
  assert.doesNotMatch(JSON.stringify(currentDocument()), /example\.com/);
  type('#workspace [name="name"]', "Look");
  find('#workspace [data-add-form] [type="submit"]').click();
  assert.equal(find("#workspace [data-add-form]"), null);
  assert.match(JSON.stringify(currentDocument()), /example\.com/);
});

test("Post: Add with nothing typed closes the form", t => {
  addPost(t);
  find('#workspace [data-add-form] [type="submit"]').click();
  assert.equal(find("#workspace [data-add-form]"), null);
});

const card = '#broll-list [data-action="broll-expand"]';
const prop = "#broll-list .broll-prop-input";
const filtered = () => { find('#broll-panel [data-filter="shot"]').click(); find('#broll-panel [data-filter="all"]').click(); };
const reopened = () => { find(card).click(); find(card).click(); };

function openCard(t) {
  openSolo(t, script());
  find("#btn-broll").click();
  t.after(() => find("#broll-close").click());
  find(card).click();
}

function leave(box) {
  box.dispatchEvent(new window.Event("change", { bubbles: true }));
  box.blur();
}

const stored = () => JSON.stringify(currentDocument());
const press = (box, key) => box.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

for (const [way, away] of [["showing only filmed shots", filtered], ["closing the shot's card", reopened]]) {
  test(`B-roll panel: a prop typed and not entered survives ${way} and back`, t => {
    openCard(t);
    leave(type(prop, "Lantern"));
    away();
    assert.equal(find(prop)?.value, "Lantern");
    assert.doesNotMatch(stored(), /Lantern/);
    press(find(prop), "Enter");
    assert.match(stored(), /Lantern/);
    assert.equal(find(prop).value, "");
    away();
    assert.equal(find(prop).value, "");
  });
}

test("B-roll panel: a prop filtered out of sight is not saved by a redraw", t => {
  openCard(t);
  leave(type(prop, "Lantern"));
  find('#broll-panel [data-filter="shot"]').click();
  assert.doesNotMatch(stored(), /Lantern/);
  find('#broll-panel [data-filter="all"]').click();
});

test("B-roll panel: Escape in the prop box still gives the typed words up", t => {
  openCard(t);
  press(type(prop, "Lantern"), "Escape");
  find(card).click();
  assert.equal(find(prop).value, "");
  assert.equal(find(".typed-unsaved"), null);
});

test("B-roll panel: a bulk location not applied survives showing only filmed shots", t => {
  openSolo(t, script());
  find("#btn-broll").click();
  t.after(() => find("#broll-close").click());
  find(card).dispatchEvent(new window.MouseEvent("click", { bubbles: true, ctrlKey: true }));
  const select = find("#broll-bulk-location");
  select.value = "__new__";
  select.dispatchEvent(new window.Event("change", { bubbles: true }));
  leave(type("#broll-bulk-input", "Pier"));
  filtered();
  assert.equal(find("#broll-bulk-input")?.value, "Pier");
  assert.doesNotMatch(stored(), /Pier/);
});

test("B-roll panel: a new shot not added survives showing only filmed shots", t => {
  openSolo(t, script());
  find("#btn-broll").click();
  t.after(() => find("#broll-close").click());
  leave(type("#broll-add-input", "Jetty"));
  filtered();
  assert.equal(find("#broll-add-input")?.value, "Jetty");
  assert.doesNotMatch(stored(), /Jetty/);
});
const boxHas = (selector, word) => find(selector)?.value === word;
const inDocument = word => JSON.stringify(currentDocument()).includes(word);
function leaveBox() {
  const box = document.activeElement;
  box.dispatchEvent(new window.Event("change", { bubbles: true }));
  box.blur();
}

for (const [what, open, selector] of [
  ["a new person's name", () => find('#broll-list [data-action="broll-person-new"]').click(), "#broll-list .broll-person-input"],
  ["a shot's new name", () => {
    find('#broll-list [data-action="broll-menu"]').click();
    find('#broll-list [data-action="broll-rename"]').click();
  }, "#broll-list .broll-rename-input"]
]) {
  test(`B-roll panel: ${what} typed and not entered survives showing only filmed shots and back`, t => {
    openSolo(t, { schema: 5, title: "Dropped words", rows: [{ id: "r1", audioText: "Hello", visualText: "B-roll: Lighthouse" }] });
    const said = t.mock.method(notices, "show", () => {});
    find("#btn-broll").click();
    t.after(() => find("#broll-close").click());
    find('#broll-list [data-action="broll-expand"]').click();
    open();
    type(selector, "Zebrafish");
    leaveBox();
    find('#broll-panel [data-filter="shot"]').click();
    find('#broll-panel [data-filter="all"]').click();
    if (!find(selector)) {
      if (!find('#broll-list [data-action="broll-menu"]')) find('#broll-list [data-action="broll-expand"]').click();
      open();
    }
    const told = said.mock.calls.some(call => String(call.arguments[0]).includes("Zebrafish"));
    assert.ok(boxHas(selector, "Zebrafish") || inDocument("Zebrafish") || told, "the typed words are gone");
  });
}

function addGear(t, item = "Camera") {
  openSolo(t, script());
  find("#btn-gear").click();
  t.after(() => { if (!find("#gear-panel").hidden) find("#gear-close").click(); });
  type("#gear-quickadd-input", item);
  find("#gear-quickadd-save").click();
  leaveBox();
}

test("Gear panel: a line typed in the gear list and not saved survives closing and reopening the panel", t => {
  addGear(t);
  type("#gear-quickadd-input", "Camera\nZebrafish");
  leaveBox();
  find("#btn-gear").click();
  find("#btn-gear").click();
  assert.ok(find("#gear-quickadd-input").value.includes("Zebrafish") || inDocument("Zebrafish"), "the typed line is gone");
});

for (const panel of ["gear", "production"]) {
  for (const [what, action, selector] of [
    ["a new person's name", "tag-person-new", `#${panel}-panel .tag-person-input`],
    ["an item's new name", "tag-rename", `#${panel}-panel .tag-rename-input`]
  ]) {
    test(`${panel} panel: ${what} typed and not entered survives closing the item and opening it again`, t => {
      addGear(t);
      if (panel === "production") {
        openProductionPanel();
        t.after(() => find("#production-close").click());
        find('#production-modes [data-group="cat"]').click();
      }
      const head = () => find(`#${panel}-panel [data-action="tag-expand"]`).click();
      if (!find(`#${panel}-panel [data-action="${action}"]`)) head();
      find(`#${panel}-panel [data-action="${action}"]`).click();
      type(selector, "Zebrafish");
      leaveBox();
      head();
      head();
      if (!find(selector)) find(`#${panel}-panel [data-action="${action}"]`)?.click();
      assert.ok(boxHas(selector, "Zebrafish") || inDocument("Zebrafish"), "the typed words are gone");
    });
  }
}

test("Production sheet: an item's new name typed and not saved survives another tab and back", t => {
  addGear(t);
  find("#btn-gear").click();
  t.after(closeWorkspace);
  openWorkspace("production", "items");
  find("#workspace tr.srow").click();
  find('#workspace [data-act="rename"]').click();
  type("#workspace .sheet-rename-input", "Zebrafish");
  leaveBox();
  openWorkspace("production", "people");
  openWorkspace("production", "items");
  if (!find("#workspace .sheet-rename-input")) {
    if (!find('#workspace [data-act="rename"]')) find("#workspace tr.srow").click();
    find('#workspace [data-act="rename"]')?.click();
  }
  assert.ok(boxHas("#workspace .sheet-rename-input", "Zebrafish") || inDocument("Zebrafish"), "the typed name is gone");
});

function openPanelBox(t, panel, action, item) {
  addGear(t, item);
  if (panel === "production") {
    openProductionPanel();
    t.after(() => find("#production-close").click());
    find('#production-modes [data-group="cat"]').click();
  }
  if (!find(`#${panel}-panel [data-action="${action}"]`)) find(`#${panel}-panel [data-action="tag-expand"]`).click();
  find(`#${panel}-panel [data-action="${action}"]`)?.click();
}

function reopenItem(panel) {
  find(`#${panel}-panel [data-action="tag-expand"]`).click();
  find(`#${panel}-panel [data-action="tag-expand"]`).click();
}

for (const [panel, give] of [["gear", "Escape"], ["gear", "Cancel"], ["production", "Escape"], ["production", "Cancel"]]) {
  for (const [what, action, selector, cancel] of [
    ["a new person", "tag-person-new", `#${panel}-panel .tag-person-input`, "tag-person-cancel"],
    ["a new name", "tag-rename", `#${panel}-panel .tag-rename-input`, "tag-rename-cancel"]
  ]) {
    test(`${panel} panel: ${give} still gives ${what} up`, t => {
      openPanelBox(t, panel, action);
      type(selector, "Zebrafish");
      if (give === "Escape") press(find(selector), "Escape");
      else find(`#${panel}-panel [data-action="${cancel}"]`)?.click();
      reopenItem(panel);
      if (!find(selector)) find(`#${panel}-panel [data-action="${action}"]`)?.click();
      assert.notEqual(find(selector)?.value, "Zebrafish");
      assert.equal(find(".typed-unsaved"), null);
      assert.equal(inDocument("Zebrafish"), false);
    });
  }
}

test("Gear panel: a new name kept over a redraw is not saved by itself and does not follow into another script", t => {
  openPanelBox(t, "gear", "tag-rename", "Tripod");
  type("#gear-panel .tag-rename-input", "Zebrafish");
  leaveBox();
  reopenItem("gear");
  assert.equal(inDocument("Zebrafish"), false);
  openSolo(t, script());
  find("#gear-close").click();
  find("#btn-gear").click();
  assert.equal([...document.querySelectorAll("#gear-panel input, #gear-panel textarea")].some(box => box.value.includes("Zebrafish")), false);
});

function sideCard(t) {
  addGear(t);
  find("#btn-gear").click();
  t.after(closeWorkspace);
  openWorkspace("production", "items");
  find("#workspace tr.srow").click();
  find('#workspace [data-act="rename"]').click();
  type("#workspace .sheet-rename-input", "Zebrafish");
}

function awayAndBack() {
  openWorkspace("production", "people");
  openWorkspace("production", "items");
  if (!find("#workspace .tag-insp")) find("#workspace tr.srow").click();
}

for (const [way, give] of [
  ["Escape", () => press(find("#workspace .sheet-rename-input"), "Escape")],
  ["Cancel", () => find('#workspace [data-act="rename-cancel"]').click()]
]) {
  test(`Production sheet: ${way} still gives a new name up`, t => {
    sideCard(t);
    give();
    awayAndBack();
    assert.equal(find("#workspace .sheet-rename-input"), null);
    assert.equal(inDocument("Zebrafish"), false);
  });
}

test("Production sheet: a new name kept over a tab switch is not saved by it, and is gone in another script", t => {
  sideCard(t);
  awayAndBack();
  assert.equal(find("#workspace .sheet-rename-input")?.value, "Zebrafish");
  assert.equal(inDocument("Zebrafish"), false);
  openSolo(t, script());
  addGear(t);
  find("#btn-gear").click();
  awayAndBack();
  assert.equal(find("#workspace .sheet-rename-input"), null);
});

test("B-roll panel: kept words count as an open box only while they are in a box on screen, as before a redraw", t => {
  openCard(t);
  type(prop, "Lantern");
  const before = openBoxNames();
  assert.equal(before.length, 1);
  reopened();
  assert.deepEqual(openBoxNames(), before);
  find('#broll-panel [data-filter="shot"]').click();
  assert.deepEqual(openBoxNames(), []);
  assert.doesNotMatch(stored(), /Lantern/);
  find('#broll-panel [data-filter="all"]').click();
});

test("Gear panel: undoing a rename leaves a held new name with its own item and renames nothing", t => {
  openPanelBox(t, "gear", "tag-rename", "Dolly");
  type("#gear-panel .tag-rename-input", "Slider");
  press(find("#gear-panel .tag-rename-input"), "Enter");
  const action = '#gear-panel [data-action="tag-rename"]';
  if (!find(action)) find('#gear-panel [data-action="tag-expand"]').click();
  find(action).click();
  type("#gear-panel .tag-rename-input", "Zebrafish");
  leaveBox();
  document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
  assert.doesNotMatch(stored(), /Slider/);
  assert.match(stored(), /Dolly/);
  assert.equal(inDocument("Zebrafish"), false);
  const boxes = [...document.querySelectorAll("#gear-panel .tag-rename-input")].filter(box => box.value === "Zebrafish");
  assert.deepEqual(boxes.map(box => box.closest(".tag-entity").getAttribute("data-key")), ["gear dolly"]);
});

test("Production panel: a bulk person of only spaces leaves no strip of unsaved text", t => {
  addGear(t, "Crane");
  openProductionPanel();
  t.after(() => find("#production-close").click());
  find('#production-modes [data-group="cat"]').click();
  toggleCardSelection(find('#production-panel [data-action="tag-expand"]').getAttribute("data-key"));
  find('#production-panel [data-action="bulk-person-new"]').click();
  type("#bulk-person-input", "   ");
  find('#production-panel [data-action="bulk-person-save"]').click();
  assert.equal(find(".typed-unsaved"), null);
});

test("B-roll panel: a space in the prop box leaves no strip of unsaved text", t => {
  openCard(t);
  leave(type(prop, " "));
  find(card).click();
  assert.equal(find(".typed-unsaved"), null);
});

test("Production sheet: a new name does not come back after its item is deleted and the deletion undone", t => {
  addGear(t, "Jib");
  find("#btn-gear").click();
  t.after(closeWorkspace);
  openWorkspace("production", "items");
  const row = () => [...document.querySelectorAll("#workspace tr.srow")].find(tr => tr.textContent.includes("Jib"));
  row().click();
  find('#workspace [data-act="rename"]').click();
  type("#workspace .sheet-rename-input", "Zebrafish");
  find('#workspace [data-act="remove"]').click();
  find('#workspace [data-act="remove"]').click();
  assert.equal(row(), undefined);
  document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
  openWorkspace("production", "people");
  openWorkspace("production", "items");
  row().click();
  assert.equal(find("#workspace .sheet-rename-input"), null);
  assert.equal(inDocument("Zebrafish"), false);
});

for (const [what, action, selector] of [
  ["a new name", "tag-rename", "#gear-panel .tag-rename-input"],
  ["a new person", "tag-person-new", "#gear-panel .tag-person-input"]
]) {
  for (const view of ["by-scene", "scene"]) {
    test(`Gear panel: ${what} typed and not entered survives the ${view} tab and back`, t => {
      openPanelBox(t, "gear", action, "Winch " + view + action);
      type(selector, "Zebrafish");
      leaveBox();
      find(`#gear-modes [data-group="${view}"]`).click();
      assert.equal(find(`#gear-modes [data-group="${view}"]`).getAttribute("aria-checked"), "true");
      find('#gear-modes [data-group="flat"]').click();
      assert.equal(find(selector)?.value, "Zebrafish");
      assert.equal(inDocument("Zebrafish"), false);
      assert.equal(openBoxNames().length, 1);
      press(find(selector), "Escape");
    });
  }
}

const mention = '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Mug" contenteditable="false">Mug</span>';
const scenes = () => ({ schema: 5, title: "Two scenes",
  rows: [{ id: "r1", audioText: "One", visualText: mention }, { id: "r2", audioText: "Two", visualText: mention }],
  sections: [{ id: "h1", name: "First", firstSceneId: "r1" }, { id: "h2", name: "Second", firstSceneId: "r2" }] });
const cardBox = (scene, kind) => find(`#production-panel [data-scene-group=":scene:${scene}"] .tag-${kind}-input`);
const cardType = (scene, kind, value) => type(`#production-panel [data-scene-group=":scene:${scene}"] .tag-${kind}-input`, value);
const both = kind => [0, 1].map(scene => cardBox(scene, kind)?.value);

function openScenes(t, action) {
  openSolo(t, scenes());
  openProductionPanel();
  t.after(() => find("#production-close").click());
  find('#production-modes [data-group="by-scene"]').click();
  const button = () => find(`#production-panel [data-scene-group=":scene:0"] [data-action="${action}"]`);
  if (!button()) find('#production-panel [data-scene-group=":scene:0"] [data-action="tag-expand"]').click();
  button()?.click();
}

const names = () => currentDocument().productionTags.map(tag => tag?.name).filter(Boolean);
const crew = () => currentDocument().people.map(person => person.name);

for (const [kind, action, stored] of [["rename", "tag-rename", names], ["person", "tag-person-new", crew]]) {
  for (const way of ["without switching views", "after switching views"]) {
    test(`By scene: the two cards of one item hold the newest ${kind} words ${way}, and only those are saved`, t => {
      openScenes(t, action);
      cardType(0, kind, "Old words");
      if (way === "after switching views") {
        find('#production-modes [data-group="cat"]').click();
        find('#production-modes [data-group="by-scene"]').click();
      }
      cardType(1, kind, "New words");
      assert.deepEqual(both(kind), ["New words", "New words"]);
      writeOpenBoxes();
      assert.deepEqual(stored(), ["New words"]);
      assert.deepEqual(openBoxNames(), []);
    });
  }
  test(`By scene: Escape in one card gives the ${kind} words up in both`, t => {
    openScenes(t, action);
    cardType(0, kind, "Old words");
    press(cardBox(1, kind), "Escape");
    writeOpenBoxes();
    assert.equal(inDocument("Old words"), false);
    assert.deepEqual(openBoxNames(), []);
  });
}
