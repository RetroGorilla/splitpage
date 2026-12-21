import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { openSolo, splitCell, textOf } from "./_solo-format4.mjs";
import { rowSlots } from "../core/document/gallery.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { pictures } from "../bootstrap/wiring/ports/pictures.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const WEB = '<img src="https://example.com/a.png">';
const LINK_ONLY = /^A picture couldn't be added because only a link was copied/;
const START = { audioText: "Alpha", visualText: "Red" };
const tick = () => new Promise(resolve => setImmediate(resolve));
const until = async (done, what) => { for (let round = 0; round < 80 && !done(); round++) await tick(); assert.ok(done(), what); };

function paste(cell, html, plain) {
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    files: [], types: ["text/html", "text/plain"], getData: type => type === "text/html" ? html : type === "text/plain" ? plain : ""
  } });
  return cell.dispatchEvent(event);
}

function open(t) {
  openSolo(t, { schema: 2, title: "Paste", paragraphsDecided: true, rows: [{ id: "r1", ...START }] });
  return t.mock.method(notices, "show", () => {});
}

function atEnd(field) {
  const cell = splitCell("r1", field);
  cell.focus();
  setCellSelection(cell, START[field].length, START[field].length);
  return cell;
}

for (const field of ["audioText", "visualText"]) {
  test("solo Format 4 pastes the words of HTML with a linked web image into " + field + " and warns about the image", async t => {
    const show = open(t);
    assert.equal(paste(atEnd(field), "<p>Hello " + WEB + " world</p>", "Hello  world"), false);
    await until(() => textOf("r1", field) !== START[field], "the words were pasted");
    assert.equal(textOf("r1", field), START[field] + "Hello  world");
    assert.equal(rowSlots(currentDocument().rows[0]).length, 0);
    assert.deepEqual(show.mock.calls.map(call => call.arguments[1]), ["warn"]);
    assert.match(show.mock.calls[0].arguments[0], LINK_ONLY);
    assert.equal(sharedUndoRoute().actions.undo().ok, true);
    assert.equal(textOf("r1", field), START[field]);
  });

  test("solo Format 4 keeps a stored picture and the words when a web image is pasted beside it into " + field, async t => {
    const show = open(t);
    t.mock.method(pictures, "persist", async () => []);
    t.mock.method(pictures, "isDurable", () => true);
    assert.equal(paste(atEnd(field), "<strong>Desk</strong><img src=\"" + PNG + "\">" + WEB, "Desk"), false);
    await until(() => rowSlots(currentDocument().rows[0]).length === 1, "the stored picture was added");
    assert.equal(textOf("r1", field), START[field] + "<strong>Desk</strong>");
    assert.equal(show.mock.calls.filter(call => LINK_ONLY.test(call.arguments[0])).length, 1);
    assert.equal(sharedUndoRoute().actions.undo().ok, true);
    assert.equal(textOf("r1", field), START[field]);
    assert.equal(rowSlots(currentDocument().rows[0]).length, 0);
  });
}
