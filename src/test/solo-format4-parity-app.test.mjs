import assert from "node:assert/strict";
import { after, test } from "node:test";
import { restoreDesktop, useDesktopForTest } from "../adapters/desktop/desktop-port.ts";
import { currentWhoList } from "../bootstrap/wiring/who-list.ts";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { menuItem } from "./_row-menu.mjs";
import { createHeldFetch } from "./_m4-matrix.mjs";
import { testOnBothEditors } from "./_m4-solo.mjs";
import { checkRowsReference } from "./_rows-reference.mjs";
import { openSolo, splitCell, textOf, typeAt } from "./_solo-format4.mjs";
import { importRowsCommand } from "../application/commands/import-rows.ts";
import { REFRESH_TIMING } from "../application/session/effects.ts";
import { addGalleryVideo, rowSlots } from "../core/document/gallery.ts";
import { beatPos } from "../core/flow/flow.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { setBeatFilmed } from "../bootstrap/wiring/beat-status.ts";
import { cellEditing } from "../bootstrap/wiring/editor-owners.ts";
import { setHideShotBeats } from "../bootstrap/wiring/hide-shot.ts";
import { soloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { showFlowStep } from "../bootstrap/wiring/flow.ts";
import { notices } from "../bootstrap/wiring/ports/effects.ts";
import { pictures } from "../bootstrap/wiring/ports/pictures.ts";
import { archiveBeat, handleImageFile, moveRow, removeImage, showArchive } from "../bootstrap/wiring/rows.ts";
import { currentDocument, onRefresh, projectedSession, runCommand, sessionStamps } from "../bootstrap/wiring/session-owner.ts";
import { settleBeforeCapture } from "../bootstrap/wiring/settle-document-input.ts";
import { promptForTarget, promptForWpm } from "../bootstrap/wiring/title-chrome.ts";
import { breakUndoGroup, sharedUndoRoute, undoOwner } from "../bootstrap/wiring/undo.ts";
import { writerControls } from "../bootstrap/wiring/writer.ts";
import { BEATS_MIME, buildBeatPayload } from "../features/clipboard/beat-clip.ts";
import { deleteSelectedBeats, moveSelectedBeats, newScriptFromSelection, pasteBeatsAt } from "../features/clipboard/beat-select.ts";
import { armDeleteComment, openCommentsPanel, postReply, setCommentAssignee, toggleReplyComposer, toggleResolve } from "../features/comments/comments.ts";
import { setCellSelection } from "../features/common/cell-selection.ts";
import { closeFindBar, findQueryChanged, openBulkTag, openFindBar, pickBulkTagCat, replaceAll, runBulkTag } from "../features/find/find.ts";
import { setBeatLength } from "../features/rows/read-time.ts";
import { closeGalleryOverlay, openGalleryOverlay } from "../features/gallery/overlay.ts";
import { openBrollPanel } from "../features/broll/panel.ts";
import { addPersonForTag, addTagItem, applyGearQuickAdd, armDeleteTag, armPersonDelete, armRemoveTag, bulkDeleteSelected, bulkSetOwner, bulkSetStatus,
  openGearPanel, openProductionPanel, saveTagRename, setTagNotes, setTagOwner, setTagPath, setTagStatus, tagAllMentions, toggleCardSelection } from "../features/tags/panels.ts";
import { findOrAddPerson, registerProductionTag, tagEveryMention, tagOneOccurrence } from "../features/tags/production-tags.ts";

window.Element.prototype.scrollBy = () => {};
window.Element.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
window.scrollTo = () => {};
window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
window.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new window.Event("close")); };
localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const REFUSALS = [/not available in a shared session/i, /not available here yet/i, /native-command-unavailable/, /legacy session only/];
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const $ = selector => { const found = document.querySelector(selector); assert.ok(found, selector); return found; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const ref = letter => ({ sha256: letter.repeat(64), width: 10, height: 10, mime: "image/png" });
const tagged = (cat, name, words = name) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${words}</span>`;

const SOURCE = {
  schema: 5, title: "Harbour", paragraphsDecided: true, wordsPerMinute: 150,
  rows: [
    { id: "r1", audioText: 'Alpha <span class="cmt-anchor" data-cmt="c1">one</span> here', visualText: "Wide mug shot", status: "todo", paragraphStart: true,
      imageRef: ref("a"), imageName: "One", moreImages: [{ imageRef: ref("b"), name: "Two" }] },
    { id: "r2", audioText: "Beta two", visualText: "Close on " + tagged("prop", "Mug"), status: "todo", paragraphStart: true },
    { id: "r3", audioText: "Gamma three", visualText: "Another mug", status: "todo", paragraphStart: true },
    { id: "r4", audioText: "Delta four", visualText: "", status: "todo", paragraphStart: true }
  ],
  sections: [{ id: "s1", name: "Start", firstSceneId: "r1" }, { id: "s2", name: "Later", firstSceneId: "r3" }],
  comments: [{ id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", quotedText: "one", author: "Ann", body: "Why?",
    createdAt: "2026-01-01T00:00:00.000Z", resolved: false, resolvedAt: null, resolvedBy: null, replies: [] }],
  people: [{ id: "p1", name: "Ann" }, { id: "p2", name: "Bob" }],
  productionTags: [{ id: "t_1okou1ndmeusp", cat: "prop", name: "Mug", owner: "", notes: "", status: "needed" },
    { id: "t_i9fk0si5uyzl", cat: "gear", name: "Drone", owner: "p1", notes: "", status: "needed" }],
  brollShots: [{ id: "b1", name: "City", desc: "", status: "unshot", reshoot: false, notes: "", owner: "", audioRef: "", location: "", props: [], origin: "list" }]
};

const SCRIPTED_SHOT = {
  rows: SOURCE.rows.map(row => row.id === "r4" ? { ...row, visualText: '<span class="broll-key" data-broll-id="bs1" contenteditable="false">B-roll:</span> Wide' } : row),
  brollShots: [{ ...SOURCE.brollShots[0], id: "bs1", name: "Wide", origin: "script" }]
};

const UNMERGED_MUG = {
  productionTags: [{ ...SOURCE.productionTags[0], owner: "p1", notes: "Blue one",
    unmergedEdits: [{ field: "notes", value: "Red one" }, { field: "owner", value: "p2" }] }, SOURCE.productionTags[1]]
};

function unmergedLeft(fields) {
  assert.deepEqual((currentDocument().productionTags.find(tag => tag.name === "Mug").unmergedEdits ?? []).map(edit => edit.field), fields);
}

const UNMERGED_GLASS = {
  productionTags: [{ ...SOURCE.productionTags[0], notes: "Blue one", unmergedEdits: [{ field: "notes", value: "Red one" }] },
    { id: "t_glass", cat: "prop", name: "Glass", unmergedEdits: [{ field: "notes", value: "Green one" }] }]
};

const PATHS_TO_MERGE = {
  rows: SOURCE.rows.map(row => row.id === "r3" ? { ...row, visualText: tagged("sound", "Rain", "soft taps") } : row),
  productionTags: [{ ...SOURCE.productionTags[0], path: "D:/props/mug.pdf" }, { id: "t_glass", cat: "prop", name: "Glass" },
    { id: "t_rain", cat: "sound", name: "Rain", path: "D:/sounds/rain.wav" }, { id: "t_storm", cat: "sound", name: "Storm" }]
};

function mergedPath(name) {
  const kept = currentDocument().productionTags.find(tag => tag.name === name);
  assert.equal(kept.path, name === "Glass" ? "D:/props/mug.pdf" : "D:/sounds/rain.wav");
}

function titleOriginStays(solo, legacy) {
  assert.equal(legacy.titleOrigin, "user");
  assert.notEqual(solo.titleOrigin, "user");
  solo.titleOrigin = legacy.titleOrigin;
}

function deletedCommentMarkClears(solo, legacy) {
  assert.equal(solo.rows[0].audioText, "Alpha one here");
  assert.equal(legacy.rows[0].audioText, "Alpha one here");
}

const VOLATILE = new Set(["updatedAt", "updatedBy", "createdAt", "resolvedAt", "resolvedBy", "rev", "docId", "lastEditedAt", "lastEditedBy", "personColors", "titleVersion"]);

function shape() {
  const ids = new Map(), counts = {};
  const name = (kind, value) => {
    if (typeof value !== "string" || !value) return value;
    if (!ids.has(value)) ids.set(value, kind + (counts[kind] = (counts[kind] ?? 0) + 1));
    return ids.get(value);
  };
  const doc = JSON.parse(JSON.stringify(currentDocument()));
  for (const [kind, list] of Object.entries({ row: doc.rows, scene: doc.sections, comment: doc.comments, person: doc.people, tag: doc.productionTags, shot: doc.brollShots,
    thumb: doc.packaging?.thumbnails, title: doc.packaging?.titles, pair: doc.packaging?.pairs })) for (const item of list ?? []) name(kind, item?.id);
  for (const comment of doc.comments) for (const reply of comment.replies ?? []) name("reply", reply.id);
  const clean = value => {
    if (Array.isArray(value)) return value.map(clean);
    if (typeof value === "string") {
      let text = value;
      for (const [id, label] of ids) text = text === id ? label : text.replaceAll(`"${id}"`, `"${label}"`);
      return text;
    }
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.keys(value).filter(key => !VOLATILE.has(key)).sort()
      .map(key => [key, clean(value[key])]).filter(([, item]) => item !== null && item !== "" && !(Array.isArray(item) && !item.length)));
  };
  for (const row of doc.rows) row.status ||= "todo";
  return clean(doc);
}

async function settled() {
  for (let round = 0; round < 3; round++) {
    if (projectedSession()) settleBeforeCapture();
    else undoOwner().flush();
    await tick();
  }
}

const select = (id, field, from, to) => { const cell = splitCell(id, field); cell.focus(); setCellSelection(cell, from, to); return cell; };
const key = (target, name, modifiers = {}) => target.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...modifiers }));
const toolbar = (cell, cmd) => cell.closest(".field-wrap").querySelector(`[data-cmd="${cmd}"]`);
const twice = (arm, ...args) => { const button = document.createElement("button"); arm(button, ...args); arm(button, ...args); };
const rowButton = (id, action) => $(`#rows .row[data-id="${id}"] [data-action="${action}"]`);
const beats = ids => window.__sceneSelectTest.select(ids[0], ids.at(-1));
const clipboard = (data = {}) => ({ data, getData: type => data[type] ?? "", setData: (type, value) => { data[type] = value; }, types: Object.keys(data), files: [], items: [] });
const clipEvent = (type, target, clipboardData) => {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: clipboardData });
  target.dispatchEvent(event);
  return event;
};
const fill = (box, value, type = "input") => { box.focus(); box.value = value; box.dispatchEvent(new window.Event(type, { bubbles: true })); };
const until = async (done, what) => { for (let round = 0; round < 80 && !done(); round++) await tick(); assert.ok(done(), what); };

