import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();

const { currentDocument } = await import("../bootstrap/wiring/session-owner.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { loadTestDocument } = await import("./_document.mjs");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const { currentPlainTags } = await import("../bootstrap/wiring/plain-tags.ts");
const { tagPickMemory } = await import("../features/tags/plain-tags.ts");
const { notices } = await import("../bootstrap/wiring/ports/effects.ts");
const { openWriter, closeWriter, writerFlowControl } = await import("../features/writer/writer.ts");

after(closeApp);

function fixture(visualText = "Before  after", audioText = "Audio ") {
  document.querySelector(".tag-field .tag-field-input")?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" }));
  closeWriter();
  currentPlainTags().cancelCategory();
  currentPlainTags().cancel();
  loadTestDocument(migrateRows({ schema: 2, title: "Tag button", rows: [{ id: "r1", visualText, audioText, status: "todo" }] }));
  undoOwner().flush();
  const cell = document.querySelector('#rows .visual-cell .cell-editable');
  const button = cell.closest(".field-wrap").querySelector(".tb-tag");
  return { cell, button };
}

function fieldShown() { return document.querySelector(".tag-field") !== null; }

function fieldInput() { return document.querySelector(".tag-field .tag-field-input"); }

function enterInField(init = {}) {
  fieldInput().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", ...init }));
}

function tagFieldAs(category) { document.querySelector(`.tag-field .tag-field-new[data-tag-cat="${category}"]`).click(); }

function caret(cell, node, offset) {
  cell.focus();
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function type(cell, text) {
  for (const char of text) {
    const before = new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: char });
    cell.dispatchEvent(before);
    if (before.defaultPrevented) continue;
    const sel = window.getSelection();
    let node = sel.anchorNode;
    let offset = sel.anchorOffset;
    if (node.nodeType !== 3) {
      const textNode = document.createTextNode("");
      sel.getRangeAt(0).insertNode(textNode);
      node = textNode;
      offset = 0;
    }
    node.insertData(offset, char);
    caret(cell, node, offset + char.length);
    cell.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: char }));
  }
}

function key(target, value) {
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: value }));
}

function picker(cell) { return cell.closest(".field-wrap").querySelector(".tag-toolbar-picker"); }

function pickCategory(cell, category) { picker(cell).querySelector(`[data-tag-cat="${category}"]`).click(); }

test("Tag at a Visual caret chooses a category and inserts one undoable open keyword at the saved position", () => {
  const { cell, button } = fixture();
  caret(cell, cell.firstChild, 7);
  const before = undoOwner().sizes().undo;
  button.click();
  assert.equal(fieldShown(), false);
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.equal(document.activeElement, picker(cell).querySelector(".tag-toolbar-choice"));
  pickCategory(cell, "prop");
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(fieldShown(), false);
  assert.equal(currentDocument().rows[0].visualText, "Before prop: after");
  assert.equal(currentPlainTags().isOpen(cell), true);
  const span = cell.querySelector(".plain-tag-keyword");
  assert.equal(span.textContent, "prop:");
  assert.equal(span.nextSibling.data, "\u200b after");
  assert.equal(document.activeElement, cell);
  assert.equal(window.getSelection().anchorNode, span.nextSibling);
  assert.equal(window.getSelection().anchorOffset, 1);
  assert.equal(undoOwner().sizes().undo, before + 1);
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].visualText, "Before  after");
});

test("a repaint while choosing a category never inserts at a relocated caret", () => {
  const { cell, button } = fixture();
  caret(cell, cell.firstChild, 7);
  button.click();
  const html = cell.innerHTML;
  cell.innerHTML = html;
  pickCategory(cell, "prop");
  assert.equal(currentDocument().rows[0].visualText, "Before  after");
  assert.equal(currentPlainTags().isOpen(), false);
});

for (const dismiss of ["Escape", "outside", "toggle"]) {
  test(`toolbar picker ${dismiss} dismisses without an edit and preserves focus intent`, () => {
    const { cell, button } = fixture();
    caret(cell, cell.firstChild, 7);
    const before = JSON.stringify(currentDocument());
    const steps = undoOwner().sizes().undo;
    button.click();
    if (dismiss === "Escape") key(document.activeElement, "Escape");
    else if (dismiss === "outside") document.getElementById("doc-title").focus();
    else button.click();
    assert.equal(fieldShown(), false);
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(picker(cell).inert, true);
    if (dismiss === "outside") assert.equal(document.activeElement, document.getElementById("doc-title"));
    else {
      assert.equal(document.activeElement, cell);
      assert.equal(window.getSelection().anchorNode, cell.firstChild);
      assert.equal(window.getSelection().anchorOffset, 7);
    }
    assert.equal(JSON.stringify(currentDocument()), before);
    assert.equal(undoOwner().sizes().undo, steps);
  });
}

for (const [category, keyword] of [["prop", "prop"], ["location", "location"], ["cast", "cast"], ["vfx", "vfx"], ["sound", "sfx"], ["gear", "gear"]]) {
  test(`the ${category} category opens at an empty cell's element caret`, () => {
    const { cell, button } = fixture("");
    caret(cell, cell, 0);
    button.click();
    pickCategory(cell, category);
    assert.equal(currentDocument().rows[0].visualText, `${keyword}:`);
    assert.equal(currentPlainTags().isOpen(cell), true);
    assert.equal(currentPlainTags().emptyAtCaret(), true);
    type(cell, "Lens");
    key(cell, "Tab");
    assert.match(currentDocument().rows[0].visualText, new RegExp(`data-tag-cat="${category}" data-tag-name="Lens"`));
  });
}

for (const end of ["Enter", "Escape", "blur", "Tab"]) {
  test(`button and typed keyword have identical ${end} behavior`, () => {
    const run = (buttonRoute) => {
      const { cell, button } = fixture("Before ");
      caret(cell, cell.firstChild, 7);
      if (buttonRoute) {
        button.click();
        pickCategory(cell, "prop");
      } else type(cell, "prop:");
      type(cell, "Lamp");
      if (end === "blur") cell.blur();
      else key(cell, end);
      currentPlainTags().refresh();
      return {
        html: currentDocument().rows[0].visualText,
        open: currentPlainTags().isOpen(),
        registry: currentDocument().productionTags.map(({ cat, name }) => ({ cat, name }))
      };
    };
    assert.deepEqual(run(true), run(false));
  });
}

function notice() {
  return [...document.querySelectorAll("#toasts .toast, .toast")].map((el) => el.textContent).join("|");
}

function snapshot(cell) {
  const sel = window.getSelection();
  return { html: cell.innerHTML, doc: currentDocument().rows[0].visualText, steps: undoOwner().sizes(), node: sel.anchorNode, offset: sel.anchorOffset };
}

function openStrip(cell, marks = {}) {
  assert.equal(currentPlainTags().openCategoryAtCaret(cell, marks), null);
}

function pickProp({ cell }, marks = {}) {
  openStrip(cell, marks);
  pickCategory(cell, "prop");
}

const STUCK = [
  ["right after a word", "Words", (cell) => cell.firstChild, 5, ""],
  ["inside a word", "Words", (cell) => cell.firstChild, 2, "rds"],
  ["inside bold text", "<b>Words</b>", (cell) => cell.querySelector("b, strong").firstChild, 5, ""]
];

function fieldRows() {
  return [...document.querySelectorAll(".tag-field .tag-field-row")].map((row) =>
    (row.classList.contains("is-on") ? ">" : "") + (row.classList.contains("tag-field-new") ? "new " + row.getAttribute("data-tag-cat") : row.querySelector(".tag-sample").textContent));
}

function fieldKeys() { return [...document.querySelectorAll(".tag-field .tag-field-keys > span")].map((k) => k.textContent); }

function typeInField(value) {
  fieldInput().value = value;
  fieldInput().dispatchEvent(new window.Event("input", { bubbles: true }));
}

