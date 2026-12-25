import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setSoloFormat4Enabled } from "../bootstrap/wiring/solo-format4.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();
const { mountTagsFeature } = await import("../bootstrap/wiring/production.ts");
const { documentTransitions, openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { render } = await import("../features/rows/render.ts");
const { openProductionPanel, renderProduction, saveTagRename } = await import("../features/tags/panels.ts");
const { prepContext } = await import("../features/tags/outline.ts");
const { notices } = await import("../bootstrap/wiring/ports/effects.ts");
const { registryKey } = await import("../core/document/tags.ts");
const { selectedKeys, clearProductionSelection, tagPanelState } = await import("../bootstrap/wiring/production-editing-owners.ts");
import { soloUndo } from "./_solo-undo.mjs";
const { liveSession } = await import("../bootstrap/wiring/session-owner.ts");
const { renameTag } = await import("../application/commands/production-actions.ts");
const { renameRewrites } = await import("../application/commands/tag-rewrites.ts");
const { edits } = await import("../bootstrap/wiring/ports/editing.ts");
const { text } = await import("../bootstrap/wiring/ports/text.ts");
const { writerControls } = await import("../bootstrap/wiring/writer.ts");
const { rewriteCellsCommand } = await import("../application/commands/document-edit.ts");
const { replaceAll } = await import("../features/find/find.ts");
const { historyOwner } = await import("../bootstrap/wiring/history.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
after(closeApp);

function open() {
  documentTransitions().open({
    from: { raw: {
      schema: 2, docId: "daaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", title: "Tags lifetime",
      rows: [{ id: "r1", status: "todo", visualText: '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Hat" contenteditable="false">Hat</span>', audioText: "One" }],
      productionTags: [{ id: "t_hat", cat: "prop", name: "Hat", owner: "", notes: "", status: "needed" }]
    } },
    reason: "tags-lifetime"
  });
  render();
  clearProductionSelection();
  openProductionPanel();
}

function fire(target, type, props = {}) {
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(props)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
  return event;
}

const tagSpan = (cat, name, words = name) =>
  '<span class="tag-anchor" data-tag-cat="' + cat + '" data-tag-name="' + name + '" contenteditable="false">' + words + '</span>';
const hat = (words) => tagSpan("prop", "Hat", words);
const items = [{ id: "t_hat", cat: "prop", name: "Hat" }];
const rows = [[hat(), hat("HAT")], ["Bring " + hat("hat"), ""]];

function openMentions(fields = rows, productionTags = items, docId) {
  document.activeElement?.blur();
  documentTransitions().open({
    from: { raw: {
      schema: 5, title: "Edit a mention", docId,
      rows: fields.map(([visualText, audioText], i) => ({ id: "r" + (i + 1), visualText, audioText })),
      productionTags: structuredClone(productionTags)
    } },
    reason: "tag-edit"
  });
  render();
  soloUndo.flush();
}

function editMention(selector = "#rows .visual-cell .tag-anchor") {
  const tag = document.querySelector(selector);
  fire(tag, "mousedown");
  const edit = document.getElementById("tag-edit-action");
  edit.click();
  assert.equal(tag.getAttribute("contenteditable"), "true");
  const cell = tag.closest(".cell-editable");
  return {
    cell, tag,
    input(words, type = "insertText") {
      tag.textContent = words;
      tag.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: type, data: words }));
    },
    done: () => edit.click()
  };
}

const bytes = () => JSON.stringify(currentDocument());
const content = () => ({
  rows: currentDocument().rows.map(row => [row.visualText, row.audioText]),
  tags: currentDocument().productionTags.map(tag => ({ ...tag }))
});

function key(target, key, mods = {}) {
  target.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods }));
}

