import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { openNativeGalleryCommands } from "../../../../src/adapters/collab/native/gallery-commands.ts";
import { nativeGalleryEncoder, NATIVE_GALLERY_ITEM_FORMAT } from "../../../../src/adapters/collab/native/gallery-items.ts";
import { openNativeUndo } from "../../../../src/adapters/collab/native/undo-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { convertedScript, joinedScript } from "./helpers.ts";
import { structureScript } from "./structure-harness.ts";

const limit = { timeout: 15000 };
const image = (c: string) => ({ sha256: c.repeat(64), width: 1, height: 1, mime: "image/png" });
const poster = { href: "https://example.test/v", poster: true };
const link = { href: "https://example.test/info" };
const marks = [{ kind: "text", color: "#111111", size: 0.1, x: 0.2, y: 0.3, text: "Here" }];
const written = { kind: "written" };

test("an unlinked video does not donate its old thumbnail when added again", limit, t => {
  const copy = open(seed({ imageRef: image("a"), imageLinks: [poster] }));
  t.after(copy.close);
  const token = copy.view().tiles[0]?.links[0];
  assert.ok(token);
  assert.deepEqual(copy.edit(token, { kind: "unlink" }), written);
  assert.deepEqual(copy.edit(copy.view().append, { kind: "video", link: poster, thumbnail: image("b") }), written);
  assert.deepEqual(copy.items(), [{ imageRef: image("a") }, { imageRef: image("b"), links: [poster] }]);
});

test("Undo and identical local or remote rewrites invalidate every captured target", limit, t => {
  const a = open(seed(fixture)), b = open(joinedScript(a.script, 9));
  t.after(a.close);
  t.after(b.close);
  for (const writer of [null, a, b]) {
    const { tiles, append } = a.view(), first = tiles[0], second = tiles[1];
    assert.ok(first && second && first.links[0]);
    if (writer) {
      const [key, value] = [...writer.keys()][0] as [string, unknown];
      writer.beat.set(key, value);
      sync(a, b);
    } else {
      assert.deepEqual(perform(a, "replace", 1), written);
      a.undo.undo();
    }
    const bytes = Y.encodeStateAsUpdate(a.script.doc);
    assert.equal(a.edit(first.target, { kind: "remove" }).kind, "refused");
    assert.equal(a.edit(first.links[0], { kind: "unlink" }).kind, "refused");
    assert.equal(a.edit(append, { kind: "add", pictures: [{ ref: image("c"), name: "" }] }).kind, "refused");
    assert.equal(a.edit(first.target, { kind: "move", to: second.target }).kind, "refused");
    assert.deepEqual(Y.encodeStateAsUpdate(a.script.doc), bytes);
    assert.equal(a.undo.undoStack.length, 0);
  }
  const tile = a.view().tiles[0];
  assert.ok(tile);
  a.beat.set("unrelated", true);
  assert.deepEqual(a.edit(tile.target, { kind: "remove" }), written);
});

test("a partial batch keeps every fitting picture and reports duplicate and full indices", limit, t => {
  const moreImages = Array.from({ length: 59 }, (_, i) => ({ imageRef: { ...image("a"), sha256: i.toString(16).padStart(64, "0") } }));
  const a = open(seed({ imageRef: image("a"), moreImages }));
  t.after(a.close);
  const base = a.keys(), pictures = ["b", "c", "b"].map(c => ({ ref: image(c), name: "" }));
  const result = a.edit(a.view().append, { kind: "add", pictures });
  assert.equal(a.items().length, 61);
  assert.deepEqual(result, { ...written, indices: [60, -1, 60] });
  assert.deepEqual(a.items().at(-1), { imageRef: image("b") });
  assert.equal(a.undo.undoStack.length, 1);
  a.undo.undo();
  assert.deepEqual(a.keys(), base);
});