test("the Tag field is one list: items, then New and the six categories with icon and wrap symbol, the last used highlighted", () => {
  fixture("We see the mugs here");
  tagPickMemory().lastCat = "prop";
  loadTestDocument(migrateRows({ schema: 2, title: "Tag button", rows: [{ id: "r1", visualText: "We see the mugs here", audioText: "", status: "todo" }],
    productionTags: [{ id: "t_mug", cat: "prop", name: "blue mug" }] }));
  const cell = document.querySelector('#rows .visual-cell .cell-editable');
  caret(cell, cell.firstChild, 13);
  cell.closest(".field-wrap").querySelector(".tb-tag").click();
  assert.equal(fieldInput().value, "mugs");
  assert.deepEqual(fieldRows(), ["blue mug", ">new prop", "new location", "new cast", "new vfx", "new sound", "new gear"]);
  assert.equal(document.querySelector(".tag-field .tag-field-sub").textContent, "New “mugs”");
  assert.equal(document.querySelector(".tag-field .tag-field-outcome"), null);
  assert.equal(document.querySelector(".tag-field .tag-cat-dot"), null);
  assert.deepEqual([...document.querySelectorAll(".tag-field .tag-field-new")].map((row) => row.querySelector(".tag-cat-wrap").textContent),
    ["[ ]", "{ }", "^ ^", "~ ~", "| |", "< >"]);
  assert.ok(document.querySelector('.tag-field .tag-field-new[data-tag-cat="cast"] .tag-cat-icon[data-tag-cat="cast"]'));
  assert.deepEqual(fieldKeys(), ["↑↓ choose", "Enter tag", "Esc cancel"]);
  key(fieldInput(), "Tab");
  assert.equal(fieldInput().value, "mugs", "Tab on a category row does nothing");
  key(fieldInput(), "ArrowUp");
  assert.equal(fieldRows()[0], ">blue mug");
  assert.deepEqual(fieldKeys(), ["↑↓ choose", "Tab complete", "Enter tag", "Esc cancel"]);
  key(fieldInput(), "ArrowUp");
  assert.equal(fieldRows().at(-1), ">new gear", "Up wraps to the last category");
  typeInField("");
  assert.deepEqual(fieldRows(), [], "an empty box lists nothing");
  assert.doesNotMatch(document.querySelector(".tag-field").textContent, /Type a name|No item/);
  key(fieldInput(), "Escape");
});

test("Enter on a category row tags with it, remembers it, and shows no notice", () => {
  const { cell, button } = fixture("We see the coffee grinder");
  tagPickMemory().lastCat = "prop";
  caret(cell, cell.firstChild, 13);
  const toasts = notice();
  button.click();
  key(fieldInput(), "ArrowDown");
  assert.equal(fieldRows().find((row) => row.startsWith(">")), ">new location");
  key(fieldInput(), "Enter");
  assert.equal(fieldShown(), false);
  assert.match(currentDocument().rows[0].visualText, /data-tag-cat="location" data-tag-name="coffee"/);
  assert.equal(notice(), toasts, "tagging shows no notice");
  try {
    const again = fixture("A kettle whistle");
    caret(again.cell, again.cell.firstChild, 4);
    again.button.click();
    assert.equal(fieldRows().find((row) => row.startsWith(">")), ">new location", "the field starts on the category used last");
    key(fieldInput(), "Escape");
  } finally {
    tagPickMemory().lastCat = "prop";
  }
});

test("a name of only invisible characters still offers the categories, and Enter refuses it with the blank-name notice", { timeout: 5000 }, () => {
  const { cell, button } = fixture("We see the coffee grinder");
  tagPickMemory().lastCat = "prop";
  caret(cell, cell.firstChild, 13);
  button.click();
  const before = { doc: currentDocument().rows[0].visualText, steps: undoOwner().sizes() };
  typeInField(String.fromCharCode(0x200b, 0x20, 0x200d));
  assert.equal(fieldRows().find((row) => row.startsWith(">")), ">new prop");
  enterInField();
  assert.match(notice(), /Give the label a name first\./);
  assert.equal(fieldShown(), true);
  assert.equal(currentDocument().rows[0].visualText, before.doc);
  assert.deepEqual(undoOwner().sizes(), before.steps);
  key(fieldInput(), "Escape");
});

for (const [label, html, node, offset, tail] of STUCK) {
  test(`Tag ${label} selects the word and opens the tag field without writing anything`, () => {
    const h = fixture(html);
    caret(h.cell, node(h.cell), offset);
    const before = snapshot(h.cell);
    h.button.click();
    assert.equal(fieldShown(), true);
    assert.equal(fieldInput().value, "Words");
    assert.equal(h.button.getAttribute("aria-expanded"), "true");
    assert.notEqual(picker(h.cell)?.getAttribute("aria-hidden"), "false");
    assert.equal(h.cell.innerHTML, before.html);
    assert.equal(currentDocument().rows[0].visualText, before.doc);
    assert.deepEqual(undoOwner().sizes(), before.steps);
    key(fieldInput(), "Escape");
    assert.equal(fieldShown(), false);
    assert.equal(window.getSelection().isCollapsed, true);
    assert.equal(window.getSelection().anchorNode, before.node);
    assert.equal(window.getSelection().anchorOffset, before.offset);
  });

  test(`the category strip opened ${label} adds no space and writes nothing until a name is typed`, () => {
    const h = fixture(html);
    caret(h.cell, node(h.cell), offset);
    const plain = h.cell.textContent;
    const before = snapshot(h.cell);
    openStrip(h.cell);
    assert.equal(fieldShown(), false);
    assert.equal(h.button.getAttribute("aria-expanded"), "true");
    pickCategory(h.cell, "prop");
    assert.equal(h.button.getAttribute("aria-expanded"), "false");
    assert.equal(fieldShown(), false);
    assert.equal(currentPlainTags().isOpen(h.cell), true);
    assert.equal(h.cell.querySelector(".plain-tag-keyword").textContent, "");
    assert.equal(h.cell.querySelector(".plain-tag-keyword").nextSibling.data, "\u200b" + tail);
    assert.equal(h.cell.textContent.replace(/\u200b/g, ""), plain);
    assert.equal(currentDocument().rows[0].visualText, before.doc);
    assert.deepEqual(undoOwner().sizes(), before.steps);
  });
}

for (const [label, html, node, offset] of STUCK) {
  for (const end of ["Escape", "blur", "caret moved away"]) {
    test(`The category strip ${label}: ${end} with nothing typed leaves the cell exactly as it was`, () => {
      const h = fixture(html);
      caret(h.cell, node(h.cell), offset);
      const before = snapshot(h.cell);
      pickProp(h);
      if (end === "Escape") key(h.cell, "Escape");
      else if (end === "blur") h.cell.blur();
      else caret(h.cell, h.cell, 0);
      currentPlainTags().refresh();
      assert.equal(currentPlainTags().isOpen(), false);
      assert.equal(h.cell.innerHTML, before.html);
      assert.equal(currentDocument().rows[0].visualText, before.doc);
      assert.deepEqual(undoOwner().sizes(), before.steps);
      if (end === "Escape") {
        assert.equal(window.getSelection().anchorNode, before.node);
        assert.equal(window.getSelection().anchorOffset, before.offset);
      }
    });
  }
}

for (const end of ["Escape", "blur"]) {
  test(`The category strip inside a word: ${end} with a name typed removes only the keyword and keeps the typed words`, () => {
    const h = fixture("Words");
    caret(h.cell, h.cell.firstChild, 2);
    pickProp(h);
    type(h.cell, "Lamp");
    if (end === "Escape") key(h.cell, "Escape");
    else h.cell.blur();
    currentPlainTags().refresh();
    assert.equal(currentPlainTags().isOpen(), false);
    assert.equal(h.cell.textContent, "WoLamprds");
    assert.equal(currentDocument().rows[0].visualText, "WoLamprds");
    assert.equal(h.cell.querySelector(".plain-tag-keyword"), null);
    if (end === "Escape") assert.equal(window.getSelection().anchorOffset, 6);
  });
}

test("The category strip after a word: moving the caret away with a name typed never leaves the keyword stuck to the word", () => {
  const h = fixture("Words");
  caret(h.cell, h.cell.firstChild, 5);
  pickProp(h);
  type(h.cell, "Lamp");
  caret(h.cell, h.cell, 0);
  currentPlainTags().refresh();
  assert.equal(currentDocument().rows[0].visualText, "WordsLamp");
});

test("The category strip after a word with Bold pending: Escape removes the keyword and its empty bold wrapper", () => {
  const h = fixture("Words");
  caret(h.cell, h.cell.firstChild, 5);
  const before = snapshot(h.cell);
  h.cell.closest(".field-wrap").querySelector('[data-cmd="bold"]').click();
  pickProp(h, { b: true });
  assert.equal(h.cell.querySelector(".plain-tag-keyword").closest("strong, b") !== null, true);
  key(h.cell, "Escape");
  currentPlainTags().refresh();
  assert.equal(h.cell.innerHTML, before.html);
  assert.equal(currentDocument().rows[0].visualText, before.doc);
  assert.deepEqual(undoOwner().sizes(), before.steps);
  h.cell.closest(".field-wrap").querySelector('[data-cmd="bold"]').click();
});

