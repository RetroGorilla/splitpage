import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import * as f from "../../../../src/adapters/collab/format4/index.ts";
import { archivedBeats } from "../../../../src/core/document/archive.ts";
import { beats, pair, seed, sync } from "./fixtures.ts";

const order = (s: f.Format4Session) => f.readRows(s).map((r) => r.id);
const words = (s: f.Format4Session) => beats(s).map((r) => r.audioText).join("");
const written = (result: { kind: string }) => assert.equal(result.kind, "written");
const clients = [1, 2] as const;

function close(...peers: f.Format4Session[]) {
  for (const s of peers) s.doc.destroy();
}

for (const client of clients)
  for (const later of [false, true])
    test(`a rejoined beat keeps concurrent prefix and suffix Visuals through Undo and Redo, client ${client}, later ${later}`, () => {
      const [a, b] = pair(seed(["abc", "def"]), client);
      assert(f.joinBeats(a, "A", "B", " "));
      sync(a, b);
      assert(f.assignVisual(a, "A", 0, 3, "Desk", () => "D"));
      assert(f.assignVisual(b, "A", 4, 7, "Lamp", () => "L"));
      const merged = [["D", "abc", "Desk"], ["A", " ", ""], ["L", "def", "Lamp"]];
      assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText, r.visualText]), merged);
      const [x, y] = later ? [b, a] : [a, b];
      written(x.undo());
      sync(a, b);
      written(y.undo());
      assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText, r.visualText]), [["A", "abc def", ""]]);
      written(y.redo());
      sync(a, b);
      written(x.redo());
      assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText, r.visualText]), merged);
      close(a, b);
    });

test("nested prefix, middle and whole Visuals on a rejoined beat undo to the original and redo intact", () => {
  const [a, b] = pair(seed(["abc", "def", "ghi"]));
  const start = f.format4ToDocument(a);
  assert(f.joinBeats(a, "A", "B", " "));
  assert(f.joinBeats(a, "A", "C", " "));
  let n = 0;
  assert(f.assignVisual(a, "A", 0, 7, "Wide", () => "W"));
  assert(f.assignVisual(a, "W", 4, 7, "Close", () => "M" + ++n));
  assert(f.assignVisual(a, "W", 0, 2, "Tight", () => "M" + ++n));
  assert(f.assignVisual(a, "A", 0, 4, "Last", () => assert.fail()));
  const end = f.format4ToDocument(a);
  assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText, r.visualText]), [
    ["M2", "ab", "Tight"],
    ["W", "c ", "Wide"],
    ["M1", "def", "Close"],
    ["A", " ghi", "Last"],
  ]);
  for (let i = 0; i < 6; i++) written(a.undo());
  assert.equal(a.undo().kind, "unchanged");
  sync(a, b);
  assert.deepEqual(f.format4ToDocument(b), start);
  for (let i = 0; i < 6; i++) written(a.redo());
  sync(a, b);
  assert.deepEqual(f.format4ToDocument(b), end);
  close(a, b);
});

for (const client of clients)
  test(`a moved prefix Visual keeps its words while a peer reassigns the remainder and types, client ${client}`, () => {
    const [a, b] = pair(seed(["abcdef", "xyz"]), client);
    assert(f.assignVisual(a, "A", 0, 2, "Desk", () => "D"));
    sync(a, b);
    assert(f.moveBlocks(a, ["D"], null));
    assert(f.assignVisual(b, "A", 0, 4, "Lamp", () => assert.fail()));
    assert(f.insertText(b, "D", 2, "!"));
    assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText, r.visualText]), [
      ["A", "cdef", "Lamp"],
      ["B", "xyz", ""],
      ["D", "ab!", "Desk"],
    ]);
    written(a.undo());
    assert.deepEqual(sync(a, b).map((r) => r.id), ["D", "A", "B"]);
    written(b.undo());
    written(b.undo());
    assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText, r.visualText]), [
      ["D", "ab", "Desk"],
      ["A", "cdef", ""],
      ["B", "xyz", ""],
    ]);
    close(a, b);
  });

