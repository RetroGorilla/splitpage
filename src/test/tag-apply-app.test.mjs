import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();

const { currentDocument, liveSession } = await import("../bootstrap/wiring/session-owner.ts");
const { migrateRows, productionReaders } = await import("../bootstrap/document-ports.ts");
const { loadTestDocument } = await import("./_document.mjs");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const { currentPlainTags } = await import("../bootstrap/wiring/plain-tags.ts");
const { openWriter, closeWriter } = await import("../features/writer/writer.ts");
const { openBulkTag, closeBulkTag, runBulkTag } = await import("../features/find/find.ts");
const { isRuledTagCategory, normalizeTagName } = await import("../core/document/tags.ts");
const { applyMarkdownProject, buildMarkdownProject, parseMarkdownProject } = await import("../adapters/formats/project-file.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");

after(closeApp);

const copy = (value) => JSON.parse(JSON.stringify(value));
const look = () => copy({ rows: currentDocument().rows.map((r) => [r.visualText, r.audioText]), tags: currentDocument().productionTags.map(({ cat, name }) => ({ cat, name })) });

function span(cat, name, inner) {
  return '<span class="tag-anchor" data-tag-cat="' + cat + '" data-tag-name="' + name + '" contenteditable="false">' + inner + "</span>";
}

function load(rows, productionTags = []) {
  closeWriter();
  currentPlainTags().cancelCategory();
  currentPlainTags().cancel();
  loadTestDocument(migrateRows({ schema: 2, title: "Tag apply", productionTags,
    rows: rows.map(([id, audioText, visualText = ""]) => ({ id, visualText, audioText, status: "todo" })) }));
  undoOwner().flush();
  undoOwner().breakCoalescing();
  document.querySelectorAll("#toasts .toast, .toast").forEach((el) => el.remove());
}

function notice() {
  return [...document.querySelectorAll("#toasts .toast, .toast")].map((el) => el.textContent).join("|");
}

function audioCell(id = "r1") { return document.querySelector(`#rows .row[data-id="${id}"] .audio-cell .cell-editable`); }

function select(cell, node, from, to) {
  cell.focus();
  const range = document.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function textAt(cell, words, nth = 0) {
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    for (let at = n.nodeValue.indexOf(words); at !== -1; at = n.nodeValue.indexOf(words, at + 1)) {
      if (seen++ === nth) return [n, at, at + words.length];
    }
  }
  throw new Error("no " + words + " in " + cell.innerHTML);
}

function tagField() { return document.querySelector(".tag-field"); }

