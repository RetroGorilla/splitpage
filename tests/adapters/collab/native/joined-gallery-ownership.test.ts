import assert from "node:assert/strict";
import { test } from "node:test";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import {
  addGalleryPicture, annotateGallerySlot, moveGallerySlot, removeGalleryLink, removeGallerySlot, replaceGalleryPicture, rowSlots,
  setVideoThumbnail, videoLinkKey
} from "../../../../src/core/document/gallery.ts";
import type { GalleryRow, VideoLink } from "../../../../src/core/document/gallery.ts";
import { NATIVE_GALLERY_ORDER, setNativeField } from "../../../../src/adapters/collab/native/record-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { joinNativeRow, removeNativeRows, unjoinNativeRow } from "../../../../src/adapters/collab/native/structure-commands.ts";
import { nativeGalleryOf } from "../../../../src/adapters/collab/native/values.ts";
import { ScriptNet, convertedScript, joinedScript } from "./helpers.ts";
import { freshRecordRead, recordRead, recordSnapshot, recordUndo } from "./record-harness.ts";

const WRITTEN = { kind: "written" };
const ORDER = { kind: "refused", reason: NATIVE_GALLERY_ORDER };
const ref = (n: number) => ({ sha256: n.toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" });
const VIDEO: VideoLink = { href: "https://example.test/watch", poster: true };
const LINK: VideoLink = { href: "https://example.test/reference" };
const MARKS = [{ kind: "pen", color: "#111111", width: 0.02, points: [0, 1] }];
const id = (index: number) => String.fromCharCode(65 + index);
const picture = (n: number, links: VideoLink[] = []) => ({ imageRef: ref(n), ...links.length ? { imageLinks: links } : {} });
const pictures = (...ns: number[]) => ({ imageRef: ref(ns[0] ?? 0), moreImages: ns.slice(1).map(n => ({ imageRef: ref(n) })) });

type Edit = (row: GalleryRow) => boolean;

function copies(galleries: readonly object[], ids: readonly number[] = [4, 9]) {
  const seed = convertedScript(migrateRows({ title: "Ownership", rows: galleries.map((gallery, index) => ({
    id: id(index), audioText: "beat " + index, ...structuredClone(gallery)
  })) }));
  const scripts = ids.map(client => joinedScript(seed, client));
  seed.close();
  return { scripts, net: new ScriptNet(scripts), close: () => { for (const script of scripts) script.doc.destroy(); } };
}

function joinAll(script: NativeScript, count: number): void {
  for (let index = 1; index < count; index++) assert.deepEqual(joinNativeRow(script, id(index), id(index - 1), " "), WRITTEN);
}

const shown = (script: NativeScript, row = "A") => structuredClone(script.reader.document().rows.find(entry => entry.id === row)) as GalleryRow;
const write = (script: NativeScript, row: GalleryRow, target = "A") => setNativeField(script, { kind: "gallery", id: target }, nativeGalleryOf(row));
const stored = (script: NativeScript, beat: string) => script.roots.beats.get(beat)?.get("gallery");
const required = (script: NativeScript) => new Set(script.reader.pictureReferences().required);

function agreed(scripts: readonly NativeScript[]): void {
  const [first] = scripts;
  assert.ok(first);
  for (const script of scripts) {
    assert.deepEqual(recordSnapshot(script), recordSnapshot(first));
    assert.deepEqual(recordRead(script), recordRead(first));
    assert.deepEqual(recordRead(script), freshRecordRead(script));
  }
}

for (const ids of [[4, 9], [9, 4]]) for (const peer of ["unjoin", "unjoin and delete the lower beat", "unjoin and add to the lower beat"]) {
  test(`removing a video link writes only the beat that holds it (${peer}) ${ids.join(">")}`, () => {
    const { scripts, net, close } = copies([
      { imageRef: ref(1), imageName: "Video cover", imageLinks: [VIDEO] }, { imageRef: ref(1), imageName: "Existing picture" }
    ], ids);
    const [author, other] = scripts;
    assert.ok(author && other);
    try {
      joinAll(author, 2);
      net.settle();
      const lower = stored(author, "B"), row = shown(author);
      assert.equal(rowSlots(row).length, 2);
      assert.ok(removeGalleryLink(row, 0, videoLinkKey(VIDEO)));
      assert.deepEqual(write(author, row), WRITTEN);
      assert.equal(stored(author, "B"), lower);
      assert.deepEqual(rowSlots(shown(author)), rowSlots(row));
      assert.deepEqual(unjoinNativeRow(other, "B"), WRITTEN);
      if (peer.includes("delete")) assert.deepEqual(removeNativeRows(other, ["B"]), WRITTEN);
      if (peer.includes("add")) {
        const beat = shown(other, "B");
        assert.notEqual(addGalleryPicture(beat, ref(2), "Peer"), -1);
        assert.deepEqual(write(other, beat, "B"), WRITTEN);
      }
      net.settle();
      agreed(scripts);
      for (const script of scripts) {
        assert.deepEqual(rowSlots(shown(script)).map(slot => [slot.ref?.sha256, slot.name, slot.links.length]), [[ref(1).sha256, "Video cover", 0]]);
        assert.ok(required(script).has(ref(1).sha256));
        if (peer.includes("add")) assert.ok(required(script).has(ref(2).sha256));
      }
    } finally { close(); }
  });
}

const DUPLICATES: readonly [string, readonly object[]][] = [
  ["duplicate-picture", [picture(1), picture(1)]],
  ["duplicate-picture-links", [picture(1, [LINK]), picture(1, [{ href: "https://example.test/second" }])]],
  ["duplicate-video-thumbnails", [picture(1, [VIDEO]), picture(2, [VIDEO])]],
  ["duplicate-video-one-thumbnail", [{ imageRef: null, imageLinks: [VIDEO] }, picture(2, [VIDEO])]],
  ["video-plus-standalone", [picture(1, [VIDEO]), picture(1)]],
  ["duplicate-not-last", [pictures(1, 2), pictures(1)]],
  ["three-duplicates", [pictures(1, 2), pictures(2, 3), pictures(1, 3)]],
  ["reversed-duplicates", [pictures(1, 2, 3), pictures(3, 2, 1)]],
  ["three-video-thumbnails", [picture(1, [VIDEO]), picture(2, [VIDEO]), picture(3, [VIDEO])]]
];

function editsOf(row: GalleryRow): [string, Edit][] {
  const slots = rowSlots(row), edits: [string, Edit][] = [["add", next => addGalleryPicture(next, ref(900), "Added") !== -1]];
  slots.forEach((slot, index) => {
    edits.push(["remove-" + index, next => removeGallerySlot(next, index)]);
    if (slot.ref) {
      edits.push(["replace-" + index, next => replaceGalleryPicture(next, index, ref(901), "Replaced")]);
      const original = slot.ref;
      if (!slot.links.some(link => link.poster)) edits.push(["annotate-" + index, next => annotateGallerySlot(next, index, ref(902), original, MARKS)]);
    }
    for (const link of slot.links) edits.push(["remove-link-" + index + "-" + videoLinkKey(link), next => removeGalleryLink(next, index, videoLinkKey(link))]);
    for (const link of slot.links.filter(entry => entry.poster)) edits.push(["thumbnail-" + index, next => setVideoThumbnail(next, videoLinkKey(link), ref(903))]);
  });
  return edits;
}

const NOT_EXPRESSIBLE = new Set(["three-video-thumbnails/replace-1"]);

for (const [name, galleries] of DUPLICATES) test(`repeated pictures and videos on a joined row edit like any other item: ${name}`, () => {
  const probe = copies(galleries, [3]);
  const [first] = probe.scripts;
  assert.ok(first);
  joinAll(first, galleries.length);
  const edits = editsOf(shown(first));
  probe.close();
  for (const [label, edit] of edits) {
    const { scripts, net, close } = copies(galleries);
    const [author] = scripts;
    assert.ok(author);
    try {
      joinAll(author, galleries.length);
      net.settle();
      const undo = recordUndo(author), before = recordRead(author), solo = shown(author);
      if (!edit(solo)) continue;
      const result = write(author, solo);
      if (NOT_EXPRESSIBLE.has(name + "/" + label)) { assert.deepEqual(result, ORDER, label); continue; }
      assert.ok(result.kind === "written" || result.kind === "unchanged", label + " " + JSON.stringify(result));
      net.settle();
      agreed(scripts);
      assert.deepEqual(rowSlots(shown(author)), rowSlots(solo), label);
      if (result.kind !== "written") continue;
      assert.ok(undo.undo(), label);
      net.settle();
      agreed(scripts);
      assert.deepEqual(recordRead(author), before, label);
      assert.ok(undo.redo(), label);
      net.settle();
      assert.deepEqual(rowSlots(shown(author)), rowSlots(solo), label);
    } finally { close(); }
  }
});

test("generated joined gallery races lose a picture only to a removal or a write to the same beat, in both client orders", () => {
  let seed = 2165;
  const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  const actions: [string, (row: GalleryRow, target: number) => boolean][] = [
    ["annotate", (row, target) => annotateGallerySlot(row, target * 2, ref(900), ref(10 * target + 1), MARKS)],
    ["replace", (row, target) => replaceGalleryPicture(row, target * 2, ref(901), "Author")],
    ["remove", (row, target) => removeGallerySlot(row, target * 2)],
    ["reorder", (row, target) => moveGallerySlot(row, target * 2, target * 2 + 1)],
    ["add", row => addGalleryPicture(row, ref(902), "Author") !== -1]
  ];
  let cases = 0, sameBeat = 0;
  for (const ids of [[4, 9], [9, 4]]) for (const n of [2, 3]) for (const delivery of ["forward", "reverse", "state"] as const) for (const peer of ["other beat", "same beat", "unjoin", "remove beat"]) {
    for (const [name, act] of actions) {
      const galleries = Array.from({ length: n }, (_, index) => pictures(10 * index + 1, 10 * index + 2));
      const { scripts, net, close } = copies(galleries, ids), [author, other] = scripts;
      assert.ok(author && other);
      try {
        joinAll(author, n);
        net.settle();
        const target = random(n), owner = new Map<string, string>(), removed = new Set<string>();
        galleries.forEach((_, index) => { for (const k of [1, 2]) owner.set(ref(10 * index + k).sha256, id(index)); });
        const initial = required(author), before = galleries.map((_, index) => stored(author, id(index)));
        const undo = recordUndo(author), row = shown(author);
        assert.ok(act(row, target));
        if (name === "replace" || name === "remove") removed.add(ref(10 * target + 1).sha256);
        assert.deepEqual(write(author, row), WRITTEN, name);
        const authorWrote = new Set(galleries.flatMap((_, index) => stored(author, id(index)) === before[index] ? [] : [id(index)]));
        const peerWrote = new Set<string>();
        if (peer === "unjoin") assert.deepEqual(unjoinNativeRow(other, id(1 + random(n - 1))), WRITTEN);
        if (peer === "remove beat") {
          const gone = 1 + random(n - 1);
          assert.deepEqual(removeNativeRows(other, [id(gone)]), WRITTEN);
          for (const k of [1, 2]) removed.add(ref(10 * gone + k).sha256);
        }
        if (peer === "other beat" || peer === "same beat") {
          const beat = peer === "same beat" ? [...authorWrote][0] ?? id(target) : id((target + 1) % n);
          const index = beat.charCodeAt(0) - 65, peerRow = shown(other);
          assert.ok(replaceGalleryPicture(peerRow, rowSlots(peerRow).findIndex(slot => slot.ref?.sha256 === ref(10 * index + 2).sha256), ref(950 + index), "Peer"));
          assert.deepEqual(write(other, peerRow), WRITTEN);
          peerWrote.add(beat);
          removed.add(ref(10 * index + 2).sha256);
        }
        net.settle(delivery);
        agreed(scripts);
        const lostTo = (stage: string) => {
          const now = required(author);
          for (const sha of initial) if (!now.has(sha) && !removed.has(sha)) {
            const beat = owner.get(sha) ?? "";
            assert.ok(authorWrote.has(beat) && peerWrote.has(beat), `${stage}: ${sha.slice(-3)} of ${beat} lost in ${name}/${peer}/${n}/${delivery}`);
            sameBeat++;
          }
        };
        lostTo("after both edits");
        undo.undo();
        net.settle(delivery);
        agreed(scripts);
        lostTo("after Undo");
        cases++;
      } finally { close(); }
    }
  }
  assert.equal(cases, 2 * 2 * 3 * 4 * 5);
  assert.ok(sameBeat > 0);
});
