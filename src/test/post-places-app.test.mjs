import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp, need } from "./_app-boot.mjs";
import { sharedAppPorts } from "./_shared-app-ports.mjs";
import { openSolo } from "./_solo-format4.mjs";
import { fromHtml } from "../bootstrap/richtext.ts";
import { tagPlaceName } from "../core/document/tags.ts";
import { currentDocument, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { enterSharedSession, leaveRunningSharedSession, nativeEditorRecords } from "../bootstrap/wiring/shared-session.ts";
import { createNativeEditorRecords } from "../bootstrap/wiring/native-shared-records.ts";
import { openNativeEditor } from "../bootstrap/wiring/native-shared-session.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { sharedUndoRoute } from "../bootstrap/wiring/undo.ts";
import { closeWorkspace, openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
import { registryKey, tagRepeatName } from "../core/document/tags.ts";
import { openFormat4LiveSession } from "../adapters/collab/format4/live-session.ts";
import { applyNativePeerUpdate } from "../adapters/collab/native/peer-update.ts";
import { addTagItem, bulkDeleteSelected, openProductionPanel, removeTagLabel, toggleCardSelection } from "../features/tags/panels.ts";
import { BEATS_MIME, buildBeatPayload } from "../features/clipboard/beat-clip.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";

await bootApp(undefined, { onboarded: true });
after(closeApp);

const label = (name, words, cat = "vfx") => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}">${words}</span>`;
const source = (cat = "vfx") => ({
  schema: 2, title: "Places", paragraphsDecided: true,
  rows: ["r1", "r2", "r3"].map(id => ({ id, audioText: "Line " + id, visualText: "a " + label("rapi", "rapid zoom", cat) + " here" })),
  productionTags: [{ id: "t_rapi", cat, name: "rapi", notes: "Keep it fast" }, { id: "t_lut", cat, name: "LUT grade" }]
});

async function share(t) {
  const { ports, errors } = sharedAppPorts();
  let native;
  assert.deepEqual(await enterSharedSession(ports, (doc, failed) => {
    const opened = openNativeEditor(ports, doc, failed);
    native = opened.native;
    return opened.backend;
  }), { ok: true });
  t.after(() => {
    closeWorkspace();
    if (sharedSession()) assert.deepEqual(leaveRunningSharedSession(), { ok: true });
    assert.deepEqual(errors, []);
  });
  return native;
}

const rows = () => [...document.querySelectorAll("#workspace tr.srow")];
const column = id => rows().map(row => row.querySelector(`[data-col="${id}"]`).textContent);
async function shows(id, expected) {
  const until = Date.now() + 2000;
  while (column(id).join("|") !== expected.join("|") && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(column(id), expected);
}

const click = (row, selector) => rows()[row].querySelector(selector).click();
const undo = () => assert.equal(sharedUndoRoute().actions.undo().ok, true);

function typeInto(selector, value) {
  const box = need(selector);
  box.focus();
  for (let end = box.value.length + 1; end <= value.length; end++) {
    const live = need(selector);
    assert.equal(document.activeElement, live, "the box keeps focus");
    live.value = value.slice(0, end);
    live.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText" }));
  }
}

const visualCell = id => need(`#rows .cell-editable[data-id="${id}"][data-field="visualText"]`);

function selectWords(id, from, to = from) {
  const cell = visualCell(id);
  cell.focus();
  setCellSelection(cell, from, to);
  return cell;
}

function transfer(node, type, data) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    types: [...data.keys()], items: [], files: [], getData: kind => data.get(kind) ?? "", setData: (kind, value) => { data.set(kind, value); }
  } });
  node.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true, type);
  return data;
}

async function markFirst() {
  click(0, "[data-status-key]");
  await shows("status", ["Sourcing", "Needed", "Needed", "Needed"]);
  closeWorkspace();
}