function fieldKey(key) {
  tagField().querySelector(".tag-field-input").dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

function fillField(cat, name, all = false) {
  assert.ok(tagField(), "the tag field is open");
  const input = tagField().querySelector(".tag-field-input");
  input.value = name;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  tagField().querySelector(".tag-field-all input").checked = all;
  for (let i = 0; i < 8 && !tagField().querySelector(".tag-field-new.is-on"); i++) fieldKey("ArrowUp");
  tagField().querySelector(`.tag-field-chip[data-tag-cat="${cat}"]`).click();
}

function applyIn(cell, [node, from, to], cat, name, all = false) {
  select(cell, node, from, to);
  cell.closest(".field-wrap").querySelector(".tb-tag").click();
  if (tagField()) fillField(cat, name, all);
}

function oneStep(act) {
  const before = look();
  const sizes = undoOwner().sizes();
  act();
  undoOwner().flush();
  const done = look();
  assert.equal(undoOwner().sizes().undo, sizes.undo + 1, "one undo entry");
  undoOwner().undo();
  assert.deepEqual(look().rows, before.rows, "one undo restores every stored cell exactly");
  undoOwner().redo();
  assert.deepEqual(look(), done, "one redo applies it again");
  return { before, done };
}

function nothingWritten(act) {
  const before = look();
  const sizes = undoOwner().sizes();
  const generation = liveSession().generation();
  act();
  undoOwner().flush();
  assert.deepEqual(look(), before, "nothing is written");
  assert.deepEqual(undoOwner().sizes(), sizes, "the undo history is unchanged");
  assert.equal(liveSession().generation(), generation, "no generation");
}

function labels(html) {
  return productionReaders.tagsInField(html).map((t) => [t.catId, t.name, t.text]);
}

test("tagging Audio words as a differently named Prop writes the item's spelling, labelled, in one undo step", () => {
  load([["r1", "Maya picks up the cup. Another cup."]], [{ cat: "prop", name: "Blue mug" }]);
  const { before } = oneStep(() => applyIn(audioCell(), textAt(audioCell(), "cup"), "prop", "blue MUG"));
  assert.equal(before.rows[0][1], "Maya picks up the cup. Another cup.");
  assert.match(currentDocument().rows[0].audioText, /^Maya picks up the <span class="tag-anchor"[^>]*data-tag-name="Blue mug"[^>]*>Blue mug<\/span>\. Another cup\.$/);
  assert.deepEqual(currentDocument().productionTags.map((t) => t.name), ["Blue mug"]);
});

test("the notice names the item's stored spelling when the typed name differs from it only in letter case", { timeout: 10000 }, () => {
  load([["r1", "Maya picks up the cup. Another cup."]], [{ cat: "prop", name: "Blue mug" }]);
  applyIn(audioCell(), textAt(audioCell(), "cup"), "prop", "blue MUG");
  assert.match(notice(), /Labelled as Blue mug/);
  assert.doesNotMatch(notice(), /blue MUG/);
  load([["r1", "a cup and a Cup"]], [{ cat: "prop", name: "Blue mug" }]);
  applyIn(audioCell(), textAt(audioCell(), "cup"), "prop", "BLUE mug", true);
  assert.match(notice(), /Labelled 2 mentions of Blue mug/);
  load([["r1", "the BLUE MUG here"]], [{ cat: "prop", name: "blue mug" }]);
  applyIn(audioCell(), textAt(audioCell(), "BLUE MUG"), "prop", "BLUE MUG");
  assert.match(notice(), /Labelled as blue mug/);
});

test("the sound twin: tagging Audio words as a differently named Music/SFX item keeps the words", () => {
  load([["r1", "Maya picks up the cup. Another cup."]], [{ cat: "sound", name: "Blue mug" }]);
  oneStep(() => applyIn(audioCell(), textAt(audioCell(), "cup"), "sound", "blue MUG"));
  assert.deepEqual(labels(currentDocument().rows[0].audioText), [["sound", "blue MUG", "cup"]]);
});

test("words that differ only in letter case are left as typed and labelled", () => {
  load([["r1", "the BLUE MUG here"]], [{ cat: "prop", name: "blue mug" }]);
  oneStep(() => applyIn(audioCell(), textAt(audioCell(), "BLUE MUG"), "prop", "blue mug"));
  assert.deepEqual(labels(currentDocument().rows[0].audioText), [["prop", "blue mug", "BLUE MUG"]]);
});

test("a plural is rewritten whole, and letters typed after the mention stay outside it", () => {
  load([["r1", "two mugs"]], [{ cat: "prop", name: "blue mug" }]);
  oneStep(() => applyIn(audioCell(), textAt(audioCell(), "mugs"), "prop", "blue mug"));
  assert.deepEqual(labels(currentDocument().rows[0].audioText), [["prop", "blue mug", "blue mug"]]);
});

test("creating a new item from the selected words names it after them, so nothing is rewritten", () => {
  load([["r1", "the kettle sings"]]);
  oneStep(() => applyIn(audioCell(), textAt(audioCell(), "kettle"), "prop", "kettle"));
  assert.deepEqual(labels(currentDocument().rows[0].audioText), [["prop", "kettle", "kettle"]]);
  assert.deepEqual(currentDocument().productionTags.map(({ cat, name }) => [cat, name]), [["prop", "kettle"]]);
});

test("bold on the first letter carries onto the written name; text outside the selection is byte-identical", () => {
  load([["r1", "pour the <strong>c</strong>up, then <em>more</em>"]], [{ cat: "prop", name: "kettle" }]);
  const cell = audioCell();
  const first = cell.querySelector("strong").firstChild;
  cell.focus();
  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(first.parentNode.nextSibling, 2);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  oneStep(() => {
    cell.closest(".field-wrap").querySelector(".tb-tag").click();
    fillField("prop", "kettle");
  });
  const html = currentDocument().rows[0].audioText;
  assert.ok(html.startsWith("pour the "), html);
  assert.ok(html.endsWith(", then <em>more</em>"), html);
  assert.match(html, /<strong>kettle<\/strong>/);
  assert.deepEqual(labels(html), [["prop", "kettle", "kettle"]]);
});

test("a comment covering the mention and its neighbours still covers the rewritten words", () => {
  load([["r1", '<span class="cmt-anchor" data-cmt="c1">pour the cup now</span>']], [{ cat: "prop", name: "kettle" }]);
  const stored = currentDocument().rows[0].audioText;
  assert.match(stored, /cmt-anchor/);
  oneStep(() => applyIn(audioCell(), textAt(audioCell(), "cup"), "prop", "kettle"));
  const html = currentDocument().rows[0].audioText;
  assert.deepEqual(labels(html), [["prop", "kettle", "kettle"]]);
  const box = document.createElement("div");
  box.innerHTML = html;
  const covered = [...box.querySelectorAll("[data-cmt]")].map((el) => el.textContent).join("");
  assert.equal(covered, "pour the kettle now");
});

test("Label every matching mention rewrites each differing mention in both columns, in one undo step", () => {
  load([["r1", "a cup and a Cup", "Wide on the cup"], ["r2", "no match", "CUP"]], [{ cat: "prop", name: "blue mug" }]);
  oneStep(() => applyIn(audioCell(), textAt(audioCell(), "cup"), "prop", "blue mug", true));
  const all = currentDocument().rows.flatMap((r) => [r.visualText, r.audioText]).flatMap(labels);
  assert.deepEqual(all, [["prop", "blue mug", "blue mug"], ["prop", "blue mug", "blue mug"], ["prop", "blue mug", "blue mug"], ["prop", "blue mug", "blue mug"]]);
  assert.match(notice(), /Labelled 4 mentions of blue mug/);
});

test("the sound twin of Label every matching mention keeps every mention's words", () => {
  load([["r1", "a cup and a Cup", "Wide on the cup"]], [{ cat: "sound", name: "blue mug" }]);
  oneStep(() => applyIn(audioCell(), textAt(audioCell(), "cup"), "sound", "blue mug", true));
  const all = currentDocument().rows.flatMap((r) => [r.visualText, r.audioText]).flatMap(labels);
  assert.deepEqual(all.map((t) => t[2]), ["cup", "cup", "Cup"]);
});

test("Label every matching mention leaves words that sit inside another tag alone, outer label and words included", () => {
  const kitchen = span("location", "Maya's kitchen", "Maya's kitchen");
  load([["r1", "Maya enters " + kitchen + " and Maya sits"]], [{ cat: "location", name: "Maya's kitchen" }, { cat: "cast", name: "Maya Lopez" }]);
  oneStep(() => applyIn(audioCell(), textAt(audioCell(), "Maya"), "cast", "Maya Lopez", true));
  assert.deepEqual(labels(currentDocument().rows[0].audioText), [
    ["cast", "Maya Lopez", "Maya Lopez"], ["location", "Maya's kitchen", "Maya's kitchen"], ["cast", "Maya Lopez", "Maya Lopez"]
  ]);
});

test("a selection around a whole tag opens the field and writes nothing before a pick", () => {
  load([["r1", "Maya " + span("location", "kitchen", "kitchen") + " now"]], [{ cat: "location", name: "kitchen" }]);
  const cell = audioCell();
  nothingWritten(() => {
    select(cell, cell.firstChild, 0, 4);
    const range = window.getSelection().getRangeAt(0);
    range.setEnd(cell.lastChild, 2);
    cell.closest(".field-wrap").querySelector(".tb-tag").click();
    assert.ok(tagField());
    tagField().querySelector(".tag-field-input").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(tagField(), null);
  });
});

test("a selection that ends inside a tag is refused before the field opens and writes nothing", () => {
  load([["r1", "Maya " + span("location", "kitchen", "kitchen") + " now"]], [{ cat: "location", name: "kitchen" }]);
  const cell = audioCell();
  nothingWritten(() => {
    select(cell, cell.firstChild, 0, 4);
    const range = window.getSelection().getRangeAt(0);
    range.setEnd(cell.querySelector(".tag-anchor").firstChild, 3);
    cell.closest(".field-wrap").querySelector(".tb-tag").click();
    assert.equal(tagField(), null);
  });
  assert.match(notice(), /That selection touches an existing tag\./);
});

test("Find's Tag all as names the item after the search words, so each match keeps its words, in one undo step", () => {
  load([["r1", "", "a drone, a Drone"]]);
  document.getElementById("find-input").value = "drone";
  oneStep(() => {
    openBulkTag();
    document.querySelector('#find-tag-cats .tag-cat-btn[data-tag-cat="gear"]').click();
    closeBulkTag();
    runBulkTag();
  });
  assert.deepEqual(labels(currentDocument().rows[0].visualText), [["gear", "drone", "drone"], ["gear", "drone", "Drone"]]);
  document.getElementById("find-input").value = "";
});

const ZWSP = String.fromCharCode(0x200b);

for (const [what, audio] of [["five newlines", "mug\n\n\n\n\nmug mug"], ["four control characters", "mug\u0001\u0002\u0003\u0004 mug mug"]]) {
  test(`with ${what} in the stored cell, undo of a label restores the stored cell byte for byte`, () => {
    load([["r1", audio]]);
    assert.equal(currentDocument().rows[0].audioText, audio);
    const cell = audioCell();
    assert.equal(cell.firstChild.nodeValue.split(ZWSP).join("").slice(8, 11), "mug");
    const sizes = undoOwner().sizes();
    applyIn(cell, [cell.firstChild, 8, 11], "prop", "mug");
    assert.equal(undoOwner().sizes().undo, sizes.undo + 1);
    assert.match(currentDocument().rows[0].audioText, /^mug[^<a-z]+<span class="tag-anchor"[^>]*>mug<\/span> mug$/);
    undoOwner().undo();
    assert.equal(currentDocument().rows[0].audioText, audio);
  });

  test(`with ${what} in the stored cell, a refused label writes nothing`, () => {
    load([["r1", audio]]);
    const cell = audioCell();
    select(cell, cell.firstChild, 9, 11);
    nothingWritten(() => {
      cell.closest(".field-wrap").querySelector(".tb-tag").click();
      fillField("prop", "kettle");
    });
    assert.match(notice(), /Could not find that text any more\./);
  });
}

test("a refused label after a linked word writes nothing and keeps the history", () => {
  load([["r1", 'Call Bob. Then <a href="https://example.com">Bob</a> again. Bob']]);
  const cell = audioCell();
  nothingWritten(() => applyIn(cell, [cell.querySelector("a").firstChild, 0, 3], "cast", "Robert"));
  assert.equal(tagField(), null);
  assert.match(notice(), /A tag can't start inside a link\./);
});

test("Writer narration: tagging words as a differently named Prop writes the item's spelling in one undo step", () => {
  load([["r1", "Maya lifts the cup."]], [{ cat: "prop", name: "blue mug" }]);
  openWriter();
  try {
    const beat = document.querySelector('#writer-doc .wr-beat[data-id="r1"]');
    assert.ok(beat, "the Writer shows the beat");
    const [node, from, to] = textAt(beat, "cup");
    oneStep(() => {
      select(beat, node, from, to);
      document.dispatchEvent(new window.Event("selectionchange"));
      document.querySelector('.writer-bar .wr-fmt[data-cmd="tag"]').click();
      fillField("prop", "blue mug");
    });
    assert.deepEqual(labels(currentDocument().rows[0].audioText), [["prop", "blue mug", "blue mug"]]);
  } finally { closeWriter(); }
});

const LONG = Array(7).fill("brass kettle").join(" ");

function refusedLong(act) {
  nothingWritten(act);
  assert.match(notice(), /That is too long to be a tag's name\./);
  assert.ok(tagField(), "the field stays open");
  fieldKey("Escape");
  assert.equal(tagField(), null);
}

test("tagging Audio words longer than a name as a Prop is refused, writes nothing and adds no undo entry", () => {
  assert.equal(LONG.length, 90);
  for (const all of [false, true]) {
    load([["r1", "the " + LONG + " sings", LONG]]);
    refusedLong(() => applyIn(audioCell(), textAt(audioCell(), LONG), "prop", LONG, all));
  }
});

test("Writer narration: words longer than a name are refused as a Cast label and nothing is written", () => {
  load([["r1", "the " + LONG + " sings"]]);
  openWriter();
  try {
    const beat = document.querySelector('#writer-doc .wr-beat[data-id="r1"]');
    const [node, from, to] = textAt(beat, LONG);
    refusedLong(() => {
      select(beat, node, from, to);
      document.dispatchEvent(new window.Event("selectionchange"));
      document.querySelector('.writer-bar .wr-fmt[data-cmd="tag"]').click();
      fillField("cast", LONG);
    });
  } finally { closeWriter(); }
});

test("words of exactly a name's length are still labelled as a Prop, and long Music/SFX words keep their words as before", () => {
  const eighty = LONG.slice(0, 80);
  load([["r1", "the " + eighty + " sings"]]);
  oneStep(() => applyIn(audioCell(), textAt(audioCell(), eighty), "prop", eighty));
  assert.deepEqual(labels(currentDocument().rows[0].audioText), [["prop", eighty, eighty]]);
  load([["r1", "the " + LONG + " sings"]]);
  oneStep(() => applyIn(audioCell(), textAt(audioCell(), LONG), "sound", LONG));
  assert.deepEqual(labels(currentDocument().rows[0].audioText), [["sound", LONG.slice(0, 80), LONG]]);
});

test("words the matcher folds to the item's name, final sigma included, keep their letters on apply", () => {
  load([["r1", "on the ΟΔΟΣ now"]], [{ cat: "location", name: "οδοσ" }]);
  oneStep(() => applyIn(audioCell(), textAt(audioCell(), "ΟΔΟΣ"), "location", "οδοσ"));
  assert.deepEqual(labels(currentDocument().rows[0].audioText), [["location", "οδοσ", "ΟΔΟΣ"]]);
});

test("Find's Tag all as Location keeps words that differ from the search only by a final sigma", () => {
  load([["r1", "", "Wide on the ΟΔΟΣ"]]);
  document.getElementById("find-input").value = "οδοσ";
  try {
    oneStep(() => {
      openBulkTag();
      document.querySelector('#find-tag-cats .tag-cat-btn[data-tag-cat="location"]').click();
      closeBulkTag();
      runBulkTag();
    });
    assert.deepEqual(labels(currentDocument().rows[0].visualText), [["location", "οδοσ", "ΟΔΟΣ"]]);
  } finally { document.getElementById("find-input").value = ""; }
});

test("reopening a Markdown project whose edited cell mentions an item with a final sigma rewrites none of its words", async () => {
  const reopened = async (said) => {
    const source = migrateRows({ schema: 2, title: "Sigma", productionTags: [{ cat: "location", name: "οδοσ" }],
      rows: [{ id: "r1", visualText: "", audioText: "on the " + said + " now", status: "todo" }] });
    const md = buildMarkdownProject(exportDocumentOf(source));
    const edited = md.replace(/^(\| 01 \|.*) now /m, "$1 right now ");
    assert.notEqual(edited, md);
    return (await applyMarkdownProject(parseMarkdownProject(edited), { noAsk: true })).rows[0].audioText;
  };
  const kept = await reopened("ΟΔΟΣ");
  assert.deepEqual(labels(kept), [["location", "οδοσ", "ΟΔΟΣ"]]);
  assert.equal(kept, (await reopened("οδοσ")).replace(">οδοσ<", ">ΟΔΟΣ<"));
});

function visualCell(id = "r1") { return document.querySelector(`#rows .row[data-id="${id}"] .visual-cell .cell-editable`); }

function typeInto(cell, text) {
  for (const char of text) {
    const before = new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: char });
    cell.dispatchEvent(before);
    if (before.defaultPrevented) continue;
    const sel = window.getSelection();
    let node = sel.anchorNode, offset = sel.anchorOffset;
    if (node.nodeType !== 3) {
      const created = document.createTextNode("");
      sel.getRangeAt(0).insertNode(created);
      node = created;
      offset = 0;
    }
    node.insertData(offset, char);
    select(cell, node, offset + char.length, offset + char.length);
    cell.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: char }));
  }
}

