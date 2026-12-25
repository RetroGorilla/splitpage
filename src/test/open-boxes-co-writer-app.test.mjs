import { test } from "node:test";
import assert from "node:assert/strict";
import { ENGINES, open, need, put, type, headerSays, hook, pressEnter, elsewhere, settle, click, script, find, until, press, names, redrawn, box, SHARED, nextTurn, eraseTo, content, saveNow, byX, panelX, label, shotOf, tagOf, production, peerSet } from "./_open-boxes.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { mintTagId } from "../core/document/tags.ts";
import { productionFootage } from "../bootstrap/wiring/broll.ts";
import { showFlowStep } from "../bootstrap/wiring/flow.ts";
import { writeOpenBoxes } from "../bootstrap/wiring/ports/open-boxes.ts";
import { notifiedUndo } from "../bootstrap/wiring/ports/editing.ts";
import { clipboard, notices } from "../bootstrap/wiring/ports/effects.ts";
import { tagPanelState } from "../bootstrap/wiring/ports/production.ts";
import { openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
import { unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { adoptReplacement, currentDocument, sharedRecoverySession } from "../bootstrap/wiring/session-owner.ts";
import { closeBrollPage, openBrollPage, openBrollPanel } from "../features/broll/panel.ts";
import { openGearPanel, openProductionPanel, renderProduction } from "../features/tags/panels.ts";

const toSplit = () => { click("#btn-split"); };

const OUT_OF_SIGHT = [
  ["the B-roll side panel shot name", byX], ["the B-roll side panel name of a shot in the script", byX], ["the B-roll side panel new prop", byX],
  ["the tag side panel name", byX], ["the B-roll list name of a shot in the script", panelX("broll")], ["the B-roll list new shot", panelX("broll")],
  ["the B-roll list new prop", panelX("broll")], ["the Production item name", panelX("production")], ["the Production new person", panelX("production")],
  ["the B-roll sheet new shot", toSplit, "#btn-production"], ["the Crew new person", toSplit, "#btn-production"],
  ["the Overview new crew member", toSplit, "#btn-production"], ["the Packing new item", toSplit, "#btn-production"],
  ["the Post new item", toSplit, "#btn-post"], ["the packaging new title", toSplit, "#btn-packaging"]
].map(([name, hide, back]) => ({ ...box(name), hide, back }))
  .concat({ name: "the Gear list", box: "#gear-quickadd-input", show: openGearPanel, hide: panelX("gear") });

for (const engine of ENGINES) for (const c of OUT_OF_SIGHT) {
  test(`words half typed in ${c.name} neither count nor are written while the box is out of sight, in ${engine.name}`, async t => {
    const opened = await open(t, engine);
    await c.show();
    put(need(c.box));
    type("Zed");
    assert.equal(headerSays(), "Unsaved changes");
    const before = content();
    c.hide();
    await nextTurn();
    assert.ok(!find(c.box) || find(c.box).closest("[hidden]"), "out of sight");
    assert.equal(unsavedChanges(), false);
    assert.notEqual(headerSays(), "Unsaved changes");
    const panel = find("#workspace .sheet-insp");
    await saveNow(opened);
    assert.equal(content(), before, "Save wrote nothing");
    assert.equal(find("#workspace .sheet-insp"), panel, "Save opened no side panel");
    if (!c.back) return;
    click(c.back);
    await nextTurn();
    assert.ok(need(c.box).value.endsWith("Zed"), "the words wait for the writer to come back");
    assert.equal(unsavedChanges(), true);
    assert.equal(headerSays(), "Unsaved changes");
  });
}

const FORMS = ["the Packing new item", "the Post new item", "the packaging new title"];

for (const c of OUT_OF_SIGHT.filter(({ name }) => name !== "the tag side panel name")) {
  const form = FORMS.includes(c.name);
  const stored = () => [(c.read ?? (doc => names(doc.productionTags)))(currentDocument())].flat().filter(text => text.includes("Zed")).length;
  test(`words a shared script refused from ${c.name} ${form ? "wait in the form" : "are stored by a later Save"} once the box is out of sight`, async t => {
    const opened = await open(t, SHARED);
    await c.show();
    put(need(c.box));
    const release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    type("Zed");
    await saveNow(opened);
    c.hide();
    await nextTurn();
    assert.equal(content().includes("Zed"), false);
    assert.equal(unsavedChanges(), !form);
    assert.equal(headerSays() === "Unsaved changes", !form);
    release();
    await saveNow(opened);
    assert.equal(stored(), form ? 0 : 1);
    if (c.back) { click(c.back); await nextTurn(); await saveNow(opened); }
    assert.equal(stored(), 1, "stored once, also after coming back");
    assert.equal(unsavedChanges(), false);
  });
}

for (const engine of ENGINES) {
  test(`words that come back on screen by the keyboard are unsaved again, in ${engine.name}`, async t => {
    await open(t, engine);
    const c = box("the Crew new person");
    c.show();
    type("Zed");
    toSplit();
    await nextTurn();
    assert.notEqual(headerSays(), "Unsaved changes");
    openWorkspace("production", "people");
    elsewhere.focus();
    press("Enter");
    await nextTurn();
    assert.equal(headerSays(), "Unsaved changes");
  });
}

for (const [name, close, strip] of [
  ["the B-roll list new prop", () => { click('#broll-panel .broll-row-main[data-id="b1"]'); }, "#broll-list .typed-unsaved-text"],
  ["the Production new person", () => { click('#production-modes [data-group="shoot"]'); }, "#production-list .typed-unsaved-text"]
]) {
  test(`half-typed words from ${name} that a shared script's panel still shows at its top count, and Save writes them`, async t => {
    const opened = await open(t, SHARED), c = box(name);
    c.show();
    put(need(c.box));
    type("Zed");
    close();
    await nextTurn();
    assert.equal(find(c.box), null);
    assert.equal(need(strip).value, "Zed");
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.ok(c.read(currentDocument()).includes("Zed"));
    assert.equal(find(strip), null);
    assert.equal(unsavedChanges(), false);
  });
}

for (const [from, show, key, id, old, to] of [
  ["Gear", openGearPanel, "gear lens", "t_lens", "Lens", openProductionPanel],
  ["Production", () => { production("prop mug"); }, "prop mug", "t_mug", "Mug", openGearPanel]
]) {
  test(`a shared script stores a name half typed in the ${from} panel once, also when another panel has taken its place`, async t => {
    const opened = await open(t, SHARED), name = () => tagOf(currentDocument(), id).name;
    const input = "#" + from.toLowerCase() + "-panel .tag-rename-input";
    show();
    tagPanelState.setTagExpanded(key);
    tagPanelState.setTagRenaming(key);
    renderProduction();
    put(need(input));
    type("es");
    to();
    await nextTurn();
    assert.ok(need(input).closest("[hidden]"));
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.equal(name(), old + "es");
    assert.equal(unsavedChanges(), false);
    assert.notEqual(headerSays(), "Unsaved changes");
    notifiedUndo.undo();
    await nextTurn();
    assert.equal(name(), old);
    await saveNow(opened);
    assert.equal(name(), old, "Save leaves the undone name alone");
    assert.equal(unsavedChanges(), false);
  });
}

const gearCard = () => { openGearPanel(); tagPanelState.setTagExpanded("gear lens"); renderProduction(); };

test("a scene name keeps its box and caret through a co-writer's split and Undo", async t => {
  await open(t, SHARED);
  const scene = '#rows [data-section-id="H1"]';
  const name = scene + " .section-rename input";
  click(scene + " .section-name");
  const box = need(name);
  put(box);
  type(" at the pier");
  assert.equal(hook.nativePeer.split("r2", 4).kind, "written");
  await until(() => currentDocument().rows.length === 3, "the split reaches the app");
  await redrawn();
  assert.equal(document.activeElement, box);
  assert.equal(box.value, "Open at the pier");
  assert.equal(hook.nativePeer.undoPeer().kind, "written");
  await until(() => currentDocument().rows.length === 2, "Undo reaches the app");
  await redrawn();
  assert.equal(document.activeElement, box);
  assert.equal(box.selectionStart, box.value.length);
  pressEnter(name);
  await until(() => hook.read().peer.sections[0].name === "Open at the pier", "Enter writes the name to both copies");
});

for (const [kind, view, key] of [["production", "items", "prop mug"], ["post", "assets", "vfx logo"]]) {
  test(`the ${kind} Inspector keeps its Owner control through co-writer typing`, async t => {
    await open(t, SHARED);
    openWorkspace(kind, view);
    openWorkspaceInspector(key);
    const owner = need('#workspace .tag-insp select[data-field="owner"]');
    owner.focus();
    for (const id of ["r1", "r2"]) {
      assert.equal(hook.nativePeer.type(id, 0, "Peer ").kind, "written");
      await until(() => currentDocument().rows.find(row => row.id === id).audioText.startsWith("Peer "), "the typing reaches the app");
      await redrawn();
      assert.equal(document.activeElement, owner);
    }
  });
}

test("the Inspector follows a co-writer's rename, merge and Undo while its name box is open", async t => {
  const doc = script("Inspector names");
  doc.productionTags.push({ id: "t_cup", cat: "prop", name: "Cup", owner: "", notes: "", status: "needed" });
  await open(t, SHARED, doc);
  const root = "#workspace .tag-insp";
  const name = root + ' [data-field="rename"]';
  openWorkspace("production", "items");
  openWorkspaceInspector("prop mug");
  click(root + ' [data-act="rename"]');
  put(need(name));
  type(" draft");
  for (const [action, key] of [
    [() => peerSet("tags", "t_mug", { name: "Glass" }), "prop glass"],
    [() => peerSet("tags", "t_mug", { name: "Cup" }), "prop cup"],
    [() => assert.equal(hook.nativePeer.undoPeer().kind, "written"), "prop cup"]
  ]) {
    action();
    await nextTurn();
    await redrawn();
    assert.equal(need(root).dataset.key, key);
    assert.equal(document.activeElement, need(name));
    assert.equal(need(name).value, "Mug draft");
    assert.equal(need(name).selectionStart, "Mug draft".length);
  }
});

const ROPE = '#production-list .tag-notes-input[data-key="prop rope"]', ROPE_ITEM = '#workspace .tag-insp [data-field="notes"]';

const ropeOf = () => currentDocument().productionTags.find(tag => tag?.name === "Rope");

async function pasteProp(name, row = "r1", offset = 3) {
  showFlowStep("split");
  const cell = need(`#rows .cell-editable[data-id="${row}"][data-field="audioText"]`);
  cell.focus();
  window.getSelection().collapse(cell.firstChild, offset);
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  const data = { "text/html": label("prop", name), "text/plain": name };
  Object.defineProperty(event, "clipboardData", { value: { types: Object.keys(data), files: [], items: [], getData: type => data[type] ?? "" } });
  cell.dispatchEvent(event);
  await settle();
  cell.blur();
  await settle();
  assert.ok(currentDocument().productionTags.some(tag => tag?.name === name), "the pasted item is listed");
}

const pasteRope = (row, offset) => pasteProp("Rope", row, offset);

async function notePastedRope(notes) {
  assert.equal(hook.nativePeer.registry({ kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }], fields: { notes } }).kind, "written");
  await until(() => ropeOf()?.notes === notes, "the note reaches the app");
}