test("finishing a prop mention edit renames the item and every mention", { timeout: 5000 }, () => {
  const free = ["sound", "vfx"];
  const brollHtml = '<span class="broll-key" data-broll-id="b1" contenteditable="false">B-roll:</span> Shot';
  openMentions([
    [hat() + " with " + free.map(cat => tagSpan(cat, "Rain")).join(" and "), hat("HAT")],
    ["Bring " + hat("hat"), free.map(cat => tagSpan(cat, "Rain", "rain")).join(" and ")],
    [brollHtml, ""]
  ], [...items, ...free.map(cat => ({ cat, name: "Rain" }))]);
  const before = content();
  const generation = liveSession().generation();
  const size = soloUndo.sizes().undo;
  const edit = editMention();
  edit.input("Ca");
  edit.input("Cap");
  assert.deepEqual(content(), before);
  assert.equal(liveSession().generation(), generation);
  assert.equal(currentDocument().productionTags[0].name, "Hat");
  assert.match(currentDocument().rows[0].audioText, />HAT</);
  edit.done();
  assert.equal(currentDocument().productionTags[0].name, "Cap");
  assert.match(currentDocument().rows[0].visualText, />Cap</);
  assert.match(currentDocument().rows[0].audioText, />Cap</);
  assert.match(currentDocument().rows[1].visualText, /Bring .*?>Cap</);
  soloUndo.flush();
  assert.equal(liveSession().generation(), generation + 1);
  assert.equal(soloUndo.sizes().undo, size + 1);
  const after = content();
  assert.equal(after.rows[0][0], tagSpan("prop", "Cap") + before.rows[0][0].slice(hat().length));
  assert.equal(after.rows[1][1], before.rows[1][1]);
  assert.deepEqual(after.rows[2], before.rows[2]);
  assert.deepEqual(after.tags.filter(item => free.includes(item.cat)), before.tags.filter(item => free.includes(item.cat)));
  key(document.activeElement, "z", { ctrlKey: true });
  assert.deepEqual(content(), before);
  key(document.activeElement, "y", { ctrlKey: true });
  assert.deepEqual(content(), after);

  for (const cat of free) {
    const edit = editMention('#rows .visual-cell [data-tag-cat="' + cat + '"]');
    edit.input("Storm");
    assert.ok(currentDocument().rows[0].visualText.includes(tagSpan(cat, "Rain", "Storm")));
    key(edit.cell, "Escape");
    assert.equal(edit.tag.getAttribute("contenteditable"), "false");
    assert.equal(currentDocument().productionTags.find(item => item.cat === cat).name, "Rain");
    assert.ok(currentDocument().rows[1].audioText.includes(tagSpan(cat, "Rain", "rain")));
  }
  const broll = document.querySelector("#rows .broll-key");
  assert.ok(broll);
  fire(broll, "mousedown");
  assert.equal(document.getElementById("tag-edit-action").hidden, true);
  assert.equal(broll.getAttribute("contenteditable"), "false");
});