for (const [mode, cat] of [["solo", "vfx"], ["shared", "vfx"], ["solo", "sound"], ["shared", "sound"]]) {
  const start = async t => {
    openSolo(t, source(cat));
    t.after(closeWorkspace);
    if (mode === "shared") await share(t);
    openWorkspace("post", cat);
  };

  test(`${mode} ${cat}: one effect in three beats is marked done three times, and one Undo takes back one mark`, { timeout: 20000 }, async t => {
    await start(t);
    await shows("element", ["rapid zoom", "rapid zoom", "rapid zoom", "LUT grade"]);
    await shows("beats", ["A.1", "A.2", "A.3", "Not in script"]);
    const keys = rows().map(row => row.dataset.key);
    click(1, "[data-status-key]");
    await shows("status", ["Needed", "Sourcing", "Needed", "Needed"]);
    click(0, "[data-status-key]");
    click(2, "[data-status-key]");
    await shows("status", ["Sourcing", "Sourcing", "Sourcing", "Needed"]);
    assert.deepEqual(rows().map(row => row.dataset.key), keys, "rows keep their identity");
    await shows("notes", ["Keep it fast", "Keep it fast", "Keep it fast", ""]);
    undo();
    await shows("status", ["Sourcing", "Sourcing", "Needed", "Needed"]);
  });

  test(`${mode} ${cat}: notes typed for one beat stay with it, letter by letter, and the other beats keep theirs`, { timeout: 20000 }, async t => {
    await start(t);
    click(1, '[data-col="element"]');
    const box = '#workspace .tag-insp [data-field="notes"]', inspector = document.querySelector("#workspace .tag-insp");
    typeInto(box, "Keep it fast, then hold");
    assert.equal(need(box).value, "Keep it fast, then hold");
    assert.equal(document.querySelector("#workspace .tag-insp"), inspector, "the inspector stays open");
    need(box).blur();
    await shows("notes", ["Keep it fast", "Keep it fast, then hold", "Keep it fast", ""]);
    assert.equal(currentDocument().productionTags.length, 3);
  });

  test(`${mode} ${cat}: marking two beats at once is one Undo, and marking every beat keeps the one item`, { timeout: 20000 }, async t => {
    await start(t);
    const select = [...document.querySelectorAll("#workspace .sheet-bar button")].find(button => button.textContent === "Select");
    select.click();
    click(0, "[data-select-key]");
    click(2, "[data-select-key]");
    need('#workspace [data-bulk="have"]').click();
    await shows("status", ["Have it", "Needed", "Have it", "Needed"]);
    undo();
    await shows("status", ["Needed", "Needed", "Needed", "Needed"]);
    assert.equal(currentDocument().productionTags.length, 2);
    click(1, "[data-select-key]");
    need('#workspace [data-bulk="have"]').click();
    await shows("status", ["Have it", "Have it", "Have it", "Needed"]);
    await shows("notes", ["Keep it fast", "Keep it fast", "Keep it fast", ""]);
    assert.equal(currentDocument().productionTags.length, 2);
    undo();
    await shows("status", ["Needed", "Needed", "Needed", "Needed"]);
  });

  test(`${mode} ${cat}: removing the label from one beat leaves the words and the other beats`, { timeout: 20000 }, async t => {
    await start(t);
    click(0, '[data-col="element"]');
    need('#workspace [data-act="remove"]').click();
    need('#workspace [data-act="remove"]').click();
    await shows("beats", ["A.2", "A.3", "Not in script"]);
    assert.equal(currentDocument().rows[0].visualText, "a rapid zoom here");
  });

  test(`${mode} ${cat}: a beat with its own details opens from the side panel and shows no stored key anywhere`, { timeout: 20000 }, async t => {
    await start(t);
    click(1, "[data-status-key]");
    await shows("status", ["Needed", "Sourcing", "Needed", "Needed"]);
    const item = currentDocument().productionTags.find(tag => tag.name.includes(" ~"));
    assert.ok(item, "the second beat has its own item");
    openWorkspaceInspector(registryKey(cat, item.name));
    assert.match(need("#workspace .tag-insp").textContent, /A\.2/);
    closeWorkspace();
    openProductionPanel();
    need('#production-panel [data-group="cat"]').click();
    const listed = [...document.querySelectorAll("#production-list .tag-entity-name")].map(name => name.textContent);
    assert.deepEqual(listed.filter(name => name === "rapid zoom").length, 2, "two items, both named by their words");
    const key = item.name.split(" ~")[1];
    for (const group of ["cat", "scene", "person", "shoot", "prep"]) {
      need(`#production-panel [data-group="${group}"]`).click();
      const spoken = [...document.querySelectorAll("*")].flatMap(node => ["title", "aria-label", "placeholder"].map(name => node.getAttribute(name) ?? ""));
      assert.equal((document.body.textContent + spoken.join(" ")).includes(key), false, group);
    }
  });

  test(`${mode} ${cat}: a pasted copy of an effect under way starts as Needed with its notes, and Undo removes it`, { timeout: 20000 }, async t => {
    await start(t);
    await markFirst();
    const before = currentDocument().rows[1].visualText;
    const data = transfer(selectWords("r1", 2, 12), "copy", new Map());
    transfer(selectWords("r2", 17), "paste", data);
    openWorkspace("post", cat);
    await shows("element", ["rapid zoom", "rapid zoom", "rapid zoom", "rapid zoom", "LUT grade"]);
    await shows("beats", ["A.1", "A.2", "A.2", "A.3", "Not in script"]);
    await shows("status", ["Sourcing", "Needed", "Needed", "Needed", "Needed"]);
    await shows("notes", ["Keep it fast", "Keep it fast", "Keep it fast", "Keep it fast", ""]);
    click(2, "[data-status-key]");
    await shows("status", ["Sourcing", "Needed", "Sourcing", "Needed", "Needed"]);
    undo();
    undo();
    await shows("beats", ["A.1", "A.2", "A.3", "Not in script"]);
    await shows("status", ["Sourcing", "Needed", "Needed", "Needed"]);
    assert.equal(currentDocument().rows[1].visualText, before);
  });

  test(`${mode} ${cat}: pasting a tag with a video gives the copy its own status`, async t => {
    await start(t);
    await markFirst();
    const data = transfer(selectWords("r1", 2, 12), "copy", new Map());
    const href = "https://example.org/clip.mp4";
    data.set("text/html", data.get("text/html") + ' <a href="' + href + '">' + href + '</a>');
    data.set("text/plain", data.get("text/plain") + " " + href);
    transfer(selectWords("r2", 17), "paste", data);
    assert.equal(currentDocument().rows[1].imageLinks?.[0]?.href, href);
    openWorkspace("post", cat);
    await shows("status", ["Sourcing", "Needed", "Needed", "Needed", "Needed"]);
    await shows("notes", ["Keep it fast", "Keep it fast", "Keep it fast", "Keep it fast", ""]);
    undo();
    await shows("beats", ["A.1", "A.2", "A.3", "Not in script"]);
    assert.equal(currentDocument().rows[1].imageLinks?.length ?? 0, 0);
  });

  test(`${mode} ${cat}: Writer moves a completed beat once and resets the next copy`, async t => {
    const doc = source(cat);
    doc.productionTags[0].status = "have";
    openSolo(t, doc);
    t.after(closeWorkspace);
    if (mode === "shared") await share(t);
    const control = writerControls();
    control.openWriter();
    t.after(control.closeWriter);
    const root = need("#writer-doc");
    const point = (rowId, offset) => ({ kind: "beat", rowId, offset });
    const place = (anchor, head = anchor) => {
      root.focus();
      control.writerFlowControl().place({ anchor, head });
    };
    place(point("r1", 0), point("r2", 0));
    const data = transfer(root, "cut", new Map());
    assert.deepEqual(currentDocument().rows.map(row => row.id), ["r2", "r3"]);
    for (let i = 0; i < 2; i++) {
      place(point("r3", 0));
      transfer(root, "paste", data);
      assert.equal(currentDocument().rows.length, 3 + i);
    }
    control.closeWriter();
    openWorkspace("post", cat);
    await shows("status", ["Have it", "Have it", "Needed", "Have it", "Needed"]);
  });

  test(`${mode} ${cat}: a copy pasted right against its original is its own Needed row`, { timeout: 20000 }, async t => {
    await start(t);
    await markFirst();
    const data = transfer(selectWords("r1", 2, 12), "copy", new Map());
    transfer(selectWords("r1", 12), "paste", data);
    openWorkspace("post", cat);
    await shows("element", ["rapid zoom", "rapid zoom", "rapid zoom", "rapid zoom", "LUT grade"]);
    await shows("status", ["Sourcing", "Needed", "Needed", "Needed", "Needed"]);
  });

  test(`${mode} ${cat}: an effect cut from one beat and pasted into another keeps its status`, { timeout: 20000 }, async t => {
    await start(t);
    await markFirst();
    const data = transfer(selectWords("r1", 2, 12), "cut", new Map());
    transfer(selectWords("r2", 17), "paste", data);
    transfer(selectWords("r3", 17), "paste", data);
    openWorkspace("post", cat);
    await shows("beats", ["A.2", "A.2", "A.3", "A.3", "Not in script"]);
    await shows("status", ["Needed", "Sourcing", "Needed", "Needed", "Needed"]);
  });

  test(`${mode} ${cat}: a pasted copy of a beat starts its effect as Needed, and the copied beat keeps its status`, { timeout: 20000 }, async t => {
    await start(t);
    await markFirst();
    const payload = buildBeatPayload(currentDocument(), ["r1"], {});
    transfer(selectWords("r3", 0), "paste", new Map([[BEATS_MIME, payload.json], ["text/html", payload.html], ["text/plain", payload.text]]));
    assert.equal(currentDocument().rows.length, 4);
    const copied = currentDocument().rows.findIndex(row => !["r1", "r2", "r3"].includes(row.id));
    openWorkspace("post", cat);
    await shows("beats", ["A.1", "A.2", "A.3", "A.4", "Not in script"]);
    await shows("status", ["Sourcing", "Needed", "Needed", "Needed", "Needed"]);
    await shows("notes", ["Keep it fast", "Keep it fast", "Keep it fast", "Keep it fast", ""]);
    click(copied, "[data-status-key]");
    await shows("status", ["Sourcing", "Needed", "Needed", "Needed", "Needed"].with(copied, "Sourcing"));
  });

  test(`${mode} ${cat}: new words tagged with an effect already under way start as Needed`, { timeout: 20000 }, async t => {
    await start(t);
    for (const row of [0, 1, 2]) click(row, "[data-status-key]");
    await shows("status", ["Sourcing", "Sourcing", "Sourcing", "Needed"]);
    closeWorkspace();
    selectWords("r2", 13, 17).closest(".field-wrap").querySelector('[data-cmd="tag"]').click();
    const input = need(".tag-field .tag-field-input");
    input.value = "rapi";
    input.setSelectionRange(4, 4);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.match(need(".tag-field .tag-field-row.is-on").textContent, /rapi/);
    input.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }));
    assert.equal(document.querySelector(".tag-field"), null);
    openWorkspace("post", cat);
    await shows("element", ["rapid zoom", "rapid zoom", "here", "rapid zoom", "LUT grade"]);
    await shows("status", ["Sourcing", "Sourcing", "Needed", "Sourcing", "Needed"]);
    await shows("notes", ["Keep it fast", "Keep it fast", "Keep it fast", "Keep it fast", ""]);
  });

  test(`${mode} ${cat}: a repeat nobody has started has its own item from the start, and removing it leaves no row behind`, { timeout: 20000 }, async t => {
    await start(t);
    closeWorkspace();
    const names = () => currentDocument().productionTags.map(tag => tag.name), before = names();
    const data = transfer(selectWords("r1", 2, 12), "copy", new Map());
    transfer(selectWords("r2", 17), "paste", data);
    const made = names().filter(name => !before.includes(name));
    assert.equal(made.length, 1);
    assert.equal(currentDocument().rows[1].visualText.split('data-tag-name="' + made[0] + '"').length, 2);
    openWorkspace("post", cat);
    await shows("beats", ["A.1", "A.2", "A.2", "A.3", "Not in script"]);
    await shows("notes", ["Keep it fast", "Keep it fast", "Keep it fast", "Keep it fast", ""]);
    click(2, '[data-col="element"]');
    need('#workspace [data-act="remove"]').click();
    need('#workspace [data-act="remove"]').click();
    await shows("element", ["rapid zoom", "rapid zoom", "rapid zoom", "LUT grade"]);
    await shows("beats", ["A.1", "A.2", "A.3", "Not in script"]);
    closeWorkspace();
    openProductionPanel();
    need('#production-panel [data-group="cat"]').click();
    assert.deepEqual([...document.querySelectorAll("#production-list .tag-entity-name")].map(name => name.textContent), ["rapid zoom", "LUT grade"]);
    undo();
    openWorkspace("post", cat);
    await shows("beats", ["A.1", "A.2", "A.2", "A.3", "Not in script"]);
  });

  test(`${mode} ${cat}: an item added by hand stays in the list beside repeats of the same name`, { timeout: 20000 }, async t => {
    await start(t);
    closeWorkspace();
    const data = transfer(selectWords("r1", 2, 12), "copy", new Map());
    transfer(selectWords("r2", 17), "paste", data);
    assert.equal(addTagItem(cat, "rapi", "").changed, true);
    openWorkspace("post", cat);
    await shows("beats", ["A.1", "A.2", "A.2", "A.3", "Not in script", "Not in script"]);
  });

  test(`${mode} ${cat}: editing the tagged words in the script changes that row and keeps its status`, { timeout: 20000 }, async t => {
    await start(t);
    click(0, "[data-status-key]");
    await shows("status", ["Sourcing", "Needed", "Needed", "Needed"]);
    const original = currentDocument().rows[0].visualText, name = /data-tag-name="([^"]+)"/.exec(original)[1];
    assert.notEqual(name, "rapi");
    const occurrence = {
      rowId: "r1", field: "visualText", ordinal: 0, original, before: fromHtml("rapid zoom"), edited: fromHtml("rapid-fire zoom")
    };
    assert.equal(nativeEditorRecords().registry.keepTagOccurrence({ cat, name }, occurrence).changed, true);
    await shows("element", ["rapid-fire zoom", "rapid zoom", "rapid zoom", "LUT grade"]);
    await shows("status", ["Sourcing", "Needed", "Needed", "Needed"]);
  });
}