function writer() {
  const controls = writerControls();
  controls.openWriter();
  const root = $("#writer-doc");
  root.focus();
  return { root, place: (id, from, to = from) => {
    controls.writerFlowControl().place({ anchor: beatPos(id, from), head: beatPos(id, to) });
    document.dispatchEvent(new window.Event("selectionchange"));
  } };
}

function postComment(text) {
  const name = $("#comment-name");
  if (!name.readOnly) name.value = "Ann";
  $("#comment-body-editable").textContent = text;
  $("#comment-post").click();
}

function scene(id, action) { $(`#rows .section-header[data-section-id="${id}"] [data-section-action="${action}"]`).click(); }
function nameScene(name) { const input = $("#rows .section-rename input"); input.value = name; input.form.requestSubmit(); }

function find(words, replacement = "") {
  openFindBar();
  $("#find-input").value = words;
  $("#replace-input").value = replacement;
  findQueryChanged();
}

const broll = {
  open: (id = "b1") => { openBrollPanel(); if (!document.querySelector(`#broll-list .broll-card[data-id="${id}"]`)) broll.press("expand", id); },
  press: (action, id = "b1") => $(`#broll-list [data-action="broll-${action}"][data-id="${id}"]`).click(),
  enter: (box, value, id = "b1") => { const input = $(`#broll-list .broll-${box}-input[data-id="${id}"]`); input.focus(); input.value = value; key(input, "Enter"); }
};

function decodePictures(t) {
  const real = globalThis.Image;
  globalThis.Image = class { width = 1; height = 1; set src(value) { if (value) queueMicrotask(() => this.onload()); } };
  t.after(() => { globalThis.Image = real; });
  t.mock.method(window.HTMLCanvasElement.prototype, "getContext", () => ({ drawImage() {}, clearRect() {}, save() {}, restore() {} }));
  t.mock.method(window.HTMLCanvasElement.prototype, "toDataURL", () => PNG);
  t.mock.method(pictures, "isDurable", () => true);
  t.mock.method(pictures, "persist", async () => []);
}
const file = name => new window.File(["x"], name, { type: "image/png" });

async function packaging() {
  showFlowStep("packaging");
  await until(() => document.querySelector("#workspace .pk-board"), "Packaging opened");
}
const packTitle = text => { const input = $("#workspace .pk-title-input"); fill(input, text); key(input, "Enter"); };