for (const client of clients)
  for (const later of [false, true])
    test(`overlapping prefix and middle Visuals keep every word in reading order through both Undo orders, client ${client}, later ${later}`, () => {
      const [a, b] = pair(seed(["abcdefghi"]), client);
      let n = 0;
      assert(f.assignVisual(a, "A", 2, 5, "Desk", () => "M" + ++n));
      assert(f.assignVisual(b, "A", 0, 4, "Window", () => "W"));
      const rows = sync(a, b);
      const merged = [["W", "ab"], ["M1", "cd"], ["A", "e"], ["M2", "fghi"]];
      assert.deepEqual(rows.map((r) => [r.id, r.audioText]), merged);
      assert.equal(words(a), "abcdefghi");
      assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
      assert.deepEqual(rows.map((r) => r.visualText).filter(Boolean).sort(), ["Desk", "Window"]);
      const [x, y] = later ? [b, a] : [a, b];
      written(x.undo());
      sync(a, b);
      assert.equal(words(a), "abcdefghi");
      written(y.undo());
      assert(sync(a, b).every((r) => r.visualText === ""));
      assert.equal(words(a), "abcdefghi");
      written(y.redo());
      sync(a, b);
      assert.equal(words(a), "abcdefghi");
      written(x.redo());
      assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText]), merged);
      written(x.undo());
      sync(a, b);
      written(y.undo());
      sync(a, b);
      assert(f.splitBeat(x, beats(x)[0]?.id ?? "", 1, "after"));
      assert.equal(sync(a, b)[1]?.id, "after");
      assert.equal(words(a), "abcdefghi");
      close(a, b);
    });

for (const client of clients)
  test(`a move against a split of the moved beat leaves the second half behind, client ${client}`, () => {
    const [a, b] = pair(seed(["abc", "def", "ghi"]), client);
    assert(f.moveBlocks(a, ["A"], null));
    assert(f.splitBeat(b, "A", 1, "S"));
    assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText]), [["S", "bc"], ["B", "def"], ["C", "ghi"], ["A", "a"]]);
    written(a.undo());
    assert.deepEqual(sync(a, b).map((r) => r.id), ["A", "S", "B", "C"]);
    written(b.undo());
    assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText]), [["A", "abc"], ["B", "def"], ["C", "ghi"]]);
    close(a, b);
  });

for (const client of clients)
  for (const removed of ["B", "A", "C"])
    test(`a move against removal of ${removed} settles and Undo of the removal restores the moved order, client ${client}`, () => {
      const [a, b] = pair(seed(["a", "b", "c"]), client);
      assert(f.moveBlocks(a, ["B"], null));
      assert(f.deleteBeat(b, removed));
      const moved = ["A", "C", "B"];
      assert.deepEqual(sync(a, b).map((r) => r.id), moved.filter((id) => id !== removed));
      written(b.undo());
      assert.deepEqual(sync(a, b).map((r) => r.id), moved);
      assert.equal(words(a), "acb");
      close(a, b);
    });

for (const client of clients)
  test(`a move against a join of the moved beat hides it until the join is undone, client ${client}`, () => {
    const [a, b] = pair(seed(["a", "b", "c"]), client);
    assert(f.moveBlocks(a, ["B"], null));
    assert(f.joinBeats(b, "A", "B"));
    assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText]), [["A", "ab"], ["C", "c"]]);
    written(b.undo());
    assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText]), [["A", "a"], ["C", "c"], ["B", "b"]]);
    written(a.undo());
    assert.deepEqual(sync(a, b).map((r) => r.id), ["A", "B", "C"]);
    close(a, b);
  });

