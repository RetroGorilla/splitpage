import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { adoptReplacement, currentDocument, liveSession, sharedSession } = await import("../bootstrap/wiring/session-owner.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { deleteBeatCommand } = await import("../application/commands/rows.ts");
const { setCellSelection } = await import("../features/common/cell-selection.ts");
const { showTagFieldOpen } = await import("../features/tags/plain-tags.ts");
const { placeOccurrenceButton } = await import("../features/tags/occurrence-dom.ts");
const { showToolbarTagPicker } = await import("../features/tags/toolbar-picker.ts");

const IDS = ["a", "b", "c"];
const FIELDS = ["audioText", "visualText"];
const SCRIPT = ["bold", "italic", "underline", "strikeThrough", "highlight", "link", "comment", "tag"];
const COMMANDS = { audioText: [...SCRIPT, "direction"], visualText: SCRIPT };
const rows = () => IDS.map(id => ({ id, audioText: "Hello there " + id, visualText: "Wide shot " + id, status: "todo" }));
const cell = (id, field) => document.querySelector(`#rows .cell-editable[data-id="${id}"][data-field="${field}"]`);
const bar = (id, field) => cell(id, field).closest(".field-wrap").querySelector(":scope > .mini-toolbar");
const filled = () => [...document.querySelectorAll("#rows .mini-toolbar")].filter(toolbar => toolbar.childElementCount);
const commands = toolbar => [...toolbar.querySelectorAll("button[data-cmd]")].map(button => button.getAttribute("data-cmd"));
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const text = (id, field) => currentDocument().rows.find(row => row.id === id)[field];

const MODES = {
  solo: async () => {
    const file = new File([JSON.stringify({ schema: 2, title: "Toolbars", rows: rows() })], "toolbars.splitpage");
    await openDocument({ kind: "file", file, handle: null, options: { skipSnapshot: true } });
  },
  shared: async t => {
    adoptReplacement(migrateRows({ schema: 2, title: "Other beats", rows: [{ id: "other", audioText: "", visualText: "" }] }));
    adoptReplacement(migrateRows({ schema: 2, paragraphsDecided: true, title: "Shared toolbars", rows: rows() }));
    assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
    t.after(() => { if (sharedSession()) window.__sharedTest.leave(); });
  }
};

for (const [mode, open] of Object.entries(MODES)) {
  test(mode + ": a drawn script holds no formatting buttons, and visiting every field twice keeps one field's", async t => {
    await open(t);
    const shells = [...document.querySelectorAll("#rows .mini-toolbar")];
    assert.equal(shells.length, IDS.length * FIELDS.length);
    assert.ok(shells.every(shell => shell.getAttribute("role") === "toolbar" && shell.getAttribute("aria-label") === "Text formatting"));
    assert.equal(filled().length, 0);
    for (let visit = 0; visit < 2; visit++) {
      for (const id of IDS) for (const field of FIELDS) {
        cell(id, field).focus();
        assert.deepEqual(commands(bar(id, field)), COMMANDS[field], "the buttons are there as soon as the field has focus");
        assert.deepEqual(filled(), [bar(id, field)]);
      }
    }
  });

  test(mode + ": the first press of a field's toolbar formats its selection and lights the button", async t => {
    await open(t);
    for (const field of FIELDS) {
      cell("b", field).focus();
      setCellSelection(cell("b", field), 0, 4);
      bar("b", field).querySelector('[data-cmd="bold"]').click();
      await settle();
      assert.match(text("b", field), /^<strong>(Hell|Wide)<\/strong>/);
      assert.ok(document.activeElement === cell("b", field));
      document.dispatchEvent(new window.Event("selectionchange"));
      assert.equal(bar("b", field).querySelector('[data-cmd="bold"]').classList.contains("is-active"), true);
    }
  });

  test(mode + ": the buttons stay while focus is on them or outside the script, and leave with their beat", async t => {
    await open(t);
    cell("b", "audioText").focus();
    const bold = bar("b", "audioText").querySelector('[data-cmd="bold"]');
    bold.focus();
    assert.ok(document.activeElement === bold);
    cell("b", "audioText").focus();
    assert.ok(bar("b", "audioText").querySelector('[data-cmd="bold"]') === bold, "coming back does not rebuild them");
    document.activeElement.blur();
    assert.equal(filled().length, 1);
    assert.equal(liveSession().run(deleteBeatCommand("b")).kind, "applied");
    await settle();
    assert.ok(filled().every(toolbar => toolbar.contains(document.activeElement) || toolbar.parentElement.contains(document.activeElement)));
    cell("c", "audioText").focus();
    assert.deepEqual(filled(), [bar("c", "audioText")]);
  });

  test(mode + ": an open tag field keeps its toolbar when the focus moves on, and closing it lets the buttons go", async t => {
    await open(t);
    showTagFieldOpen(cell("a", "visualText"), null, true);
    assert.deepEqual(commands(bar("a", "visualText")), SCRIPT, "opening fills a toolbar whose field never had focus");
    assert.equal(bar("a", "visualText").querySelector(".tb-tag").getAttribute("aria-expanded"), "true");
    cell("b", "audioText").focus();
    assert.deepEqual(filled(), [bar("a", "visualText"), bar("b", "audioText")]);
    showTagFieldOpen(cell("a", "visualText"), null, false);
    cell("c", "audioText").focus();
    assert.deepEqual(filled(), [bar("c", "audioText")]);
  });

  test(mode + ": the category picker opens on a field without focus and goes with the other buttons", async t => {
    await open(t);
    const close = showToolbarTagPicker(cell("a", "visualText"), () => {}, () => {});
    assert.ok(close, "the picker opens");
    assert.equal(bar("a", "visualText").querySelectorAll(".tag-toolbar-picker").length, 1);
    assert.ok(bar("a", "visualText").contains(document.activeElement));
    close();
    cell("b", "audioText").focus();
    assert.equal(document.querySelectorAll("#rows .tag-toolbar-picker").length, 0);
    assert.deepEqual(filled(), [bar("b", "audioText")]);
  });

  test(mode + ": the Edit tag button lies under an open Tag list, and comes back when the list closes or its cell is painted again", async t => {
    await open(t);
    const button = document.getElementById("tag-edit-action");
    const under = () => button.hasAttribute("data-tags-over");
    const close = showToolbarTagPicker(cell("a", "visualText"), () => {}, () => {});
    assert.equal(under(), true);
    close();
    assert.equal(under(), false);
    showTagFieldOpen(cell("a", "visualText"), null, true);
    assert.equal(under(), true);
    showTagFieldOpen(cell("a", "visualText"), null, false);
    assert.equal(under(), false);
    const tag = document.createElement("span");
    showTagFieldOpen(cell("a", "visualText"), null, true);
    bar("a", "visualText").remove();
    placeOccurrenceButton(button, tag, false);
    button.hidden = true;
    assert.equal(under(), false);
  });
}