for (const mode of ["solo", "shared"]) {
  test(`${mode}: removing the sound cue label leaves separately tagged words alone`, { timeout: 20000 }, async t => {
    const doc = source("sound"), cue = '<span class="audio-cue">SFX: rapi</span>';
    Object.assign(doc.rows[0], { audioText: cue, visualText: "" });
    openSolo(t, doc);
    t.after(closeWorkspace);
    if (mode === "shared") await share(t);
    openWorkspace("post", "sound");
    await shows("beats", ["A.1", "A.2", "A.3", "Not in script"]);
    click(0, '[data-col="element"]');
    need('#workspace [data-act="remove"]').click();
    need('#workspace [data-act="remove"]').click();
    await shows("beats", ["A.2", "A.3", "Not in script"]);
    assert.deepEqual(currentDocument().rows.map(row => [row.audioText, row.visualText]), [
      ["SFX: rapi", ""], [doc.rows[1].audioText, doc.rows[1].visualText], [doc.rows[2].audioText, doc.rows[2].visualText]
    ]);
    undo();
    assert.equal(currentDocument().rows[0].audioText, cue);
  });

  test(`${mode}: a sound cue line stays one row per item, and marking tagged words of the same name leaves it alone`, { timeout: 20000 }, async t => {
    const doc = source("sound"), cue = '<span class="audio-cue">SFX: rapi</span>';
    for (const row of doc.rows.slice(0, 2)) Object.assign(row, { audioText: cue, visualText: "" });
    openSolo(t, doc);
    t.after(closeWorkspace);
    if (mode === "shared") await share(t);
    openWorkspace("post", "sound");
    await shows("element", ["rapi", "rapid zoom", "LUT grade"]);
    await shows("beats", ["A.1, A.2", "A.3", "Not in script"]);
    click(1, "[data-status-key]");
    await shows("status", ["Needed", "Sourcing", "Needed"]);
    click(0, "[data-status-key]");
    click(0, "[data-status-key]");
    await shows("status", ["Have it", "Sourcing", "Needed"]);
    assert.equal(currentDocument().rows[0].audioText, cue);
    undo();
    undo();
    undo();
    await shows("status", ["Needed", "Needed", "Needed"]);
  });
}