const mug = (words, name = "Blue mug") => tagSpan("prop", name, words);
const maya = tagSpan("cast", "Maya");
const kitchen = (words) => tagSpan("location", "Maya's kitchen", words);
const peopleAndPlaces = [{ cat: "cast", name: "Maya" }, { cat: "location", name: "Maya's kitchen" }];
const kitchenRows = [[kitchen(maya + "'s kitchen"), ""], [kitchen(maya + "'s kitchen"), ""]];
const refusals = [
  { what: "a name taken in the same category", fields: [[hat(), mug()]], tags: [...items, { cat: "prop", name: "Blue mug" }],
    words: "bLUE mUG", notice: /already a tag/ },
  { what: "blank spaces", words: "   ", notice: /Give the label a name first/ },
  { what: "more than 80 characters", words: "🧢".repeat(81), notice: /too long to be a tag's name/ },
  { what: "words that leave out an inner tag", fields: kitchenRows, tags: peopleAndPlaces, words: "Small room",
    notice: /Not renamed: the new name must include Maya, the Cast tag inside Maya's kitchen/ },
  { what: "a name taken by the enclosing tag's proposed rename", fields: kitchenRows,
    tags: [...peopleAndPlaces, { cat: "location", name: "Sam's kitchen" }],
    selector: '#rows [data-tag-cat="cast"]', words: "Sam",
    notice: /would become Sam's kitchen, which is already a Location name/ }
];

for (const { what, fields, tags, selector, words, notice } of refusals) {
  test("Edit tag refuses " + what + " without a document or undo change", { timeout: 5000 }, (t) => {
    openMentions(fields, tags);
    const seen = t.mock.method(notices, "show", () => {});
    const before = bytes();
    const sizes = soloUndo.sizes();
    const edit = editMention(selector);
    edit.input(words);
    edit.done();
    soloUndo.flush();
    assert.equal(bytes(), before);
    assert.deepEqual(soloUndo.sizes(), sizes);
    assert.match(seen.mock.calls.at(-1).arguments[0], notice);
    assert.match(edit.cell.innerHTML, /contenteditable="false"/);
  });
}

test("a picture or video inside the edited words refuses the whole draft", { timeout: 5000 }, (t) => {
  for (const media of ['<img alt="Hat">', '<a class="video-embed-card" href="https://youtu.be/abc">Watch</a>']) {
    openMentions();
    const seen = t.mock.method(notices, "show", () => {});
    const before = bytes();
    const sizes = soloUndo.sizes();
    const edit = editMention();
    edit.tag.innerHTML = "Ca" + media + "p";
    edit.done();
    assert.equal(bytes(), before);
    assert.deepEqual(soloUndo.sizes(), sizes);
    assert.deepEqual(seen.mock.calls.at(-1).arguments, ["A tag's name cannot cross a picture or video.", "warn"]);
    seen.mock.restore();
  }
});

test("case-only, partial deletion, removing all words and Escape use the occurrence editor", { timeout: 5000 }, () => {
  openMentions();
  let edit = editMention();
  edit.input("hAT");
  fire(document.body, "mousedown");
  assert.equal(currentDocument().productionTags[0].name, "Hat");
  assert.match(currentDocument().rows[0].visualText, />hAT</);
  assert.match(currentDocument().rows[0].audioText, />HAT</);
  const before = bytes();
  soloUndo.flush();
  const sizes = soloUndo.sizes();
  edit = editMention();
  edit.input("Cap");
  key(edit.cell, "Escape");
  assert.equal(bytes(), before);
  assert.match(edit.cell.innerHTML, />hAT</);
  assert.deepEqual(soloUndo.sizes(), sizes);
  edit = editMention();
  edit.input("AT", "deleteContentBackward");
  key(edit.cell, "Enter");
  assert.equal(currentDocument().productionTags[0].name, "AT");
  assert.match(currentDocument().rows[0].audioText, />AT</);
  edit = editMention();
  edit.input("", "deleteContentBackward");
  edit.done();
  assert.equal(currentDocument().rows[0].visualText, "");
  assert.equal(currentDocument().productionTags[0].name, "AT");
  assert.match(currentDocument().rows[0].audioText, />AT</);
});

function retype(words) {
  const opened = document.querySelector("#rows [data-tag-editing]");
  assert.ok(opened, "the emptied mention is still open");
  assert.equal(opened.getAttribute("contenteditable"), "true");
  assert.equal(opened.textContent.split(String.fromCharCode(0x200b)).join(""), "");
  opened.textContent = words;
  opened.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: words }));
}

function cutAll(edit) {
  const transfer = new Map();
  const event = new window.Event("cut", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: f => transfer.get(f), setData: (f, text) => transfer.set(f, text) } });
  document.getSelection().selectAllChildren(edit.tag);
  assert.equal(edit.cell.dispatchEvent(event), false);
  return transfer.get("text/plain");
}

test("cutting or deleting a mention's whole text keeps Edit tag open, so a replacement name can be typed", { timeout: 5000 }, () => {
  openMentions();
  const before = bytes(), shown = content();
  let edit = editMention();
  assert.equal(cutAll(edit), "Hat");
  assert.equal(bytes(), before, "nothing is written while the edit is open");
  retype("Cap");
  edit.done();
  assert.equal(currentDocument().productionTags[0].name, "Cap");
  assert.equal(currentDocument().rows[0].visualText, tagSpan("prop", "Cap"));
  assert.match(currentDocument().rows[0].audioText, />Cap</);
  soloUndo.flush();
  assert.equal(soloUndo.undo().ok, true);
  assert.deepEqual(content(), shown, "one undo step puts it all back");

  openMentions();
  const reopened = bytes();
  edit = editMention();
  edit.tag.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" }));
  edit.tag.remove();
  edit.cell.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
  assert.equal(bytes(), reopened);
  retype("Beanie");
  edit.done();
  assert.equal(currentDocument().productionTags[0].name, "Beanie");
  assert.equal(currentDocument().rows[0].visualText, tagSpan("prop", "Beanie"));

  openMentions();
  edit = editMention();
  edit.input("", "deleteContentBackward");
  assert.equal(edit.cell.querySelector("[data-tag-editing]"), edit.tag, "a mention emptied in place stays open");
  edit.input("Scarf");
  edit.done();
  assert.equal(currentDocument().productionTags[0].name, "Scarf");

  openMentions();
  edit = editMention();
  cutAll(edit);
  const paste = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", { value: { getData: f => (f === "text/plain" ? "Cap" : "") } });
  assert.equal(edit.cell.dispatchEvent(paste), false);
  edit.done();
  assert.equal(currentDocument().productionTags[0].name, "Cap", "a name pasted into the emptied mention renames the item");
  assert.equal(currentDocument().rows[0].visualText, tagSpan("prop", "Cap"));

  openMentions();
  edit = editMention();
  cutAll(edit);
  const tagged = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(tagged, "clipboardData", { value: { getData: f => (f === "text/html" ? tagSpan("cast", "Maya") + " cap" : "Maya cap") } });
  assert.equal(edit.cell.dispatchEvent(tagged), false);
  edit.done();
  assert.equal(currentDocument().rows[0].visualText, tagSpan("prop", "Maya cap"), "tagged words pasted into an open tag keep only that tag");

  openMentions();
  edit = editMention();
  cutAll(edit);
  edit.done();
  assert.equal(currentDocument().rows[0].visualText, "", "a mention still empty when the edit finishes is removed");
  assert.equal(currentDocument().productionTags[0].name, "Hat");
});