const PATHS = {
  "Split narration typing": () => typeAt(splitCell("r2"), 4, " typed"),
  "Split visual typing": () => typeAt(splitCell("r1", "visualText"), 4, " open"),
  "bold with the keyboard": () => key(select("r2", "audioText", 0, 4), "b", { ctrlKey: true }),
  "italic with the keyboard": () => key(select("r2", "audioText", 0, 4), "i", { ctrlKey: true }),
  "underline with the keyboard": () => key(select("r2", "audioText", 0, 4), "u", { ctrlKey: true }),
  "bold with the toolbar": () => { const cell = select("r2", "audioText", 0, 4); toolbar(cell, "bold").click(); },
  "highlight with the toolbar": () => { const cell = select("r2", "audioText", 0, 4); toolbar(cell, "highlight").click(); },
  "a link": () => {
    const cell = select("r2", "audioText", 0, 4), wrap = cell.closest(".field-wrap");
    toolbar(cell, "link").click();
    wrap.querySelector(".link-popover input").value = "https://example.test/page";
    wrap.querySelector('[data-action="link-confirm"]').click();
  },
  "a line break": () => key(select("r2", "audioText", 4, 4), "Enter", { shiftKey: true }),
  "adding a beat from the menu": () => menuItem("r2", "insert-below").click(),
  "adding a beat from the bar": () => $(".add-row-bar [data-action=add-row]").click(),
  "adding a beat with the keyboard": () => key(select("r2", "audioText", 8, 8), "Enter", { ctrlKey: true }),
  "splitting narration": () => key(select("r2", "audioText", 4, 4), "Enter", { altKey: true }),
  "splitting a visual": () => key(select("r3", "visualText", 7, 7), "Enter", { altKey: true }),
  "swapping with Alt+Up": () => key(select("r2", "audioText", 0, 0), "ArrowUp", { altKey: true }),
  "swapping with Alt+Down": () => key(select("r3", "audioText", 0, 0), "ArrowDown", { altKey: true }),
  "moving a beat from the menu": () => menuItem("r1", "move-down").click(),
  "moving a beat": () => moveRow("r4", -1),
  "dragging one beat": () => cellEditing().moveRow("r1", "r3", true),
  "deleting a beat": () => { menuItem("r4", "delete-row").click(); menuItem("r4", "delete-row").click(); },
  "archiving a beat": () => archiveBeat("r4"),
  "restoring an archived beat": { setup: () => archiveBeat("r4"), run: () => { showArchive(); $(".beat-archive .btn-outline").click(); } },
  "deleting selected beats": () => { beats(["r3", "r4"]); deleteSelectedBeats(); },
  "moving selected beats": () => { beats(["r3", "r4"]); moveSelectedBeats(-1); moveSelectedBeats(-1); },
  "adding a scene": () => { menuItem("r2", "add-section").click(); nameScene("Cold open"); },
  "renaming a scene": () => { scene("s2", "rename"); nameScene("Finale"); },
  "moving a scene up": () => scene("s2", "up"),
  "moving a scene down": () => scene("s1", "down"),
  "removing a scene": () => scene("s2", "remove"),
  "cycling a beat status": () => rowButton("r2", "cycle-status").click(),
  "marking a beat filmed": () => setBeatFilmed("r2", true),
  "unmarking a filmed beat": { source: { rows: SOURCE.rows.map(row => ({ ...row, status: "shot" })) }, run: () => setBeatFilmed("r2", false) },
  "a beat length": () => setBeatLength("r2", 42),
  "clearing a beat length": { source: { rows: SOURCE.rows.map(row => ({ ...row, lengthSeconds: 5 })) }, run: () => setBeatLength("r2", null) },
  "the script title": { known: titleOriginStays, run: () => {
    const title = $("#doc-title");
    title.focus();
    title.setSelectionRange?.(title.value.length, title.value.length);
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: " wakes" });
    if (!title.dispatchEvent(event)) return;
    title.value += " wakes";
    title.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: " wakes" }));
  } },
  "a target length": () => { promptForTarget(); $("#target-input").value = "5:00"; $("#target-save").click(); },
  "clearing the target length": { source: { targetSeconds: 300 }, run: () => { promptForTarget(); $("#target-clear").click(); } },
  "the reading speed": () => { promptForWpm(); $("#wpm-input").value = "175"; $("#wpm-save").click(); },

  "Writer narration typing": () => { const { root, place } = writer(); place("r2", 4); typeInto(root, "r2", 4, " typed"); },
  "Writer Enter splits a beat": () => { const { root, place } = writer(); place("r2", 4); key(root, "Enter"); },
  "Writer Alt+Backspace joins beats": () => { const { root, place } = writer(); place("r2", 0); key(root, "Backspace", { altKey: true }); },
  "Writer bold": () => { const { root, place } = writer(); place("r2", 0, 4); key(root, "b", { ctrlKey: true }); },
  "a Writer comment": () => { const { place } = writer(); place("r2", 0, 4); $('.writer-bar .wr-fmt[data-cmd="comment"]').click(); postComment("From Writer"); },
  "a Writer visual": () => {
    const { place } = writer();
    place("r4", 0, 5);
    $("#wr-visual").click();
    const box = $(".wr-flow-visual-text");
    box.textContent = "Dawn";
    box.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "Dawn" }));
    $(".wr-flow-visual-close").click();
  },

  "adding a comment": () => { const cell = select("r2", "audioText", 0, 4); toolbar(cell, "comment").click(); postComment("New thread"); },
  "replying to a comment": () => {
    openCommentsPanel();
    toggleReplyComposer("c1");
    const card = $('.reply-composer[data-for="c1"]'), name = card.querySelector(".reply-name-input");
    if (!name.readOnly) name.value = "Ann";
    card.querySelector(".cell-editable").textContent = "Because";
    postReply("c1");
  },
  "resolving a comment": () => toggleResolve("c1"),
  "assigning a comment": () => setCommentAssignee("c1", "Bob"),
  "deleting a comment": { known: deletedCommentMarkClears, run: () => { openCommentsPanel(); twice(armDeleteComment, "c1"); } },

  "tagging a selection": { registers: true, run: () => {
    const cell = select("r3", "visualText", 8, 11);
    toolbar(cell, "tag").click();
    const field = $(".tag-field"), input = field.querySelector(".tag-field-input");
    input.value = "Mug";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    (field.querySelector(".tag-field-option") ?? field.querySelector('.tag-field-new[data-tag-cat="prop"]')).click();
  } },
  "tagging every mention from the panel": () => tagAllMentions("prop mug"),
  "tagging every mention of a phrase": () => { assert.equal(tagEveryMention("mug", "prop", "Mug"), 2); },
  "tagging one occurrence": () => {
    assert.equal(tagOneOccurrence({ rowId: "r3", field: "visualText", words: "mug", from: 8, to: 11, cellText: "Another mug" }, "prop", "Mug"), true);
  },
  "changing a tag's category": { run: () => {
    const cell = select("r2", "visualText", 10, 10);
    toolbar(cell, "tag").click();
    $('.tag-field .tag-field-kind[data-tag-cat="gear"]').click();
  } },
  "creating a tag": { registers: "only", run: () => { assert.equal(registerProductionTag("prop", "Lens"), true); } },
  "adding a production item": { registers: true, run: () => { openProductionPanel(); assert.equal(addTagItem("prop", "Rope", "D:/props/rope.txt").changed, true); } },
  "a production item's status": () => { openProductionPanel(); setTagStatus("prop mug", "sourcing"); },
  "a production item's owner": () => { openProductionPanel(); setTagOwner("prop mug", "p2"); },
  "a production item's notes": () => { openProductionPanel(); setTagNotes("prop mug", "Blue one"); },
  "a production item's path": () => { openProductionPanel(); setTagPath("prop mug", "https://example.test/mug"); },
  "choosing a production item's unmerged notes": { source: UNMERGED_MUG, run: () => { openProductionPanel(); setTagNotes("prop mug", "Red one"); unmergedLeft(["owner"]); } },
  "choosing a production item's unmerged owner": { source: UNMERGED_MUG, run: () => { openProductionPanel(); setTagOwner("prop mug", "p2"); unmergedLeft(["notes"]); } },
  "deleting a person an unmerged edit names": { source: UNMERGED_MUG, run: () => { twice(armPersonDelete, "p2"); unmergedLeft(["notes"]); } },
  "renaming an in-use tag": () => { openProductionPanel(); saveTagRename("prop mug", "Cup"); },
  "merging a prop that has unmerged notes": { source: UNMERGED_GLASS,
    setup: () => { openProductionPanel(); setTagNotes("prop mug", "Red one"); unmergedLeft([]); },
    run: () => { saveTagRename("prop glass", "Mug"); unmergedLeft(["notes"]); } },
  "merging a prop that has a file path": { source: PATHS_TO_MERGE, run: () => { openProductionPanel(); saveTagRename("prop mug", "Glass"); mergedPath("Glass"); } },
  "merging a sound that has a file path": { source: PATHS_TO_MERGE, run: () => { openProductionPanel(); saveTagRename("sound rain", "Storm"); mergedPath("Storm"); } },
  "renaming an unused tag": () => { openGearPanel(); saveTagRename("gear drone", "Kite"); },
  "removing a tag from the script": () => twice(armRemoveTag, "prop mug"),
  "deleting a tag": () => twice(armDeleteTag, "gear drone"),
  "the gear quick-add list": { registers: "only", run: () => { openGearPanel(); $("#gear-quickadd-input").value = "Drone\nTripod"; applyGearQuickAdd(); } },
  "setting several items' status": () => { openProductionPanel(); toggleCardSelection("prop mug"); bulkSetStatus("sourcing"); toggleCardSelection("prop mug"); },
  "setting several items' owner": () => { openProductionPanel(); toggleCardSelection("prop mug"); bulkSetOwner("p2"); toggleCardSelection("prop mug"); },
  "deleting several items": () => { openProductionPanel(); toggleCardSelection("prop mug"); bulkDeleteSelected(); },

  "adding a person": () => { assert.ok(findOrAddPerson("Cam")); },
  "assigning a new person": () => { openProductionPanel(); addPersonForTag("prop mug", "Cam"); },
  "deleting a person": () => twice(armPersonDelete, "p1"),

  "adding a B-roll shot": () => { openBrollPanel(); const box = $("#broll-add-input"); box.value = "Pier"; key(box, "Enter"); },
  "renaming a B-roll shot": { source: SCRIPTED_SHOT, run: () => {
    broll.open("bs1");
    broll.press("menu", "bs1");
    broll.press("rename", "bs1");
    broll.enter("rename", "Skyline", "bs1");
  } },
  "a B-roll shot's status": () => { broll.open(); broll.press("status-toggle"); },
  "a B-roll reshoot": () => { broll.open(); broll.press("reshoot-toggle"); },
  "a B-roll shot's notes": () => { broll.open(); const box = $('#broll-list .broll-notes-input[data-id="b1"]'); box.focus(); box.value = "Second take"; box.blur(); },
  "a B-roll shot's new person": () => { broll.open(); broll.press("person-new"); broll.enter("person", "Cam"); },
  "a B-roll shot's prop": { registers: true, run: () => { broll.open(); broll.enter("prop", "Lens"); } },
  "deleting a B-roll shot": () => { broll.open(); broll.press("menu"); broll.press("delete"); },

  "adding a picture": { prepare: decodePictures, run: async () => {
    handleImageFile("r3", file("pier.png"));
    await until(() => rowSlots(currentDocument().rows.find(row => row.id === "r3")).length === 1, "the picture arrived");
  } },
  "removing a picture": () => removeImage("r1", 0),
  "adding a video link": () => { assert.equal(cellEditing().editGallery("r3", "Added a video", row => addGalleryVideo(row, { href: "https://youtu.be/abc" }) >= 0).changed, true); },

  "a packaging title": async () => { await packaging(); packTitle("How the harbour wakes"); },
  "a packaging thumbnail": { prepare: decodePictures, run: async () => {
    await packaging();
    const input = $("#workspace .pk-file");
    Object.defineProperty(input, "files", { configurable: true, value: [file("Cover.png")] });
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
    await until(() => currentDocument().packaging?.thumbnails?.length === 1, "the thumbnail arrived");
  } },

  "replacing one match": () => { find("Beta", "Omega"); $("#find-replace").click(); },
  "replacing every match": () => { find("a", "o"); replaceAll(); },
  "bulk tagging from Find": { registers: true, run: () => { find("Wide"); openBulkTag(); pickBulkTagCat("prop"); runBulkTag(); } },

  "cutting text": () => { const cell = select("r2", "audioText", 0, 5), board = clipboard(); clipEvent("cut", cell, board); },
  "pasting text": () => { clipEvent("paste", select("r2", "audioText", 4, 4), clipboard({ "text/plain": " pasted", "text/html": " <b>pasted</b>" })); },
  "pasting a Location holding a Cast tag, both reading differently": () => {
    const place = (person, rest) => tagged("location", "Maya's kitchen", tagged("cast", "Maya", person) + rest);
    clipEvent("paste", select("r3", "visualText", 0, 0), clipboard({ "text/plain": "she's place", "text/html": place("she", "'s place") }));
    assert.equal(textOf("r3", "visualText"), place("Maya", "'s kitchen") + "Another mug");
  },
  "cutting selected beats": () => {
    beats(["r3", "r4"]);
    document.activeElement?.blur();
    const board = clipboard();
    clipEvent("cut", document.body, board);
    assert.ok(board.data[BEATS_MIME]);
  },
  "pasting copied beats": () => {
    const copied = buildBeatPayload(currentDocument(), ["r1", "r2"]);
    assert.equal(pasteBeatsAt(clipboard({ [BEATS_MIME]: copied.json, "text/html": copied.html, "text/plain": copied.text }), splitCell("r4")), true);
  },
  "a new script from selected beats": { undo: false, run: () => { beats(["r1", "r2"]); newScriptFromSelection(); } },

  "appending an import": () => assert.equal(runCommand(imported(false)).kind, "applied"),
  "replacing with an import": () => assert.equal(runCommand(imported(true)).kind, "applied")
};

