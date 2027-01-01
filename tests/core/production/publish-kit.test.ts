import { test } from "node:test";
import assert from "node:assert/strict";
import { markerPatch, publishKit, readMarkerTimes, readPublishTime, rowPatch } from "../../../src/core/production/publish-kit.ts";
import { createPublishSources } from "../../../src/core/production/publish-sources.ts";
import type { PublishDocument, PublishSources } from "../../../src/core/production/publish-sources.ts";
import type { PresentedProductionEntry } from "../../../src/core/production/index.ts";
import { deepFreeze } from "../../../src/core/document/freeze.ts";
import { T, mapDecoder, readersOver } from "./cells.ts";

const scene = (ref: string, start: number, length: number, name = "Scene " + ref) => ({ ref, letter: ref.toUpperCase(), name, start, length });
const sources = (over: Partial<PublishSources> = {}): PublishSources => ({
  scenes: [scene("a", 0, 20), scene("b", 20, 40), scene("c", 60, 5), scene("d", 65, 35)], total: 100, links: [], credits: [], firstWords: "", ...over
});
const times = (fields = {}, from = sources()) => publishKit(from, fields).chapters.filter(c => c.time !== null).map(c => (c.estimated ? "~" : "") + c.time + " " + c.name);
const problems = (fields = {}, from = sources()) => publishKit(from, fields).chapters.filter(c => c.problem).map(c => c.ref + ": " + c.problem?.text);

test("a chapter time is read as a clock, as seconds or as minutes and seconds", () => {
  assert.deepEqual(["1:05", "1:02:05", "65", "1m 5s", "2m", "45s", " 0:07 "].map(readPublishTime), [65, 3725, 65, 65, 120, 45, 7]);
  assert.equal(readPublishTime("  "), null);
  for (const bad of ["1:75", "soon", "1:2:3:4", "-4", "1.5"]) assert.ok(Number.isNaN(readPublishTime(bad)), bad);
});

test("scenes become chapters with estimated times, and a scene under ten seconds joins the one above", () => {
  const kit = publishKit(sources(), {});
  assert.deepEqual(times(), ["0 Scene a", "~20 Scene b", "~65 Scene d"]);
  assert.equal(kit.chapters[2]?.joins, "Scene b");
  assert.equal(kit.estimates, 2);
  assert.deepEqual(problems(), []);
});

test("a real time moves the estimates around it, and the final length moves the ones after the last real time", () => {
  assert.deepEqual(times({ "chapter-b-at": 40 }), ["0 Scene a", "40 Scene b", "~85 Scene d"]);
  assert.deepEqual(times({ "chapter-d-at": 130 }), ["0 Scene a", "~40 Scene b", "130 Scene d"]);
  assert.deepEqual(times({ length: 200 }), ["0 Scene a", "~40 Scene b", "~130 Scene d"]);
  assert.equal(publishKit(sources(), { length: 200 }).end, 200);
});

test("times that YouTube would refuse are named on the chapter they belong to", () => {
  assert.deepEqual(problems({ "chapter-b-at": 50, "chapter-d-at": 30 }), ["d: This is before the chapter above it (0:50)."]);
  assert.deepEqual(problems({ "chapter-b-at": 50, "chapter-d-at": 54 }), ["b: 4 seconds long. YouTube needs at least 10."]);
  assert.deepEqual(problems({ "chapter-d-at": 130, length: 120 }), ["d: This is past the end of the video (2:00)."]);
  assert.deepEqual(problems({}, sources({ scenes: [scene("a", 0, 50, ""), scene("b", 50, 50)] })), ["a: This chapter needs a name."]);
});

test("a chapter added by hand has no time until one is typed, then takes its place among the others", () => {
  const own = { "chapter-own-x-own": true, "chapter-own-x-name": "Ad" };
  assert.deepEqual(problems(own), ["own-x: Type when this chapter starts."]);
  assert.equal(publishKit(sources(), own).text.includes("Ad"), false);
  assert.deepEqual(times({ ...own, "chapter-own-x-at": 45 }), ["0 Scene a", "~20 Scene b", "45 Ad", "~65 Scene d"]);
  assert.deepEqual(problems({ "chapter-own-x-own": true, "chapter-own-x-name": "Ad", "chapter-own-x-at": 30 }, sources({ scenes: [], total: 0 })), ["own-x: The first chapter has to start at 0:00."]);
});

test("the description holds the opening, chapters, ticked links and credits, then the ending, with one empty line between", () => {
  const kit = publishKit(sources({
    links: [{ ref: "l1", name: "Seal kit", url: "https://shop.example/kit", from: "Props" }, { ref: "l2", name: "Rough cut", url: "https://www.dropbox.com/cut", from: "Comment" }],
    credits: [{ ref: "c1", role: "", name: "Sam", from: "Cast", hint: "" }, { ref: "m1", role: "Music", name: "", from: "Music & SFX", hint: "Your note" }]
  }), {
    opening: "I fixed it.\nThen I used it.\n", ending: "Bye", "link-l1-on": true, "credit-c1-on": true, "credit-c1-role": "Host", "credit-m1-on": true,
    "link-own-o-own": true, "link-own-o-url": "https://me.example"
  });
  assert.equal(kit.text, [
    "I fixed it.", "Then I used it.", "", "0:00 Scene a", "0:20 Scene b", "1:05 Scene d", "",
    "Links", "Seal kit: https://shop.example/kit", "https://me.example", "", "Credits", "Host: Sam", "", "Bye"
  ].join("\n"));
  assert.deepEqual(kit.links.map(link => link.shared), [false, true, false]);
  assert.equal(kit.openingLines, 2);
  assert.equal(kit.credits[1]?.hint, "Your note");
});