for (const format4 of [true, false]) for (const view of ["prep", "cat"]) {
  test("an item's notes stay open in Production when Edit tag renames it: " + view + (format4 ? "" : ", older engine"), { timeout: 5000 }, t => {
    setSoloFormat4Enabled(format4);
    const layout = document.getElementById("root").style;
    layout.setProperty("--side-panels-beside-script", "1");
    t.after(() => {
      layout.removeProperty("--side-panels-beside-script");
      tagPanelState().resetTagPanel();
      document.getElementById("production-close").click();
      setSoloFormat4Enabled(null);
      openMentions();
    });
    openMentions([["Bring " + hat(), ""]]);
    openProductionPanel();
    document.querySelector('#production-modes [data-group="' + view + '"]').click();
    if (view === "prep") {
      document.querySelector('#production-list [data-prep="requirements"]').click();
      tagPanelState().prep().toggleNotes(prepContext("beat:r1", registryKey("prop", "Hat")));
    } else tagPanelState().setTagExpanded(registryKey("prop", "Hat"));
    const openNotes = () => {
      renderProduction();
      assert.equal(document.getElementById("production-panel").hidden, false);
      return document.querySelector("#production-list .tag-notes-input")?.closest(".tag-entity").dataset.key;
    };
    assert.equal(openNotes(), "prop hat");
    const refused = editMention();
    refused.input("Hat ".repeat(30));
    refused.done();
    assert.equal(openNotes(), "prop hat", "a refused rename leaves them open");
    const edit = editMention();
    edit.input("Cap");
    edit.done();
    assert.equal(currentDocument().productionTags[0].name, "Cap");
    assert.equal(openNotes(), "prop cap");
  });
}

test("emptying one of two touching mentions of one item removes it and leaves the other exactly as stored", { timeout: 5000 }, () => {
  const bold = hat("<strong>Hat</strong>");
  for (const pair of [[hat(), hat()], [bold, hat()], [hat(), bold]]) {
    for (const which of [0, 1]) {
      for (const how of ["browser", "cut"]) {
        const about = JSON.stringify({ pair, which, how });
        openMentions([[pair.join(""), ""]]);
        const before = content();
        const sizes = soloUndo.sizes();
        const edit = editMention("#rows .visual-cell .tag-anchor:nth-of-type(" + (which + 1) + ")");
        if (how === "cut") cutAll(edit);
        else {
          edit.tag.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" }));
          edit.tag.remove();
          edit.cell.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
        }
        edit.done();
        soloUndo.flush();
        assert.equal(document.querySelector("#rows [data-tag-editing]"), null, about);
        assert.equal(currentDocument().rows[0].visualText, pair[1 - which], about);
        assert.deepEqual(currentDocument().productionTags.map(item => item.name), ["Hat"], about);
        assert.equal(soloUndo.sizes().undo, sizes.undo + 1, about);
        assert.equal(soloUndo.undo().ok, true, about);
        assert.deepEqual(content(), before, about);
      }
    }
  }
});

