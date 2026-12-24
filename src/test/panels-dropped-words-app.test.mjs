import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo } from "./_solo-format4.mjs";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { closeWorkspace, openWorkspace } from "../bootstrap/wiring/ports/workspace.ts";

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