test("The category strip after a word: Tab with a name typed still makes the tag and keeps the word", () => {
  const h = fixture("Words");
  caret(h.cell, h.cell.firstChild, 5);
  pickProp(h);
  type(h.cell, "Lamp");
  key(h.cell, "Tab");
  assert.match(currentDocument().rows[0].visualText, /^Words<span[^>]*data-tag-cat="prop" data-tag-name="Lamp"/);
  assert.equal(currentPlainTags().isOpen(), false);
});

test("The category strip inside a word: Enter with nothing typed cancels and breaks the line at the caret", () => {
  const h = fixture("Words");
  caret(h.cell, h.cell.firstChild, 2);
  const before = snapshot(h.cell);
  pickProp(h);
  assert.equal(currentDocument().rows[0].visualText, before.doc);
  assert.deepEqual(undoOwner().sizes(), before.steps);
  press(h.cell, "Enter");
  currentPlainTags().refresh();
  assert.equal(currentPlainTags().isOpen(), false);
  assert.equal(currentDocument().rows[0].visualText, "Wo<br>rds");
});

test("The category strip inside a word: Enter after a name keeps the name and breaks the line after it", () => {
  const h = fixture("Words");
  caret(h.cell, h.cell.firstChild, 2);
  const before = snapshot(h.cell);
  pickProp(h);
  assert.equal(currentDocument().rows[0].visualText, before.doc);
  assert.deepEqual(undoOwner().sizes(), before.steps);
  type(h.cell, "Lamp");
  press(h.cell, "Enter");
  currentPlainTags().refresh();
  assert.equal(currentPlainTags().isOpen(), false);
  assert.equal(currentDocument().rows[0].visualText, "WoLamp<br>rds");
});

test("The category strip inside a word: Bold then Escape with nothing typed leaves the words and undo as they were", () => {
  const h = fixture("Words");
  caret(h.cell, h.cell.firstChild, 2);
  const before = snapshot(h.cell);
  pickProp(h);
  assert.equal(currentDocument().rows[0].visualText, before.doc);
  assert.deepEqual(undoOwner().sizes(), before.steps);
  press(h.cell, "b", { ctrlKey: true });
  key(h.cell, "Escape");
  currentPlainTags().refresh();
  assert.equal(currentPlainTags().isOpen(), false);
  assert.equal(currentDocument().rows[0].visualText, "Words");
  assert.deepEqual(undoOwner().sizes(), before.steps);
});

test("The category strip inside a word: Alt+Enter with nothing typed splits the row at the caret", () => {
  const h = fixture("Words");
  caret(h.cell, h.cell.firstChild, 2);
  const before = snapshot(h.cell);
  pickProp(h);
  assert.equal(currentDocument().rows[0].visualText, before.doc);
  assert.deepEqual(undoOwner().sizes(), before.steps);
  press(h.cell, "Enter", { altKey: true });
  currentPlainTags().refresh();
  assert.equal(currentPlainTags().isOpen(), false);
  assert.equal(currentDocument().rows[0].visualText, "Wo");
  assert.equal(currentDocument().rows[1]?.visualText, "rds");
});

test("The category strip inside a word: the name goes between the halves and nothing is lost or reordered", () => {
  const h = fixture("Words");
  caret(h.cell, h.cell.firstChild, 2);
  pickProp(h);
  type(h.cell, "Lamp");
  key(h.cell, "Tab");
  assert.match(currentDocument().rows[0].visualText, /^Wo<span[^>]*data-tag-name="Lamp"[^>]*>Lamp<\/span>rds$/);
});
test("The category strip inside a word: Tab with no name typed tags the rest of the line, as an open keyword before text does", () => {
  const { cell } = fixture("Words more<br>next line");
  caret(cell, cell.firstChild, 2);
  openStrip(cell);
  pickCategory(cell, "prop");
  key(cell, "Tab");
  assert.match(currentDocument().rows[0].visualText, /^Wo<span[^>]*data-tag-name="rds more"[^>]*>[^<]*<\/span><br>next line$/);
});
function press(target, value, init = {}) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: value, ...init });
  target.dispatchEvent(event);
  return event;
}

for (const route of ["button", "keyword"]) {
  for (const edit of ["bold", "italic", "underline", "paste", "rich paste", "mixed paste"]) {
    test(`open ${route} tag survives ${edit} until Tab`, () => {
      const h = fixture(route === "button" ? "Words" : "Wo rds");
      caret(h.cell, h.cell.firstChild, route === "button" ? 2 : 3);
      if (route === "button") pickProp(h);
      else type(h.cell, "prop:");
      if (["bold", "italic", "underline"].includes(edit)) {
        press(h.cell, { bold: "b", italic: "i", underline: "u" }[edit], { ctrlKey: true });
        type(h.cell, "Lamp");
      } else {
        const event = new window.Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: {
          types: ["text/plain", "text/html"], files: [],
          getData: kind => kind === "text/plain" ? "Lamp" : edit === "rich paste" ? "<strong>Lamp</strong>" : edit === "mixed paste" ? "La<em>mp</em>" : ""
        } });
        h.cell.dispatchEvent(event);
      }
      assert.equal(currentPlainTags().isOpen(), true);
      key(h.cell, "Tab");
      const tag = h.cell.querySelector('.tag-anchor[data-tag-cat="prop"][data-tag-name="Lamp"]');
      assert.equal(tag?.textContent, "Lamp");
      if (edit !== "paste") {
        const selector = { bold: "strong", italic: "em", underline: "u", "rich paste": "strong", "mixed paste": "em" }[edit];
        assert.equal(tag.querySelector(selector)?.textContent, edit === "mixed paste" ? "mp" : "Lamp");
      }
      assert.equal(h.cell.textContent, route === "button" ? "WoLamprds" : "Wo Lamprds");
    });
  }
}

for (const route of ["button", "keyword"]) {
  for (const [html, text] of [["", "Lamp\nChair"], ["<p>Lamp</p><p><strong>Chair</strong></p>", "Lamp\nChair"], ["Lamp<br>Chair", "Lamp\nChair"]]) {
    test(`open ${route} tag cancels on multiline paste ${JSON.stringify(html)} without losing text`, () => {
      const h = fixture(route === "button" ? "Words" : "Wo rds");
      caret(h.cell, h.cell.firstChild, route === "button" ? 2 : 3);
      if (route === "button") pickProp(h);
      else type(h.cell, "prop:");
      type(h.cell, "Red ");
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: {
        types: ["text/plain", "text/html"], files: [], getData: kind => kind === "text/plain" ? text : html
      } });
      h.cell.dispatchEvent(event);
      assert.equal(currentPlainTags().isOpen(), false);
      assert.equal(h.cell.querySelector(".tag-anchor, .plain-tag-keyword"), null);
      const stored = currentDocument().rows[0].visualText;
      assert.match(stored, route === "button" ? /^WoRed Lamp<br>/ : /^Wo prop:Red Lamp<br>/);
      assert.match(stored, /Chair(?:<\/strong>)?rds$/);
      if (html.includes("strong")) assert.equal(h.cell.querySelector("strong")?.textContent, "Chair");
      key(h.cell, "Tab");
      assert.equal(currentDocument().rows[0].visualText, stored);
      undoOwner().undo();
      assert.equal(currentDocument().rows[0].visualText, route === "button" ? "WoRed rds" : "Wo prop:Red rds");
      undoOwner().redo();
      assert.equal(currentDocument().rows[0].visualText, stored);
    });
  }
}

test("formatted tag creation keeps conversion and the formatting edit's own undo steps", () => {
  const h = fixture("");
  caret(h.cell, h.cell, 0);
  type(h.cell, "Words");
  pickProp(h);
  press(h.cell, "b", { ctrlKey: true });
  type(h.cell, "Lamp");
  const named = currentDocument().rows[0].visualText;
  assert.equal(named, "Words<strong>Lamp</strong>");
  key(h.cell, "Tab");
  const tagged = currentDocument().rows[0].visualText;
  assert.match(tagged, /data-tag-name="Lamp"/);
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].visualText, named);
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].visualText, "Words<strong>L</strong>");
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].visualText, "Words");
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].visualText, "");
  undoOwner().redo();
  undoOwner().redo();
  undoOwner().redo();
  undoOwner().redo();
  assert.equal(currentDocument().rows[0].visualText, tagged);
});

