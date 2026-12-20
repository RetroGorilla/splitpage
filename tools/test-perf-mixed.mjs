import { dom } from "../src/test/_dom.mjs";
import { bootApp, closeApp } from "../src/test/_app-boot.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { parsePerf, report, suiteText } from "./perf-record.mjs";
import { measurements, readings } from "./perf-ab.mjs";
import { MIXED_BEATS, MIXED_BULK_TRIALS, MIXED_FOLDED, MIXED_GROUPS, MIXED_MEASUREMENTS, MIXED_POSITIONS, MIXED_TRIALS, MIXED_TYPED, mixedDocument } from "./perf-mixed.mjs";

const { imageDims, sniffImageMime } = createRequire(import.meta.url)("../shared/blob-policy.ts");
const { window } = dom;
const { document } = window;
const SMALL = { edits: 1, typed: " Hold the shot.", scrolls: 4, switches: 1, bulk: 1 };
const VISIBLE = MIXED_BEATS - MIXED_FOLDED.reduce((n, id) => n + MIXED_GROUPS[Number(id.slice(1)) - 1], 0);
const script = suiteText("mixed").split("\n").filter(Boolean);

test("the fixture is fixed, has named groups, mixed lengths and media, and edits only open groups", () => {
  const doc = mixedDocument();
  assert.deepEqual(mixedDocument(), doc);
  assert.equal(doc.rows.length, 300);
  assert.equal(new Set(doc.rows.map((r) => r.id)).size, 300);
  assert.equal(MIXED_GROUPS.reduce((a, b) => a + b, 0), 300);
  const starts = doc.sections.map((s) => doc.rows.findIndex((r) => r.id === s.firstSceneId));
  assert.ok(starts.every((at, i) => at >= 0 && (i === 0 || at > starts[i - 1])));
  const groupOf = (id) => doc.sections[starts.findLastIndex((at) => at <= doc.rows.findIndex((r) => r.id === id))].id;
  for (const id of Object.values(MIXED_POSITIONS)) assert.ok(!MIXED_FOLDED.includes(groupOf(id)), id);
  assert.ok(doc.rows.some((r) => r.lengthSeconds > 0) && doc.rows.some((r) => r.lengthSeconds === undefined));
  const pictures = doc.rows.flatMap((r) => [r.visualImage, ...(r.moreImages ?? []).map((x) => x.visualImage)]).filter(Boolean);
  assert.equal(new Set(pictures).size, pictures.length);
  assert.ok(JSON.stringify(doc).length < 1_000_000);
  for (const url of pictures) {
    const bytes = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
    assert.equal(sniffImageMime(bytes), "image/png");
    assert.deepEqual([imageDims(bytes).width, imageDims(bytes).height], [320, 180]);
  }
});

test("every timed edit is repeated, and the typing is long enough to be sustained", () => {
  const notes = (label) => script.filter((l) => l.includes(`.note("${label}"`)).length;
  for (const place of Object.keys(MIXED_POSITIONS)) {
    for (const name of ["insert", "undo insert", "redo insert"]) assert.equal(notes(`mixed ${name} near ${place}`), MIXED_TRIALS);
  }
  for (const label of ["mixed delete every beat", "mixed undo the delete"]) assert.equal(script.filter((l) => l.includes(`.bulk("${label}"`)).length, MIXED_BULK_TRIALS);
  assert.equal(script.filter((l) => l.startsWith("press ")).map((l) => l.slice(6)).join(""), MIXED_TYPED);
  assert.ok(MIXED_TYPED.length > 150);
});

