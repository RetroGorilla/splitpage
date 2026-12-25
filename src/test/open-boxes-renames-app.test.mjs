import { test } from "node:test";
import assert from "node:assert/strict";
import { ENGINES, open, need, put, type, headerSays, ctrlS, hook, pressEnter, elsewhere, settle, click, script, find, until, press, names, redrawn, box, SHARED, SOLO, chosenVersion, nextTurn, eraseTo, content, saveNow, byX, panelX, tagOf, production, peerSet, scriptShotName, PEER_NAMES, twins, growLine } from "./_open-boxes.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { productionFootage } from "../bootstrap/wiring/broll.ts";
import { historyPanelControls } from "../bootstrap/wiring/history-panel.ts";
import { openBoxNames } from "../bootstrap/wiring/ports/open-boxes.ts";
import { importControls } from "../bootstrap/wiring/imports.ts";
import { notifiedUndo } from "../bootstrap/wiring/ports/editing.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { tagPanelState } from "../bootstrap/wiring/ports/production.ts";
import { closeWorkspace, openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
import { openBoxes, unsavedChanges } from "../bootstrap/wiring/save-owners.ts";
import { adoptReplacement, currentDocument, sharedRecoverySession } from "../bootstrap/wiring/session-owner.ts";
import { openBrollPanel } from "../features/broll/panel.ts";
import { openGearPanel, openProductionPanel, renderProduction } from "../features/tags/panels.ts";

let restores = 0xb0;

for (const c of [...PEER_NAMES, box("the B-roll side panel new prop")]) {
  test(`${c.name} keeps words typed on and taken back after a co-writer's edit elsewhere`, async t => {
    const opened = await open(t, SHARED);
    c.show();
    put(need(c.box));
    type("Zed");
    const words = need(c.box).value;
    peerSet("shots", "b1", { owner: "p1" });
    peerSet("tags", "t_lens", { owner: "p1" });
    await nextTurn();
    await redrawn();
    type("!");
    eraseTo(words);
    assert.equal(unsavedChanges(), true);
    await saveNow(opened);
    assert.deepEqual([c.read(currentDocument())].flat(), [words]);
    assert.equal(unsavedChanges(), false);
  });
}

test("a shared script's Gear list that a co-writer made the same is not written over a later change", async t => {
  const opened = await open(t, SHARED), gear = () => names(currentDocument().productionTags.filter(tag => tag.cat === "gear"));
  openGearPanel();
  put(need("#gear-quickadd-input"));
  type("\nZed");
  assert.equal(hook.nativePeer.registry({ kind: "create", collection: "tags", fields: { cat: "gear", name: "Zed" } }).kind, "written");
  await nextTurn();
  assert.equal(unsavedChanges(), false);
  assert.equal(need("#gear-quickadd-input").hasAttribute("data-unsaved"), false);
  const zed = currentDocument().productionTags.find(tag => tag.name === "Zed").id;
  assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: [zed] }).kind, "written");
  await nextTurn();
  elsewhere.focus();
  renderProduction();
  assert.equal(need("#gear-quickadd-input").value, "Lens");
  assert.equal(need("#gear-quickadd-input").hasAttribute("data-unsaved"), false);
  await saveNow(opened);
  assert.deepEqual(gear(), ["Lens"]);
});

const gearNamesNow = () => names(currentDocument().productionTags.filter(tag => tag.cat === "gear")).sort();

const peerGear = (name, notes = "") => {
  assert.equal(hook.nativePeer.registry({ kind: "create", collection: "tags", fields: { cat: "gear", name, notes } }).kind, "written");
};

for (const [how, finish] of [["Update list", async () => { click("#gear-quickadd-save"); await nextTurn(); }], ["Save", saveNow]]) for (const [when, script] of [
  ["when the lists were equal", async () => { type("\nTripod"); peerGear("Tripod", "Rented"); await nextTurn(); await redrawn(); }],
  ["before the name was finished", async () => {
    type("\nTri");
    peerGear("Tripod", "Rented");
    await nextTurn();
    type("pod");
    peerSet("tags", "t_lens", { notes: "Wide" });
    await nextTurn();
    await redrawn();
  }],
  ["and one more since", async () => {
    type("\nTripod");
    peerGear("Tripod", "Rented");
    await nextTurn();
    await redrawn();
    peerGear("Battery");
    await nextTurn();
    await redrawn();
  }]
]) {
  test(`going on with a line of a shared script's Gear list keeps the item a co-writer added under its first words ${when}, with ${how}`, async t => {
    const opened = await open(t, SHARED);
    openGearPanel();
    put(need("#gear-quickadd-input"));
    await script();
    type(" small");
    await finish(opened);
    const more = when === "and one more since" ? ["Battery"] : [];
    assert.deepEqual(gearNamesNow(), [...more, "Lens", "Tripod", "Tripod small"]);
    assert.equal(currentDocument().productionTags.find(tag => tag.name === "Tripod").notes, "Rented");
    assert.equal(hook.read().peer.productionTags.find(tag => tag.name === "Tripod").notes, "Rented");
    assert.equal(unsavedChanges(), false);
  });
}

