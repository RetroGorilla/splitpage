import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import * as f from "../../../../src/adapters/collab/format4/index.ts";
import { beats, seed, pair, sync } from "./fixtures.ts";

test("rejected operations leave no allocations", () => {
  const [s] = pair();
  assert(f.createHeading(s, "A", "Scene", "A"));
  s.undoManager.clear();
  const before = Y.encodeStateAsUpdate(s.doc);
  assert(!f.assignVisual(s, "A", 1, 2, "x", () => "same"));
  assert(!f.splitBeat(s, "A", 4, "new"));
  assert(!f.splitBeat(s, "A", 2, "B"));
  assert(!f.createHeading(s, "A", "dup"));
  assert(!f.moveBlocks(s, ["A", "A"], null));
  assert(!f.insertText(s, "A", 0, { b: "fake" }));
  assert(!f.deleteText(s, "B", 0, 7));
  assert.deepEqual(Y.encodeStateAsUpdate(s.doc), before);
  assert.equal(s.undoManager.undoStack.length, 0);
});
test("only a split at the end rolls a full strand", () => {
  const [a] = pair(seed(Array<string>(60).fill("x")));
  assert.equal(a.roots.narration.size, 1);
  assert(f.splitBeat(a, "A", 0, "inside"));
  assert.equal(a.roots.narration.size, 1);
  const last = String.fromCharCode(124);
  assert(f.splitBeat(a, last, 1, "roll"));
  assert.equal(a.roots.narration.size, 2);
  assert.equal(a.undo().kind, "written");
  assert.equal(f.readSingleBeat(a, "roll"), null);
  assert.equal(a.redo().kind, "written");
  assert.equal(beats(a).at(-1)?.id, "roll");
});
test("a split gives the new beat the status it is handed, and Undo takes it away with the beat", () => {
  const [a] = pair(seed(["abcdef"]));
  assert(f.splitBeat(a, "A", 3, "S", false, 3, "todo"));
  assert.equal(f.readSingleBeat(a, "S")?.status, "todo");
  assert.equal(a.undo().kind, "written");
  assert.equal(f.readSingleBeat(a, "S"), null);
});
test("prefix, middle and whole assignments keep the original narration items", () => {
  const [a] = pair(seed(["abcdef"]));
  const p = a.spans.get("A")[0];
  assert(p);
  const pos = Y.createRelativePositionFromTypeIndex(p.text, p.start + 3);
  assert(f.assignVisual(a, "A", 0, 2, "prefix", () => "P"));
  let n = 0;
  assert(f.assignVisual(a, "A", 1, 3, "middle", () => "M" + ++n));
  assert(f.assignVisual(a, "A", 0, 1, "whole", () => assert.fail()));
  assert.deepEqual(
    beats(a).map((r) => [r.audioText, r.visualText]),
    [
      ["ab", "prefix"],
      ["c", "whole"],
      ["de", "middle"],
      ["f", ""],
    ],
  );
  assert.equal(Y.createAbsolutePositionFromRelativePosition(pos, a.doc)?.index, a.spans.get("M1")[0]?.start);
  assert.equal(a.roots.narration.size, 1);
});
for (const client of [1, 2])
  for (const desk of [true, false])
    test("competing prefix Undo " + client + " " + desk, () => {
      const [a, b] = pair(seed(["abcdefghi"]), client);
      assert(f.assignVisual(a, "A", 0, 2, "Desk", () => "D"));
      assert(f.assignVisual(b, "A", 0, 5, "Window", () => "W"));
      const rows = sync(a, b);
      assert.equal(rows.map((r) => r.audioText).join(""), "abcdefghi");
      assert.deepEqual(rows.map((r) => r.visualText).sort(), ["", "Desk", "Window"]);
      const first = desk ? a : b;
      assert.equal(first.undo().kind, "written");
      const expected = desk ? ["abcde", "fghi"] : ["ab", "cdefghi"];
      assert.deepEqual(
        sync(a, b).map((r) => r.audioText),
        expected,
      );
      assert(f.splitBeat(first, "A", 0, "after"));
      assert.deepEqual(
        sync(a, b).map((r) => r.audioText),
        [expected[0], "", expected[1]],
      );
    });