test("the render counters are never running during a timed case", () => {
  const firstWatch = script.findIndex((l) => l.includes(".watch("));
  const lastTimed = script.findLastIndex((l) => /\.(note|typed|scroll|views)\(/.test(l));
  assert.ok(firstWatch > lastTimed);
  const lastWork = script.findLastIndex((l) => l.includes(".work("));
  assert.ok(lastWork < script.findIndex((l) => l.includes(".selectAll(")));
  assert.equal(script.filter((l) => l.includes(".watch(")).length, script.filter((l) => l.includes(".work(")).length);
});

const frames = () => new Promise((resolve) => window.requestAnimationFrame(() => setTimeout(resolve, 0)));
const evaluate = (code) => (0, eval)(code);

function place(cell, atStart) {
  cell.focus();
  const range = document.createRange();
  range.selectNodeContents(cell);
  range.collapse(atStart);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
}

function pressKey(key, ctrlKey) {
  const target = document.activeElement ?? document.body;
  const event = new window.KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true });
  Object.defineProperty(event, "timeStamp", { value: performance.now() });
  return target.dispatchEvent(event);
}

function typeText(text) {
  for (const char of text) {
    if (!pressKey(char, false)) continue;
    const cell = document.activeElement;
    const range = window.getSelection().getRangeAt(0);
    let node = range.startContainer;
    let offset = range.startOffset;
    if (node.nodeType !== 3) {
      node = node.childNodes[offset - 1] ?? node.appendChild(document.createTextNode(""));
      offset = node.length;
    }
    node.insertData(offset, char);
    const caret = document.createRange();
    caret.setStart(node, offset + 1);
    caret.collapse(true);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(caret);
    cell.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: char }));
  }
}

const KEYS = { Enter: "Enter", keyz: "z", keyy: "y", delete: "Delete", end: "End" };

async function play(line) {
  const [verb] = line.split(" ", 1);
  const rest = line.slice(verb.length + 1);
  if (verb === "eval") return String(await evaluate(rest));
  if (verb === "expect") assert.ok(await evaluate(rest), rest);
  else if (verb === "caret") { place(document.querySelector(rest), false); await frames(); }
  else if (verb === "press") { typeText(rest); await frames(); }
  else if (verb === "key") { const parts = rest.split(" "); pressKey(KEYS[parts.at(-1)], parts.length > 1); await frames(); }
  else if (verb === "sleep") await frames();
  else throw new Error("unplayed verb: " + line);
  return "";
}

let output = "";
let scrollTop = 0;
const scrollExactly = (to) => { scrollTop = to.top; };

test("the whole suite runs on the real app, and each step checks its content and selection", async () => {
  const stub = (target, name, value) => Object.defineProperty(target, name, { configurable: true, ...value });
  const proto = window.Element.prototype;
  proto.scrollBy = proto.scrollIntoView = function () {};
  stub(window.HTMLElement.prototype, "clientWidth", { get: () => 1200 });
  for (const name of ["addEventListener", "getSelection"]) globalThis[name] = window[name].bind(window);
  globalThis.requestAnimationFrame = window.requestAnimationFrame = (run) => setTimeout(() => run(performance.now()), 0);
  globalThis.cancelAnimationFrame = window.cancelAnimationFrame = (id) => clearTimeout(id);
  window.HTMLCanvasElement.prototype.getContext = () => ({ measureText: () => ({ width: 1 }) });
  performance.memory = { usedJSHeapSize: 3 * 2 ** 20 };
  stub(document, "scrollingElement", { get: () => ({ scrollHeight: 60000, scrollBy() {}, get scrollTop() { return scrollTop; } }) });
  window.scrollTo = scrollExactly;
  const rect = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function () {
    const box = rect.call(this);
    if (this.parentElement?.id !== "rows") return box;
    const at = Array.prototype.indexOf.call(this.parentElement.children, this) * 240 - scrollTop;
    return { ...box, top: at, bottom: at + 240 };
  };
  localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
  await bootApp();
  const small = suiteText("mixed", SMALL).split("\n").filter(Boolean);
  for (const line of small.slice(small.findIndex((l) => l.startsWith("eval ")))) {
    try { output += await play(line) + "\n"; }
    catch (error) { throw new Error(`${line.slice(0, 160)}: ${error.message}`, { cause: error }); }
  }
  assert.equal(parsePerf(output).length, MIXED_MEASUREMENTS);
});

