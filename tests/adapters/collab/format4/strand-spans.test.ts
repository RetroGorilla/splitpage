import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import * as f from "../../../../src/adapters/collab/format4/index.ts";
import { assignVisual, beats, pair, seed, sync } from "./fixtures.ts";
import { size, delta, locate, range, plain } from "../../../../src/adapters/collab/format4/strand-spans.ts";
for (const client of [1, 2]) {
  test("dual Undo leaves editable spans and join collapses both markers, client " + client, () => {
    const [a, b] = pair(seed(), client);
    for (const s of [a, b]) assert(f.joinBeats(s, "A", "B"));
    sync(a, b);
    for (const s of [a, b]) assert.equal(s.undo().kind, "written");
    sync(a, b);
    assert.equal(a.spans.get("B").length, 2);
    assert(f.insertText(a, "B", 0, "X"));
    const spans = a.spans.get("B");
    assert.equal(size(spans), 7);
    assert.equal(plain(delta(spans)), "Xdefghi");
    assert.equal(locate(spans, 2).at, (spans[1]?.start ?? 0) + 1);
    const chunks: number[] = [];
    range(spans, 0, 3, (_t, _at, n) => chunks.push(n));
    assert.deepEqual(chunks, [2, 1]);
    assert(f.formatRange(a, "B", 0, 3, { b: true }));
    assert(f.deleteText(a, "B", 0, 2));
    assert.deepEqual(f.readSingleBeat(a, "B")?.audioRuns, [
      { text: "e", marks: { b: true } },
      { text: "fghi", marks: {} },
    ]);
    assert(f.splitBeat(a, "B", 2, "S"));
    assert(f.joinBeats(a, "B", "S"));
    assert(f.joinBeats(a, "A", "B"));
    assert.equal(a.spans.get("B").length, 0);
    assert.equal(sync(a, b)[0]?.audioText, "abcefghi");
  });
  for (const id of ["A", "B"])
    test("prefix cut races offset zero on " + id + " client " + client, () => {
      const [a, b] = pair(seed(), client);
      assert(assignVisual(a, id, 0, 2, "shot", () => "X"));
      assert(f.insertText(b, id, 0, "HELLO"));
      assert.deepEqual(
        sync(a, b).map((r) => r.audioText),
        id === "A" ? ["HELLOab", "c", "defghi"] : ["abc", "HELLOde", "fghi"],
      );
      assert.equal(a.spans.get("X")[0]?.marker, id === "A" ? 0 : 4);
      assert.equal(a.undo().kind, "written");
      assert.deepEqual(
        sync(a, b).map((r) => r.audioText),
        id === "A" ? ["HELLOabc", "defghi"] : ["abc", "HELLOdefghi"],
      );
    });
}
test("cache invalidates only changed strands and detaches replaced and deleted texts", (t) => {
  const [s] = pair(seed(["a", "b"], true));
  const spans = s.spans.get("A");
  const p = spans.pop();
  assert(p);
  assert.equal(s.spans.get("A").length, 1);
  const count = s.spans.parses;
  t.mock.method(s.roots.order, "toArray", () => assert.fail("typing scanned order"));
  assert(f.insertText(s, "A", 1, "!"));
  assert.equal(f.readSingleBeat(s, "A")?.audioText, "a!");
  assert.equal(s.spans.parses, count + 1);
  const old = t.mock.method(p.text, "unobserve");
  const text = new Y.Text();
  s.roots.narration.set(p.key, text);
  text.insertEmbed(0, { b: "C" });
  assert.equal(old.mock.callCount(), 1);
  assert.deepEqual(s.spans.get("A"), []);
  assert.equal(s.spans.get("C")[0]?.text, text);
  const current = t.mock.method(text, "unobserve");
  s.roots.narration.delete(p.key);
  assert.equal(current.mock.callCount(), 1);
  assert.equal(s.spans.count(p.key), 0);
  assert.deepEqual(
    beats(s).map((r) => r.audioText),
    ["", "b"],
  );
});

test("multi-span offsets round trip", () => {
  const [a, b] = pair();
  for (const s of [a, b]) assert(f.joinBeats(s, "A", "B"));
  sync(a, b);
  for (const s of [a, b]) assert.equal(s.undo().kind, "written");
  sync(a, b);
  assert.equal(a.spans.get("B").length, 2);
  assert(f.insertText(a, "B", 0, "x"));
  for (let offset = 0; offset <= 7; offset++) {
    const { text, at } = locate(a.spans.get("B"), offset);
    assert.deepEqual(a.spans.position(text, at), { id: "B", offset });
  }
});
