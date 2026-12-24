import assert from "node:assert/strict";
import { after, test } from "node:test";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { autoSavePolicy, confirmSavedNow, setAutoSaveEnabled } from "../bootstrap/wiring/save-owners.ts";
import { adoptReplacement, currentDocument, projectedSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { clearProductionSelection } from "../bootstrap/wiring/production-editing-owners.ts";
import { notifiedUndo } from "../bootstrap/wiring/ports/editing.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { tagPanelState } from "../bootstrap/wiring/ports/production.ts";
import { closeWorkspace, openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { posToDom, readSelection } from "../features/common/cell-dom.ts";
import { armDeleteTag, bulkAddPerson, openGearPanel, openProductionPanel, renderProduction, saveTagRename, setTagStatus } from "../features/tags/panels.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);
after(() => { setSoloFormat4Enabled(null); });

const hook = window.__sharedTest;
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const label = (cat, name) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${name}</span>`;
const need = selector => { const el = document.querySelector(selector); assert.ok(el, selector); return el; };

const script = (title, tags = []) => ({ schema: 2, title, paragraphsDecided: true,
  rows: [
    { id: "r1", audioText: "One", visualText: `A ${label("prop", "Mug")} ${label("gear", "Lens")}`, status: "todo" },
    { id: "r2", audioText: "Two", visualText: `B ${label("prop", "Mug")} ${label("gear", "Lens")} ${label("prop", "Lamp")} ${label("gear", "Tripod")}`, status: "todo" }
  ],
  sections: [{ id: "H1", name: "Open", firstSceneId: "r1" }, { id: "H2", name: "Close", firstSceneId: "r2" }],
  people: [{ id: "p1", name: "Ann" }],
  productionTags: [{ id: "t_mug", cat: "prop", name: "Mug", owner: "p1", notes: "", status: "needed" },
    { id: "t_lens", cat: "gear", name: "Lens", owner: "", notes: "", status: "needed" }, ...structuredClone(tags)]
});
const UNTAGGED = [{ id: "t_camera", cat: "gear", name: "Camera", owner: "p1", notes: "Serial 1234, insured", status: "have" },
  { id: "t_boom", cat: "gear", name: "Boom", owner: "", notes: "", status: "needed" }];

const ENGINES = [
  { name: "a solo script", start: () => { setSoloFormat4Enabled(true); }, check: () => { assert.ok(projectedSession() && !sharedSession()); } },
  { name: "a solo script on the old engine", start: () => { setSoloFormat4Enabled(false); }, check: () => { assert.ok(!projectedSession()); } },
  { name: "a shared script", shared: true, start: () => { setSoloFormat4Enabled(true); }, check: () => { assert.ok(sharedSession()); } }
];

async function open(t, engine, title = "Typing", tags = []) {
  engine.start();
  clearProductionSelection();
  adoptReplacement(migrateRows(script(title, tags)));
  t.mock.method(notices, "show", () => {});
  if (engine.shared) assert.deepEqual(await hook.enter(), { ok: true });
  t.after(() => {
    tagPanelState.setTagRenaming(null);
    tagPanelState.setTagAddingPerson(null);
    tagPanelState.setTagExpanded(null);
    document.activeElement?.blur?.();
    if (sharedSession()) hook.leave();
  });
  engine.check();
}

const production = group => key => {
  openProductionPanel();
  need(`#production-modes [data-group="${group}"]`).click();
  tagPanelState.setTagExpanded(key);
  renderProduction();
};
const gear = group => key => {
  openGearPanel();
  need(`#gear-modes [data-group="${group}"]`).click();
  tagPanelState.setTagExpanded(key);
  renderProduction();
};
const prep = key => {
  production("prep")(null);
  const context = () => [...document.querySelectorAll("#production-list .prep-resource")].find(el => el.getAttribute("data-key") === key);
  if (!context()) {
    for (const scene of document.querySelectorAll('#production-list [data-prep="scene"][aria-expanded="false"]')) scene.click();
    for (const beat of document.querySelectorAll('#production-list [data-prep="beat"][aria-expanded="false"]')) if (!context()) beat.click();
  }
  assert.ok(context(), "Scene prep shows " + key);
  if (!context().querySelector(".tag-notes-input")) context().querySelector('[data-prep="notes"]').click();
};

const PLACES = [
  { name: "Gear, List", scope: "#gear-list", items: ["gear lens", "gear tripod"], show: gear("flat") },
  { name: "Gear, By scene", scope: '#gear-list [data-scene-group=":scene:1"]', items: ["gear lens", "gear tripod"], show: gear("by-scene") },
  { name: "Production, Scene prep", scope: "#production-list", items: ["prop mug", "prop lamp"], show: prep },
  { name: "Production, Category", scope: "#production-list", items: ["prop mug", "prop lamp"], show: production("cat") },
  { name: "Production, Person", scope: "#production-list", items: ["prop mug", "prop lamp"], show: production("person") },
  { name: "Production, By scene", scope: '#production-list [data-scene-group=":scene:1"]', items: ["prop mug", "prop lamp"], show: production("by-scene") }
];

const boxAt = (place, kind, key) => need(`${place.scope} .tag-${kind}-input[data-key="${key}"]`);
const caret = box => [box.selectionStart, box.selectionEnd];
const stored = key => currentDocument().productionTags.find(tag => tag && `${tag.cat} ${tag.name.toLowerCase()}` === key);

// why: a browser tells the page that the focused box is leaving when a redraw takes it out, and jsdom does not
const markup = Object.getOwnPropertyDescriptor(window.Element.prototype, "innerHTML");
const tellLeaving = el => Object.defineProperty(el, "innerHTML", {
  get() { return markup.get.call(this); },
  set(html) {
    const active = document.activeElement;
    if (this.contains(active)) active.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
    markup.set.call(this, html);
  }
});
for (const list of ["production-list", "production-bulk", "gear-list"]) tellLeaving(document.getElementById(list));

function deleteItem(key) {
  const button = document.createElement("button");
  armDeleteTag(button, key);
  armDeleteTag(button, key);
}

function put(box, from, to = from) {
  box.focus();
  box.setSelectionRange(from, to);
}

function press(letter) {
  const box = document.activeElement;
  if (!box || !box.matches("input, textarea")) return;
  box.setRangeText(letter, box.selectionStart, box.selectionEnd, "end");
  box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: letter }));
}