function imported(replace) {
  const rows = migrateRows({ schema: 5, rows: [{ id: "i1", audioText: "In one", visualText: "Plain" }, { id: "i2", audioText: "In two" }] }).rows;
  return importRowsCommand({ replace, rows, scan: () => "" }, sessionStamps).command;
}

function typeInto(root, id, at, text) {
  const beat = root.querySelector(`.wr-beat[data-id="${id}"]`), range = document.getSelection().getRangeAt(0).cloneRange();
  const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: text });
  Object.defineProperty(event, "getTargetRanges", { value: () => [range.cloneRange()] });
  if (!root.dispatchEvent(event)) return;
  const node = document.createTextNode(text);
  range.insertNode(node);
  document.getSelection().setBaseAndExtent(node, text.length, node, text.length);
  assert.ok(beat.contains(node) && at >= 0);
  root.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
}

function closeViews() {
  closeFindBar();
  window.__sceneSelectTest.clear();
  showFlowStep("split");
  writerControls().closeWriter();
  document.querySelector(".beat-archive")?.close();
  document.activeElement?.blur?.();
}

async function perform(t, { run, source = {}, prepare, setup }, format4) {
  openSolo(t, { ...structuredClone(SOURCE), ...structuredClone(source) }, { format4 });
  t.after(closeViews);
  prepare?.(t);
  await settled();
  if (setup) { setup(); await settled(); }
  breakUndoGroup();
  const before = shape(), told = [], failed = [];
  const show = t.mock.method(notices, "show", (...args) => { told.push(args.slice(0, 2)); });
  const error = t.mock.method(console, "error", (...args) => { failed.push(args.map(String).join(" ")); });
  try {
    await run();
    await settled();
  } finally { show.mock.restore(); error.mock.restore(); }
  return { before, done: shape(), told, failed };
}

const problems = told => told.filter(([, kind]) => kind === "warn" || kind === "error");
const refused = told => told.filter(([text]) => REFUSALS.some(pattern => pattern.test(String(text))));