test("emptying a mention inside a ruled mention is refused, leaving both; inside a Music/SFX mention it is removed", { timeout: 5000 }, (t) => {
  const items = [{ cat: "prop", name: "Tom's van" }, { cat: "cast", name: "Tom" }];
  openMentions([[tagSpan("prop", "Tom's van", tagSpan("cast", "Tom") + "'s van"), ""]], items);
  const seen = t.mock.method(notices, "show", () => {});
  const before = bytes();
  const sizes = soloUndo.sizes();
  const edit = editMention('#rows [data-tag-cat="cast"]');
  edit.input("", "deleteContentBackward");
  edit.done();
  soloUndo.flush();
  assert.equal(bytes(), before);
  assert.deepEqual(soloUndo.sizes(), sizes);
  assert.deepEqual(seen.mock.calls.at(-1).arguments, ["Give the label a name first.", "warn"]);
  openMentions([[tagSpan("sound", "Tom's song", tagSpan("cast", "Tom") + "'s song"), ""]], [{ cat: "sound", name: "Tom's song" }, items[1]]);
  const free = editMention('#rows [data-tag-cat="cast"]');
  free.input("", "deleteContentBackward");
  free.done();
  assert.equal(currentDocument().rows[0].visualText, tagSpan("sound", "Tom's song", "'s song"));
});

test("spaces typed into a mention give the name the Production rename box stores, and the mention reads it", { timeout: 5000 }, () => {
  openMentions();
  assert.equal(renameTag("prop", "Hat", "Blue  mug", { run: edits.edit, stamps: edits.stamps, renames: (tag, to) => renameRewrites(text, tag, to) }), true);
  const production = content();
  openMentions();
  let edit = editMention();
  edit.tag.innerHTML = "Blue&nbsp; mug";
  edit.tag.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: " " }));
  edit.done();
  assert.deepEqual(content(), production);
  for (const [typed, name] of [["&nbsp;Cap&nbsp;", "Cap"], ["Hat&nbsp;", "Hat"], [" Hat", "Hat"]]) {
    openMentions();
    edit = editMention();
    edit.tag.innerHTML = typed;
    edit.tag.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: " " }));
    edit.done();
    assert.equal(currentDocument().productionTags[0].name, name, typed);
    assert.equal(currentDocument().rows[0].visualText, tagSpan("prop", name), typed);
  }
});

test("Edit tag uses Production's inner-label placement and also renames the enclosing ruled item", { timeout: 5000 }, () => {
  openMentions(kitchenRows, peopleAndPlaces);
  let edit = editMention();
  edit.input("Hall of Maya");
  edit.done();
  for (const row of currentDocument().rows) {
    assert.equal(row.visualText, tagSpan("location", "Hall of Maya", "Hall of " + maya));
  }
  const before = content();
  edit = editMention('#rows [data-tag-cat="cast"]');
  edit.input("Sam");
  edit.done();
  assert.deepEqual(currentDocument().productionTags.map(tag => tag.name), ["Sam", "Hall of Sam"]);
  for (const row of currentDocument().rows) {
    assert.equal(row.visualText, tagSpan("location", "Hall of Sam", "Hall of " + tagSpan("cast", "Sam")));
  }
  const after = content();
  assert.equal(soloUndo.undo().ok, true);
  assert.deepEqual(content(), before);
  assert.equal(soloUndo.redo().ok, true);
  assert.deepEqual(content(), after);
});

test("an inner label added during a rename stays in the edited mention in the same undo step", { timeout: 5000 }, () => {
  openMentions();
  const before = content();
  const edit = editMention();
  edit.tag.innerHTML = "Hat of " + tagSpan("gear", "Silk");
  edit.done();
  assert.equal(currentDocument().rows[0].visualText, tagSpan("prop", "Hat of Silk", "Hat of " + tagSpan("gear", "Silk")));
  assert.equal(currentDocument().rows[0].audioText, tagSpan("prop", "Hat of Silk"));
  assert.ok(currentDocument().productionTags.some(tag => tag.cat === "gear" && tag.name === "Silk"));
  assert.equal(soloUndo.undo().ok, true);
  assert.deepEqual(content(), before);
});