async function type(text, between = () => {}) {
  for (const letter of text) {
    press(letter);
    between();
    await settle();
  }
}

for (const engine of ENGINES) for (const place of PLACES) for (const key of place.items) {
  test(`${place.name}: notes of ${key} typed letter by letter keep the cursor in ${engine.name}`, async t => {
    await open(t, engine);
    place.show(key);
    put(boxAt(place, "notes", key), 0);

    await type("ab cd ");
    assert.equal(stored(key)?.notes, "ab cd ", "every letter was stored");
    assert.equal(document.activeElement, boxAt(place, "notes", key));
    assert.deepEqual(caret(boxAt(place, "notes", key)), [6, 6]);

    put(boxAt(place, "notes", key), 2);
    await type("XY");
    assert.equal(stored(key).notes, "abXY cd ", "letters land in the middle, where the cursor is");
    assert.deepEqual(caret(boxAt(place, "notes", key)), [4, 4]);

    put(boxAt(place, "notes", key), 0, 2);
    await type("\nq");
    assert.equal(stored(key).notes, "\nqXY cd ");
    assert.equal(boxAt(place, "notes", key).value, "\nqXY cd ");
    assert.equal(document.activeElement, boxAt(place, "notes", key));
  });
}

const OPENERS = { person: key => { tagPanelState.setTagAddingPerson(key); renderProduction(); }, rename: key => { tagPanelState.setTagRenaming(key); renderProduction(); } };

for (const engine of ENGINES) for (const place of PLACES) for (const kind of ["person", "rename"]) {
  test(`${place.name}: a ${kind} box keeps its text and cursor while other items change in ${engine.name}`, async t => {
    await open(t, engine);
    const [key, other] = place.items;
    place.show(key);
    OPENERS[kind](key);
    const box = boxAt(place, kind, key);
    put(box, 0, box.value.length);
    await type("Cy D", () => { setTagStatus(other, null); });
    assert.equal(boxAt(place, kind, key).value, "Cy D");
    assert.equal(document.activeElement, boxAt(place, kind, key));
    put(boxAt(place, kind, key), 1);
    await type("oo", () => { setTagStatus(other, null); });
    assert.equal(boxAt(place, kind, key).value, "Cooy D");
    assert.deepEqual(caret(boxAt(place, kind, key)), [3, 3]);
  });
}