for (const [field, selector, action, text] of [
  ["rename", "#production-list .tag-rename-input", "tag-rename", "Rigging draft"],
  ["note", ROPE, null, "Bring rigging"],
  ["person", "#production-list .tag-person-input", "tag-person-new", "Rope person"]
]) test(`a batched merge into a mentioned item keeps the Production ${field} draft for copying`, async t => {
  const doc = script("Open boxes"), deleted = mintTagId("prop", "Line");
  doc.productionTags.push({ id: deleted, name: "Line", cat: "prop" });
  const opened = await open(t, SHARED, doc);
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: [deleted] }).kind, "written");
  await until(() => !tagOf(currentDocument(), deleted), "the recorded Line disappears");
  await pasteRope();
  await pasteProp("Line", "r2");
  assert.equal(tagOf(currentDocument(), deleted)?.name, "Line");
  const sourceId = ropeOf().id;
  production("prop rope");
  if (action) click(`#production-list [data-action="${action}"][data-key="prop rope"]`);
  const box = need(selector);
  const release = field === "note" ? sharedRecoverySession().hold("test-hold") : () => {};
  t.after(release);
  put(box, 0, box.value.length);
  type(text);
  hook.nativePeer.hold();
  assert.equal(hook.nativePeer.registry({ kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }], fields: { notes: "Source peer note" } }).kind, "written");
  const recorded = hook.read().peer.productionTags.find(tag => tag?.name === "Rope");
  assert.notEqual(recorded.id, sourceId);
  peerSet("tags", recorded.id, { name: "Line" });
  assert.equal(ropeOf().id, sourceId);
  hook.nativePeer.deliver();
  await until(() => !ropeOf(), "the note and merge reach the app together");
  await redrawn();
  release();
  const line = currentDocument().productionTags.find(tag => tag?.name === "Line");
  assert.notEqual(line.id, deleted);
  assert.equal(line.notes, "Source peer note");
  await saveNow(opened);
  for (const copy of [hook.read().app, hook.read().peer]) {
    assert.deepEqual(tagOf(copy, line.id), line);
    assert.deepEqual(names(copy.people), ["Ann"]);
  }
  assert.equal(need("#production-list .typed-unsaved-text").value, text);
});

