import "./_dom.mjs";
import "./_export-services-started.mjs";
import "./_preferences-started.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import MarkdownIt from "markdown-it";
import { liveWithAssets } from "./_export-now.mjs";
import { loadTestDocument } from "./_document.mjs";
import { zipRead } from "../adapters/formats/zip.ts";
import { buildDocx } from "../adapters/formats/docx.ts";
import { toMarkdownDoc, toMarkdownTableDoc } from "../adapters/formats/export-text.ts";
import { mergeStates } from "../bootstrap/wiring/document-merge.ts";
import "./_merge-started.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { escapeHtml } from "../core/document/text-policy.ts";
import { mountProductionTagsFeature } from "../bootstrap/wiring/production-tags.ts";

mountProductionTagsFeature();

const TYPED = "if a<b and c>d <b-cam>", ATTACK = "<img src=x onerror=alert(1)>";
const REF = { sha256: "a".repeat(64), width: 4, height: 3, mime: "image/png" };

function script(words, schema) {
  return {
    schema, docId: "d" + "1".repeat(32), title: "Typed", rev: 1, paragraphsDecided: true,
    rows: [{ id: "r1", audioText: "One two", visualText: "", updatedBy: words }],
    sections: [{ id: "H1", name: words, firstSceneId: "r1" }],
    people: [{ id: "p1", name: words }],
    productionTags: [{ id: "t1", cat: "prop", name: words, notes: words, path: words, owner: "p1", status: "needed",
      unmergedEdits: [{ field: "notes", value: words }] }],
    brollShots: [{ id: "b1", name: words, origin: "list", desc: words, notes: words, audioRef: words, location: words, owner: "p1", props: [{ id: "t1", name: words }] }],
    packaging: { thumbnails: [{ id: "K1", imageRef: REF, name: words, note: words }], titles: [{ id: "T1", text: words }], pairs: [] },
    comments: [{ id: "c1", rowId: "r1", field: "audioText", anchorId: "c1", kind: "anchor", quotedText: words, author: words, assignee: words, body: "Look",
      createdAt: "2026-10-01T10:00:00Z", resolved: true, resolvedBy: words, replies: [{ id: "c2", author: words, body: "Yes", createdAt: "2026-10-01T10:00:00Z" }] }]
  };
}

function values(doc) {
  const [tag] = doc.productionTags, [shot] = doc.brollShots, [thumb] = doc.packaging.thumbnails, [comment] = doc.comments;
  return { updatedBy: doc.rows[0].updatedBy, scene: doc.sections[0].name, person: doc.people[0].name, item: tag.name, tagNotes: tag.notes, path: tag.path, unmerged: tag.unmergedEdits[0].value,
    shot: shot.name, desc: shot.desc, notes: shot.notes, against: shot.audioRef, location: shot.location, prop: shot.props[0].name,
    picture: thumb.name, pictureNote: thumb.note, title: doc.packaging.titles[0].text, quoted: comment.quotedText, author: comment.author,
    assignee: comment.assignee, resolvedBy: comment.resolvedBy, replyAuthor: comment.replies[0].author };
}
const copy = doc => JSON.parse(JSON.stringify(doc));
const trimmed = found => new Set(Object.values(found).map(text => text.trim()));

test("a file of this version opens with every typed value as it was typed, however often it is loaded", () => {
  const once = migrateRows(script(TYPED, 3));
  assert.deepEqual([...trimmed(values(once))], [TYPED]);
  assert.deepEqual(copy(migrateRows(copy(once))), copy(once));
});

test("a file of an earlier version opens as it did, with the markup in its plain values taken out", () => {
  for (const schema of [undefined, 1, 2]) {
    const opened = migrateRows(script("<b>Bold</b> &amp; plain", schema));
    assert.deepEqual([...trimmed(values(opened))], ["Bold &amp; plain"], String(schema));
    assert.equal(opened.schema, 3);
    assert.deepEqual(copy(migrateRows(copy(opened))), copy(opened));
  }
});

test("a merge keeps the typed words of both sides", () => {
  const base = migrateRows(script("Plain", 3)), mine = copy(base), theirs = copy(base);
  mine.productionTags[0].notes = TYPED;
  mine.packaging.titles[0].text = TYPED;
  theirs.brollShots[0].notes = "use <b-cam>";
  theirs.people[0].name = "Ann <DP>";
  const { merged } = mergeStates(base, migrateRows(mine), migrateRows(theirs));
  assert.deepEqual([merged.productionTags[0].notes, merged.packaging.titles[0].text, merged.brollShots[0].notes, merged.people[0].name],
    [TYPED, TYPED, "use <b-cam>", "Ann <DP>"]);
});

test("markup typed in a plain box is words in every export", async () => {
  loadTestDocument(migrateRows(script(ATTACK, 3)));
  const [doc, assets] = liveWithAssets();
  const reader = new MarkdownIt({ html: true });
  const markdown = { script: toMarkdownDoc(doc, { export: true, assets }), table: toMarkdownTableDoc(doc, { export: true, assets }), saved: toMarkdownTableDoc(doc) };
  for (const [kind, text] of Object.entries(markdown)) {
    const holder = new window.DOMParser().parseFromString(reader.render(text), "text/html");
    assert.equal(holder.querySelectorAll("img, [onerror]").length, 0, kind);
    assert.ok(holder.body.textContent.includes(ATTACK), kind);
    assert.ok(holder.body.textContent.includes(ATTACK + " · Notes"), kind + ": the unmerged edit's heading");
  }
  const word = await zipRead(buildDocx(doc, assets).buffer);
  const parts = word.names.filter(name => /(document|comments)\.xml$/.test(name));
  assert.ok(parts.length > 0);
  for (const name of parts) {
    const xml = new TextDecoder().decode(await word.get(name));
    assert.equal(xml.includes("<img"), false, name);
    assert.ok(xml.includes("&lt;img src=x"), name);
  }
});

test("a comment's quote, body, reply and reply author reach a Markdown export readable, escaped once and never as HTML", () => {
  const words = "<b>x</b> and *y*", state = script("Plain", 3), [comment] = state.comments;
  Object.assign(comment, { quotedText: words, body: escapeHtml(words) });
  Object.assign(comment.replies[0], { author: words, body: escapeHtml(words) });
  loadTestDocument(migrateRows(state));
  const [doc, assets] = liveWithAssets();
  const reader = new MarkdownIt({ html: true });
  for (const [kind, text] of [["script", toMarkdownDoc(doc, { export: true, assets })], ["table", toMarkdownTableDoc(doc, { export: true, assets })]]) {
    const tail = text.slice(text.indexOf("## Comments"));
    const page = new window.DOMParser().parseFromString(reader.render(tail), "text/html"), shown = page.body.textContent;
    assert.equal(page.querySelectorAll("b").length, 0, kind);
    assert.equal(shown.split(words).length, 4, kind + ": the quote, the body and the reply, as typed");
    assert.equal(shown.split("<b>x</b>").length, 5, kind + ": and the reply's author");
    assert.equal(/&lt;|&amp;|\\/.test(shown), false, kind + ": nothing is escaped twice");
  }
});