for (const pick of [false, true]) {
  test(`empty tag cancellation ${pick ? "after" : "before"} picking preserves the typing undo group`, () => {
    const h = fixture("");
    caret(h.cell, h.cell, 0);
    type(h.cell, "Words");
    if (pick) pickProp(h);
    else openStrip(h.cell);
    key(document.activeElement, "Escape");
    type(h.cell, "Lamp");
    undoOwner().undo();
    assert.equal(currentDocument().rows[0].visualText, "");
  });
}

test("a first Delete in an open silent tag separates undo even when the caret stays put", () => {
  const h = fixture("");
  caret(h.cell, h.cell, 0);
  type(h.cell, "Words");
  caret(h.cell, h.cell.firstChild, 2);
  pickProp(h);
  assert.equal(press(h.cell, "Delete").defaultPrevented, false);
  const tail = window.getSelection().anchorNode;
  const offset = window.getSelection().anchorOffset;
  tail.deleteData(offset, 1);
  caret(h.cell, tail, offset);
  h.cell.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentForward", data: null }));
  assert.equal(currentDocument().rows[0].visualText, "Wods");
  key(h.cell, "Escape");
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].visualText, "Words");
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].visualText, "");
});

test("an unchanged input in an open silent tag preserves the earlier typing group", () => {
  const h = fixture("");
  caret(h.cell, h.cell, 0);
  type(h.cell, "Words");
  caret(h.cell, h.cell.firstChild, 2);
  pickProp(h);
  h.cell.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: null }));
  key(h.cell, "Escape");
  type(h.cell, "Lamp");
  assert.equal(currentDocument().rows[0].visualText, "WoLamprds");
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].visualText, "");
});

for (const editor of ["split", "writer"]) {
  test(`${editor} reports a refused Visual tag without moving the caret out of the link`, t => {
    const h = fixture('<a href="https://example.com">Link</a>');
    try {
      if (editor === "writer") {
        openWriter();
        writerFlowControl().openVisual("r1");
      }
      const cell = editor === "writer" ? document.querySelector(".wr-flow-visual-text") : h.cell;
      const node = cell.querySelector("a").firstChild;
      caret(cell, node, 2);
      const show = t.mock.method(notices, "show", () => {});
      cell.closest(".field-wrap, .wr-flow-visual-box").querySelector(".tb-tag").click();
      assert.deepEqual(show.mock.calls.map(call => call.arguments), [["A tag can't start inside a link. Move the cursor outside the link first.", "warn"]]);
      assert.equal(document.activeElement, cell);
      assert.equal(window.getSelection().anchorNode, node);
      assert.equal(window.getSelection().anchorOffset, 2);
    } finally { closeWriter(); }
  });

  for (const wrapper of ["p", "div"]) {
    test(`${editor} tag keeps the newline from an empty ${wrapper}-wrapped paste`, () => {
      const h = fixture("");
      try {
        if (editor === "writer") {
          openWriter();
          writerFlowControl().openVisual("r1");
        }
        const cell = editor === "writer" ? document.querySelector(".wr-flow-visual-text") : h.cell;
        caret(cell, cell, 0);
        type(cell, "prop:");
        const event = new window.Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: {
          types: ["text/plain", "text/html"], files: [],
          getData: kind => kind === "text/plain" ? "\n" : `<${wrapper}><br></${wrapper}>`
        } });
        cell.dispatchEvent(event);
        assert.equal(currentDocument().rows[0].visualText, "prop:<br>");
        assert.equal(currentPlainTags().isOpen(cell), false);
        assert.equal(cell.querySelector(".plain-tag-keyword, .tag-anchor"), null);
        key(cell, "Tab");
        assert.equal(currentDocument().rows[0].visualText, "prop:<br>");
      } finally { closeWriter(); }
    });

    test(`${editor} tag keeps a single ${wrapper}-wrapped HTML paste open and formatted`, () => {
      const h = fixture("");
      try {
        if (editor === "writer") {
          openWriter();
          writerFlowControl().openVisual("r1");
        }
        const cell = editor === "writer" ? document.querySelector(".wr-flow-visual-text") : h.cell;
        caret(cell, cell, 0);
        type(cell, "prop:");
        const event = new window.Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: {
          types: ["text/plain", "text/html"], files: [],
          getData: kind => kind === "text/plain" ? "Lamp" : `<${wrapper}>La<em>mp</em></${wrapper}>`
        } });
        cell.dispatchEvent(event);
        assert.equal(currentDocument().rows[0].visualText, "prop:La<em>mp</em>");
        assert.equal(currentPlainTags().isOpen(cell), true);
        key(cell, "Tab");
        const tag = cell.querySelector('.tag-anchor[data-tag-cat="prop"][data-tag-name="Lamp"]');
        assert.equal(tag?.textContent, "Lamp");
        assert.equal(tag.querySelector("em")?.textContent, "mp");
        assert.equal(currentDocument().rows[0].visualText,
          '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Lamp" contenteditable="false">La<em>mp</em></span>');
      } finally { closeWriter(); }
    });
  }
}

function never(text) {
  assert.doesNotMatch(text, /prop:/);
  assert.doesNotMatch(text, /plain-tag-keyword/);
}

test("The category strip in a word: Backspace with nothing typed cancels, is swallowed and leaves the cell as it was", () => {
  const h = fixture("Words");
  caret(h.cell, h.cell.firstChild, 2);
  const before = snapshot(h.cell);
  pickProp(h);
  const event = press(h.cell, "Backspace");
  currentPlainTags().refresh();
  assert.equal(event.defaultPrevented, true);
  assert.equal(currentPlainTags().isOpen(), false);
  assert.equal(h.cell.innerHTML, before.html);
  assert.equal(currentDocument().rows[0].visualText, before.doc);
  assert.deepEqual(undoOwner().sizes(), before.steps);
});

test("The category strip in a word: Backspace after a name was typed is left to the browser", () => {
  const h = fixture("Words");
  caret(h.cell, h.cell.firstChild, 2);
  pickProp(h);
  type(h.cell, "L");
  assert.equal(press(h.cell, "Backspace").defaultPrevented, false);
  assert.equal(currentPlainTags().isOpen(), true);
});

test("a typed keyword's Backspace with nothing typed still cancels and is not swallowed", () => {
  const h = fixture("Before ");
  caret(h.cell, h.cell.firstChild, 7);
  type(h.cell, "prop:");
  assert.equal(currentPlainTags().isOpen(), true);
  assert.equal(press(h.cell, "Backspace").defaultPrevented, false);
  assert.equal(currentPlainTags().isOpen(), false);
});

test("The category strip in a word: no edit while the tag is open ever stores the keyword", () => {
  const h = fixture("Words");
  caret(h.cell, h.cell.firstChild, 2);
  pickProp(h);
  never(currentDocument().rows[0].visualText);
  h.cell.closest(".field-wrap").querySelector('[data-cmd="bold"]').click();
  never(JSON.stringify(currentDocument()));
  type(h.cell, "Lamp");
  never(JSON.stringify(currentDocument()));
  press(h.cell, "Enter");
  never(JSON.stringify(currentDocument()));
  currentPlainTags().refresh();
  never(JSON.stringify(currentDocument()));
  assert.equal(h.cell.querySelector(".plain-tag-keyword"), null);
});

test("The category strip in a word: undo and redo of the tag never hold the keyword", () => {
  const h = fixture("Words");
  caret(h.cell, h.cell.firstChild, 2);
  pickProp(h);
  type(h.cell, "Lamp");
  key(h.cell, "Tab");
  const tagged = currentDocument().rows[0].visualText;
  assert.match(tagged, /data-tag-name="Lamp"/);
  undoOwner().undo();
  never(currentDocument().rows[0].visualText);
  assert.equal(currentDocument().rows[0].visualText, "WoLamprds");
  undoOwner().redo();
  assert.equal(currentDocument().rows[0].visualText, tagged);
  undoOwner().undo();
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].visualText, "Words");
});