for (const engine of ENGINES) {
  test(`the bulk person box keeps its text and cursor while other items change in ${engine.name}`, async t => {
    await open(t, engine);
    production("cat")("prop mug");
    need('#production-list .tag-entity[data-key="prop mug"] .tag-entity-row').dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    need('[data-action="bulk-person-new"]').click();
    put(need("#bulk-person-input"), 0);
    await type("Cy", () => { setTagStatus("prop lamp", null); });
    assert.equal(need("#bulk-person-input").value, "Cy");
    assert.equal(document.activeElement, need("#bulk-person-input"));
  });

  test(`the Gear list box keeps its text and cursor while an item changes in ${engine.name}`, async t => {
    await open(t, engine);
    gear("flat")(null);
    const box = need("#gear-quickadd-input");
    assert.equal(box.value, "Lens\nTripod");
    put(box, 4);
    await type("es", () => { setTagStatus("gear tripod", null); });
    assert.equal(need("#gear-quickadd-input").value, "Lenses\nTripod");
    assert.equal(document.activeElement, need("#gear-quickadd-input"));
    assert.deepEqual(caret(need("#gear-quickadd-input")), [6, 6]);
  });

  test(`the Gear list box nobody has typed in follows the items in ${engine.name}`, async t => {
    await open(t, engine, "Typing", UNTAGGED);
    gear("flat")(null);
    const box = need("#gear-quickadd-input");
    assert.equal(box.value, "Boom\nCamera\nLens\nTripod");
    saveTagRename("gear camera", "Drone");
    await settle();
    assert.equal(box.value, "Boom\nDrone\nLens\nTripod");
    put(box, "Boom\nDr".length);
    deleteItem("gear boom");
    await settle();
    assert.equal(box.value, "Drone\nLens\nTripod", "with the cursor in it too");
    assert.deepEqual(caret(box), [2, 2], "and the cursor stays in its line");
  });

  test(`the Gear list box shows the next script's items when the cursor was left in it in ${engine.name}`, async t => {
    await open(t, engine, "Script A", UNTAGGED);
    gear("flat")(null);
    const box = need("#gear-quickadd-input");
    put(box, "Boom\nCam".length);
    if (engine.shared) hook.leave();
    adoptReplacement(migrateRows(script("Script B")));
    await settle();
    assert.equal(box.value, "Lens\nTripod");
  });

  test(`Update list changes only the lines the writer changed, not items changed meanwhile, in ${engine.name}`, async t => {
    await open(t, engine, "Typing", UNTAGGED);
    gear("flat")(null);
    const box = need("#gear-quickadd-input");
    put(box, box.value.length);
    await type("\nWarp");
    box.blur();
    saveTagRename("gear camera", "Camera B");
    deleteItem("gear boom");
    if (engine.shared) assert.equal(hook.nativePeer.registry({ kind: "create", collection: "tags", fields: { cat: "gear", name: "Slate" } }).kind, "written");
    await settle();
    assert.equal(box.value, "Boom\nCamera\nLens\nTripod\nWarp", "the typed list stays as it is");
    need("#gear-quickadd-save").click();
    await settle();
    const names = ["Camera B", "Lens", ...(engine.shared ? ["Slate"] : []), "Tripod", "Warp"];
    assert.equal(box.value, names.join("\n"));
    const { id, owner, notes, status } = stored("gear camera b");
    assert.deepEqual({ id, owner, notes, status }, { id: "t_camera", owner: "p1", notes: "Serial 1234, insured", status: "have" });
    assert.equal(stored("gear camera"), undefined);
    assert.equal(stored("gear boom"), undefined);

    put(box, 0, "Camera B\n".length);
    box.setRangeText("");
    box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    need("#gear-quickadd-save").click();
    await settle();
    assert.equal(stored("gear camera b"), undefined, "a line the writer takes out still deletes its item");
    assert.equal(box.value, names.slice(1).join("\n"));
  });

  test(`the panels do not take the cursor back from a writer who moved on in ${engine.name}`, async t => {
    await open(t, engine);
    production("cat")("prop mug");
    put(boxAt(PLACES[3], "notes", "prop mug"), 0);
    await type("ab");
    const cell = need('#rows .cell-editable[data-id="r1"][data-field="audioText"]');
    cell.focus();
    setTagStatus("prop lamp", null);
    renderProduction();
    await settle();
    assert.equal(document.activeElement, cell);
    assert.equal(boxAt(PLACES[3], "notes", "prop mug").value, "ab");
  });

  test(`Undo takes typed notes back out of the box and leaves the cursor in it in ${engine.name}`, async t => {
    await open(t, engine);
    production("person")("prop mug");
    put(boxAt(PLACES[4], "notes", "prop mug"), 0);
    await type("ab cd");
    for (const left of projectedSession() ? ["ab ", ""] : ["ab c", "ab ", "ab", "a", ""]) {
      notifiedUndo.undo();
      await settle();
      assert.equal(stored("prop mug").notes, left);
      assert.equal(boxAt(PLACES[4], "notes", "prop mug").value, left);
      assert.equal(document.activeElement, boxAt(PLACES[4], "notes", "prop mug"));
    }
  });
}

