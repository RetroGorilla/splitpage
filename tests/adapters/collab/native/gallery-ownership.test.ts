import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { nativeGalleryEncoder } from "../../../../src/adapters/collab/native/gallery-items.ts";
import { nativeGalleryInventory, ownedGalleryFields } from "../../../../src/adapters/collab/native/gallery-inventory.ts";
import { withNativeGalleryOwnership } from "../../../../src/adapters/collab/native/gallery-ownership.ts";
import { nativeGalleryView } from "../../../../src/adapters/collab/native/gallery-view.ts";
import { open, ownershipSnapshot, seed } from "./gallery-harness.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { joinNativeRow } from "../../../../src/adapters/collab/native/structure-commands.ts";
import { applyNativeWriterEdit } from "../../../../src/adapters/collab/native/writer-edit.ts";
import { addGalleryFile, bundleVideoLinks, GALLERY_JOIN_REFUSALS } from "../../../../src/core/document/gallery.ts";
import { attachToGallery } from "../../../../src/application/commands/clipboard.ts";
import { projectSharedGalleryFields } from "../../../../src/core/collab/projection/fields.ts";
import { joinedScript } from "./helpers.ts";
import { join, remove } from "./structure-harness.ts";

const image = (n: number) => ({ sha256: n.toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" });
const picture = (n: number) => ({ imageRef: image(n) });
const written = { kind: "written" };

type Copy = ReturnType<typeof open>;

function deliver(a: Copy, b: Copy) {
  Y.applyUpdate(b.script.doc, Y.encodeStateAsUpdate(a.script.doc));
}

function sync(a: Copy, b: Copy) {
  deliver(a, b);
  deliver(b, a);
  assert.deepEqual(a.script.roots.beats.toJSON(), b.script.roots.beats.toJSON());
  assert.deepEqual(a.script.reader.rows().map(row => [row.id, a.items(row.id)]),
    b.script.reader.rows().map(row => [row.id, b.items(row.id)]));
}

for (const ids of [[4, 9], [9, 4]] as const) {
  for (const scenario of ["missing head", "missing birth", "intentional"] as const) {
    test(scenario + " after ownership transfer " + ids, t => {
      const initial = seed(picture(1), picture(2), {});
      const a = open(initial, ids[0]), b = open(initial, ids[1]);
      t.after(() => initial.doc.destroy());
      t.after(a.close);
      t.after(b.close);
      a.join();
      assert.deepEqual(a.items("A"), [picture(1), picture(2)]);
      const original = inventory(a).find(([, item]) => item.birth === "B");
      assert.ok(original);
      const [id, source] = original;
      assert.deepEqual(JSON.parse(String(source.record.get("g:o:" + id))), ["A", "B", source.rank]);
      if (scenario !== "missing head") {
        deliver(a, b);
        b.split();
        assert.deepEqual(b.items("A"), [picture(1), picture(2)]);
        assert.deepEqual(b.items("B"), []);
      }
      const deleted = scenario === "missing birth" ? "B" : "A";
      remove(b.script, deleted);
      sync(a, b);
      if (scenario === "missing birth") {
        assert.equal(a.undo.undo().kind, "written");
        sync(a, b);
      }
      for (const copy of [a, b]) {
        const retained = copy.script.roots.beats.get(deleted);
        assert.ok(retained && retained.has("g:exit"));
        const exits = new Map(JSON.parse(String(retained.get("g:exit"))) as [string, string | null][]);
        if (scenario === "missing head") assert.equal(exits.has(id), false);
        else assert.equal(exits.get(id), scenario === "missing birth" ? "A" : null);
        const live = [...nativeGalleryInventory(copy.script).values()].filter(item => item.owner);
        const expected = scenario === "missing birth" ? ["A", "A"] : scenario === "missing head" ? ["B"] : [];
        assert.deepEqual(live.map(item => item.owner), expected);
        assert.deepEqual(copy.items(deleted === "A" ? "B" : "A"),
          scenario === "missing birth" ? [picture(1), picture(2)] : scenario === "missing head" ? [picture(2)] : []);
      }
    });
  }
}

const poster = { href: "https://example.test/video", poster: true };

for (const [left, right] of [[4, 9], [9, 4]] as const) {
  test("retained target resolves the current exit route before detaching " + left, () => {
    const initial = seed(picture(9), { ...picture(2), imageLinks: [poster] }, picture(8));
    const setup = open(initial, 2), peer = open(initial, right);
    remove(setup.script, "A");
    const inventory = [...nativeGalleryInventory(setup.script)];
    const extra = inventory.find(([id, item]) => id.startsWith("p") && item.birth === "C");
    const video = inventory.find(([id]) => id.startsWith("v"));
    const head = setup.script.roots.beats.get("A");
    assert.ok(extra && video && head);
    const [id, { record, rank }] = extra;
    const raw = JSON.parse(String(record.get("g:" + id))) as unknown[];
    raw[1] = video[0];
    record.set("g:" + id, JSON.stringify(raw));
    record.set("g:o:" + id, JSON.stringify(["A", "C", rank]));
    const exits = JSON.parse(String(head.get("g:exit"))) as unknown[];
    head.set("g:exit", JSON.stringify([...exits, [id, "B", rank]]));
    const editor = open(setup.script, left);
    try {
      const tile = editor.view("B").tiles.find(t => t.item.links?.some(l => l.poster));
      assert.ok(tile);
      const before = ownedGalleryFields(editor.script, "B").fields;
      assert.equal(nativeGalleryInventory(editor.script).get(id)?.inherited, false);
      remove(peer.script, "A");
      deliver(peer, editor);
      assert.deepEqual(ownedGalleryFields(editor.script, "B").fields, before);
      assert.equal(nativeGalleryInventory(editor.script).get(id)?.inherited, true);
      assert.deepEqual(editor.edit(tile.target, { kind: "replace", ref: image(8), name: "replace" }), written);
      sync(editor, peer);
      for (const copy of [editor, peer]) {
        assert.equal(nativeGalleryInventory(copy.script).get(id)?.owner, "B");
        assert.equal(copy.items("B").length, 2);
      }
    } finally { setup.close(); editor.close(); peer.close(); initial.doc.destroy(); }
  });

  for (const annotated of [false, true]) for (const side of [0, 1] as const) {
    test("edited extra stays independent when it matches the poster " + [left, side, annotated].join("/"), () => {
      const initial = seed({}), a = open(initial, left), b = open(initial, right);
      const editor = side ? b : a;
      try {
        for (const copy of [a, b]) {
          assert.deepEqual(copy.edit(copy.view("A").append, { kind: "video", link: poster, thumbnail: image(1) }), written);
        }
        const first = a.view("A").tiles[0];
        assert.ok(first);
        assert.deepEqual(a.edit(first.target, { kind: "replace", ref: image(2), name: "" }), written);
        sync(a, b);
        function extra() {
          const tile = editor.view("A").tiles.find(t => !t.item.links?.some(l => l.poster));
          assert.ok(tile);
          return tile.target;
        }
        assert.deepEqual(editor.edit(extra(), { kind: "replace", ref: image(3), name: "extra" }), written);
        if (annotated) {
          const marks = [{ kind: "text", color: "#111111", size: 0.1, x: 0.2, y: 0.3, text: "Here" }];
          assert.deepEqual(editor.edit(extra(), { kind: "annotate", flat: image(20), marks }), written);
        }
        const primary = editor.items("A").find(item => item.links?.some(l => l.poster));
        assert.ok(primary?.imageRef);
        assert.deepEqual(editor.edit(extra(), { kind: "replace", ref: primary.imageRef, name: "replace" }), written);
        sync(a, b);
        assert.deepEqual(editor.items("A"), [primary, { imageRef: primary.imageRef, name: "replace" }]);
      } finally { a.close(); b.close(); initial.doc.destroy(); }
    });
  }
}
const link = (n: number) => ({ href: "https://example.test/" + n });

function inventory(copy: Copy) {
  return [...nativeGalleryInventory(copy.script)].filter(([id, item]) => !item.record.has("g:d:" + id));
}

function checkPictures(copy: Copy, expected: number[], label: string) {
  const seen = new Set<string>(), ranks = new Set<string>(), actual: number[] = [];
  const groups = new Map<string, Set<string>>();
  for (const [id, item] of inventory(copy)) {
    if (!item.owner) {
      assert.ok([...copy.script.roots.beats.values()].some(record =>
        String(record.get("g:exit")).includes(JSON.stringify([id, null]))), label);
      continue;
    }
    const head = copy.script.reader.rowMembers(item.owner)[0]?.id;
    assert.ok(head && !seen.has(id), label);
    seen.add(id);
    const seed = JSON.parse(String(item.record.get("g:" + id))) as [string, string | null, [{ sha256: string }, string]];
    const transfer = item.record.get("g:o:" + id);
    const fallback = transfer ? (JSON.parse(String(transfer)) as string[])[2] : seed[0];
    const rank = item.owner + "/" + String(item.record.get("g:r:" + id) ?? fallback);
    assert.equal(rank, item.owner + "/" + item.rank);
    assert.ok(!ranks.has(rank), label + " duplicate " + rank);
    ranks.add(rank);
    const group = groups.get(head) ?? new Set<string>();
    groups.set(head, group);
    if (id.startsWith("v")) { group.add("video"); continue; }
    const revision = item.record.get("g:v:" + id);
    const ref = revision ? (JSON.parse(String(revision)) as [string, [{ sha256: string }]])[1][0] : seed[2][0];
    actual.push(parseInt(ref.sha256, 16));
    if (!item.parent) group.add(ref.sha256);
  }
  assert.deepEqual(actual.sort(), [...expected].sort(), label);
  for (const row of copy.script.reader.rows()) {
    const shown = copy.items(row.id).map(item => item.links?.some(l => l.poster) ? "video" : item.imageRef?.sha256);
    assert.deepEqual(shown.sort(), [...groups.get(row.id) ?? []].sort(), label);
  }
}

const races = ["add", "move", "replace", "remove", "delete", "join", "split-add"] as const;
for (const ids of [[4, 9], [9, 4]] as const) for (const three of [false, true]) {
  test("ownership races and join history " + ids + " beats " + (three ? 3 : 2), { timeout: 30000 }, () => {
    for (const kind of ["equal", "distinct", "video"]) {
      const top = { ...picture(1), ...(kind === "video" && { imageLinks: [poster] }) };
      const n = kind === "distinct" ? 2 : 1;
      const bottom = { ...picture(n), moreImages: [picture(3)] };
      const initial = three ? seed(top, picture(4), bottom) : seed(top, bottom);
      const lower = three ? "C" : "B", upper = three ? "B" : "A";
      if (three) join(withNativeGalleryOwnership(initial), "B", "A");
      for (const race of races) for (const reverse of [false, true]) for (const timing of ["early", "between", "late"]) {
        const a = open(initial, ids[0]), b = open(initial, ids[1]);
        const label = [ids, three, kind, race, reverse, timing].join("/");
        try {
          const expected = three ? [1, 4] : [1];
          a.join(lower, upper);
          if (race === "split-add") { deliver(a, b); b.split(lower); }
          const { append, tiles } = b.view(lower), [first, second] = tiles;
          if (race === "join") b.join(lower, upper);
          else if (race === "delete") remove(b.script, lower);
          else if (race === "add" || race === "split-add") {
            assert.equal(b.edit(append, { kind: "add", pictures: [{ ref: image(5), name: "" }] }).kind, "written", label);
            expected.push(5);
          } else {
            assert.ok(first && second);
            const action = race === "replace" ? { kind: race, ref: image(6), name: "" } as const
              : race === "move" ? { kind: race, to: second.target } as const : { kind: race } as const;
            assert.deepEqual(b.edit(first.target, action), written, label);
          }
          if (race !== "delete") {
            if (race !== "remove") expected.push(race === "replace" ? 6 : n);
            expected.push(3);
          }
          const converge = () => {
            if (reverse) sync(b, a); else sync(a, b);
            checkPictures(a, expected, label);
            checkPictures(b, expected, label);
            if (race === "add" || race === "split-add") {
              const extra = inventory(a).find(([id, item]) => String(item.record.get("g:" + id)).includes(image(5).sha256));
              assert.equal(extra?.[1].owner, lower, label);
            }
          };
          const writers = race === "join" ? [a, b] : [a];
          if (reverse) writers.reverse();
          if (timing === "late") converge();
          for (const writer of writers) {
            const step = writer.undo.undo();
            if (race !== "join") assert.equal(step.kind, "written", label);
            if (timing === "late") converge();
          }
          if (timing === "between") converge();
          for (const writer of writers) {
            const step = writer.undo.redo();
            if (race !== "join") assert.equal(step.kind, "written", label);
            if (timing !== "early") converge();
          }
          converge();
        } finally { a.close(); b.close(); }
      }
      initial.doc.destroy();
    }
  });
}

test("Join detaches each distinct thumbnail and keeps every poster, picture and link on its birth record", t => {
  const initial = seed({ ...picture(1), imageLinks: [poster], moreImages: [picture(5)] },
    { ...picture(2), imageLinks: [poster, link(1)] }, { ...picture(3), imageLinks: [poster, link(2)] });
  const a = open(initial, 4), b = open(initial, 9);
  t.after(() => initial.doc.destroy());
  t.after(a.close);
  t.after(b.close);
  const base = a.script.roots.beats.toJSON();
  a.join("C", "B");
  a.join();
  sync(a, b);
  const joined = [{ ...picture(1), links: [poster, link(1), link(2)] }, picture(2), picture(5), picture(3)];
  assert.deepEqual(a.items("A"), joined);
  assert.equal(inventory(a).length, 9);
  for (const [id, item] of inventory(a)) {
    assert.equal(item.owner, "A");
    assert.equal(item.record, a.script.roots.beats.get(item.birth));
    if (item.birth !== "A") {
      assert.ok(item.record.has("g:o:" + id));
      if (id.startsWith("p")) assert.equal(item.record.get("g:p:" + id), null);
    }
  }
  a.undo.undo();
  a.undo.undo();
  sync(a, b);
  assert.deepEqual(a.script.roots.beats.toJSON(), base);
  a.undo.redo();
  a.undo.redo();
  a.split();
  a.split("C");
  sync(a, b);
  assert.deepEqual(b.items("A"), joined);
  assert.deepEqual(b.items("B"), []);
  assert.deepEqual(b.items("C"), []);
  const third = b.view("A").tiles[3];
  assert.ok(third);
  assert.deepEqual(b.edit(third.target, { kind: "replace", ref: image(6), name: "" }), written);
  sync(a, b);
  assert.deepEqual(a.items("A"), [...joined.slice(0, 3), picture(6)]);
  assert.equal([...a.script.roots.beats.get("C")?.keys() ?? []].filter(k => k.startsWith("g:v:")).length, 1);
  const video = a.view("A").tiles[0];
  assert.ok(video);
  assert.deepEqual(a.edit(video.target, { kind: "remove" }), written);
  sync(a, b);
  assert.deepEqual(b.items("A"), [picture(2), picture(5), picture(6)]);
});

test("writer deletion of an emptied birth beat records the outbound item before Undo Join", t => {
  const initial = seed(picture(1), picture(2));
  const a = open(initial, 4), b = open(initial, 9);
  t.after(() => initial.doc.destroy());
  t.after(a.close);
  t.after(b.close);
  a.join();
  deliver(a, b);
  b.split();
  assert.deepEqual(applyNativeWriterEdit(b.script, {
    splices: [], marks: [], removeBeats: ["B"], removeHeadings: [], removeComments: [], create: [],
    order: [{ kind: "beat", id: "A" }], paragraphs: [], stamped: []
  }, { by: "writer", at: "2026-12-02T00:00:00.000Z" }), written);
  sync(a, b);
  a.undo.undo();
  sync(a, b);
  assert.deepEqual(b.items("A"), [picture(1), picture(2)]);
  assert.equal(new Set(inventory(a).map(([, item]) => item.rank)).size, 2);
  b.undo.undo();
  sync(a, b);
  assert.deepEqual(a.items("A"), [picture(1)]);
  assert.deepEqual(a.items("B"), [picture(2)]);
});

function pictures(count: number) {
  return { ...picture(1), moreImages: Array.from({ length: count - 1 }, (_, i) => picture(i + 2)) };
}

for (const kind of ["items", "links"] as const) {
  test("join checks the folded " + kind + " limit before any write", t => {
    for (const excess of [false, true]) {
      const initial = kind === "items" ? seed(pictures(excess ? 61 : 60), picture(62))
        : seed({ ...picture(1), imageLinks: Array.from({ length: 11 }, (_, i) => link(i)) },
          { ...picture(1), imageLinks: Array.from({ length: excess ? 10 : 9 }, (_, i) => link(i + 11)) });
      const a = open(initial, 4);
      t.after(() => initial.doc.destroy());
      t.after(a.close);
      const before = Y.encodeStateAsUpdate(a.script.doc);
      const result = joinNativeRow(a.script, "B", "A", " ");
      if (excess) {
        assert.deepEqual(result, { kind: "refused", reason: GALLERY_JOIN_REFUSALS[kind] });
        assert.deepEqual(Y.encodeStateAsUpdate(a.script.doc), before);
        assert.equal(a.undo.undoStack.length, 0);
      } else {
        assert.deepEqual(result, written);
        if (kind === "items") assert.equal(a.items("A").length, 61);
        else assert.equal(a.items("A")[0]?.links?.length, 20);
      }
    }
  });
}

test("a concurrent overflow survives a write and a fresh reader without clipping", t => {
  const initial = seed(pictures(60), picture(61));
  const a = open(initial, 4), b = open(initial, 9);
  t.after(() => initial.doc.destroy());
  t.after(a.close);
  t.after(b.close);
  a.join();
  assert.equal(b.edit(b.view("A").append, { kind: "add", pictures: [{ ref: image(62), name: "" }] }).kind, "written");
  sync(a, b);
  assert.equal(a.items("A").length, 62);
  b.split();
  const first = b.view("A").tiles[0];
  assert.ok(first);
  assert.deepEqual(b.edit(first.target, { kind: "replace", ref: image(63), name: "" }), written);
  sync(a, b);
  const fresh = open(a.script, 11);
  t.after(fresh.close);
  assert.deepEqual(fresh.items("A"), a.items("A"));
  assert.equal(fresh.items("A").length, 62);
  assert.equal(inventory(fresh).length, 62);
});

for (const ids of [[4, 9], [9, 4]] as const) for (const reverse of [false, true]) {
  test("adjacent joins retain all 21 links through Undo and Redo " + ids + "/" + reverse, t => {
    const initial = seed(...[0, 7, 14].map(start => ({
      ...picture(1), imageLinks: Array.from({ length: 7 }, (_, i) => link(start + i))
    })));
    const a = open(initial, ids[0]), b = open(initial, ids[1]);
    t.after(() => initial.doc.destroy());
    t.after(a.close);
    t.after(b.close);
    a.join();
    b.join("C", "B");
    const [first, second] = reverse ? [b, a] : [a, b];
    sync(first, second);
    const check = () => {
      const shown = a.items("A")[0]?.links ?? [];
      assert.equal(shown.length, 21);
      assert.equal(new Set(shown.map(l => l.href)).size, 21);
      assert.equal(inventory(a).length, 24);
      for (const [, item] of inventory(a)) assert.equal(item.owner, item.birth === "C" ? "B" : "A");
    };
    check();
    for (const copy of [first, second]) {
      assert.equal(copy.undo.undo().kind, "written");
      sync(first, second);
      assert.equal(inventory(a).length, 24);
      assert.equal(copy.undo.redo().kind, "written");
      sync(first, second);
      check();
    }
  });
}

test("a late addition belongs to the lower beat even while it is displayed on the head", t => {
  const initial = seed(picture(1), picture(2));
  const a = open(initial, 4), b = open(initial, 9);
  t.after(() => initial.doc.destroy());
  t.after(a.close);
  t.after(b.close);
  a.join();
  assert.equal(b.edit(b.view("B").append, { kind: "add", pictures: [{ ref: image(3), name: "" }] }).kind, "written");
  sync(a, b);
  assert.equal(a.items("A").length, 3);
  a.split();
  sync(a, b);
  assert.deepEqual(a.items("A"), [picture(1), picture(2)]);
  assert.deepEqual(b.items("B"), [picture(3)]);
});

test("an unlinked thumbnail and its other link travel together on Join and stay on Split", t => {
  const initial = seed(picture(1), { ...picture(2), imageLinks: [poster, link(3)] });
  const a = open(initial, 4);
  t.after(() => initial.doc.destroy());
  t.after(a.close);
  const target = a.view("B").tiles[0]?.links[0];
  assert.ok(target);
  assert.deepEqual(a.edit(target, { kind: "unlink" }), written);
  a.join();
  a.split();
  assert.deepEqual(a.items("A"), [picture(1), { ...picture(2), links: [link(3)] }]);
  assert.deepEqual(a.items("B"), []);
});

test("three equal posters keep all thumbnail sources behind their folded tiles", t => {
  const initial = seed({ ...picture(1), imageLinks: [poster], moreImages: [picture(2)] },
    { ...picture(2), imageLinks: [poster] }, { imageLinks: [poster] });
  const a = open(initial, 4), b = open(initial, 9);
  t.after(() => initial.doc.destroy());
  t.after(a.close);
  t.after(b.close);
  const empty = a.view("C").tiles[0];
  assert.ok(empty);
  assert.deepEqual(a.edit(empty.target, { kind: "thumbnail", ref: image(2) }), written);
  a.join();
  a.join("C", "B");
  a.split("C");
  a.split();
  sync(a, b);
  assert.deepEqual(a.items("A"), [{ ...picture(1), links: [poster] }, picture(2)]);
  assert.equal(inventory(a).length, 7);
  assert.equal(new Set(inventory(a).map(([, item]) => item.rank)).size, 7);
  for (const [id, item] of inventory(a)) {
    assert.equal(item.owner, "A");
    if (id.startsWith("p") && item.birth !== "A") assert.equal(item.record.get("g:p:" + id), null);
  }
  const extra = b.view("A").tiles[1];
  assert.ok(extra);
  assert.deepEqual(b.edit(extra.target, { kind: "replace", ref: image(3), name: "" }), written);
  sync(a, b);
  assert.deepEqual(a.items("A"), [{ ...picture(1), links: [poster] }, picture(3)]);
  for (const id of ["A", "B", "C"]) {
    assert.equal([...a.script.roots.beats.get(id)?.keys() ?? []].filter(key => key.startsWith("g:v:")).length, 1);
  }
});

function unlinkPoster(copy: Copy, beat: string) {
  const tile = copy.view(beat).tiles[0];
  const token = tile?.links[tile.item.links?.findIndex(l => l.poster) ?? -1];
  assert.ok(token);
  assert.deepEqual(copy.edit(token, { kind: "unlink" }), written);
}

function checkBirthRecords(copy: Copy) {
  const items = nativeGalleryInventory(copy.script);
  for (const [beat, record] of copy.script.roots.beats) {
    for (const key of record.keys()) {
      const id = key.startsWith("g:t:") ? (JSON.parse(String(record.get(key))) as [string, unknown])[0]
        : /^g:[aropvd]:([^:]+)/.exec(key)?.[1];
      if (id) assert.equal(items.get(id)?.birth, beat, key);
    }
  }
}

const crossActions = ["add", "video", "thumbnail", "replace", "annotate", "clear", "move", "remove", "unlink", "unlink-poster"] as const;

for (const ids of [[4, 9], [9, 4]] as const) for (const reverse of [false, true]) {
  test("hidden video and ordinary link have different birth records " + ids + "/" + reverse, t => {
    const initial = seed(picture(1), {}, { imageLinks: [link(3)] });
    const a = open(initial, ids[0]), b = open(initial, ids[1]);
    t.after(() => initial.doc.destroy());
    t.after(a.close);
    t.after(b.close);
    a.join("C", "B");
    a.split("C");
    assert.deepEqual(a.edit(a.view("B").append, { kind: "video", link: poster, thumbnail: null }), written);
    unlinkPoster(a, "B");
    a.join();
    a.split();
    if (reverse) sync(b, a); else sync(a, b);
    for (const copy of [a, b]) {
      assert.deepEqual(copy.items("A"), [{ ...picture(1), links: [link(3)] }]);
      assert.deepEqual(copy.items("B"), []);
      assert.deepEqual(copy.items("C"), []);
      const items = nativeGalleryInventory(copy.script);
      const child = [...items.values()].find(item => item.birth === "C");
      assert.ok(child?.parent);
      const hidden = [...items].find(([id]) => id.startsWith("v"));
      assert.ok(hidden);
      const [anchorId, anchor] = hidden;
      assert.equal(anchor?.birth, "B");
      assert.equal(anchor?.owner, "A");
      assert.equal(child.owner, "A");
      assert.ok(anchor.record.has("g:o:" + anchorId));
      assert.equal(items.get(child.parent)?.birth, "A");
      checkBirthRecords(copy);
    }
  });

  test("commands after repeated transfers across birth records " + ids + "/" + reverse, () => {
    for (const kind of crossActions) {
      const initial = seed(picture(1), {}, {}, { imageLinks: [link(3)] });
      const a = open(initial, ids[0]), b = open(initial, ids[1]);
      const converge = () => {
        if (reverse) sync(b, a); else sync(a, b);
        checkBirthRecords(a);
        checkBirthRecords(b);
      };
      try {
        a.join("D", "C");
        a.split("D");
        assert.deepEqual(a.edit(a.view("C").append, { kind: "video", link: poster, thumbnail: null }), written);
        assert.equal(a.edit(a.view("C").append, { kind: "add", pictures: [{ ref: image(8), name: "" }] }).kind, "written");
        const spare = a.view("C").tiles[1];
        assert.ok(spare);
        assert.deepEqual(a.edit(spare.target, { kind: "remove" }), written);
        unlinkPoster(a, "C");
        a.join("C", "B");
        a.split("C");
        converge();
        assert.deepEqual(b.items("B"), [{ links: [link(3)] }], kind);
        const video = kind === "thumbnail" || kind === "unlink-poster";
        if (video) assert.deepEqual(b.edit(b.view("B").append, {
          kind: "video", link: poster, thumbnail: kind === "thumbnail" ? null : image(2)
        }), written);
        else assert.equal(b.edit(b.view("B").append, { kind: "add", pictures: [{ ref: image(2), name: "" }] }).kind, "written");
        assert.equal(b.edit(b.view("B").append, { kind: "add", pictures: [{ ref: image(4), name: "" }] }).kind, "written");
        const annotate = { kind: "annotate", flat: image(5), marks: [
          { kind: "text", color: "#111111", size: 0.1, x: 0.2, y: 0.3, text: "Here" }
        ] } as const;
        const { append, tiles } = b.view("B"), [first, second] = tiles;
        assert.ok(first && second && first.links[0]);
        switch (kind) {
          case "add": assert.deepEqual(b.edit(append, { kind, pictures: [{ ref: image(6), name: "" }] }), { ...written, indices: [2] }); break;
          case "video": assert.deepEqual(b.edit(append, { kind, link: poster, thumbnail: image(6) }), written); break;
          case "thumbnail": assert.deepEqual(b.edit(first.target, { kind, ref: image(6) }), written); break;
          case "replace": assert.deepEqual(b.edit(first.target, { kind, ref: image(6), name: "six" }), written); break;
          case "annotate": assert.deepEqual(b.edit(first.target, annotate), written); break;
          case "clear": {
            assert.deepEqual(b.edit(first.target, annotate), written);
            const next = b.view("B").tiles[0];
            assert.ok(next);
            assert.deepEqual(b.edit(next.target, { kind }), written);
            break;
          }
          case "move": assert.deepEqual(b.edit(first.target, { kind, to: second.target }), written); break;
          case "remove": assert.deepEqual(b.edit(first.target, { kind }), written); break;
          case "unlink": assert.deepEqual(b.edit(first.links[0], { kind }), written); break;
          case "unlink-poster": unlinkPoster(b, "B"); break;
        }
        converge();
        const before = a.items("B"), keys = a.script.roots.beats.toJSON();
        a.join();
        a.split();
        converge();
        assert.deepEqual(b.items("A"), [picture(1), ...before], kind);
        for (const id of ["B", "C", "D"]) assert.deepEqual(b.items(id), [], kind);
        assert.equal(a.undo.undo().kind, "written");
        converge();
        assert.deepEqual(b.items("A"), [picture(1), ...before], kind);
        assert.equal(a.undo.undo().kind, "written");
        converge();
        assert.deepEqual(b.script.roots.beats.toJSON(), keys, kind);
        assert.deepEqual(b.items("B"), before, kind);
      } finally { a.close(); b.close(); initial.doc.destroy(); }
    }
  });
}

test("a link folded onto the cover stays on that picture when it moves", t => {
  const initial = seed({ ...picture(1), moreImages: [picture(2)] }, {}, { imageLinks: [link(3)] });
  const a = open(initial, 4), b = open(initial, 9);
  t.after(() => initial.doc.destroy());
  t.after(a.close);
  t.after(b.close);
  a.join("C", "B");
  a.split("C");
  assert.deepEqual(a.edit(a.view("B").append, { kind: "video", link: poster, thumbnail: null }), written);
  unlinkPoster(a, "B");
  a.join();
  a.split();
  sync(a, b);
  const [cover, next] = b.view("A").tiles;
  assert.ok(cover && next);
  assert.deepEqual(b.edit(cover.target, { kind: "move", to: next.target }), written);
  sync(a, b);
  assert.deepEqual(a.items("A"), [picture(2), { ...picture(1), links: [link(3)] }]);
  checkBirthRecords(a);
});

test("inventory resolves a thumbnail slot through its video ID across records", t => {
  const initial = seed({}, { imageLinks: [poster] });
  t.after(() => initial.doc.destroy());
  const storage = initial.roots.beats.get("A"), video = [...nativeGalleryInventory(initial).keys()][0];
  assert.ok(storage && video);
  const id = "p7-1-0";
  storage.set("g:t:" + video, JSON.stringify([id, [image(2), ""]]));
  const a = open(initial, 4), b = open(initial, 9);
  t.after(a.close);
  t.after(b.close);
  const thumbnail = nativeGalleryInventory(a.script).get(id);
  assert.equal(thumbnail?.birth, "A");
  assert.equal(thumbnail?.owner, "B");
  assert.deepEqual(a.items("B"), [{ ...picture(2), links: [poster] }]);
  const first = a.view("B").tiles[0];
  assert.ok(first);
  assert.deepEqual(a.edit(first.target, { kind: "replace", ref: image(3), name: "" }), written);
  a.join();
  a.split();
  sync(a, b);
  assert.deepEqual(b.items("A"), [{ ...picture(3), links: [poster] }]);
  assert.ok(b.script.roots.beats.get("A")?.has("g:v:" + id));
  assert.equal(b.script.roots.beats.get("B")?.has("g:v:" + id), false);
  checkBirthRecords(b);
});

test("a reparented ordinary link follows existing links before and after a move", t => {
  const initial = seed({ ...picture(1), imageLinks: [link(2)], moreImages: [picture(3)] }, { imageLinks: [link(1)] });
  const a = open(initial, 4);
  t.after(() => initial.doc.destroy());
  t.after(a.close);
  a.join();
  a.split();
  const linked = { ...picture(1), links: [link(2), link(1)] };
  assert.deepEqual(a.items("A"), [linked, picture(3)]);
  const [cover, next] = a.view("A").tiles;
  assert.ok(cover && next);
  assert.deepEqual(a.edit(cover.target, { kind: "move", to: next.target }), written);
  assert.deepEqual(a.items("A"), [picture(3), linked]);
});

function* permutations<T>(values: T[]): Generator<T[]> {
  if (!values.length) yield [];
  for (const [i, value] of values.entries()) {
    for (const rest of permutations(values.filter((_, j) => i !== j))) yield [value, ...rest];
  }
}

function shuffledInventories(script: NativeScript) {
  const expected = ownershipSnapshot(script);
  for (const entries of permutations([...script.roots.beats])) for (const reverse of [true, false]) {
    const doc = new Y.Doc(), beats = doc.getMap<Y.Map<unknown>>("beats");
    try {
      for (const [id, record] of entries) {
        const keys = [...record];
        beats.set(id, new Y.Map(reverse ? keys.reverse() : keys));
      }
      assert.deepEqual(ownershipSnapshot({ ...script, roots: { ...script.roots, beats } }), expected);
    } finally { doc.destroy(); }
  }
}

function replayOrders(base: NativeScript, packets: Uint8Array[], expected: ReturnType<typeof ownershipSnapshot>) {
  let count = 0;
  for (const order of permutations(packets)) {
    const copy = joinedScript(base, 25);
    try {
      for (const update of order) Y.applyUpdate(copy.doc, update);
      assert.deepEqual(ownershipSnapshot(copy), expected);
      count++;
    } finally { copy.close(); copy.doc.destroy(); }
  }
  return count;
}

function capturePackets(...copies: Copy[]) {
  const packets: Uint8Array[] = [];
  for (const copy of copies) copy.script.doc.on("update", (update, origin) => {
    if (origin === copy.script.origin) packets.push(update);
  });
  return packets;
}

for (const ids of [[4, 9], [9, 4]] as const) {
  test("a removed destination cannot take a loose link it never saw " + ids, () => {
    for (const video of [false, true]) for (const history of [0, 1, 2]) {
      const loose = { imageLinks: [link(3)] };
      const initial = seed(video ? { imageLinks: [poster] } : picture(1), history ? {} : loose, {}, history ? loose : {});
      const setup = open(initial, 30);
      if (history) {
        setup.join("D", "C");
        setup.split("D");
        if (history === 2) {
          assert.deepEqual(setup.edit(setup.view("C").append, { kind: "video", link: poster, thumbnail: null }), written);
          unlinkPoster(setup, "C");
        }
        setup.join("C", "B");
        setup.split("C");
      }
      const a = open(setup.script, ids[0]), b = open(setup.script, ids[1]);
      try {
        const packets = capturePackets(a, b);
        a.join();
        remove(b.script, "A");
        sync(a, b);
        assert.deepEqual(a.items("B"), [{ links: [link(3)] }]);
        shuffledInventories(a.script);
        assert.equal(replayOrders(setup.script, packets, ownershipSnapshot(a.script)), 2);
        assert.equal(a.undo.undo().kind, "written");
        sync(a, b);
        assert.deepEqual(b.items("B"), [{ links: [link(3)] }]);
      } finally { a.close(); b.close(); setup.close(); initial.doc.destroy(); }
    }
  });

  test("a late thumbnail carries its link after Split and concurrent birth beat removal " + ids, { timeout: 90000 }, () => {
    const initial = seed({}, { imageLinks: [poster] }, { imageLinks: [link(3)] });
    const setup = open(initial, 30);
    setup.join();
    setup.split();
    const a = open(setup.script, ids[0]), b = open(setup.script, ids[1]);
    try {
      const packets = capturePackets(a, b);
      remove(b.script, "B");
      const video = a.view("A").tiles[0];
      assert.ok(video);
      assert.deepEqual(a.edit(video.target, { kind: "thumbnail", ref: image(2) }), written);
      unlinkPoster(a, "A");
      a.join("C", "B");
      a.split("C");
      a.join();
      a.split();
      const expected = [{ ...picture(2), links: [link(3)] }];
      assert.deepEqual(a.items("A"), expected);
      assert.deepEqual(a.items("B"), []);
      shuffledInventories(a.script);
      sync(a, b);
      assert.deepEqual(b.items("A"), expected);
      shuffledInventories(b.script);
      assert.equal(packets.length, 7);
      assert.equal(replayOrders(setup.script, packets, ownershipSnapshot(a.script)), 5040);
    } finally { a.close(); b.close(); setup.close(); initial.doc.destroy(); }
  });
}

const phases = ["add", "fill", "unlink", "move", "remove", "join", "split"] as const;
type Phase = typeof phases[number];

function applyPhase(copy: Copy, phase: Phase) {
  const { append, tiles } = copy.view("A"), [first, second] = tiles;
  assert.ok(first && second);
  switch (phase) {
    case "add":
      assert.equal(copy.edit(append, { kind: "add", pictures: [{ ref: image(8), name: "" }] }).kind, "written");
      break;
    case "fill": assert.deepEqual(copy.edit(second.target, { kind: "thumbnail", ref: image(2) }), written); break;
    case "unlink":
      assert.ok(second.links[0]);
      assert.deepEqual(copy.edit(second.links[0], { kind: "unlink" }), written);
      break;
    case "move": assert.deepEqual(copy.edit(second.target, { kind: "move", to: first.target }), written); break;
    case "remove": {
      const spare = tiles[2];
      assert.ok(spare);
      assert.deepEqual(copy.edit(spare.target, { kind: "remove" }), written);
      break;
    }
    case "join": copy.join(); break;
    case "split": copy.split(); break;
  }
}

for (const ids of [[4, 9], [9, 4]] as const) {
  test("generated ownership across shuffled records and removal racing each edit " + ids, () => {
    const initial = seed(picture(1), { imageLinks: [poster] }, { imageLinks: [link(3)] });
    const setup = open(initial, 30);
    try {
      setup.join();
      setup.split();
      setup.join("C", "B");
      setup.split("C");
      for (const phase of phases) {
        for (const beat of ["A", "B", "C"]) {
          const a = open(setup.script, ids[0]), b = open(setup.script, ids[1]);
          try {
            const packets = capturePackets(a, b);
            applyPhase(a, phase);
            remove(b.script, beat);
            sync(a, b);
            const expected = ownershipSnapshot(a.script);
            assert.deepEqual(ownershipSnapshot(b.script), expected);
            shuffledInventories(a.script);
            assert.equal(replayOrders(setup.script, packets, expected), 2);
          } finally { a.close(); b.close(); }
        }
        applyPhase(setup, phase);
        shuffledInventories(setup.script);
      }
    } finally { setup.close(); initial.doc.destroy(); }
  });
}

const privatePath = "/private-take-93/notes.pdf";
const file = { name: "notes.pdf", size: 24 };
const path = { kind: "path", path: privatePath } as const;
const bundled = { kind: "bundled", name: "private-bundle-93.pdf" } as const;
const clip = { name: "shot.mov", size: 42 };
const drop = [
  { kind: "file", ...file, path: privatePath },
  { kind: "image", ref: image(4) },
  { kind: "videoFile", ...clip, path: "/private-take-93/shot.mov", duration: 8, poster: image(5) },
  { kind: "video", href: "https://example.org/watch" }
] as const;

function privateBytes(...updates: Uint8Array[]) {
  for (const update of updates) for (const secret of ["private-take-93", bundled.name, "location"]) {
    assert.equal(Buffer.from(update).includes(secret), false, secret);
  }
}

test("a file follows its captured link locally and shares just one file seed", t => {
  const initial = seed(picture(1), {});
  const a = open(initial, 4), b = open(initial, 9);
  t.after(() => initial.doc.destroy());
  t.after(a.close);
  t.after(b.close);
  const packets = capturePackets(a);
  const row = { ...picture(1) };
  assert.equal(addGalleryFile(row, { ...file, location: path }), 0);
  assert.deepEqual(a.edit(a.view("A").append, { kind: "file", link: { ...file, location: path } }), written);
  assert.deepEqual(localRow(a), row);
  assert.deepEqual(inventory(a).map(([id]) => id[0]).sort(), ["f", "p"]);
  const target = a.view("A").tiles[0]?.links[0];
  assert.ok(target);
  assert.equal(bundleVideoLinks([row], { ...file, location: path }, bundled.name), true);
  assert.deepEqual(a.edit(target, { kind: "location", location: bundled }), { kind: "unchanged", local: true });
  assert.deepEqual(localRow(a), row);
  assert.equal(a.edit(target, { kind: "location", location: path }).kind, "refused");
  assert.equal(a.undo.undoStack.length, 1);
  assert.equal(packets.length, 1);
  privateBytes(...packets, Y.encodeStateAsUpdate(a.script.doc));
  deliver(a, b);
  assert.deepEqual(b.items("A"), [{ ...picture(1), links: [file] }]);
  a.undo.undo();
  assert.deepEqual(a.items("A"), [picture(1)]);
  a.undo.redo();
  assert.deepEqual(localRow(a), row);
});

function localRow(copy: Copy) {
  return projectSharedGalleryFields({ imageRef: null }, copy.items("A").map(item => ({ ...item })));
}

test("mixed drops match paste counts, paths, duplicates and both limits", () => {
  for (const start of [{}, { ...picture(1), imageLinks: [{ name: "first.pdf" }] },
    { ...picture(1), moreImages: Array.from({ length: 59 }, (_, i) => picture(10 + i)) },
    { ...picture(1), imageLinks: Array.from({ length: 20 }, (_, i) => link(i)) }]) {
    const initial = seed(start), a = open(initial, 4);
    try {
      const packets = capturePackets(a);
      for (const attachments of [drop, [...drop].reverse(), [drop[1], drop[0], drop[2], drop[3]]]) {
        const row = structuredClone(localRow(a));
        const report = attachToGallery(row, attachments);
        const result = a.edit(a.view("A").append, { kind: "batch", attachments });
        assert.deepEqual(result.report, report);
        assert.deepEqual(localRow(a), row);
      }
      assert.equal(a.undo.undoStack.length, "imageLinks" in start && Array.isArray(start.imageLinks) && start.imageLinks.length === 20 ? 0 : 1);
      privateBytes(...packets, Y.encodeStateAsUpdate(a.script.doc));
    } finally { a.close(); initial.doc.destroy(); }
  }
});

test("a repeated media drop updates only the transferred videos and their pictures", () => {
  for (const filled of [false, true, "annotated"]) {
    const marks = [{ kind: "text", color: "#111111", size: 0.1, x: 0.2, y: 0.3, text: "Here" }];
    const video = { ...(filled && picture(2)), imageLinks: [{ ...clip, poster: true }],
      ...(filled === "annotated" && { imageAnnotation: { imageRef: image(3), marks } }) };
    const initial = seed(video, video);
    const a = open(initial, 4), b = open(initial, 9);
    try {
      a.join();
      a.split();
      const row = structuredClone(localRow(a));
      const report = attachToGallery(row, [drop[2]]);
      const keys: string[] = [];
      for (const [beat, record] of a.script.roots.beats) record.observe(event => {
        for (const key of event.keysChanged) keys.push(beat + ":" + key.replace(/:x[0-9a-z]+-[0-9a-z]+$/, ":revision"));
      });
      const expected = inventory(a).flatMap(([id, item]) => {
        const prefix = item.birth + ":g:";
        if (id.startsWith("p")) return [prefix + "v:" + id, ...(filled === "annotated" ? [prefix + "a:" + id + ":revision"] : [])];
        return [prefix + "u:" + id, ...(filled ? [] : [prefix + "t:" + id])];
      });
      const packets = capturePackets(a);
      assert.deepEqual(a.edit(a.view("A").append, { kind: "batch", attachments: [drop[2]] }), { ...written, report });
      assert.deepEqual(keys.sort(), expected.sort());
      assert.deepEqual(localRow(a), row);
      converge(a, b);
      assert.equal(b.items("A")[0]?.links?.[0]?.location, undefined);
      assert.equal(b.items("A")[0]?.links?.[0]?.duration, 8);
      assert.equal(a.undo.undo().kind, "written");
      converge(a, b);
      assert.equal(b.items("A")[0]?.links?.[0]?.duration, undefined);
      assert.equal(a.undo.redo().kind, "written");
      converge(a, b);
      assert.deepEqual(localRow(a), row);
      privateBytes(...packets, Y.encodeStateAsUpdate(a.script.doc));
    } finally { a.close(); b.close(); initial.doc.destroy(); }
  }
});

test("local locations stay with both contributors when Undo Join separates a folded file", t => {
  const initial = seed({ imageLinks: [file] }, { ...picture(2), imageLinks: [file] });
  const a = open(initial, 4);
  t.after(a.close);
  t.after(() => initial.doc.destroy());
  a.join();
  a.split();
  const target = a.view("A").tiles[0]?.links[0];
  assert.ok(target);
  assert.deepEqual(a.edit(target, { kind: "location", location: path }), { kind: "unchanged", local: true });
  assert.equal(a.undo.undo().kind, "written");
  assert.equal(a.undo.undo().kind, "written");
  for (const id of ["A", "B"]) assert.deepEqual(a.items(id)[0]?.links?.[0]?.location, path);
  privateBytes(Y.encodeStateAsUpdate(a.script.doc));
});

test("shared display names keep only the last segment in every update, peer state and Undo", () => {
  for (const prefix of ["C:\\private-take-93\\", "/private-take-93/", "../private-take-93/", "\\\\server\\private-take-93\\",
    "file:///private-take-93/", "file:private-take-93%2F", "写真/private-take-93/", "C:", "file:"]) {
    const name = "相片 空間.png";
    const initial = seed({}), a = open(initial, 4), b = open(initial, 9);
    try {
      const packets: Uint8Array[] = [];
      a.script.doc.on("update", update => packets.push(update));
      const append = () => a.view("A").append;
      assert.equal(a.edit(append(), { kind: "add", pictures: [{ ref: image(1), name: prefix + name }] }).kind, "written");
      assert.equal(a.items("A")[0]?.name, name);
      const tile = a.view("A").tiles[0];
      assert.ok(tile);
      assert.equal(a.edit(tile.target, { kind: "replace", ref: image(2), name: prefix + "new.png" }).kind, "written");
      assert.equal(a.edit(append(), { kind: "file", link: { name: prefix + file.name } }).kind, "written");
      assert.equal(a.edit(append(), { kind: "video", link: { name: prefix + clip.name }, thumbnail: null }).kind, "written");
      assert.equal(a.edit(append(), { kind: "batch", attachments: [
        { kind: "image", ref: image(3), name: prefix + name },
        { kind: "file", name: prefix + "other.pdf", size: 1 },
        { kind: "videoFile", name: prefix + "other.mov", size: 2 }
      ] }).kind, "written");
      deliver(a, b);
      assert.deepEqual(b.items("A").map(item => item.name), ["new.png", undefined, name, undefined]);
      assert.deepEqual(b.items("A").flatMap(item => item.links?.map(link => link.name) ?? []),
        [file.name, "other.pdf", clip.name, "other.mov"]);
      const states = [Y.encodeStateAsUpdate(a.script.doc), Y.encodeStateAsUpdate(b.script.doc)];
      for (let i = 0; i < 5; i++) assert.equal(a.undo.undo().kind, "written");
      for (const bytes of [...states, ...packets, Y.encodeStateAsUpdate(a.script.doc)]) {
        privateBytes(bytes);
        assert.equal(Buffer.from(bytes).includes(JSON.stringify(prefix).slice(1, -1)), false);
      }
    } finally { a.close(); b.close(); initial.doc.destroy(); }
  }
});

test("the item encoder removes directories before truncating head and lower display names", () => {
  const prefix = "/private-take-93/" + "x".repeat(210) + "/";
  const initial = seed({ ...picture(1), imageName: prefix + "a.png", imageLinks: [{ name: prefix + file.name }],
    moreImages: [{ ...picture(2), name: prefix + "b.png", links: [{ name: prefix + clip.name, poster: true }] }] });
  const a = open(initial, 4);
  try {
    privateBytes(Y.encodeStateAsUpdate(initial.doc));
    assert.deepEqual(a.items("A"), [{ ...picture(1), name: "a.png", links: [{ name: file.name }] },
      { ...picture(2), name: "b.png", links: [{ name: clip.name, poster: true }] }]);
  } finally { a.close(); initial.doc.destroy(); }
});

test("a file whose extension is cut off keeps its standalone name and every fitting batch item", () => {
  const long = { kind: "file", name: "x".repeat(199) + ".pdf", size: 5 } as const;
  for (const start of [{}, picture(1), { imageLinks: [poster] }]) {
    for (const batch of [null, [drop[1], long, drop[3]], [long, drop[3]], [drop[3], long]]) {
      const initial = seed(start), a = open(initial, 4), b = open(initial, 9);
      try {
        const row = structuredClone(localRow(a));
        const { append } = a.view("A");
        if (batch) {
          const report = attachToGallery(row, batch);
          assert.deepEqual(a.edit(append, { kind: "batch", attachments: batch }), { ...written, report });
        } else {
          assert.equal(addGalleryFile(row, long), 0);
          assert.deepEqual(a.edit(append, { kind: "file", link: long }), written);
        }
        sync(a, b);
        assert.deepEqual(localRow(b), row);
        assert.ok(b.items("A")[0]?.links?.some(link => link.name === "x".repeat(199) + "."));
        assert.equal(a.undo.undoStack.length, 1);
        assert.equal(a.undo.undo().kind, "written");
        assert.equal(a.undo.redo().kind, "written");
        assert.deepEqual(localRow(a), row);
      } finally { a.close(); b.close(); initial.doc.destroy(); }
    }
  }
});

test("stale media targets cannot write local or shared data", t => {
  const initial = seed({ imageLinks: [file] }, {});
  const a = open(initial, 4), b = open(initial, 9);
  t.after(() => initial.doc.destroy());
  t.after(a.close);
  t.after(b.close);
  const stale = a.view("A");
  b.join();
  b.undo.undo();
  assert.equal(b.edit(b.view("A").append, { kind: "batch", attachments: [drop[1]] }).kind, "written");
  deliver(b, a);
  const packets = capturePackets(a);
  const target = stale.tiles[0]?.links[0];
  assert.ok(target);
  assert.equal(a.edit(target, { kind: "location", location: path }).kind, "refused");
  assert.equal(a.edit(stale.append, { kind: "batch", attachments: drop }).kind, "refused");
  assert.equal(a.edit(stale.append, { kind: "file", link: file }).kind, "refused");
  assert.equal(a.edit(a.view("A").append, { kind: "file", link: { name: privatePath + "/" } }).kind, "refused");
  assert.deepEqual(a.items("A"), b.items("A"));
  assert.equal(a.undo.undoStack.length, 0);
  assert.deepEqual(packets, []);
});

test("Undo beat removal and competing Joins cannot strand a hidden thumbnail in an unreadable row", () => {
  const video = { name: "clip.mov", size: 41, poster: true };
  const initial = seed({ ...picture(1), imageLinks: [link(11), file], moreImages: [picture(2)] },
    { imageLinks: [video, link(12), { name: "other.pdf" }] }, { ...picture(4), imageLinks: [video, link(13), file] },
    { imageLinks: [link(14)] }, picture(5));
  try {
    for (const [left, right] of [[4, 9], [9, 4]] as const) {
      const a = open(initial, left), b = open(initial, right);
      try {
        remove(a.script, "B");
        const tile = b.view("C").tiles[0];
        assert.ok(tile);
        assert.deepEqual(b.edit(tile.target, { kind: "remove" }), written);
        a.undo.stopCapturing();
        remove(a.script, "A");
        b.join("C", "B");
        assert.equal(a.undo.undo().kind, "written");
        a.join("C", "A");
        sync(a, b);
        assert.deepEqual(ownershipSnapshot(a.script), ownershipSnapshot(b.script));
        assert.deepEqual(a.items("A").map(item => item.imageRef), [image(1), image(2)]);
        shuffledInventories(a.script);
      } finally { a.close(); b.close(); }
    }
  } finally { initial.doc.destroy(); }
});

for (const [left, right] of [[4, 9], [9, 4]] as const) {
  test("Undo Join restores a thumbnail alongside the peer's fill " + left, () => {
    const initial = seed({ ...picture(1), imageLinks: [poster] }, { ...picture(2), imageLinks: [poster] },
      { ...picture(7), imageLinks: [poster] });
    const a = open(initial, left), b = open(initial, right);
    try {
      a.join();
      remove(b.script, "A");
      deliver(a, b);
      const bare = b.view("B").tiles.find(tile => tile.item.links?.some(link => link.poster));
      assert.ok(bare && !bare.item.imageRef);
      assert.deepEqual(b.edit(bare.target, { kind: "thumbnail", ref: image(3) }), written);
      assert.equal(a.undo.undo().kind, "written");
      sync(a, b);
      for (const copy of [a, b]) {
        assert.equal(copy.view("B").diagnostic, undefined);
        assert.deepEqual(copy.items("B"), [picture(3), { ...picture(2), links: [poster] }]);
        shuffledInventories(copy.script);
      }
      const video = a.view("B").tiles[1], extra = b.view("B").tiles[0];
      assert.ok(video && extra);
      const check = open(a.script, 23);
      try {
        const target = check.view("B").tiles[1]?.links[0];
        assert.ok(target);
        assert.deepEqual(check.edit(target, { kind: "unlink" }), written);
        assert.deepEqual(check.items("B"), [picture(3), picture(2)]);
        assert.equal(check.undo.undo().kind, "written");
        assert.deepEqual(check.items("B"), a.items("B"));
        const again = check.view("B").tiles[1];
        assert.ok(again);
        assert.deepEqual(check.edit(again.target, { kind: "remove" }), written);
        assert.deepEqual(check.items("B"), [picture(3)]);
        assert.equal(check.undo.undo().kind, "written");
        const plain = check.view("B").tiles[0];
        const marks = [{ kind: "text", color: "#111111", size: 0.1, x: 0.2, y: 0.3, text: "Here" }];
        assert.ok(plain);
        assert.deepEqual(check.edit(plain.target, { kind: "annotate", flat: image(8), marks }), written);
        const marked = check.view("B").tiles[0];
        assert.ok(marked);
        assert.deepEqual(check.edit(marked.target, { kind: "clear" }), written);
        assert.deepEqual(check.items("B"), a.items("B"));
        assert.equal(check.undo.undo().kind, "written");
        assert.equal(check.undo.undo().kind, "written");
        check.join("C", "B");
        check.split("C");
        assert.deepEqual(check.items("B"), [picture(3), { ...picture(2), links: [poster] }, picture(7)]);
        assert.deepEqual(check.items("C"), []);
      } finally { check.close(); }
      assert.deepEqual(a.edit(video.target, { kind: "replace", ref: image(4), name: "" }), written);
      assert.deepEqual(b.edit(extra.target, { kind: "replace", ref: image(5), name: "" }), written);
      sync(a, b);
      assert.deepEqual(a.items("B"), [picture(5), { ...picture(4), links: [poster] }]);
      assert.equal(a.undo.undo().kind, "written");
      assert.equal(b.undo.undo().kind, "written");
      sync(a, b);
      assert.deepEqual(a.items("B"), [picture(3), { ...picture(2), links: [poster] }]);
      assert.equal(a.edit(a.view("B").append, { kind: "add", pictures: [{ ref: image(6), name: "" }] }).kind, "written");
      const [, middle, last] = a.view("B").tiles;
      assert.ok(middle && last);
      assert.deepEqual(a.edit(last.target, { kind: "move", to: middle.target }), written);
      sync(a, b);
      const movedVideo = b.view("B").tiles[2];
      assert.ok(movedVideo?.item.links?.[0]?.poster);
      assert.deepEqual(b.edit(movedVideo.target, { kind: "remove" }), written);
      sync(a, b);
      assert.deepEqual(a.items("B"), [picture(3), picture(6)]);
    } finally { a.close(); b.close(); initial.doc.destroy(); }
  });
}

test("unlink keeps the folded video's rank and ordinary links when only the later copy has a picture", () => {
  const initial = seed({}), a = open(initial, 4), b = open(initial, 9);
  try {
    const first = nativeGalleryEncoder(a.script.doc), second = nativeGalleryEncoder(b.script.doc);
    const head = a.script.roots.beats.get("A"), peer = b.script.roots.beats.get("A");
    assert.ok(head && peer);
    for (const [key, value] of first({ imageLinks: [poster, link(1)] }, null)) head.set(key, value);
    for (const [key, value] of second({ ...picture(1), moreImages: [{ ...picture(2), links: [poster] }] }, null)) peer.set(key, value);
    sync(a, b);
    assert.deepEqual(a.items("A"), [{ ...picture(2), links: [poster, link(1)] }, picture(1)]);
    const target = a.view("A").tiles[0]?.links[0];
    assert.ok(target);
    assert.deepEqual(a.edit(target, { kind: "unlink" }), written);
    sync(a, b);
    assert.deepEqual(a.items("A"), [{ ...picture(2), links: [link(1)] }, picture(1)]);
  } finally { a.close(); b.close(); initial.doc.destroy(); }
});

test("refilling a video keeps the detached fill and its rank through Undo", () => {
  const initial = seed({ imageLinks: [poster] });
  const a = open(initial, 4);
  try {
    const bare = a.view("A").tiles[0];
    assert.ok(bare);
    assert.deepEqual(a.edit(bare.target, { kind: "thumbnail", ref: image(1) }), written);
    const pictureSource = inventory(a).find(([id]) => id.startsWith("p"));
    assert.ok(pictureSource);
    const [id, source] = pictureSource;
    source.record.set("g:p:" + id, null);
    const before = a.items("A");
    assert.deepEqual(before, [picture(1), { links: [poster] }]);
    const video = a.view("A").tiles[1];
    assert.ok(video);
    assert.deepEqual(a.edit(video.target, { kind: "thumbnail", ref: image(2) }), written);
    assert.deepEqual(a.items("A"), [picture(1), { ...picture(2), links: [poster] }]);
    assert.ok(nativeGalleryInventory(a.script).has(id));
    assert.equal(a.undo.undo().kind, "written");
    assert.deepEqual(a.items("A"), before);
  } finally { a.close(); initial.doc.destroy(); }
});

test("replace fills a file-only cover with a picture of its own", () => {
  const initial = seed({ imageLinks: [file] }), a = open(initial, 4);
  try {
    const tile = a.view("A").tiles[0];
    assert.ok(tile);
    assert.deepEqual(a.edit(tile.target, { kind: "replace", ref: image(1), name: "pic" }), written);
    assert.deepEqual(a.items("A"), [{ ...picture(1), name: "pic", links: [file] }]);
    assert.equal(a.view("A").diagnostic, undefined);
  } finally { a.close(); initial.doc.destroy(); }
});

for (const [left, right] of [[4, 9], [9, 4]] as const) {
  test("remove leaves every equal-rank extra in place " + left, () => {
    const initial = seed({}), record = initial.roots.beats.get("A");
    assert.ok(record);
    record.set("g:v1-1-0", JSON.stringify(["V", null, poster]));
    for (const n of [1, 2, 3]) record.set("g:p" + n + "-1-0", JSON.stringify(["V", "v1-1-0", [image(n), ""]]));
    const a = open(initial, left), b = open(initial, right);
    try {
      const video = a.view("A").tiles[2];
      assert.ok(video?.item.links?.[0]?.poster);
      assert.deepEqual(a.edit(video.target, { kind: "remove" }), written);
      sync(a, b);
      assert.deepEqual(b.items("A"), [picture(2), picture(3)]);
    } finally { a.close(); b.close(); initial.doc.destroy(); }
  });

  test("move binds a loose link even when it and the cover name the same remote parent " + left, () => {
    const initial = seed({ ...picture(1), imageLinks: [link(1)], moreImages: [picture(2)] }, { imageLinks: [poster] });
    const record = initial.roots.beats.get("A");
    const video = [...nativeGalleryInventory(initial).keys()].find(id => id.startsWith("v"));
    assert.ok(record && video);
    for (const [key, value] of record) {
      if (!/^g:[pl]/.test(key)) continue;
      const [rank, , payload] = JSON.parse(String(value)) as [string, unknown, unknown];
      if (key.startsWith("g:p") && !String(value).includes(image(1).sha256)) continue;
      record.set(key, JSON.stringify([rank, video, payload]));
      record.set("g:o:" + key.slice(2), JSON.stringify(["A", "B", rank]));
    }
    const a = open(initial, left), b = open(initial, right);
    try {
      const [cover, other] = a.view("A").tiles;
      assert.ok(cover && other);
      assert.deepEqual(a.edit(cover.target, { kind: "move", to: other.target }), written);
      sync(a, b);
      assert.deepEqual(b.items("A"), [picture(2), { ...picture(1), links: [link(1)] }]);
      assert.deepEqual(b.items("B"), [{ links: [poster] }]);
    } finally { a.close(); b.close(); initial.doc.destroy(); }
  });
}

test("dropping an annotated video's original pixels preserves the standalone marks", () => {
  const marks = [{ kind: "text", color: "#111111", size: 0.1, x: 0.2, y: 0.3, text: "Here" }];
  const initial = seed({ ...picture(1), imageAnnotation: { imageRef: image(2), marks }, imageLinks: [{ ...clip, poster: true }] });
  const a = open(initial, 4), b = open(initial, 9);
  try {
    const row = structuredClone(localRow(a));
    const attachments = [{ ...drop[2], poster: image(2) }];
    const report = attachToGallery(row, attachments);
    assert.deepEqual(a.edit(a.view("A").append, { kind: "batch", attachments }), { ...written, report });
    assert.deepEqual(localRow(a), row);
    converge(a, b);
    assert.equal(b.view("A").diagnostic, undefined);
    assert.deepEqual(b.items("A")[0]?.annotation?.marks, marks);
  } finally { a.close(); b.close(); initial.doc.destroy(); }
});

test("projected gallery uses only local ancestors and ignores hidden malformed children", () => {
  const thumb = "p1-0-1", movie = "v1-0-0", detail = "l1-0-2";
  const fields = new Map<string, unknown>([
    ["g:" + detail, JSON.stringify(["X", thumb, link(1)])],
    ["g:" + thumb, JSON.stringify(["W", movie, [image(2), ""]])]
  ]);
  const read = () => nativeGalleryView("A", fields, () => assert.fail("ordinary projection reported as damaged"))
    ?.map(tile => tile.item);
  assert.deepEqual(read(), [{ ...picture(2), links: [link(1)] }]);
  fields.set("g:" + movie, JSON.stringify(["V", null, poster]));
  assert.deepEqual(read(), [{ ...picture(2), links: [poster, link(1)] }]);
  fields.delete("g:" + movie);
  fields.set("g:d:" + thumb, true);
  fields.set("g:" + thumb, "{");
  assert.deepEqual(read(), [{ links: [link(1)] }]);
});

test("projected gallery reports malformed records once and keeps other tiles in either key order", () => {
  const initial = seed(picture(3)), a = open(initial, 4);
  try {
    const record = a.script.roots.beats.get("A");
    assert.ok(record);
    record.set("g:v1-0-0", "{");
    record.set("g:p1-0-1", JSON.stringify(["W", "v1-0-0", [image(4), ""]]));
    record.set("g:l1-0-2", JSON.stringify(["X", "l1-0-3", link(1)]));
    record.set("g:r:p1-0-1", "0");
    record.set("g:unknown", "bad");
    const view = a.view("A");
    assert.equal(view.diagnostic, "malformed-gallery");
    assert.deepEqual(view.tiles.map(tile => tile.item), [picture(3), picture(4)]);
    const { fields } = ownedGalleryFields(a.script, "A");
    for (const order of [fields, new Map([...fields].reverse())]) {
      let count = 0;
      const read = nativeGalleryView("A", order, () => { count++; });
      assert.equal(count, 1);
      assert.deepEqual(read?.map(tile => tile.item), [picture(3), picture(4)]);
    }
  } finally { a.close(); initial.doc.destroy(); }
});

const mediaActions = ["file", "batch", "path", "bundle"] as const;
type MediaAction = typeof mediaActions[number];

function media(copy: Copy, action: MediaAction, peer = false) {
  const { append, tiles } = copy.view("B");
  const target = tiles[0]?.links[0];
  assert.ok(target);
  const attachment = peer ? { ...drop[0], name: "second.pdf" } : drop[0];
  if (action === "file") {
    assert.deepEqual(copy.edit(append, { kind: "file", link: { name: attachment.name, size: file.size, location: path } }), written);
  } else if (action === "batch") {
    const attachments = peer ? [attachment, { ...drop[1], ref: image(7) }, drop[2], drop[3]] : drop;
    assert.equal(copy.edit(append, { kind: "batch", attachments }).kind, "written");
  } else {
    const location = action === "path" ? path : bundled;
    assert.deepEqual(copy.edit(target, { kind: "location", location }), { kind: "unchanged", local: true });
    assert.deepEqual(copy.items("B")[0]?.links?.[0]?.location, location);
  }
}

function converge(a: Copy, b: Copy) {
  deliver(a, b);
  deliver(b, a);
  assert.deepEqual(a.script.roots.beats.toJSON(), b.script.roots.beats.toJSON());
  const expected = ownershipSnapshot(a.script);
  assert.deepEqual(ownershipSnapshot(b.script), expected);
  return expected;
}

for (const ids of [[4, 9], [9, 4]] as const) {
  test("media edits race ownership and other drops across birth records " + ids, () => {
    const original = { name: "prior.pdf", size: 123 };
    const initial = seed({}, { ...picture(1), imageLinks: [original] },
      { ...picture(2), imageLinks: [original, { ...clip, poster: true }] });
    const setup = open(initial, 30);
    try {
      setup.join("C", "B");
      setup.split("C");
      for (const action of mediaActions) for (const race of [...mediaActions, "join", "split", "undo", "birth", "owner"] as const) {
        const a = open(setup.script, ids[0]), b = open(setup.script, ids[1]);
        try {
          const packets: Uint8Array[] = [];
          for (const copy of [a, b]) copy.script.doc.on("update", (packet, origin) => {
            if (origin !== null) packets.push(packet);
            privateBytes(packet);
          });
          media(a, action);
          if (race === "birth" || race === "owner") remove(b.script, race === "birth" ? "C" : "B");
          else if (race === "join" || race === "split" || race === "undo") {
            b.join();
            if (race === "split") b.split();
            if (race === "undo") assert.equal(b.undo.undo().kind, "written");
          } else media(b, race, true);
          const expected = converge(a, b);
          const names = () => a.script.reader.rows().flatMap(row => a.items(row.id)
            .flatMap(item => (item.links ?? []).map(link => link.name)));
          if (race !== "owner" && (action === "file" || action === "batch")) assert.ok(names().includes(file.name));
          if (race === "file" || race === "batch") assert.ok(names().includes("second.pdf"));
          shuffledInventories(a.script);
          assert.equal(replayOrders(setup.script, packets, expected), [1, 1, 2, 6][packets.length]);
          for (const copy of [a, b]) {
            if (!copy.undo.undoStack.length) {
              if (copy === b && race === "undo") {
                assert.equal(copy.undo.redo().kind, "written");
                converge(a, b);
                assert.equal(copy.undo.undo().kind, "written");
                assert.deepEqual(converge(a, b), expected);
              }
              continue;
            }
            assert.equal(copy.undo.undo().kind, "written");
            converge(a, b);
            assert.equal(copy.undo.redo().kind, "written");
            assert.deepEqual(converge(a, b), expected);
          }
          privateBytes(Y.encodeStateAsUpdate(a.script.doc), Y.encodeStateAsUpdate(b.script.doc));
        } finally { a.close(); b.close(); }
      }
    } finally { setup.close(); initial.doc.destroy(); }
  });
}