test("The category strip after typing: the name does not merge into the typing before it", () => {
  const h = fixture("");
  caret(h.cell, h.cell, 0);
  type(h.cell, "Words");
  pickProp(h);
  type(h.cell, "Lamp");
  assert.equal(currentDocument().rows[0].visualText, "WordsLamp");
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].visualText, "Words");
});
test("typing a keyword right after a word still starts no tag", () => {
  const { cell } = fixture("Words");
  caret(cell, cell.firstChild, 5);
  type(cell, "prop:");
  assert.equal(currentPlainTags().isOpen(), false);
  assert.equal(cell.querySelector(".plain-tag-keyword"), null);
});

for (const [label, html, target, offset, audio, message] of [
  ["Audio outside a word", "", null, 6, true, /Put the cursor in a word, or select the words you want to tag\./],
  ["a link", '<a href="https://example.com">Link</a>', "a", 0, false, /inside a link/]
]) {
  test(`Tag still refuses a collapsed caret in ${label} and says why`, () => {
    const h = fixture(html, "Audio ");
    const cell = audio ? document.querySelector('#rows .audio-cell .cell-editable') : h.cell;
    const container = target ? cell.querySelector(target) : cell;
    assert.ok(container, `${target}: ${cell.innerHTML}`);
    caret(cell, target ? container.firstChild : cell.firstChild || cell, offset);
    const before = currentDocument().rows[0].visualText;
    cell.closest(".field-wrap").querySelector(".tb-tag").click();
    assert.equal(fieldShown(), false);
    assert.equal(currentPlainTags().isOpen(), false);
    assert.equal(currentDocument().rows[0].visualText, before);
    assert.match(notice(), message);
    assert.doesNotMatch(notice(), /Select the words/);
  });
}

for (const audio of [false, true]) {
  test(`Tag with the caret in a ${audio ? "Audio" : "Visual"} word selects the word and tags it in one undoable edit`, () => {
    const h = fixture("We see the mugs here", "Audio mugs here");
    const cell = audio ? document.querySelector('#rows .audio-cell .cell-editable') : h.cell;
    const field = audio ? "audioText" : "visualText";
    const before = currentDocument().rows[0][field];
    caret(cell, cell.firstChild, audio ? 8 : 13);
    const steps = undoOwner().sizes().undo;
    cell.closest(".field-wrap").querySelector(".tb-tag").click();
    assert.equal(fieldShown(), true);
    assert.equal(fieldInput().value, "mugs");
    assert.notEqual(picker(cell)?.getAttribute("aria-hidden"), "false");
    enterInField();
    assert.equal(fieldShown(), false);
    const tagged = currentDocument().rows[0][field];
    assert.match(tagged, /<span class="tag-anchor" data-tag-cat="prop" data-tag-name="mugs"[^>]*>mugs<\/span> here$/);
    assert.equal(undoOwner().sizes().undo, steps + 1);
    undoOwner().undo();
    assert.equal(currentDocument().rows[0][field], before);
    undoOwner().redo();
    assert.equal(currentDocument().rows[0][field], tagged);
  });
}

const tagSpan = (cat, name, inner) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${inner}</span>`;

function changeFixture(field, text) {
  fixture();
  const other = field === "visualText" ? "audioText" : "visualText";
  loadTestDocument(migrateRows({
    schema: 2, title: "Tag change",
    rows: [{ id: "r1", [field]: text, [other]: "Other ", status: "todo" }],
    comments: [{ id: "c1", rowId: "r1", field, anchorId: "c1", quotedText: "", kind: "anchor", text: "note", replies: [] }]
  }));
  undoOwner().flush();
  return document.querySelector(`#rows .${field === "visualText" ? "visual" : "audio"}-cell .cell-editable`);
}

function changeShown() {
  const field = document.querySelector(".tag-field.is-change");
  return field ? { cat: field.querySelector(".tag-field-kind.is-on")?.getAttribute("data-tag-cat"), name: fieldInput().value } : null;
}

function items() {
  return currentDocument().productionTags.map(tag => tag.cat + ":" + tag.name).sort();
}

for (const field of ["visualText", "audioText"]) {
  for (const route of ["button", "keys"]) {
    test(`Tag (${route}) in a ${field} tag changes its category in one undo step that restores it exactly`, () => {
      const pentax = '<span class="cmt-anchor" data-cmt="c1">' + tagSpan("gear", "Pentax K1000", "<strong>Pentax</strong> K1000") + "</span>";
      const cell = changeFixture(field, "see " + pentax + " and " + tagSpan("gear", "Pentax K1000", "Pentax K1000"));
      const before = currentDocument().rows[0][field];
      const known = items();
      const tagsBefore = JSON.stringify(currentDocument().productionTags);
      assert.ok(known.includes("gear:Pentax K1000"));
      const toasts = notice();
      caret(cell, cell.querySelector(".tag-anchor strong").firstChild, 2);
      if (route === "button") cell.closest(".field-wrap").querySelector(".tb-tag").click();
      else press(cell, "L", { ctrlKey: true, shiftKey: true });
      assert.deepEqual(changeShown(), { cat: "gear", name: "Pentax K1000" });
      const steps = undoOwner().sizes().undo;
      if (route === "button") document.querySelector('.tag-field .tag-field-kind[data-tag-cat="prop"]').click();
      else {
        press(fieldInput(), "ArrowDown");
        assert.equal(changeShown()?.cat, "prop", "Down from Gear wraps to Prop");
        enterInField();
      }
      assert.equal(fieldShown(), false);
      const changed = currentDocument().rows[0][field];
      assert.equal(changed, before.replace('data-tag-cat="gear"', 'data-tag-cat="prop"'));
      assert.equal(undoOwner().sizes().undo, steps + 1);
      assert.equal(notice(), toasts, "a change shows no notice");
      assert.deepEqual(items(), [...known, "prop:Pentax K1000"].sort(), "the old item stays and the new one is added");
      undoOwner().undo();
      assert.equal(currentDocument().rows[0][field], before);
      assert.equal(JSON.stringify(currentDocument().productionTags), tagsBefore, "undo takes the new item out again");
      assert.equal(notice(), toasts, "undoing it shows no notice");
      undoOwner().redo();
      assert.equal(currentDocument().rows[0][field], changed);
    });
  }
}

test("changing a Music/SFX tag into Prop rewrites its words to the name, and one undo gives them back", () => {
  const cell = changeFixture("audioText", "hear " + tagSpan("sound", "rain on umbrella", "<em>Rain</em>") + " fall");
  const before = currentDocument().rows[0].audioText;
  caret(cell, cell.querySelector(".tag-anchor em").firstChild, 2);
  cell.closest(".field-wrap").querySelector(".tb-tag").click();
  assert.deepEqual(changeShown(), { cat: "sound", name: "rain on umbrella" });
  document.querySelector('.tag-field .tag-field-kind[data-tag-cat="prop"]').click();
  const changed = currentDocument().rows[0].audioText;
  assert.equal(changed, 'hear <span class="tag-anchor" data-tag-cat="prop" data-tag-name="rain on umbrella" contenteditable="false"><em>rain on umbrella</em></span> fall');
  assert.ok(items().includes("sound:rain on umbrella"), "the old item stays with no mentions left");
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].audioText, before);
  undoOwner().redo();
  assert.equal(currentDocument().rows[0].audioText, changed);
});

test("a rewrite inside a comment that runs past the tag keeps the comment over the whole range, and undo restores it", () => {
  const cell = changeFixture("audioText", 'hear <span class="cmt-anchor" data-cmt="c1">the ' + tagSpan("sound", "rain on umbrella", "Rain") + " falls</span> now");
  const before = currentDocument().rows[0].audioText;
  caret(cell, cell.querySelector(".tag-anchor").firstChild, 2);
  cell.closest(".field-wrap").querySelector(".tb-tag").click();
  document.querySelector('.tag-field .tag-field-kind[data-tag-cat="prop"]').click();
  const holder = document.createElement("div");
  holder.innerHTML = currentDocument().rows[0].audioText;
  assert.equal(holder.textContent, "hear the rain on umbrella falls now");
  const comments = Array.from(holder.querySelectorAll('[data-cmt="c1"]'));
  assert.equal(comments.map(node => node.textContent).join(""), "the rain on umbrella falls", "the comment still covers the words before, the tag and the words after");
  assert.equal(holder.querySelector('.tag-anchor[data-tag-cat="prop"]').closest('[data-cmt="c1"]') !== null ||
    holder.querySelector('.tag-anchor[data-tag-cat="prop"] [data-cmt="c1"]') !== null, true, "the whole tag is under the comment");
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].audioText, before);
});