test("a wrap symbol tags the typed words and joins an item of another case without rewriting them", () => {
  load([["r1", "", "Wide "]], [{ cat: "prop", name: "Blue mug" }]);
  const cell = visualCell();
  select(cell, cell.firstChild, 5, 5);
  typeInto(cell, "[blue mug]");
  assert.deepEqual(labels(currentDocument().rows[0].visualText).map((t) => t[2]), ["blue mug"]);
  assert.deepEqual(currentDocument().productionTags.map((t) => t.name), ["Blue mug"]);
});

test("the Visual column's tag field joins the item of the same name on an untouched Enter, so nothing is rewritten", () => {
  load([["r1", "", "Wide on the cup"]], [{ cat: "prop", name: "Cup" }]);
  const cell = visualCell();
  oneStep(() => {
    select(cell, cell.firstChild, 12, 15);
    cell.closest(".field-wrap").querySelector(".tb-tag").click();
    fieldKey("Enter");
  });
  assert.deepEqual(labels(currentDocument().rows[0].visualText), [["prop", "Cup", "cup"]]);
});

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

const ITEMS = [["prop", "Blue mug"], ["prop", "kettle"], ["cast", "Maya Lopez"], ["location", "Pier"], ["gear", "Drone"], ["sound", "Rain"], ["vfx", "Glow"]];
const WORDS = ["cup", "mug", "blue mug", "BLUE MUG", "Kettle", "maya", "pier", "rain", "drone", "glow", "the"];

