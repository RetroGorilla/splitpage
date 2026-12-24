import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { writerFor } from "./painted-base-support.ts";

test("standalone Writer painting, typing and splitting keep their literal rows", () => {
  const page = writerFor();
  try {
    assert.deepEqual(page.session(), ["a=Al", "new=phas", "b=Bravo"]);
    assert.equal(page.writer.settle, undefined);
  } finally { page.writer.dispose(); }
  const wiring = readFileSync(new URL("../../../src/bootstrap/wiring/writer.ts", import.meta.url), "utf8");
  assert.doesNotMatch(wiring, /\bpaintedText\b/);
  assert.match(wiring, /bindNativeWriterPaint\(root\)/);
});

test("Writer headings and beat labels continue past scene Z", { timeout: 5000 }, () => {
  const ids = ["a", "b", ...Array.from({ length: 27 }, (_, index) => "r" + index)];
  const sections = ids.slice(0, 28).map((id, index) => ({ id: "s" + index, name: "Scene " + (index + 1), firstSceneId: id }));
  const { writer, root } = writerFor(ids.length, sections);
  try {
    writer.repaint();
    const headings = Array.from(root.querySelectorAll(".wr-heading"), el => el.getAttribute("data-letter"));
    const beats = Array.from(root.querySelectorAll(".wr-beat"), el => el.getAttribute("data-num"));
    assert.deepEqual([beats[0], ...beats.slice(-4)], ["A.1", "Z.1", "AA.1", "AB.1", "AB.2"]);
    assert.deepEqual([headings[0], ...headings.slice(-3)], ["A", "Z", "AA", "AB"]);
  } finally { writer.dispose(); }
});