for (const client of clients)
  for (const later of [false, true])
    test(`two people dropping into each other's spot settle identically and undo in either order, client ${client}, later ${later}`, () => {
      const [a, b] = pair(seed(["a", "b", "c", "d"]), client);
      assert(f.moveBlocks(a, ["A"], "D"));
      assert(f.moveBlocks(b, ["C"], "A"));
      assert.deepEqual(sync(a, b).map((r) => r.id), ["C", "B", "A", "D"]);
      const [x, y] = later ? [b, a] : [a, b];
      written(x.undo());
      sync(a, b);
      written(y.undo());
      assert.deepEqual(sync(a, b).map((r) => r.id), ["A", "B", "C", "D"]);
      close(a, b);
    });

for (const client of clients)
  test(`overlapping multi-beat selection moves keep each beat once and undo back, client ${client}`, () => {
    const [a, b] = pair(seed(["a", "b", "c", "d"]), client);
    assert(f.moveBlocks(a, ["A", "B"], null));
    assert(f.moveBlocks(b, ["B", "C"], "A"));
    assert.deepEqual(sync(a, b).map((r) => r.id), ["B", "C", "D", "A"]);
    written(a.undo());
    assert.deepEqual(sync(a, b).map((r) => r.id), ["B", "C", "A", "D"]);
    written(b.undo());
    assert.deepEqual(sync(a, b).map((r) => r.id), ["A", "B", "C", "D"]);
    written(b.redo());
    written(a.redo());
    assert.deepEqual(sync(a, b).map((r) => r.id), ["B", "C", "D", "A"]);
    close(a, b);
  });

function scene() {
  const s = f.createFormat4Session(seed(["one", "two", "three", "four"]), 1001);
  assert(f.createHeading(s, "H", "Scene", "C"));
  const bytes = Y.encodeStateAsUpdate(s.doc);
  s.doc.destroy();
  return bytes;
}

for (const client of clients)
  for (const action of ["split", "type", "delete"] as const)
    test(`a scene move with a concurrent ${action} inside the scene, client ${client}`, () => {
      const [a, b] = pair(scene(), client);
      assert(f.moveBlocks(a, ["H", "C", "D"], "A"));
      if (action === "split") assert(f.splitBeat(b, "C", 2, "S"));
      if (action === "type") assert(f.insertText(b, "D", 4, "!"));
      if (action === "delete") assert(f.deleteBeat(b, "D"));
      const moved = {
        split: [["H"], ["C", "th"], ["D", "four"], ["A", "one"], ["B", "two"], ["S", "ree"]],
        type: [["H"], ["C", "three"], ["D", "four!"], ["A", "one"], ["B", "two"]],
        delete: [["H"], ["C", "three"], ["A", "one"], ["B", "two"]],
      }[action];
      const back = { split: ["A", "B", "H", "C", "S", "D"], type: ["A", "B", "H", "C", "D"], delete: ["A", "B", "H", "C"] }[action];
      sync(a, b);
      const shown = (s: f.Format4Session) => f.readRows(s).map((r) => (r.kind === "beat" ? [r.id, r.audioText] : [r.id]));
      assert.deepEqual(shown(a), moved);
      written(a.undo());
      sync(a, b);
      assert.deepEqual(order(a), back);
      written(b.undo());
      sync(a, b);
      assert.deepEqual(shown(a), [["A", "one"], ["B", "two"], ["H"], ["C", "three"], ["D", "four"]]);
      close(a, b);
    });

for (const client of clients)
  for (const later of [false, true])
    test(`concurrent moves of one beat tie on the first drop and replay through Undo and Redo, client ${client}, later ${later}`, () => {
      const [a, b] = pair(seed(["a", "b", "c"]), client);
      assert(f.moveBlocks(a, ["B"], "A"));
      assert(f.moveBlocks(b, ["B"], null));
      assert.deepEqual(sync(a, b).map((r) => r.id), ["B", "A", "C"]);
      const [x, y] = later ? [b, a] : [a, b];
      written(x.undo());
      assert.deepEqual(sync(a, b).map((r) => r.id), later ? ["B", "A", "C"] : ["A", "C", "B"]);
      written(y.undo());
      assert.deepEqual(sync(a, b).map((r) => r.id), ["A", "B", "C"]);
      written(y.redo());
      sync(a, b);
      written(x.redo());
      assert.deepEqual(sync(a, b).map((r) => r.id), ["B", "A", "C"]);
      close(a, b);
    });

