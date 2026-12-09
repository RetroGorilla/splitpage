import { bootApp, closeApp } from "./_app-boot.mjs";
import { text as portText } from "../bootstrap/wiring/ports/text.ts";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { exportDocumentOf } = await import("../bootstrap/wiring/export-capture.ts");
const { buildSplitpageFile } = await import("../adapters/formats/project-file.ts");
const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
const { currentDocument, liveSession, runDocumentEdit, sessionStamps } = await import("../bootstrap/wiring/session-owner.ts");
const { render } = await import("../features/rows/render.ts");
const { cellEditing } = await import("../bootstrap/wiring/editor-owners.ts");
const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { renameTag } = await import("../application/commands/production-actions.ts");
const { renameRewrites } = await import("../application/commands/tag-rewrites.ts");
const { isRuledTagCategory, normalizeTagName } = await import("../core/document/tags.ts");
const { tagNameOf, tagStack } = await import("../core/text/runs.ts");
const { productionReaders } = await import("../bootstrap/document-ports.ts");

after(closeApp);

const realNow = Date.now;
let clock = 21_000_000;
Date.now = () => clock;
after(() => { Date.now = realNow; });
beforeEach(() => { clock += 10_000; });

const settle = () => new Promise((r) => setImmediate(r));
const held = () => liveSession().read((doc) => doc);
const copy = (value) => JSON.parse(JSON.stringify(value));
const look = () => copy({ rows: held().rows.map((r) => [r.visualText, r.audioText]), tags: held().productionTags, shots: held().brollShots });
const ports = { run: runDocumentEdit, renames: (tag, name) => renameRewrites(portText, tag, name), stamps: sessionStamps };

function span(cat, name, inner) {
  return '<span class="tag-anchor" data-tag-cat="' + cat + '" data-tag-name="' + name + '" contenteditable="false">' + inner + "</span>";
}

const VIDEO = '<a class="video-embed-card" href="https://youtu.be/abc" contenteditable="false">Watch</a>';

let opened = 0;
async function open(rows, productionTags, brollShots = []) {
  const doc = { schema: 2, title: "Tag rule", rows: rows.map((r, i) => ({ id: "r" + i, visualText: r[0], audioText: r[1] || "", status: "todo" })),
    productionTags, brollShots, comments: [], people: [] };
  const file = new File([buildSplitpageFile(exportDocumentOf(migrateRows(doc)))], "tag-rule-" + (++opened) + ".splitpage", { lastModified: opened });
  await openDocument({ kind: "file", file: file, handle: null, options: { skipSnapshot: true } });
  undoOwner().flush();
  const media = rows.flatMap((r, i) => [0, 1].filter((f) => (r[f] || "").includes(VIDEO)).map((f) => ["r" + i, f ? "audioText" : "visualText", r[f]]));
  if (media.length) {
    media.forEach(([id, field, html]) => { currentDocument().rows.find((x) => x.id === id)[field] = html; });
    render();
    media.forEach(([id, field]) => {
      cellEditing().sync(document.querySelector('#rows .cell-editable[data-id="' + id + '"][data-field="' + field + '"]'));
      assert.match(currentDocument().rows.find((x) => x.id === id)[field], /video-embed-card/);
    });
    undoOwner().flush();
  }
  undoOwner().breakCoalescing();
}

function mentions(cat, name) {
  const key = normalizeTagName(name);
  return held().rows.flatMap((r) => [r.visualText, r.audioText]).flatMap((html) => productionReaders.tagsInField(html))
    .filter((t) => t.catId === cat && normalizeTagName(t.name) === key).map((t) => t.text);
}

