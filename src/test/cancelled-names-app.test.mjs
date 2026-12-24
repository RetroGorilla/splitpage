import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo } from "./_solo-format4.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { adoptReplacement, currentDocument, sharedRecoverySession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { openBoxNames, writeOpenBoxes } from "../bootstrap/wiring/ports/open-boxes.ts";
import { closeWorkspace, openWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { closeBrollPage, openBrollPanel } from "../features/broll/panel.ts";
import { openProductionPanel, toggleCardSelection } from "../features/tags/panels.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollTo = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const tag = (cat, name, words = name) =>
  `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${words}</span>`;
const kitchen = tag("location", "Maya's kitchen", tag("cast", "Maya") + "'s kitchen");
const script = () => ({ schema: 5, title: "Cancelled names",
  rows: [{ id: "r1", audioText: "One", visualText: kitchen + " " + tag("prop", "Mug") + " " + tag("prop", "Lamp") }],
  brollShots: [{ id: "b1", name: "City", origin: "list" }, { id: "b2", name: "Harbour", origin: "list" }] });

const find = selector => document.querySelector(selector);
function need(selector) {
  const target = find(selector);
  assert.ok(target, selector);
  return target;
}
const click = selector => need(selector).click();
const turn = () => new Promise(done => setTimeout(done));
const press = (target, key) => target.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
function type(selector, value) {
  const box = need(selector);
  box.focus();
  box.value = value;
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
  return box;
}

async function open(t, engine) {
  if (engine === "solo") openSolo(t, script());
  else {
    adoptReplacement(migrateRows(script()));
    assert.deepEqual(await hook.enter(), { ok: true });
  }
  const show = t.mock.method(notices, "show", () => {});
  t.after(() => {
    closeWorkspace();
    closeBrollPage();
    if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true });
    document.activeElement?.blur();
  });
  return show;
}

function hold(t) {
  const release = sharedRecoverySession().hold("test-hold");
  t.after(release);
  return release;
}

const names = () => currentDocument().productionTags.map(item => item?.name).filter(Boolean).sort();
const crew = () => currentDocument().people.map(person => person.name);
const content = () => JSON.stringify([currentDocument().rows, currentDocument().productionTags, currentDocument().people]);

async function nothingWaits(before) {
  await turn();
  assert.deepEqual(openBoxNames(), []);
  assert.equal(writeOpenBoxes(), true);
  await turn();
  assert.equal(content(), before);
}

const RENAME = "#workspace .sheet-rename-input";
const card = name => [...document.querySelectorAll("#workspace tr.srow")].find(row => row.textContent.includes(name));
function rename(item, words) {
  openWorkspace("production", "items");
  card(item).click();
  click('#workspace [data-act="rename"]');
  type(RENAME, words);
  need('#workspace form[data-form="rename"] [type="submit"]').click();
}

const giveUps = [
  ["Cancel", () => click('#workspace [data-act="rename-cancel"]')],
  ["Escape", () => press(need(RENAME), "Escape")],
  ["closing the card", () => click('#workspace [aria-label="Close inspector"]')]
];

for (const engine of ["solo", "shared"]) {
  for (const [way, giveUp] of giveUps) {
    test(`${engine}: a refused rename stays in the card until ${way} gives it up`, async t => {
      await open(t, engine);
      const before = content();
      const release = engine === "shared" ? hold(t) : () => {};
      rename("Maya's kitchen", "Small room");
      release();
      await turn();
      assert.equal(need(RENAME).value, "Small room");
      assert.equal(content(), before);
      giveUp();
      assert.equal(find(RENAME), null);
      await nothingWaits(before);
    });
  }

  test(`${engine}: a rename that lands closes the form`, async t => {
    await open(t, engine);
    rename("Mug", "Cup");
    await turn();
    assert.equal(find(RENAME), null);
    assert.ok(names().includes("Cup"));
    assert.deepEqual(openBoxNames(), []);
  });
}

test("shared: a rename refused while edits are held is stored by a later Save", async t => {
  await open(t, "shared");
  const release = hold(t);
  rename("Mug", "Cup");
  assert.equal(need(RENAME).value, "Cup");
  release();
  writeOpenBoxes();
  await turn();
  assert.ok(names().includes("Cup"));
  assert.deepEqual(openBoxNames(), []);
});