function archivedScene() {
  const s = f.createFormat4Session(null, 1001);
  for (const id of ["A", "B", "C", "D"]) {
    assert(f.createBeat(s, id));
    assert(f.insertText(s, id, 0, id.toLowerCase()));
  }
  assert(f.createHeading(s, "H", "Scene", "C"));
  s.roots.fields.set("b:B/archived", true);
  const bytes = Y.encodeStateAsUpdate(s.doc);
  s.doc.destroy();
  return bytes;
}

for (const client of clients)
  test(`moves pass archived beats and headings and keep the archive in place, client ${client}`, () => {
    const [a, b] = pair(archivedScene(), client);
    assert.deepEqual(order(a), ["A", "H", "C", "D"]);
    const before = Y.encodeStateAsUpdate(a.doc);
    assert.equal(f.moveBlocks(a, ["A"], "B"), false);
    assert.equal(f.moveBlocks(a, ["B"], null), false);
    assert.equal(f.moveBlocks(a, ["A", "B"], null), false);
    assert.deepEqual(Y.encodeStateAsUpdate(a.doc), before);
    assert(f.moveBlocks(a, ["A"], "D"));
    assert(f.moveBlocks(b, ["D"], { kind: "heading", id: "H" }));
    assert.deepEqual(sync(a, b).map((r) => r.id), ["D", "C", "A"]);
    assert.deepEqual(order(a), ["D", "H", "C", "A"]);
    const doc = f.format4ToDocument(a);
    assert.deepEqual(f.format4ToDocument(b), doc);
    assert.deepEqual(archivedBeats(doc).map((r) => r.id), ["B"]);
    const sections = doc.sections as { id: string; firstSceneId: string }[] | undefined;
    assert.deepEqual(sections?.map((section) => [section.id, section.firstSceneId]), [["H", "C"]]);
    written(a.undo());
    written(b.undo());
    assert.deepEqual(sync(a, b).map((r) => r.id), ["A", "C", "D"]);
    assert.deepEqual(order(a), ["A", "H", "C", "D"]);
    close(a, b);
  });

for (const client of clients)
  test(`a split with concurrent typing at the cut keeps the letter and Undo rejoins it, client ${client}`, () => {
    const [a, b] = pair(seed(["abc", "def"]), client);
    assert(f.splitBeat(a, "A", 2, "S"));
    assert(f.insertText(b, "A", 2, "X"));
    const rows = sync(a, b);
    assert.deepEqual(rows.map((r) => r.id), ["A", "S", "B"]);
    assert.equal(rows[0]?.audioText + (rows[1]?.audioText ?? ""), "abXc");
    written(a.undo());
    assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText]), [["A", "abXc"], ["B", "def"]]);
    close(a, b);
  });

for (const client of clients)
  for (const apart of [false, true])
    test(`a join with concurrent typing in the lower beat keeps the letter through Undo and Redo, client ${client}, apart ${apart}`, () => {
      const [a, b] = pair(seed(["abc", "def"], apart), client);
      assert(f.joinBeats(a, "A", "B", " "));
      assert(f.insertText(b, "B", 1, "X"));
      const joined = apart ? [["A", "abc def"], ["B", "X"]] : [["A", "abc dXef"]];
      assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText]), joined);
      written(a.undo());
      const split = [["A", "abc"], ["B", "dXef"]];
      assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText]), split);
      if (apart) assert.deepEqual(a.redo(), { kind: "skipped", reason: "peer-modified" });
      else written(a.redo());
      assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText]), apart ? split : joined);
      close(a, b);
    });

