import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { currentBrollRecords } from "../bootstrap/wiring/broll.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { closeWorkspace } from "../bootstrap/wiring/ports/workspace.ts";
import { adoptReplacement, currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { posToDom } from "../features/common/cell-dom.ts";
import { closeBrollPage, openBrollPanel, runBrollRefresh } from "../features/broll/panel.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const hook = window.__sharedTest;
const peer = hook.nativePeer;
const NOTE = "Shoot at dawn";
const BOAT = "B-roll: Boat", CAR = "B-roll: Car";
const KEPT = " The text is kept at the top of the b-roll list.";

const entries = () => currentBrollRecords().brollEntries();
const named = name => entries().find(shot => shot.name === name);
const all = selector => [...document.querySelectorAll(selector)];
const one = selector => { const el = document.querySelector(selector); assert.ok(el, selector); return el; };
const press = async selector => { one(selector).click(); await delay(20); };
const unsaved = () => all("#broll-panel .typed-unsaved-text, #workspace .typed-unsaved-text").map(box => box.value);

const table = {
  async open() {
    await press("#btn-production");
    await press('#workspace .sheet-tab[data-view-id="broll"]');
  },
  box: id => document.querySelector(`#workspace .broll-sheet-notes-input[data-id="${id}"]`),
  close: closeWorkspace
};
const places = {
  "the B-roll panel": {
    async open(id) {
      openBrollPanel();
      runBrollRefresh();
      await delay(20);
      await press(`#broll-panel [data-action="broll-expand"][data-id="${id}"]`);
    },
    box: id => document.querySelector(`#broll-panel .broll-notes-input[data-id="${id}"]`),
    close: () => closeBrollPage()
  },
  "the B-roll table": table,
  "the shot's details beside the table": {
    async open(id) {
      await table.open();
      await press(`#workspace tr.srow[data-id="${id}"] td`);
    },
    box: id => document.querySelector(`.broll-insp-notes[data-id="${id}"]`),
    close: closeWorkspace
  }
};
const { "the B-roll panel": panel, "the shot's details beside the table": details } = places;

async function openScript(t, place, words = BOAT) {
  const show = t.mock.method(notices, "show", () => ({ dismiss() {} }));
  t.after(() => { place.close(); if (sharedSession()) assert.deepEqual(hook.leave(), { ok: true }); });
  adoptReplacement(migrateRows({ schema: 2, paragraphsDecided: true, title: "Notes",
    rows: ["r1", "r2"].map(id => ({ id, audioText: "Narration", visualText: "" })) }));
  assert.deepEqual(await hook.enter(), { ok: true });
  assert.equal(peer.type("r1", 0, words, "visualText").kind, "written");
  await delay(20);
  return () => show.mock.calls.map(({ arguments: [text] }) => text).filter(text => text.includes("was removed"));
}

function type(box, text, from = 3, to = 5) {
  box.focus();
  box.value = text;
  box.setSelectionRange(from, to);
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
}

async function writeNote(t, place, words) {
  const told = await openScript(t, place, words), id = named("Boat").id;
  await place.open(id);
  type(place.box(id), NOTE);
  assert.deepEqual(currentDocument().brollShots, []);
  return { id, told };
}

async function refreshed() {
  await delay(40);
  runBrollRefresh();
  await delay(20);
}

const finish = () => assert.equal(peer.closeBroll("r1").kind, "written");

function holdsNote(place, id) {
  const box = place.box(id);
  assert.ok(box, "the note box closed");
  assert.deepEqual([box.value, box.selectionStart, box.selectionEnd, document.activeElement === box], [NOTE, 3, 5, true]);
  return box;
}

const stored = () => currentDocument().brollShots.map(shot => [shot.id, shot.name, shot.notes]);

const finishes = [
  { name: "the co-writer finishes the line", act: finish },
  { name: "the co-writer renames the line and finishes it in one go", now: "Boats", act() {
    peer.hold();
    assert.equal(peer.type("r1", 12, "s", "visualText").kind, "written");
    finish();
    peer.deliver();
  } },
  { name: "the co-writer adds a line above and finishes both", words: BOAT, act() {
    assert.equal(peer.type("r1", 0, CAR + "\n", "visualText").kind, "written");
    finish();
  } },
  { name: "the co-writer finishes two lines with the same name", words: BOAT + "\n" + BOAT, act: finish },
  { name: "the co-writer finishes the line, undoes that and finishes it again", async act() {
    finish();
    await refreshed();
    assert.equal(peer.undoPeer().kind, "written");
    await refreshed();
    finish();
  } }
];

for (const [where, place] of Object.entries(places)) {
  for (const { name, words, now = "Boat", act } of finishes) {
    test(`${where}: a note being written moves to the stored shot when ${name}`, async t => {
      const { id, told } = await writeNote(t, place, words);
      await act();
      await refreshed();
      const shot = named(now);
      assert.ok(shot.rec);
      assert.notEqual(shot.id, id);
      const box = holdsNote(place, shot.id);
      assert.deepEqual([told(), unsaved()], [[], []]);
      box.blur();
      await refreshed();
      assert.deepEqual(currentDocument().brollShots.filter(shot => shot.notes).map(shot => [shot.id, shot.name, shot.notes]), [[shot.id, now, NOTE]]);
      assert.equal(place.box(shot.id).value, NOTE);
      assert.deepEqual([told(), unsaved()], [[], []]);
    });
  }

  test(`${where}: a note left before the list is redrawn stays in its box and is stored once`, async t => {
    const { id, told } = await writeNote(t, place);
    const box = place.box(id);
    finish();
    box.dispatchEvent(new window.Event("change", { bubbles: true }));
    box.blur();
    await refreshed();
    const again = place.box(named("Boat").id);
    assert.equal(again.value, NOTE);
    again.focus();
    again.dispatchEvent(new window.Event("change", { bubbles: true }));
    again.blur();
    await refreshed();
    assert.deepEqual(stored(), [[named("Boat").id, "Boat", NOTE]]);
    assert.deepEqual([told(), unsaved()], [[], []]);
  });

  test(`${where}: two copies finish the line at the same moment and the note is there once`, async t => {
    const { id, told } = await writeNote(t, place);
    peer.hold();
    finish();
    assert.equal(nativeEditorRecords().registry.setShots([id], { status: "shot" }).held, false);
    await refreshed();
    holdsNote(place, named("Boat").id);
    peer.deliver();
    await refreshed();
    assert.equal(entries().length, 1);
    const box = holdsNote(place, entries()[0].id);
    box.blur();
    await refreshed();
    assert.deepEqual(stored().filter(([shot]) => shot === entries()[0].id), [[entries()[0].id, "Boat", NOTE]]);
    assert.equal(currentDocument().brollShots.filter(shot => shot.notes).length, 1);
    assert.deepEqual([told(), unsaved()], [[], []]);
  });

  test(`${where}: a note is kept and not moved when its line is removed and another is finished`, async t => {
    const { told } = await writeNote(t, place, BOAT + "\n" + CAR);
    peer.hold();
    assert.equal(peer.delete("r1", 0, 13, "visualText").kind, "written");
    finish();
    peer.deliver();
    await refreshed();
    assert.deepEqual(entries().map(shot => [shot.name, shot.notes]), [["Car", ""]]);
    assert.deepEqual([told(), unsaved()], [["The shot was removed, so its note was not saved." + KEPT], [NOTE]]);
    assert.notEqual(place.box(named("Car").id)?.value, NOTE);
  });

  test(`${where}: a note is kept and not moved when two lines become one and that one is finished`, async t => {
    const { told } = await writeNote(t, place, BOAT + "\n" + CAR);
    peer.hold();
    assert.equal(peer.delete("r1", 7, 20, "visualText").kind, "written");
    finish();
    peer.deliver();
    await refreshed();
    assert.deepEqual(entries().map(shot => [shot.name, shot.notes]), [["Car", ""]]);
    assert.deepEqual([told().length, unsaved()], [1, [NOTE]]);
    assert.notEqual(place.box(named("Car").id)?.value, NOTE);
  });

  test(`${where}: a note for a removed shot stays in the list until it is dismissed`, async t => {
    const { told } = await writeNote(t, place);
    assert.equal(peer.delete("r1", 0, 12, "visualText").kind, "written");
    await refreshed();
    assert.deepEqual([told(), unsaved()], [["The shot was removed, so its note was not saved." + KEPT], [NOTE]]);
    assert.equal(peer.type("r1", 0, CAR, "visualText").kind, "written");
    await refreshed();
    assert.deepEqual([told().length, unsaved()], [1, [NOTE]]);
    await press('#broll-panel .typed-unsaved-dismiss, #workspace .typed-unsaved-dismiss');
    await refreshed();
    assert.deepEqual(unsaved(), []);
    assert.deepEqual(entries().map(shot => shot.notes), [""]);
  });
}

const panelBoxes = [
  { name: "a new name", open: ["broll-menu", "broll-rename"], box: "broll-rename-input", saved: shot => [shot.name] },
  { name: "a prop", box: "broll-prop-input", saved: shot => shot.props.map(prop => prop.name) },
  { name: "a new person", open: ["broll-person-new"], box: "broll-person-input", saved: () => currentDocument().people.map(person => person.name) },
  { name: "a location", open: ["broll-loc-edit"], box: "broll-loc-input", saved: shot => [shot.location] },
  { name: "the line it cuts against", open: ["broll-ref-edit"], box: "broll-ref-input", leaves: true, saved: shot => [shot.audioRef] }
];
for (const { name, open = [], box, leaves, saved } of panelBoxes) {
  test(`the B-roll panel: ${name} being typed moves to the stored shot`, async t => {
    const told = await openScript(t, panel), id = named("Boat").id;
    await panel.open(id);
    for (const action of open) await press(`#broll-panel [data-action="${action}"][data-id="${id}"]`);
    type(one(`#broll-panel .${box}[data-id="${id}"]`), "Harbour");
    finish();
    await refreshed();
    const shot = named("Boat"), input = one(`#broll-panel .${box}[data-id="${shot.id}"]`);
    assert.notEqual(shot.id, id);
    assert.deepEqual([input.value, input.selectionStart, input.selectionEnd, document.activeElement === input], ["Harbour", 3, 5, true]);
    if (leaves) input.blur();
    else input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await refreshed();
    assert.deepEqual(saved(entries().find(entry => entry.id === shot.id)), ["Harbour"]);
    assert.deepEqual([told(), unsaved()], [[], []]);
  });
}

test("the B-roll panel: the open menu moves to the stored shot", async t => {
  await openScript(t, panel);
  const id = named("Boat").id;
  await panel.open(id);
  await press(`#broll-panel [data-action="broll-menu"][data-id="${id}"]`);
  finish();
  await refreshed();
  assert.ok(one(`#broll-panel .broll-more-menu [data-id="${named("Boat").id}"]`));
});

test("the B-roll panel: the selected shots stay selected when the co-writer finishes their lines", async t => {
  await openScript(t, panel, BOAT + "\n" + CAR);
  const id = named("Boat").id;
  openBrollPanel();
  await delay(20);
  one(`#broll-panel [data-action="broll-expand"][data-id="${id}"]`).dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
  await delay(20);
  const selected = () => all('#broll-panel [aria-selected="true"]').map(card => card.getAttribute("data-id"));
  assert.deepEqual(selected(), [id]);
  finish();
  await refreshed();
  assert.notEqual(named("Boat").id, id);
  assert.deepEqual(selected(), [named("Boat").id]);
});

for (const [name, open, box] of [["a new name", '[data-act="rename"]', "broll-insp-rename-input"], ["a prop", null, "broll-insp-prop-input"]]) {
  test(`the shot's details: ${name} being typed moves to the stored shot`, async t => {
    const told = await openScript(t, details), id = named("Boat").id;
    await details.open(id);
    if (open) await press(`.broll-insp ${open}`);
    type(one(`.${box}[data-id="${id}"]`), "Harbour");
    finish();
    await refreshed();
    const shot = named("Boat"), input = one(`.${box}[data-id="${shot.id}"]`);
    assert.notEqual(shot.id, id);
    assert.deepEqual([input.value, input.selectionStart, input.selectionEnd, document.activeElement === input], ["Harbour", 3, 5, true]);
    input.form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await refreshed();
    const after = entries().find(entry => entry.id === shot.id);
    if (open) assert.equal(after.name, "Harbour"); else assert.deepEqual(after.props.map(prop => prop.name), ["Harbour"]);
    assert.deepEqual([told(), unsaved()], [[], []]);
  });

  test(`the shot's details: ${name} being typed is kept when the shot is removed`, async t => {
    const told = await openScript(t, details), id = named("Boat").id;
    await details.open(id);
    if (open) await press(`.broll-insp ${open}`);
    type(one(`.${box}[data-id="${id}"]`), "Harbour");
    assert.equal(peer.delete("r1", 0, 12, "visualText").kind, "written");
    await refreshed();
    const what = open ? "new name" : "prop";
    assert.deepEqual([told(), unsaved()], [["The shot was removed, so its " + what + " was not saved." + KEPT], ["Harbour"]]);
  });
}

for (const [name, box, value] of [
  ["note", ".broll-insp-notes", NOTE], ["new name", ".broll-insp-rename-input", "Harbour"], ["prop", ".broll-insp-prop-input", "Harbour"],
  ["location", ".broll-insp-location", "Dock"], ["owner", ".broll-insp-owner", ""]
]) {
  test(`the shot's details: taking the pane away with its ${name} box in use draws the workspace once`, async t => {
    const told = await openScript(t, details), id = named("Boat").id;
    await details.open(id);
    if (name === "new name") await press('.broll-insp [data-act="rename"]');
    const field = one(box), pane = one("#workspace .sheet-insp"), picks = field.tagName === "SELECT";
    if (picks) { field.focus(); field.add(new window.Option("Dock", "Dock")); field.value = value; }
    else type(field, value);
    const list = one("#workspace .broll-sheet").parentElement, draws = [];
    let removing = 0, nested = 0;
    pane.remove = () => {
      if (removing++) nested++;
      const drawn = list.firstElementChild;
      field.dispatchEvent(new window.Event("change", { bubbles: true }));
      field.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
      draws.push(list.firstElementChild === drawn);
      window.Element.prototype.remove.call(pane);
      removing--;
    };
    t.after(() => { delete pane.remove; });
    assert.equal(peer.delete("r1", 0, 12, "visualText").kind, "written");
    await refreshed();
    assert.equal(pane.isConnected, false);
    assert.deepEqual([nested, draws], [0, [true]]);
    assert.deepEqual([told().length, unsaved()], picks ? [0, []] : [1, [value]]);
  });
}

test("the B-roll table: the selected shots stay selected when the co-writer finishes their lines", async t => {
  await openScript(t, table, BOAT + "\n" + CAR);
  const id = named("Boat").id;
  await table.open();
  all("#workspace button").find(button => button.textContent === "Select").click();
  await delay(20);
  await press(`#workspace .broll-sheet-select[data-id="${id}"]`);
  finish();
  await refreshed();
  assert.notEqual(named("Boat").id, id);
  assert.deepEqual(entries().map(shot => one(`#workspace .broll-sheet-select[data-id="${shot.id}"]`).checked), [true, false]);
  await press("#workspace .broll-sheet-bulk-filmed");
  assert.deepEqual(entries().map(shot => shot.status === "shot"), [true, false]);
});

test("the B-roll panel: finishing your own line keeps the card open and the note box takes the words", async t => {
  await openScript(t, panel, "Wide");
  const cell = () => one('#rows .cell-editable[data-id="r2"][data-field="visualText"]');
  cell().focus();
  const point = posToDom(cell(), 0);
  document.getSelection().setBaseAndExtent(point.node, point.offset, point.node, point.offset);
  for (const data of BOAT) {
    const event = new window.InputEvent("beforeinput", { inputType: "insertText", data, bubbles: true, cancelable: true });
    Object.defineProperty(event, "getTargetRanges", { value: () => [document.getSelection().getRangeAt(0).cloneRange()] });
    document.activeElement.dispatchEvent(event);
  }
  settleBeforeCapture();
  const id = named("Boat").id;
  await panel.open(id);
  const box = panel.box(id);
  assert.ok(box);
  type(box, NOTE);
  await refreshed();
  const shot = named("Boat");
  assert.ok(shot.rec);
  holdsNote(panel, shot.id).blur();
  await refreshed();
  assert.deepEqual(stored(), [[shot.id, "Boat", NOTE]]);
});

test("the shot's details: marking the shot filmed finishes your line and keeps the note being written", async t => {
  const { told } = await writeNote(t, details);
  one('.broll-insp [data-act="status"][data-status="shot"]').click();
  await refreshed();
  const shot = named("Boat");
  assert.equal(shot.status, "shot");
  holdsNote(details, shot.id).blur();
  await refreshed();
  assert.deepEqual(stored(), [[shot.id, "Boat", NOTE]]);
  assert.deepEqual([told(), unsaved()], [[], []]);
});
