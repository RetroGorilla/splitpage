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
const { undoOwner, sharedUndoRoute, breakUndoGroup } = await import("../bootstrap/wiring/undo.ts");
const { adoptReplacement, currentDocument, liveSession, runDocumentEdit, sessionStamps } = await import("../bootstrap/wiring/session-owner.ts");
const { render } = await import("../features/rows/render.ts");
const { cellEditing } = await import("../bootstrap/wiring/editor-owners.ts");
const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { renameTag } = await import("../application/commands/production-actions.ts");
const { renameRewrites } = await import("../application/commands/tag-rewrites.ts");
const { isRuledTagCategory, normalizeTagName } = await import("../core/document/tags.ts");
const { normalizeCell, tagNameOf, tagStack } = await import("../core/text/runs.ts");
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

test("B-roll locations follow a location rename and merge in one undo step each", async () => {
  await open([[span("location", "Harbour", "Harbour")]], [
    { id: "t_harbour", cat: "location", name: "Harbour" }, { id: "t_pier", cat: "location", name: "Pier" }
  ], [{ id: "bs1", name: "Wide", origin: "list", location: "HARBOUR" }, { id: "bs2", name: "Close", origin: "list", location: "Beach" }]);
  const renamed = await renamedOnce("location", "Harbour", "Old harbour");
  assert.deepEqual(renamed.done.shots.map(shot => shot.location), ["Old harbour", "Beach"]);
  const merged = await renamedOnce("location", "Old harbour", "pier");
  assert.deepEqual(merged.done.shots.map(shot => shot.location), ["Pier", "Beach"]);
});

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
  if (media.length && sharedUndoRoute()) {
    const source = copy(held());
    for (const [id, field, html] of media) source.rows.find(row => row.id === id)[field] = html;
    adoptReplacement(source);
    assert.ok(sharedUndoRoute());
  } else if (media.length) {
    media.forEach(([id, field, html]) => { currentDocument().rows.find((x) => x.id === id)[field] = html; });
    render();
    media.forEach(([id, field]) => {
      cellEditing().sync(document.querySelector('#rows .cell-editable[data-id="' + id + '"][data-field="' + field + '"]'));
      assert.match(currentDocument().rows.find((x) => x.id === id)[field], /video-embed-card/);
    });
    undoOwner().flush();
  }
  for (const [id, field] of media) assert.match(held().rows.find(row => row.id === id)[field], /video-embed-card/);
  breakUndoGroup();
}

function mentions(cat, name) {
  const key = normalizeTagName(name);
  return held().rows.flatMap((r) => [r.visualText, r.audioText]).flatMap((html) => productionReaders.tagsInField(html))
    .filter((t) => t.catId === cat && normalizeTagName(t.name) === key).map((t) => t.text);
}

async function renamedOnce(cat, from, to) {
  const before = look();
  const generation = liveSession().generation();
  const route = sharedUndoRoute();
  const depth = () => route ? route.depth() : undoOwner().sizes().undo;
  const size = depth();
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
    assert.equal(depth(), size, "and records no undo entry");
    assert.deepEqual(seen, [], "and publishes nothing");
    return { changed, before, done: before };
  }
  assert.equal(seen.filter((c) => c.kind === "edit").length, 1, "one edit is published");
  assert.equal(seen.length, 1, "nothing else is published");
  assert.equal(liveSession().generation(), generation + 1, "one generation");
  assert.equal(depth(), size + 1, "one undo entry");
  const done = look();
  (route?.actions ?? undoOwner()).undo();
  await settle();
  assert.deepEqual(look(), before, "one undo puts every word, label and name back");
  (route?.actions ?? undoOwner()).redo();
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

function runsOf(html) {
  return copy(portText.scriptCellOf(html));
}

