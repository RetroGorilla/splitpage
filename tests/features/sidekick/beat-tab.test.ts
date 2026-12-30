import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveDocumentNumbering } from "../../../src/core/document/numbering.ts";
import { beatTabHtml, beatView } from "../../../src/features/sidekick/beat-tab.ts";
import { inspectorHtml, steppedPlace } from "../../../src/features/sidekick/inspector.ts";
import { SIDEKICK_ENTRIES, SIDEKICK_SHOTS, plainText, sidekickDocument } from "./fixtures.ts";

function view(rowId: string | null) {
  const doc = sidekickDocument();
  const built = beatView({ doc, numbering: deriveDocumentNumbering(doc), rowId, entries: SIDEKICK_ENTRIES, shots: SIDEKICK_SHOTS, plain: plainText });
  assert.ok(built);
  return built;
}

test("the Beat tab gathers on-set items, B-roll, post items and open comments for the current beat", () => {
  const beat = view("a");
  assert.equal(beat.label, "A.1");
  assert.equal(beat.index, 0);
  assert.equal(beat.total, 3);
  assert.equal(beat.snippet, "Forty dollars at a flea market.");
  assert.equal(beat.openComments, 2);
  const byId = Object.fromEntries(beat.sections.map((section) => [section.id, section]));
  assert.deepEqual(byId.onset?.items.map((item) => item.id), ["prop:pentax", "location:market"]);
  assert.equal(byId.onset?.stat, "1 to prep");
  assert.deepEqual(byId.post?.items.map((item) => item.id), ["vfx:price"]);
  assert.equal(byId.post?.stat, "1 to do");
  assert.deepEqual(byId.broll?.items.map((item) => item.id), ["s1", "s2"]);
  assert.equal(byId.broll?.stat, "Reshoot");
  assert.equal(byId.broll?.warn, true);
  assert.equal(byId.broll?.linkLabel, "All 3");
  assert.deepEqual(byId.comments?.items.map((item) => item.id), ["c1"], "resolved threads stay out");
  assert.equal(byId.comments?.linkLabel, "All 2");
  const comment = byId.comments?.items[0];
  assert.equal(comment?.kind === "comment" ? comment.body : null, "Too fast");
});

test("with no focused beat the first beat is shown, and an empty beat says so in every section", () => {
  assert.equal(view(null).rowId, "a");
  assert.equal(view("gone").rowId, "a");
  const empty = view("c");
  assert.equal(empty.label, "A.3");
  for (const section of empty.sections) assert.deepEqual(section.items, []);
  const html = beatTabHtml(empty);
  assert.match(html, /No props, locations, cast or gear tagged in A\.3\./);
  assert.match(html, /No B-roll linked to A\.3\./);
  assert.match(html, /data-step-beat="1" aria-label="Next beat" title="Next beat" disabled/);
});

test("the Beat tab markup escapes document text and carries the jump links", () => {
  const html = beatTabHtml(view("a"));
  assert.match(html, /data-link="workspace" data-workspace="production"/);
  assert.match(html, /data-link="workspace" data-workspace="post"/);
  assert.match(html, /data-link="broll"/);
  assert.match(html, /data-link="comments"/);
  assert.match(html, /data-step-beat="-1" aria-label="Previous beat" title="Previous beat" disabled/);
  assert.doesNotMatch(html, /<b>Too<\/b>/);
});

test("a shot is listed by its name, by the text under its line when it has none, and else as untitled", () => {
  const doc = sidekickDocument();
  const shot = (id: string, name: string | undefined, desc: string) => ({ ...SIDEKICK_SHOTS[0], id, name, desc });
  const shots = [shot("named", "Gulls over the Kettle", "Tripod set low"), shot("unnamed", "  ", "Price tag"), shot("bare", undefined, "")] as unknown as typeof SIDEKICK_SHOTS;
  const built = beatView({ doc, numbering: deriveDocumentNumbering(doc), rowId: "a", entries: [], shots, plain: plainText });
  const items = built?.sections.find(section => section.id === "broll")?.items ?? [];
  assert.deepEqual(items.map(item => item.kind === "shot" ? item.name : null), ["Gulls over the Kettle", "Price tag", "Untitled shot"]);
});

test("the inspector shows one item with its place in the section and steps within it", () => {
  const broll = view("a").sections.find((section) => section.id === "broll");
  assert.ok(broll);
  const first = { section: broll, index: 0 };
  const html = inspectorHtml(first);
  assert.match(html, /← Back/);
  assert.match(html, /1\/2/);
  assert.match(html, /Hands on the strap/);
  assert.match(html, /<dt>Owner<\/dt><dd>Sam<\/dd>/);
  assert.match(html, /data-inspector="prev" aria-label="Previous" title="Previous" disabled/);
  const second = steppedPlace(first, 1);
  assert.equal(second.index, 1);
  assert.match(inspectorHtml(second), /2\/2/);
  assert.match(inspectorHtml(second), /Reshoot/);
  assert.equal(steppedPlace(second, 1).index, 1);
  assert.equal(steppedPlace(first, -1).index, 0);
});

test("the inspector names the workspace it opens for a tag", () => {
  const sections = view("a").sections;
  const post = sections.find(section => section.id === "post");
  const onset = sections.find(section => section.id === "onset");
  assert.ok(post && onset);
  assert.match(inspectorHtml({ section: post, index: 0 }), /data-inspector="open">Show in Post</);
  assert.match(inspectorHtml({ section: onset, index: 0 }), /data-inspector="open">Show in Production</);
});

test("a beat lists its own VFX tags by the words in the script, one line for each, and never a stored key", () => {
  const price = SIDEKICK_ENTRIES.find(entry => entry.key === "vfx:price");
  assert.ok(price);
  const mention = (rowId: string, rowIndex: number, text: string) => ({ rowId, rowIndex, field: "visualText", text });
  const entries = [{ ...price, key: "vfx:zoom", name: "zoom ~abcdefgh1", mentions: [mention("a", 0, "zoom in"), mention("a", 0, "zoom out"), mention("b", 1, "zoom past")] }] as unknown as typeof SIDEKICK_ENTRIES;
  const doc = sidekickDocument();
  const post = (rowId: string) => beatView({ doc, numbering: deriveDocumentNumbering(doc), rowId, entries, shots: [], plain: plainText })?.sections.find(({ id }) => id === "post");
  const html = (rowId: string) => {
    const built = beatView({ doc, numbering: deriveDocumentNumbering(doc), rowId, entries, shots: [], plain: plainText });
    assert.ok(built);
    return beatTabHtml(built).replace(/ data-[a-z-]+="[^"]*"/g, "");
  };
  assert.equal(post("a")?.items.length, 2);
  assert.equal(new Set(post("a")?.items.map(({ id }) => id)).size, 2);
  assert.equal(post("b")?.items.length, 1);
  assert.match(html("a"), /zoom in[^]*zoom out/);
  assert.doesNotMatch(html("a"), /zoom past|abcdefgh1/);
  assert.match(html("b"), /zoom past/);
});