for (const ids of [[4, 9], [9, 4]] as const) {
  test("a repeated video's extra picture stays separate through replacement and unlink " + ids, limit, t => {
    const initial = seed({ imageRef: image("c") });
    const a = open(joinedScript(initial, ids[0])), b = open(joinedScript(initial, ids[1]));
    t.after(() => initial.doc.destroy());
    t.after(a.close);
    t.after(b.close);
    for (const copy of [a, b]) assert.deepEqual(copy.edit(copy.view().append, {
      kind: "video", link: poster, thumbnail: image(copy === a ? "a" : "b")
    }), written);
    sync(a, b);
    const extra = a.view().tiles.find(tile => !tile.item.links && tile.item.imageRef?.sha256 !== image("c").sha256);
    const primary = a.items().find(item => item.links);
    assert.ok(extra && primary?.imageRef);
    const before = a.keys();
    assert.deepEqual(a.edit(extra.target, { kind: "replace", ref: primary.imageRef, name: "extra" }), written);
    sync(a, b);
    assert.equal(a.items().length, 3);
    assert.deepEqual(a.items().find(item => item.links), primary);
    a.undo.undo();
    sync(a, b);
    assert.deepEqual(a.keys(), before);
    const tiles = a.view().tiles, from = tiles.find(tile => tile.item.links);
    assert.ok(from && tiles[0]);
    assert.deepEqual(a.edit(from.target, { kind: "move", to: tiles[0].target }), written);
    sync(a, b);
    const video = b.view().tiles.find(tile => tile.item.links)?.links[0];
    assert.ok(video);
    const expected = b.items().map(({ imageRef }) => ({ imageRef }));
    assert.deepEqual(b.edit(video, { kind: "unlink" }), written);
    sync(a, b);
    assert.deepEqual(a.items(), expected);
  });

  test("moving equal additions leaves an editable gap after a peer replacement " + ids, limit, t => {
    const initial = seed({ imageRef: image("a"), moreImages: [{ imageRef: image("c") }] });
    const a = open(joinedScript(initial, ids[0])), b = open(joinedScript(initial, ids[1]));
    t.after(() => initial.doc.destroy());
    t.after(a.close);
    t.after(b.close);
    for (const copy of [a, b]) assert.equal(copy.edit(copy.view().append, {
      kind: "add", pictures: [{ ref: image("b"), name: "" }]
    }).kind, "written");
    const addition = Y.encodeStateAsUpdate(b.script.doc), own = b.view().tiles[2];
    assert.ok(own);
    assert.deepEqual(b.edit(own.target, { kind: "replace", ref: image("d"), name: "" }), written);
    Y.applyUpdate(a.script.doc, addition);
    const [head, , folded] = a.view().tiles;
    assert.ok(head && folded);
    assert.deepEqual(a.edit(folded.target, { kind: "move", to: head.target }), written);
    sync(a, b);
    const before = a.items(), [, to, , from] = a.view().tiles;
    assert.ok(to && from);
    assert.deepEqual(a.edit(from.target, { kind: "move", to: to.target }), written);
    sync(a, b);
    assert.deepEqual(a.items(), [before[0], before[3], before[1], before[2]]);
    a.undo.undo();
    sync(a, b);
    assert.deepEqual(a.items(), before);
  });

  test("clearing folded annotations restores the displayed original " + ids, limit, t => {
    const initial = seed({ imageRef: image("a"), moreImages: [{ imageRef: image("b"), links: [link] }] });
    const a = open(joinedScript(initial, ids[0])), b = open(joinedScript(initial, ids[1]));
    t.after(() => initial.doc.destroy());
    t.after(a.close);
    t.after(b.close);
    for (const [i, copy] of [a, b].entries()) {
      const tile = copy.view().tiles[i];
      assert.ok(tile);
      assert.deepEqual(copy.edit(tile.target, { kind: "annotate", flat: image("c"), marks }), written);
    }
    sync(a, b);
    const before = a.keys(), folded = a.view().tiles[0];
    assert.ok(folded);
    assert.deepEqual(a.edit(folded.target, { kind: "clear" }), written);
    sync(a, b);
    assert.deepEqual(a.items(), [{ imageRef: image("a"), links: [link] }]);
    a.undo.undo();
    sync(a, b);
    assert.deepEqual(a.keys(), before);
    a.undo.redo();
    sync(a, b);
    assert.deepEqual(b.items(), [{ imageRef: image("a"), links: [link] }]);
  });
}

function seed(fields: Record<string, unknown>) {
  const script = convertedScript(structureScript({ A: "first" }));
  const beat = script.roots.beats.get("A");
  assert.ok(beat);
  script.roots.meta.set("format", NATIVE_GALLERY_ITEM_FORMAT);
  beat.delete("gallery");
  for (const [key, value] of nativeGalleryEncoder(script.doc)(fields)) beat.set(key, value);
  return script;
}

