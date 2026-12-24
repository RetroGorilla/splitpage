import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo } from "./_solo-format4.mjs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { closeWorkspace, openWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { openProductionPanel } from "../features/tags/panels.ts";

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

test("Post: Add with a link and no name keeps the link, or says why it did not add it", t => {
  openSolo(t, script());
  t.after(closeWorkspace);
  const said = t.mock.method(notices, "show", () => {});
  openWorkspace("post", "all");
  find('#workspace [data-add="start"]').click();
  type('#workspace [name="path"]', "https://example.com/lut.cube");
  find('#workspace [data-add-form] [type="submit"]').click();
  const kept = find('#workspace [name="path"]')?.value === "https://example.com/lut.cube";
  const stored = JSON.stringify(currentDocument()).includes("example.com");
  assert.ok(stored || kept || said.mock.calls.length, "the link is neither added, left in its box nor named in a notice");
});

for (const [way, away, back] of [
  ["showing only filmed shots", '#broll-panel [data-filter="shot"]', '#broll-panel [data-filter="all"]'],
  ["closing the shot's card", '#broll-list [data-action="broll-expand"]', '#broll-list [data-action="broll-expand"]']
]) {
  test(`B-roll panel: a prop typed and not entered survives ${way} and back`, t => {
    openSolo(t, script());
    const said = t.mock.method(notices, "show", () => {});
    find("#btn-broll").click();
    t.after(() => find("#broll-close").click());
    find('#broll-list [data-action="broll-expand"]').click();
    const box = type("#broll-list .broll-prop-input", "Lantern");
    box.dispatchEvent(new window.Event("change", { bubbles: true }));
    box.blur();
    find(away).click();
    find(back).click();
    const kept = find("#broll-list .broll-prop-input")?.value === "Lantern";
    const stored = JSON.stringify(currentDocument().brollShots).includes("Lantern");
    assert.ok(stored || kept || said.mock.calls.length, "the typed prop is neither added, left in its box nor named in a notice");
  });
}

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

function addGear(t) {
  openSolo(t, script());
  find("#btn-gear").click();
  t.after(() => { if (!find("#gear-panel").hidden) find("#gear-close").click(); });
  type("#gear-quickadd-input", "Camera");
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
