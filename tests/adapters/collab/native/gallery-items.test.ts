import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import * as Y from "yjs";
import { foldGalleryItems, foldGallerySources } from "../../../../src/core/document/gallery.ts";
import { projectSharedGalleryFields } from "../../../../src/core/collab/projection/fields.ts";
import { readNativeGallery } from "../../../../src/adapters/collab/native/gallery.ts";
import { NATIVE_GALLERY_ITEM_FORMAT, nativeGalleryEncoder, readNativeGalleryItems } from "../../../../src/adapters/collab/native/gallery-items.ts";
import { nativeGalleryView } from "../../../../src/adapters/collab/native/gallery-view.ts";
import { nativeBeatEntries } from "../../../../src/adapters/collab/native/convert.ts";
import { declareNativeRoots, NATIVE_FORMAT_VERSION } from "../../../../src/adapters/collab/native/roots.ts";

const limit = { timeout: 5000 };
const image = (c: string) => ({ sha256: c.repeat(64), width: 1, height: 1, mime: "image/png" });
const poster = { href: "https://example.test/movie", poster: true };
const link = { href: "https://example.test/detail" };
const marks = [{ kind: "text", color: "#111111", size: 0.1, x: 0.2, y: 0.3, text: "Cut" }];
const annotation = { imageRef: image("d"), marks };

test("format one stays live, while empty format two galleries need no keys", limit, () => {
  assert.equal(NATIVE_FORMAT_VERSION, 1);
  assert.equal(NATIVE_GALLERY_ITEM_FORMAT, 2);
  assert.deepEqual(nativeBeatEntries({ imageRef: null }), [["gallery", '{"imageRef":null}']]);
  const doc = new Y.Doc();
  assert.deepEqual(nativeGalleryEncoder(doc)({ imageRef: null }), []);
  assert.deepEqual(readNativeGalleryItems("A", [["rank", "A"]]), []);
  doc.destroy();
});

for (const [file, compressed] of [["gallery-main-0322ae67", false], ["gallery-limits-b5d4be750", true]] as const) {
  test("format two round trips the decoded fields of " + file, limit, () => {
    const doc = new Y.Doc(), roots = declareNativeRoots(doc);
    const bytes = Buffer.from(readFileSync(new URL("./" + file + ".b64", import.meta.url), "utf8"), "base64");
    Y.applyUpdate(doc, compressed ? gunzipSync(bytes) : bytes);
    const before = Y.encodeStateAsUpdate(doc);
    const gallery = readNativeGallery(roots.beats.get("A")?.get("gallery"));
    assert.ok(gallery);
    const slots = readNativeGalleryItems("A", nativeGalleryEncoder(doc)(gallery));
    assert.ok(slots);
    const fields = projectSharedGalleryFields({ imageRef: null }, foldGallerySources(slots).map(({ item }) => ({ ...item })));
    assert.deepEqual(fields, gallery);
    assert.deepEqual(Y.encodeStateAsUpdate(doc), before);
    doc.destroy();
  });
}

test("flat components round trip through a peer and a fresh reader independent of key insertion order", limit, () => {
  const doc = new Y.Doc(), peer = new Y.Doc();
  const row = {
    imageRef: image("a"), imageName: "Opening", imageLinks: [link, poster, { name: "notes.pdf", size: 42 }],
    moreImages: [{ imageRef: image("b"), annotation, links: [link] }, { links: [{ ...poster, href: "https://example.test/2" }] }]
  };
  const entries = nativeGalleryEncoder(doc)(row);
  assert.deepEqual(entries.map(([key]) => key.slice(0, 3)).sort(), ["g:a", "g:f", "g:l", "g:l", "g:p", "g:p", "g:v", "g:v"]);
  const record = doc.getMap("beat");
  doc.transact(() => { for (const [key, value] of entries) record.set(key, value); });
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  const slots = readNativeGalleryItems("A", record);
  assert.ok(slots);
  assert.deepEqual(readNativeGalleryItems("A", peer.getMap("beat")), slots);
  assert.deepEqual(readNativeGalleryItems("A", [...entries].reverse()), slots);
  const tiles = foldGallerySources(slots);
  assert.deepEqual(tiles.map(tile => tile.item), [
    { imageRef: row.imageRef, name: row.imageName, links: row.imageLinks }, ...row.moreImages
  ]);
  assert.equal(tiles[1]?.pictures[0]?.annotationKey, entries.find(([key]) => key.startsWith("g:a:"))?.[0]);
  assert.deepEqual(tiles[0]?.links.map(group => group[0]?.id[0]), ["l", "v", "f"]);
  doc.destroy();
  peer.destroy();
});