test("headings and single, multiple and scene moves follow logical order", () => {
  const [a] = pair(seed(["a", "b", "c"]));
  assert(f.createHeading(a, "H", "Scene", "A"));
  assert(f.renameHeading(a, "H", "Name"));
  assert(f.moveBlocks(a, ["H", "A", "B"], null));
  assert.deepEqual(
    f.readRows(a).map((r) => r.id),
    ["C", "H", "A", "B"],
  );
  assert.deepEqual(f.readRows(a)[1], { kind: "heading", id: "H", name: "Name" });
  assert(f.moveBlocks(a, ["A", "B"], "C"));
  assert.deepEqual(
    f.readRows(a).map((r) => r.id),
    ["A", "B", "C"],
  );
  assert(f.moveBlocks(a, ["B"], null));
  assert.deepEqual(
    f.readRows(a).map((r) => r.id),
    ["A", "C", "B"],
  );
  assert.equal(a.undo().kind, "written");
  assert.equal(a.undo().kind, "written");
  assert.deepEqual(
    f.readRows(a).map((r) => r.id),
    ["C", "H", "A", "B"],
  );
  assert(f.removeHeading(a, "H"));
  assert.deepEqual(
    f.readRows(a).map((r) => r.id),
    ["C", "A", "B"],
  );
  assert.equal(a.undo().kind, "written");
  assert.deepEqual(
    f.readRows(a).map((r) => r.id),
    ["C", "H", "A", "B"],
  );
});
test("concurrent move tie chooses first and Undo reveals the peer move", () => {
  const [a, b] = pair(seed(["a", "b", "c"]));
  assert(f.moveBlocks(a, ["B"], "A"));
  assert(f.moveBlocks(b, ["B"], null));
  assert.deepEqual(
    sync(a, b).map((r) => r.id),
    ["B", "A", "C"],
  );
  assert.deepEqual(a.order.allIndices("b:B"), [0, 2, 4]);
  assert.equal(a.undo().kind, "written");
  assert.deepEqual(
    sync(a, b).map((r) => r.id),
    ["A", "C", "B"],
  );
  assert.equal(b.undo().kind, "written");
  assert.deepEqual(
    sync(a, b).map((r) => r.id),
    ["A", "B", "C"],
  );
});
test("removed beat remains visible with concurrent typing or an embed alone", () => {
  for (const field of ["narration", "visual"] as const) {
    const [a, b] = pair();
    assert(f.deleteBeat(a, "B"));
    assert(f.insertText(b, "B", 0, field === "visual" ? { w: "Kim" } : "!", {}, field));
    assert.equal(sync(a, b).length, 2);
    const row = f.readSingleBeat(a, "B");
    assert(row);
    if (field === "visual") assert.equal(row.visualRuns[0]?.atom, "who");
    else assert.equal(row.audioText, "!");
  }
});
test("rescue materializes a missing span only after validation", () => {
  const [a, b] = pair();
  assert(f.joinBeats(a, "A", "B"));
  assert(f.insertText(b, "B", 0, "shot", {}, "visual"));
  sync(a, b);
  assert.equal(a.spans.get("B").length, 0);
  assert(!f.insertText(a, "B", 1, "x"));
  assert.equal(a.roots.narration.size, 1);
  assert(f.insertText(a, "B", 0, "hello"));
  assert.equal(a.roots.narration.size, 2);
  assert.deepEqual(
    sync(a, b).map((r) => r.audioText),
    ["abcdefghi", "hello"],
  );
});
test("INV-18 first visible mark follows splits, moves and removal", () => {
  const [a] = pair();
  assert(f.formatRange(a, "A", 1, 2, { "c:q": true }));
  assert(f.insertText(a, "B", 0, "shot", { "c:q": true }, "visual"));
  assert(f.splitBeat(a, "A", 1, "S"));
  assert.deepEqual(f.commentAnchor(a, "q"), { id: "S", field: "narration", offset: 0 });
  assert(f.moveBlocks(a, ["B"], "S"));
  const last = f.commentAnchor(a, "q");
  assert.deepEqual(last, { id: "B", field: "visual", offset: 0 });
  assert(f.deleteBeat(a, "S"));
  assert(f.deleteText(a, "B", 0, 4, "visual"));
  assert.deepEqual(f.commentAnchor(a, "q", last), last);
  assert(f.deleteBeat(a, "B"));
  assert.equal(f.commentAnchor(a, "q", last), null);
});
test("the joining space takes the comment, link and direction both sides share, and no other mark", () => {
  const [a] = pair(seed(["bra", "vo"]));
  const shared = { "c:q": true, "l:https://example.com/": true, dir: true };
  const both = { ...shared, b: true };
  assert(f.formatRange(a, "A", 0, 3, { ...both, "c:left": true }));
  assert(f.formatRange(a, "B", 0, 2, { ...both, "c:right": true }));
  const before = beats(a);
  assert(f.joinBeats(a, "A", "B", " "));
  assert.deepEqual(f.runs(a, "A").find(run => run.insert === " ")?.attributes, shared);
  assert.equal(a.undo().kind, "written");
  assert.deepEqual(beats(a), before);
});
test("6000 concurrent joins and formats do not leak to the following beat", () => {
  const bytes = seed(["one", "two", "three"]);
  for (let i = 0; i < 6000; i++) {
    const [a, b] = pair(bytes, 1 + (i % 2));
    assert(f.joinBeats(a, "A", "B", " "));
    assert(f.formatRange(b, "B", 0, 3, { b: true }));
    assert(f.formatRange(b, "A", 0, 3, { i: true }));
    assert.deepEqual(
      sync(a, b).map((r) => r.audioText),
      ["one two", "three"],
    );
    assert.deepEqual(f.runs(a, "C"), [{ insert: "three" }]);
    a.doc.destroy();
    b.doc.destroy();
  }
});
test("a cut through a surrogate pair is rejected before allocation", () => {
  const [a] = pair(seed(["a😀b"]));
  const before = Y.encodeStateAsUpdate(a.doc);
  assert(!f.splitBeat(a, "A", 2, "S"));
  assert(!f.assignVisual(a, "A", 0, 2, "shot", () => "P"));
  assert(!f.deleteText(a, "A", 1, 1));
  assert(!f.formatRange(a, "A", 2, 1, { b: true }));
  assert(!f.insertText(a, "A", 2, "!"));
  assert.deepEqual(Y.encodeStateAsUpdate(a.doc), before);
  assert(f.splitBeat(a, "A", 3, "S"));
  assert.deepEqual(
    beats(a).map((r) => r.audioText),
    ["a😀", "b"],
  );
});
test("a concurrent gallery attachment alone keeps a deleted beat visible", () => {
  const [a, b] = pair();
  assert(f.deleteBeat(a, "B"));
  const item = { name: "image", ref: null, links: [] };
  assert(f.addGallery(b, "B", "gallery/B/0", item));
  assert.deepEqual(
    sync(a, b).map((r) => r.gallery),
    [[], [item]],
  );
  assert(f.deleteBeat(a, "B"));
  assert.equal(sync(a, b).length, 1);
  assert.equal(a.undo().kind, "written");
  assert.deepEqual(
    sync(a, b).map((r) => r.gallery),
    [[], [item]],
  );
});
test("joinBeats transfers galleries with Undo/Redo and refuses item or link ceiling overflow", () => {
  const imgRef = (n: number) => ({ sha256: n.toString(16).padStart(64, "0"), width: 100, height: 100, mime: "image/png" });
  const [a, b] = pair(seed(["abc", "def"]));
  const itemA = { name: "a.png", ref: imgRef(1), links: [{ href: "https://example.com/a" }] };
  const itemB = { name: "b.png", ref: imgRef(2), links: [{ href: "https://example.com/b" }] };
  assert(f.addGallery(a, "A", "gallery/A/0", itemA));
  assert(f.addGallery(a, "B", "gallery/B/0", itemB));
  sync(a, b);
  assert(f.joinBeats(a, "A", "B", " "));
  assert.deepEqual(
    sync(a, b).map((r) => r.gallery),
    [[itemA, itemB]],
  );
  assert.equal(a.undo().kind, "written");
  assert.deepEqual(
    sync(a, b).map((r) => r.gallery),
    [[itemA], [itemB]],
  );
  assert.equal(a.redo().kind, "written");
  assert.deepEqual(
    sync(a, b).map((r) => r.gallery),
    [[itemA, itemB]],
  );

  const [overItems] = pair(seed(["abc", "def"]));
  for (let i = 0; i < 31; i++) {
    assert(f.addGallery(overItems, "A", `gallery/A/${i}`, { name: `a${i}`, ref: imgRef(100 + i), links: [] }));
    assert(f.addGallery(overItems, "B", `gallery/B/${i}`, { name: `b${i}`, ref: imgRef(200 + i), links: [] }));
  }
  const beforeItems = Y.encodeStateAsUpdate(overItems.doc);
  const undoItems = overItems.undoManager.undoStack.length;
  assert(!f.joinBeats(overItems, "A", "B", " "));
  assert.deepEqual(Y.encodeStateAsUpdate(overItems.doc), beforeItems);
  assert.equal(overItems.undoManager.undoStack.length, undoItems);

  const [overLinks] = pair(seed(["abc", "def"]));
  const linksA = Array.from({ length: 11 }, (_, i) => ({ href: `https://example.com/a/${i}` }));
  const linksB = Array.from({ length: 10 }, (_, i) => ({ href: `https://example.com/b/${i}` }));
  assert(f.addGallery(overLinks, "A", "gallery/A/0", { name: "", ref: null, links: linksA }));
  assert(f.addGallery(overLinks, "B", "gallery/B/0", { name: "", ref: null, links: linksB }));
  const beforeLinks = Y.encodeStateAsUpdate(overLinks.doc);
  const undoLinks = overLinks.undoManager.undoStack.length;
  assert(!f.joinBeats(overLinks, "A", "B", " "));
  assert.deepEqual(Y.encodeStateAsUpdate(overLinks.doc), beforeLinks);
  assert.equal(overLinks.undoManager.undoStack.length, undoLinks);
});
test("materialize handles spanless joinBeats, unique rescue keys after reopen, and removed clearing", () => {
  const [a, b] = pair(seed(["abc", "def", "ghi"]));
  assert(f.joinBeats(a, "A", "B"));
  assert(f.insertText(b, "B", 0, "shot", {}, "visual"));
  sync(a, b);
  assert.equal(a.spans.get("B").length, 0);
  assert(f.joinBeats(a, "B", "C"));
  assert.deepEqual(
    sync(a, b).map((r) => [r.id, r.audioText, r.visualText]),
    [
      ["A", "abcdef", ""],
      ["B", "ghi", "shot"],
    ],
  );
  assert.equal(a.undo().kind, "written");
  assert.deepEqual(
    sync(a, b).map((r) => [r.id, r.audioText, r.visualText]),
    [
      ["A", "abcdef", ""],
      ["B", "", "shot"],
      ["C", "ghi", ""],
    ],
  );
  assert.equal(a.redo().kind, "written");
  assert.deepEqual(
    sync(a, b).map((r) => [r.id, r.audioText, r.visualText]),
    [
      ["A", "abcdef", ""],
      ["B", "ghi", "shot"],
    ],
  );

  const [r1, r2] = pair(seed(["abc", "def", "ghi", "jkl"]));
  assert(f.joinBeats(r1, "A", "B"));
  assert(f.insertText(r2, "B", 0, "shot", {}, "visual"));
  assert(f.joinBeats(r1, "C", "D"));
  assert(f.insertText(r2, "D", 0, "shot2", {}, "visual"));
  sync(r1, r2);
  assert(f.insertText(r1, "B", 0, "first"));
  const strandsAfterFirst = r1.roots.narration.size;
  const reopened = f.createFormat4Session(Y.encodeStateAsUpdate(r1.doc), r1.doc.clientID);
  assert.equal(reopened.rescueCounter, 0);
  assert(f.insertText(reopened, "D", 0, "second"));
  assert.equal(reopened.roots.narration.size, strandsAfterFirst + 1);
  assert.equal(f.readSingleBeat(reopened, "B")?.audioText, "first");
  assert.equal(f.readSingleBeat(reopened, "D")?.audioText, "second");
  reopened.doc.destroy();

  const [c, d] = pair(seed(["abc", "def"]));
  assert(f.deleteBeat(c, "B"));
  assert(f.insertText(d, "B", 0, "!"));
  sync(c, d);
  assert(f.insertText(c, "B", 1, "?"));
  assert(f.deleteText(c, "B", 0, 2));
  assert.equal(f.readSingleBeat(c, "B")?.audioText, "");
  assert.deepEqual(
    sync(c, d).map((r) => [r.id, r.audioText]),
    [
      ["A", "abc"],
      ["B", ""],
    ],
  );
});