test("with nothing written yet every scene is listed and no scene is called too short", () => {
  const from = sources({ scenes: [scene("a", 0, 0), scene("b", 0, 0)], total: 0 });
  assert.deepEqual(times({}, from), ["0 Scene a", "~0 Scene b"]);
  assert.deepEqual(problems({}, from), []);
  assert.equal(publishKit(from, {}).tooFew, true);
});

test("pasted markers fill the chapters after the first, without an hour the timeline starts at", () => {
  assert.deepEqual(readMarkerTimes("00:00:23:00 Meet\nno time\n1:03\n00:02:35.500 End"), { times: [23, 63, 155], hourOff: false });
  const marks = readMarkerTimes("01:00:00:00 Start\n01:00:30:12 B\n01:01:40:00 D\n01:02:00:00 Extra");
  assert.deepEqual(marks, { times: [30, 100, 120], hourOff: true });
  assert.deepEqual(markerPatch(publishKit(sources(), {}), marks), { "chapter-b-at": 30, "chapter-d-at": 100 });
  assert.deepEqual(readMarkerTimes("60:00 One\n100:00 Two\n1234:00 No"), { times: [3600, 6000], hourOff: false });
});

test("a hand-added row shows while any of its values is left, and only once", () => {
  for (const fields of [{ "link-own-x-name": "Shop" }, { "link-own-x-on": false }, { "link-own-x-own": true, "link-own-x-name": "Shop" }]) {
    assert.deepEqual(publishKit(sources(), fields).links.map(link => [link.ref, link.own]), [["own-x", true]]);
  }
  assert.deepEqual(publishKit(sources(), { "link-gone-name": "Shop" }).links, []);
});

test("removing a row takes every value stored for it and nothing else", () => {
  assert.deepEqual(rowPatch({ "link-a-own": true, "link-a-url": "https://a.example", "link-ab-own": true, opening: "Hi" }, "link", "a"), { "link-a-own": null, "link-a-url": null });
});

test("links and credits are collected from Production, the script, B-roll and open comments, each once", () => {
  const cells = mapDecoder();
  const audio = cells.html([T("Say "), T("the shop", { href: "https://shop.example/a/" }), T(" and https://plain.example/x now")]);
  const body = cells.html([T("cut https://drive.google.com/cut")]), again = cells.html([T("again https://shop.example/a")]);
  const doc = {
    sections: [], rows: [{ id: "r1", visualText: "", audioText: audio, scene: { id: "S1", name: "Meet" } }],
    comments: [{ id: "c1", rowId: "r1", body, replies: [{ id: "q", body: again }] }, { id: "c2", rowId: "r1", body: cells.html([T("https://done.example")]), resolved: true }],
    people: [{ id: "p1", name: "Jo" }, { id: "p2", name: "sam" }], brollShots: [{ id: "b1", name: "Bench", desc: "", notes: "see https://broll.example" }]
  } as unknown as PublishDocument;
  const entry = (id: string, label: string, name: string, notes = "", mentions: unknown[] = []) => ({ cat: { id, label }, name, notes, path: "", mentions }) as unknown as PresentedProductionEntry;
  const read = createPublishSources(readersOver(cells), deepFreeze);
  const found = read(doc, [
    entry("prop", "Props", "Seal kit", "buy https://kit.example."), entry("cast", "Cast", "Sam"), entry("sound", "Music & SFX", "lo-fi bed", "Licensed"),
    entry("sound", "Music & SFX", "door slam", "", [{ cue: true, text: "SFX: door slam" }])
  ]);
  assert.deepEqual(found.links.map(link => [link.name, link.url, link.from]), [
    ["Seal kit", "https://kit.example", "Props"], ["Bench", "https://broll.example", "B-roll"], ["the shop", "https://shop.example/a/", "Beat A.1"],
    ["", "https://plain.example/x", "Beat A.1"], ["", "https://drive.google.com/cut", "Comment on A.1"]
  ]);
  assert.deepEqual(found.credits.map(credit => [credit.role, credit.name, credit.from, credit.hint]), [
    ["", "Sam", "Cast", ""], ["", "Jo", "People", ""], ["Music", "", "Music & SFX", "Your note on “lo-fi bed”: Licensed"]
  ]);
  assert.match(found.firstWords, /^Say the shop/);
  const named = read({ ...doc, sections: [{ id: "own-x", name: "Meet", firstSceneId: "r1" }] } as unknown as PublishDocument, []);
  const kit = publishKit(named, { ["chapter-" + named.scenes[0]?.ref + "-at"]: 23 });
  assert.deepEqual(kit.chapters.map(chapter => [chapter.name, chapter.own]), [["Meet", false]], "a scene is never read as a hand-added chapter");
});
