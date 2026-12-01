import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const { currentDocument } = await import("../bootstrap/wiring/session-owner.ts");
const writer = await import("../features/writer/writer.ts");
const { viewFlags } = await import("../bootstrap/wiring/preferences-owner.ts");
const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { cancelPlainTag } = await import("../features/tags/plain-tags.ts");
const { setCellSelection } = await import("../features/common/cell-selection.ts");
const productionTags = await import("../features/tags/production-tags.ts");

after(closeApp);

const tag = (cat, name, text) => `<span class="tag-anchor" data-tag-cat="${cat}" data-tag-name="${name}" contenteditable="false">${text ?? name}</span>`;

let opened = 0;
async function open(rows) {
  if (viewFlags().writerOpen()) writer.closeWriter();
  cancelPlainTag();
  const doc = { schema: 2, paragraphsDecided: true, title: "Tag wraps", rows };
  const file = new File([buildSplitpageFile(exportDocumentOf(migrateRows(doc)))], "wraps-" + (++opened) + ".splitpage", { lastModified: opened });
  await openDocument({ kind: "file", file: file, handle: null, options: { skipSnapshot: true } });
  undoOwner().flush();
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
      undoOwner().undo();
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
        undoOwner().undo();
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

test("[dial |up|] with the closing bracket right after the pipe makes one prop tag, and one Ctrl+Z gives the typed text back", async () => {
  await open([{ id: "r1", visualText: "", audioText: "" }]);
  type(cellOf("r1", "visualText"), "[dial |up|]");
  assert.equal(field("r1", "visualText"), tag("prop", "dial |up|"));
  undoOwner().undo();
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
      assert.equal(productionTags.tagGhost?.entry.name, name);
      assert.equal(productionTags.tagGhost?.entry.cat.id, cat);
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
  const shown = [...wrap.querySelectorAll(".tag-toolbar-choice")].map((b) => [b.getAttribute("data-tag-cat"), b.querySelector("code").textContent]);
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
  wrap.querySelector('.tag-toolbar-picker [data-tag-cat="cast"]').click();
  assert.equal(field("r1", "visualText"), tag("cast", "Maya"));
  assert.equal(field("r2", "visualText"), field("r1", "visualText"));
  assert.equal(field("r3", "visualText"), field("r1", "visualText"));
  assert.deepEqual(records(), [["cast", "Maya"]]);
});
