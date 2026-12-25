import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
import { soloUndo } from "./_solo-undo.mjs";
const { currentDocument } = await import("../bootstrap/wiring/session-owner.ts");
const writer = await import("../features/writer/writer.ts");
const { viewFlags } = await import("../bootstrap/wiring/preferences-owner.ts");
const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { cancelPlainTag } = await import("../features/tags/plain-tags.ts");
const { setCellSelection } = await import("../features/common/cell-selection.ts");
const productionTags = await import("../features/tags/production-tags.ts");
const { isBlankTagName } = await import("../core/production/tags.ts");
const { storedHtmlFromDom } = await import("../bootstrap/richtext.ts");
const { loadTestDocument } = await import("./_document.mjs");

after(closeApp);

const tag = (cat, name, text) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${text ?? name}</span>`;

let opened = 0;
async function open(rows, records_) {
  if (viewFlags().writerOpen()) writer.closeWriter();
  cancelPlainTag();
  const doc = Object.assign({ schema: 2, paragraphsDecided: true, title: "Tag wraps", rows }, records_);
  const file = new File([buildSplitpageFile(exportDocumentOf(migrateRows(doc)))], "wraps-" + (++opened) + ".splitpage", { lastModified: opened });
  await openDocument({ kind: "file", file: file, handle: null, options: { skipSnapshot: true } });
  soloUndo.flush();
}

const cellOf = (id, field) => document.querySelector('#rows .cell-editable[data-id="' + id + '"][data-field="' + field + '"]');
const field = (id, name) => currentDocument().rows.find((r) => r.id === id)[name];
const records = () => currentDocument().productionTags.map((t) => [t.cat, t.name]);

function lastText(el) {
  const walker = document.createTreeWalker(el, 4);
  let last = null;
  while (walker.nextNode()) last = walker.currentNode;
  if (!last) { last = document.createTextNode(""); el.appendChild(last); }
  return last;
}

function caretAt(node, offset) {
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(r);
}

function typeChar(el, ch) {
  el.focus();
  const node = lastText(el);
  node.data += ch;
  caretAt(node, node.data.length);
  el.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }));
}

function type(el, text) { for (const ch of text) typeChar(el, ch); }

function beforeinput(cell, text) {
  for (const data of text) {
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data });
    assert.equal(cell().dispatchEvent(event), false);
  }
}

function key(el, name, mods) {
  const event = new window.KeyboardEvent("keydown", Object.assign({ key: name, bubbles: true, cancelable: true }, mods || {}));
  el.dispatchEvent(event);
  return event;
}

function paste(el, text) {
  el.focus();
  const node = lastText(el);
  caretAt(node, node.data.length);
  const event = new window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { types: ["text/plain"], getData: (t) => t === "text/plain" ? text : "" } });
  el.dispatchEvent(event);
}

const WRAPS = [["[", "]", "prop"], ["{", "}", "location"], ["^", "^", "cast"], ["~", "~", "vfx"], ["|", "|", "sound"], ["<", ">", "gear"]];

for (const [open_, close, cat] of WRAPS) {
  for (const column of ["visualText", "audioText"]) {
    test(`typing ${open_}words${close} in ${column} makes a ${cat} tag on the closing symbol, and Ctrl+Z gives the typed text back`, async () => {
      await open([{ id: "r1", visualText: "", audioText: "" }]);
      const el = cellOf("r1", column);
      type(el, "Grab the " + open_ + "rain ambience");
      assert.equal(el.querySelector(".tag-anchor"), null, "no tag before the closing symbol");
      typeChar(el, close);
      assert.equal(field("r1", column), "Grab the " + tag(cat, "rain ambience"));
      assert.deepEqual(records(), [[cat, "rain ambience"]]);
      soloUndo.undo();
      assert.equal(field("r1", column), "Grab the " + (open_ === "<" ? "&lt;" : open_) + "rain ambience" + (close === ">" ? "&gt;" : close));
    });
  }
}

async function wrapOutcome(open_, close, scenario) {
  await open([{ id: "r1", visualText: scenario.start(open_, close), audioText: "" }]);
  const el = cellOf("r1", "visualText");
  scenario.act(el, open_, close);
  return { html: field("r1", "visualText"), records: records() };
}

const SCENARIOS = {
  "a typed pair": { start: () => "x ", act: (el, o, c) => type(el, o + "glow" + c + " on") },
  "two symbols far apart on one line": { start: () => "x ", act: (el, o, c) => type(el, "one " + o + "two three four five" + c) },
  "an empty body": { start: () => "x ", act: (el, o, c) => type(el, o + c) },
  "a body of spaces": { start: () => "x ", act: (el, o, c) => type(el, o + "   " + c) },
  "a lone symbol in prose": { start: () => "x ", act: (el, o) => type(el, "five " + o + " six") },
  "a doubled opening symbol": { start: () => "x ", act: (el, o, c) => type(el, o + o + "glow" + c) },
  "a body holding another wrap symbol": { start: () => "x ", act: (el, o, c) => type(el, o + "a[b" + c) },
  "a body longer than a tag name": { start: () => "x ", act: (el, o, c) => type(el, o + "a".repeat(61) + c) },
  "the symbols on either side of another tag": {
    start: (o) => "x " + o + "a " + tag("prop", "Mug") + " b ",
    act: (el, o, c) => type(el, c)
  },
  "the symbols on either side of bold text": {
    start: (o) => "x " + o + "a <strong>bold</strong> b ",
    act: (el, o, c) => type(el, c)
  },
  "a pasted pair": { start: () => "x ", act: (el, o, c) => paste(el, o + "glow" + c) }
};

const swapped = (value, [o, , cat]) => JSON.parse(JSON.stringify(value).split("~").join(o).split("vfx").join(cat));

for (const [name, scenario] of Object.entries(SCENARIOS)) {
  test(`${name} does with ^ and | what it does with ~`, async () => {
    const control = await wrapOutcome("~", "~", scenario);
    for (const wrap of WRAPS.filter(([o, c]) => o === c && o !== "~")) {
      assert.deepEqual(await wrapOutcome(wrap[0], wrap[1], scenario), swapped(control, wrap), wrap[2]);
    }
  });
}

for (const [typed, cat, name] of [["{INT|EXT}", "location", "INT|EXT"], ["{INT|EXT|DAY}", "location", "INT|EXT|DAY"],
  ["[a|b]", "prop", "a|b"], ["<x^y>", "gear", "x^y"], ["[a^b^c]", "prop", "a^b^c"], ["~x^y~", "vfx", "x^y"], ["~x|y|z~", "vfx", "x|y|z"]]) {
  test(`${typed} makes one ${cat} tag named ${name}, as it did before | and ^ were wraps`, async () => {
    await open([{ id: "r1", visualText: "", audioText: "" }]);
    const el = cellOf("r1", "visualText");
    type(el, "Shot " + typed.slice(0, -1));
    assert.equal(el.querySelector(".tag-anchor"), null, "nothing tags before the closing " + typed.slice(-1));
    assert.deepEqual(records(), []);
    typeChar(el, typed.slice(-1));
    assert.equal(field("r1", "visualText"), "Shot " + tag(cat, name.replace(/</g, "&lt;").replace(/>/g, "&gt;")));
    assert.deepEqual(records(), [[cat, name]]);
  });
}

test("|sfx| and ^cast^ still tag after a closed wrap on the line, and after a stray [ further back than a name", async () => {
  await open([{ id: "r1", visualText: "", audioText: "" }, { id: "r2", visualText: "", audioText: "" }]);
  type(cellOf("r1", "visualText"), "{kitchen} |rain| ^Ann^");
  assert.deepEqual(records(), [["location", "kitchen"], ["sound", "rain"], ["cast", "Ann"]]);
  await open([{ id: "r1", visualText: "[ " + "x".repeat(70), audioText: "" }]);
  type(cellOf("r1", "visualText"), " |rain| ^Ann^");
  assert.deepEqual(records(), [["sound", "rain"], ["cast", "Ann"]]);
});

test("a typed pair that is not a wrap stays plain text and adds no record", async () => {
  await open([{ id: "r1", visualText: "x ", audioText: "" }]);
  const el = cellOf("r1", "visualText");
  type(el, "a ^ b | c");
  assert.equal(field("r1", "visualText"), "x a ^ b | c");
  assert.deepEqual(records(), []);
});

for (const prose of ["INT | KITCHEN | DAY", "Shots: wide | close | insert", "0:30 | Intro | Hook", "a|b|c", "x | y|",
  "E = mc^2 and a^2 + b^2", "3^2 = 9 and 2^3 = 8", "a ^ b ^ c", "x ^ y^", "x ^Rita ^", "x |rain |"]) {
  test(`typing ${prose} keeps it as plain text with no tag`, async () => {
    await open([{ id: "r1", visualText: "", audioText: "" }]);
    const el = cellOf("r1", "visualText");
    type(el, prose);
    assert.equal(el.querySelector(".tag-anchor"), null);
    assert.equal(field("r1", "visualText"), prose);
    assert.deepEqual(records(), []);
  });
}

for (const [typed, cat, name] of [["|rain|", "sound", "rain"], ["^Rita^", "cast", "Rita"], ["(|rain|", "sound", "rain"],
  ["x^2 then ^Rita^", "cast", "Rita"], ["a|b and |rain|", "sound", "rain"], ["|door slam|", "sound", "door slam"], ["^Mary Ann^", "cast", "Mary Ann"]]) {
  test(`typing ${typed} makes a ${cat} tag named ${name}`, async () => {
    await open([{ id: "r1", visualText: "", audioText: "" }]);
    const el = cellOf("r1", "visualText");
    type(el, typed);
    const anchors = [...el.querySelectorAll(".tag-anchor")];
    assert.deepEqual(anchors.map((a) => [a.getAttribute("data-tag-cat"), a.textContent]), [[cat, name]]);
    assert.deepEqual(records(), [[cat, name]]);
  });
}

const escaped = (s) => s.replace(/</g, "&lt;").replace(/>/g, "&gt;");
const OUTER_WRAPS = WRAPS.filter(([o]) => o !== "|" && o !== "^");

for (const where of ["split", "writer"]) {
  for (const [open_, close, cat] of OUTER_WRAPS) {
    for (const inner of ["|", "^"]) {
      const name = "dial " + inner + "up" + inner + " now";
      test(`in the ${where} view, ${open_}${name}${close} makes one ${cat} tag, and one Ctrl+Z gives the typed text back`, async () => {
        await open([{ id: "r1", visualText: "", audioText: "" }]);
        let el = cellOf("r1", "audioText");
        if (where === "writer") {
          writer.openWriter();
          el = document.querySelector('#writer-doc .wr-beat[data-id="r1"]');
        }
        type(el, "Shot " + open_ + name + close);
        assert.equal(field("r1", "audioText"), "Shot " + tag(cat, escaped(name)));
        assert.ok(records().some(([c, n]) => c === cat && n === name), "the " + cat + " record is there");
        soloUndo.undo();
        assert.equal(field("r1", "audioText"), escaped("Shot " + open_ + name + close));
      });
    }
  }
}

test("a bracket wrap holding two |sfx| and ^cast^ wraps makes one prop tag with the full text", async () => {
  await open([{ id: "r1", visualText: "", audioText: "" }]);
  type(cellOf("r1", "visualText"), "[a |b| c ^d^ e]");
  assert.equal(field("r1", "visualText"), tag("prop", "a |b| c ^d^ e"));
});

test("Tab after [dial |up completes the open prop tag, not a |sfx| tag inside it", async () => {
  await open([{ id: "r1", visualText: "", audioText: "" },
    { id: "r2", visualText: tag("sound", "upbeat") + " " + tag("prop", "dial |upbeat| now"), audioText: "" }]);
  const el = cellOf("r1", "visualText");
  const proto = window.Range.prototype;
  const rects = proto.getClientRects;
  proto.getClientRects = () => [{ right: 0, top: 0 }];
  try {
    type(el, "[dial |up");
    assert.equal(key(el, "Tab").defaultPrevented, true, "Tab takes the completion");
  } finally { proto.getClientRects = rects; }
  assert.equal(field("r1", "visualText"), tag("prop", "dial |upbeat| now"));
});

async function typedListBox(where, column) {
  await open([{ id: "r1", visualText: "", audioText: "" }]);
  if (where === "split") return cellOf("r1", column);
  writer.openWriter();
  if (column === "audioText") return document.querySelector('#writer-doc .wr-beat[data-id="r1"]');
  writer.writerFlowControl().openVisual("r1");
  return document.querySelector('.wr-flow-visual-text[data-id="r1"]');
}

for (const route of ["keyboard", "beforeinput"]) {
  test(`Writer Visual: Undo via ${route} never accepts a pending keyword on Redo`, async () => {
    const el = await typedListBox("writer", "visualText");
    withCaretRects(() => type(el, "VFX: "));
    soloUndo.breakCoalescing();
    withCaretRects(() => type(el, "rain"));
    assert.ok(el.querySelector(".plain-tag-keyword"));
    assert.deepEqual(records(), []);
    if (route === "keyboard") assert.ok(key(el, "z", { ctrlKey: true }).defaultPrevented);
    else assert.equal(el.dispatchEvent(new window.InputEvent("beforeinput", {
      bubbles: true, cancelable: true, inputType: "historyUndo"
    })), false);
    assert.equal(field("r1", "visualText").replaceAll("&nbsp;", " "), "VFX: ");
    assert.deepEqual(records(), []);
    soloUndo.redo();
    assert.equal(field("r1", "visualText"), "VFX: rain");
    assert.deepEqual(records(), []);
  });
}

function withCaretRects(fn) {
  const proto = window.Range.prototype;
  const rects = proto.getClientRects;
  proto.getClientRects = () => [{ left: 40, right: 40, top: 100, bottom: 118, width: 0, height: 18 }];
  try { return fn(); } finally { proto.getClientRects = rects; }
}

const typedListShown = () => document.getElementById("tag-ghost").classList.contains("is-visible");

for (const where of ["split", "writer"]) {
  test(`in the ${where} view's Visual, Tab on the typed list's New row finishes the open VFX: tag around it and adds no Prop`, async () => {
    const el = await typedListBox(where, "visualText");
    withCaretRects(() => {
      type(el, "VFX: glow [zeb");
      assert.ok(typedListShown(), "the list offers New Prop");
      assert.equal(key(el, "Tab").defaultPrevented, true, "the open VFX: tag takes Tab");
    });
    assert.deepEqual([...el.querySelectorAll(".tag-anchor")].map((a) => [a.getAttribute("data-tag-cat"), a.textContent]), [["vfx", "glow [zeb"]]);
    assert.equal(el.querySelector(".plain-tag-keyword"), null);
    assert.deepEqual(records(), [["vfx", "glow [zeb"]]);
  });

  for (const column of ["visualText", "audioText"]) {
    test(`in the ${where} view's ${column}, Tab on the typed list's New row with nothing around it adds no item and leaves the text`, async () => {
      const el = await typedListBox(where, column);
      const tab = withCaretRects(() => {
        type(el, "Grab the [zeb");
        assert.ok(typedListShown(), "the list offers New Prop");
        return key(el, "Tab");
      });
      assert.equal(tab.defaultPrevented, false, "Tab is the editor's, as with no completion");
      assert.equal(typedListShown(), false);
      assert.equal(el.querySelector(".tag-anchor"), null);
      assert.deepEqual(records(), []);
      assert.equal(el.textContent, "Grab the [zeb");
    });
  }
}

for (const column of ["visualText", "audioText"]) {
  test(`in ${column}, Escape hides the typed list for that wrap only, and the next wrap offers it again`, async () => {
    const el = await typedListBox("split", column);
    const cell = () => cellOf(el.getAttribute("data-id"), column);
    el.focus();
    caretAt(el, 0);
    withCaretRects(() => {
      beforeinput(cell, "[Mug] [zeb");
      assert.ok(typedListShown(), "the list offers the typed name");
      key(cell(), "Escape");
      assert.equal(typedListShown(), false);
      beforeinput(cell, "ra");
      assert.equal(typedListShown(), false, "Escape holds for the rest of that wrap");
      beforeinput(cell, "]");
      beforeinput(cell, " [quokka");
      assert.ok(typedListShown(), "the next wrap has its own list");
    });
  });
}

test("[dial |up|] with the closing bracket right after the pipe makes one prop tag, and one Ctrl+Z gives the typed text back", async () => {
  await open([{ id: "r1", visualText: "", audioText: "" }]);
  type(cellOf("r1", "visualText"), "[dial |up|]");
  assert.equal(field("r1", "visualText"), tag("prop", "dial |up|"));
  soloUndo.undo();
  assert.equal(field("r1", "visualText"), "[dial |up|]");
});

test("a |sfx| wrap typed after an existing sound tag inside an open bracket leaves the existing tag alone", async () => {
  await open([{ id: "r1", visualText: "[dial " + tag("sound", "up") + " now", audioText: "" }]);
  type(cellOf("r1", "visualText"), " then |up|]");
  assert.equal(field("r1", "visualText"), "[dial " + tag("sound", "up") + " now then " + tag("sound", "up") + "]");
});

test("a bracket wrap closed around a tag made some other way leaves both as they are", async () => {
  await open([{ id: "r1", visualText: "[dial " + tag("sound", "up") + " now", audioText: "" }]);
  type(cellOf("r1", "visualText"), "]");
  assert.equal(field("r1", "visualText"), "[dial " + tag("sound", "up") + " now]");
});

for (const [html, typed] of [["\u{10400}", "|rain|"], ["<strong>a</strong>", "|b|c"], ["<em>mc</em>", "^2 and a^"]]) {
  test(`typing ${typed} straight after ${html} makes no tag, since the symbol is glued to a letter or digit`, async () => {
    await open([{ id: "r1", visualText: html, audioText: "" }]);
    const el = cellOf("r1", "visualText");
    el.appendChild(document.createTextNode(""));
    type(el, typed);
    assert.equal(el.querySelector(".tag-anchor"), null);
    assert.deepEqual(records(), []);
  });
}

for (const [typed, expected] of [["[lamp]|rain|", [["prop", "lamp"], ["sound", "rain"]]], ["|wind|^Rita^", [["sound", "wind"], ["cast", "Rita"]]]]) {
  test(`typing ${typed} makes both tags, since a finished tag is not a letter the next wrap is glued to`, async () => {
    await open([{ id: "r1", visualText: "", audioText: "" }]);
    const el = cellOf("r1", "visualText");
    type(el, typed);
    assert.deepEqual([...el.querySelectorAll(".tag-anchor")].map((a) => [a.getAttribute("data-tag-cat"), a.textContent]), expected);
    assert.deepEqual(records(), expected);
  });
}

const ATOMS = [
  ["a production tag", tag("prop", "lamp"), ".tag-anchor", false],
  ["an @mention chip", '<span class="who-anchor" data-who="Sam" contenteditable="false">@Sam</span>', ".who-anchor", false],
  ["a B-roll key", '<span class="broll-key" data-broll-id="b1" contenteditable="false">B-roll:</span>', ".broll-key", false],
  ["a video card", '<a class="video-embed-card" href="https://youtu.be/abc" contenteditable="false">Watch</a>', ".video-embed-card", true],
  ["a picture", '<img class="comment-img" data-blob="' + "a".repeat(64) + '" data-w="10" data-h="10" data-mime="image/png">', "img", true]
];

const ATOM_RECORDS = { people: [{ id: "p1", name: "Sam" }], brollShots: [{ id: "b1", name: "Pier", status: "unshot", props: [] }] };

const wrapTags = (el) => [...el.querySelectorAll(".tag-anchor")].filter((a) => a.getAttribute("data-tag-name") !== "lamp")
  .map((a) => [a.getAttribute("data-tag-cat"), a.textContent]);

function appendStored(html, rowId = "r1") {
  const doc = structuredClone(currentDocument());
  const row = doc.rows.find(row => row.id === rowId);
  row.visualText = storedHtmlFromDom(row.visualText + html);
  loadTestDocument(doc);
  soloUndo.flush();
}

function typeAt(el, where, text) {
  for (const ch of text) {
    el.focus();
    const edge = where === "before" ? el.firstChild : el.lastChild;
    const node = edge && edge.nodeType === 3 ? edge
      : where === "before" ? el.insertBefore(document.createTextNode(""), el.firstChild) : el.appendChild(document.createTextNode(""));
    node.data += ch;
    caretAt(node, node.data.length);
    el.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }));
  }
}

async function typedBeside(atom, where, typed) {
  await open([{ id: "r1", visualText: "", audioText: "" }], ATOM_RECORDS);
  appendStored(atom);
  const el = cellOf("r1", "visualText");
  typeAt(el, where, typed);
  return el;
}

for (const [label, atom, selector, media] of ATOMS) {
  for (const [where, typed, expected] of [["after", "|rain|", [["sound", "rain"]]], ["after", "^Rita^", [["cast", "Rita"]]],
    ["before", "|rain|", [["sound", "rain"]]], ["before", "^Rita^", [["cast", "Rita"]]]]) {
    test(`typing ${typed} right ${where} ${label} does what it does with a space between, as on main`, async () => {
      const spaced = wrapTags(await typedBeside(atom, where, where === "after" ? " " + typed : typed + " "));
      const el = await typedBeside(atom, where, typed);
      assert.ok(el.querySelector(selector), label + " is still in the cell");
      assert.deepEqual(wrapTags(el), spaced);
      if (!media) assert.deepEqual(wrapTags(el), expected);
    });
  }
}

const MAIN_WRAPS = { "]": ["[", "prop", false], "}": ["{", "location", false], "^": ["^", "cast", true], "~": ["~", "vfx", false],
  "|": ["|", "sound", true], ">": ["<", "gear", false] };
const MAIN_SHORTCUT_CHARS = "[]{}~<>";

function mainInsideOpenWrap(data, before, offset) {
  for (let i = before; i >= Math.max(0, offset - 61); i--) {
    const c = data.charAt(i);
    if (MAIN_SHORTCUT_CHARS.indexOf(c) === -1) continue;
    const rule = Object.values(MAIN_WRAPS).find(([o]) => o === c);
    return !!rule && !(c === "~" && data.charAt(i - 1) === c);
  }
  return false;
}

function mainWrapAt(data) {
  const close = data.charAt(data.length - 1), rule = MAIN_WRAPS[close];
  if (!rule || data.length < 2) return null;
  const [opener, cat, inner] = rule, offset = data.length;
  const openAt = data.lastIndexOf(opener, offset - 2);
  if (openAt === -1 || (opener === close && data.charAt(openAt - 1) === opener)) return null;
  if (inner && mainInsideOpenWrap(data, openAt - 1, offset)) return null;
  const phrase = data.slice(openAt + 1, offset - 1);
  if (isBlankTagName(phrase.trim()) || phrase.length > 60 || [...phrase].some((c) => MAIN_SHORTCUT_CHARS.includes(c))) return null;
  return { cat: cat, name: phrase.trim(), openAt: openAt, inner: inner };
}

const cp = String.fromCodePoint;
const MARK = /\p{M}/u;
const JOINERS_AND_SELECTORS = [[0x200C, 0x200D], [0xFE00, 0xFE0F], [0xE0100, 0xE01EF], [0x1F3FB, 0x1F3FF], [0xE0020, 0xE007F]];
const EMOJI_STYLE = [cp(0xFE0F), cp(0x20E3)];
const decorates = (c) => MARK.test(c) || JOINERS_AND_SELECTORS.some(([from, to]) => c.codePointAt(0) >= from && c.codePointAt(0) <= to);

function baseOf(chars) {
  let emoji = false;
  for (const c of chars) {
    if (!decorates(c)) return { base: c, emoji: emoji };
    if (EMOJI_STYLE.includes(c)) emoji = true;
  }
  return { base: "", emoji: emoji };
}

function approvedPlain(data, wrap, before) {
  if (!wrap.inner) return false;
  const phrase = [...data.slice(wrap.openAt + 1, data.length - 1)];
  if (/\s/.test(baseOf(phrase).base) || /\s/.test(baseOf(phrase.reverse()).base)) return true;
  const glued = baseOf([...before + data.slice(0, wrap.openAt)].reverse());
  return !glued.emoji && /[\p{L}\p{N}]/u.test(glued.base);
}

const GLUES = ["", "", "a", "2", "\u{10400}", " ", "(", ",", "x "];
const PADS = ["", "", "", " "];
const WORDS = ["rain", "Rita", "a b", "INT", "2"];
const PAIRS = [["|", "|"], ["|", "|"], ["^", "^"], ["^", "^"], ["[", "]"], ["{", "}"], ["~", "~"], ["<", ">"]];
const FILLERS = [" and ", "x", " | ", "^2", " ~", "[", "a|b", " ", "("];
const FORMATS = [["<strong>bo</strong>", "o"], ["<em>it</em>", "t"], ["<s>a2</s>", "2"], ["<strong>(</strong>", "("]];

test("typed wraps among atoms, formatting and text tag exactly as main's wrap rule does, except where a | or ^ does not touch its word", async () => {
  let seed = 1900;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); };
  const pick = (list) => list[random(list.length)];
  let mainTags = 0, approved = 0, afterBoundary = 0;
  for (let run = 0; run < 60; run++) {
    await open([{ id: "r1", visualText: "", audioText: "" }], ATOM_RECORDS);
    const expected = [], pieces = [];
    let segment = "", before = "", justTagged = false;
    for (let piece = 0; piece < 10; piece++) {
      const kind = random(5);
      if (kind === 0) {
        const [label, html] = pick(ATOMS.filter((atom) => !atom[3]));
        pieces.push(label);
        appendStored(html);
        segment = ""; before = ""; justTagged = false;
        continue;
      }
      if (kind === 1) {
        const [html, last] = FORMATS[random(FORMATS.length)];
        pieces.push(html);
        appendStored(html);
        segment = ""; before = last; justTagged = false;
        continue;
      }
      const [opener, closer] = pick(PAIRS);
      const text = kind === 2 ? pick(FILLERS) : pick(GLUES) + opener + pick(PADS) + pick(WORDS) + pick(PADS) + closer;
      pieces.push(JSON.stringify(text));
      for (const ch of text) {
        typeAt(cellOf("r1", "visualText"), "after", ch);
        segment += ch;
        const wrap = mainWrapAt(segment);
        if (!wrap) continue;
        mainTags++;
        if (wrap.openAt === 0) afterBoundary++;
        if (approvedPlain(segment, wrap, before)) { approved++; continue; }
        const last = expected[expected.length - 1];
        if (justTagged && wrap.openAt === 0 && last[0] === wrap.cat && last[2] === wrap.name) last[1] += wrap.name;
        else expected.push([wrap.cat, wrap.name, wrap.name]);
        segment = ""; before = ""; justTagged = true;
      }
    }
    assert.deepEqual(wrapTags(cellOf("r1", "visualText")), expected.map(([cat, text]) => [cat, text]), "run " + run + ": " + pieces.join(" + "));
  }
  assert.ok(mainTags > 150 && approved > 30 && afterBoundary > 30,
    "the runs cover " + mainTags + " wraps, " + approved + " approved differences and " + afterBoundary + " wraps right after an atom or formatting");
});

const CATEGORIES = ["Lu", "Ll", "Lt", "Lm", "Lo", "Mn", "Mc", "Me", "Nd", "Nl", "No", "Pc", "Pd", "Ps", "Pe", "Pi", "Pf", "Po",
  "Sm", "Sc", "Sk", "So", "Zs", "Zl", "Zp", "Cc", "Cf", "Co", "Cn"];
const EMOJI_SEQUENCES = [[0x203C, 0xFE0F], [0x1F44D, 0x1F3FD], [0x2764, 0xFE0F], [0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467],
  [0x31, 0xFE0F, 0x20E3], [0x1F1E8, 0x1F1E6], [0x1F3F4, 0xE0067, 0xE0062, 0xE0073, 0xE0063, 0xE0074, 0xE007F], [0x2639, 0xFE0E]]
  .map((points) => cp(...points));

function categorySamples() {
  let seed = 1919;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); };
  const samples = [];
  for (const gc of CATEGORIES) {
    const re = new RegExp("^[" + String.raw`\p{gc=` + gc + "}]$", "u"), found = [];
    for (let point = 0; point <= 0x1FFFF; point++) {
      if (point >= 0xD800 && point <= 0xDFFF) continue;
      if (re.test(cp(point))) found.push(cp(point));
    }
    samples.push([gc, found[0]], [gc, found[random(found.length)]]);
  }
  return samples.concat(EMOJI_SEQUENCES.map((sequence) => ["emoji", sequence]));
}

const lastPlainText = (el) => {
  const node = el.lastChild;
  return node && node.nodeType === 3 ? node.data.split(cp(0x200B)).join("") : "";
};

function typeAtStart(el, text) {
  let at = 0;
  const { id, field } = el.dataset;
  for (const ch of text) {
    el = cellOf(id, field);
    el.focus();
    const node = el.firstChild && el.firstChild.nodeType === 3 ? el.firstChild : el.insertBefore(document.createTextNode(""), el.firstChild);
    node.insertData(at, ch);
    at += ch.length;
    caretAt(node, at);
    el.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }));
  }
}

for (const [label, prefix, typed, expected] of [["double exclamation emoji", cp(0x203C, 0xFE0F), "|rain|", [["sound", "rain"]]],
  ["thumbs up with a skin tone", cp(0x1F44D, 0x1F3FD), "^Rita^", [["cast", "Rita"]]], ["keycap one", cp(0x31, 0xFE0F, 0x20E3), "|rain|", [["sound", "rain"]]],
  ["e with a combining accent", "e" + cp(0x301), "|rain|", []], ["a lone combining accent", cp(0x301), "|rain|", [["sound", "rain"]]]]) {
  test(`typing ${typed} straight after ${label} reads the base character, as main does for emoji`, async () => {
    await open([{ id: "r1", visualText: prefix, audioText: "" }]);
    const el = cellOf("r1", "visualText");
    typeAt(el, "after", typed);
    assert.deepEqual(wrapTags(el), expected);
  });
}

test("a character of every Unicode category, or an emoji sequence, beside a | or ^ wrap tags as main does, except where the approved rule decides", async () => {
  const cases = [];
  for (const [gc, sample] of categorySamples()) {
    for (const wrap of ["|rain|", "^Rita^"]) {
      for (const prefix of [sample, "x " + sample, "a" + sample]) cases.push({ gc, sample, wrap, prefix });
      cases.push({ gc, sample, wrap, suffix: sample });
    }
  }
  const ROWS = 40;
  const asHtml = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const storedText = (html) => {
    const holder = document.createElement("div");
    holder.innerHTML = html;
    return holder.textContent;
  };
  let approved = 0, tagged = 0, notKept = 0;
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i], rowId = "r" + (i % ROWS);
    if (i % ROWS === 0) await open(Array.from({ length: ROWS }, (_, n) => ({ id: "r" + n, visualText: "", audioText: "" })));
    appendStored(asHtml(c.prefix ?? c.suffix), rowId);
    if (storedText(field(rowId, "visualText")) !== (c.prefix ?? c.suffix)) { notKept++; continue; }
    let expected = [];
    if (c.prefix !== undefined) {
      typeAt(cellOf(rowId, "visualText"), "after", c.wrap.slice(0, -1));
      const segment = lastPlainText(cellOf(rowId, "visualText")) + c.wrap.slice(-1);
      const main = mainWrapAt(segment);
      typeAt(cellOf(rowId, "visualText"), "after", c.wrap.slice(-1));
      if (main && approvedPlain(segment, main, "")) approved++;
      else if (main) expected = [[main.cat, main.name]];
    } else {
      typeAtStart(cellOf(rowId, "visualText"), c.wrap);
      expected = [[c.wrap === "|rain|" ? "sound" : "cast", c.wrap.slice(1, -1)]];
    }
    tagged += expected.length;
    const label = c.gc + " " + [...c.sample].map((ch) => "U+" + ch.codePointAt(0).toString(16).toUpperCase()).join(" ");
    assert.deepEqual(wrapTags(cellOf(rowId, "visualText")), expected, label + " " + (c.prefix !== undefined ? "before " : "after ") + c.wrap);
  }
  assert.ok(tagged > 300 && approved > 40 && notKept < cases.length / 10,
    tagged + " tags, " + approved + " approved differences, " + notKept + " samples a document does not keep");
});

for (const html of ["<strong>a </strong>", "<strong>(</strong>", "a<br>"]) {
  test(`typing |rain| straight after ${html} makes a sound tag`, async () => {
    await open([{ id: "r1", visualText: html, audioText: "" }]);
    const el = cellOf("r1", "visualText");
    el.appendChild(document.createTextNode(""));
    type(el, "|rain|");
    assert.deepEqual(records(), [["sound", "rain"]]);
  });
}

for (const [typed, cat, name] of [["{INT|E", "location", "INT|EXT"], ["x^2 and ^Ri", "cast", "Rita"]]) {
  test(`typing ${typed} offers the ${cat} completion ${name}`, async () => {
    await open([{ id: "r1", visualText: "", audioText: "" },
      { id: "r2", visualText: tag("sound", "rain ambience") + tag("location", "INT|EXT") + tag("cast", "Rita"), audioText: "" }]);
    const proto = window.Range.prototype;
    const rects = proto.getClientRects;
    proto.getClientRects = () => [{ right: 0, top: 0 }];
    try {
      type(cellOf("r1", "visualText"), typed);
      const list = productionTags.tagGhost;
      const on = list?.rows[list.hi];
      assert.equal(on?.kind === "item" ? on.item.name : null, name);
      assert.equal(list?.cat, cat);
    } finally { proto.getClientRects = rects; }
  });
}

test("the Tag button's category menu shows each category's wrap, and typing that wrap makes that category", async () => {
  await open([{ id: "r1", visualText: "", audioText: "" }]);
  const el = cellOf("r1", "visualText");
  el.focus();
  setCellSelection(el, 0, 0);
  const wrap = el.closest(".field-wrap");
  wrap.querySelector('[data-cmd="tag"]').click();
  const shown = [...wrap.querySelectorAll(".tag-toolbar-choice")].map((b) => [b.getAttribute("data-tag-cat"), b.querySelector(".tag-cat-wrap").textContent.replace(" ", "")]);
  key(el, "Escape");
  assert.deepEqual(shown.map(([cat]) => cat), ["prop", "location", "cast", "vfx", "sound", "gear"]);
  for (const [cat, pair] of shown) {
    await open([{ id: "r1", visualText: "", audioText: "" }]);
    type(cellOf("r1", "visualText"), pair.charAt(0) + "thing" + pair.charAt(1));
    assert.deepEqual(records(), [[cat, "thing"]], pair);
  }
});

test("each wrap the Tagging reference shows makes the category of its row", async () => {
  const rows = [...document.querySelectorAll("#tagging-help .tagging-help-table tbody tr")];
  assert.equal(rows.length, 6);
  for (const row of rows) {
    const cat = row.querySelector("th .tag-sample").getAttribute("data-tag-cat");
    const wrap = row.querySelector("td:nth-child(2) code").textContent;
    await open([{ id: "r1", visualText: "", audioText: "" }]);
    type(cellOf("r1", "visualText"), wrap.replace("text", "thing"));
    assert.deepEqual(records(), [[cat, "thing"]], wrap);
  }
});

test("^name^ makes the same Cast tag and record as Cast: name and Tab, and as Select and Tag", async () => {
  await open([{ id: "r1", visualText: "", audioText: "" }, { id: "r2", visualText: "", audioText: "" }, { id: "r3", visualText: "Maya", audioText: "" }]);
  type(cellOf("r1", "visualText"), "^Maya^");
  const plain = cellOf("r2", "visualText");
  type(plain, "Cast: Maya");
  assert.equal(key(plain, "Tab").defaultPrevented, true, "Tab completes the Cast: keyword");
  const picked = cellOf("r3", "visualText");
  picked.focus();
  setCellSelection(picked, 0, 4);
  const wrap = picked.closest(".field-wrap");
  wrap.querySelector('[data-cmd="tag"]').click();
  document.querySelector('.tag-field .tag-field-row .tag-sample[data-tag-cat="cast"]').click();
  assert.equal(document.querySelector(".tag-field"), null);
  assert.equal(field("r1", "visualText"), tag("cast", "Maya"));
  assert.equal(field("r2", "visualText"), field("r1", "visualText"));
  assert.equal(field("r3", "visualText"), field("r1", "visualText"));
  assert.deepEqual(records(), [["cast", "Maya"]]);
});