function open(script: NativeScript) {
  const undo = openNativeUndo(script);
  const { read, edit } = openNativeGalleryCommands(script, undo);
  const beat = script.roots.beats.get("A");
  assert.ok(beat);
  function view() {
    const gallery = read("A");
    assert.ok(gallery);
    return gallery;
  }
  return {
    script, beat, undo, read, edit, view,
    items: () => view().tiles.map(tile => tile.item),
    keys: () => new Map([...beat].filter(([key]) => key.startsWith("g:"))),
    close() { undo.destroy(); script.doc.destroy(); }
  };
}

type Copy = ReturnType<typeof open>;

function sync(a: Copy, b: Copy) {
  Y.applyUpdate(b.script.doc, Y.encodeStateAsUpdate(a.script.doc));
  Y.applyUpdate(a.script.doc, Y.encodeStateAsUpdate(b.script.doc));
  assert.deepEqual(a.keys(), b.keys());
  assert.deepEqual(a.items(), b.items());
}

function uniqueRanks(copy: Copy) {
  const fields = copy.keys(), ranks = new Set<unknown>();
  for (const [key, seed] of fields) {
    if (!/^g:p[^:]+$/.test(key) || fields.has("g:d:" + key.slice(2))) continue;
    const rank = fields.get("g:r:" + key.slice(2)) ?? (JSON.parse(String(seed)) as unknown[])[0];
    assert.equal(ranks.has(rank), false, "reused rank " + String(rank));
    ranks.add(rank);
  }
}

function move(copy: Copy, from: number, to: number) {
  const { tiles } = copy.view(), source = tiles[from], destination = tiles[to];
  assert.ok(source && destination);
  const expected = tiles.map(tile => tile.item);
  expected.splice(from, 1);
  expected.splice(to, 0, source.item);
  assert.deepEqual(copy.edit(source.target, { kind: "move", to: destination.target }), written);
  assert.deepEqual(copy.items(), expected);
  uniqueRanks(copy);
}

test("a move before a video also avoids the stored rank of its thumbnail", limit, t => {
  const a = open(seed({}));
  t.after(a.close);
  assert.deepEqual(a.edit(a.view().append, { kind: "video", link: poster, thumbnail: image("a") }), written);
  assert.equal(a.edit(a.view().append, { kind: "add", pictures: [{ ref: image("b"), name: "" }] }).kind, "written");
  move(a, 1, 0);
});

test("a move through an existing tied run repairs only the run and the target in one step", limit, t => {
  const a = open(seed({ imageRef: image("a"), moreImages: ["b", "c", "d", "e"].map(c => ({ imageRef: image(c) })) }));
  t.after(a.close);
  const ids = [...a.keys().keys()].map(key => key.slice(2));
  for (const id of ids.slice(1, 4)) a.beat.set("g:r:" + id, "V0000WV");
  const before = a.keys();
  move(a, 4, 2);
  assert.equal(a.keys().has("g:r:" + ids[0]), false);
  assert.equal(a.undo.undoStack.length, 1);
  a.undo.undo();
  assert.deepEqual(a.keys(), before);
  a.undo.redo();
  uniqueRanks(a);
});