for (const [name, path] of Object.entries(PATHS)) test("solo Format 4 parity: " + name, async t => {
  const scenario = typeof path === "function" ? { run: path } : path;
  const legacy = await perform(t, scenario, false);
  assert.notDeepEqual(legacy.done, legacy.before, "the gesture edits the script in legacy");
  closeViews();
  const solo = await perform(t, scenario, true);
  assert.equal(projectedSession(), true, "the script stays on Format 4");
  assert.deepEqual(refused(solo.told), [], "no solo edit is refused");
  assert.deepEqual(solo.failed, []);
  assert.deepEqual(solo.before, legacy.before);
  const edited = structuredClone(solo.done);
  scenario.known?.(solo.done, legacy.done);
  assert.deepEqual(solo.done, legacy.done);
  assert.deepEqual(problems(solo.told), problems(legacy.told));
  if (scenario.undo === false) return;
  assert.equal(sharedUndoRoute().actions.undo().ok, scenario.registers !== "only");
  await settled();
  const back = shape();
  if (scenario.registers) {
    assert.deepEqual(back.productionTags.map(tag => [tag.cat, tag.name]), edited.productionTags.map(tag => [tag.cat, tag.name]), "the Production entry stays after Undo");
    back.productionTags = solo.before.productionTags;
  }
  assert.deepEqual(back, solo.before, "one Undo takes the whole edit back");
});

test("solo Format 4 renames marked mentions in both columns and preserves case-only and sound words", async t => {
  const source = structuredClone(SOURCE);
  source.rows[0].audioText = '<span class="cmt-anchor" data-cmt="c1">Take ' + tagged("prop", "Mug", "<strong>the cup</strong>") + " now</span>";
  source.rows[1].audioText = tagged("sound", "Rain", "soft tapping");
  source.productionTags.push({ id: "t_rain", cat: "sound", name: "Rain" });
  openSolo(t, source);
  const route = sharedUndoRoute(), before = shape();
  saveTagRename("prop mug", "MUG");
  await settled();
  assert.match(textOf(), /data-tag-name="MUG"[^>]*><strong>the cup<\/strong>/);
  assert.equal(route.actions.undo().ok, true);
  await settled();
  assert.deepEqual(shape(), before);
  saveTagRename("prop mug", "Glass");
  await settled();
  assert.equal(textOf(), source.rows[0].audioText.replace("Mug", "Glass").replace("the cup", "Glass"));
  assert.equal(textOf("r2", "visualText"), "Close on " + tagged("prop", "Glass"));
  assert.equal(currentDocument().comments[0].anchorId, "c1");
  const changed = shape();
  saveTagRename("sound rain", "Storm");
  await settled();
  assert.equal(textOf("r2"), source.rows[1].audioText.replace("Rain", "Storm"));
  assert.equal(currentDocument().productionTags.find(tag => tag.id === "t_rain").name, "Storm");
  assert.equal(route.actions.undo().ok, true);
  await settled();
  assert.deepEqual(shape(), changed);
  assert.equal(route.actions.undo().ok, true);
  await settled();
  assert.deepEqual(shape(), before);
});

test("solo Format 4 merges sound labels without rewriting their words and retitles the matching audio cue", async t => {
  const source = structuredClone(SOURCE);
  source.rows[1].audioText = tagged("sound", "Rain", "soft taps") + '<br><span class="audio-cue">SFX: Rain</span>';
  source.rows[2].visualText = tagged("sound", "Storm", "dark clouds");
  source.productionTags.push({ id: "t_rain", cat: "sound", name: "Rain" }, { id: "t_storm", cat: "sound", name: "Storm" });
  openSolo(t, source);
  const route = sharedUndoRoute(), before = shape();
  saveTagRename("sound rain", "Storm");
  await settled();
  assert.equal(textOf("r2"), source.rows[1].audioText.replaceAll("Rain", "Storm"));
  assert.equal(textOf("r3", "visualText"), source.rows[2].visualText);
  assert.deepEqual(currentDocument().productionTags.filter(tag => tag.cat === "sound").map(tag => tag.id), ["t_storm"]);
  assert.equal(route.actions.undo().ok, true);
  await settled();
  assert.deepEqual(shape(), before);
});

test("solo Format 4 merges a prop into the kept spelling and restores the shot and both records in one Undo", async t => {
  const source = structuredClone(SOURCE);
  const mug = source.productionTags[0];
  Object.assign(mug, { owner: "p1", notes: "chipped", status: "have" });
  source.productionTags.push({ id: "t_glass", cat: "prop", name: "Blue glass", notes: "tall" });
  source.brollShots[0].props = [{ id: mug.id, name: mug.name }];
  openSolo(t, source);
  const route = sharedUndoRoute(), before = shape();
  saveTagRename("prop mug", "blue GLASS");
  await settled();
  assert.equal(textOf("r2", "visualText"), "Close on " + tagged("prop", "Blue glass"));
  assert.deepEqual(currentDocument().brollShots[0].props, [{ id: "t_glass", name: "Blue glass" }]);
  const props = currentDocument().productionTags.filter(tag => tag.cat === "prop");
  assert.deepEqual(props.map(tag => [tag.id, tag.name, tag.owner, tag.status]), [["t_glass", "Blue glass", "p1", "have"]]);
  assert.match(props[0].notes, /tall/);
  assert.match(props[0].notes, /chipped/);
  const done = shape();
  assert.equal(route.actions.undo().ok, true);
  await settled();
  assert.deepEqual(shape(), before);
  assert.equal(route.actions.redo().ok, true);
  await settled();
  assert.deepEqual(shape(), done);
});

test("solo Format 4 gear rename keeps its ID and rejects a blank name without an Undo step", async t => {
  const source = structuredClone(SOURCE);
  source.rows[2].visualText = tagged("gear", "Drone");
  openSolo(t, source);
  openGearPanel();
  const route = sharedUndoRoute(), before = shape();
  saveTagRename("gear drone", "   ");
  await settled();
  assert.deepEqual(shape(), before);
  assert.equal(route.depth(), 0);
  saveTagRename("gear drone", "Camera");
  await settled();
  assert.equal(currentDocument().productionTags.find(tag => tag.id === source.productionTags[1].id).name, "Camera");
  assert.equal(textOf("r3", "visualText"), tagged("gear", "Camera"));
  assert.equal(route.actions.undo().ok, true);
  await settled();
  assert.deepEqual(shape(), before);
});

test("the parity audit reads what the script shows", t => {
  openSolo(t, structuredClone(SOURCE));
  assert.equal(textOf("r2"), "Beta two");
  assert.equal(splitCell("r3", "visualText").textContent, "Another mug");
});

test("new script from selected beats preserves title across Undo and Redo in solo Format 4", t => {
  openSolo(t, structuredClone(SOURCE));
  beats(["r1", "r2"]);
  newScriptFromSelection();
  assert.equal(currentDocument().title, "Harbour — 2 beats");
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  assert.equal(currentDocument().title, "Untitled Script");
  assert.equal(sharedUndoRoute().actions.redo().ok, true);
  assert.equal(currentDocument().title, "Harbour — 2 beats");
});

test("filmed status and beat length trigger production and broll refreshes in solo Format 4", async t => {
  openSolo(t, { ...structuredClone(SOURCE), rows: SOURCE.rows.map(row => ({ ...row, status: row.id === "r2" ? "shot" : "todo" })) });
  t.after(closeViews);
  openProductionPanel();
  $('#production-modes [data-group="shoot"]').click();
  assert.match($(".shoot-progress").textContent, /1 of 4 filmed/);
  const waitJob = job => new Promise(resolve => {
    const off = onRefresh(jobs => { if (jobs.has(job)) { off(); resolve(); } });
  });
  const prod = waitJob("production");
  setBeatFilmed("r2", false);
  await prod;
  assert.match($(".shoot-progress").textContent, /0 of 4 filmed/);
  const broll = waitJob("broll");
  setBeatLength("r2", 30);
  await broll;
  assert.doesNotThrow(() => undoOwner().flush());
});