test("a video and equal plain pictures retain separate sources even with equal names", limit, () => {
  const doc = new Y.Doc(), encode = nativeGalleryEncoder(doc);
  const plain = { imageRef: image("a"), imageName: "Same" };
  const a = readNativeGalleryItems("A", encode({ ...plain, moreImages: [{ imageRef: image("a"), name: "Same", links: [poster] }] }));
  const b = readNativeGalleryItems("B", encode(plain));
  assert.ok(a && b);
  const tiles = foldGallerySources([...a, ...b]);
  assert.deepEqual(tiles.map(tile => tile.pictures.map(source => source.beat)), [["A", "B"], ["A"]]);
  assert.equal(new Set(tiles.flatMap(tile => tile.pictures.map(source => source.id))).size, 3);
  assert.deepEqual(tiles[1]?.links, [[a[1]?.links[0]]]);
  doc.destroy();
});

test("three equal posters attribute extra thumbnails separately and union links by contributor", limit, () => {
  const doc = new Y.Doc(), encode = nativeGalleryEncoder(doc);
  const slots = ["a", "b", "c"].flatMap(c => {
    const read = readNativeGalleryItems(c, encode({ imageRef: image(c), imageLinks: [poster, link] }));
    assert.ok(read);
    return read;
  });
  const tiles = foldGallerySources(slots);
  assert.deepEqual(tiles.map(tile => tile.pictures.map(source => source.beat)), [["a"], ["b"], ["c"]]);
  assert.deepEqual(tiles.map(tile => tile.links.map(group => group.map(source => source.beat))),
    [[["a", "b", "c"], ["a", "b", "c"]], [], []]);
  doc.destroy();
});

test("a thumbnail can donate its name to a video and its annotation to an independent picture", limit, () => {
  const sources = [
    { item: { imageRef: image("a"), links: [poster] }, picture: "A", links: ["V1"] },
    { item: { imageRef: image("b"), name: "Lower", annotation, links: [poster] }, picture: "B", links: ["V2"] },
    { item: { imageRef: image("b") }, picture: "C", links: [] }
  ];
  for (const slots of [sources, sources.slice(2).concat(sources.slice(0, 2))]) {
    const tiles = foldGallerySources(slots);
    assert.deepEqual(tiles.map(t => t.item), foldGalleryItems(slots.map(s => s.item)).map(t => t.item));
    const video = tiles.find(t => t.links.length), plain = tiles.find(t => !t.links.length);
    assert.deepEqual(video?.pictures, ["A"]);
    assert.equal(video?.name, "B");
    assert.deepEqual(plain?.pictures.slice().sort(), ["B", "C"]);
    assert.equal(plain?.annotation, "B");
  }
});

test("identical annotation objects still belong to the contributor selected by the fold", limit, () => {
  const item = { imageRef: image("b"), annotation };
  const [tile] = foldGallerySources(["A", "B"].map(picture => ({ item, picture, links: [] })));
  assert.equal(tile?.annotation, "A");
});

test("links-only heads, attachments and over-limit links survive without local paths or source mutation", limit, () => {
  const doc = new Y.Doc(), encode = nativeGalleryEncoder(doc);
  const links = Array.from({ length: 210 }, (_, i) => ({ href: "https://example.test/" + i }));
  const file = { name: "notes.pdf", size: 1 };
  const input = { imageLinks: [...links, { ...file, location: { kind: "bundled", name: "copy.pdf" } }] };
  const entries = encode(input);
  assert.doesNotMatch(JSON.stringify(entries), /copy\.pdf/);
  assert.match(JSON.stringify(input), /copy\.pdf/);
  const head = readNativeGalleryItems("B", entries);
  assert.ok(head);
  assert.deepEqual(head.map(s => s.item), [{ links: [...links, file] }]);
  const cover = readNativeGalleryItems("A", encode({ imageRef: image("a"), imageLinks: [links[0]] }));
  assert.ok(cover);
  const [tile] = foldGallerySources([...cover, ...head]);
  assert.deepEqual(tile?.links[0]?.map(source => source.beat), ["A", "B"]);
  assert.equal(tile?.links.length, 211);
  doc.destroy();
});