test("unknown and malformed embeds leave both cells and history untouched", () => {
  const [s] = pair();
  const before = Y.encodeStateAsUpdate(s.doc);
  for (const field of ["narration", "visual"] as const)
    for (const value of [{ unknown: "x" }, { k: "clip" }, { img: "bad" }, { w: "Kim", b: "A" }, { h: "H" }])
      assert.equal(f.insertText(s, "A", 0, value, {}, field), false);
  assert.deepEqual(Y.encodeStateAsUpdate(s.doc), before);
  assert.equal(s.undoManager.canUndo(), false);
});

test("an unchanged move cannot compete with a peer move", () => {
  const [a, b] = pair();
  const before = Y.encodeStateAsUpdate(a.doc);
  assert.equal(f.moveBlocks(a, ["A"], "B"), false);
  assert.equal(f.moveBlocks(a, ["A", "B"], null), false);
  assert.deepEqual(Y.encodeStateAsUpdate(a.doc), before);
  assert.equal(a.undoManager.canUndo(), false);
  assert(f.moveBlocks(b, ["A"], null));
  assert.deepEqual(sync(a, b).map((r) => r.id), ["B", "A"]);
});

const picture = (n: number) => ({
  name: n + ".png",
  ref: { sha256: n.toString(16).padStart(64, "0"), width: 100, height: 100, mime: "image/png" },
  links: [],
});

