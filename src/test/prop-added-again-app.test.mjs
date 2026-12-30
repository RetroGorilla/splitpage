import assert from "node:assert/strict";
import test from "node:test";
import { click, ENGINES, find, hook, label, need, nextTurn, open, pressEnter, production, put, script, settle, shotOf, type } from "./_open-boxes.mjs";
import { openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
import { currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { replay } from "./_m4-solo.mjs";

const source = () => {
  const made = script("Props again");
  made.rows[0].visualText = "A " + label("vfx", "Logo");
  made.productionTags = made.productionTags.filter(tag => tag.id !== "t_mug");
  made.productionTags.push({ id: "t_cup", cat: "prop", name: "Cup", owner: "", notes: "", status: "needed" });
  return made;
};
const props = () => (shotOf(currentDocument()).props ?? []).map(prop => prop.name);
const propNamed = name => currentDocument().productionTags.find(tag => tag?.cat === "prop" && tag.name === name);

async function addToShot(name, id = "b1") {
  openWorkspace("production", "broll");
  openWorkspaceInspector(id);
  put(need("#workspace .broll-insp-prop-input"));
  type(name);
  pressEnter("#workspace .broll-insp-prop-input");
  await nextTurn();
}

async function deleteItem(name) {
  const key = "prop " + name.toLowerCase();
  production(key);
  for (let i = 0; i < 2 && find(`#production-list .tag-entity[data-key="${key}"]`); i++) click(`#production-list .tag-entity[data-key="${key}"] [data-action="tag-delete"]`);
  await nextTurn();
  assert.equal(propNamed(name), undefined);
}

async function rename(name, to) {
  openWorkspace("production", "items");
  openWorkspaceInspector("prop " + name.toLowerCase());
  click('#workspace .tag-insp [data-act="rename"]');
  const input = '#workspace .tag-insp [data-field="rename"]';
  need(input).select();
  type(to);
  pressEnter(input);
  await nextTurn();
}

function peerReads(expected) {
  if (sharedSession()) assert.deepEqual((shotOf(hook.read().peer).props ?? []).map(prop => prop.name), expected);
}

for (const engine of ENGINES) {
  test("a shot follows a prop that was deleted, added again and renamed, in " + engine.name, async t => {
    await open(t, engine, source());
    await addToShot("Rope");
    await deleteItem("Rope");
    assert.deepEqual(props(), ["Rope"]);
    await addToShot("Rope", "b2");
    await rename("Rope", "Blue rope");
    assert.ok(propNamed("Blue rope"));
    assert.deepEqual(props(), ["Blue rope"]);
    await settle();
    peerReads(["Blue rope"]);
    replay();
    await nextTurn();
    assert.deepEqual(props(), ["Rope"]);
    replay("redo");
    await nextTurn();
    assert.deepEqual(props(), ["Blue rope"]);
    await rename("Blue rope", "Cord");
    assert.deepEqual(props(), ["Cord"]);
  });

  test("a shot follows it into the item it is merged with, in " + engine.name, async t => {
    await open(t, engine, source());
    await addToShot("Rope");
    await deleteItem("Rope");
    await addToShot("Rope", "b2");
    await rename("Rope", "Cup");
    assert.deepEqual(props(), ["Cup"]);
    assert.equal(shotOf(currentDocument()).props[0].id, "t_cup");
  });

  test("a prop renamed and then deleted keeps its last name on the shot, in " + engine.name, async t => {
    await open(t, engine, source());
    await addToShot("Rope");
    await rename("Rope", "Cord");
    await deleteItem("Cord");
    assert.deepEqual(props(), ["Cord"]);
  });
}