for (const before of [true, false]) for (const how of ["Update list", "Save"]) {
  test(`Gear keeps a co-writer's matching item across a panel switch ${before ? "before" : "after"} typing on, with ${how}`, async t => {
    const opened = await open(t, SHARED);
    openGearPanel();
    put(need("#gear-quickadd-input"));
    type("\nTripod");
    peerGear("Tripod", "Rented");
    await redrawn();
    if (!before) type(" small");
    elsewhere.focus();
    openProductionPanel();
    openGearPanel();
    put(need("#gear-quickadd-input"));
    if (before) type(" small");
    if (how === "Save") await saveNow(opened);
    else { click("#gear-quickadd-save"); await nextTurn(); }
    for (const doc of [currentDocument(), hook.read().peer]) {
      const gear = doc.productionTags.filter(tag => tag.cat === "gear");
      assert.deepEqual(names(gear).sort(), ["Lens", "Tripod", "Tripod small"]);
      assert.equal(gear.find(tag => tag.name === "Tripod").notes, "Rented");
    }
    assert.equal(unsavedChanges(), false);
  });
}

for (const [at, text, expected] of [[0, "Small ", "Small Tripod"], [3, "-", "Tri-pod"], [6, " small", "Tripod small"]]) {
  test(`editing a matching Gear line to ${expected} keeps the co-writer's item added while Gear was closed`, async t => {
    const opened = await open(t, SHARED);
    openGearPanel();
    put(need("#gear-quickadd-input"));
    type("\nTripod");
    elsewhere.focus();
    click("#gear-close");
    peerGear("Tripod", "Rented");
    await redrawn();
    openGearPanel();
    const box = need("#gear-quickadd-input");
    assert.equal(box.value, "Lens\nTripod");
    put(box, "Lens\n".length + at);
    type(text);
    await saveNow(opened);
    for (const doc of [currentDocument(), hook.read().peer]) {
      const gear = doc.productionTags.filter(tag => tag.cat === "gear");
      assert.deepEqual(names(gear).sort(), ["Lens", "Tripod", expected].sort());
      assert.equal(gear.find(tag => tag.name === "Tripod").notes, "Rented");
    }
  });
}

test("a line taken out of a shared script's Gear list on a later visit still removes the co-writer's item", async t => {
  const opened = await open(t, SHARED);
  openGearPanel();
  put(need("#gear-quickadd-input"));
  type("\nTripod");
  peerGear("Tripod");
  await nextTurn();
  await redrawn();
  elsewhere.focus();
  renderProduction();
  put(need("#gear-quickadd-input"));
  eraseTo("Lens");
  await saveNow(opened);
  assert.deepEqual(gearNamesNow(), ["Lens"]);
});

const RENAMES = [
  { ...box("the Production item name"), peer: text => { peerSet("tags", "t_lens", { name: text }); } },
  { name: "the Gear item name", box: "#gear-list .tag-rename-input", read: doc => tagOf(doc, "t_lens").name, start: "Lens", peer: text => { peerSet("tags", "t_lens", { name: text }); },
    show: () => { openGearPanel(); tagPanelState.setTagExpanded("gear lens"); tagPanelState.setTagRenaming("gear lens"); renderProduction(); } },
  { ...box("the B-roll list name of a shot in the script"), peer: scriptShotName },
  { ...box("the B-roll side panel name of a shot in the script"), peer: scriptShotName },
  { ...box("the B-roll side panel shot name"), peer: text => { peerSet("shots", "b1", { name: text }); } }
];

