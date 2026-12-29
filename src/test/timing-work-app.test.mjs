import { bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { testOnBothEditors } from "./_m4-solo.mjs";

await bootApp();
after(closeApp);

const { openDocument } = await import("../bootstrap/wiring/transition-owners.ts");
const { adoptReplacement, currentDocument } = await import("../bootstrap/wiring/session-owner.ts");
const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { setBeatLength } = await import("../features/rows/read-time.ts");
const { setTargetLength } = await import("../features/rundown/target.ts");
const { renderRundown, isRundownMinimized, toggleRundownMinimized } = await import("../features/rundown/rundown.ts");
const { cycleRowStatus } = await import("../bootstrap/wiring/beat-status.ts");
const { writerControls } = await import("../bootstrap/wiring/writer.ts");
const { soloUndo } = await import("./_solo-undo.mjs");

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const BEAT_COUNT = 1000;

function makeRows(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: "r" + i,
    visualText: "Shot " + i,
    audioText: "One two three four five six seven eight nine ten.",
    status: "todo"
  }));
}

async function openLarge() {
  const payload = {
    schema: 2,
    title: "Timing Work",
    wordsPerMinute: 150,
    rows: makeRows(BEAT_COUNT),
    sections: [
      { id: "sec0", name: "Act 1", firstSceneId: "r0" },
      { id: "sec1", name: "Act 2", firstSceneId: "r500" }
    ]
  };
  const file = new File([JSON.stringify(payload)], "timing-work.splitpage");
  await openDocument({ kind: "file", file, handle: null, options: { skipSnapshot: true } });
  soloUndo.flush();
}

function installCounters(t) {
  const origQuerySelector = window.Element.prototype.querySelector;
  let clockQueries = 0;
  window.Element.prototype.querySelector = function (selector) {
    if (selector === ".row-start" || selector === ".row-read") clockQueries++;
    return origQuerySelector.call(this, selector);
  };
  const track = document.querySelector("#rundown .rundown-track");
  let rundownRenders = 0;
  Object.defineProperty(track, "clientWidth", {
    configurable: true,
    get: () => { rundownRenders++; return 1200; }
  });
  t.after(() => {
    window.Element.prototype.querySelector = origQuerySelector;
    delete track.clientWidth;
  });
  return {
    reset: () => { clockQueries = 0; rundownRenders = 0; },
    read: () => ({ clockQueries, rundownRenders })
  };
}

