import assert from "node:assert/strict";
import { after } from "node:test";
import { bootApp, closeApp, until as poll } from "./_app-boot.mjs";
import { createHeldFileHandle } from "./_m4-matrix.mjs";
import { menuItem } from "./_row-menu.mjs";
import { REFRESH_TIMING } from "../application/session/effects.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { productionFootage } from "../bootstrap/wiring/broll.ts";
import { showFlowStep } from "../bootstrap/wiring/flow.ts";
import { setHome } from "../bootstrap/wiring/location-owner.ts";
import { clearProductionSelection } from "../bootstrap/wiring/production-editing-owners.ts";
import { writeOpenBoxes } from "../bootstrap/wiring/ports/open-boxes.ts";
import { posToDom } from "../features/common/cell-dom.ts";
import { historyOwner } from "../bootstrap/wiring/history.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { tagPanelState } from "../bootstrap/wiring/ports/production.ts";
import { closeWorkspace, openWorkspace, openWorkspaceInspector } from "../bootstrap/wiring/ports/workspace.ts";
import { autoSavePolicy, confirmSavedNow, saveBusy, setAutoSaveEnabled } from "../bootstrap/wiring/save-owners.ts";
import { adoptReplacement, currentDocument, projectedSession, sharedSession } from "../bootstrap/wiring/session-owner.ts";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { closeBrollPage, openBrollPanel } from "../features/broll/panel.ts";
import { openProductionPanel, renderProduction } from "../features/tags/panels.ts";