test("simultaneous first additions keep distinct keys and converge even with tied ranks", limit, () => {
  const left = new Y.Doc(), right = new Y.Doc();
  const a = left.getMap("beat"), b = right.getMap("beat");
  for (const [doc, record, c] of [[left, a, "a"], [right, b, "b"]] as const) {
    for (const [key, value] of nativeGalleryEncoder(doc)({ imageRef: image(c) })) record.set(key, value);
  }
  const first = Y.encodeStateAsUpdate(left), second = Y.encodeStateAsUpdate(right);
  Y.applyUpdate(left, second);
  Y.applyUpdate(right, first);
  const slots = readNativeGalleryItems("A", a);
  assert.ok(slots);
  assert.deepEqual(slots, readNativeGalleryItems("A", b));
  assert.deepEqual(slots.map(s => s.item.imageRef?.sha256).sort(), [image("a").sha256, image("b").sha256]);
  assert.equal(slots[0]?.picture?.rank, slots[1]?.picture?.rank);
  left.destroy();
  right.destroy();
});

test("malformed, ambiguous or mixed-version records fail closed", limit, () => {
  const picture = "p1-0-0", video = "v1-0-1", detail = "l1-0-2";
  const seed = (id: string, value: unknown, parent: string | null = null): [string, string] =>
    ["g:" + id, JSON.stringify(["V", parent, value])];
  const plain = seed(picture, [image("a"), ""]);
  const movie = seed(video, poster);
  const thumb = seed(picture, [image("a"), ""], video);
  const annotationKey = "g:a:" + picture + ":0";
  const invalid: [string, string][][] = [
    [["gallery", '{"imageRef":null}'], plain], [plain, plain], [["g:bogus", "[]"]], [["g:" + picture, "{"]],
    [["g:" + picture, JSON.stringify(["0", null, [image("a"), ""]])]],
    [seed(picture, [{ ...image("a"), width: -1 }, ""])], [seed(picture, [image("a"), " dirty "])],
    [thumb], [movie, thumb, seed(detail, link, picture)], [movie, seed("v1-0-3", poster, video)],
    [movie, thumb, seed("p1-0-4", [image("b"), ""], video)], [seed(detail, poster)],
    [seed(detail, { ...link, location: { kind: "bundled", name: "clip.mp4" } })],
    [[annotationKey, JSON.stringify([image("b"), marks])]], [plain, [annotationKey, JSON.stringify([image("a"), marks])]],
    [plain, [annotationKey, JSON.stringify([image("b"), []])]]
  ];
  for (const record of invalid) assert.equal(readNativeGalleryItems("A", record), null, JSON.stringify(record));
});

test("format one writes only leaf names and still reads older galleries", limit, () => {
  const row = {
    imageRef: image("a"), imageName: "C:\\private\\cover.jpg",
    imageLinks: [{ name: "private/notes.pdf", size: 42 }],
    moreImages: [{ imageRef: image("b"), name: "private%2Fstill.png",
      links: [{ name: "file:///private/movie.mp4?private", poster: true }] }]
  };
  const stored = nativeBeatEntries(row).find(([key]) => key === "gallery")?.[1];
  assert.equal(typeof stored, "string");
  assert.doesNotMatch(String(stored), /private|file:|C:/);
  assert.deepEqual(readNativeGallery(stored), {
    imageRef: image("a"), imageName: "cover.jpg", imageLinks: [{ name: "notes.pdf", size: 42 }],
    moreImages: [{ imageRef: image("b"), name: "still.png", links: [{ name: "movie.mp4", poster: true }] }]
  });
  assert.deepEqual(readNativeGallery(JSON.stringify(row)), row);
});

test("projected gallery uses only local ancestors and ignores hidden malformed children", () => {
  const image = (n: number) => ({ sha256: n.toString(16).padStart(64, "0"), width: 1, height: 1, mime: "image/png" });
  const picture = (n: number) => ({ imageRef: image(n) }), link = (n: number) => ({ href: "https://example.test/" + n });
  const poster = { href: "https://example.test/movie", poster: true };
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