test("solo beat paste imports a shot once and gives a repeated copy its own unshot record", t => {
  const doc = source();
  doc.rows[0].visualText = '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> gulls';
  doc.brollShots = [{ id: "bs1", name: "gulls", origin: "script", notes: "Pier", status: "shot" }];
  openSolo(t, doc);
  const payload = buildBeatPayload(currentDocument(), ["r1"], {});
  openSolo(t, source());
  const paste = () => transfer(selectWords("r3", 0), "paste", new Map([[BEATS_MIME, payload.json], ["text/html", payload.html], ["text/plain", payload.text]]));
  paste();
  paste();
  const shots = currentDocument().brollShots;
  assert.equal(shots.length, 2);
  assert.deepEqual(shots.map(shot => shot.status), ["shot", "unshot"]);
  assert.equal(shots[0].notes, "Pier");
  assert.notEqual(shots[0].id, shots[1].id);
  for (const shot of shots) assert.equal(currentDocument().rows.filter(row => row.visualText.includes('data-broll-id="' + shot.id + '"')).length, 1);
  undo();
  assert.deepEqual(currentDocument().brollShots, [shots[0]]);
});

test("a beat pasted from another script brings its effect's own details beside one of the same name", { timeout: 20000 }, t => {
  const script = (owner, notes, path) => {
    const doc = source();
    doc.people = [{ id: "p_" + notes, name: owner }];
    Object.assign(doc.productionTags[0], { owner: "p_" + notes, notes, path, status: "have" });
    return doc;
  };
  openSolo(t, script("Ann", "theirs", "theirs.mov"));
  const payload = buildBeatPayload(currentDocument(), ["r1"], {});
  openSolo(t, script("Ben", "ours", "ours.mov"));
  transfer(selectWords("r3", 0), "paste", new Map([[BEATS_MIME, payload.json], ["text/html", payload.html], ["text/plain", payload.text]]));
  const doc = currentDocument(), copied = doc.rows.find(row => !["r1", "r2", "r3"].includes(row.id));
  const name = /data-tag-name="([^"]+)"/.exec(copied.visualText)[1], item = doc.productionTags.find(tag => tag.name === name);
  assert.deepEqual([item.status, item.notes, item.path, doc.people.find(person => person.id === item.owner)?.name], ["needed", "theirs", "theirs.mov", "Ann"]);
  assert.deepEqual(doc.productionTags.filter(tag => tag.name === "rapi").map(tag => [tag.notes, tag.status]), [["ours", "have"]]);
});