for (const [field, selector, action, text] of [
  ["rename", "#production-list .tag-rename-input", "tag-rename", " draft"],
  ["note", ROPE, null, "Rope note draft"],
  ["person", "#production-list .tag-person-input", "tag-person-new", "Rope person draft"]
]) test(`a stranded Production ${field} draft never writes to an already listed item`, async t => {
  const opened = await open(t, SHARED);
  await pasteRope();
  const shown = ropeOf().id;
  await notePastedRope("Original cord note");
  const cord = ropeOf().id;
  peerSet("tags", cord, { name: "Cord" });
  await until(() => tagOf(currentDocument(), cord)?.name === "Cord" && !ropeOf(), "the first Rope becomes Cord");
  await pasteRope("r2");
  assert.equal(ropeOf().id, shown);
  production("prop rope");
  if (action) click(`#production-list [data-action="${action}"][data-key="prop rope"]`);
  put(need(selector));
  const release = field === "note" ? sharedRecoverySession().hold("test-hold") : () => {};
  t.after(release);
  type(text);
  const words = need(selector).value;
  assert.equal(hook.nativePeer.replaceHtml({ beat: "r2", cell: "narration" }, 3, 7, "").kind, "written");
  await until(() => !ropeOf(), "the second Rope disappears");
  await redrawn();
  release();
  const checkCord = () => {
    for (const doc of [hook.read().app, hook.read().peer]) {
      const item = tagOf(doc, cord);
      assert.deepEqual([item?.name, item?.notes, item?.owner, names(doc.people)], ["Cord", "Original cord note", "", ["Ann"]]);
    }
  };
  await saveNow(opened);
  checkCord();
  assert.equal(find(selector), null);
  const strip = "#production-list .typed-unsaved-text";
  assert.equal(need(strip).value, words);
  click("#production-close");
  await saveNow(opened);
  checkCord();
  production("prop cord");
  assert.equal(need(strip).value, words);
  if (field === "person") {
    assert.equal(writeOpenBoxes(), true);
    checkCord();
    hook.leave();
    adoptReplacement(migrateRows(script("The next one")));
    await redrawn();
    assert.equal(find(strip), null);
    assert.equal(writeOpenBoxes(), true);
    assert.deepEqual(names(currentDocument().people), ["Ann"]);
  } else {
    click('#production-list [data-action="typed-unsaved-dismiss"]');
    assert.equal(find(strip), null);
    await saveNow(opened);
    checkCord();
  }
});