test("Undo of an attachment transferred by a peer leaves the next join usable", () => {
  const [a, b] = pair(seed(["a", "b", "c"]));
  assert(f.addGallery(a, "B", "pic", picture(1)));
  sync(a, b);
  assert(f.joinBeats(b, "A", "B"));
  sync(a, b);
  assert.equal(a.undo().kind, "written");
  assert.equal(a.roots.fields.get("pic/owner"), "A");
  assert.deepEqual(sync(a, b).map((r) => r.gallery), [[], []]);
  assert(f.joinBeats(a, "A", "C"));
  assert.deepEqual(sync(a, b).map((r) => r.gallery), [[]]);
});

test("INV-21 joins pictures in moved beat order and keeps the higher status through Undo and Redo", () => {
  const [a, b] = pair();
  a.roots.fields.set("b:A/status", "shot");
  a.roots.fields.set("b:B/status", "ready");
  assert(f.addGallery(a, "A", "a", picture(1)));
  assert(f.addGallery(a, "B", "z", picture(2)));
  assert(f.addGallery(a, "B", "y", picture(3)));
  assert(f.moveBlocks(a, ["B"], "A"));
  const state = () => sync(a, b).map((r) => [r.id, r.status, r.gallery]);
  const joined = [["B", "shot", [picture(2), picture(3), picture(1)]]];
  assert(f.joinBeats(a, "B", "A"));
  assert.deepEqual(state(), joined);
  assert.equal(a.undo().kind, "written");
  assert.deepEqual(state(), [["B", "ready", [picture(2), picture(3)]], ["A", "shot", [picture(1)]]]);
  assert.equal(a.redo().kind, "written");
  assert.deepEqual(state(), joined);
});