for (const [order, mine, theirs] of [["higher", 3101, 3102], ["lower", 3102, 3101]]) {
  test(`a co-writer's changes to an effect survive a bulk delete of an equal one, the co-writer's id is ${order}`, async t => {
    const doc = source(), second = tagRepeatName("vfx", "rapi", "second");
    doc.rows[1].visualText = "a " + label(second, "rapid zoom") + " here";
    doc.rows[2].visualText = "none";
    doc.productionTags.push({ id: "t_second", cat: "vfx", name: second, notes: "Keep it fast" });
    openSolo(t, doc);
    t.after(closeWorkspace);
    const app = await share(t);
    const peer = openFormat4LiveSession({ kind: "state", state: app.encodeState() }, { actor: "Ben", sanitize: String });
    t.after(peer.close);
    app.ydoc.clientID = mine;
    peer.ydoc.clientID = theirs;
    openProductionPanel();
    removeTagLabel(registryKey("vfx", second));
    await Promise.resolve();
    const fields = { status: "have", path: "ben.mov", notes: "Ben's note" };
    const place = { cat: "vfx", name: second, rowId: "r2", field: "visualText", ordinal: 0 };
    assert.equal(peer.commands.changeRegistry({ kind: "updatePlaces", places: [place], tags: [], fields }).kind, "written");
    toggleCardSelection(registryKey("vfx", "rapi"));
    bulkDeleteSelected();
    await Promise.resolve();
    assert.equal(currentDocument().productionTags.some(tag => tag.name === "rapi"), false);
    const [ours, bens] = [app.encodeState(), peer.encodeState()];
    assert.equal(applyNativePeerUpdate(app, bens), true);
    assert.equal(applyNativePeerUpdate(peer, ours), true);
    assert.deepEqual(app.document(), peer.document(), "copies agree");
    const { status, path, notes } = app.document().productionTags.find(tag => tag.name === second) ?? {};
    assert.deepEqual({ status, path, notes }, fields);
  });
}