async function renamedOnce(cat, from, to) {
  const before = look();
  const generation = liveSession().generation();
  const sizes = undoOwner().sizes();
  const seen = [];
  const stop = liveSession().subscribe((c) => seen.push(c));
  let changed;
  try {
    changed = renameTag(cat, from, to, ports);
    await settle();
  } finally { stop(); }
  if (!changed) {
    assert.deepEqual(look(), before, "a refused rename changes nothing");
    assert.equal(liveSession().generation(), generation, "and advances no generation");
    assert.equal(undoOwner().sizes().undo, sizes.undo, "and records no undo entry");
    assert.deepEqual(seen, [], "and publishes nothing");
    return { changed, before, done: before };
  }
  assert.equal(seen.filter((c) => c.kind === "edit").length, 1, "one edit is published");
  assert.equal(seen.length, 1, "nothing else is published");
  assert.equal(liveSession().generation(), generation + 1, "one generation");
  assert.equal(undoOwner().sizes().undo, sizes.undo + 1, "one undo entry");
  const done = look();
  undoOwner().undo();
  await settle();
  assert.deepEqual(look(), before, "one undo puts every word, label and name back");
  undoOwner().redo();
  await settle();
  assert.deepEqual(look(), done, "one redo makes it again");
  return { changed, before, done };
}

test("renaming a prop rewrites every mention in both columns in one undo step; undo brings back the words it had", async () => {
  await open([
    ["Pour " + span("prop", "mug", "the red mug") + " now", span("prop", "Mug", "mug")],
    ["<strong>" + span("prop", "mug", "MUG") + "</strong>", "plain"]
  ], [{ cat: "prop", name: "mug" }]);
  await renamedOnce("prop", "mug", "blue mug");
  assert.deepEqual(mentions("prop", "blue mug"), ["blue mug", "blue mug", "blue mug"]);
  assert.match(held().rows[0].visualText, /^Pour <span[^>]*data-tag-name="blue mug"[^>]*>blue mug<\/span> now$/);
  assert.match(held().rows[1].visualText, /<strong>blue mug<\/strong>/);
  assert.deepEqual(held().productionTags.map((t) => t.name), ["blue mug"]);
});

test("the sound twin: renaming a Music/SFX item keeps every mention's words", async () => {
  await open([["Hear " + span("sound", "rain", "the rain") + " fall", span("sound", "Rain", "rain")]], [{ cat: "sound", name: "rain" }]);
  await renamedOnce("sound", "rain", "storm");
  assert.deepEqual(mentions("sound", "storm"), ["the rain", "rain"]);
});

test("merging a prop into another rewrites its mentions to the kept spelling, folds the item and re-points shots, in one step", async () => {
  await open([[span("prop", "cup", "a cup") + ", " + span("prop", "Cup", "CUP") + ", " + span("prop", "Blue mug", "BLUE MUG"), ""]],
    [{ id: "t_cup", cat: "prop", name: "cup", owner: "", notes: "chipped", status: "have" }, { id: "t_mug", cat: "prop", name: "Blue mug" }],
    [{ id: "bs1", name: "Shelf", status: "unshot", props: [{ id: "t_cup", name: "cup" }] }]);
  assert.deepEqual(held().brollShots[0].props, [{ id: "t_cup", name: "cup" }]);
  const mugId = "t_mug";
  await renamedOnce("prop", "cup", "blue MUG");
  assert.deepEqual(mentions("prop", "Blue mug"), ["Blue mug", "Blue mug", "BLUE MUG"]);
  const props = held().productionTags.filter((t) => t.cat === "prop");
  assert.deepEqual(props.map((t) => [t.name, t.notes, t.status]), [["Blue mug", "chipped", "have"]]);
  assert.deepEqual(held().brollShots[0].props, [{ id: mugId, name: "Blue mug" }]);
});

test("the sound twin of a merge keeps every mention's words", async () => {
  await open([[span("sound", "thunder", "a rumble") + " " + span("sound", "Storm", "storm"), ""]], [{ cat: "sound", name: "thunder" }, { cat: "sound", name: "Storm" }]);
  await renamedOnce("sound", "thunder", "storm");
  assert.deepEqual(mentions("sound", "storm"), ["a rumble", "storm"]);
});