test("competing prefixes retain the surviving cut across client and Undo orders", () => {
  const bytes = seed(["abcdefgh"]);
  for (const i of [1, 2, 3])
    for (const j of [1, 2, 3]) {
      if (i === j) continue;
      for (const [cut, second, third] of [[2, 4, 6], [2, 6, 4], [4, 2, 6], [4, 6, 2], [6, 2, 4], [6, 4, 2]] as const) {
        const a = f.createFormat4Session(bytes, i);
        const b = f.createFormat4Session(bytes, j);
        const c = f.createFormat4Session(bytes, 6 - i - j);
        assert(f.assignVisual(a, "A", 0, cut, "Desk", () => "D"));
        assert(f.assignVisual(b, "A", 0, second, "Window", () => "W"));
        assert(f.assignVisual(c, "A", 0, third, "Door", () => "P"));
        sync(a, b);
        sync(a, c);
        sync(a, b);
        for (const peer of [b, c]) {
          assert.equal(peer.undo().kind, "written");
          sync(a, peer);
          sync(b, c);
        }
        assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText]), [
          ["D", "abcdefgh".slice(0, cut)],
          ["A", "abcdefgh".slice(cut)],
        ]);
        for (const peer of [a, b, c]) peer.doc.destroy();
      }
    }
});