async function renameTwoRopes() {
  for (const [row, name] of [["r1", "Cord"], ["r2", "Line"]]) {
    await pasteRope(row);
    await notePastedRope(name + " note");
    peerSet("tags", ropeOf().id, { name });
    await until(() => currentDocument().productionTags.some(tag => tag?.name === name) && !ropeOf(), "the rename reaches the app");
  }
  return currentDocument().productionTags.find(tag => tag?.name === "Line").id;
}

test("a Production rename draft waits for copying after a peer merges its item with another from the same name", async t => {
  await open(t, SHARED);
  const line = await renameTwoRopes();
  production("prop line");
  click('#production-list [data-action="tag-rename"][data-key="prop line"]');
  put(need("#production-list .tag-rename-input"));
  type(" draft");
  peerSet("tags", line, { name: "Cord" });
  await until(() => !tagOf(currentDocument(), line), "the merge reaches the app");
  await redrawn();
  assert.equal(find("#production-list .tag-rename-input"), null);
  assert.equal(need("#production-list .typed-unsaved-text").value, "Line draft");
  assert.deepEqual(hook.read().app.productionTags, hook.read().peer.productionTags);
});

test("the Inspector follows an explicit merge while a third item has the original name", async t => {
  await open(t, SHARED);
  const line = await renameTwoRopes();
  await pasteRope("r1", 1);
  openWorkspace("production", "items");
  openWorkspaceInspector("prop line");
  peerSet("tags", line, { name: "Cord" });
  await until(() => !tagOf(currentDocument(), line), "the merge reaches the app");
  await redrawn();
  assert.equal(need("#workspace .tag-insp").dataset.key, "prop cord");
});

test("Cancel drops a Production rename draft after a peer gives the item its first record", async t => {
  await open(t, SHARED);
  await pasteRope();
  production("prop rope");
  click('#production-list [data-action="tag-rename"][data-key="prop rope"]');
  put(need("#production-list .tag-rename-input"));
  type(" cancelled");
  await notePastedRope("First note");
  await redrawn();
  assert.equal(need("#production-list .tag-rename-input").value, "Rope cancelled");
  click('#production-list [data-action="tag-rename-cancel"]');
  assert.equal(writeOpenBoxes(), true);
  await redrawn();
  assert.equal(ropeOf()?.notes, "First note");
  assert.equal(find("#production-list .typed-unsaved-text"), null);
  assert.deepEqual(hook.read().app.productionTags, hook.read().peer.productionTags);
});

test("reopening Production after a peer gives a pasted item its first record shows the note draft once", async t => {
  const opened = await open(t, SHARED);
  await pasteRope();
  production("prop rope");
  const release = sharedRecoverySession().hold("test-hold");
  t.after(release);
  put(need(ROPE));
  type("Bring rigging");
  put(need(ROPE), 3);
  click("#production-close");
  await notePastedRope("First peer note");
  await redrawn();
  release();
  production("prop rope");
  assert.equal(need(ROPE).value, "Bring rigging\n\nFirst peer note");
  assert.equal(find("#production-list .typed-unsaved-text"), null);
  await saveNow(opened);
  assert.equal(ropeOf().notes, "Bring rigging\n\nFirst peer note");
});

for (const engine of ENGINES) for (const [where, selector, show] of [
  ["the Production panel", ROPE, () => { production("prop rope"); }],
  ["the item side panel", ROPE_ITEM, () => { openWorkspace("production", "items"); openWorkspaceInspector("prop rope"); }]
]) {
  test(`a note on a pasted item is kept whole in ${where} and the item can then be renamed, in ${engine.name}`, async t => {
    await open(t, engine);
    const gone = t.mock.method(notices, "showAction", () => {});
    await pasteRope();
    show();
    put(need(selector));
    for (const letter of "ten metres") {
      type(letter);
      await redrawn();
      assert.equal(document.activeElement, need(selector), "the box keeps the cursor");
    }
    elsewhere.focus();
    await redrawn();
    assert.equal(ropeOf().notes, "ten metres");
    assert.equal(need(selector).value, "ten metres");
    assert.equal(gone.mock.callCount(), 0);
    assert.equal(document.querySelector(".typed-unsaved"), null);
  });

  test(`a pasted item renames in ${where} before anything else is written on it, in ${engine.name}`, async t => {
    const { show: said } = await open(t, engine);
    await pasteRope();
    show();
    const rename = where === "the Production panel" ? '#production-list .tag-rename-input[data-key="prop rope"]' : '#workspace .tag-insp [data-field="rename"]';
    click(where === "the Production panel" ? '#production-list [data-action="tag-rename"][data-key="prop rope"]' : '#workspace .tag-insp [data-act="rename"]');
    put(need(rename));
    type(" long");
    pressEnter(rename);
    await redrawn();
    assert.equal(ropeOf(), undefined);
    assert.ok(names(currentDocument().productionTags).includes("Rope long"));
    assert.match(currentDocument().rows[0].audioText, /data-tag-name="Rope long"[^>]*>Rope long</);
    assert.equal(said.mock.calls.some(call => call.arguments[1] === "warn"), false, JSON.stringify(said.mock.calls.map(call => call.arguments)));
  });
}