test("paste and cut stay in the draft until the edited mention is finished", { timeout: 5000 }, () => {
  openMentions();
  const before = bytes();
  const edit = editMention();
  const transfer = new Map([["text/plain", "Caps"]]);
  function clipboard(type) {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { getData: format => transfer.get(format), setData: (format, text) => transfer.set(format, text) }
    });
    assert.equal(edit.cell.dispatchEvent(event), false);
  }
  clipboard("paste");
  const opened = edit.cell.querySelector("[data-tag-editing]");
  assert.equal(opened.textContent, "Caps");
  document.getSelection().setBaseAndExtent(opened.firstChild, 3, opened.firstChild, 4);
  clipboard("cut");
  assert.equal(transfer.get("text/plain"), "s");
  assert.equal(edit.cell.querySelector("[data-tag-editing]").textContent, "Cap");
  assert.equal(bytes(), before);
  edit.done();
  assert.equal(currentDocument().productionTags[0].name, "Cap");
  assert.match(currentDocument().rows[0].audioText, />Cap</);
});

test("closing the Writer Visual box finishes its ruled mention edit", { timeout: 5000 }, () => {
  openMentions();
  const writer = writerControls();
  writer.openWriter();
  try {
    writer.writerFlowControl().openVisual("r2");
    const before = content();
    const edit = editMention(".wr-flow-visual-text .tag-anchor");
    edit.input("Beanie");
    assert.deepEqual(content(), before);
    document.querySelector(".wr-flow-visual-close").click();
    assert.equal(currentDocument().productionTags[0].name, "Beanie");
    assert.match(currentDocument().rows[0].audioText, />Beanie</);
    assert.match(currentDocument().rows[1].visualText, />Beanie</);
    key(document.activeElement, "z", { ctrlKey: true });
    assert.deepEqual(content(), before);
  } finally {
    writer.closeWriter();
  }
});

test("a Writer Visual draft and a same-cell command both survive the next input", { timeout: 5000 }, t => {
  setSoloFormat4Enabled(false);
  t.after(() => setSoloFormat4Enabled(null));
  openMentions();
  const writer = writerControls();
  writer.openWriter();
  try {
    writer.writerFlowControl().openVisual("r2");
    const edit = editMention(".wr-flow-visual-text .tag-anchor");
    edit.input("Cap");
    assert.equal(edits.edit(rewriteCellsCommand("change surroundings", doc => [{
      rowId: "r2", field: "visualText", html: doc.rows[1].visualText.replace("Bring", "Carry")
    }], edits.stamps, { needs: "edit", stamped: true })), true);
    if (document.querySelector(".wr-flow-visual-text [data-tag-editing]")) edit.done();
    const cell = document.querySelector(".wr-flow-visual-text");
    assert.match(cell.textContent, /^Carry /);
    cell.append(" today");
    cell.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: " today" }));
    assert.equal(currentDocument().rows[1].visualText, "Carry " + tagSpan("prop", "Cap") + " today");
  } finally {
    writer.closeWriter();
  }
});

function replaceBring() {
  const find = document.getElementById("find-input");
  const replace = document.getElementById("replace-input");
  find.value = "Bring";
  replace.value = "Carry";
  try {
    replaceAll();
  } finally {
    find.value = replace.value = "";
  }
}

test("Split Replace All keeps both the draft and the replacement", { timeout: 5000 }, () => {
  openMentions();
  editMention('#rows [data-id="r2"][data-field="visualText"] .tag-anchor').input("Cap");
  replaceBring();
  assert.equal(currentDocument().rows[1].visualText, "Carry " + tagSpan("prop", "Cap"));
  assert.equal(currentDocument().rows[0].audioText, tagSpan("prop", "Cap"));
});

test("Split Replace All still shows existing tag rename refusals", { timeout: 5000 }, t => {
  const seen = t.mock.method(notices, "show", () => {});
  for (const [words, warning] of [
    ["Blue mug", "Not renamed: Blue mug is already a tag in this category."],
    ["x".repeat(81), "That is too long to be a tag's name."]
  ]) {
    openMentions([[hat(), mug()], rows[1]], [...items, { cat: "prop", name: "Blue mug" }]);
    seen.mock.resetCalls();
    editMention('#rows [data-id="r2"][data-field="visualText"] .tag-anchor').input(words);
    replaceBring();
    assert.equal(currentDocument().rows[1].visualText, "Carry " + hat("hat"));
    assert.deepEqual(seen.mock.calls[0].arguments, [warning, "warn"]);
  }
});