const MEDIA = [["picture", '<img class="comment-img" data-blob="' + "cd".repeat(32) + '">'],
  ["video", '<a class="video-embed-card" href="https://youtu.be/abc" target="_blank" rel="noopener"><span class="vec-play">▶</span><span>Watch video</span><span class="vec-host">· youtu.be</span></a>']];

function mediaBox(field, html, media) {
  const cell = changeFixture(field, html);
  cell.focus();
  cell.innerHTML = media + cell.innerHTML;
  cell.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "" }));
  undoOwner().flush();
  undoOwner().breakCoalescing();
  return cell;
}

const mediaIn = html => (html.match(/<img [^>]*>|<a class="video-embed-card".*?<\/a>/g) ?? []).join("");

for (const [kind, media] of MEDIA) {
  for (const field of ["visualText", "audioText"]) {
    test(`Tag in a ${field} box with a ${kind} changes the tag's category in one undo step and leaves the ${kind} where it was`, () => {
      const cell = mediaBox(field, "see " + tagSpan("gear", "Pentax K1000", "Pentax K1000") + " now", media);
      const before = currentDocument().rows[0][field];
      const held = mediaIn(before);
      assert.ok(held, "the box holds the " + kind);
      const known = items(), toasts = notice();
      caret(cell, cell.querySelector(".tag-anchor").firstChild, 2);
      cell.closest(".field-wrap").querySelector(".tb-tag").click();
      assert.deepEqual(changeShown(), { cat: "gear", name: "Pentax K1000" });
      const steps = undoOwner().sizes().undo;
      document.querySelector('.tag-field .tag-field-kind[data-tag-cat="prop"]').click();
      assert.equal(fieldShown(), false);
      const changed = currentDocument().rows[0][field];
      assert.equal(changed, before.replace('data-tag-cat="gear"', 'data-tag-cat="prop"'));
      assert.ok(changed.startsWith(held), "the " + kind + " stays first in the box");
      assert.equal(undoOwner().sizes().undo, steps + 1);
      assert.equal(notice(), toasts, "a change shows no notice");
      assert.deepEqual(items(), [...known, "prop:Pentax K1000"].sort());
      const shown = document.querySelector(`#rows .${field === "visualText" ? "visual" : "audio"}-cell .cell-editable`);
      assert.equal(shown.querySelectorAll("img, .video-embed-card").length, 1, "the box still shows the " + kind);
      assert.equal(shown.querySelector(".tag-anchor").getAttribute("data-tag-cat"), "prop");
      undoOwner().undo();
      assert.equal(currentDocument().rows[0][field], before);
      assert.deepEqual(items(), known, "undo takes the new item out again");
      undoOwner().redo();
      assert.equal(currentDocument().rows[0][field], changed);
      assert.deepEqual(items(), [...known, "prop:Pentax K1000"].sort());
    });
  }

  test(`in a box with a ${kind} changing a Music/SFX tag into Prop rewrites its words and keeps the ${kind}; one undo gives them back`, () => {
    const cell = mediaBox("visualText", "hear " + tagSpan("sound", "rain on umbrella", "<em>Rain</em>") + " fall", media);
    const before = currentDocument().rows[0].visualText;
    caret(cell, cell.querySelector(".tag-anchor em").firstChild, 2);
    cell.closest(".field-wrap").querySelector(".tb-tag").click();
    document.querySelector('.tag-field .tag-field-kind[data-tag-cat="prop"]').click();
    const changed = currentDocument().rows[0].visualText;
    assert.equal(changed, before.slice(0, before.indexOf("hear ")) + 'hear <span class="tag-anchor" data-tag-cat="prop" data-tag-name="rain on umbrella" contenteditable="false"><em>rain on umbrella</em></span> fall');
    undoOwner().undo();
    assert.equal(currentDocument().rows[0].visualText, before);
    undoOwner().redo();
    assert.equal(currentDocument().rows[0].visualText, changed);
  });
}

test("a change that would join a touching tag of the same item is greyed out and leaves the script as it was", () => {
  const cell = changeFixture("visualText", "see " + tagSpan("prop", "hat", "hat") + '<span class="cmt-anchor" data-cmt="c1">' + tagSpan("sound", "hat", "hat") + "</span> here");
  const before = currentDocument().rows[0].visualText;
  const steps = undoOwner().sizes();
  caret(cell, cell.querySelectorAll(".tag-anchor")[1].firstChild, 1);
  cell.closest(".field-wrap").querySelector(".tb-tag").click();
  assert.deepEqual(changeShown(), { cat: "sound", name: "hat" });
  const prop = document.querySelector('.tag-field .tag-field-kind[data-tag-cat="prop"]');
  assert.ok(prop.classList.contains("is-blocked"));
  prop.click();
  assert.equal(currentDocument().rows[0].visualText, before);
  assert.deepEqual(undoOwner().sizes(), steps);
  press(fieldInput(), "Escape");
});

test("Enter on the current category and Esc leave the script and the undo list as they were", () => {
  const cell = changeFixture("visualText", "see " + tagSpan("prop", "lamp", "lamp") + " here");
  const before = currentDocument().rows[0].visualText;
  const steps = undoOwner().sizes();
  for (const close of ["Enter", "Escape"]) {
    const text = cell.querySelector(".tag-anchor").firstChild;
    caret(cell, text, 1);
    cell.closest(".field-wrap").querySelector(".tb-tag").click();
    assert.deepEqual(changeShown(), { cat: "prop", name: "lamp" });
    press(fieldInput(), close);
    assert.equal(fieldShown(), false);
    assert.equal(currentDocument().rows[0].visualText, before);
    assert.deepEqual(undoOwner().sizes(), steps);
    assert.equal(window.getSelection().anchorNode, text);
    assert.equal(window.getSelection().anchorOffset, 1);
  }
});

test("Ctrl+Shift+L with the caret in a word opens the field on that word; outside a word it asks for one", () => {
  const { cell } = fixture("Maya's kitchen  here");
  caret(cell, cell.firstChild, 2);
  press(cell, "L", { ctrlKey: true, shiftKey: true });
  assert.equal(fieldInput().value, "Maya");
  key(fieldInput(), "Escape");
  assert.equal(window.getSelection().anchorOffset, 2);
  caret(cell, cell.firstChild, 15);
  press(cell, "L", { ctrlKey: true, shiftKey: true });
  assert.equal(fieldShown(), false);
  assert.notEqual(picker(cell)?.getAttribute("aria-hidden"), "false");
  assert.match(notice(), /Put the cursor in a word, or select the words you want to tag\./);
});

test("Tag says an open tag is in progress when one is already open", () => {
  const { cell, button } = fixture("Before ");
  caret(cell, cell.firstChild, 7);
  button.click();
  pickCategory(cell, "prop");
  button.click();
  assert.equal(fieldShown(), false);
  assert.match(notice(), /already open/);
});

test("a Visual selection is tagged from the toolbar's tag field in one undoable edit", () => {
  const { cell, button } = fixture("Lamp");
  caret(cell, cell.firstChild, 0);
  window.getSelection().getRangeAt(0).setEnd(cell.firstChild, 4);
  button.click();
  assert.equal(fieldShown(), true);
  assert.equal(fieldInput().value, "Lamp");
  assert.equal(button.getAttribute("aria-expanded"), "true");
  const before = undoOwner().sizes().undo;
  tagFieldAs("gear");
  assert.equal(fieldShown(), false);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.match(currentDocument().rows[0].visualText, /data-tag-cat="gear" data-tag-name="Lamp"/);
  assert.equal(undoOwner().sizes().undo, before + 1);
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].visualText, "Lamp");
});

test("the toolbar tags only the selected occurrence and preserves its formatting", () => {
  const { cell, button } = fixture("Lamp <strong>Lamp</strong> Lamp");
  const text = cell.querySelector("strong").firstChild;
  caret(cell, text, 0);
  window.getSelection().getRangeAt(0).setEnd(text, 4);
  button.click();
  tagFieldAs("prop");
  assert.equal(cell.querySelectorAll(".tag-anchor").length, 1);
  assert.equal(cell.querySelector(".tag-anchor strong").textContent, "Lamp");
  assert.equal(cell.textContent, "Lamp Lamp Lamp");
  assert.match(currentDocument().rows[0].visualText, /^Lamp <span[^>]+><strong>Lamp<\/strong><\/span> Lamp$/);
});