function withoutLabels(html, ids) {
  return copy(normalizeCell(runsOf(html).map((r) => {
    if (r.atom || !r.marks.innerTags) return r;
    const rest = r.marks.innerTags.filter((id) => !ids.includes(id));
    const marks = { ...r.marks };
    if (rest.length) marks.innerTags = rest; else delete marks.innerTags;
    return { text: r.text, marks };
  })));
}

test("each ruled category: merging an inner item into the item around it leaves one label, counted once, in one step", async () => {
  for (const cat of ["prop", "cast", "gear", "location"]) {
    await open([["<strong>" + span(cat, "Big Al", "Big " + span(cat, "Al", "Al")) + "</strong> here", ""]], [{ cat, name: "Big Al" }, { cat, name: "Al" }]);
    const { before } = await renamedOnce(cat, "Al", "Big Al");
    assert.deepEqual(runsOf(held().rows[0].visualText), withoutLabels(before.rows[0][0], ["t:" + cat + ":Al"]), cat);
    assert.deepEqual(productionReaders.tagsInField(held().rows[0].visualText), [{ catId: cat, name: "Big Al", text: "Big Al" }], cat);
  }
});

const LINKED = (inner) => '<a href="https://e.x/rain" target="_blank" rel="noopener">' + inner + "</a>";

test("Music/SFX and VFX: merging an item into the item whose mention holds it leaves one label, counted once, in one undo step", async () => {
  for (const cat of ["sound", "vfx"]) {
    await open([
      ["Hear " + span(cat, "Rain on umbrella", "<strong>rain</strong> on " + LINKED(span(cat, "umbrella", "umbrella"))) + " now", ""],
      ["", span(cat, "Rain on umbrella", span(cat, "Umbrella", "<em>brolly</em>") + " in the rain") + " and " + span(cat, "umbrella", "a parasol")]
    ], [{ cat, name: "Rain on umbrella" }, { cat, name: "umbrella" }]);
    assert.equal(mentions(cat, "Rain on umbrella").length, 2);
    const { before } = await renamedOnce(cat, "umbrella", "Rain on umbrella");
    const inner = ["t:" + cat + ":umbrella", "t:" + cat + ":Umbrella"];
    assert.deepEqual(runsOf(held().rows[0].visualText), withoutLabels(before.rows[0][0], inner), cat);
    assert.deepEqual(runsOf(held().rows[1].audioText).slice(0, 2), withoutLabels(before.rows[1][1], inner).slice(0, 2), cat);
    assert.deepEqual(mentions(cat, "Rain on umbrella"), ["rain on umbrella", "brolly in the rain", "a parasol"], cat);
    assert.deepEqual(held().productionTags.filter((t) => t.cat === cat).map((t) => t.name), ["Rain on umbrella"], cat);
  }
});

test("Music/SFX: the merged item two levels down under another label also folds into the label around it", async () => {
  await open([[span("sound", "Storm", "storm at " + span("location", "Park", "the " + span("sound", "rain", "<strong>rain</strong>"))) + ".", ""]],
    [{ cat: "sound", name: "Storm" }, { cat: "sound", name: "rain" }, { cat: "location", name: "Park" }]);
  const { before } = await renamedOnce("sound", "rain", "storm");
  assert.deepEqual(runsOf(held().rows[0].visualText), withoutLabels(before.rows[0][0], ["t:sound:rain"]));
  assert.deepEqual(productionReaders.tagsInField(held().rows[0].visualText).map((t) => [t.catId, t.name, t.text]),
    [["sound", "Storm", "storm at the rain"], ["location", "Park", "the rain"]]);
});

