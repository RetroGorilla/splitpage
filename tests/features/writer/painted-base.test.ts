import { test } from "node:test";
import assert from "node:assert/strict";
import { writerFor } from "./painted-base-support.ts";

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
