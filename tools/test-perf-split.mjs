import assert from "node:assert/strict";
import { attribute, parseArgs, summarise, table } from "./perf-split.mjs";
import { SCENE_BEATS, VARIANTS, commented, splitDocument } from "./split-lab.mjs";

let passed = 0;
function check(name, run) { run(); passed++; console.log("  ok   " + name); }

const ms = 1000;
const x = (name, ts, dur, tid = 1) => ({ ph: "X", pid: 1, tid, name, ts: ts * ms, dur: dur * ms });
const mark = (name, ts) => ({ ph: "I", pid: 1, tid: 1, name, ts: ts * ms });

check("nested layout is taken out of script and counted as forced", () => {
  const [part] = attribute([
    mark("lab:start:edit", 0), mark("lab:end:edit", 100),
    x("FunctionCall", 10, 40), x("UpdateLayoutTree", 15, 5), x("Layout", 20, 10),
    x("UpdateLayoutTree", 60, 4), x("Layout", 64, 6), x("PrePaint", 70, 3), x("Paint", 73, 2),
    x("Layout", 12, 50, 2)
  ]);
  assert.deepEqual([part.script, part.style, part.layout, part.paint, part.forced, part.wall, part.other], [25, 9, 16, 5, 15, 100, 45]);
});

check("work after the frame lands in settle, up to the next operation", () => {
  const parts = attribute([mark("lab:start:a", 0), mark("lab:end:a", 10), x("TimerFire", 50, 20), mark("lab:start:b", 60), mark("lab:end:b", 80)]);
  assert.deepEqual(parts.map((p) => [p.label, p.script, p.settle]), [["a", 0, 10], ["b", 10, 0]]);
});

check("a trace without marks is refused", () => assert.throws(() => attribute([x("Layout", 0, 1)]), /no lab mark/));

check("the fixture is the same every time and keeps every reference valid", () => {
  const doc = splitDocument(300), ids = new Set(doc.rows.map((r) => r.id));
  assert.equal(JSON.stringify(doc), JSON.stringify(splitDocument(300)));
  assert.equal(ids.size, 300);
  assert.equal(doc.sections.length, 300 / SCENE_BEATS);
  assert.ok(doc.sections.every((s) => ids.has(s.firstSceneId)));
  assert.equal(doc.comments.length, doc.rows.filter((_, i) => commented(i)).length);
  assert.ok(doc.comments.every((c) => doc.rows.find((r) => r.id === c.rowId).audioText.includes(`data-cmt="${c.id}"`)));
  assert.ok(new Set(doc.rows.map((r) => r.audioText.length)).size > 20);
});

check("a run's median is taken before the median across runs", () => {
  const run = (values) => ({ beats: 300, variant: "full", parts: [], latencies: values.map((value) => ({ label: "edit", ms: value })) });
  const [row] = summarise([run([1, 2, 90]), run([4]), run([6])]);
  assert.deepEqual([row.runs, row.latency], [[2, 4, 6], 4]);
  assert.ok(table([row]).includes("| 300 | edit | full | 4.0 | 2.0, 4.0, 6.0 |"));
});

check("arguments are checked", () => {
  assert.deepEqual(parseArgs(["out"]).variants, Object.keys(VARIANTS));
  for (const bad of [[], ["out", "--sizes", "5"], ["out", "--variants", "nope"], ["out", "--rounds", "0"], ["out", "--port", "x"], ["out", "--what"]]) assert.ok(parseArgs(bad).error, bad.join(" "));
});

console.log(`\n${passed} passed`);