test("gear items a co-writer adds or renames never move the cursor in the Gear list box to another item", async t => {
  await open(t, ENGINES[2], "Typing", UNTAGGED);
  gear("flat")(null);
  const box = need("#gear-quickadd-input");
  const names = () => currentDocument().productionTags.filter(tag => tag?.cat === "gear").map(tag => tag.name).sort();
  const peer = async change => {
    assert.equal(hook.nativePeer.registry({ collection: "tags", ...change }).kind, "written");
    await settle();
  };
  const updateList = async () => { need("#gear-quickadd-save").click(); await settle(); };

  put(box, "Boom\nCamera".length);
  await peer({ kind: "create", fields: { cat: "gear", name: "Anvil" } });
  await peer({ kind: "create", fields: { cat: "gear", name: "Zoom" } });
  assert.equal(box.value, "Anvil\nBoom\nCamera\nLens\nTripod\nZoom");
  assert.deepEqual(caret(box), ["Anvil\nBoom\nCamera".length, "Anvil\nBoom\nCamera".length]);
  await type(" B");
  await updateList();
  assert.deepEqual(names(), ["Anvil", "Boom", "Camera B", "Lens", "Tripod", "Zoom"]);

  box.setSelectionRange("Anvil\nBoom\nCam".length, "Anvil\nBoom\nCamera".length, "backward");
  await peer({ kind: "create", fields: { cat: "gear", name: "Apple box" } });
  assert.equal(box.value, "Anvil\nApple box\nBoom\nCamera B\nLens\nTripod\nZoom");
  assert.equal(box.value.slice(...caret(box)), "era");
  assert.equal(box.selectionDirection, "backward");

  put(box, "Anvil\nApple box\nBoom".length);
  await peer({ kind: "set", ids: [stored("gear boom").id], fields: { name: "Pole" } });
  assert.equal(box.value, "Anvil\nApple box\nBoom\nCamera B\nLens\nTripod\nZoom", "a list without the cursor's own line waits");
  await type("s");
  await updateList();
  assert.deepEqual(names(), ["Anvil", "Apple box", "Booms", "Camera B", "Lens", "Pole", "Tripod", "Zoom"]);
  assert.equal(box.value, names().join("\n"));
});

for (const [kind, box, start] of [
  ["one item's", '#production-list .tag-person-input[data-key="prop mug"]', () => { need('#production-list [data-action="tag-person-new"][data-key="prop mug"]').click(); }],
  ["the bulk", "#bulk-person-input", () => {
    need('#production-list .tag-entity[data-key="prop mug"] .tag-entity-row').dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    need('[data-action="bulk-person-new"]').click();
  }]
]) test(`${kind} person box stays open while a co-writer types in the script`, async t => {
  await open(t, ENGINES[2]);
  production("cat")("prop mug");
  start();
  put(need(box), 0);
  const peer = () => { assert.equal(hook.nativePeer.type("r1", 0, "P").kind, "written"); };
  peer();
  await settle();
  assert.equal(document.activeElement, need(box), "before the first letter too");
  await type("Cyd", peer);
  assert.equal(need(box).value, "Cyd");
  assert.equal(document.activeElement, need(box));
  assert.deepEqual(caret(need(box)), [3, 3]);
});

test("the Visual box in the Write view keeps the cursor between the same letters while a co-writer types before it", async t => {
  await open(t, ENGINES[2]);
  writerControls().openWriter();
  t.after(() => { writerControls().closeWriter(); });
  writerControls().writerFlowControl().openVisual("r2");
  const cell = need(".wr-flow-visual-text");
  const place = (anchor, head = anchor) => {
    const a = posToDom(cell, anchor), h = posToDom(cell, head);
    window.getSelection().setBaseAndExtent(a.node, a.offset, h.node, h.offset);
  };
  const points = () => { const { anchor, head } = readSelection(cell, window.getSelection()); return [anchor, head]; };
  const peer = async text => {
    assert.equal(hook.nativePeer.type("r2", 0, text, "visualText").kind, "written");
    await settle();
  };
  cell.focus();
  place(1);
  await peer("PQ");
  assert.equal(cell.textContent.slice(0, 5), "PQB M");
  assert.deepEqual(points(), [3, 3]);
  place(3, 1);
  await peer("R");
  assert.deepEqual(points(), [4, 2], "a selection stays on the same letters, and keeps its direction");
  assert.equal(window.getSelection().toString(), "QB");
});