test("clicking back in the editor dismisses the picker and releases its arrow keys", () => {
  const { cell, button } = fixture("Before  after");
  caret(cell, cell.firstChild, 7);
  button.click();
  assert.equal(button.getAttribute("aria-expanded"), "true");
  cell.click();
  assert.equal(button.getAttribute("aria-expanded"), "false");
  cell.focus();
  const event = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
  cell.dispatchEvent(event);
  assert.equal(event.defaultPrevented, false);
  assert.equal(document.activeElement, cell);
  assert.equal(currentDocument().rows[0].visualText, "Before  after");
});

test("formatting dismisses the tag field before changing the selected words", () => {
  const { cell, button } = fixture("Lamp");
  caret(cell, cell.firstChild, 0);
  window.getSelection().getRangeAt(0).setEnd(cell.firstChild, 4);
  button.click();
  assert.equal(fieldShown(), true);
  const bold = cell.closest(".field-wrap").querySelector('[data-cmd="bold"]');
  bold.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  bold.click();
  assert.equal(fieldShown(), false);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(cell.closest(".field-wrap").classList.contains("is-tagging"), false);
  assert.equal(currentDocument().rows[0].visualText, "<strong>Lamp</strong>");
});

for (const [command, html] of [["bold", "Before "], ["italic", "Before "], ["bold", "<strong>Before </strong>"], ["italic", "<em>Before </em>"]]) {
  test(`button keyword keeps pending ${command} formatting for ${html}`, () => {
    const run = (buttonRoute) => {
      const { cell, button } = fixture(html);
      const node = cell.querySelector("strong, em")?.firstChild || cell.firstChild;
      caret(cell, node, node.length);
      cell.closest(".field-wrap").querySelector(`[data-cmd="${command}"]`).click();
      if (buttonRoute) {
        button.click();
        pickCategory(cell, "prop");
      } else type(cell, "prop:");
      assert.equal(currentPlainTags().isOpen(cell), true);
      type(cell, "Lamp");
      key(cell, "Tab");
      return currentDocument().rows[0].visualText;
    };
    assert.equal(run(true), run(false));
  });
}

function labelAudioSelection(audioText, pick) {
  fixture("", audioText);
  document.querySelectorAll("#toasts .toast, .toast").forEach((el) => el.remove());
  const cell = document.querySelector("#rows .audio-cell .cell-editable");
  const [node, from, to] = pick(cell);
  caret(cell, node, from);
  window.getSelection().getRangeAt(0).setEnd(node, to);
  const before = undoOwner().sizes().undo;
  cell.closest(".field-wrap").querySelector(".tb-tag").click();
  if (fieldShown()) enterInField();
  return { html: currentDocument().rows[0].audioText, steps: undoOwner().sizes().undo - before };
}

test("Audio: labelling a linked word never labels a later plain mention of it", () => {
  const audio = 'Call Bob. Then <a href="https://example.com">Bob</a> again. Bob';
  const { html, steps } = labelAudioSelection(audio, (cell) => [cell.querySelector("a").firstChild, 0, 3]);
  assert.doesNotMatch(html, /tag-anchor/);
  assert.equal(steps, 0);
  assert.match(notice(), /A tag can't start inside a link\./);
});

test("Audio: labelling part of a word never labels a later whole word", () => {
  const { html, steps } = labelAudioSelection("the cat category cat", (cell) => [cell.firstChild, 8, 11]);
  assert.equal(html, "the cat category cat");
  assert.equal(steps, 0);
  assert.match(notice(), /Could not find that text any more\./);
});

test("Audio: the selected mention is the one labelled, in one undoable edit", () => {
  const { html, steps } = labelAudioSelection("mug mug mug", (cell) => [cell.firstChild, 4, 8]);
  assert.match(html, /^mug <span class="tag-anchor"[^>]*>mug<\/span> mug$/);
  assert.equal(steps, 1);
  undoOwner().undo();
  assert.equal(currentDocument().rows[0].audioText, "mug mug mug");
});

const ZWSP = String.fromCharCode(0x200b);
const MEDIA_SHA = "ab".repeat(32);
const PICTURE = `<img class="comment-img" data-blob="${MEDIA_SHA}">`;
const CARD = '<a class="video-embed-card" href="https://youtu.be/abc" contenteditable="false">Watch</a>';

function audioRows(rows) {
  closeWriter();
  currentPlainTags().cancelCategory();
  currentPlainTags().cancel();
  const media = (html) => /<img|video-embed-card/.test(html);
  loadTestDocument(migrateRows({ schema: 2, title: "Tag button", rows: rows.map(([id, audioText, visualText = ""]) => ({ id, visualText, audioText: media(audioText) ? "" : audioText, status: "todo" })) }));
  for (const [id, audioText] of rows) {
    if (!media(audioText)) continue;
    const cell = audioCell(id);
    cell.focus();
    cell.innerHTML = audioText;
    cell.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "" }));
  }
  undoOwner().flush();
  document.querySelectorAll("#toasts .toast, .toast").forEach((el) => el.remove());
}

function audioCell(id = "r1") { return document.querySelector(`#rows .row[data-id="${id}"] .audio-cell .cell-editable`); }

function textNodes(root) {
  const out = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!n.parentElement.closest(".video-embed-card")) out.push(n);
  return out;
}

function wordSpans(root, word) {
  const spans = [];
  let at = 0;
  for (const node of textNodes(root)) {
    const text = node.nodeValue.split(ZWSP).join("");
    const re = /\S+/g;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m[0] === word) spans.push({ node, start: m.index, end: m.index + word.length, from: at + m.index, to: at + m.index + word.length });
    }
    at += text.length;
  }
  return spans;
}

function storedText(raw) {
  const kept = (c) => c.charCodeAt(0) > 31 || c === "\t" || c === "\n";
  return [...raw.split(ZWSP).join("").replace(/[\r\n]+/g, " ")].filter(kept).join("");
}

function labelled(html) {
  const box = document.createElement("div");
  box.innerHTML = html;
  const out = [];
  let at = 0;
  for (const node of textNodes(box)) {
    const length = storedText(node.nodeValue).length;
    const tagEl = node.parentElement.closest(".tag-anchor");
    if (tagEl) {
      const last = out[out.length - 1];
      if (last && last.el === tagEl) last.to = at + length;
      else out.push({ el: tagEl, from: at, to: at + length });
    }
    at += length;
  }
  return out.map(({ from, to }) => [from, to]);
}

function storedWordSpans(root, word) {
  const spans = [];
  const re = new RegExp(`(?<![^\\s\\u0000-\\u001f\\u00a0])${word}(?![^\\s\\u0000-\\u001f\\u00a0])`, "gu");
  let at = 0;
  for (const node of textNodes(root)) {
    const raw = node.nodeValue;
    for (let m = re.exec(raw); m; m = re.exec(raw)) {
      const from = at + storedText(raw.slice(0, m.index)).length;
      spans.push({ node, start: m.index, end: m.index + word.length, from, to: from + word.length });
    }
    at += storedText(raw).length;
  }
  return spans;
}

function selectSpan(cell, span) {
  caret(cell, span.node, span.start);
  window.getSelection().getRangeAt(0).setEnd(span.node, span.end);
}

function openTagOn(cell, span) {
  selectSpan(cell, span);
  cell.closest(".field-wrap").querySelector(".tb-tag").click();
  assert.equal(fieldShown(), true);
}

test("Audio: undoing an edit while the tag field is open labels nothing", () => {
  audioRows([["r1", "mug mug mug"]]);
  const cell = audioCell();
  caret(cell, cell.firstChild, 0);
  type(cell, "mug ");
  undoOwner().flush();
  assert.equal(currentDocument().rows[0].audioText, "mug mug mug mug");
  openTagOn(cell, wordSpans(cell, "mug")[2]);
  while (currentDocument().rows[0].audioText !== "mug mug mug" && undoOwner().sizes().undo) undoOwner().undo();
  assert.equal(currentDocument().rows[0].audioText, "mug mug mug");
  assert.equal(fieldShown(), true);
  const steps = undoOwner().sizes().undo;
  enterInField();
  assert.equal(currentDocument().rows[0].audioText, "mug mug mug");
  assert.equal(undoOwner().sizes().undo, steps);
  assert.match(notice(), /Could not find that text any more\./);
});