for (const c of RENAMES) {
  const openRename = async t => {
    const opened = await open(t, SHARED);
    c.show();
    put(need(c.box));
    return { ...opened, store: async text => { c.peer(text); await nextTurn(); await redrawn(); } };
  };
  const stays = value => {
    assert.equal(document.activeElement, need(c.box), "the box keeps the cursor");
    assert.equal(need(c.box).value, value);
    assert.equal(need(c.box).selectionStart, value.length);
  };
  test(`${c.name} that nobody typed in stays open on a co-writer's new name and closes with Enter`, async t => {
    const { store, show } = await openRename(t);
    await store("Pierhead");
    stays("Pierhead");
    pressEnter(c.box);
    await nextTurn();
    assert.equal(find(c.box), null);
    assert.equal(show.mock.callCount(), 0, "no warning");
    assert.equal(c.read(currentDocument()), "Pierhead");
  });
  test(`${c.name} is typed on from a co-writer's new name`, async t => {
    const { store } = await openRename(t);
    await store("Pierhead");
    type(" two");
    pressEnter(c.box);
    await nextTurn();
    assert.equal(find(c.box), null);
    assert.equal(c.read(currentDocument()), "Pierhead two");
    assert.equal(c.read(hook.read().peer), "Pierhead two");
    assert.equal(unsavedChanges(), false);
  });
  for (const [how, more] of [["closes with Enter", ""], ["is typed on", "!"]]) {
    test(`${c.name} holding the name a co-writer stored too stays open and ${how}`, async t => {
      const { store, show } = await openRename(t);
      type("Zed");
      await store(c.start + "Zed");
      stays(c.start + "Zed");
      type(more);
      pressEnter(c.box);
      await nextTurn();
      assert.equal(find(c.box), null);
      assert.equal(show.mock.calls.filter(call => call.arguments[1] === "warn").length, 0, "no warning");
      assert.equal(c.read(currentDocument()), c.start + "Zed" + more);
      assert.equal(c.read(hook.read().peer), c.start + "Zed" + more);
    });
  }
}

test("a hidden Production box cannot take a rename meant for a new Gear item with the old name", async t => {
  await open(t, SHARED);
  RENAMES[0].show();
  openGearPanel();
  peerSet("tags", "t_lens", { name: "Optic" });
  await redrawn();
  const selector = RENAMES[1].box;
  put(need(selector));
  press("Escape");
  peerGear("Lens", "Rented");
  await redrawn();
  const card = '#gear-list .tag-entity[data-key="gear lens"]';
  if (!find(card + ' [data-action="tag-rename"]')) click(card + ' [data-action="tag-expand"]');
  click(card + ' [data-action="tag-rename"]');
  put(need(selector));
  assert.equal(need(selector).value, "Lens");
  openProductionPanel();
  openGearPanel();
  put(need(selector));
  assert.equal(need(selector).value, "Lens");
  type(" new");
  pressEnter(selector);
  await nextTurn();
  for (const doc of [currentDocument(), hook.read().peer]) {
    assert.equal(tagOf(doc, "t_lens").name, "Optic");
    assert.equal(doc.productionTags.find(tag => tag.notes === "Rented").name, "Lens new");
  }
});

for (const c of RENAMES.slice(2, 4)) for (const more of ["", " two"]) {
  test(`${c.name} accepts Enter after taking back a letter beside a co-writer's rename${more ? " and typing on" : ""}`, async t => {
    const { show } = await open(t, SHARED);
    c.show();
    put(need(c.box));
    type("x");
    c.peer("Pierhead");
    await until(() => need(c.box).defaultValue === "Pierhead", "the box is redrawn with the name the co-writer stored");
    eraseTo(c.start);
    assert.equal(need(c.box).value, "Pierhead");
    type(more);
    pressEnter(c.box);
    await nextTurn();
    assert.equal(show.mock.callCount(), 0);
    assert.equal(find(c.box), null);
    assert.equal(c.read(currentDocument()), "Pierhead" + more);
    assert.equal(c.read(hook.read().peer), "Pierhead" + more);
  });
}

test("the reopened B-roll inspector starts from the name a co-writer gave the shot while it was closed", async t => {
  const c = RENAMES[3];
  const { show } = await open(t, SHARED);
  c.show();
  click('#workspace [aria-label="Close inspector"]');
  c.peer("Pierhead");
  await redrawn();
  openWorkspaceInspector("b2");
  put(need(c.box));
  assert.equal(need(c.box).value, "Pierhead");
  type(" two");
  pressEnter(c.box);
  await nextTurn();
  assert.equal(show.mock.callCount(), 0);
  assert.equal(find(c.box), null);
  assert.equal(c.read(currentDocument()), "Pierhead two");
  assert.equal(c.read(hook.read().peer), "Pierhead two");
});

