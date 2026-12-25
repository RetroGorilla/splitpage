import assert from "node:assert/strict";
import { test } from "node:test";
import { abbaOrder, parseArgs } from "./perf-ab.mjs";
import { PROBE, parsePerf } from "./perf-record.mjs";
import { PERCENTILE_RULE, latencyFigures, median, nearestRank } from "./perf-stats.mjs";

test("arguments for standalone comparison", () => {
  for (const args of [["base", "--shared"], ["base", "--dry-run"], ["base", "--out", "x.json"]]) {
    assert.throws(() => parseArgs(args), /unknown option/);
  }
  assert.deepEqual(parseArgs(["base"]), { base: "base", head: "HEAD", rounds: 3, only: "short,long,images" });
});

test("every p50 is the median, the mean of the two middle values for an even count, and p95 is the nearest rank, in the standalone tool", () => {
  const latencies = Array.from({ length: 20 }, (_, i) => 20 - i);
  const [standalone] = parsePerf(`PERF ${JSON.stringify({ label: "short typing", latencies, longTasks: 0 })}\n`);
  assert.deepEqual(standalone, { label: "short typing", keys: 20, p50: 10.5, p95: 19, max: 20, longTasks: 0 }, "the standalone row keeps its shape");
  assert.deepEqual(latencyFigures([4, 1, 3]), { keys: 3, p50: 3, p95: 4, max: 4 });
  assert.deepEqual(latencyFigures([]), { keys: 0, p50: null, p95: null, max: null });
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(nearestRank(Array.from({ length: 55 }, (_, i) => i + 1), 0.95), 53);
  assert.match(PERCENTILE_RULE, /p95 is the nearest rank, the ceil\(0\.95 n\)-th smallest value/);
});

test("the pages return their samples unrounded and only the final figures are rounded", () => {
  assert.deepEqual(latencyFigures([1.0496]), { keys: 1, p50: 1, p95: 1, max: 1 });
  const field = /latencies: ([^,}]+)[,}]/.exec(PROBE);
  assert.ok(field, "the page returns its latencies");
  assert.deepEqual(new Function("lat", `return ${field[1]};`)([1.0496]), [1.0496]);
});

test("rounds run in ABBA order", () => {
  assert.deepEqual([1, 2, 3, 4].map(abbaOrder), [["base", "head"], ["head", "base"], ["base", "head"], ["head", "base"]]);
});
