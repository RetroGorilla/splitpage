import "./_dom.mjs";
import "./_preferences-started.mjs";
import "./_export-services-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { mountProductionTagsFeature as initTags } from "../bootstrap/wiring/production-tags.ts";
import {
  breakdownGroups,
  brollSummaryText,
  exportBrollBeats,
  exportComments,
  exportFacts,
  exportSummaryParts
} from "../adapters/formats/export-kit.ts";
import {
  exportDocumentOf
} from "../bootstrap/wiring/export-capture.ts";
import { exportRuns } from "../adapters/formats/export-kit.ts";
import { beatFacts } from "../adapters/formats/export-projections.ts";
import { LONG_DEMO } from "../starters/index.ts";
import { loadTestDocument } from "./_document.mjs";

initTags();

const copy = (o) => JSON.parse(JSON.stringify(o));
const demo = () => { loadTestDocument(migrateRows(copy(LONG_DEMO.state))); };

test("the document's facts: scenes, running time, target, shot count", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 8, 26, 12) });
  demo();
  const f = exportFacts(exportDocumentOf(currentDocument()));
  assert.equal(f.title, LONG_DEMO.state.title);
  assert.equal(f.beats, 30);
  assert.equal(f.runtime, "9:44");
  assert.deepEqual(f.target, { seconds: 540, text: "9:00", delta: "0:44", over: true });
  assert.equal(f.status.shot + f.status.ready + f.status.todo, 30);
  assert.equal(f.status.shot, 13);
  assert.ok(f.words > 1000);
  assert.match(f.date, /2026/);
  assert.deepEqual(exportSummaryParts(f), ["30 beats", "9:44 running time", "Target 9:00 · 0:44 over", "13 of 30 filmed"]);
});

test("a script with no target and one scene says so in the singular", () => {
  loadTestDocument(migrateRows({ schema: 2, title: "One", comments: [],
    rows: [{ id: "r0", visualText: "", audioText: "Hello there, and welcome to a line long enough to take a few seconds.", status: "todo" }] }));
  const parts = exportSummaryParts(exportFacts(exportDocumentOf(currentDocument())));
  assert.equal(parts[0], "1 beat");
  assert.equal(parts.some((p) => /Target/.test(p)), false);
  assert.equal(parts[2], "0 of 1 filmed");
  currentDocument().targetSeconds = 1;
  assert.match(exportSummaryParts(exportFacts(exportDocumentOf(currentDocument())))[2], / over$/);
  currentDocument().targetSeconds = 3600;
  assert.match(exportSummaryParts(exportFacts(exportDocumentOf(currentDocument())))[2], / under$/);
});

test("each scene's gutter: number, start timecode, read time, set by hand or not, status", () => {
  demo();
  const beats = beatFacts(exportDocumentOf(currentDocument()));
  assert.equal(beats.length, 30);
  assert.equal(beats[0].number, "A.1");
  assert.equal(beats[0].start, "00:00");
  assert.equal(beats[1].start, "00:10");
  assert.equal(beats[2].start, "00:16");
  assert.equal(beats[0].read, "0:10");
  for (let i = 1; i < beats.length; i++) assert.ok(beats[i].startSeconds >= beats[i - 1].startSeconds);
  assert.equal(beats.filter((s) => s.readSet).length, 2);
  assert.equal(beats[1].readSet, true);
  assert.deepEqual(beats[0].status, { id: "shot", label: "Filmed" });
  assert.ok(beats.some((s) => s.status.id === "ready") && beats.some((s) => s.status.id === "todo"));
});

test("the open threads are numbered down the script, a resolved one not at all", () => {
  demo();
  const nums = exportDocumentOf(currentDocument()).commentNumbers;
  const open = currentDocument().comments.filter((c) => !c.resolved);
  const resolved = currentDocument().comments.filter((c) => c.resolved);
  assert.equal(Object.keys(nums).length, open.length);
  assert.deepEqual(Object.values(nums).sort(), open.map((_, i) => i + 1));
  for (const c of resolved) assert.equal(nums[c.id], undefined);
  const list = exportComments(exportDocumentOf(currentDocument()));
  assert.equal(list.length, currentDocument().comments.length);
  const numbered = list.filter((c) => c.number);
  assert.deepEqual(numbered.map((c) => c.number), [1, 2, 3]);
  assert.equal(list[0].where, "Beat A.3 · Audio");
  assert.equal(list.find((c) => c.resolved).number, null);
});