for (const c of RENAMES.slice(2, 4)) test(`${c.name} half typed when a co-writer renames the shot is not written over their name`, async t => {
  const { show } = await open(t, SHARED);
  c.show();
  put(need(c.box));
  type("Zed");
  c.peer("Pierhead");
  await nextTurn();
  await redrawn();
  pressEnter(c.box);
  await nextTurn();
  assert.equal(show.mock.calls.filter(call => call.arguments[1] === "warn").length, 1);
  assert.equal(need(c.box).value, c.start + "Zed");
  assert.equal(c.read(currentDocument()), "Pierhead");
  assert.equal(c.read(hook.read().peer), "Pierhead");
  assert.equal(unsavedChanges(), true);
});

for (const engine of SOLO) for (const [how, finish] of [["Enter", c => { pressEnter(c.box); }], ["Save", ctrlS]]) test(`the B-roll list name typed on in ${engine.name} after an Undo is stored by ${how}`, async t => {
  const c = box("the B-roll list name of a shot in the script");
  await open(t, engine);
  c.show();
  put(need(c.box));
  type(" two");
  pressEnter(c.box);
  await nextTurn();
  assert.equal(c.read(currentDocument()), "Dock two");
  c.show();
  put(need(c.box));
  type("Zed");
  notifiedUndo.undo();
  await nextTurn();
  await redrawn();
  assert.equal(c.read(currentDocument()), "Dock");
  assert.equal(need(c.box).value, "Dock twoZed");
  need(c.box).focus();
  finish(c);
  await nextTurn();
  assert.equal(c.read(currentDocument()), "Dock twoZed");
});

test("lines taken out of a shared script's Gear list after a Save are removed, a co-writer's item too", async t => {
  const opened = await open(t, SHARED);
  openGearPanel();
  put(need("#gear-quickadd-input"));
  type("\nTripod");
  peerGear("Tripod");
  await nextTurn();
  await redrawn();
  type(" small");
  await saveNow(opened);
  await redrawn();
  assert.equal(need("#gear-quickadd-input").value, "Lens\nTripod\nTripod small");
  assert.equal(document.activeElement, need("#gear-quickadd-input"));
  eraseTo("Lens");
  await saveNow(opened);
  assert.deepEqual(gearNamesNow(), ["Lens"]);
});

for (const c of RENAMES.slice(0, 2)) test(`${c.name} stays open when its writer types the name a co-writer has just given the item`, async t => {
  await open(t, SHARED);
  c.show();
  put(need(c.box));
  type(" wi");
  c.peer("Lens wide");
  await nextTurn();
  await redrawn();
  type("de");
  peerSet("tags", "t_lens", { owner: "p1" });
  await nextTurn();
  await redrawn();
  assert.equal(document.activeElement, need(c.box));
  assert.equal(need(c.box).value, "Lens wide");
});

for (const [name, selector, show, words, finish] of [
  ["the Gear list", "#gear-quickadd-input", openGearPanel, "\nZed", () => { click("#gear-quickadd-save"); }],
  ["the B-roll list new shot", "#broll-add-input", openBrollPanel, "Zed", () => { press("Enter"); }]
]) {
  test(`${name} in a shared script loses its unsaved outline once its words are stored`, async t => {
    await open(t, SHARED);
    show();
    put(need(selector));
    type(words);
    assert.equal(need(selector).hasAttribute("data-unsaved"), true);
    finish();
    await nextTurn();
    assert.equal(unsavedChanges(), false);
    assert.equal(need(selector).hasAttribute("data-unsaved"), false);
  });
}

test("a taken name that a shared script's panel only shows at its top is not merged by Save either", async t => {
  const opened = await open(t, SHARED, twins()), c = TWINS[1];
  c.show();
  put(need(c.box));
  need(c.box).select();
  type(c.typed);
  click('#production-modes [data-group="shoot"]');
  await nextTurn();
  assert.equal(need("#production-list .typed-unsaved-text").value, c.typed);
  const before = content();
  await saveNow(opened);
  assert.equal(content(), before);
  assert.equal(unsavedChanges(), true);
  assert.match(opened.show.mock.calls.at(-1).arguments[0], /already an item called Mug\./);
});