test("B11: merging an inner prop into the prop around it leaves one label, counted once, in one step", async () => {
  await open([[span("prop", "blue mug", "blue " + span("prop", "mug", "mug")) + " here", ""]], [{ cat: "prop", name: "blue mug" }, { cat: "prop", name: "mug" }]);
  await renamedOnce("prop", "mug", "blue mug");
  assert.deepEqual(productionReaders.tagsInField(held().rows[0].visualText), [{ catId: "prop", name: "blue mug", text: "blue mug" }]);
});

test("a case-only rename relabels and keeps every mention's words, even ones far from the name", async () => {
  await open([[span("prop", "blue mug", "the red mug"), ""]], [{ cat: "prop", name: "blue mug" }]);
  await renamedOnce("prop", "blue mug", "Blue Mug");
  assert.deepEqual(mentions("prop", "Blue Mug"), ["the red mug"]);
});

test("renaming an outer location keeps the cast label inside it, or is refused when the new name drops its words", async () => {
  const kitchen = span("location", "Maya's kitchen", span("cast", "Maya", "Maya") + "'s kitchen");
  await open([[kitchen, VIDEO]], [{ cat: "location", name: "Maya's kitchen" }, { cat: "cast", name: "Maya" }]);
  const refused = await renamedOnce("location", "Maya's kitchen", "The kitchen");
  assert.equal(refused.changed, false);
  await renamedOnce("location", "Maya's kitchen", "Maya's big kitchen");
  assert.deepEqual(productionReaders.tagsInField(held().rows[0].visualText).map((t) => [t.catId, t.name, t.text]),
    [["location", "Maya's big kitchen", "Maya's big kitchen"], ["cast", "Maya", "Maya"]]);
});

test("an inner label lands on its whole word in the new name; with only letters inside another word the rename is refused", async () => {
  await open([[span("location", "Al's hall", span("cast", "Al", "Al") + "'s hall"), ""]], [{ cat: "location", name: "Al's hall" }, { cat: "cast", name: "Al" }]);
  const refused = await renamedOnce("location", "Al's hall", "Small room");
  assert.equal(refused.changed, false);
  await renamedOnce("location", "Al's hall", "Hall of Al");
  assert.equal(held().rows[0].visualText, span("location", "Hall of Al", "Hall of " + span("cast", "Al", "Al")));
});

test("a cell holding a video card keeps the card through the rewrite and its undo", async () => {
  await open([["Wide", span("prop", "mug", "the mug") + " " + VIDEO]], [{ cat: "prop", name: "mug" }]);
  assert.match(held().rows[0].audioText, /video-embed-card/);
  await renamedOnce("prop", "mug", "Cup");
  assert.match(held().rows[0].audioText, /video-embed-card/);
  assert.deepEqual(mentions("prop", "Cup"), ["Cup"]);
});

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

const ITEMS = [
  ["prop", "mug"], ["prop", "Blue mug"], ["prop", "kettle"], ["gear", "Drone"], ["cast", "Maya"], ["cast", "Tom"],
  ["location", "Maya's kitchen"], ["location", "Pier"], ["sound", "rain"], ["sound", "Door slam"], ["vfx", "Glow"]
];

function caseOf(r, name) {
  const k = Math.floor(r() * 3);
  return k === 0 ? name : k === 1 ? name.toUpperCase() : name.toLowerCase();
}

function mentionHtml(r, cat, name) {
  if (cat === "location" && name === "Maya's kitchen" && r() < 0.6) return span(cat, name, span("cast", "Maya", caseOf(r, "Maya")) + "'s kitchen");
  const words = isRuledTagCategory(cat) ? caseOf(r, name) : ["the " + name, name + " again", caseOf(r, name)][Math.floor(r() * 3)];
  const html = span(cat, name, words);
  return r() < 0.3 ? "<strong>" + html + "</strong>" : r() < 0.2 ? "<em>" + html + "</em>" : html;
}

function scriptOf(r) {
  return Array.from({ length: 4 + Math.floor(r() * 4) }, () => [0, 1].map(() => {
    const parts = ["Beat"];
    const n = Math.floor(r() * 4);
    for (let i = 0; i < n; i++) {
      const [cat, name] = ITEMS[Math.floor(r() * ITEMS.length)];
      parts.push(mentionHtml(r, cat, name));
    }
    if (r() < 0.15) parts.push(VIDEO);
    return parts.join(" ");
  }));
}

