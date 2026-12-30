import test from "node:test";
import assert from "node:assert/strict";
import { open, cellOf, type, typeChar, field, tag, records, writer, lastText, caretAt, key, wrapTags, appendStored, typeAt, mainWrapAt, approvedPlain } from "./_tag-wraps.mjs";
import { soloUndo } from "./_solo-undo.mjs";
import { isTagRepeatName } from "../core/document/tags.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";

function beforeinput(cell, text) {
  for (const data of text) {
    const event = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data });
    assert.equal(cell().dispatchEvent(event), false);
  }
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
  const own = currentDocument().productionTags.find(item => isTagRepeatName(item.name))?.name;
  assert.ok(own, "the second sound has its own item");
  assert.equal(field("r1", "visualText"), "[dial " + tag("sound", "up") + " now then " + tag("sound", "up").replace('name="up"', 'name="' + own + '"') + "]");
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