function typeVisual(text) {
  for (const char of text) {
    const cell = splitCell("r2", "visualText");
    typeAt(cell, cell.textContent.length, char);
  }
  return splitCell("r2", "visualText");
}

for (const [pick, query, name] of [["Tab", "Robin", "Robin"], ["Enter", "An", "Ann"], ["click", "Bo", "Bob"]]) {
  test("solo Format 4 pairs a person with the tag and undoes chip removal via " + pick, t => {
    openSolo(t, SOURCE);
    const cell = typeVisual(" @" + query);
    assert.equal(currentWhoList().isOpen(cell), true);
    if (pick === "click") $("#who-list .who-option").dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    else assert.equal(key(cell, pick), false);
    assert.equal(currentWhoList().isOpen(), false);
    const person = () => currentDocument().people.find(p => p.name === name);
    const owner = () => currentDocument().productionTags.find(tag => tag.name === "Mug").owner;
    const visual = () => textOf("r2", "visualText");
    const chip = () => {
      assert.ok(person());
      assert.equal(owner(), person().id);
      assert.ok(visual().includes('data-who="' + name + '"'));
    };
    chip();
    const { actions } = sharedUndoRoute();
    assert.equal(actions.undo().ok, true);
    assert.equal(owner(), "");
    assert.ok(visual().endsWith(" @" + query));
    assert.equal(!!person(), name !== "Robin");
    assert.equal(actions.redo().ok, true);
    chip();
    const live = splitCell("r2", "visualText");
    const range = document.createRange();
    range.selectNode(live.querySelector(".who-anchor"));
    live.focus();
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(range);
    const remove = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" });
    Object.defineProperty(remove, "getTargetRanges", { value: () => [range] });
    assert.equal(live.dispatchEvent(remove), false);
    assert.doesNotMatch(visual(), /who-anchor/);
    assert.equal(owner(), "");
    assert.equal(actions.undo().ok, true);
    chip();
    assert.equal(actions.redo().ok, true);
    assert.equal(owner(), "");
    assert.doesNotMatch(visual(), /who-anchor/);
  });
}

test("solo Format 4 keeps the person list out of words and Audio and dismisses on Escape or space", t => {
  openSolo(t, SOURCE);
  const list = currentWhoList();
  assert.equal(key(typeVisual(" mail@x"), "Tab"), true);
  assert.equal(list.isOpen(), false);
  assert.equal(key(typeVisual(" @Sa"), "Escape"), false);
  assert.equal(list.isOpen(), false);
  typeVisual(" @Unknown ");
  assert.equal(list.isOpen(), false);
  typeAt(splitCell("r3"), 0, "@");
  assert.equal(list.isOpen(), false);
});

async function dropFiles(files, folder, target = splitCell("r4", "visualText").closest(".visual-cell")) {
  const event = new window.Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { files, types: ["Files"], getData: () => "" } });
  useDesktopForTest(folder ? { videoFilePath: file => folder + file.name, grantVideoFile: async () => null } : null);
  try { assert.equal(target.dispatchEvent(event), false); } finally { restoreDesktop(); }
  await settled();
}

test("solo Format 4 keeps desktop files together and undoes a moved video without duplicating it", async t => {
  openSolo(t, SOURCE);
  const links = () => rowSlots(currentDocument().rows[3]).flatMap(slot => slot.links);
  const video = new window.File(["abc"], "take.mp4", { type: "video/mp4" });
  const pdf = new window.File(["pdf"], "brief.pdf", { type: "application/pdf" });
  const doc = new window.File(["doc"], "notes.docx");
  await dropFiles([video, pdf, doc], "C:\\A\\");
  const first = links();
  assert.deepEqual(first.map(link => link.location.path).sort(), ["C:\\A\\brief.pdf", "C:\\A\\notes.docx", "C:\\A\\take.mp4"]);
  const moved = new window.File(["xyz"], "take.mp4", { type: "video/mp4" });
  await dropFiles([moved], "C:\\B\\", splitCell("r4", "visualText"));
  assert.equal(links().length, 3);
  assert.equal(links().find(link => link.poster).location.path, "C:\\B\\take.mp4");
  t.mock.method(URL, "createObjectURL", file => file === moved ? "blob:moved" : "blob:original");
  t.mock.method(URL, "revokeObjectURL", () => {});
  openGalleryOverlay("r4", 0);
  t.after(closeGalleryOverlay);
  $('#gallery-body [data-gact="play"]').dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  const playing = () => document.querySelector("#gallery-body .scene-gallery-player")?.getAttribute("src");
  assert.equal(playing(), "blob:moved");
  const { actions } = sharedUndoRoute();
  const release = undoOwner().hold();
  try {
    assert.deepEqual(actions.undo(), { ok: false, empty: true });
    assert.equal(links().find(link => link.poster).location.path, "C:\\B\\take.mp4");
  } finally { release(); }
  assert.equal(actions.undo().ok, true);
  await settled();
  assert.deepEqual(links(), first);
  assert.notEqual(playing(), "blob:moved");
  closeGalleryOverlay();
  assert.equal(actions.redo().ok, true);
  assert.equal(links().find(link => link.poster).location.path, "C:\\B\\take.mp4");
  $('#rows .row[data-id="r4"] [data-action="gallery-link-remove"][data-key="f:take.mp4:3"]').click();
  await settled();
  assert.deepEqual(links().map(link => link.name).sort(), ["brief.pdf", "notes.docx"]);
});

for (const rich of [false, true]) test(`solo Format 4 fetches a pasted ${rich ? "rich" : "plain"} video link's thumbnail and undoes it with the paste`, async t => {
  openSolo(t, SOURCE);
  const href = "https://youtu.be/dQw4w9WgXcQ";
  const bytes = Uint8Array.from(Buffer.from(PNG.slice(PNG.indexOf(",") + 1), "base64"));
  const held = createHeldFetch({ answer: () => ({ bytes, headers: { "content-type": "image/png" } }) });
  window.__videoTest.setFetch(held.fetch);
  t.after(() => window.__videoTest.setFetch(null));
  const slots = () => rowSlots(currentDocument().rows[3]);
  clipEvent("paste", select("r4", "audioText", 10, 10), clipboard({ "text/plain": href, ...(rich && { "text/html": `<a href="${href}">${href}</a>` }) }));
  assert.deepEqual(slots().map(slot => slot.links), [[{ href, poster: true }]]);
  for (let round = 0; round < 60 && !slots()[0].ref; round++) await new Promise(resolve => setTimeout(resolve, 5));
  const thumbnail = slots()[0].ref;
  assert.ok(thumbnail);
  const { actions } = sharedUndoRoute();
  assert.equal(actions.undo().ok, true);
  assert.deepEqual(slots(), []);
  assert.equal(actions.undo().empty, true);
  assert.equal(actions.redo().ok, true);
  assert.deepEqual(slots().map(slot => [slot.ref, slot.links]), [[thumbnail, [{ href, poster: true }]]]);
});

