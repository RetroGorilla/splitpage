import assert from "node:assert/strict";
import { FRAME_MS, dragStats, dragWidth, parseArgs, summarise, table } from "./perf-resize.mjs";

let passed = 0;
function check(name, run) { run(); passed++; console.log("  ok   " + name); }

check("a drag goes from 1400 to 1180 and back", () => {
  assert.deepEqual([0, 600, 1200, 1800, 2400, 9000].map(dragWidth), [1400, 1290, 1180, 1290, 1400, 1400]);
});

check("missed frames are counted only while the window is being dragged", () => {
  const at = [0, 1, 2, 3, 5, 6, 9, 10, 11, 40].map((n) => n * FRAME_MS);
  const stats = dragStats({ frames: at, resizes: [[2 * FRAME_MS, 1390], [9 * FRAME_MS, 1400]], final: 12, exact: 300 });
  assert.equal(stats.dropped.toFixed(1), "30.0");
  assert.equal(stats.worst.toFixed(1), "50.0");
  assert.equal(stats.p95.toFixed(1), "50.0");
  assert.deepEqual([stats.sizes, stats.final, stats.exact], [2, 12, 300]);
  assert.equal((stats.rest / FRAME_MS).toFixed(1), "29.0");
});

check("a run's median is taken before the median across runs, and builds stay apart", () => {
  const run = (build, values) => ({ build, variant: "full", beats: 300, parts: [], samples: values.map((value) => ({ label: "step", value })) });
  const rows = summarise([run("base", [1, 2, 90]), run("head", [1]), run("base", [4]), run("base", [6])]);
  assert.deepEqual(rows.map((r) => [r.name, r.runs, r.value]), [["base full", [2, 4, 6], 4], ["head full", [1], 1]]);
  assert.ok(table(rows).includes("| 300 | step | base full | 4.0 | 6.0 | 2.0, 4.0, 6.0 |"));
});

check("arguments are checked", () => {
  assert.deepEqual(parseArgs(["out", "--builds", "base=a.html,head=b.html"]).builds.map(([name]) => name), ["base", "head"]);
  for (const bad of [[], ["out", "--sizes", "5"], ["out", "--variants", "folded"], ["out", "--builds", "a.html"], ["out", "--rounds", "0"], ["out", "--port", "x"], ["out", "--what"]]) assert.ok(parseArgs(bad).error, bad.join(" "));
});

console.log(`\n${passed} passed`);