test("a refused note in a closed B-roll list is stored by a later Save without the shot half typed below it", async t => {
  const opened = await open(t, SHARED), note = box("the B-roll list Note"), shot = box("the B-roll list new shot");
  note.show();
  put(need(note.box));
  const release = sharedRecoverySession().hold("test-hold");
  t.after(release);
  type("Zed");
  put(need(shot.box));
  type("Yak");
  panelX("broll")();
  release();
  await saveNow(opened);
  assert.equal(note.read(currentDocument()), "BlueZed");
  assert.deepEqual(shot.read(currentDocument()), shot.had);
  assert.equal(unsavedChanges(), false);
});

for (const [how, leave, name] of [["written by a later Save while its box is open", () => {}, "Lenses"],
  ["given up with Escape", () => { press("Escape"); }, "Lens"], ["given up with X", byX, "Lens"]]) {
  test(`a new name in the tag side panel that a shared script refused is ${how}`, async t => {
    const opened = await open(t, SHARED);
    const c = box("the tag side panel name");
    c.show();
    put(need(c.box));
    const release = sharedRecoverySession().hold("test-hold");
    t.after(release);
    type("es");
    await saveNow(opened);
    assert.equal(unsavedChanges(), true);
    leave();
    await nextTurn();
    assert.equal(unsavedChanges(), name === "Lenses");
    release();
    await saveNow(opened);
    assert.equal(c.read(currentDocument()), name);
    assert.equal(unsavedChanges(), false);
  });
}

test("the Inspector keeps a half-typed name and the unsaved mark after a co-writer renames the item", async t => {
  const opened = await open(t, SHARED);
  const c = box("the tag side panel name");
  c.show();
  put(need(c.box));
  type("es");
  assert.equal(headerSays(), "Unsaved changes");
  assert.equal(hook.nativePeer.registry({ kind: "set", collection: "tags", ids: ["t_lens"], fields: { name: "Glass" } }).kind, "written");
  await nextTurn();
  assert.equal(document.activeElement, need(c.box));
  assert.equal(need(c.box).value, "Lenses");
  assert.equal(unsavedChanges(), true);
  assert.equal(headerSays(), "Unsaved changes");
  await saveNow(opened);
  assert.equal(c.read(currentDocument()), "Lenses");
  assert.equal(c.read(hook.read().peer), "Lenses");
});

const TWINS = [
  { name: "the side panel", box: '#workspace .tag-insp [data-field="rename"]', id: "t_shot", cat: "prop", typed: "Mug", rest: " rack",
    show: () => { openWorkspace("production", "items"); openWorkspaceInspector("prop mugshot"); click('#workspace .tag-insp [data-act="rename"]'); } },
  { name: "the Production panel", box: "#production-list .tag-rename-input", id: "t_shot", cat: "prop", typed: "Mug", rest: " rack",
    show: () => { production("prop mugshot"); tagPanelState.setTagRenaming("prop mugshot"); renderProduction(); } },
  { name: "Gear", box: "#gear-list .tag-rename-input", id: "t_cap", cat: "gear", typed: "Lens", rest: " hood",
    show: () => { openGearPanel(); tagPanelState.setTagExpanded("gear lens cap"); tagPanelState.setTagRenaming("gear lens cap"); renderProduction(); } }
];

for (const engine of ENGINES) for (const c of TWINS) for (const merges of [false, true]) {
  test(`Save leaves a name another item already has in its box in ${c.name}, and Enter ${merges ? "merges the two" : "after more letters renames"}, in ${engine.name}`, async t => {
    const opened = await open(t, engine, twins());
    const items = () => names(currentDocument().productionTags.filter(tag => tag.cat === c.cat)).sort();
    c.show();
    put(need(c.box));
    need(c.box).select();
    type(c.typed);
    const before = content();
    for (let i = 0; i < 2; i++) {
      opened.show.mock.resetCalls();
      await saveNow(opened);
      assert.equal(content(), before, "both items stay as they are");
      assert.equal(headerSays(), "Unsaved changes");
      assert.match(opened.show.mock.calls[0].arguments[0], new RegExp("already an item called " + c.typed + "\\."));
      assert.equal(document.activeElement, need(c.box));
      assert.equal(need(c.box).value, c.typed);
    }
    if (!merges) type(c.rest);
    const offered = t.mock.method(notices, "showAction", () => {});
    opened.show.mock.resetCalls();
    pressEnter(c.box);
    await settle();
    assert.deepEqual([...offered.mock.calls, ...opened.show.mock.calls].map(call => call.arguments[0]).filter(words => /item is gone/.test(words)), []);
    assert.deepEqual(items(), merges ? [c.typed] : [c.typed, c.typed + c.rest]);
    assert.equal(openBoxes.open(), false);
  });
}