test("solo Format 4 removes a pasted video's thumbnail on Undo when reusing an attachment slot", async t => {
  openSolo(t, {
    ...SOURCE,
    rows: SOURCE.rows.map(row => row.id === "r4" ? { ...row, imageLinks: [{ name: "brief.pdf", size: 3 }] } : row)
  });
  const href = "https://youtu.be/dQw4w9WgXcQ";
  const bytes = Uint8Array.from(Buffer.from(PNG.slice(PNG.indexOf(",") + 1), "base64"));
  const held = createHeldFetch({ answer: () => ({ bytes, headers: { "content-type": "image/png" } }) });
  window.__videoTest.setFetch(held.fetch);
  t.after(() => window.__videoTest.setFetch(null));
  const slots = () => rowSlots(currentDocument().rows[3]);
  clipEvent("paste", select("r4", "audioText", 10, 10), clipboard({ "text/plain": href }));
  for (let round = 0; round < 60 && !slots()[0].ref; round++) await new Promise(resolve => setTimeout(resolve, 5));
  const thumbnail = slots()[0].ref;
  assert.ok(thumbnail);
  assert.deepEqual(slots()[0].links, [{ href, poster: true }, { name: "brief.pdf", size: 3 }]);
  const { actions } = sharedUndoRoute();
  assert.equal(actions.undo().ok, true);
  assert.deepEqual(slots().map(slot => [slot.ref, slot.links]), [[null, [{ name: "brief.pdf", size: 3 }]]]);
  assert.equal(actions.undo().empty, true);
  assert.equal(actions.redo().ok, true);
  assert.deepEqual(slots().map(slot => [slot.ref, slot.links]), [[thumbnail, [{ href, poster: true }, { name: "brief.pdf", size: 3 }]]]);
  assert.equal(actions.undo().ok, true);
  assert.deepEqual(slots().map(slot => [slot.ref, slot.links]), [[null, [{ name: "brief.pdf", size: 3 }]]]);
});

test("solo Format 4 restores a pasted video's thumbnail on Redo when the fetch finishes while undone", async t => {
  openSolo(t, SOURCE);
  const href = "https://youtu.be/dQw4w9WgXcQ";
  const bytes = Uint8Array.from(Buffer.from(PNG.slice(PNG.indexOf(",") + 1), "base64"));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const held = createHeldFetch({ answer: async () => { await gate; return { bytes, headers: { "content-type": "image/png" } }; } });
  window.__videoTest.setFetch(held.fetch);
  t.after(() => window.__videoTest.setFetch(null));
  const slots = () => rowSlots(currentDocument().rows[3]);
  clipEvent("paste", select("r4", "audioText", 10, 10), clipboard({ "text/plain": href }));
  assert.deepEqual(slots().map(slot => [slot.ref, slot.links]), [[null, [{ href, poster: true }]]]);
  const { actions } = sharedUndoRoute();
  assert.equal(actions.undo().ok, true);
  assert.deepEqual(slots(), []);
  release();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(slots(), []);
  assert.equal(actions.redo().ok, true);
  assert.equal(slots().length, 1);
  assert.ok(slots()[0].ref);
  assert.deepEqual(slots()[0].links, [{ href, poster: true }]);
  assert.equal(actions.undo().ok, true);
  assert.deepEqual(slots(), []);
  assert.equal(actions.undo().empty, true);
});

test("solo Format 4 browser file drops have no desktop paths and undo as a batch", async t => {
  openSolo(t, SOURCE);
  await dropFiles([new window.File(["abc"], "take.mkv"), new window.File(["pdf"], "brief.pdf")], null, splitCell("r4"));
  const links = () => rowSlots(currentDocument().rows[3]).flatMap(slot => slot.links);
  assert.equal(links().length, 2);
  assert.ok(links().every(link => !link.location));
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  assert.deepEqual(links(), []);
});

for (const count of [19, 20]) test("solo Format 4 drops respect the gallery limit with a PDF and " + count + " counted links", async t => {
  const existing = [...Array.from({ length: count }, (_, i) => ({ href: "https://example.test/" + i })), { name: "existing.pdf", size: 12 }];
  openSolo(t, { ...SOURCE, rows: SOURCE.rows.map(row => row.id === "r4" ? { ...row, imageRef: ref("c"), imageLinks: existing } : row) });
  await dropFiles([new window.File(["pdf"], "new.pdf", { type: "application/pdf" })], null, $('#rows .row[data-id="r4"] .visual-media'));
  const links = rowSlots(currentDocument().rows[3]).flatMap(slot => slot.links);
  assert.deepEqual(links, count === 19 ? [...existing, { name: "new.pdf", size: 3 }] : existing);
});

for (const surface of ["visualText", "audioText", "writer"]) {
  test("solo Format 4 converts a closed wrap and undoes to the typed symbols in " + surface, t => {
    openSolo(t, SOURCE);
    t.after(closeViews);
    const field = surface === "writer" ? "audioText" : surface;
    const flow = surface === "writer" ? writer() : null;
    const typed = "{Pier}";
    for (const [at, letter] of [...typed].entries()) {
      if (flow) { flow.place("r2", 8 + at); typeInto(flow.root, "r2", 8 + at, letter); }
      else typeAt(splitCell("r4", field), at, letter);
    }
    const read = () => flow ? textOf("r2") : textOf("r4", field);
    const prefix = flow ? "Beta two" : "";
    const suffix = surface === "audioText" ? "Delta four" : "";
    assert.equal(read(), prefix + tagged("location", "Pier") + suffix);
    assert.ok(currentDocument().productionTags.some(tag => tag.cat === "location" && tag.name === "Pier"));
    assert.equal(sharedUndoRoute().actions.undo().ok, true);
    assert.equal(read(), prefix + typed + suffix);
  });
}

test("solo Format 4 immediate Tab keeps mixed emphasis and stops before the link", t => {
  const source = structuredClone(SOURCE);
  const words = "glow <strong>across</strong> <em>the</em> <u>logo</u>";
  const link = '<a href="https://example.com/" target="_blank" rel="noopener">next</a>';
  source.rows[3].visualText = " " + words + " " + link;
  openSolo(t, source);
  for (const [at, letter] of [..."VFX:"].entries()) typeAt(splitCell("r4", "visualText"), at, letter);
  assert.equal(key(splitCell("r4", "visualText"), "Tab"), false);
  assert.equal(textOf("r4", "visualText"), tagged("vfx", "glow across the logo", words) + " " + link);
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  assert.equal(textOf("r4", "visualText"), "VFX:" + source.rows[3].visualText);
});

test("solo Format 4 pastes a cut tag under its ruled name with its comment in one step", t => {
  const source = structuredClone(SOURCE);
  source.rows[0].audioText = '<span class="cmt-anchor" data-cmt="c1">' + tagged("prop", "Mug", "cup") + "</span>";
  openSolo(t, source);
  const cut = clipboard();
  clipEvent("cut", select("r1", "audioText", 0, 3), cut);
  const before = shape();
  clipEvent("paste", select("r2", "audioText", 8, 8), clipboard(cut.data));
  assert.equal(textOf("r2"), 'Beta two<span class="cmt-anchor" data-cmt="c1">' + tagged("prop", "Mug") + "</span>");
  assert.equal(currentDocument().comments[0].rowId, "r2");
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  assert.deepEqual(shape(), before);
});

const whoAnn = '<span class="who-anchor" data-who="Ann" contenteditable="false">@Ann</span>';
const mugOwner = () => currentDocument().productionTags.find(tag => tag.name === "Mug").owner;

test("solo Format 4 adds and removes a Visual tag beside a person in the same owner undo step", async t => {
  const source = structuredClone(SOURCE);
  source.rows[2].visualText += " " + whoAnn;
  openSolo(t, source);
  const cell = select("r3", "visualText", 8, 11);
  toolbar(cell, "tag").click();
  $('.tag-field .tag-field-new[data-tag-cat="prop"]').click();
  assert.equal(mugOwner(), "p1");
  const { actions } = sharedUndoRoute();
  assert.equal(actions.undo().ok, true);
  assert.equal(mugOwner(), "");
  assert.equal(actions.redo().ok, true);
  twice(armRemoveTag, "prop mug");
  await settled();
  assert.equal(mugOwner(), "");
  assert.equal(actions.undo().ok, true);
  assert.equal(mugOwner(), "p1");
});