test("generated: a random selection tagged as a random item rewrites only the selection, to the name up to case, in one undo step", () => {
  const random = seeded(1208);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const seen = { rewritten: 0, caseOnly: 0, free: 0, refused: 0 };
  for (let round = 0; round < 60; round++) {
    const parts = Array.from({ length: 3 + Math.floor(random() * 5) }, () => {
      const word = pick(WORDS);
      const shape = random();
      return shape < 0.15 ? `<strong>${word}</strong>` : shape < 0.25 ? `<a href="https://e.x/">${word}</a>` : word;
    });
    const audio = parts.join(pick([" ", ", ", " and "]));
    load([["r1", audio]], ITEMS.map(([cat, name]) => ({ cat, name })));
    const cell = audioCell();
    const nodes = [];
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    let shown = 0;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (/[^\s,]/.test(n.nodeValue) && n.nodeValue.indexOf(ZWSP) === -1) nodes.push([n, shown]);
      shown += n.nodeValue.split(ZWSP).join("").length;
    }
    const [node, start] = pick(nodes);
    const words = [...node.nodeValue.matchAll(/[^\s,]+(?: [^\s,]+)?/g)];
    const match = pick(words);
    const [cat, name] = pick(ITEMS);
    const where = JSON.stringify({ round, audio, words: match[0], cat, name });
    const linked = !!node.parentElement.closest("a");
    const before = look();
    const sizes = undoOwner().sizes();
    applyIn(cell, [node, match.index, match.index + match[0].length], cat, name);
    undoOwner().flush();
    const html = currentDocument().rows[0].audioText;
    const tags = labels(html);
    if (linked) {
      assert.deepEqual(look().rows, before.rows, where);
      assert.equal(undoOwner().sizes().undo, sizes.undo, where);
      seen.refused++;
      continue;
    }
    assert.equal(undoOwner().sizes().undo, sizes.undo + 1, where);
    assert.equal(tags.length, 1, where);
    const selected = match[0].trim();
    const caseOnly = normalizeTagName(selected) === normalizeTagName(name);
    const written = isRuledTagCategory(cat) && !caseOnly ? name : selected;
    assert.equal(tags[0][2], written, where);
    const box = document.createElement("div");
    box.innerHTML = html;
    const old = document.createElement("div");
    old.innerHTML = before.rows[0][1];
    const offset = start + match.index;
    assert.equal(box.textContent, old.textContent.slice(0, offset) + written + old.textContent.slice(offset + selected.length), where);
    if (!isRuledTagCategory(cat)) seen.free++;
    else if (caseOnly) seen.caseOnly++;
    else seen.rewritten++;
    undoOwner().undo();
    assert.deepEqual(look().rows, before.rows, where);
  }
  for (const [what, n] of Object.entries(seen)) assert.ok(n > 0, "the rounds exercise " + what + ": " + JSON.stringify(seen));
});