const toasts = () => [...document.querySelectorAll("#toast-host .toast")].map(toast => toast.textContent);

const withId = made => ({ ...made, docId: "d" + (++restores).toString(16).padStart(32, "0") });

async function restoreFromHistory() {
  document.querySelectorAll("#toast-host .toast").forEach(toast => toast.remove());
  historyPanelControls().openHistoryPanel();
  assert.equal(need("#history-panel").hidden, false, "Version history opens in any case");
  await historyPanelControls().renderHistory();
  return historyPanelControls().restoreSnapshotFromCard(need('#history-panel [data-action="restore-snapshot"]'));
}

for (const engine of SOLO) for (const c of TWINS) for (const [how, finish] of [["given up with Escape", () => { press("Escape"); }], ["finished with Enter", () => { pressEnter(c.box); }]]) {
  test(`a name another item already has, left in ${c.name}, stops a restore by its name until it is ${how}, in ${engine.name}`, async t => {
    await open(t, engine, withId(twins()));
    await chosenVersion();
    c.show();
    put(need(c.box));
    need(c.box).select();
    type(c.typed);
    const before = content(), item = tagOf(currentDocument(), c.id).name;
    assert.equal(await restoreFromHistory(), "open-box");
    renderProduction();
    await redrawn();
    assert.equal(content(), before);
    assert.equal(await restoreFromHistory(), "open-box", "also after the panels are drawn again");
    assert.deepEqual(openBoxNames(), ["the new name for “" + item + "” in " + (c.name === "the side panel" ? "the item side panel" : "Production")]);
    assert.ok(toasts().some(text => text.includes(openBoxNames()[0])), "the notice names the box");
    if (c.name === "the Production panel") openProductionPanel();
    else if (c.name === "Gear") openGearPanel();
    else { openWorkspace("production", "items"); openWorkspaceInspector("prop mug"); openWorkspaceInspector("prop mugshot"); }
    assert.equal(need(c.box).value, c.typed, "the words are in their box again");
    need(c.box).focus();
    finish();
    await settle();
    assert.equal(openBoxes.open(), false);
    assert.equal(tagOf(currentDocument(), c.id)?.name === item, how !== "finished with Enter");
    assert.equal(await restoreFromHistory(), "restored");
  });
}

for (const engine of SOLO) test(`a refused name typed on in Production is held as it was last typed, in ${engine.name}`, async t => {
  const opened = await open(t, engine, twins()), c = TWINS[1];
  c.show();
  put(need(c.box));
  need(c.box).select();
  type(c.typed);
  await saveNow(opened);
  type(" rack");
  panelX("production")();
  await nextTurn();
  assert.equal(openBoxes.open(), true);
  await saveNow(opened);
  assert.equal(tagOf(currentDocument(), c.id).name, "Mug rack");
  assert.equal(openBoxes.open(), false);
});

for (const engine of SOLO) for (const c of TWINS) test(`replacing the rows on import keeps a refused name left in ${c.name}, in ${engine.name}`, async t => {
  await open(t, engine, withId(twins()));
  c.show();
  put(need(c.box));
  need(c.box).select();
  type(c.typed);
  historyPanelControls().openHistoryPanel();
  await settle();
  const named = openBoxNames();
  assert.equal(named.length, 1);
  importControls().openImportModal();
  need('input[name="import-split"][value="paragraph"]').checked = true;
  need("#import-textarea").value = "One new row";
  need("#import-replace").checked = true;
  click("#import-confirm");
  await redrawn();
  assert.deepEqual(currentDocument().rows.map(row => row.audioText), ["One new row"]);
  assert.deepEqual(openBoxNames(), named);
  if (c.name === "the Production panel") openProductionPanel();
  else if (c.name === "Gear") openGearPanel();
  else { openWorkspace("production", "items"); openWorkspaceInspector("prop mugshot"); }
  assert.equal(need(c.box).value, c.typed);
});