test("Music/SFX in a cell holding a video card: the merge leaves one label and keeps the card", async () => {
  await open([[span("sound", "Rain on umbrella", "rain on " + span("sound", "umbrella", "<em>umbrella</em>")) + " " + VIDEO, ""]],
    [{ cat: "sound", name: "Rain on umbrella" }, { cat: "sound", name: "umbrella" }]);
  const { before } = await renamedOnce("sound", "umbrella", "Rain on umbrella");
  assert.match(held().rows[0].visualText, /video-embed-card/);
  assert.deepEqual(runsOf(held().rows[0].visualText), withoutLabels(before.rows[0][0], ["t:sound:umbrella"]));
  assert.deepEqual(mentions("sound", "Rain on umbrella"), ["rain on umbrella"]);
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

test("renaming an inner cast member renames the location around it and rewrites every location mention, in one step", async () => {
  const kitchen = (outer, words) => span("location", outer, span("cast", "Maya", words) + "'s kitchen");
  await open([[kitchen("Maya's kitchen", "Maya") + " at dawn", span("cast", "Maya", "MAYA")], ["", kitchen("maya's Kitchen", "maya")]],
    [{ cat: "location", name: "Maya's kitchen" }, { cat: "cast", name: "Maya" }]);
  await renamedOnce("cast", "Maya", "Maya Lopez");
  assert.deepEqual(held().productionTags.map((t) => [t.cat, t.name]), [["location", "Maya Lopez's kitchen"], ["cast", "Maya Lopez"]]);
  assert.deepEqual(mentions("location", "Maya Lopez's kitchen"), ["Maya Lopez's kitchen", "Maya Lopez's kitchen"]);
  assert.deepEqual(mentions("cast", "Maya Lopez"), ["Maya Lopez", "Maya Lopez", "Maya Lopez"]);
  assert.equal(held().rows[0].visualText, span("location", "Maya Lopez's kitchen", span("cast", "Maya Lopez", "Maya Lopez") + "'s kitchen") + " at dawn");
});

test("the cascade goes three levels out in one step, re-pointing the shot props of the renamed prop", async () => {
  const van = (cast, rest) => span("prop", "Tom's van", span("cast", "Tom", cast) + rest);
  await open([[span("location", "Tom's van garage", van("Tom", "'s van") + " garage"), van("TOM", "'S VAN")], ["^" + span("cast", "Tom", "Tom"), ""]],
    [{ id: "t_g", cat: "location", name: "Tom's van garage" }, { id: "t_v", cat: "prop", name: "Tom's van" }, { id: "t_t", cat: "cast", name: "Tom" }],
    [{ id: "bs1", name: "Van", status: "unshot", props: [{ id: "t_v", name: "Tom's van" }] }]);
  await renamedOnce("cast", "Tom", "Tom Ray");
  assert.deepEqual(held().productionTags.map((t) => [t.id, t.name]), [["t_g", "Tom Ray's van garage"], ["t_v", "Tom Ray's van"], ["t_t", "Tom Ray"]]);
  assert.deepEqual(productionReaders.tagsInField(held().rows[0].visualText).map((t) => [t.catId, t.name, t.text]),
    [["location", "Tom Ray's van garage", "Tom Ray's van garage"], ["prop", "Tom Ray's van", "Tom Ray's van"], ["cast", "Tom Ray", "Tom Ray"]]);
  assert.deepEqual(mentions("prop", "Tom Ray's van"), ["Tom Ray's van", "Tom Ray'S VAN"]);
  assert.deepEqual(held().brollShots[0].props, [{ id: "t_v", name: "Tom Ray's van" }]);
});

test("an outer takes a name its own cascade renames away, and each item keeps its id, in one step", { timeout: 10000 }, async () => {
  const van = (outer, rest) => span("prop", outer, span("cast", "Tom", "Tom") + rest);
  await open([[van("Tom's van", "'s van"), van("Tom Ray's van", " Ray's van")]],
    [{ id: "t_v", cat: "prop", name: "Tom's van" }, { id: "t_r", cat: "prop", name: "Tom Ray's van" }, { id: "t_t", cat: "cast", name: "Tom" }]);
  assert.equal((await renamedOnce("cast", "Tom", "Tom Ray")).changed, true);
  assert.deepEqual(held().productionTags.map((t) => [t.id, t.name]), [["t_v", "Tom Ray's van"], ["t_r", "Tom Ray Ray's van"], ["t_t", "Tom Ray"]]);
  assert.deepEqual(productionReaders.tagsInField(held().rows[0].audioText).map((t) => [t.catId, t.name, t.text]),
    [["prop", "Tom Ray Ray's van", "Tom Ray Ray's van"], ["cast", "Tom Ray", "Tom Ray"]]);
  assert.deepEqual(mentions("prop", "Tom Ray's van"), ["Tom Ray's van"]);
});

test("merging an inner cast member into another renames the location around it the same way, in one step", async () => {
  await open([[span("location", "Maya's kitchen", span("cast", "Maya", "Maya") + "'s kitchen"), span("cast", "Maya Lopez", "Maya Lopez")]],
    [{ cat: "location", name: "Maya's kitchen" }, { cat: "cast", name: "Maya" }, { cat: "cast", name: "Maya Lopez" }]);
  await renamedOnce("cast", "Maya", "maya lopez");
  assert.deepEqual(held().productionTags.map((t) => [t.cat, t.name]), [["location", "Maya Lopez's kitchen"], ["cast", "Maya Lopez"]]);
  assert.equal(held().rows[0].visualText, span("location", "Maya Lopez's kitchen", span("cast", "Maya Lopez", "Maya Lopez") + "'s kitchen"));
});

test("an inner rename the outer cannot follow is refused and leaves the script, the names and the undo stack exactly as they were", async () => {
  const kitchen = span("location", "Maya's kitchen", span("cast", "Maya", "Maya") + "'s kitchen");
  await open([[kitchen, VIDEO]], [{ cat: "location", name: "Maya's kitchen" }, { cat: "cast", name: "Maya" }, { cat: "location", name: "Mia's Kitchen" }]);
  assert.equal((await renamedOnce("cast", "Maya", "Mia")).changed, false, "the location's new name is taken");
  await open([[kitchen, span("location", "Maya's kitchen", "Maya's kitchen")]], [{ cat: "location", name: "Maya's kitchen" }, { cat: "cast", name: "Maya" }]);
  assert.equal((await renamedOnce("cast", "Maya", "Mia")).changed, false, "one location mention has no cast label in it");
});

test("review 1: merging Prop A into Prop A box set that encloses it keeps the kept item's name and text, and the location follows, in one step", async () => {
  const setHtml = span("prop", "A box set", span("cast", "A box", span("prop", "A", "A") + " box") + " set");
  await open([[setHtml, span("location", "A room", span("prop", "A", "A") + " room")]],
    [{ cat: "prop", name: "A" }, { cat: "cast", name: "A box" }, { cat: "prop", name: "A box set" }, { cat: "location", name: "A room" }]);
  await renamedOnce("prop", "A", "A box set");
  assert.deepEqual(held().productionTags.map((t) => [t.cat, t.name]), [["cast", "A box"], ["prop", "A box set"], ["location", "A box set room"]]);
  assert.equal(held().rows[0].visualText, span("prop", "A box set", span("cast", "A box", "A box") + " set"));
  assert.equal(held().rows[0].audioText, span("location", "A box set room", span("prop", "A box set", "A box set") + " room"));
});

const kitchenSpan = (label, words, rest = "'s kitchen") => span("location", label, span("cast", "Maya", words) + rest);

test("review 2: two location mentions side by side would join into one, so renaming Maya is refused untouched", async () => {
  await open([[kitchenSpan("Maya's kitchen", "Maya") + kitchenSpan("maya's Kitchen", "maya", "'s Kitchen"), ""]],
    [{ cat: "location", name: "Maya's kitchen" }, { cat: "cast", name: "Maya" }]);
  assert.equal((await renamedOnce("cast", "Maya", "Mia")).changed, false);
  assert.equal(productionReaders.tagsInField(held().rows[0].visualText).filter((t) => t.catId === "location").length, 2, "two boundaries stay");
});

test("reviews 3 and 4: a location mention that reads differently from its name refuses a rename or a case-only rename of Maya, keeping the bold where it was", async () => {
  const old = span("location", "Maya's kitchen", "<strong>" + span("cast", "Maya", "Maya") + "</strong>'s old kitchen");
  for (const to of ["Mia", "MAYA"]) {
    await open([[old, kitchenSpan("Maya's kitchen", "Maya")]], [{ cat: "location", name: "Maya's kitchen" }, { cat: "cast", name: "Maya" }]);
    const before = held().rows[0].visualText;
    assert.equal((await renamedOnce("cast", "Maya", to)).changed, false, to);
    assert.equal(held().rows[0].visualText, before, to);
    assert.match(before, /<strong>[^]*Maya[^]*<\/strong>'s old kitchen/);
  }
});

test("review 4: a case-only rename where every location mention matches changes the names' case and no words, in one step", async () => {
  await open([[kitchenSpan("Maya's kitchen", "maya"), kitchenSpan("Maya's kitchen", "Maya", "'s  kitchen")]], [{ cat: "location", name: "Maya's kitchen" }, { cat: "cast", name: "Maya" }]);
  await renamedOnce("cast", "Maya", "MAYA");
  assert.deepEqual(held().productionTags.map((t) => t.name), ["MAYA's kitchen", "MAYA"]);
  assert.equal(held().rows[0].visualText, span("location", "MAYA's kitchen", span("cast", "MAYA", "maya") + "'s kitchen"));
});

const CASTS = ["Tom", "Maya", "Al"];
const NOUNS = ["van", "desk", "bike"];
const PLACES = ["garage", "office", "yard"];

function pick(r, list) { return list[Math.floor(r() * list.length)]; }

function generatedChain(seed) {
  const r = rng(seed * 104729);
  const depth = 1 + (seed % 3);
  const cast = pick(r, CASTS), noun = pick(r, NOUNS), place = pick(r, PLACES);
  const names = [cast, cast + "'s " + noun, cast + "'s " + noun + " " + place].slice(0, depth);
  const cats = ["cast", "prop", "location"].slice(0, depth);
  const kind = depth > 1 && seed % 7 === 0 ? "lacks" : depth > 1 && seed % 5 === 0 ? "taken" : seed % 4 === 0 ? "merge" : seed % 6 === 1 ? "case" : "rename";
  const to = kind === "merge" ? "sam" : kind === "case" ? cast.toUpperCase() : cast + " " + pick(r, ["Ray", "Lopez", "de Vries"]);
  const kept = kind === "merge" ? "Sam" : to;
  const newNames = names.map((n) => kept + n.slice(cast.length));
  const caseOnly = kind === "case";
  const cases = [(s) => s, (s) => s.toUpperCase(), (s) => s.toLowerCase()];
  const level = (i, c) => {
    if (i === 0) return { html: span("cast", c(cast) === cast ? cast : names[0].toLowerCase(), c(cast)), segs: [{ text: c(cast), inner: true }], tags: [[0, 0]] };
    const inside = level(i - 1, c);
    const tail = c(names[i].slice(names[i - 1].length));
    const segs = [...inside.segs, { text: tail, inner: false }];
    return { html: span(cats[i], names[i], inside.html + tail), segs, tags: [[i, 0], ...inside.tags] };
  };
  const cells = [];
  for (let row = 0; row < 3 + Math.floor(r() * 3); row++) {
    cells.push([0, 1].map(() => {
      const parts = [{ html: "Beat ", plain: "Beat " }];
      const n = Math.floor(r() * 3);
      for (let k = 0; k < n; k++) {
        const roll = r();
        if (roll < 0.6) {
          const m = level(Math.floor(r() * depth), pick(r, cases));
          parts.push({ html: m.html, segs: m.segs, depth: m.tags.length });
        } else if (roll < 0.8) parts.push({ html: span("sound", "rain", "the rain"), plain: "the rain" });
        else parts.push({ html: span("cast", "Sam", "Sam"), plain: "Sam" });
        parts.push({ html: " ", plain: " " });
      }
      return parts;
    }));
  }
  const top = level(depth - 1, (s) => s);
  cells.push([[{ html: top.html, segs: top.segs, depth: depth }], [{ html: "", plain: "" }]]);
  if (kind === "lacks") cells.push([[{ html: span(cats[depth - 1], names[depth - 1], names[depth - 1]), plain: names[depth - 1] }], [{ html: "", plain: "" }]]);
  const registry = [...names.map((name, i) => ({ cat: cats[i], name })), { cat: "cast", name: "Sam" }, { cat: "sound", name: "rain" }];
  if (kind === "taken") registry.push({ cat: cats[depth - 1], name: newNames[depth - 1].toUpperCase() });
  const refused = kind === "lacks" || kind === "taken";
  const expectedNames = refused ? registry.map((t) => t.cat + "|" + t.name)
    : [...names.map((name, i) => cats[i] + "|" + (i === 0 && kind === "merge" ? null : newNames[i])).filter((x) => !x.endsWith("|null")), "cast|Sam", "sound|rain"];
  const word = (seg) => seg.inner && !caseOnly && !refused ? kept : seg.text;
  const expectedText = cells.map((row) => row.map((parts) => parts.map((p) => p.segs ? p.segs.map(word).join("") : p.plain).join("")));
  return { kind, depth, cast, to, refused, registry, cells: cells.map((row) => row.map((parts) => parts.map((p) => p.html).join(""))), expectedNames, expectedText };
}

function plainOf(html) {
  return portText.scriptCellOf(html).map((run) => run.atom ? "" : run.text).join("");
}

function modelMisses(model) {
  const misses = [];
  const names = held().productionTags.map((t) => t.cat + "|" + t.name).sort();
  if (JSON.stringify(names) !== JSON.stringify([...model.expectedNames].sort())) misses.push("names " + JSON.stringify(names));
  held().rows.forEach((row, i) => [row.visualText, row.audioText].forEach((html, f) => {
    const want = model.expectedText[i][f];
    if (plainOf(html) !== want) misses.push("text " + i + "/" + f + " " + JSON.stringify(plainOf(html)) + " not " + JSON.stringify(want));
    for (const t of productionReaders.tagsInField(html)) {
      const entry = held().productionTags.find((e) => e.cat === t.catId && normalizeTagName(e.name) === normalizeTagName(t.name));
      if (!entry) misses.push("label without item " + t.catId + " " + t.name);
      else if (isRuledTagCategory(t.catId) && !model.refused && normalizeTagName(t.text) !== normalizeTagName(entry.name)) misses.push("words " + t.text + " under " + entry.name);
    }
  }));
  return misses;
}

async function generatedRun(seed, renames) {
  const model = generatedChain(seed);
  await open(model.cells, model.registry);
  renameTag("cast", model.cast, model.to, { ...ports, renames });
  await settle();
  return { model, misses: modelMisses(model) };
}

test("generated: renaming the innermost of a one- to three-level chain renames every ruled item around it and rewrites every mention as the model says, or is refused untouched", async () => {
  const seen = { depth1: 0, depth2: 0, depth3: 0, lacks: 0, taken: 0, merge: 0, case: 0, rename: 0 };
  for (let seed = 1; seed <= 30; seed++) {
    const model = generatedChain(seed);
    seen["depth" + model.depth]++;
    seen[model.kind]++;
    await open(model.cells, model.registry);
    const result = await renamedOnce("cast", model.cast, model.to);
    const where = JSON.stringify({ seed, kind: model.kind, depth: model.depth, to: model.to });
    assert.equal(result.changed, !model.refused, where);
    assert.deepEqual(modelMisses(model), [], where);
  }
  for (const [what, n] of Object.entries(seen)) assert.ok(n > 0, "the seeds exercise " + what + ": " + JSON.stringify(seen));
});

test("generated no-op controls: a rename that skips the outer names, the rewrites or both fails the model check", async () => {
  const real = (tag, name) => renameRewrites(portText, tag, name);
  const broken = {
    "outer names": (tag, name) => (doc) => ({ ...real(tag, name)(doc), cascade: [] }),
    "cell rewrites": (tag, name) => (doc) => ({ ...real(tag, name)(doc), rewrites: [] }),
    "whole command": () => () => ({ rewrites: [], updated: 0, blocked: null, cascade: [] })
  };
  for (const [what, renames] of Object.entries(broken)) {
    let caught = 0;
    for (const seed of [2, 3, 5, 6, 8, 9]) {
      const run = await generatedRun(seed, renames);
      if (run.model.refused || run.model.depth === 1 && what === "outer names") continue;
      if (run.misses.length) caught++;
      else assert.fail(what + " left no miss for seed " + seed);
    }
    assert.ok(caught > 0, what + " was exercised");
  }
  const control = await generatedRun(2, real);
  assert.deepEqual(control.misses, [], "the real command passes the same check");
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
  const seen = { refused: 0, merged: 0, rewritten: 0, caseOnly: 0, free: 0, media: 0, castFollowed: 0, castRefused: 0 };
  for (let seed = 1; seed <= 24; seed++) {
    const r = rng(seed * 7919);
    const script = scriptOf(r);
    const outer = seed % 6 === 0;
    if (outer) script.push([span("location", "Maya's kitchen", span("cast", "Maya", "Maya") + "'s kitchen"), ""]);
    if (script.some((row) => row.some((html) => html.includes(VIDEO)))) seen.media++;
    await open(script, ITEMS.map(([cat, name]) => ({ cat, name })));
    const [cat, from] = outer ? ["location", "Maya's kitchen"] : seed % 8 === 4 ? ["cast", "Maya"] : ITEMS[Math.floor(r() * ITEMS.length)];
    const others = ITEMS.filter(([c, n]) => c === cat && n !== from);
    const pick = r();
    const to = pick < 0.35 && others.length ? caseOf(r, others[Math.floor(r() * others.length)][1])
      : pick < 0.5 ? from.toUpperCase() : pick < 0.75 ? "New " + from : "Other " + seed;
    const freeBefore = freeMentions();
    const result = await renamedOnce(cat, from, to);
    const where = JSON.stringify({ seed, cat, from, to });
    const kitchens = script.flat().join(" ");
    const nestedMaya = /data-tag-name="Maya's kitchen"[^>]*><span[^>]*data-tag-cat="cast"/.test(kitchens);
    const plainKitchen = /data-tag-name="Maya's kitchen"[^>]*>[^<]/.test(kitchens);
    const castCascade = cat === "cast" && from === "Maya" && nestedMaya;
    if (castCascade && plainKitchen) assert.equal(result.changed, false, "a kitchen mention without Maya refuses the cascade " + where);
    if (castCascade) seen[plainKitchen ? "castRefused" : "castFollowed"]++;
    if (!result.changed) {
      assert.ok(cat === "location" || castCascade && plainKitchen, where);
      seen.refused++;
      continue;
    }
    const kept = held().productionTags.find((t) => t.cat === cat && normalizeTagName(t.name) === normalizeTagName(to));
    assert.ok(kept, where);
    if (result.before.tags.length > held().productionTags.length) seen.merged++;
    const caseOnly = normalizeTagName(from) === normalizeTagName(to);
    const around = cellsAround(result.before.rows, cat, [from, to]), after = cellsAround(result.done.rows, cat, [from, to]);
    const followed = (id) => castCascade && id === "t:location:Maya's kitchen" ? "t:location:" + kept.name + "'s kitchen" : id;
    const expectedOutside = around.map((c) => c.outside.map((x) => x && [x[0], x[1].map(followed)]));
    assert.deepEqual(after.map((c) => c.outside), expectedOutside, "the text and other labels outside the mentions stay, a followed outer relabelled " + where);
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