test("nested and overlapping spans count the way the script's counter does", () => {
  const span = (id, inner) => '<span class="cmt-anchor" data-cmt="' + id + '">' + inner + "</span>";
  loadTestDocument(migrateRows({
    schema: 2, title: "t",
    rows: [
      { id: "r0", visualText: "", audioText: span("a", "one " + span("b", "two")) + " three " + span("c", "four"), status: "todo" },
      { id: "r1", visualText: span("d", "look"), audioText: span("e", "say"), status: "todo" }
    ],
    comments: ["a", "b", "c", "d", "e"].map((id) => ({
      id, rowId: id === "d" || id === "e" ? "r1" : "r0", field: id === "d" ? "visualText" : "audioText",
      author: "Ann", body: id, resolved: id === "c"
    }))
  }));
  assert.deepEqual({ ...exportDocumentOf(currentDocument()).commentNumbers }, { b: 1, a: 2, d: 3, e: 4 });
  const runs = exportRuns(currentDocument().rows[0].audioText, exportDocumentOf(currentDocument()).commentNumbers);
  const marked = runs.filter((r) => r.markers);
  assert.equal(marked.length, 1);
  assert.equal(marked[0].text, "two");
  assert.deepEqual(marked[0].markers, [1, 2]);
});

test("a comment spanning line breaks gets one marker on its last line", { timeout: 5000 }, () => {
  for (const breakCount of [1, 2, 3]) {
    const html = '<span class="cmt-anchor" data-cmt="a">First line' + '<br>'.repeat(breakCount)
      + 'last line</span><br><span class="cmt-anchor" data-cmt="b">Another comment</span>';
    const runs = exportRuns(html, { a: 1, b: 2 });
    assert.equal(runs.filter((run) => run.text === "\n").length, breakCount + 1);
    assert.deepEqual(runs.filter((run) => run.markers).map((run) => [run.text, run.markers]), [
      ["last line", [1]],
      ["Another comment", [2]]
    ]);
  }
});

test("a cell's runs carry their tag and its colour, the b-roll key, and the markers", () => {
  demo();
  const nums = exportDocumentOf(currentDocument()).commentNumbers;
  const v1 = exportRuns(currentDocument().rows[0].visualText, nums);
  const tagged = v1.filter((r) => r.tag);
  assert.ok(tagged.length >= 3);
  const pentax = tagged.find((r) => r.tag.name === "Pentax K1000");
  assert.deepEqual(pentax.tag, { cat: "prop", name: "Pentax K1000", color: "764AA2" });
  assert.equal(pentax.text, "Pentax K1000");
  const v4 = exportRuns(currentDocument().rows[3].visualText, nums);
  const key = v4.find((r) => r.broll);
  assert.ok(key, "scene 04 has a b-roll key");
  assert.match(key.text, /^B-roll/);
  const a3 = exportRuns(currentDocument().rows[2].audioText, nums);
  const m = a3.filter((r) => r.markers);
  assert.equal(m.length, 1);
  assert.deepEqual(m[0].markers, [1]);
  assert.match(m[0].text, /don't\.$/);
  assert.ok(a3.filter((r) => !r.cmt).every((r) => !("markers" in r) && !("tag" in r)));
});

test("the breakdown by category, in the panel's order and words", () => {
  demo();
  const groups = breakdownGroups(exportDocumentOf(currentDocument()));
  assert.deepEqual(groups.map((g) => g.catId), ["prop", "location", "cast", "vfx", "sound", "gear"]);
  assert.equal(groups[0].label, "Props & set dressing");
  assert.equal(groups[0].color, "764AA2");
  assert.ok(groups.every((g) => g.items.every((r) => r.catId === g.catId)));
});

test("the b-roll by scene, with each scene's start and count", () => {
  demo();
  const groups = exportBrollBeats(exportDocumentOf(currentDocument()));
  const all = groups.reduce((n, g) => n + g.items.length, 0);
  assert.equal(all, 9);
  assert.equal(groups[0].label, "Beat A.4");
  assert.equal(groups[0].start, "01:03");
  assert.equal(groups[0].done, 1);
  assert.equal(brollSummaryText(groups), "3 of 9 filmed · 1 flagged");
  const s = currentDocument().brollShots.length;
  exportBrollBeats(exportDocumentOf(currentDocument()));
  assert.equal(currentDocument().brollShots.length, s, "reading the list adds nothing to it");
});
