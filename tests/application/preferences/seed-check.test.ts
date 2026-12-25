import { test } from "node:test";
import { seedCheck as portSeedCheck } from "../../../src/bootstrap/wiring/ports/startup.ts";
import assert from "node:assert/strict";
import { seedCheckMatches } from "../../../src/application/preferences/seed-check.ts";
import { checksumText } from "../../../shared/text.ts";
import { seedCheckValue } from "../../../build.mjs";
import "../../../src/test/_dom.mjs";

test("the shared seed check reads the page again on every call", () => {
  const seed = portSeedCheck;
  const meta = document.createElement("meta");
  meta.name = "splitpage-seed-check";
  const state = document.createElement("script");
  state.id = "state-data";
  const text = '{"rows":[]}';
  meta.content = text.length + "-" + checksumText(text);
  state.textContent = text;
  document.head.appendChild(meta);
  document.body.appendChild(state);
  try {
    assert.equal(seed.passes(), true);
    state.textContent = text + " ";
    assert.equal(seed.passes(), false);
    state.textContent = text;
    assert.equal(seed.passes(), true);
    meta.remove();
    assert.equal(seed.passes(), false);
  } finally {
    meta.remove();
    state.remove();
  }
});

test("the build stamps a seed whose hash starts with a zero the way the page computes it", () => {
  const seeds = Array.from({ length: 200 }, (_, i) => JSON.stringify({ title: "Seed " + i, rows: [] }));
  const low = seeds.find((seed) => checksumText("\n" + seed + "\n").length < 8);
  assert.ok(low, "setup: one of these seeds hashes below 0x10000000");
  assert.equal(seedCheckMatches(seedCheckValue(low), "\n" + low + "\n"), true);
});

test("the seed check fails when the state text changed, or when either part of the page is missing", () => {
  const text = "{\"rows\":[]}";
  const content = text.length + "-" + checksumText(text);
  assert.equal(seedCheckMatches(content, text + " "), false);
  assert.equal(seedCheckMatches("0-0", text), false);
  assert.equal(seedCheckMatches(null, text), false);
  assert.equal(seedCheckMatches(content, null), false);
});