test("a rename typed on a second item of an old name stays with it when a co-writer gives it its first note", async t => {
  await open(t, SHARED);
  await pasteRope();
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "tags", ids: [ropeOf().id], fields: { name: "Cord" } }).kind, "written");
  await redrawn();
  await pasteRope();
  production("prop rope");
  const box = '#production-list .tag-rename-input[data-key="prop rope"]';
  click('#production-list [data-action="tag-rename"][data-key="prop rope"]');
  put(need(box));
  type(" two");
  assert.equal(hook.nativePeer.registry({ kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }], fields: { notes: "second" } }).kind, "written");
  await redrawn();
  assert.equal(document.activeElement, need(box), "the draft stays with the second item");
  type("!");
  pressEnter(box);
  await redrawn();
  const now = names(currentDocument().productionTags);
  assert.ok(now.includes("Cord") && now.includes("Rope two!") && !now.includes("Rope"), now.join());
});

for (const [where, box, start, kept] of [
  ["the Production panel", "#production-list .tag-rename-input", () => {
    production("prop rope");
    click('#production-list [data-action="tag-rename"][data-key="prop rope"]');
  }, () => assert.match(need(".typed-unsaved").textContent, /Rope two/)],
  ["the item side panel", '#workspace .tag-insp [data-field="rename"]', () => {
    openWorkspace("production", "items");
    openWorkspaceInspector("prop rope");
    click('#workspace .tag-insp [data-act="rename"]');
  }, offer => assert.deepEqual(offer.mock.calls.map(call => call.arguments[2]), ["Copy changes"])]
]) test(`a rename typed in ${where} on a second item of an old name never moves to the first when a co-writer renames the second`, async t => {
  await open(t, SHARED);
  const offer = t.mock.method(notices, "showAction", () => {});
  const peer = change => assert.equal(hook.nativePeer.registry(change).kind, "written");
  const renamed = (id, name) => peer({ kind: "set", collection: "tags", ids: [id], fields: { name } });
  await pasteRope();
  const shown = ropeOf().id;
  peer({ kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }], fields: { notes: "first" } });
  await redrawn();
  renamed(ropeOf().id, "Cord");
  await redrawn();
  await pasteRope();
  assert.equal(ropeOf().id, shown);
  start();
  put(need(box));
  type(" two");
  renamed(shown, "Line");
  await redrawn();
  assert.equal(find(box), null);
  kept(offer);
  const now = names(currentDocument().productionTags);
  assert.ok(now.includes("Cord") && now.includes("Line") && !now.includes("Rope two"), now.join());
});

test("a shared Inspector follows its own rename and opens a newly added B-roll shot", async t => {
  await open(t, SHARED);
  const root = "#workspace .tag-insp";
  const name = root + ' [data-field="rename"]';
  openWorkspace("production", "items");
  openWorkspaceInspector("prop mug");
  click(root + ' [data-act="rename"]');
  put(need(name));
  type(" wide");
  pressEnter(name);
  await until(() => find(root)?.dataset.key === "prop mug wide", "the renamed item is inspected");
  openWorkspace("production", "broll");
  click("#workspace .broll-sheet-add");
  const add = "#workspace .broll-sheet-add-input";
  put(need(add));
  type("A new shot");
  pressEnter(add);
  await until(() => find("#workspace .sheet-insp")?.textContent.includes("A new shot"), "the newly added shot is inspected");
  assert.ok(hook.read().peer.brollShots.some(shot => shot.name === "A new shot"));
});

test("a shared Inspector offers the half-typed words when a co-writer deletes the item", async t => {
  await open(t, SHARED);
  const c = box("the tag side panel name");
  const offer = t.mock.method(notices, "showAction", () => {});
  c.show();
  put(need(c.box));
  type(" draft");
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: ["t_lens"] }).kind, "written");
  await until(() => !find(c.box), "the removed item closes the inspector");
  assert.deepEqual(offer.mock.calls.at(-1).arguments.slice(0, 3), ["The item is gone. Its changes were not saved.", "warn", "Copy changes"]);
  assert.equal(hook.nativePeer.undoPeer().kind, "written");
  await until(() => tagOf(currentDocument(), "t_lens")?.name === "Lens", "Undo restores the item");
  assert.equal(find(c.box), null);
});