test("opening a script keeps the finished Split draft in the outgoing history snapshot", { timeout: 5000 }, async t => {
  setSoloFormat4Enabled(false);
  t.after(() => setSoloFormat4Enabled(null));
  const docId = "dcccccccccccccccccccccccccccccccc";
  openMentions(rows, items, docId);
  assert.equal(edits.edit(rewriteCellsCommand("write narration", () => [{
    rowId: "r2", field: "audioText", html: "Narration"
  }], edits.stamps, { needs: "edit", stamped: true })), true);
  const edit = editMention();
  edit.input("Cap");
  const name = "other.splitpage";
  const file = new File([buildSplitpageFile(exportDocumentOf({
    ...currentDocument(), docId: "dbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", title: "Other script"
  }))], name);
  await openDocument({ kind: "file", file, handle: null, options: { silent: true } });
  assert.equal(currentDocument().title, "Other script");
  await window.__historyTest.idle();
  const { entries } = await historyOwner().listDocHistory(docId);
  const entry = entries.find(entry => entry.label === "Before opening " + name);
  assert.ok(entry);
  const stored = await historyOwner().getHistorySnapshot({ docId, id: entry.id });
  assert.equal(JSON.parse(stored.stateJson).rows[0].visualText, tagSpan("prop", "Cap"));
});

for (const words of ["Blue <strong>mug</strong>", "<strong>Blue</strong> mug"]) {
  test("renaming " + words + " keeps the edited formatting through undo and redo", { timeout: 5000 }, () => {
    openMentions([[mug(words), mug()]], [{ cat: "prop", name: "Blue mug" }]);
    const before = content();
    const edit = editMention();
    const bold = edit.tag.querySelector("strong");
    const blue = bold?.textContent === "Blue" ? bold.firstChild : edit.tag.firstChild;
    blue.data = blue.data.replace("Blue", "Pink");
    edit.tag.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "Pink" }));
    edit.done();
    assert.equal(currentDocument().rows[0].visualText, mug(words.replace("Blue", "Pink"), "Pink mug"));
    assert.equal(currentDocument().rows[0].audioText, mug("Pink mug", "Pink mug"));
    const after = content();
    assert.equal(soloUndo.undo().ok, true);
    assert.deepEqual(content(), before);
    assert.equal(soloUndo.redo().ok, true);
    assert.deepEqual(content(), after);
  });
}

test("generated edits match the Production rename command and opening without an edit is a no-op", { timeout: 10000 }, () => {
  let seed = 7919;
  const pick = n => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  for (const cat of ["prop", "cast", "gear", "location"]) {
    for (let i = 0; i < 6; i++) {
      const names = ["Hat", "Bike", "Maya", "Pier", "Bea", "Rig"];
      const name = names[i];
      const next = ["New ", "Old ", "Blue "][pick(3)] + name;
      const variant = () => [name.toLowerCase(), name.toUpperCase(), name][pick(3)];
      const fields = Array.from({ length: 2 + pick(4) }, () => [
        tagSpan(cat, name, variant()) + " here", "Bring " + tagSpan(cat, name, variant())
      ]);
      const tags = [{ cat, name }];
      openMentions(fields, tags);
      const before = bytes();
      const size = soloUndo.sizes();
      editMention().done();
      assert.equal(bytes(), before);
      assert.deepEqual(soloUndo.sizes(), size);
      assert.equal(renameTag(cat, name, next, { run: edits.edit, stamps: edits.stamps, renames: (tag, to) => renameRewrites(text, tag, to) }), true);
      const expected = content();
      openMentions(fields, tags);
      const edit = editMention();
      edit.input(next);
      edit.done();
      assert.deepEqual(content(), expected, cat + " " + name + " to " + next);
    }
  }
});

for (const layout of ["beside", "overlay"]) {
  test("Edit tag keeps the script available in the " + layout + " layout", () => {
    open();
    const root = document.getElementById("root");
    if (layout === "beside") root.style.setProperty("--side-panels-beside-script", "1");
    try {
      const panel = document.getElementById("production-panel");
      const tag = document.querySelector("#rows .tag-anchor");
      tag.getClientRects = () => [tag.getBoundingClientRect()];
      assert.equal(panel.hidden, false);
      fire(tag, "mousedown");
      const edit = document.getElementById("tag-edit-action");
      assert.equal(edit.hidden, false);
      assert.equal(panel.hidden, false);
      edit.click();
      assert.equal(tag.getAttribute("contenteditable"), "true");
      assert.equal(panel.hidden, layout === "overlay");
      edit.click();
      assert.equal(tag.getAttribute("contenteditable"), "false");
      assert.equal(panel.hidden, layout === "overlay");
    } finally {
      root.style.removeProperty("--side-panels-beside-script");
    }
  });
}