const tagCard = key => `#production-list .tag-entity[data-key="${key}"]`;
function bulkPerson() {
  openProductionPanel();
  click('#production-modes [data-group="cat"]');
  toggleCardSelection("prop mug");
  click('#production-panel [data-action="bulk-person-new"]');
  type("#bulk-person-input", "Kim");
}

const clears = [
  ["X", () => click('#production-panel [data-action="bulk-clear"]')],
  ["Escape", () => press(need(tagCard("prop mug")), "Escape")],
  ["toggling the last card off", () => toggleCardSelection("prop mug")]
];

const shotRow = id => `#broll-panel [data-action="broll-expand"][data-id="${id}"]`;
const select = id => need(shotRow(id)).dispatchEvent(new window.MouseEvent("click", { bubbles: true, ctrlKey: true }));
function newLocation() {
  const control = need("#broll-bulk-location");
  control.value = "__new__";
  control.dispatchEvent(new window.Event("change", { bubbles: true }));
}
function bulkLocation() {
  openBrollPanel();
  select("b1");
  newLocation();
  type("#broll-bulk-input", "Kim");
}

const shotClears = [
  ["X", () => click('#broll-panel [data-action="broll-bulk-clear"]')],
  ["Escape", () => press(need(shotRow("b1")), "Escape")],
  ["toggling the last shot off", () => select("b1")]
];

for (const engine of ["solo", "shared"]) {
  for (const [way, clear] of clears) {
    test(`${engine}: a bulk person typed for a selection is given up by ${way}`, async t => {
      await open(t, engine);
      const before = content();
      bulkPerson();
      clear();
      toggleCardSelection("prop lamp");
      assert.equal(find("#bulk-person-input"), null);
      click('#production-panel [data-action="bulk-person-new"]');
      assert.equal(need("#bulk-person-input").value, "");
      await nothingWaits(before);
      toggleCardSelection("prop lamp");
      assert.deepEqual(crew(), []);
    });
  }

  for (const [way, clear] of shotClears) {
    test(`${engine}: a bulk location typed for a selection is given up by ${way}`, async t => {
      await open(t, engine);
      const shots = () => JSON.stringify(currentDocument().brollShots);
      const before = shots();
      bulkLocation();
      clear();
      select("b2");
      assert.equal(find("#broll-bulk-input"), null);
      newLocation();
      assert.equal(need("#broll-bulk-input").value, "");
      assert.deepEqual(openBoxNames(), []);
      assert.equal(writeOpenBoxes(), true);
      await turn();
      assert.equal(shots(), before);
      select("b2");
    });
  }
}

for (const [kind, box, begin, clear, again] of [
  ["person", "#bulk-person-input", bulkPerson, clears[0][1], () => {
    toggleCardSelection("prop lamp");
    click('#production-panel [data-action="bulk-person-new"]');
  }],
  ["location", "#broll-bulk-input", bulkLocation, shotClears[0][1], () => { select("b2"); newLocation(); }]
]) {
  test(`shared: X gives up a bulk ${kind} a refused Enter left`, async t => {
    await open(t, "shared");
    const before = content();
    const release = hold(t);
    begin();
    press(need(box), "Enter");
    clear();
    release();
    again();
    assert.equal(need(box).value, "");
    await nothingWaits(before);
    if (kind === "person") toggleCardSelection("prop lamp");
    else select("b2");
  });
}

const bulkBox = () => {
  if (!find("#bulk-person-input")) click('#production-panel [data-action="bulk-person-new"]');
  return need("#bulk-person-input");
};
const group = name => click(`#production-modes [data-group="${name}"]`);

async function removeByCoWriter(collection, ids) {
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection, ids }).kind, "written");
  await turn();
  await turn();
}