function cellsAround(rows, cat, names) {
  const keys = names.map(normalizeTagName);
  const renamedId = (id) => { const t = tagNameOf(id); return !!t && t.cat === cat && keys.includes(normalizeTagName(t.name)); };
  return rows.flatMap((row) => row.map((html) => {
    const outside = [], inside = [];
    let open = false;
    for (const run of portText.scriptCellOf(html)) {
      const stack = run.atom ? [] : tagStack(run.marks);
      const chars = run.atom ? "￼" : run.text;
      if (stack.some(renamedId)) {
        if (!open) { outside.push(null); inside.push(""); open = true; }
        inside[inside.length - 1] += chars;
        continue;
      }
      open = false;
      for (const ch of chars) outside.push([ch, stack]);
    }
    return { outside, inside };
  }));
}

function freeMentions() {
  return held().rows.flatMap((row) => [row.visualText, row.audioText].map((html) => productionReaders.tagsInField(html)
    .filter((t) => !isRuledTagCategory(t.catId)).map((t) => t.text)));
}

test("generated: after a random rename or merge every mention of the renamed ruled item reads its name, free mentions keep their words, undo restores all", async () => {
  const seen = { refused: 0, merged: 0, rewritten: 0, caseOnly: 0, free: 0, media: 0 };
  for (let seed = 1; seed <= 24; seed++) {
    const r = rng(seed * 7919);
    const script = scriptOf(r);
    const outer = seed % 6 === 0;
    if (outer) script.push([span("location", "Maya's kitchen", span("cast", "Maya", "Maya") + "'s kitchen"), ""]);
    if (script.some((row) => row.some((html) => html.includes(VIDEO)))) seen.media++;
    await open(script, ITEMS.map(([cat, name]) => ({ cat, name })));
    const [cat, from] = outer ? ["location", "Maya's kitchen"] : ITEMS[Math.floor(r() * ITEMS.length)];
    const others = ITEMS.filter(([c, n]) => c === cat && n !== from);
    const pick = r();
    const to = pick < 0.35 && others.length ? caseOf(r, others[Math.floor(r() * others.length)][1])
      : pick < 0.5 ? from.toUpperCase() : pick < 0.75 ? "New " + from : "Other " + seed;
    const freeBefore = freeMentions();
    const result = await renamedOnce(cat, from, to);
    const where = JSON.stringify({ seed, cat, from, to });
    if (!result.changed) {
      assert.equal(cat, "location", where);
      seen.refused++;
      continue;
    }
    const kept = held().productionTags.find((t) => t.cat === cat && normalizeTagName(t.name) === normalizeTagName(to));
    assert.ok(kept, where);
    if (result.before.tags.length > held().productionTags.length) seen.merged++;
    const caseOnly = normalizeTagName(from) === normalizeTagName(to);
    const around = cellsAround(result.before.rows, cat, [from, to]), after = cellsAround(result.done.rows, cat, [from, to]);
    assert.deepEqual(after.map((c) => c.outside), around.map((c) => c.outside), "the text and other labels outside the mentions stay " + where);
    if (isRuledTagCategory(cat) && !caseOnly) {
      seen.rewritten++;
      for (const words of mentions(cat, kept.name)) assert.equal(normalizeTagName(words), normalizeTagName(kept.name), where);
    } else {
      if (caseOnly) seen.caseOnly++;
      assert.deepEqual(after.map((c) => c.inside), around.map((c) => c.inside), "the mentions keep their words " + where);
    }
    if (!isRuledTagCategory(cat)) seen.free++;
    assert.deepEqual(freeMentions(), freeBefore, where);
  }
  for (const [what, n] of Object.entries(seen)) assert.ok(n > 0, "the seeds exercise " + what + ": " + JSON.stringify(seen));
});