for (const remove of ["beat", "tagged words"]) {
  test("solo Format 4 clears the last Visual owner pair when deleting the " + remove, async t => {
    openSolo(t, SOURCE);
    clipEvent("paste", select("r2", "visualText", 12, 12), clipboard({ "text/html": " " + whoAnn, "text/plain": " @Ann" }));
    assert.equal(mugOwner(), "p1");
    const { actions } = sharedUndoRoute();
    assert.equal(actions.undo().ok, true);
    assert.equal(mugOwner(), "");
    assert.equal(actions.redo().ok, true);
    if (remove === "beat") { beats(["r2"]); deleteSelectedBeats(); }
    else {
      const cell = select("r2", "visualText", 9, 12);
      const range = document.getSelection().getRangeAt(0).cloneRange();
      const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" });
      Object.defineProperty(event, "getTargetRanges", { value: () => [range] });
      cell.dispatchEvent(event);
      assert.equal(textOf("r2", "visualText"), "Close on  " + whoAnn);
    }
    await settled();
    assert.equal(mugOwner(), "");
    assert.equal(actions.undo().ok, true);
    assert.equal(mugOwner(), "p1");
    assert.equal(textOf("r2", "visualText"), "Close on " + tagged("prop", "Mug") + " " + whoAnn);
  });
}

test("solo Format 4 keeps a finished tag and the typed words when the open plain tag around it is refused", t => {
  openSolo(t, SOURCE);
  const text = "VFX: glow [Lamp]";
  for (const [at, letter] of [...text].entries()) typeAt(splitCell("r4", "visualText"), at, letter);
  const inner = tagged("prop", "Lamp");
  assert.equal(textOf("r4", "visualText"), "VFX: glow " + inner);
  assert.equal(key(splitCell("r4", "visualText"), "Tab"), false);
  assert.equal(textOf("r4", "visualText"), "VFX: glow " + inner);
  assert.match(document.body.textContent, /A tag can't go around another tag\./);
});

test("solo Format 4 paste creates a missing registry item, pairs it and undoes all three changes", t => {
  openSolo(t, SOURCE);
  const data = clipboard({ "text/html": tagged("prop", "Blue lamp", "light") + " " + whoAnn, "text/plain": "light @Ann" });
  clipEvent("paste", select("r4", "visualText", 0, 0), data);
  const lamp = () => currentDocument().productionTags.find(tag => tag.name === "Blue lamp");
  assert.equal(textOf("r4", "visualText"), tagged("prop", "Blue lamp") + " " + whoAnn);
  assert.equal(lamp()?.owner, "p1");
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  assert.equal(textOf("r4", "visualText"), "");
  assert.equal(lamp(), undefined);
  assert.equal(sharedUndoRoute().actions.redo().ok, true);
  assert.equal(lamp()?.owner, "p1");
});

test("solo Format 4 refuses immediate Tab across a comment boundary without an undo step", t => {
  const source = structuredClone(SOURCE);
  source.rows[0].audioText = "Alpha one here";
  source.rows[0].visualText = ' <span class="cmt-anchor" data-cmt="c1">one</span> here';
  source.comments[0].field = "visualText";
  openSolo(t, source);
  for (const [at, letter] of [..."VFX:"].entries()) typeAt(splitCell("r1", "visualText"), at, letter);
  const depth = sharedUndoRoute().depth();
  key(splitCell("r1", "visualText"), "Tab");
  assert.equal(textOf("r1", "visualText"), "VFX:" + source.rows[0].visualText);
  assert.equal(sharedUndoRoute().depth(), depth);
  assert.equal(splitCell("r1", "visualText").querySelector(".plain-tag-keyword"), null);
});

test("solo Format 4 pastes a nested beat with both records and their owner from another script", t => {
  const nested = tagged("sound", "Rain on umbrella", "rain on " + tagged("prop", "Umbrella", "umbrella"));
  const other = migrateRows({
    schema: 5, rows: [{ id: "rain", visualText: nested, audioText: nested }],
    people: [{ id: "p3", name: "Sam" }],
    productionTags: [
      { id: "t_rain", cat: "sound", name: "Rain on umbrella", status: "have", notes: "Record separately", owner: "p3" },
      { id: "t_umbrella", cat: "prop", name: "Umbrella", status: "sourcing", notes: "Blue", owner: "p3" }
    ]
  });
  openSolo(t, SOURCE);
  const before = shape(), copied = buildBeatPayload(other, ["rain"]);
  assert.equal(pasteBeatsAt(clipboard({ [BEATS_MIME]: copied.json }), splitCell("r4")), true);
  const doc = currentDocument();
  assert.equal(doc.rows.at(-1).visualText, nested);
  assert.equal(doc.rows.at(-1).audioText, nested);
  assert.deepEqual(doc.people.at(-1), other.people[0]);
  const metadata = records => records.map(({ cat, name, status, notes, owner }) => ({ cat, name, status, notes, owner }));
  assert.deepEqual(metadata(doc.productionTags.slice(-2)),
    metadata(other.productionTags.map(tag => tag.cat === "sound" ? { ...tag, status: "needed" } : tag)), "a pasted sound starts as Needed");
  assert.equal(sharedUndoRoute().actions.undo().ok, true);
  assert.deepEqual(shape(), before);
});

testOnBothEditors("settled field and scene edits match the detached rows", async t => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-01T12:00:00Z"));
  openSolo(t, structuredClone(SOURCE), { format4: soloFormat4Enabled() });
  decodePictures(t);
  t.after(() => setHideShotBeats(false));
  await checkRowsReference("opening the script");
  const steps = [
    ["type in Audio", () => typeAt(splitCell("r2"), 4, " typed words"), true],
    ["format Audio", PATHS["bold with the keyboard"]],
    ["edit status", PATHS["cycling a beat status"]],
    ["mark filmed", PATHS["marking a beat filmed"]],
    ["hide filmed", () => setHideShotBeats(true)],
    ["show filmed", () => setHideShotBeats(false)],
    ["open length editor", () => {
      $('#rows .row-read[data-id="r2"]').click();
      $(".row-read-input");
    }],
    ["dismiss length editor", () => key($(".row-read-input"), "Escape")],
    ["set length", PATHS["a beat length"], true],
    ["open Edit tag", () => {
      toolbar(select("r2", "visualText", 10, 10), "tag").click();
      $(".tag-field-input");
    }],
    ["dismiss Edit tag", () => key($(".tag-field-input"), "Escape")],
    ["tag Visual", PATHS["tagging one occurrence"]],
    ["add picture", PATHS["adding a picture"].run],
    ["remove picture", PATHS["removing a picture"]],
    ["resolve comment", PATHS["resolving a comment"]],
    ["edit script title", PATHS["the script title"].run],
    ["fold scene", () => scene("s2", "fold")],
    ["unfold scene", () => scene("s2", "fold")],
    ["rename scene", PATHS["renaming a scene"]],
    ["add section", PATHS["adding a scene"]],
    ["move section", PATHS["moving a scene up"]],
    ["remove section", PATHS["removing a scene"]]
  ];
  for (const [label, action, deferred] of steps) {
    await action();
    settleBeforeCapture();
    if (deferred) await new Promise(resolve => setTimeout(resolve, REFRESH_TIMING.idleMs));
    await checkRowsReference(label);
  }
});