for (const view of ["scene", "by-scene", "shoot"]) {
  for (const [engine, refused] of [["solo", false], ["shared", false], ["shared", true]]) {
    test(`${engine}: the ${view} view keeps a ${refused ? "refused" : "typed"} bulk person`, async t => {
      await open(t, engine);
      const release = refused ? hold(t) : () => {};
      bulkPerson();
      if (refused) press(need("#bulk-person-input"), "Enter");
      group(view);
      release();
      group("cat");
      toggleCardSelection("prop lamp");
      assert.equal(bulkBox().value, "Kim");
      click('#production-panel [data-action="bulk-clear"]');
    });
  }
}

function selectItems(t) {
  group("prep");
  click('#production-panel [data-prep="selection"]');
  t.after(() => {
    openProductionPanel();
    group("prep");
    click('#production-panel [data-prep="selection"]');
    group("cat");
  });
  toggleCardSelection("prop lamp");
  assert.equal(bulkBox().value, "Kim");
  click('#production-panel [data-action="bulk-clear"]');
}

test("shared: Select items keeps a bulk person a refused Enter left", async t => {
  await open(t, "shared");
  const release = hold(t);
  bulkPerson();
  press(need("#bulk-person-input"), "Enter");
  toggleCardSelection("prop mug");
  release();
  selectItems(t);
});

test("shared: a co-writer's removal of the selected item keeps its bulk person for Select items", async t => {
  await open(t, "shared");
  bulkPerson();
  await removeByCoWriter("tags", [currentDocument().productionTags.find(item => item?.name === "Mug").id]);
  assert.deepEqual(openBoxNames().length, 1);
  selectItems(t);
});

test("shared: a co-writer's removal of the selected shot keeps its bulk location", async t => {
  await open(t, "shared");
  bulkLocation();
  await removeByCoWriter("shots", ["b1"]);
  select("b2");
  newLocation();
  assert.equal(need("#broll-bulk-input").value, "Kim");
  click('#broll-panel [data-action="broll-bulk-clear"]');
});

for (const [kind, box, begin, off, again] of [
  ["person", "#bulk-person-input", bulkPerson, clears[2][1], () => { toggleCardSelection("prop lamp"); bulkBox(); }],
  ["location", "#broll-bulk-input", bulkLocation, shotClears[2][1], () => { select("b2"); newLocation(); }]
]) {
  test(`shared: toggling off keeps a bulk ${kind} a refused Enter left`, async t => {
    await open(t, "shared");
    const release = hold(t);
    begin();
    press(need(box), "Enter");
    off();
    release();
    again();
    assert.equal(need(box).value, "Kim");
    if (kind === "person") click('#production-panel [data-action="bulk-clear"]');
    else click('#broll-panel [data-action="broll-bulk-clear"]');
  });
}

for (const [view, start, box, submit] of [
  ["people", '#workspace [data-add="start"]', "#workspace .sheet-person-name", '#workspace [data-add-form] [type="submit"]'],
  ["overview", '#workspace [data-ov-crew="start"]', "#workspace [data-ov-crew-form] .sheet-person-name",
    '#workspace [data-ov-crew-form] [type="submit"]']
]) {
  test(`shared: Add on an emptied box in the ${view} crew form gives up the refused name`, async t => {
    await open(t, "shared");
    openWorkspace("production", view);
    const before = content();
    const release = hold(t);
    click(start);
    type(box, "Wrong Name");
    click(submit);
    release();
    type(box, "");
    click(submit);
    await nothingWaits(before);
    assert.deepEqual(crew(), []);
  });
}

for (const [view, start, box, submit, cancel] of [
  ["people", '#workspace [data-add="start"]', "#workspace .sheet-person-name", '#workspace [data-add-form] [type="submit"]', '#workspace [data-add="cancel"]'],
  ["overview", '#workspace [data-ov-crew="start"]', "#workspace [data-ov-crew-form] .sheet-person-name",
    '#workspace [data-ov-crew-form] [type="submit"]', '#workspace [data-ov-crew="cancel"]']
]) {
  test(`shared: Cancel in the ${view} crew form gives up a name a refused Add left`, async t => {
    await open(t, "shared");
    openWorkspace("production", view);
    const before = content();
    const release = hold(t);
    click(start);
    type(box, "Wrong Name");
    click(submit);
    click(cancel);
    release();
    await nothingWaits(before);
    assert.deepEqual(crew(), []);
  });
}