for (const ids of [[4, 9], [9, 4], [4, 9, 12], [12, 9, 4]] as const) {
  test("interleaved folded neighbours leave every insertion gap editable " + ids, limit, () => {
    for (const delayed of ["replace", "remove"]) {
      const initial = seed({ imageRef: image("a"), moreImages: [{ imageRef: image("c") }] });
      const copies = ids.map(id => open(joinedScript(initial, id)));
      try {
        const [a, b, third] = copies;
        assert.ok(a && b);
        for (const [i, copy] of copies.entries()) {
          const pictures = (i === 0 ? "bd" : i === 1 ? "db" : "bed").split("").map(c => ({ ref: image(c), name: "" }));
          assert.equal(copy.edit(copy.view().append, { kind: "add", pictures }).kind, "written");
          uniqueRanks(copy);
        }
        const adds = Y.encodeStateAsUpdate(b.script.doc), neighbour = b.view().tiles[2];
        assert.ok(neighbour);
        assert.deepEqual(b.edit(neighbour.target, delayed === "remove" ? { kind: "remove" }
          : { kind: "replace", ref: image("f"), name: "" }), written);
        uniqueRanks(b);
        Y.applyUpdate(a.script.doc, adds);
        if (third) Y.applyUpdate(a.script.doc, Y.encodeStateAsUpdate(third.script.doc));
        const before = a.keys();
        assert.equal(a.edit(a.view().append, { kind: "add", pictures: [{ ref: image("8"), name: "" }] }).kind, "written");
        uniqueRanks(a);
        assert.equal(a.undo.undo().kind, "written");
        assert.deepEqual(a.keys(), before);
        move(a, 2, 3);
        sync(a, b);
        if (third) sync(a, third);
        uniqueRanks(a);
        for (const writer of copies) {
          function syncAll() {
            for (const peer of copies) if (peer !== writer) sync(writer, peer);
          }
          const base = writer.keys(), count = writer.items().length;
          for (let from = 0; from <= count; from++) {
            if (from === count) {
              assert.equal(writer.edit(writer.view().append, { kind: "add", pictures: [{ ref: image("7"), name: "" }] }).kind, "written");
              uniqueRanks(writer);
              syncAll();
            }
            for (let to = 0; to < count; to++) {
              if (from === to) continue;
              move(writer, from, to);
              const moved = writer.keys();
              syncAll();
              assert.deepEqual(writer.keys(), moved);
              assert.equal(writer.undo.undo().kind, "written");
              syncAll();
              uniqueRanks(writer);
              if (from < count) assert.deepEqual(writer.keys(), base);
            }
          }
          assert.equal(writer.undo.undo().kind, "written");
          syncAll();
          assert.deepEqual(writer.keys(), base);
        }
      } finally {
        for (const copy of copies) copy.close();
        initial.doc.destroy();
      }
    }
  });
}

test("equal video and plain pictures only change the clicked source, even after reordering", limit, t => {
  const copy = open(seed({ imageRef: image("a"), moreImages: [{ imageRef: image("a"), links: [poster] }] }));
  t.after(copy.close);
  const [plain, video] = copy.view().tiles;
  assert.ok(plain && video);
  const videoKey = [...copy.keys().keys()].find(k => k.startsWith("g:v"));
  assert.ok(videoKey);
  const initial = copy.keys();
  assert.deepEqual(copy.edit(video.target, { kind: "move", to: plain.target }), written);
  assert.deepEqual([...copy.keys().keys()].filter(k => !initial.has(k)), ["g:r:" + videoKey.slice(2)]);
  assert.deepEqual(copy.items(), [video.item, plain.item]);
  const clicked = copy.view().tiles[0]?.links[0];
  assert.ok(clicked);
  assert.deepEqual(copy.edit(clicked, { kind: "unlink" }), written);
  assert.deepEqual(copy.items(), [plain.item]);
  assert.deepEqual([...copy.keys()].filter(([k]) => k.startsWith("g:d:")), [["g:d:" + videoKey.slice(2), true]]);
  assert.equal(copy.undo.undoStack.length, 2);
  copy.undo.undo();
  assert.deepEqual(copy.items(), [video.item, plain.item]);
  copy.undo.undo();
  assert.deepEqual(copy.keys(), initial);
});

test("an equal-looking new source, foreign token and wrong target kind leave no undo step", limit, t => {
  const copy = open(seed({ imageRef: image("a"), imageLinks: [link] }));
  const other = open(joinedScript(copy.script, 4));
  t.after(copy.close);
  t.after(other.close);
  const prior = copy.view().tiles[0], foreign = other.view().tiles[0];
  assert.ok(prior && foreign);
  const before = copy.items();
  copy.script.doc.transact(() => {
    for (const key of copy.keys().keys()) copy.beat.delete(key);
    for (const [key, value] of nativeGalleryEncoder(copy.script.doc)({ imageRef: image("a"), imageLinks: [link] })) copy.beat.set(key, value);
  });
  assert.deepEqual(copy.items(), before);
  const bytes = Y.encodeStateAsUpdate(copy.script.doc);
  const tile = copy.view().tiles[0];
  assert.ok(tile && tile.links[0]);
  for (const token of [prior.target, foreign.target, {}, tile.links[0], copy.view().append]) {
    assert.equal(copy.edit(token, { kind: "remove" }).kind, "refused");
  }
  assert.equal(copy.edit(tile.target, { kind: "unlink" }).kind, "refused");
  assert.deepEqual(Y.encodeStateAsUpdate(copy.script.doc), bytes);
  assert.deepEqual(copy.undo.undoStack, []);
});

const movie = { ...poster, href: "https://example.test/w" };
const fixture = {
  imageRef: image("a"), imageLinks: [link],
  moreImages: [{ imageRef: image("b"), links: [link] }, { links: [poster] }, { links: [movie] }]
};