for (const engine of ENGINES.filter(engine => !engine.shared)) {
  test(`typed notes wait for a pause before the file is written, and leaving the box writes them at once, in ${engine.name}`, async t => {
    await open(t, engine);
    const file = createHeldFileHandle({ name: "Typing.splitpage", text: "" });
    setHome("file", { handle: file.handle, format: "splitpage", name: "Typing.splitpage" });
    confirmSavedNow();
    setAutoSaveEnabled(true);
    t.after(() => { autoSavePolicy().clear(); setAutoSaveEnabled(false); closeWorkspace(); });
    const card = (place, group) => () => { production(group)("prop mug"); return () => boxAt(place, "notes", "prop mug"); };
    const sidePanel = () => {
      openWorkspace("production", "items");
      openWorkspaceInspector("prop mug");
      tellLeaving(need("#workspace .tag-insp"));
      return () => need('#workspace .tag-insp [data-field="notes"]');
    };
    for (const show of [card(PLACES[3], "cat"), card(PLACES[4], "person"), sidePanel]) {
      const before = file.commits.length, box = show(), first = box();
      put(first, 0);
      for (const letter of "abc") {
        await type(letter);
        assert.equal(autoSavePolicy().pending(), true, "waiting after " + letter);
      }
      assert.equal(box() === first, show === sidePanel, "a card is drawn again meanwhile, and the item pane keeps its box");
      assert.equal(file.commits.length, before);
      box().blur();
      for (let i = 0; i < 200 && file.commits.length === before; i++) await settle();
      assert.equal(file.commits.length, before + 1);
      assert.equal(JSON.parse(new TextDecoder().decode(file.commits.at(-1).bytes)).productionTags[0].notes, stored("prop mug").notes);
    }
    assert.equal(stored("prop mug").notes, "abcabcabc");
  });

  test(`text typed in one script's boxes never reaches the next script in ${engine.name}`, async t => {
    await open(t, engine, "Script A");
    production("cat")("prop mug");
    OPENERS.person("prop mug");
    OPENERS.rename("prop mug");
    boxAt(PLACES[3], "person", "prop mug").value = "Cy";
    boxAt(PLACES[3], "rename", "prop mug").value = "Cup";
    openGearPanel();
    need("#gear-quickadd-input").value = "Drone";
    renderProduction();
    assert.equal(need("#gear-quickadd-input").value, "Drone");

    const next = script("Script B");
    next.productionTags.push({ id: "t_boom", cat: "gear", name: "Boom", owner: "", notes: "", status: "needed" });
    adoptReplacement(migrateRows(next));
    await settle();
    assert.equal(need("#gear-quickadd-input").value, "Boom\nLens\nTripod");
    openProductionPanel();
    for (const box of document.querySelectorAll("#production-panel .tag-person-input")) assert.equal(box.value, "");
    for (const box of document.querySelectorAll("#production-panel .tag-rename-input")) assert.equal(box.value, "Mug");
    assert.equal(document.querySelector("#production-panel .typed-unsaved, #gear-panel .typed-unsaved"), null);
  });

  test(`a person typed for items that are no longer selected leaves no unsaved text at the top of the list in ${engine.name}`, async t => {
    await open(t, engine);
    production("cat")("prop mug");
    need('#production-list .tag-entity[data-key="prop mug"] .tag-entity-row').dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    need('[data-action="bulk-person-new"]').click();
    need("#bulk-person-input").value = "Cy";
    clearProductionSelection();
    bulkAddPerson();
    renderProduction();
    assert.equal(document.querySelector("#production-panel .typed-unsaved"), null);
    assert.deepEqual(currentDocument().people.map(person => person.name), ["Ann"]);
  });

  test(`a box the writer closes drops its text and warns of nothing in ${engine.name}`, async t => {
    await open(t, engine);
    production("cat")("prop mug");
    OPENERS.person("prop mug");
    boxAt(PLACES[3], "person", "prop mug").value = "Cy";
    need('#production-list [data-action="tag-expand"][data-key="prop mug"]').click();
    assert.equal(document.querySelector("#production-panel .tag-person-input"), null);
    assert.equal(document.querySelector("#production-panel .typed-unsaved"), null);
    need('#production-list [data-action="tag-expand"][data-key="prop mug"]').click();
    need('#production-list [data-action="tag-person-new"][data-key="prop mug"]').click();
    assert.equal(boxAt(PLACES[3], "person", "prop mug").value, "");
    assert.equal(document.querySelector("#production-panel .typed-unsaved"), null);
    assert.equal(notices.show.mock.calls.some(call => call.arguments[1] === "warn"), false);
  });
}
