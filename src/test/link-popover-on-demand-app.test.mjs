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
const { setCellSelection, cellSelection } = await import("../features/common/cell-selection.ts");

const IDS = ["a", "b", "c"];
const FIELDS = ["audioText", "visualText"];
const rows = () => IDS.map(id => ({ id, audioText: "Hello there " + id, visualText: "Wide shot " + id, status: "todo" }));
const cell = (id, field) => document.querySelector(`#rows .cell-editable[data-id="${id}"][data-field="${field}"]`);
const wrap = (id, field) => cell(id, field).closest(".field-wrap");
const controls = () => document.querySelectorAll("#rows .link-popover > *").length;
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const text = (id, field) => currentDocument().rows.find(row => row.id === id)[field];

function openLink(id, field) {
  cell(id, field).focus();
  setCellSelection(cell(id, field), 0, 5);
  wrap(id, field).querySelector('[data-cmd="link"]').click();
  const input = wrap(id, field).querySelector(".link-popover input");
  assert.ok(document.activeElement === input, "the address box has focus on the first press");
  return input;
}

function press(target, key) {
  target.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

const MODES = {
  solo: async () => {
    const file = new File([JSON.stringify({ schema: 2, title: "Links", rows: rows() })], "links.splitpage");
    await openDocument({ kind: "file", file, handle: null, options: { skipSnapshot: true } });
  },
  shared: async t => {
    adoptReplacement(migrateRows({ schema: 2, paragraphsDecided: true, title: "Shared links", rows: rows() }));
    assert.deepEqual(await window.__sharedTest.enter(), { ok: true });
    t.after(() => { if (sharedSession()) window.__sharedTest.leave(); });
  }
};

for (const [mode, open] of Object.entries(MODES)) {
  test(mode + ": a drawn script holds no link controls, and visiting every field twice leaves none", async t => {
    await open(t);
    assert.equal(document.querySelectorAll("#rows .link-popover[hidden]").length, IDS.length * FIELDS.length);
    assert.equal(controls(), 0);
    for (let visit = 0; visit < 2; visit++) {
      for (const id of IDS) for (const field of FIELDS) {
        const input = openLink(id, field);
        assert.equal(input.value, "");
        assert.equal(controls(), 3);
        input.value = "left.example";
        press(input, "Escape");
        await settle();
        cell(id, field).focus();
        assert.equal(wrap(id, field).querySelector(".link-popover").hidden, true);
        assert.equal(controls(), 0);
      }
    }
    assert.ok(IDS.every(id => FIELDS.every(field => !text(id, field).includes("<a "))));
  });

  for (const field of FIELDS) {
    test(mode + ": an address adds a link to the " + field + " selection on first use and puts the caret after it", async t => {
      await open(t);
      const input = openLink("b", field);
      input.value = "example.com";
      press(input, "Enter");
      await settle();
      assert.match(text("b", field), /^<a href="https:\/\/example\.com"[^>]*>(Hello|Wide )<\/a>/);
      assert.ok(document.activeElement === cell("b", field));
      assert.deepEqual(cellSelection(cell("b", field)), { from: 5, to: 5 });
      assert.equal(controls(), 0);
    });
  }

  test(mode + ": deleting the beat with an open link popover takes the controls with it", async t => {
    await open(t);
    openLink("b", "audioText");
    assert.equal(liveSession().run(deleteBeatCommand("b")).kind, "applied");
    await settle();
    assert.equal(controls(), 0);
    const input = openLink("c", "audioText");
    assert.equal(controls(), 3);
    press(input, "Escape");
    await settle();
    cell("c", "audioText").focus();
    assert.equal(controls(), 0);
  });
}