const actions = ["remove", "unlink", "replace", "annotate", "move", "thumbnail", "add"] as const;
function checkDelta(base: Map<string, unknown>, after: Map<string, unknown>, action: typeof actions[number], side: number) {
  const ids = (kind: string) => [...base.keys()].filter(key => key.startsWith("g:" + kind)).map(key => key.slice(2));
  const picture = ids("p")[side], detail = ids("l")[side], video = ids("v")[side];
  const delta = [...after.keys()].filter(key => !base.has(key)).sort();
  for (const [key, value] of base) assert.equal(after.get(key), value);
  if (action === "add") {
    assert.equal(delta.length, 1);
    assert.match(delta[0] ?? "", /^g:p[^:]+$/);
    return;
  }
  const expected = {
    remove: ["g:d:" + picture, "g:d:" + detail], unlink: ["g:d:" + detail],
    replace: ["g:v:" + picture], annotate: ["g:a:" + picture + ":0"],
    move: ["g:r:" + picture], thumbnail: ["g:t:" + video]
  };
  assert.deepEqual(delta, expected[action].sort());
}

function perform(copy: Copy, action: typeof actions[number], side: number) {
  const { append, tiles } = copy.view(), picture = tiles[side], video = tiles[side + 2];
  assert.ok(picture && video && picture.links[0]);
  const ref = image(side ? "e" : "c");
  switch (action) {
    case "remove": return copy.edit(picture.target, { kind: "remove" });
    case "unlink": return copy.edit(picture.links[0], { kind: "unlink" });
    case "replace": return copy.edit(picture.target, { kind: "replace", ref, name: "new" });
    case "annotate": return copy.edit(picture.target, { kind: "annotate", flat: ref, marks });
    case "move": return copy.edit(picture.target, { kind: "move", to: video.target });
    case "thumbnail": return copy.edit(video.target, { kind: "thumbnail", ref });
    case "add": return copy.edit(append, { kind: "add", pictures: [{ ref, name: "" }] });
  }
}

for (const ids of [[4, 9], [9, 4]] as const) test("independent writes and both undo orders keep exactly their own keys, clients " + ids, limit, () => {
  const initial = seed(fixture);
  for (const first of actions) for (const second of actions) for (const reversed of [false, true]) {
    const a = open(joinedScript(initial, ids[0])), b = open(joinedScript(initial, ids[1]));
    try {
      const base = a.keys(), label = [first, second, reversed].join("/");
      assert.deepEqual(perform(a, first, 0), first === "add" ? { ...written, indices: [4] } : written, label);
      assert.deepEqual(perform(b, second, 1), second === "add" ? { ...written, indices: [4] } : written, label);
      const left = a.keys(), right = b.keys();
      checkDelta(base, left, first, 0);
      checkDelta(base, right, second, 1);
      assert.deepEqual([...left].filter(([key]) => !base.has(key) && right.has(key)), [], label);
      const both = new Map([...left, ...right]);
      const [x, y] = reversed ? [b, a] : [a, b];
      const check = (expected: Map<string, unknown>) => {
        sync(x, y);
        assert.deepEqual(x.keys(), expected, label);
        const fresh = open(joinedScript(x.script, 31));
        try { assert.deepEqual(fresh.items(), x.items(), label); } finally { fresh.close(); }
      };
      check(both);
      assert.deepEqual([a.undo.undoStack.length, b.undo.undoStack.length], [1, 1]);
      assert.equal(x.undo.undo().kind, "written");
      check(reversed ? left : right);
      assert.equal(y.undo.undo().kind, "written");
      check(base);
      assert.equal(x.undo.redo().kind, "written");
      check(reversed ? right : left);
      assert.equal(y.undo.redo().kind, "written");
      check(both);
    } finally { a.close(); b.close(); }
  }
  initial.doc.destroy();
});