function typeInCell(cell, text, focusTarget = cell) {
  focusTarget.focus();
  let node = cell.lastChild;
  if (!node || node.nodeType !== 3) {
    node = document.createTextNode("");
    cell.appendChild(node);
  }
  const start = node.data.length;
  node.data += text;
  const range = document.createRange();
  range.setStart(node, start + text.length);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  cell.dispatchEvent(new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
}

await openLarge();
await delay(300);

test("timing work: manual length edit at 1,000 beats runs one immediate pass and zero idle passes", async t => {
  const counters = installCounters(t);
  counters.reset();
  assert.equal(setBeatLength("r1", 65), true);
  const immediate = counters.read();
  assert.equal(document.querySelector('#rows > .row[data-id="r1"] .row-read').textContent, "1:05");
  assert.equal(document.querySelector('#rows > .row[data-id="r2"] .row-start').textContent, "01:09");
  assert.equal(document.querySelector('[data-section-total="sec0"]').textContent, "34:21");

  counters.reset();
  await delay(260);
  const idle = counters.read();
  t.diagnostic("manual-length-1000: immediateClocks=" + immediate.clockQueries + " idleClocks=" + idle.clockQueries + " immediateRundown=" + immediate.rundownRenders + " idleRundown=" + idle.rundownRenders);
  assert.equal(immediate.clockQueries, BEAT_COUNT * 2);
  assert.equal(idle.clockQueries, 0);
  assert.equal(immediate.rundownRenders, 1);
  assert.equal(idle.rundownRenders, 0);

  counters.reset();
  assert.equal(setBeatLength("r1", 90), true);
  const secondImmediate = counters.read();
  assert.equal(document.querySelector('#rows > .row[data-id="r1"] .row-read').textContent, "1:30");
  assert.equal(document.querySelector('#rows > .row[data-id="r2"] .row-start').textContent, "01:34");
  assert.equal(secondImmediate.clockQueries, BEAT_COUNT * 2);

  assert.equal(setBeatLength("r1", null), true);
  await delay(260);
});

test("timing work: Visual keystroke at 1,000 beats queries zero clocks after idle", async t => {
  const counters = installCounters(t);
  const cell = document.querySelector('#rows .cell-editable[data-id="r0"][data-field="visualText"]');
  assert.ok(cell);
  counters.reset();
  typeInCell(cell, "x");
  const immediate = counters.read();
  await delay(260);
  const afterIdle = counters.read();
  t.diagnostic("visual-keystroke-1000: immediateClocks=" + immediate.clockQueries + " totalClocks=" + afterIdle.clockQueries + " rundownRenders=" + afterIdle.rundownRenders);
  assert.equal(immediate.clockQueries, 0);
  assert.equal(afterIdle.clockQueries, 0);
  assert.equal(afterIdle.rundownRenders, 0);
  assert.match(currentDocument().rows[0].visualText, /x$/);
});

test("timing work: Audio keystroke in Split updates clocks once after idle", async t => {
  const counters = installCounters(t);
  const cell = document.querySelector('#rows .cell-editable[data-id="r0"][data-field="audioText"]');
  assert.ok(cell);
  const beforeRead = document.querySelector('#rows > .row[data-id="r0"] .row-read').textContent;
  counters.reset();
  typeInCell(cell, " extra one two three four five six seven eight nine ten");
  const immediate = counters.read();
  assert.equal(immediate.clockQueries, 0);
  await delay(260);
  const afterIdle = counters.read();
  t.diagnostic("audio-keystroke-1000: immediateClocks=" + immediate.clockQueries + " totalClocks=" + afterIdle.clockQueries + " rundownRenders=" + afterIdle.rundownRenders);
  assert.equal(afterIdle.clockQueries, BEAT_COUNT * 2);
  assert.equal(afterIdle.rundownRenders, 1);
  assert.notEqual(document.querySelector('#rows > .row[data-id="r0"] .row-read').textContent, beforeRead);
});

test("timing work: Writer typing queries zero hidden Split clocks and closing Writer repaints them", async t => {
  const counters = installCounters(t);
  const control = writerControls();
  control.openWriter();
  t.after(() => { control.closeWriter(); });
  await delay(50);

  const beforeLength = document.getElementById("length-status").textContent;
  const root = document.getElementById("writer-doc");
  const beat = root.querySelector('.wr-beat[data-id="r0"]');
  assert.ok(beat);
  counters.reset();
  typeInCell(beat, " ", root);
  typeInCell(beat, "one two three four five six seven eight nine ten eleven twelve", root);
  const immediate = counters.read();
  await delay(260);
  const afterIdle = counters.read();
  t.diagnostic("writer-typing-1000: immediateClocks=" + immediate.clockQueries + " totalClocks=" + afterIdle.clockQueries + " rundownRenders=" + afterIdle.rundownRenders);
  assert.match(currentDocument().rows[0].audioText, /eleven twelve$/);
  assert.equal(immediate.clockQueries, 0);
  assert.equal(afterIdle.clockQueries, 0);
  assert.equal(afterIdle.rundownRenders, 0);
  assert.notEqual(document.getElementById("length-status").textContent, beforeLength);

  const staleSplitRead = document.querySelector('#rows > .row[data-id="r0"] .row-read').textContent;
  control.closeWriter();
  assert.notEqual(document.querySelector('#rows > .row[data-id="r0"] .row-read').textContent, staleSplitRead);
  assert.equal(document.querySelectorAll("#rundown .rundown-blocks > *").length, BEAT_COUNT);
});

test("timing work: immediate Writer exit before idle still refreshes Split clocks, section totals and rundown", async t => {
  const counters = installCounters(t);
  const control = writerControls();
  control.openWriter();
  t.after(() => { control.closeWriter(); });
  await delay(50);

  const root = document.getElementById("writer-doc");
  const beat = root.querySelector('.wr-beat[data-id="r1"]');
  assert.ok(beat);
  const splitReadBefore = document.querySelector('#rows > .row[data-id="r1"] .row-read').textContent;
  const sectionBefore = document.querySelector('[data-section-total="sec0"]').textContent;
  counters.reset();
  typeInCell(beat, " ", root);
  typeInCell(beat, "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen", root);
  assert.equal(counters.read().clockQueries, 0);
  assert.equal(counters.read().rundownRenders, 0);

  control.closeWriter();
  assert.notEqual(document.querySelector('#rows > .row[data-id="r1"] .row-read').textContent, splitReadBefore);
  assert.notEqual(document.querySelector('[data-section-total="sec0"]').textContent, sectionBefore);
  assert.equal(counters.read().rundownRenders, 1);
  await delay(260);
});

test("timing work: manual override over-estimate and remote peer length updates stay fresh on Writer exit", async t => {
  const counters = installCounters(t);
  const readBtn = () => document.querySelector('#rows > .row[data-id="r3"] .row-read');
  counters.reset();
  assert.equal(setBeatLength("r3", 2), true);
  assert.equal(readBtn().textContent, "0:02");
  assert.equal(readBtn().classList.contains("is-set"), true);
  assert.equal(readBtn().classList.contains("is-over"), true);
  assert.equal(counters.read().clockQueries, BEAT_COUNT * 2);

  const control = writerControls();
  control.openWriter();
  t.after(() => { control.closeWriter(); });
  await delay(50);

  const beforeWriterLength = document.getElementById("length-status").textContent;
  counters.reset();
  assert.equal(setBeatLength("r3", 120), true);
  assert.equal(counters.read().clockQueries, 0);
  assert.equal(counters.read().rundownRenders, 0);
  assert.equal(readBtn().textContent, "0:02");
  assert.notEqual(document.getElementById("length-status").textContent, beforeWriterLength);

  control.closeWriter();
  assert.equal(readBtn().textContent, "2:00");
  assert.equal(readBtn().classList.contains("is-set"), true);
  assert.equal(readBtn().classList.contains("is-over"), false);

  counters.reset();
  assert.equal(setBeatLength("r3", null), true);
  assert.equal(readBtn().classList.contains("is-set"), false);
  assert.equal(readBtn().classList.contains("is-over"), false);
  assert.equal(counters.read().clockQueries, BEAT_COUNT * 2);
  await delay(260);
});

test("timing work: target length change renders rundown once and queries zero clocks", async t => {
  const counters = installCounters(t);
  counters.reset();
  assert.equal(setTargetLength(3000), true);
  const immediate = counters.read();
  await delay(260);
  const afterIdle = counters.read();
  t.diagnostic("target-change-1000: immediateRundown=" + immediate.rundownRenders + " totalRundown=" + afterIdle.rundownRenders + " clocks=" + afterIdle.clockQueries);
  assert.equal(immediate.rundownRenders, 1);
  assert.equal(afterIdle.rundownRenders, 1);
  assert.equal(afterIdle.clockQueries, 0);
  assert.match(document.getElementById("length-status").textContent, /50:00/);
  setTargetLength(null);
});

test("timing work: status change keeps row start timecode and queries zero clocks", async t => {
  const counters = installCounters(t);
  const beforeStart = document.querySelector('#rows > .row[data-id="r2"] .row-start').textContent;
  counters.reset();
  cycleRowStatus("r2");
  const immediate = counters.read();
  await delay(260);
  const afterIdle = counters.read();
  t.diagnostic("status-change-1000: immediateClocks=" + immediate.clockQueries + " totalClocks=" + afterIdle.clockQueries + " immediateRundown=" + immediate.rundownRenders + " totalRundown=" + afterIdle.rundownRenders);
  assert.equal(document.querySelector('#rows > .row[data-id="r2"] .row-start').textContent, beforeStart);
  assert.equal(immediate.clockQueries, 0);
  assert.equal(afterIdle.clockQueries, 0);
  assert.equal(immediate.rundownRenders, 1);
  assert.equal(afterIdle.rundownRenders, 1);
});

testOnBothEditors("typing in a silent beat refreshes its rundown snippet without repainting clocks", async t => {
  adoptReplacement(migrateRows({ schema: 2, title: "Visual", rows: [
    { id: "r0", visualText: "Wide", audioText: "" }, { id: "r1", visualText: "Cut", audioText: "Hello" }
  ] }));
  soloUndo.flush();
  await delay(260);
  const counters = installCounters(t);
  if (isRundownMinimized()) {
    toggleRundownMinimized();
    t.after(toggleRundownMinimized);
  }
  renderRundown();
  const block = document.querySelector('.rd-block[data-row="r0"]');
  assert.equal(block.querySelector(".rd-snip").textContent, "Wide");
  counters.reset();
  typeInCell(document.querySelector('#rows .cell-editable[data-id="r0"][data-field="visualText"]'), "X");
  await delay(260);
  assert.equal(currentDocument().rows[0].visualText, "WideX");
  assert.equal(block.querySelector(".rd-snip").textContent, "WideX");
  assert.equal(block.isConnected, true);
  assert.deepEqual(counters.read(), { clockQueries: 0, rundownRenders: 0 });
});

testOnBothEditors("timing work: both editors isolate Visual typing, defer Writer clocks and run one pass for manual length", async t => {
  const smallCount = 20;
  adoptReplacement(migrateRows({
    schema: 2,
    title: "Both Engines",
    wordsPerMinute: 150,
    rows: makeRows(smallCount),
    sections: [{ id: "s0", name: "Main", firstSceneId: "r0" }]
  }));
  soloUndo.flush();
  await delay(260);

  const counters = installCounters(t);
  counters.reset();
  assert.equal(setBeatLength("r1", 45), true);
  assert.equal(document.querySelector('#rows > .row[data-id="r1"] .row-read').textContent, "0:45");
  const lenImm = counters.read();
  counters.reset();
  await delay(260);
  const lenIdle = counters.read();
  assert.equal(lenImm.clockQueries, smallCount * 2);
  assert.equal(lenIdle.clockQueries, 0);

  const vis = document.querySelector('#rows .cell-editable[data-id="r0"][data-field="visualText"]');
  counters.reset();
  typeInCell(vis, "z");
  await delay(260);
  assert.equal(counters.read().clockQueries, 0);

  const aud = document.querySelector('#rows .cell-editable[data-id="r0"][data-field="audioText"]');
  const readBefore = document.querySelector('#rows > .row[data-id="r0"] .row-read').textContent;
  counters.reset();
  typeInCell(aud, " alpha beta gamma delta epsilon zeta eta theta iota kappa");
  await delay(260);
  assert.equal(counters.read().clockQueries, smallCount * 2);
  assert.notEqual(document.querySelector('#rows > .row[data-id="r0"] .row-read').textContent, readBefore);

  const control = writerControls();
  control.openWriter();
  t.after(() => { control.closeWriter(); });
  await delay(50);
  const root = document.getElementById("writer-doc");
  const beat = root.querySelector('.wr-beat[data-id="r0"]');
  counters.reset();
  typeInCell(beat, " ", root);
  typeInCell(beat, "more words added while writer is open so read time grows", root);
  await delay(260);
  assert.equal(counters.read().clockQueries, 0);
  const staleBeforeClose = document.querySelector('#rows > .row[data-id="r0"] .row-read').textContent;
  control.closeWriter();
  assert.notEqual(document.querySelector('#rows > .row[data-id="r0"] .row-read').textContent, staleBeforeClose);
});