for (const work of ["card", "touch"]) {
  for (const scenario of ["dispose and reopen", "same-ID replacement", "stale completion after remount", "normal completion"]) {
    test("tags app: " + work + ", " + scenario, async () => {
      open();
      const owner = mountTagsFeature();
      const previousSet = window.setTimeout;
      const previousClear = window.clearTimeout;
      const pending = new Map();
      const held = [];
      const cancelled = [];
      let serial = 1000000;
      window.setTimeout = function (fn, ms, ...args) {
        if (ms !== 30 && ms !== 450) return previousSet(fn, ms, ...args);
        const id = ++serial;
        pending.set(id, { fn, ms });
        held.push(fn);
        return id;
      };
      window.clearTimeout = function (id) {
        if (pending.has(id)) { cancelled.push(id); pending.delete(id); }
        else previousClear(id);
      };
      let replacement;
      try {
        if (work === "card") fire(document.querySelector("#rows .tag-anchor"), "mousedown");
        else fire(document.querySelector("#production-list .tag-entity"), "pointerdown", { pointerType: "touch", clientX: 2, clientY: 3 });
        assert.equal(pending.size, 1);
        assert.equal([...pending.values()][0].ms, work === "card" ? 30 : 450);
        if (scenario === "dispose and reopen" || scenario === "stale completion after remount") {
          owner.dispose();
          assert.equal(pending.size, 0);
          assert.equal(cancelled.length, 1);
          open();
          replacement = mountTagsFeature();
        } else if (scenario === "same-ID replacement") {
          const before = currentDocument();
          open();
          assert.notEqual(currentDocument(), before);
          assert.equal(currentDocument().docId, before.docId);
        }
        let scrolled = 0;
        const card = document.querySelector("#production-list .tag-entity");
        card.scrollIntoView = () => { scrolled++; };
        const jobs = [...pending.values()];
        pending.clear();
        jobs.forEach(({ fn }) => fn());
        if (scenario === "stale completion after remount") held.forEach((fn) => fn());
        await Promise.resolve();
        assert.equal(scrolled, work === "card" && scenario === "normal completion" ? 1 : 0);
        assert.equal(card.classList.contains("flash"), work === "card" && scenario === "normal completion");
        assert.deepEqual(selectedKeys(), work === "touch" && scenario === "normal completion" ? [registryKey("prop", "Hat")] : []);
      } finally {
        owner.dispose();
        replacement?.dispose();
        window.setTimeout = previousSet;
        window.clearTimeout = previousClear;
      }
    });
  }
}

test("renaming a tag onto another merges their notes, and the notice says when the merged notes were shortened", (t) => {
  const show = t.mock.method(notices, "show", () => {});
  const notesOf = (name) => currentDocument().productionTags.find((entry) => entry.name === name)?.notes;
  for (const [mug, cup, merged, notice] of [
    ["Keep aperture < f/4", "Budget > $100", "Keep aperture < f/4\nBudget > $100", ["Renamed to Mug", "ok"]],
    ["a".repeat(1998), "Spare tape", "a".repeat(1998) + "\nS", ["Renamed to Mug — the merged notes were shortened.", "warn"]]
  ]) {
    documentTransitions().open({
      from: { raw: {
        schema: 2, docId: "dbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", title: "Tag merge",
        rows: [{ id: "r1", status: "todo", visualText: "Look", audioText: "One" }],
        productionTags: [{ id: "t_mug", cat: "prop", name: "Mug", notes: mug }, { id: "t_cup", cat: "prop", name: "Cup", notes: cup }]
      } },
      reason: "tag-merge"
    });
    render();
    openProductionPanel();
    show.mock.resetCalls();
    assert.equal(saveTagRename(registryKey("prop", "Cup"), "Mug"), registryKey("prop", "Mug"));
    assert.deepEqual(currentDocument().productionTags.map((entry) => entry.name), ["Mug"]);
    assert.equal(notesOf("Mug"), merged);
    assert.deepEqual(show.mock.calls.map((call) => call.arguments), [notice]);
  }
});