test("the scroll check follows the content on screen, not the raw offset", async () => {
  const mixed = window.__perfMixed;
  window.scrollTo = (to) => { scrollTop = to.top - 5; };
  await assert.rejects(mixed.scroll("off by five", 3), /scroll step 1 shows beat/);
  window.scrollTo = () => {};
  await assert.rejects(mixed.scroll("stuck", 3), /scroll step 1 shows beat/);
  window.scrollTo = scrollExactly;
  assert.match(await mixed.scroll("exact", 3), /^PERF /);
});

test("the work probe distinguishes replacing the whole timeline from adding a block", () => {
  const mixed = window.__perfMixed;
  const blocks = document.querySelector("#rundown .rundown-blocks");
  const original = Array.from(blocks.children);
  mixed.watch();
  blocks.replaceChildren(...original.map(el => el.cloneNode(true)));
  const [work] = parsePerf(mixed.work("replace timeline", "undo"));
  blocks.replaceChildren(...original);
  assert.equal(work.timelineRebuilds, 1);
  assert.equal(work.timelineAdded, MIXED_BEATS);
  assert.equal(work.timelineRemoved, MIXED_BEATS);
});

test("the checks reject a lost insert, changed text and a wrong beat label", async () => {
  const { start } = MIXED_POSITIONS;
  const mixed = window.__perfMixed;
  assert.equal(mixed.finish(), true);
  assert.throws(() => mixed.check("insert", start), /no new beat/);
  const label = document.querySelector("#rows .row-num");
  const shown = label.textContent;
  label.textContent = "Z9";
  assert.throws(() => mixed.finish(), /screen does not match/);
  label.textContent = shown;
  const row = window.__splitpageFormats.state().rows[0];
  mixed.arm();
  assert.throws(() => mixed.note("none", "undo", start), /0 samples for one key/);
  window.__writerFlowTest.outsideEdit(row.id, "Different words");
  assert.throws(() => mixed.finish(), /final content differs/);
});

test("the records hold one sample per action and count the render work of each edit", () => {
  const found = parsePerf(output);
  const samples = (label) => found.find((r) => r.label === label).keys;
  for (const place of Object.keys(MIXED_POSITIONS)) {
    for (const name of ["insert", "undo insert", "redo insert"]) assert.equal(samples(`mixed ${name} near ${place}`), SMALL.edits);
  }
  assert.equal(samples("mixed sustained typing"), SMALL.typed.length);
  const work = found.filter((r) => r.kind === "work");
  assert.equal(work.length, 6);
  for (const row of work) {
    assert.equal(row.renders, 1, row.label);
    assert.equal(row.guttersBuilt, row.label.includes("undo") ? 0 : 1, row.label);
    assert.equal(row.cellsReplaced, 0, row.label);
    assert.ok(row.labelsChanged > 0 && row.labelsChanged < VISIBLE, row.label);
    const undo = row.label.includes("undo");
    assert.equal(row.timelineRebuilds, 0, row.label);
    assert.equal(row.timelineAdded, undo ? 0 : 1, row.label);
    assert.equal(row.timelineRemoved, undo ? 1 : 0, row.label);
    assert.equal(row.sectionTotalLookups, 1, row.label);
    assert.ok(row.controls > VISIBLE && row.elements > row.controls, row.label);
  }
  assert.equal(found.find((r) => r.kind === "footprint").sceneHeaders, MIXED_GROUPS.length);
  const text = report(found, { platform: "p", cpu: "c", memoryGb: 1, node: "n" }, "2026-01-01");
  assert.ok(!text.includes("into scene 2's audio cell"));
  assert.equal(measurements(text).length, 15);
  const read = readings(text);
  assert.equal(read.get("mixed insert near start: Gutters built for new beats"), 1);
  assert.ok(read.has("mixed open file (ms)"));
});

after(closeApp);