test("a change made from a row that another person has since moved is refused, not given to the effect now there", t => {
  const doc = source();
  doc.rows[0].visualText = label("rapi", "rapid zoom") + " plus " + label("flare", "lens flare");
  openSolo(t, doc);
  const live = structuredClone(currentDocument()), changes = [], refused = [];
  const written = change => { changes.push(change); return { kind: "written" }; };
  const native = { isClosingOrClosed: () => false, document: () => live, commands: { changeRegistry: written, typeTagField: written } };
  const { registry } = createNativeEditorRecords(native, () => ({ admit: () => null, refuse: reason => refused.push(reason) }), "Ann", () => 0, assert.fail);
  const change = () => registry.updatePlaces([{ cat: "vfx", name: "rapi", rowId: "r1", field: "visualText", ordinal: 0 }], [], { path: "rapi.mov" });
  change();
  live.rows[0].visualText = label("flare", "lens flare") + " plus " + label("rapi", "rapid zoom");
  change();
  const own = tagPlaceName("vfx", "rapi", "r1", "rapi");
  live.rows[0].visualText = label(own, "rapid zoom") + " plus " + label("flare", "lens flare");
  change();
  live.rows[0].visualText = label("rapi ~abcdefgh1", "rapid zoom") + " plus " + label("flare", "lens flare");
  live.rows[2].visualText = "";
  change();
  assert.deepEqual(changes.map(({ places }) => places[0].name), ["rapi", own]);
  assert.deepEqual(refused, ["missing", "missing"]);
  const split = source();
  split.rows[0].visualText = label(own, "rapid zoom");
  openSolo(t, split);
  Object.assign(live, structuredClone(currentDocument()));
  const ownChange = () => registry.updatePlaces([{ cat: "vfx", name: own, rowId: "r1", field: "visualText", ordinal: 0 }], [], { path: "rapi.mov" });
  live.rows[0].visualText = label("rapi", "rapid zoom");
  ownChange();
  live.rows.slice(1).find(row => row.visualText.includes('"rapi"')).visualText = "";
  ownChange();
  assert.deepEqual(changes.map(({ places }) => places[0].name), ["rapi", own, "rapi"], "an Undo is followed, a moved repeat is not");
  assert.deepEqual(refused, ["missing", "missing", "missing"]);
});