for (const engine of SOLO) test(`deleting an item in ${engine.name} keeps its refused name at the top of the list`, async t => {
  await open(t, engine, twins());
  const c = TWINS[2];
  c.show();
  put(need(c.box));
  need(c.box).select();
  type(c.typed);
  historyPanelControls().openHistoryPanel();
  openGearPanel();
  for (let i = 0; i < 2; i++) click('#gear-list .tag-entity[data-key="gear lens cap"] [data-action="tag-delete"]');
  await redrawn();
  assert.equal(tagOf(currentDocument(), "t_cap"), undefined);
  assert.equal(need("#gear-list .typed-unsaved-text").value, c.typed);
  assert.equal(openBoxes.open(), false);
  click('#gear-list [data-action="typed-unsaved-dismiss"]');
  assert.equal(find("#gear-list .typed-unsaved"), null);
});

for (const engine of SOLO) test(`a refused name goes with its script when another one is opened, in ${engine.name}`, async t => {
  await open(t, engine, twins());
  TWINS[1].show();
  put(need(TWINS[1].box));
  need(TWINS[1].box).select();
  type("Mug");
  historyPanelControls().openHistoryPanel();
  assert.equal(openBoxes.open(), true);
  adoptReplacement(migrateRows(twins()));
  assert.equal(openBoxes.open(), false);
  openProductionPanel();
  assert.equal(find("#production-list .typed-unsaved"), null);
});

const LONG = "Dock " + "g".repeat(220);

const longLine = '<span class="broll-key" data-broll-id="b2" contenteditable="false">B-roll:</span> ' + LONG;

const SHOT_NAMES = [
  { name: "the side panel", box: "#workspace .broll-insp-rename-input", where: "the B-roll side panel",
    show: () => { openWorkspace("production", "broll"); openWorkspaceInspector("b2"); }, rename: () => { click('#workspace [data-act="rename"]'); },
    leave: [["another shot", () => { openWorkspaceInspector("b1"); }], ["a closed side panel", byX], ["a closed workspace", closeWorkspace]] },
  { name: "the B-roll list", box: '#broll-panel .broll-rename-input[data-id="b2"]', where: "the B-roll list",
    show: () => { openBrollPanel(); productionFootage.open("b2"); },
    rename: () => { click('#broll-panel [data-action="broll-menu"][data-id="b2"]'); click('#broll-panel [data-action="broll-rename"][data-id="b2"]'); },
    leave: [["a closed panel", panelX("broll")]] }
];

const TOO_LONG = "The shot name is longer than the panel can show. Edit it in the script.";

for (const engine of ENGINES) for (const c of SHOT_NAMES) {
  test(`Rename in ${c.name} does not start on a line too long for it, in ${engine.name}`, async t => {
    const made = withId(script("Open boxes"));
    made.rows[1].visualText = longLine;
    const opened = await open(t, engine, made);
    c.show();
    opened.show.mock.resetCalls();
    c.rename();
    assert.deepEqual(opened.show.mock.calls.map(call => call.arguments), [[TOO_LONG, "warn"]]);
    assert.equal(find(c.box), null);
    assert.equal(openBoxes.open(), false);
  });
}

for (const engine of SOLO) for (const c of SHOT_NAMES) for (const [left, leave] of c.leave) {
  test(`a new name refused in ${c.name} because its line grew is named, and can be cancelled after ${left}, in ${engine.name}`, async t => {
    await open(t, engine, withId(script("Open boxes")));
    await chosenVersion();
    c.show();
    c.rename();
    growLine();
    await redrawn();
    put(need(c.box));
    need(c.box).select();
    type("Zed");
    pressEnter(c.box);
    await settle();
    assert.equal(need(c.box).value, "Zed");
    leave();
    await nextTurn();
    assert.equal(await restoreFromHistory(), "open-box");
    assert.equal(openBoxNames().length, 1);
    assert.ok(openBoxNames()[0].startsWith("the new name for “Dock ggg") && openBoxNames()[0].endsWith("…” in " + c.where), openBoxNames()[0]);
    assert.ok(toasts().some(text => text.includes(openBoxNames()[0])));
    c.show();
    assert.equal(need(c.box).value, "Zed", "the form is there again");
    need(c.box).focus();
    press("Escape");
    await settle();
    assert.equal(openBoxes.open(), false);
    assert.equal(await restoreFromHistory(), "restored");
  });
}