test("a shared Inspector offers the old draft when a different item takes the deleted item's name", async t => {
  const doc = script("Reused Inspector name");
  doc.productionTags.push({ id: "t_other", cat: "gear", name: "Other", owner: "", notes: "", status: "needed" });
  await open(t, SHARED, doc);
  const c = box("the tag side panel name");
  const offer = t.mock.method(notices, "showAction", () => {});
  const copy = t.mock.method(clipboard, "copyText", async () => true);
  c.show();
  put(need(c.box));
  type(" draft");
  assert.equal(unsavedChanges(), true);
  hook.nativePeer.hold("updates");
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: ["t_lens"] }).kind, "written");
  peerSet("tags", "t_other", { name: "Lens" });
  hook.nativePeer.release("forward");
  await until(() => !find(c.box) && tagOf(currentDocument(), "t_other")?.name === "Lens", "the replacement reaches the app");
  assert.equal(offer.mock.callCount(), 1);
  const [message, kind, label, copyDraft] = offer.mock.calls[0].arguments;
  assert.deepEqual([message, kind, label], ["The item is gone. Its changes were not saved.", "warn", "Copy changes"]);
  copyDraft();
  assert.deepEqual(copy.mock.calls.map(call => call.arguments), [["Lens draft"]]);
  assert.equal(tagOf(currentDocument(), "t_lens"), undefined);
  assert.equal(tagOf(currentDocument(), "t_other").name, "Lens");
});

test("the Post Assets Inspector follows the rename of an item that has no beat of its own", async t => {
  const doc = script("Post assets");
  doc.productionTags.push({ id: "t_grade", cat: "vfx", name: "Grade", owner: "", notes: "", status: "needed", path: "edit.cube" });
  await open(t, SHARED, doc);
  const root = "#workspace .tag-insp";
  openWorkspace("post", "assets");
  openWorkspaceInspector("vfx grade");
  const owner = need(root + ' [data-field="owner"]');
  owner.focus();
  peerSet("tags", "t_grade", { name: "Cool grade" });
  await until(() => find(root + " .insp-title")?.textContent === "Cool grade", "the Assets Inspector follows the rename");
  assert.equal(document.activeElement, owner);
});

const LENS_CARDS = [
  { from: "Gear", first: gearCard, then: () => { production("gear lens"); }, one: "#gear-panel", two: "#production-panel" },
  { from: "Production", first: () => { production("gear lens"); }, then: gearCard, one: "#production-panel", two: "#gear-panel" }
];

const lensName = () => tagOf(currentDocument(), "t_lens").name;

function startLensName(c, typed) {
  c.first();
  tagPanelState.setTagRenaming("gear lens");
  renderProduction();
  put(need(c.one + " .tag-rename-input"));
  type(typed);
}

for (const c of LENS_CARDS) for (const [how, finish] of [
  ["Save", saveNow],
  ["Enter", async () => { pressEnter(c.two + " .tag-rename-input"); await nextTurn(); }]
]) {
  test(`a shared script keeps the whole of a name begun in the ${c.from} panel and finished in the other one with ${how}`, async t => {
    const opened = await open(t, SHARED), box = c.two + " .tag-rename-input";
    startLensName(c, "es");
    c.then();
    await nextTurn();
    assert.equal(need(box).value, "Lenses");
    put(need(box));
    type(" kit");
    await finish(opened);
    assert.equal(lensName(), "Lenses kit");
    renderProduction();
    await nextTurn();
    assert.equal(find(box)?.value ?? "Lenses kit", "Lenses kit");
    assert.equal(unsavedChanges(), false);
    c.first();
    await nextTurn();
    assert.equal(unsavedChanges(), false);
    await saveNow(opened);
    assert.equal(lensName(), "Lenses kit");
    assert.equal(tagOf(hook.read().peer, "t_lens").name, "Lenses kit");
  });
}

for (const c of LENS_CARDS) for (const [how, giveUp] of [
  ["Escape", () => { press("Escape"); }],
  ["Cancel", () => { click(c.two + ' [data-action="tag-rename-cancel"]'); }],
  ["Save and Undo", async opened => { await saveNow(opened); assert.equal(lensName(), "Lenses"); notifiedUndo.undo(); }]
]) {
  test(`a shared script lets go of a name begun in the ${c.from} panel after ${how} in the other one`, async t => {
    const opened = await open(t, SHARED), box = c.two + " .tag-rename-input";
    startLensName(c, "es");
    c.then();
    await nextTurn();
    put(need(box));
    await giveUp(opened);
    await nextTurn();
    renderProduction();
    await nextTurn();
    assert.equal(find(box)?.value ?? "Lens", "Lens");
    assert.equal(unsavedChanges(), false);
    c.first();
    await nextTurn();
    assert.equal(find(c.one + " .tag-rename-input")?.value ?? "Lens", "Lens");
    await saveNow(opened);
    assert.equal(lensName(), "Lens");
    assert.equal(unsavedChanges(), false);
  });
}

