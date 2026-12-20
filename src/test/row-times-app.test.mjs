import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";

window.Element.prototype.scrollBy = function () {};
window.Element.prototype.scrollIntoView = function () {};
await bootApp();
after(closeApp);

const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { currentDocument, liveSession } = await import("../bootstrap/wiring/session-owner.ts");
const { productionReaders } = await import("../bootstrap/document-ports.ts");
const { setHideShotBeats } = await import("../bootstrap/wiring/hide-shot.ts");
const { sceneView } = await import("../bootstrap/wiring/editor-owners.ts");
const { archiveBeatCommand, moveBeatCommand } = await import("../application/commands/rows.ts");
const { setBeatLength } = await import("../features/rows/read-time.ts");
const { wordsPerMinuteSetting } = await import("../application/commands/document-settings.ts");
const { nativeDocumentSetting } = await import("../bootstrap/wiring/ports/shared-commands.ts");
const { paintRowTimes } = await import("../features/rows/render.ts");
const { soloUndo } = await import("./_solo-undo.mjs");

const SECTIONS = [{ id: "first", name: "First", firstSceneId: "a" }, { id: "second", name: "Second", firstSceneId: "c" }];
const TEN_WORDS = "one two three four five six seven eight nine ten";

const timed = (...lengths) => lengths.map((lengthSeconds, i) => ({ id: "abcdef"[i], audioText: "One", visualText: "", lengthSeconds }));
const spoken = count => Array.from({ length: count }, (_, i) => ({ id: "abcdef"[i], audioText: TEN_WORDS, visualText: "" }));

async function open(rows, sections = SECTIONS) {
  const file = new File([JSON.stringify({ schema: 2, title: "Times", wordsPerMinute: 150, rows, sections })], "times.splitpage");
  await openDocument({ kind: "file", file, handle: null, options: { skipSnapshot: true } });
  soloUndo.flush();
}

function run(command) {
  assert.equal(liveSession().run(command).kind, "applied");
  soloUndo.breakCoalescing();
}

const totals = () => Object.fromEntries(Array.from(document.querySelectorAll("#rows [data-section-total]"), el => [el.dataset.sectionTotal, el.textContent]));
const starts = () => Object.fromEntries(Array.from(document.querySelectorAll("#rows > .row"), el => [el.dataset.id, el.querySelector(".row-start").textContent]));
const reads = () => Object.fromEntries(Array.from(document.querySelectorAll("#rows > .row"), el => [el.dataset.id, el.querySelector(".row-read").textContent]));

test("one lookup refreshes every section total including duplicate displays", async t => {
  await open(timed(1, 2, 3, 4));
  const extra = document.createElement("span");
  extra.dataset.sectionTotal = "second";
  const unknown = document.createElement("span");
  unknown.dataset.sectionTotal = "gone";
  unknown.textContent = "kept";
  document.body.append(extra, unknown);
  t.after(() => { extra.remove(); unknown.remove(); });
  const shown = Array.from(document.querySelectorAll("[data-section-total]"));
  shown.forEach(el => { if (el !== unknown) el.textContent = ""; });
  const queries = t.mock.method(document, "querySelectorAll");
  paintRowTimes();
  assert.deepEqual(shown.map(el => el.textContent), ["0:03", "0:07", "0:07", "kept"]);
  assert.equal(queries.mock.calls.filter(call => call.arguments[0].includes("data-section-total")).length, 1);
});

test("a refresh works out each beat's length once, inside a section or not", async t => {
  await open(spoken(6), [{ id: "late", name: "Late", firstSceneId: "c" }]);
  const counted = t.mock.method(productionReaders, "wordCount");
  paintRowTimes();
  assert.equal(counted.mock.callCount(), 6);
  assert.deepEqual(totals(), { late: "0:16" });
});

test("a document with no section looks no totals up", async t => {
  await open(timed(1, 2), []);
  const queries = t.mock.method(document, "querySelectorAll");
  paintRowTimes();
  assert.equal(queries.mock.calls.filter(call => call.arguments[0].includes("data-section-total")).length, 0);
  assert.deepEqual(starts(), { a: "00:00", b: "00:01" });
});

test("fractional estimates are added before rounding, and a new pace repaints them", async () => {
  await open(spoken(4).map(row => ({ ...row, audioText: "one two three four five six" })));
  assert.deepEqual(reads(), { a: "0:02", b: "0:02", c: "0:02", d: "0:02" });
  assert.deepEqual(starts(), { a: "00:00", b: "00:02", c: "00:05", d: "00:07" });
  assert.deepEqual(totals(), { first: "0:05", second: "0:05" });
  assert.ok(nativeDocumentSetting(wordsPerMinuteSetting(60)));
  assert.deepEqual(starts(), { a: "00:00", b: "00:06", c: "00:12", d: "00:18" });
  assert.deepEqual(totals(), { first: "0:12", second: "0:12" });
});

test("a zero length, a set length and an estimate add up, and undo and redo repaint them", async () => {
  await open([{ ...spoken(1)[0], lengthSeconds: 0 }, ...spoken(4).slice(1)]);
  const before = { starts: starts(), totals: totals() };
  assert.deepEqual(before, { starts: { a: "00:00", b: "00:00", c: "00:04", d: "00:08" }, totals: { first: "0:04", second: "0:08" } });
  assert.equal(setBeatLength("b", 65), true);
  const changed = { starts: { a: "00:00", b: "00:00", c: "01:05", d: "01:09" }, totals: { first: "1:05", second: "0:08" } };
  assert.deepEqual({ starts: starts(), totals: totals() }, changed);
  assert.equal(soloUndo.undo().ok, true);
  assert.deepEqual({ starts: starts(), totals: totals() }, before);
  assert.equal(soloUndo.redo().ok, true);
  assert.deepEqual({ starts: starts(), totals: totals() }, changed);
});

test("a beat moved across a section boundary changes both totals", async () => {
  await open(timed(1, 2, 3, 4));
  run(moveBeatCommand("b", "d", true));
  assert.deepEqual(currentDocument().rows.map(row => row.id), ["a", "c", "d", "b"]);
  assert.deepEqual(totals(), { first: "0:01", second: "0:09" });
  assert.deepEqual(starts(), { a: "00:00", c: "00:01", d: "00:04", b: "00:08" });
});

test("hidden and folded beats still count, and an archived beat does not", async t => {
  await open(timed(1, 2, 3, 4).map((row, i) => ({ ...row, status: i === 1 ? "shot" : "todo" })));
  t.after(() => setHideShotBeats(false));
  setHideShotBeats(true);
  assert.deepEqual(starts(), { a: "00:00", c: "00:03", d: "00:06" });
  assert.deepEqual(totals(), { first: "0:03", second: "0:07" });
  setHideShotBeats(false);
  sceneView().toggle("first");
  paintRowTimes();
  assert.deepEqual(starts(), { c: "00:03", d: "00:06" });
  assert.deepEqual(totals(), { first: "0:03", second: "0:07" });
  sceneView().toggle("first");
  run(archiveBeatCommand("d"));
  assert.deepEqual(totals(), { first: "0:03", second: "0:03" });
  assert.equal(soloUndo.undo().ok, true);
  assert.deepEqual(totals(), { first: "0:03", second: "0:07" });
});