test("Audio: typing in the cell while the tag field is open labels nothing", () => {
  audioRows([["r1", "mug mug mug"]]);
  const cell = audioCell();
  openTagOn(cell, wordSpans(cell, "mug")[1]);
  caret(cell, cell.firstChild, 0);
  type(cell, "mug ");
  assert.equal(currentDocument().rows[0].audioText, "mug mug mug mug");
  enterInField();
  assert.equal(currentDocument().rows[0].audioText, "mug mug mug mug");
  assert.match(notice(), /Could not find that text any more\./);
});

for (const where of ["another beat's Audio", "the same beat's Visual"]) {
  test(`Audio: typing in ${where} while the tag box is open still labels the selection`, () => {
    audioRows([["r1", "mug mug mug"], ["r2", "cup"]]);
    const cell = audioCell();
    openTagOn(cell, wordSpans(cell, "mug")[1]);
    const other = where === "the same beat's Visual" ? document.querySelector('#rows .row[data-id="r1"] .visual-cell .cell-editable') : audioCell("r2");
    caret(other, other.firstChild || other, other.firstChild ? other.firstChild.nodeValue.length : 0);
    type(other, " x");
    enterInField();
    assert.deepEqual(labelled(currentDocument().rows[0].audioText), [[4, 7]]);
    assert.doesNotMatch(notice(), /Could not find|Those words changed/);
  });
}

for (const [name, audio, pick] of [
  ["four video cards before it", `mug ${CARD}${CARD}${CARD}${CARD} mug mug`, 1],
  ["a picture before it", `mug ${PICTURE} mug mug`, 1],
  ["a video card before it", `${CARD} mug mug`, 0],
  ["media after it", `mug mug ${PICTURE} ${CARD} mug`, 1]
]) {
  test(`Audio: the selected word is the one labelled with ${name}`, () => {
    audioRows([["r1", audio]]);
    const cell = audioCell();
    const spans = wordSpans(cell, "mug");
    openTagOn(cell, spans[pick]);
    const steps = undoOwner().sizes().undo;
    enterInField();
    const html = currentDocument().rows[0].audioText;
    assert.deepEqual(labelled(html), [[spans[pick].from, spans[pick].to]]);
    assert.equal(undoOwner().sizes().undo, steps + 1);
    assert.equal((html.match(/video-embed-card/g) || []).length, (audio.match(/video-embed-card/g) || []).length);
    assert.equal((html.match(/<img/g) || []).length, (audio.match(/<img/g) || []).length);
  });
}

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("Audio: a generated whole-word selection is labelled exactly where it is, or nowhere", () => {
  const random = seeded(2010);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const words = ["mug", "Mug", "café", "Café", "naïve", "😀", "mugs", "x"];
  const nbsp = String.fromCharCode(0xa0);
  const gaps = [" ", "\n\n\n\n\n", "\t", nbsp, "  ", " \u0001\u0002\u0003\u0004", "\u0005 \u0006", `\n \t${nbsp}`, "\n\n\t\n"];
  const edges = ["", "   ", "\n\n", " \u0001", `${nbsp}\t`];
  for (let round = 0; round < 80; round++) {
    const target = pick(["mug", "café", "😀"]);
    const parts = [];
    const count = 4 + Math.floor(random() * 8);
    for (let i = 0; i < count; i++) {
      const word = random() < 0.4 ? target : pick(words);
      const shape = pick(["plain", "plain", "plain", "bold", "link", "picture", "card"]);
      if (shape === "bold") parts.push(`<strong>${word}</strong>`);
      else if (shape === "link") parts.push(`<a href="https://e.x/">${word}</a>`);
      else if (shape === "picture") parts.push(PICTURE);
      else if (shape === "card") parts.push(CARD);
      else parts.push(word);
    }
    parts.push(target);
    const audio = round < 40 ? parts.join(" ")
      : pick(edges) + parts.reduce((text, part) => text + pick(gaps) + part) + pick(edges);
    audioRows([["r1", audio]]);
    const cell = audioCell();
    const spans = round < 40 ? wordSpans(cell, target) : storedWordSpans(cell, target);
    const span = pick(spans);
    const linked = !!span.node.parentElement.closest("a");
    selectSpan(cell, span);
    const steps = undoOwner().sizes().undo;
    cell.closest(".field-wrap").querySelector(".tb-tag").click();
    assert.equal(fieldShown(), !linked, `round ${round}: ${audio}`);
    if (!linked) enterInField();
    assert.deepEqual(labelled(currentDocument().rows[0].audioText), linked ? [] : [[span.from, span.to]], `round ${round}: ${audio}`);
    assert.equal(undoOwner().sizes().undo, steps + (linked ? 0 : 1), `round ${round}: ${audio}`);
  }
});

for (const [what, audio] of [["five newlines", "mug\n\n\n\n\nmug mug"], ["four control characters", "mug\u0001\u0002\u0003\u0004 mug mug"]]) {
  test(`Audio: with ${what} before it, the selected second word is the one labelled`, () => {
    audioRows([["r1", audio]]);
    assert.equal(currentDocument().rows[0].audioText, audio);
    const cell = audioCell();
    assert.equal(cell.firstChild.nodeValue.slice(8, 11), "mug");
    openTagOn(cell, { node: cell.firstChild, start: 8, end: 11 });
    const steps = undoOwner().sizes().undo;
    enterInField();
    assert.match(currentDocument().rows[0].audioText, /^mug[^<a-z]+<span class="tag-anchor"[^>]*>mug<\/span> mug$/);
    assert.equal(undoOwner().sizes().undo, steps + 1);
    assert.doesNotMatch(notice(), /Could not find|Those words changed/);
  });

  test(`Audio: with ${what} before the selection, Tag then Esc leaves the saved cell as it was`, () => {
    audioRows([["r1", audio]]);
    const cell = audioCell();
    const sizes = undoOwner().sizes();
    openTagOn(cell, { node: cell.firstChild, start: 8, end: 11 });
    key(fieldInput(), "Escape");
    assert.equal(fieldShown(), false);
    assert.equal(currentDocument().rows[0].audioText, audio);
    assert.deepEqual(undoOwner().sizes(), sizes);
  });
}

function boldFirstWord(cell) {
  caret(cell, cell.firstChild, 0);
  window.getSelection().getRangeAt(0).setEnd(cell.firstChild, 3);
  cell.closest(".field-wrap").querySelector('[data-cmd="bold"]').click();
  undoOwner().flush();
  assert.match(currentDocument().rows[0].audioText, /^<strong>mug<\/strong> mug mug$/);
}

for (const route of ["directly", "through redo"]) {
  test(`Audio: bolding another word ${route} while the tag box is open still labels the selection`, () => {
    audioRows([["r1", "mug mug mug"]]);
    if (route === "through redo") {
      boldFirstWord(audioCell());
      undoOwner().undo();
      assert.equal(currentDocument().rows[0].audioText, "mug mug mug");
    }
    const cell = audioCell();
    openTagOn(cell, wordSpans(cell, "mug")[1]);
    if (route === "directly") boldFirstWord(cell);
    else {
      undoOwner().redo();
      assert.match(currentDocument().rows[0].audioText, /^<strong>mug<\/strong> mug mug$/);
    }
    const steps = undoOwner().sizes().undo;
    enterInField();
    assert.deepEqual(labelled(currentDocument().rows[0].audioText), [[4, 7]]);
    assert.match(currentDocument().rows[0].audioText, /^<strong>mug<\/strong> /);
    assert.equal(undoOwner().sizes().undo, steps + 1);
    assert.doesNotMatch(notice(), /Could not find|Those words changed/);
  });
}

test("Audio: typing after the selection while the tag box is open labels nothing", () => {
  audioRows([["r1", "mug mug mug"]]);
  const cell = audioCell();
  openTagOn(cell, wordSpans(cell, "mug")[1]);
  caret(cell, cell.firstChild, cell.firstChild.nodeValue.length);
  type(cell, " x");
  undoOwner().flush();
  const typed = currentDocument().rows[0].audioText;
  assert.equal(typed, "mug mug mug x");
  const steps = undoOwner().sizes().undo;
  enterInField();
  assert.equal(currentDocument().rows[0].audioText, typed);
  assert.equal(undoOwner().sizes().undo, steps);
  assert.match(notice(), /Could not find that text any more\./);
});