test("both mark entry points refuse invalid keys and values before writing", () => {
  const [s] = pair();
  const before = Y.encodeStateAsUpdate(s.doc);
  for (const attrs of [
    { bogus: { x: 1 } }, { b: false }, { i: "true" }, { b: true, unknown: null }, { "c:": true },
    { "l:javascript:alert(1)": true }, { "l:https://example.test/": "url" }, { "t:bad": true },
    { "t:t:prop:lamp\u001fbad": true }, { "c:q": 1 }, { "c:\ud800": true },
  ]) {
    assert(!f.insertText(s, "A", 0, "x", attrs));
    assert(!f.formatRange(s, "A", 0, 1, attrs));
  }
  assert.deepEqual(Y.encodeStateAsUpdate(s.doc), before);
  assert.equal(s.undoManager.undoStack.length, 0);
});

test("native plain, comment, link and production marks can be set and cleared", () => {
  const [s] = pair();
  for (const key of ["b", "i", "u", "s", "hl", "dir", "cue", "c:q", "l:https://example.test/", "t:t:prop:lamp\u001fa.1"]) {
    assert(f.insertText(s, "A", 0, "x", { [key]: true }));
    assert(f.formatRange(s, "A", 1, 1, { [key]: true }));
    assert.equal(f.runs(s, "A")[0]?.attributes?.[key], true);
    assert(f.formatRange(s, "A", 0, 2, { [key]: null }));
    assert.equal(f.runs(s, "A")[0]?.attributes?.[key], undefined);
  }
});

function scenes() {
  const [a, b] = pair(seed(["a", "b", "c", "d"]));
  assert(f.createHeading(a, "P", "One", "A"));
  assert(f.createHeading(a, "Q", "Two", "C"));
  assert(f.createHeading(a, "R", "Three", "D"));
  sync(a, b);
  a.undoManager.clear();
  b.undoManager.clear();
  return [a, b] as const;
}
const outline = (s: f.Format4Session) => f.readRows(s).map((r) => (r.kind === "heading" ? "#" : "") + r.id);
test("moving every beat out of a scene removes its heading in the same step, and one Undo restores both", () => {
  for (const [blocks, target, expected] of [
    [["C"], "B", ["#P", "A", "C", "B", "#R", "D"]],
    [["C"], null, ["#P", "A", "B", "#R", "D", "C"]],
    [["C", "D"], "P", ["C", "D", "#P", "A", "B"]],
    [["A", "B"], "R", ["#Q", "C", "A", "B", "#R", "D"]],
  ] as const) {
    const [a, b] = scenes();
    const before = outline(a);
    assert(f.moveBlocks(a, blocks, target));
    assert.deepEqual(outline(a), expected);
    sync(a, b);
    assert.equal(a.undoManager.undoStack.length, 1);
    assert.equal(a.undo().kind, "written");
    assert.deepEqual(outline(a), before);
    sync(a, b);
    assert.deepEqual(outline(b), before);
  }
});
test("a beat drop at a scene or at the end lands above headings that have no beats, and a heading move does not", () => {
  const [a, b] = scenes();
  assert(f.deleteBeat(a, "C"));
  assert.deepEqual(outline(a), ["#P", "A", "B", "#Q", "#R", "D"]);
  assert.equal(f.moveBlocks(a, ["B"], "R"), false);
  assert(f.moveBlocks(a, ["A"], "R"));
  assert.deepEqual(outline(a), ["#P", "B", "A", "#Q", "#R", "D"]);
  sync(a, b);
  assert(f.deleteBeat(a, "D"));
  assert(f.moveBlocks(a, ["B"], null));
  assert.deepEqual(outline(a), ["#P", "A", "B", "#Q", "#R"]);
  assert(f.moveBlocks(a, ["P", "A", "B"], null));
  assert.deepEqual(outline(a), ["#Q", "#R", "#P", "A", "B"]);
  sync(a, b);
});
test("a peer moving a beat into a scene someone else empties keeps every beat, and both copies agree", () => {
  const [a, b] = scenes();
  assert(f.moveBlocks(a, ["C"], "P"));
  assert(f.moveBlocks(b, ["A"], "C"));
  assert.deepEqual(sync(a, b).map((r) => r.id), ["C", "B", "A", "D"]);
  assert.deepEqual(outline(a), ["C", "#P", "B", "A", "#R", "D"]);
  assert.equal(a.undo().kind, "written");
  sync(a, b);
  assert.deepEqual(outline(b), ["#P", "B", "#Q", "A", "C", "#R", "D"]);
});