test("two additions of the same picture keep both source IDs and a folded removal touches both", limit, t => {
  const a = open(seed({})), b = open(joinedScript(a.script, 4));
  t.after(a.close);
  t.after(b.close);
  for (const copy of [a, b]) {
    assert.deepEqual(copy.edit(copy.view().append, { kind: "add", pictures: [{ ref: image("a"), name: "" }] }), { ...written, indices: [0] });
  }
  sync(a, b);
  const tile = a.view().tiles[0];
  assert.ok(tile);
  assert.deepEqual(a.items(), [{ imageRef: image("a") }]);
  const keys = [...a.keys().keys()];
  assert.equal(keys.length, 2);
  assert.deepEqual(a.edit(tile.target, { kind: "remove" }), written);
  assert.deepEqual(a.items(), []);
  for (const key of keys) assert.equal(a.beat.get("g:d:" + key.slice(2)), true);
  a.undo.undo();
  b.undo.undo();
  sync(a, b);
  assert.deepEqual(a.items(), [{ imageRef: image("a") }]);
});

test("later replacement spends the first writer's undo without resurrecting an old annotation", limit, t => {
  const a = open(seed({ imageRef: image("a") })), b = open(joinedScript(a.script, 4));
  t.after(a.close);
  t.after(b.close);
  function replace(copy: Copy, c: string) {
    const tile = copy.view().tiles[0];
    assert.ok(tile);
    assert.deepEqual(copy.edit(tile.target, { kind: "replace", ref: image(c), name: "" }), written);
    sync(a, b);
  }
  const tile = a.view().tiles[0];
  assert.ok(tile);
  assert.deepEqual(a.edit(tile.target, { kind: "annotate", flat: image("d"), marks }), written);
  sync(a, b);
  a.undo.clear();
  replace(a, "b");
  replace(b, "c");
  assert.deepEqual(a.undo.undo(), { kind: "unchanged", spent: true });
  assert.deepEqual(a.items(), [{ imageRef: image("c") }]);
  assert.deepEqual(a.undo.redoStack, []);
});

test("one batch fills a links-only head, ignores repeats and restores the exact keys on Undo", limit, t => {
  const copy = open(seed({ imageLinks: [link] }));
  t.after(copy.close);
  const initial = copy.keys();
  const pictures = ["a", "a", "b"].map(c => ({ ref: image(c), name: "" }));
  assert.deepEqual(copy.edit(copy.view().append, { kind: "add", pictures }), { ...written, indices: [0, 0, 1] });
  assert.deepEqual(copy.items(), [{ imageRef: image("a"), links: [link] }, { imageRef: image("b") }]);
  assert.equal([...copy.keys().keys()].filter(key => key.startsWith("g:p") && !key.startsWith("g:p:")).length, 2);
  assert.equal(copy.undo.undoStack.length, 1);
  copy.undo.undo();
  assert.deepEqual(copy.keys(), initial);
});

test("unlinking a moved video leaves its picture in place and keeps attachments on the cover", limit, t => {
  const file = { name: "notes.pdf", size: 21 };
  const copy = open(seed({ imageRef: image("a"), imageLinks: [file] }));
  t.after(copy.close);
  assert.deepEqual(copy.edit(copy.view().append, { kind: "video", link: poster, thumbnail: image("b") }), written);
  const [first, video] = copy.view().tiles;
  assert.ok(first && video);
  assert.deepEqual(copy.edit(video.target, { kind: "move", to: first.target }), written);
  const token = copy.view().tiles[0]?.links[0];
  assert.ok(token);
  assert.deepEqual(copy.edit(token, { kind: "unlink" }), written);
  assert.deepEqual(copy.items(), [{ imageRef: image("b"), links: [file] }, { imageRef: image("a") }]);
});

test("a peer change at transaction entry supersedes the captured link, even at the same position", limit, t => {
  const script = seed({ imageRef: image("a"), imageLinks: [link] });
  const peer = open(joinedScript(script, 9));
  t.after(peer.close);
  const copy = open({ ...script, prepareWrite: () => Y.applyUpdate(script.doc, Y.encodeStateAsUpdate(peer.script.doc), "remote") });
  t.after(copy.close);
  const clicked = copy.view().tiles[0]?.links[0];
  assert.ok(clicked);
  const other = { href: "https://example.test/new" };
  const entries = nativeGalleryEncoder(peer.script.doc)({ imageRef: image("a"), imageLinks: [other] });
  for (const key of peer.keys().keys()) peer.beat.delete(key);
  for (const [key, value] of entries) peer.beat.set(key, value);
  assert.equal(copy.edit(clicked, { kind: "unlink" }).kind, "refused");
  assert.deepEqual(copy.items(), [{ imageRef: image("a"), links: [other] }]);
  assert.deepEqual(copy.undo.undoStack, []);
});