window.HTMLCanvasElement.prototype.getContext = () => null;
await bootApp(undefined, { onboarded: true });
after(closeApp);
after(() => { setSoloFormat4Enabled(null); });
export const hook = window.__sharedTest;
export const elsewhere = document.body.appendChild(document.createElement("button"));
let clock;
export async function openWithClock(t, engine, doc) {
  t.after(() => { clock?.reset(); clock = undefined; });
  // why: shared entry waits for a real timer before handing the script to the editor.
  const opened = await open(t, engine, doc);
  clock = t.mock.timers;
  clock.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  return opened;
}
async function pause(ms) {
  if (!clock) return new Promise(resolve => setTimeout(resolve, ms));
  if (ms > 1) await new Promise(resolve => window.requestAnimationFrame(resolve));
  // why: a single jump would start timers armed by an earlier callback at the end of the pause.
  for (let i = 0; i < ms; i++) {
    clock.tick(1);
    await new Promise(resolve => setImmediate(resolve));
  }
  await new Promise(resolve => window.requestAnimationFrame(resolve));
}
export const redrawn = () => pause(REFRESH_TIMING.idleMs + 20);
export const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
export const until = (done, what) => poll(done, what, 800, pause);
export const find = selector => document.querySelector(selector);
export const need = selector => { const el = find(selector); assert.ok(el, selector); return el; };
export const click = selector => need(selector).click();
export const label = (cat, name) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${name}</span>`;
export const script = title => ({ schema: 2, title, paragraphsDecided: true,
  rows: [
    { id: "r1", audioText: "One two three", visualText: `A ${label("prop", "Mug")} ${label("vfx", "Logo")}`, status: "todo", lengthSeconds: 5 },
    { id: "r2", audioText: "Four five six", visualText: '<span class="broll-key" data-broll-id="b2" contenteditable="false">B-roll:</span> Dock', status: "todo" }
  ],
  sections: [{ id: "H1", name: "Open", firstSceneId: "r1" }],
  people: [{ id: "p1", name: "Ann" }],
  productionTags: [{ id: "t_mug", cat: "prop", name: "Mug", owner: "", notes: "Blue", status: "needed" },
    { id: "t_lens", cat: "gear", name: "Lens", owner: "", notes: "", status: "needed" },
    { id: "t_logo", cat: "vfx", name: "Logo", owner: "", notes: "Blue", path: "old/logo.png", status: "needed" }],
  brollShots: [{ id: "b1", name: "City", origin: "list", status: "unshot", notes: "Blue", location: "Pier" }],
  packaging: { thumbnails: [{ id: "K1", imageRef: { sha256: "a".repeat(64), width: 4, height: 3, mime: "image/png" }, name: "Cover", note: "Blue" }],
    titles: [{ id: "T1", text: "Best mugs" }], pairs: [] }
});
export const ENGINES = [
  { name: "a solo script", start: () => { setSoloFormat4Enabled(true); }, check: () => { assert.ok(projectedSession() && !sharedSession()); } },
  { name: "a solo script on the old engine", start: () => { setSoloFormat4Enabled(false); }, check: () => { assert.ok(!projectedSession()); } },
  { name: "a shared script", shared: true, start: () => { setSoloFormat4Enabled(true); }, check: () => { assert.ok(sharedSession()); } }
];
export const SHARED = ENGINES[2];
export const SOLO = ENGINES.filter(engine => !engine.shared);
export async function open(t, engine, doc = script("Open boxes")) {
  engine.start();
  clearProductionSelection();
  adoptReplacement(migrateRows(doc));
  const show = t.mock.method(notices, "show", () => {});
  if (engine.shared) assert.deepEqual(await hook.enter(), { ok: true });
  engine.check();
  let file = null;
  if (!engine.shared) {
    file = createHeldFileHandle({ name: "Boxes.splitpage", text: "" });
    setHome("file", { handle: file.handle, format: "splitpage", name: "Boxes.splitpage" });
    confirmSavedNow();
    setAutoSaveEnabled(true);
  }
  const timing = autoSavePolicy().timing, { idle, max } = timing;
  t.after(async () => {
    Object.assign(timing, { idle, max });
    autoSavePolicy().clear();
    if (!engine.shared) setAutoSaveEnabled(false);
    tagPanelState.setTagRenaming(null);
    tagPanelState.setTagAddingPerson(null);
    tagPanelState.setTagExpanded(null);
    document.activeElement?.blur?.();
    closeBrollPage();
    closeWorkspace();
    showFlowStep("split");
    if (sharedSession()) { hook.leave(); await settle(); }
    setHome("none");
    adoptReplacement(migrateRows({ title: "Between", rows: [{ id: "z" }] }));
    confirmSavedNow();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  return { file, show, timing };
}
export function press(key, init = {}) {
  const target = document.activeElement ?? document.body;
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}
export const ctrlS = () => press("s", { ctrlKey: true, code: "KeyS" });
export function pressEnter(selector) {
  const { form } = need(selector);
  if (!press("Enter").defaultPrevented) form?.requestSubmit();
}
export function put(box, from = box.value.length, to = from) {
  box.focus();
  box.setSelectionRange(from, to);
}
export function type(text) {
  for (const letter of text) {
    const box = document.activeElement;
    assert.ok(box?.matches("input, textarea"), "typing goes into a box, not " + box?.outerHTML?.slice(0, 80));
    box.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: letter }));
    box.setRangeText(letter, box.selectionStart, box.selectionEnd, "end");
    box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: letter }));
  }
}
export function eraseTo(text) {
  const box = document.activeElement, inputType = "deleteContentBackward";
  while (box.value.length > text.length) {
    const before = box.value;
    box.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType }));
    box.setRangeText("", box.value.length - 1, box.value.length, "end");
    box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType }));
    if (box.value.length >= before.length) return;
  }
}
export const tagOf = (doc, id) => doc.productionTags.find(tag => tag?.id === id);
export const shotOf = (doc, id = "b1") => doc.brollShots.find(shot => shot.id === id);
export const scriptShot = doc => doc.rows[1].visualText.replace(/<[^>]*>/g, "").replace("B-roll:", "").trim();
export const names = list => list.map(item => item.name);
export const production = key => { openProductionPanel(); click('#production-modes [data-group="cat"]'); tagPanelState.setTagExpanded(key); renderProduction(); };
const brollInspector = () => { openWorkspace("production", "broll"); openWorkspaceInspector("b1"); };
export const packaging = async () => { showFlowStep("packaging"); await settle(); need("#workspace .pk-board"); };
export const NOTES = [
  { name: "the B-roll sheet Notes", keepsBoth: true, box: '#workspace .broll-sheet-notes-input[data-id="b1"]', show: () => { openWorkspace("production", "broll"); },
    read: doc => shotOf(doc).notes, peer: text => hook.nativePeer.registry({ kind: "set", collection: "shots", ids: ["b1"], fields: { notes: text } }), escape: true },
  { name: "the B-roll side panel Notes", keepsBoth: true, box: "#workspace .broll-insp-notes", show: brollInspector,
    read: doc => shotOf(doc).notes, peer: text => hook.nativePeer.registry({ kind: "set", collection: "shots", ids: ["b1"], fields: { notes: text } }) },
  { name: "the B-roll list Note", keepsBoth: true, box: '#broll-panel .broll-notes-input[data-id="b1"]', show: () => { openBrollPanel(); productionFootage.open("b1"); },
    read: doc => shotOf(doc).notes, peer: text => hook.nativePeer.registry({ kind: "set", collection: "shots", ids: ["b1"], fields: { notes: text } }) },
  { name: "the thumbnail note", box: '#workspace .pk-tile[data-id="K1"] .pk-tile-note', show: packaging, keepsBoth: true,
    read: doc => doc.packaging.thumbnails[0].note, peer: text => hook.nativePeer.packaging({ kind: "thumbnailNote", id: "K1", note: text }) }
];
export const NAMES = [
  { name: "the B-roll side panel shot name", box: "#workspace .broll-insp-rename-input", enter: true, start: "City", empty: "City",
    show: () => { brollInspector(); click('#workspace [data-act="rename"]'); }, read: doc => shotOf(doc).name },
  { name: "the B-roll list location", box: '#broll-panel .broll-loc-input[data-id="b1"]', enter: true, start: "Pier", empty: "",
    show: () => { openBrollPanel(); productionFootage.open("b1"); click('#broll-panel [data-action="broll-loc-edit"][data-id="b1"]'); }, read: doc => shotOf(doc).location ?? "" },
  { name: "the B-roll side panel name of a shot in the script", box: "#workspace .broll-insp-rename-input", enter: true, start: "Dock", empty: "Dock",
    show: () => { openWorkspace("production", "broll"); openWorkspaceInspector("b2"); click('#workspace [data-act="rename"]'); }, read: scriptShot },
  { name: "the B-roll list name of a shot in the script", box: '#broll-panel .broll-rename-input[data-id="b2"]', enter: true, start: "Dock", empty: "Dock",
    show: () => { openBrollPanel(); productionFootage.open("b2"); click('#broll-panel [data-action="broll-menu"][data-id="b2"]'); click('#broll-panel [data-action="broll-rename"][data-id="b2"]'); }, read: scriptShot },
  { name: "the tag side panel name", box: '#workspace .tag-insp [data-field="rename"]', enter: true, start: "Lens", empty: "Lens",
    show: () => { openWorkspace("production", "items"); openWorkspaceInspector("gear lens"); click('#workspace .tag-insp [data-act="rename"]'); }, read: doc => tagOf(doc, "t_lens").name },
  { name: "the Production item name", box: "#production-list .tag-rename-input", enter: true, start: "Lens", empty: "Lens",
    show: () => { production("gear lens"); tagPanelState.setTagRenaming("gear lens"); renderProduction(); }, read: doc => tagOf(doc, "t_lens").name },
  { name: "the scene name", box: '#rows [data-section-id="H1"] .section-rename input', start: "Open", empty: "Open",
    show: () => { click('#rows [data-section-id="H1"] .section-name'); }, read: doc => doc.sections[0].name },
  { name: "the packaging title", box: '#workspace .pk-title[data-id="T1"] .pk-title-text', start: "Best mugs", empty: "Best mugs",
    show: packaging, read: doc => doc.packaging.titles[0].text },
  { name: "the thumbnail name", box: '#workspace .pk-tile[data-id="K1"] .pk-tile-name', start: "Cover", empty: "",
    show: packaging, read: doc => doc.packaging.thumbnails[0].name }
];
export const ADDS = [
  { name: "the B-roll sheet new shot", box: "#workspace .broll-sheet-add-input",
    show: () => { openWorkspace("production", "broll"); click("#workspace .broll-sheet-add"); }, read: doc => names(doc.brollShots), had: ["City", "Dock"] },
  { name: "the B-roll side panel new prop", record: true, box: "#workspace .broll-insp-prop-input", show: brollInspector, read: doc => names(shotOf(doc).props ?? []), had: [] },
  { name: "the B-roll list new shot", box: "#broll-add-input", show: () => { openBrollPanel(); }, read: doc => names(doc.brollShots), had: ["City", "Dock"] },
  { name: "the B-roll list new prop", record: true, box: '#broll-panel .broll-prop-input[data-id="b1"]', show: () => { openBrollPanel(); productionFootage.open("b1"); }, read: doc => names(shotOf(doc).props ?? []), had: [] },
  { name: "the Production new person", box: '#production-list .tag-person-input[data-key="prop mug"]',
    show: () => { production("prop mug"); click('#production-list [data-action="tag-person-new"][data-key="prop mug"]'); }, read: doc => names(doc.people), had: ["Ann"] },
  { name: "the Crew new person", box: "#workspace .sheet-person-name",
    show: () => { openWorkspace("production", "people"); click('#workspace [data-add="start"]'); }, read: doc => names(doc.people), had: ["Ann"] },
  { name: "the Overview new crew member", box: "#workspace [data-ov-crew-form] .sheet-person-name",
    show: () => { openWorkspace("production", "overview"); click('#workspace [data-ov-crew="start"]'); }, read: doc => names(doc.people), had: ["Ann"] },
  { name: "the Packing new item", record: true, box: "#workspace .sheet-add-name",
    show: () => { openWorkspace("production", "packing"); click('#workspace [data-add="start"]'); }, read: doc => names(doc.productionTags.filter(tag => tag.cat === "gear")), had: ["Lens"] },
  { name: "the Post new item", record: true, box: "#workspace .sheet-add-name",
    show: () => { openWorkspace("post", "assets"); click('#workspace [data-add="start"]'); }, read: doc => names(doc.productionTags.filter(tag => tag.cat === "vfx")), had: ["Logo"] },
  { name: "the packaging new title", box: "#workspace .pk-title-input", show: packaging, read: doc => doc.packaging.titles.map(title => title.text), had: ["Best mugs"] }
];
export const saved = file => JSON.parse(new TextDecoder().decode(file.commits.at(-1).bytes));
export const headerSays = () => need("#btn-save").getAttribute("data-status");
export async function saveWith(opened, engine, act) {
  const before = opened.file?.commits.length;
  assert.equal(act().defaultPrevented, true, "the app took the Save key");
  if (engine.shared) { await settle(); return; }
  await until(() => opened.file.commits.length > before && !saveBusy(), "the file was written");
  await settle();
}
export const box = name => [...NOTES, ...NAMES, ...ADDS].find(c => c.name === name);
export const holds = (c, value) => Array.isArray(value) ? value.includes("Zed") : value.endsWith("Zed");
export async function chosenVersion() {
  const ticket = historyOwner().captureSnapshot("The chosen version", currentDocument(), { allowSeedSkip: false });
  assert.equal((await ticket.done).stored, true);
  return ticket.id;
}
export const FIELDS = [...NOTES, box("the packaging title"), box("the thumbnail name"),
  { name: "the tag side panel Notes", box: '#workspace .tag-insp [data-field="notes"]', live: true, read: doc => tagOf(doc, "t_logo").notes,
    show: () => { openWorkspace("post", "assets"); openWorkspaceInspector("vfx logo"); }, peer: text => hook.nativePeer.registry({ kind: "set", collection: "tags", ids: ["t_logo"], fields: { notes: text } }) },
  { name: "the tag side panel File path", box: '#workspace .tag-insp [data-field="path"]', live: true, read: doc => tagOf(doc, "t_logo").path,
    show: () => { openWorkspace("post", "assets"); openWorkspaceInspector("vfx logo"); }, peer: text => hook.nativePeer.registry({ kind: "set", collection: "tags", ids: ["t_logo"], fields: { path: text } }) },
  { name: "the Production item Notes", box: '#production-list .tag-notes-input[data-key="prop mug"]', live: true, read: doc => tagOf(doc, "t_mug").notes,
    show: () => { production("prop mug"); }, peer: text => hook.nativePeer.registry({ kind: "set", collection: "tags", ids: ["t_mug"], fields: { notes: text } }) }
].map(c => ({
  peer: c.box.includes("pk-title-text") ? text => hook.nativePeer.packaging({ kind: "editTitle", id: "T1", text })
    : text => hook.nativePeer.packaging({ kind: "renameThumbnail", id: "K1", name: text }),
  ...c
}));
export const nextTurn = async () => { await settle(); await pause(5); };
export const content = () => JSON.stringify({ ...currentDocument(), rev: 0, lastEditedBy: "", lastEditedAt: "" });
export async function saveNow(opened) {
  ctrlS();
  if (opened.file) await until(() => !saveBusy(), "saved");
  await nextTurn();
}
export const byX = () => { click('#workspace [aria-label="Close inspector"]'); };
export const panelX = id => () => { click("#" + id + "-close"); };
export const peerSet = (collection, id, fields) => { assert.equal(hook.nativePeer.registry({ kind: "set", collection, ids: [id], fields }).kind, "written"); };
export const scriptShotName = text => {
  const now = scriptShot(currentDocument());
  assert.equal(hook.nativePeer.delete("r2", 2, 2 + now.length, "visualText").kind, "written");
  assert.equal(hook.nativePeer.type("r2", 2, text, "visualText").kind, "written");
};
export const PEER_NAMES = [
  ["the B-roll side panel shot name", text => { peerSet("shots", "b1", { name: text }); }],
  ["the B-roll list location", text => { peerSet("shots", "b1", { location: text }); }],
  ["the B-roll side panel name of a shot in the script", scriptShotName], ["the B-roll list name of a shot in the script", scriptShotName],
  ["the tag side panel name", text => { peerSet("tags", "t_lens", { name: text }); }],
  ["the Production item name", text => { peerSet("tags", "t_lens", { name: text }); }]
].map(([name, peer]) => ({ ...box(name), peer, named: true }));
export const twins = () => {
  const made = script("Open boxes");
  made.rows[0].visualText += " " + label("prop", "Mugshot");
  made.productionTags.push({ id: "t_shot", cat: "prop", name: "Mugshot", owner: "", notes: "Photo", status: "have" },
    { id: "t_cap", cat: "gear", name: "Lens cap", owner: "", notes: "Black", status: "have" });
  return made;
};
export function growLine(row = "r2") {
  const cell = need(`#rows .cell-editable[data-id="${row}"][data-field="visualText"]`);
  cell.focus();
  const { node, offset } = posToDom(cell, cell.textContent.length), data = " " + "g".repeat(220);
  document.getSelection().setBaseAndExtent(node, offset, node, offset);
  const range = document.getSelection().getRangeAt(0).cloneRange();
  const before = new window.InputEvent("beforeinput", { inputType: "insertText", data, bubbles: true, cancelable: true });
  Object.defineProperty(before, "getTargetRanges", { value: () => [range.cloneRange()] });
  if (!cell.dispatchEvent(before)) return;
  range.insertNode(document.createTextNode(data));
  cell.dispatchEvent(new window.InputEvent("input", { inputType: "insertText", data, bubbles: true }));
}
export const ITEMS = [{ id: "t_cap", key: "gear lens cap", name: "Lens cap", typed: "Lens" }, { id: "t_shot", key: "prop mugshot", name: "Mugshot", typed: "Mug" }];
export const SHOTS = [{ id: "b2", row: "r2", name: "Dock", typed: "Zed" }, { id: "b3", row: "r3", name: "Harbour", typed: "Yam" }];
const itemPlace = {
  things: ITEMS, refuse: () => {},
  remove: ({ key }) => { production(key); for (let i = 0; i < 2; i++) click(`#production-list .tag-entity[data-key="${key}"] [data-action="tag-delete"]`); },
  peerRemove: ({ id }) => { assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "tags", ids: [id] }).kind, "written"); }
};
const shotPlace = {
  things: SHOTS, refuse: ({ row }) => { growLine(row); },
  remove: async ({ id, row }) => {
    for (let i = 0; i < 2; i++) menuItem(row, "delete-row")?.click();
    await redrawn();
    openBrollPanel();
    productionFootage.open(id);
    click(`#broll-panel [data-action="broll-menu"][data-id="${id}"]`);
    for (let i = 0; i < 2 && find(`#broll-panel [data-action="broll-delete"][data-id="${id}"]`); i++) click(`#broll-panel [data-action="broll-delete"][data-id="${id}"]`);
  },
  peerRemove: ({ id, row }) => {
    assert.equal(hook.nativePeer.removeBeat(row).kind, "written");
    assert.equal(hook.nativePeer.registry({ kind: "remove", collection: "shots", ids: [id] }).kind, "written");
  }
};
export const HELD_PLACES = [
  { ...itemPlace, name: "the item side panel", box: () => '#workspace .tag-insp [data-field="rename"]',
    show: ({ key }) => { openWorkspace("production", "items"); openWorkspaceInspector(key); }, rename: () => { click('#workspace .tag-insp [data-act="rename"]'); } },
  { ...itemPlace, name: "the Production panel", list: "#production-list", showList: () => { production(null); }, box: ({ key }) => `#production-list .tag-rename-input[data-key="${key}"]`,
    show: ({ key }) => { production(key); }, rename: ({ key }) => { tagPanelState.setTagRenaming(key); renderProduction(); } },
  { ...shotPlace, name: "the B-roll side panel", list: "#workspace .broll-sheet", showList: () => { openWorkspace("production", "broll"); }, box: () => "#workspace .broll-insp-rename-input",
    show: ({ id }) => { openWorkspace("production", "broll"); openWorkspaceInspector(id); }, rename: () => { click('#workspace [data-act="rename"]'); } },
  { ...shotPlace, name: "the B-roll list", list: "#broll-list", showList: () => { openBrollPanel(); }, box: ({ id }) => `#broll-panel .broll-rename-input[data-id="${id}"]`,
    show: ({ id }) => { openBrollPanel(); productionFootage.open(id); },
    rename: ({ id }) => { click(`#broll-panel [data-action="broll-menu"][data-id="${id}"]`); click(`#broll-panel [data-action="broll-rename"][data-id="${id}"]`); } }
];
export async function leaveRefused(place, thing) {
  place.show(thing);
  place.rename(thing);
  place.refuse(thing);
  await redrawn();
  put(need(place.box(thing)));
  need(place.box(thing)).select();
  type(thing.typed);
  if (place.things === SHOTS) pressEnter(place.box(thing));
  else writeOpenBoxes();
  await settle();
  assert.equal(need(place.box(thing)).value, thing.typed, "refused, and still in its box");
}