for (const client of clients)
  test(`Undo of a split after the peer typed in the second half keeps the typing, client ${client}`, () => {
    const [a, b] = pair(seed(["abc", "def"]), client);
    assert(f.splitBeat(a, "A", 1, "S"));
    sync(a, b);
    assert(f.insertText(b, "S", 1, "X"));
    assert(f.formatRange(b, "S", 0, 1, { b: true }));
    sync(a, b);
    written(a.undo());
    assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText]), [["A", "abXc"], ["B", "def"]]);
    assert.deepEqual(f.runs(a, "A"), [{ insert: "a" }, { insert: "b", attributes: { b: true } }, { insert: "Xc" }]);
    written(a.redo());
    assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText]), [["A", "a"], ["S", "bXc"], ["B", "def"]]);
    close(a, b);
  });

for (const client of clients)
  test(`heading edges: an empty trailing scene moves, a concurrent removal hides it and Undo restores it moved, client ${client}`, () => {
    const [a, b] = pair(seed(["a", "b"]), client);
    assert(f.createHeading(a, "H", "End", null));
    assert.deepEqual(order(a), ["A", "B", "H"]);
    sync(a, b);
    assert(f.moveBlocks(a, ["H"], "A"));
    assert(f.renameHeading(a, "H", "Start"));
    assert(f.removeHeading(b, "H"));
    assert.deepEqual(sync(a, b).map((r) => r.id), ["A", "B"]);
    assert.deepEqual(order(a), ["A", "B"]);
    assert.equal(f.renameHeading(a, "H", "Again"), false);
    written(b.undo());
    sync(a, b);
    assert.deepEqual(f.readRows(a)[0], { kind: "heading", id: "H", name: "Start" });
    assert.deepEqual(order(a), ["H", "A", "B"]);
    close(a, b);
  });

test("archived beats refuse every edit without writing", () => {
  const [a] = pair(archivedScene());
  const before = Y.encodeStateAsUpdate(a.doc);
  assert.equal(f.insertText(a, "B", 0, "x"), false);
  assert.equal(f.insertText(a, "B", 0, "x", {}, "visual"), false);
  assert.equal(f.deleteText(a, "B", 0, 1), false);
  assert.equal(f.formatRange(a, "B", 0, 1, { b: true }), false);
  assert.equal(f.splitBeat(a, "B", 0, "S"), false);
  assert.equal(f.assignVisual(a, "B", 0, 1, "x", () => "P"), false);
  assert.equal(f.deleteBeat(a, "B"), false);
  assert.equal(f.joinBeats(a, "A", "B"), false);
  assert.equal(f.addGallery(a, "B", "pic", { name: "x", ref: null, links: [] }), false);
  assert.equal(f.createBeat(a, "B"), false);
  assert.deepEqual(Y.encodeStateAsUpdate(a.doc), before);
  assert.equal(a.undoManager.canUndo(), false);
  close(a);
});

for (const client of clients)
  test(`concurrent cuts follow narration offsets until explicitly moved, client ${client}`, () => {
    const [a, b] = pair(seed(["abcdef"]), client);
    assert(f.splitBeat(a, "A", 2, "C"));
    assert(f.splitBeat(b, "A", 4, "E"));
    assert.deepEqual(sync(a, b).map((r) => [r.id, r.audioText]), [["A", "ab"], ["C", "cd"], ["E", "ef"]]);
    assert(f.moveBlocks(a, ["A"], "E"));
    assert.deepEqual(sync(a, b).map((r) => r.id), ["C", "A", "E"]);
    written(a.undo());
    sync(a, b);
    assert.equal(f.moveBlocks(a, ["C"], "E"), false);
    assert.equal(f.joinBeats(a, "A", "E"), false);
    assert(f.moveBlocks(a, ["C"], null));
    assert.deepEqual(sync(a, b).map((r) => r.id), ["A", "E", "C"]);
    written(a.undo());
    sync(a, b);
    assert(f.assignVisual(a, "C", 0, 1, "Desk", () => "D"));
    assert.deepEqual(sync(a, b).map((r) => r.id), ["A", "D", "C", "E"]);
    assert(f.joinBeats(a, "C", "E"));
    assert.deepEqual(sync(a, b).map((r) => r.audioText), ["ab", "c", "def"]);
    close(a, b);
  });