test("format one cannot enter the new command path, and stale move destinations cannot be reused", limit, t => {
  const live = open(convertedScript(structureScript({ A: "first" })));
  const copy = open(seed(fixture));
  t.after(live.close);
  t.after(copy.close);
  assert.equal(live.read("A"), null);
  const old = copy.view(), from = old.tiles[0], to = old.tiles[1];
  assert.ok(from && to);
  assert.equal(live.edit(from.target, { kind: "remove" }).kind, "refused");
  assert.deepEqual(perform(copy, "replace", 1), written);
  const next = copy.view().tiles[0];
  assert.ok(next);
  const bytes = Y.encodeStateAsUpdate(copy.script.doc);
  assert.equal(copy.edit(next.target, { kind: "move", to: to.target }).kind, "refused");
  assert.equal(copy.edit(next.target, { kind: "move", to: next.target }).kind, "unchanged");
  assert.deepEqual(Y.encodeStateAsUpdate(copy.script.doc), bytes);
  assert.equal(copy.undo.undoStack.length, 1);
  assert.equal(live.undo.undoStack.length, 0);
});

test("concurrent edits to the link and picture on one tile survive selective Undo and Redo", limit, t => {
  const a = open(seed(fixture)), b = open(joinedScript(a.script, 9));
  t.after(a.close);
  t.after(b.close);
  assert.deepEqual(perform(a, "unlink", 0), written);
  assert.deepEqual(perform(b, "replace", 0), written);
  sync(a, b);
  const changed = { imageRef: image("c"), name: "new" };
  assert.deepEqual(a.items()[0], changed);
  a.undo.undo();
  sync(a, b);
  assert.deepEqual(b.items()[0], { ...changed, links: [link] });
  b.undo.undo();
  sync(a, b);
  assert.deepEqual(b.items()[0], { imageRef: image("a"), links: [link] });
  a.undo.redo();
  b.undo.redo();
  sync(a, b);
  assert.deepEqual(a.items()[0], changed);
});

test("annotation clear, redo and replacement respect the original picture revision", limit, t => {
  const copy = open(seed(fixture));
  t.after(copy.close);
  assert.deepEqual(perform(copy, "replace", 0), written);
  const first = copy.view().tiles[0];
  assert.ok(first);
  assert.deepEqual(copy.edit(first.target, { kind: "annotate", flat: image("d"), marks }), written);
  const annotated = copy.view().tiles[0];
  assert.ok(annotated);
  assert.deepEqual(annotated.item.annotation, { imageRef: image("c"), marks });
  assert.deepEqual(copy.edit(annotated.target, { kind: "clear" }), written);
  assert.deepEqual(copy.items()[0], first.item);
  copy.undo.undo();
  assert.deepEqual(copy.items()[0], annotated.item);
  copy.undo.redo();
  assert.deepEqual(copy.items()[0], first.item);
});

test("the moved cover supplies the surviving name when unlink folds equal pictures", limit, t => {
  const copy = open(seed({ imageRef: image("a"), imageName: "Plain",
    moreImages: [{ imageRef: image("a"), name: "Video", links: [poster] }] }));
  t.after(copy.close);
  const [plain, video] = copy.view().tiles;
  assert.ok(plain && video);
  assert.deepEqual(copy.edit(video.target, { kind: "move", to: plain.target }), written);
  const token = copy.view().tiles[0]?.links[0];
  assert.ok(token);
  assert.deepEqual(copy.edit(token, { kind: "unlink" }), written);
  assert.deepEqual(copy.items(), [{ imageRef: image("a"), name: "Video" }]);
});

test("moving a third picture between simultaneous additions writes only its own rank", limit, t => {
  const a = open(seed({ imageRef: image("a") })), b = open(joinedScript(a.script, 9));
  t.after(a.close);
  t.after(b.close);
  for (const copy of [a, b]) {
    const ref = image(copy === a ? "b" : "c");
    assert.deepEqual(copy.edit(copy.view().append, { kind: "add", pictures: [{ ref, name: "" }] }), { ...written, indices: [1] });
  }
  sync(a, b);
  const [first, second, third] = a.view().tiles;
  assert.ok(first && second && third);
  const before = a.keys();
  assert.deepEqual(a.edit(first.target, { kind: "move", to: second.target }), written);
  sync(a, b);
  assert.deepEqual(b.items(), [second.item, first.item, third.item]);
  assert.equal(a.keys().size, before.size + 1);
});