for (const c of LENS_CARDS) {
  test(`a shared script still has a name typed in the second panel when the writer goes back to ${c.from}`, async t => {
    const opened = await open(t, SHARED);
    startLensName(c, "");
    c.then();
    await nextTurn();
    put(need(c.two + " .tag-rename-input"));
    type("es");
    c.first();
    await nextTurn();
    assert.equal(need(c.one + " .tag-rename-input").value, "Lenses");
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.equal(lensName(), "Lenses");
    assert.equal(unsavedChanges(), false);
  });

  test(`a shared script adds a person begun in the ${c.from} panel once when Save is pressed in the other one`, async t => {
    const opened = await open(t, SHARED), person = " .tag-person-input", crew = () => names(currentDocument().people);
    c.first();
    click(c.one + ' [data-action="tag-person-new"][data-key="gear lens"]');
    put(need(c.one + person));
    type("Ze");
    c.then();
    await nextTurn();
    put(need(c.two + person));
    type("d");
    await saveNow(opened);
    assert.deepEqual(crew(), ["Ann", "Zed"]);
    assert.equal(find(c.two + person)?.value ?? "", "");
    assert.equal(unsavedChanges(), false);
    c.first();
    await nextTurn();
    assert.equal(find(c.one + person)?.value ?? "", "");
    await saveNow(opened);
    assert.deepEqual(crew(), ["Ann", "Zed"]);
    assert.equal(unsavedChanges(), false);
  });

  for (const [engine, refused] of [...ENGINES.map(engine => [engine, false]), [SHARED, true]]) {
    test(`a note begun in the ${c.from} panel${refused ? ", refused there," : ""} and finished in the other one is kept whole, in ${engine.name}`, async t => {
      const opened = await open(t, engine), note = " .tag-notes-input", read = () => tagOf(currentDocument(), "t_lens").notes;
      const release = refused ? sharedRecoverySession().hold("test-hold") : null;
      if (release) t.after(release);
      c.first();
      put(need(c.one + note));
      type("Wide");
      c.then();
      await nextTurn();
      release?.();
      assert.equal(need(c.two + note).value, "Wide");
      put(need(c.two + note));
      type(" one");
      document.activeElement.blur();
      await nextTurn();
      assert.equal(read(), "Wide one");
      c.first();
      await nextTurn();
      assert.equal(need(c.one + note).value, "Wide one");
      if (engine.shared) assert.equal(unsavedChanges(), false);
      await saveNow(opened);
      assert.equal(read(), "Wide one");
    });
  }
}

for (const [engine, refused] of [...ENGINES.map(engine => [engine, false]), [SHARED, true]]) {
  test(`a shot note begun in the B-roll list${refused ? ", refused there," : ""} and finished on the B-roll page is kept whole, in ${engine.name}`, async t => {
    const opened = await open(t, engine), read = () => shotOf(currentDocument()).notes;
    const list = '#broll-panel .broll-notes-input[data-id="b1"]', page = '#broll-page .broll-notes-input[data-id="b1"]';
    const release = refused ? sharedRecoverySession().hold("test-hold") : null;
    if (release) t.after(release);
    openBrollPanel();
    productionFootage.open("b1");
    put(need(list));
    type(" wide");
    if (refused) document.activeElement.blur();
    openBrollPage();
    await nextTurn();
    release?.();
    assert.equal(need(page).value, "Blue wide");
    put(need(page));
    type(" one");
    document.activeElement.blur();
    await nextTurn();
    assert.equal(read(), "Blue wide one");
    closeBrollPage();
    await nextTurn();
    assert.equal(need(list).value, "Blue wide one");
    if (engine.shared) assert.equal(unsavedChanges(), false);
    await saveNow(opened);
    assert.equal(read(), "Blue wide one");
    assert.equal(unsavedChanges(), false);
  });
}

const twice = (cat = "prop", name = "Mug") => {
  const made = script("Open boxes");
  for (const row of made.rows) row.visualText = label(cat, name);
  made.sections.push({ id: "H2", name: "Close", firstSceneId: "r2" });
  return made;
};

const byScene = (key = "prop mug") => { openProductionPanel(); click('#production-modes [data-group="by-scene"]'); tagPanelState.setTagExpanded(key); renderProduction(); };

const mugBoxes = (selector, key = "prop mug") => [...document.querySelectorAll("#production-panel " + selector + '[data-key="' + key + '"]')];

const cards = (selector, key) => mugBoxes(selector, key).map(input => input.value + (input.hasAttribute("data-unsaved") ? "*" : ""));

const away = async (how, back) => {
  if (how === "opening Gear") openGearPanel();
  else { click("#production-close"); renderProduction(); }
  await nextTurn();
  back();
  await nextTurn();
};

for (const how of ["opening Gear", "closing the panel"]) for (const at of [0, 1]) {
  test(`a shared script keeps words typed in card ${at + 1} of an item that By scene shows twice after ${how}`, async t => {
    const opened = await open(t, SHARED, twice());
    byScene();
    await nextTurn();
    tagPanelState.setTagAddingPerson("prop mug");
    renderProduction();
    assert.equal(mugBoxes(".tag-person-input").length, 2);
    put(mugBoxes(".tag-person-input")[at]);
    type("Zed");
    await away(how, byScene);
    assert.deepEqual(cards(".tag-person-input"), ["Zed*", "Zed*"]);
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.deepEqual(names(currentDocument().people), ["Ann", "Zed"]);
    assert.deepEqual(mugBoxes(".tag-person-input").map(input => input.value), ["", ""]);
    assert.equal(unsavedChanges(), false);
  });

  test(`a shared script keeps a name typed in card ${at + 1} of an item that By scene shows twice after ${how}`, async t => {
    const opened = await open(t, SHARED, twice());
    byScene();
    tagPanelState.setTagRenaming("prop mug");
    renderProduction();
    await nextTurn();
    put(mugBoxes(".tag-rename-input")[at]);
    type("s");
    await away(how, byScene);
    assert.deepEqual(cards(".tag-rename-input"), ["Mugs*", "Mugs*"]);
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.equal(tagOf(currentDocument(), "t_mug").name, "Mugs");
    assert.equal(unsavedChanges(), false);
  });
}

test("a shared script shows the newest words in both cards of an item that By scene shows twice", async t => {
  await open(t, SHARED, twice());
  byScene();
  tagPanelState.setTagRenaming("prop mug");
  renderProduction();
  await nextTurn();
  put(mugBoxes(".tag-rename-input")[0]);
  type("es");
  put(mugBoxes(".tag-rename-input")[1]);
  type("ZZ");
  await away("opening Gear", byScene);
  assert.deepEqual(cards(".tag-rename-input"), ["MugesZZ*", "MugesZZ*"]);
});

for (const at of [0, 1]) {
  test(`a shared script finishes in Gear a name begun in card ${at + 1} of an item that By scene shows twice`, async t => {
    const opened = await open(t, SHARED, twice("gear", "Lens")), rename = ".tag-rename-input", key = "gear lens";
    byScene(key);
    tagPanelState.setTagRenaming(key);
    renderProduction();
    await nextTurn();
    assert.equal(mugBoxes(rename, key).length, 2);
    put(mugBoxes(rename, key)[at]);
    type("es");
    gearCard();
    await nextTurn();
    put(need("#gear-panel " + rename));
    type(" kit");
    byScene(key);
    await nextTurn();
    assert.deepEqual(cards(rename, key), ["Lenses kit*", "Lenses kit*"]);
    await saveNow(opened);
    assert.equal(lensName(), "Lenses kit");
    assert.equal(unsavedChanges(), false);
  });

  test(`Save writes a note that a shared script first refused in card ${at + 1} of an item that By scene shows twice`, async t => {
    const opened = await open(t, SHARED, twice()), release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    byScene();
    await nextTurn();
    put(mugBoxes(".tag-notes-input")[at]);
    type(" cup");
    document.activeElement.blur();
    renderProduction();
    await nextTurn();
    release();
    assert.equal(mugBoxes(".tag-notes-input")[at].value, "Blue cup");
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.equal(tagOf(currentDocument(), "t_mug").notes, "Blue cup");
    assert.equal(unsavedChanges(), false);
  });
}

for (const order of [[0, 1], [1, 0]]) test(`a shared script keeps both additions to one note typed in two cards while writes are refused, card ${order[0] + 1} first`, async t => {
  const opened = await open(t, SHARED, twice()), release = sharedRecoverySession().hold("test-hold");
  t.after(release);
  byScene();
  await nextTurn();
  for (const [at, words] of [[order[0], " cup"], [order[1], " holder"]]) {
    put(mugBoxes(".tag-notes-input")[at]);
    type(words);
  }
  document.activeElement.blur();
  renderProduction();
  await nextTurn();
  assert.deepEqual(mugBoxes(".tag-notes-input").map(input => input.value), ["Blue cup holder", "Blue cup holder"]);
  release();
  await saveNow(opened);
  await saveNow(opened);
  assert.equal(tagOf(currentDocument(), "t_mug").notes, "Blue cup holder");
  assert.equal(unsavedChanges(), false);
});

test("a shared script keeps a name typed back to the one the other panel still shows", async t => {
  const opened = await open(t, SHARED), box = "#production-panel .tag-rename-input";
  startLensName(LENS_CARDS[0], "");
  production("gear lens");
  await nextTurn();
  put(need(box));
  type(" wide");
  pressEnter(box);
  await nextTurn();
  assert.equal(lensName(), "Lens wide");
  tagPanelState.setTagRenaming("gear lens wide");
  renderProduction();
  put(need(box));
  eraseTo("Lens");
  renderProduction();
  await nextTurn();
  openGearPanel();
  await nextTurn();
  production("gear lens wide");
  await nextTurn();
  assert.equal(need(box).value, "Lens");
  assert.equal(unsavedChanges(), true);
  await saveNow(opened);
  assert.equal(lensName(), "Lens");
  assert.equal(unsavedChanges(), false);
});

test("a shared script keeps a refused shot note typed back to the one the B-roll list still shows", async t => {
  const opened = await open(t, SHARED), read = () => shotOf(currentDocument()).notes;
  const list = '#broll-panel .broll-notes-input[data-id="b1"]', page = '#broll-page .broll-notes-input[data-id="b1"]';
  openBrollPanel();
  productionFootage.open("b1");
  await nextTurn();
  openBrollPage();
  put(need(page));
  type(" wide");
  document.activeElement.blur();
  await nextTurn();
  assert.equal(read(), "Blue wide");
  const release = sharedRecoverySession().hold("test-hold");
  t.after(release);
  put(need(page));
  eraseTo("Blue");
  document.activeElement.blur();
  await nextTurn();
  closeBrollPage();
  await nextTurn();
  release();
  assert.equal(need(list).value, "Blue");
  assert.equal(unsavedChanges(), true);
  await saveNow(opened);
  assert.equal(read(), "Blue");
  assert.equal(unsavedChanges(), false);
});
