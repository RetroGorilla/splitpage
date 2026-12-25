import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_MARKS } from "../../../src/core/document/gallery.ts";
import {
  LAYER_REV_MAX, MAX_THUMBNAILS, STORED_THUMBNAILS_MAX, THUMBNAIL_NAME_MAX, THUMBNAIL_NOTE_MAX, TITLE_MAX,
  clearLayer, editPackaging, layerShown, normalizePackaging, setLayerMarks, unclearLayer
} from "../../../src/core/document/packaging.ts";
import type { Packaging } from "../../../src/core/document/packaging.ts";
import { mergePackaging } from "../../../src/core/merge/packaging.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration, jsonCopy, pngDataUrl } from "../migrate-ports.ts";
import {
  addPairCommand, addThumbnailCommand, addTitleCommand, editTitleCommand, moveThumbnailCommand,
  moveTitleCommand, removePairCommand, removeThumbnailCommand, removeTitleCommand, renameThumbnailCommand,
  setFavouriteCommand, setLayerMarksCommand, setPairReadyCommand, setThumbnailNoteCommand
} from "../../../src/application/commands/packaging.ts";
import type { Command, DocumentView } from "../../../src/application/session/document-session.ts";
import { harness, rawScript, runConfined } from "../../application/session-fakes.ts";

const pic = (ch: string) => ({ sha256: ch.repeat(64), width: 1280, height: 720, mime: "image/png" });
const pen = (x = 0.1) => ({ kind: "pen", color: "#e5383b", width: 0.01, points: [x, 0.1, 0.25, 0.3] });

function thumb(id: string, extra?: Record<string, unknown>): Record<string, unknown> {
  return Object.assign({ id, imageRef: pic(id.slice(-1)), name: "", note: "", layers: {} }, extra || {});
}

function pack(over?: Partial<Record<keyof Packaging, unknown[]>>): Packaging {
  return Object.assign({ thumbnails: [], titles: [], pairs: [] }, over || {}) as unknown as Packaging;
}

test("normalizePackaging keeps a clean value as it is, and an empty one goes", () => {
  const clean = {
    thumbnails: [thumb("k1", { name: "Red", note: "Brighter", favourite: true,
      layers: { ada: { by: "Ada", rev: 2, marks: [pen()] } }, cleared: { ada: 1 } })],
    titles: [{ id: "t1", text: "I built a boat" }],
    pairs: [{ id: "p1", thumb: "k1", title: "t1" }]
  };
  assert.deepEqual(normalizePackaging(jsonCopy(clean)), clean);
  assert.equal(normalizePackaging({ thumbnails: [], titles: [], pairs: [] }), undefined);
  assert.equal(normalizePackaging(null), undefined);
  assert.equal(normalizePackaging("x"), undefined);
  assert.equal(normalizePackaging([]), undefined);
});

test("thumbnails: adding stops at ten, a file keeps up to the stored bound, each needs an id and a picture, ids unique", () => {
  const many = Array.from({ length: 12 }, (_, i) => thumb("k" + i.toString(16)));
  const kept = normalizePackaging({ thumbnails: many }) as Packaging;
  assert.equal(MAX_THUMBNAILS, 10);
  assert.equal(STORED_THUMBNAILS_MAX, 100);
  assert.deepEqual(kept.thumbnails.map((t) => t.id), many.map((t) => t.id));
  const hostile = Array.from({ length: STORED_THUMBNAILS_MAX + 5 }, (_, i) => thumb("k" + i.toString(16)));
  assert.equal((normalizePackaging({ thumbnails: hostile }) as Packaging).thumbnails.length, STORED_THUMBNAILS_MAX);
  const odd = normalizePackaging({ thumbnails: [
    thumb("k1"), thumb("k1", { name: "Second" }), { id: "k2", imageRef: { sha256: "nope" } }, { imageRef: pic("a") },
    null, "x", thumb("k<3>", { imageRef: pic("3") })
  ] }) as Packaging;
  assert.deepEqual(odd.thumbnails.map((t) => t.id), ["k1", "k3"]);
  assert.equal(odd.thumbnails[0]?.name, "");
});

test("thumbnail names and notes are plain, capped text; favourite is true or absent", () => {
  const p = normalizePackaging({ thumbnails: [thumb("k1", {
    name: "  <b>Red</b>\u0007 one " + "n".repeat(300), note: "Line one\nline two " + "x".repeat(3000), favourite: "yes"
  })] }) as Packaging;
  const t = p.thumbnails[0];
  assert.ok(t);
  assert.equal(THUMBNAIL_NAME_MAX, 200);
  assert.equal(THUMBNAIL_NOTE_MAX, 2000);
  assert.ok(t.name.startsWith("<b>Red</b> one n"));
  assert.equal(t.name.length, THUMBNAIL_NAME_MAX);
  assert.ok(t.note.startsWith("Line one\nline two "));
  assert.equal(t.note.length, THUMBNAIL_NOTE_MAX);
  assert.equal("favourite" in t, false);
});

test("layers are keyed by person key, reuse the gallery's marks, and keep a whole-number rev", () => {
  const marks = Array.from({ length: MAX_MARKS + 5 }, (_, i) => pen((i % 50) / 100));
  const p = normalizePackaging({ thumbnails: [thumb("k1", { layers: {
    "  Ada ": { by: "Ada", rev: 3.7, marks: [pen(), { kind: "pen", color: "purple", width: 0.01, points: [0, 0, 1, 1] }] },
    bo: { by: "", rev: -2, marks: marks },
    cy: { by: "Cy", rev: 1, marks: [] },
    "": { by: "Nobody", rev: 1, marks: [pen()] },
    __proto__: { by: "Proto", rev: 1, marks: [pen()] }
  }, cleared: { ada: 2, bo: "1", "": 4, " CY ": 5.2 } })] }) as Packaging;
  const t = p.thumbnails[0];
  assert.ok(t);
  assert.deepEqual(Object.keys(t.layers), ["ada", "bo"]);
  assert.deepEqual(t.layers.ada, { by: "Ada", rev: 3, marks: [pen()] });
  assert.equal(t.layers.bo?.by, "bo", "a layer with no name shows its key");
  assert.equal(t.layers.bo?.rev, 0);
  assert.equal(t.layers.bo?.marks.length, MAX_MARKS);
  assert.deepEqual(t.cleared, { ada: 2, cy: 5 });
});

test("a cleared layer is hidden only while its rev is still at or under the stored value", () => {
  const t = (rev: number, cleared?: number) => (normalizePackaging({ thumbnails: [thumb("k1", {
    layers: { ada: { by: "Ada", rev, marks: [pen()] } }, cleared: cleared === undefined ? undefined : { ada: cleared }
  })] }) as Packaging).thumbnails[0];
  assert.equal(layerShown(t(2), "ada"), true);
  assert.equal(layerShown(t(2, 2), "ada"), false);
  assert.equal(layerShown(t(2, 5), "ada"), false);
  assert.equal(layerShown(t(3, 2), "ada"), true, "a mark added after the clear shows again");
  assert.equal(layerShown(t(2), "bo"), false, "a person with no layer shows nothing");
});

test("a rev or cleared value past the safe range is rebased, keeping the layer's visibility, and the next mark shows", () => {
  const big = 1e20;
  const cases: [number, number | undefined][] = [
    [big, undefined], [big, 5], [big, big / 10], [big, big], [5, big], [3, 2 * big], [LAYER_REV_MAX, LAYER_REV_MAX], [LAYER_REV_MAX, 1]
  ];
  for (const [rev, cleared] of cases) {
    const raw = thumb("k1", {
      layers: { ada: { by: "Ada", rev, marks: [pen()] } }, ...(cleared === undefined ? {} : { cleared: { ada: cleared } })
    });
    const before = cleared === undefined || rev > cleared;
    const t = (normalizePackaging({ thumbnails: [raw] }) as Packaging).thumbnails[0];
    assert.ok(t);
    const label = rev + "/" + cleared;
    assert.equal(layerShown(t, "ada"), before, label + " keeps its visibility");
    assert.ok(Number.isSafeInteger(t.layers.ada?.rev) && (t.layers.ada?.rev ?? 0) <= LAYER_REV_MAX, label);
    if (cleared !== undefined) assert.ok(Number.isSafeInteger(t.cleared?.ada) && (t.cleared?.ada ?? 0) <= LAYER_REV_MAX, label);
    const edited = editPackaging({ thumbnails: [raw] }, setLayerMarks("k1", "Ada", [pen(0.6)]));
    assert.ok(edited, label);
    const after = edited.value?.thumbnails[0];
    assert.ok(after);
    assert.equal(layerShown(after, "ada"), true, label + " shows the new marks");
    assert.ok(Number.isSafeInteger(after.layers.ada?.rev), label);
  }
  const gone = (normalizePackaging({ thumbnails: [thumb("k1", { cleared: { ada: big } })] }) as Packaging).thumbnails[0];
  assert.ok(gone);
  assert.ok((gone.cleared?.ada ?? 0) <= LAYER_REV_MAX, "a cleared value with no layer is rebased too");
  const drawn = editPackaging({ thumbnails: [thumb("k1", { cleared: { ada: big } })] }, setLayerMarks("k1", "Ada", [pen()]));
  assert.equal(layerShown(drawn?.value?.thumbnails[0], "ada"), true);
  const plain = (normalizePackaging({ thumbnails: [thumb("k1", {
    layers: { ada: { by: "Ada", rev: 7, marks: [pen()] } }, cleared: { ada: 4 }
  })] }) as Packaging).thumbnails[0];
  assert.deepEqual([plain?.layers.ada?.rev, plain?.cleared], [7, { ada: 4 }], "values in range are kept as they are");
});

test("titles: plain text on one line, capped at 100 characters, no count limit; empty ones go", () => {
  const many = Array.from({ length: 150 }, (_, i) => ({ id: "t" + i, text: "Title " + i }));
  assert.equal((normalizePackaging({ titles: many }) as Packaging).titles.length, 150);
  const p = normalizePackaging({ titles: [
    { id: "t1", text: "  Two\nlines <i>here</i> " }, { id: "t2", text: "x".repeat(120) }, { id: "t3", text: "   " },
    { id: "t1", text: "duplicate" }, { text: "no id" }
  ] }) as Packaging;
  assert.equal(TITLE_MAX, 100);
  assert.deepEqual(p.titles, [{ id: "t1", text: "Two lines <i>here</i>" }, { id: "t2", text: "x".repeat(100) }]);
});

test("pairs: no count limit, but dangling and repeated pairs are dropped", () => {
  const p = normalizePackaging({
    thumbnails: [thumb("k1"), thumb("k2")],
    titles: [{ id: "t1", text: "One" }, { id: "t2", text: "Two" }],
    pairs: [
      { id: "p1", thumb: "k1", title: "t1" }, { id: "p2", thumb: "k1", title: "t1" }, { id: "p3", thumb: "k9", title: "t1" },
      { id: "p4", thumb: "k2", title: "t9" }, { id: "p5", thumb: "k2", title: "t2" }, { id: "p5", thumb: "k1", title: "t2" },
      { thumb: "k1", title: "t2" }
    ]
  }) as Packaging;
  assert.deepEqual(p.pairs, [{ id: "p1", thumb: "k1", title: "t1" }, { id: "p5", thumb: "k2", title: "t2" }]);
});

test("migrateRows: no packaging adds no key, a saved one is normalised, and an inlined picture becomes a ref again", () => {
  const plain = migrateRows(jsonCopy(rawScript("Harbour")), fakeMigration().ports);
  assert.equal("packaging" in plain, false);
  const url = pngDataUrl(640, 360, 7);
  const m = fakeMigration();
  const loaded = migrateRows({ ...jsonCopy(rawScript("Harbour")), packaging: {
    thumbnails: [{ id: "k1", visualImage: url, name: "Red", note: "", layers: {} }, { visualImage: url, name: "No id" }],
    titles: [{ text: "Minted" }]
  } }, m.ports);
  const p = loaded.packaging as Packaging;
  const ref = m.images.fromDataUrl(url);
  assert.ok(ref);
  assert.equal(p.thumbnails.length, 2);
  assert.deepEqual(p.thumbnails[0], { id: "k1", imageRef: ref, name: "Red", note: "", layers: {} });
  assert.match(p.thumbnails[1]?.id ?? "", /^pk/, "a thumbnail with no id gets one");
  assert.match(p.titles[0]?.id ?? "", /^pt/);
  assert.equal("visualImage" in (p.thumbnails[0] as object), false);
});

test("merge: each side's additions are kept, theirs first, and a removal wins only over an unchanged item", () => {
  const base = pack({ thumbnails: [thumb("k1"), thumb("k2")], titles: [{ id: "t1", text: "One" }, { id: "t2", text: "Two" }] });
  const mine = pack({ thumbnails: [thumb("k1", { name: "Mine" }), thumb("k3")], titles: [{ id: "t1", text: "One" }, { id: "t4", text: "Four" }] });
  const theirs = pack({ thumbnails: [thumb("k5"), thumb("k1"), thumb("k2", { note: "Keep me" })], titles: [{ id: "t2", text: "Two" }, { id: "t5", text: "Five" }] });
  const before = JSON.stringify([base, mine, theirs]);
  const out = mergePackaging(base, mine, theirs) as Packaging;
  assert.equal(JSON.stringify([base, mine, theirs]), before, "inputs are left alone");
  assert.deepEqual(out.thumbnails.map((t) => [t.id, t.name, t.note]),
    [["k5", "", ""], ["k1", "Mine", ""], ["k2", "", "Keep me"], ["k3", "", ""]]);
  assert.deepEqual(out.titles, [{ id: "t5", text: "Five" }, { id: "t4", text: "Four" }]);
});

test("merge: going past ten thumbnails keeps both sides' additions", () => {
  const base = pack({ thumbnails: Array.from({ length: 8 }, (_, i) => thumb("kb" + i)) });
  const mine = pack({ thumbnails: [...base.thumbnails, thumb("km1"), thumb("km2")] });
  const theirs = pack({ thumbnails: [...base.thumbnails, thumb("kt1"), thumb("kt2")] });
  const ids = (mergePackaging(base, mine, theirs) as Packaging).thumbnails.map((t) => t.id);
  assert.equal(ids.length, 12);
  for (const id of ["km1", "km2", "kt1", "kt2"]) assert.ok(ids.includes(id), id + " survives the merge");
});

test("merge: the side that changed a field wins, and with no base theirs wins", () => {
  const base = pack({ thumbnails: [thumb("k1", { name: "Base", note: "Base" })], titles: [{ id: "t1", text: "Base" }] });
  const mine = pack({ thumbnails: [thumb("k1", { name: "Mine", note: "Base", favourite: true })], titles: [{ id: "t1", text: "Base" }] });
  const theirs = pack({ thumbnails: [thumb("k1", { name: "Base", note: "Theirs" })], titles: [{ id: "t1", text: "Theirs" }] });
  const out = mergePackaging(base, mine, theirs) as Packaging;
  assert.deepEqual([out.thumbnails[0]?.name, out.thumbnails[0]?.note, out.thumbnails[0]?.favourite, out.titles[0]?.text],
    ["Mine", "Theirs", true, "Theirs"]);
  const blind = mergePackaging(undefined, mine, theirs) as Packaging;
  assert.equal(blind.thumbnails[0]?.name, "Base");
  assert.equal(mergePackaging(undefined, undefined, undefined), undefined);
  assert.equal(mergePackaging(base, undefined, base), undefined, "my side removed everything and theirs did not change it");
});

test("merge: each person's layer merges on its own", () => {
  const layer = (by: string, rev: number, n: number) => ({ by, rev, marks: Array.from({ length: n }, (_, i) => pen(i / 10)) });
  const base = pack({ thumbnails: [thumb("k1", { layers: { ada: layer("Ada", 1, 1), bo: layer("Bo", 1, 1) } })] });
  const mine = pack({ thumbnails: [thumb("k1", { layers: { ada: layer("Ada", 2, 2), bo: layer("Bo", 1, 1) } })] });
  const theirs = pack({ thumbnails: [thumb("k1", { layers: { ada: layer("Ada", 1, 1), bo: layer("Bo", 2, 3), cy: layer("Cy", 1, 1) } })] });
  const t = (mergePackaging(base, mine, theirs) as Packaging).thumbnails[0];
  assert.deepEqual(t?.layers, { ada: layer("Ada", 2, 2), bo: layer("Bo", 2, 3), cy: layer("Cy", 1, 1) });
  const both = (mergePackaging(base,
    pack({ thumbnails: [thumb("k1", { layers: { ada: layer("Ada", 3, 3), bo: layer("Bo", 1, 1) } })] }),
    pack({ thumbnails: [thumb("k1", { layers: { ada: layer("Ada", 2, 2), bo: layer("Bo", 1, 1) } })] })) as Packaging).thumbnails[0];
  assert.deepEqual(both?.layers.ada, layer("Ada", 3, 3), "both changed one layer: the higher rev wins");
  const erased = (mergePackaging(base,
    pack({ thumbnails: [thumb("k1", { layers: { bo: layer("Bo", 1, 1) } })] }), base) as Packaging).thumbnails[0];
  assert.deepEqual(Object.keys(erased?.layers ?? {}), ["bo"], "a layer erased on one side and untouched on the other goes");
});

test("merge with no common ancestor: the higher layer rev and cleared value win, and theirs wins a tie", () => {
  const layer = (rev: number, x: number) => ({ by: "Ada", rev, marks: [pen(x)] });
  const side = (rev: number, x: number, cleared?: number) => pack({ thumbnails: [thumb("k1", {
    layers: { ada: layer(rev, x) }, ...(cleared === undefined ? {} : { cleared: { ada: cleared } })
  })] });
  const unrelated = pack({ titles: [{ id: "t1", text: "Other" }] });
  for (const base of [undefined, unrelated]) {
    const newerMine = (mergePackaging(base, side(8, 0.5, 6), side(3, 0.2, 2)) as Packaging).thumbnails[0];
    assert.deepEqual(newerMine?.layers.ada, layer(8, 0.5), "my newer marks beat older marks on disk");
    assert.deepEqual(newerMine?.cleared, { ada: 6 });
    const newerTheirs = (mergePackaging(base, side(3, 0.2, 2), side(8, 0.5, 6)) as Packaging).thumbnails[0];
    assert.deepEqual(newerTheirs?.layers.ada, layer(8, 0.5));
    assert.deepEqual(newerTheirs?.cleared, { ada: 6 });
    const tie = (mergePackaging(base, side(4, 0.2), side(4, 0.7)) as Packaging).thumbnails[0];
    assert.deepEqual(tie?.layers.ada, layer(4, 0.7), "a tie goes to theirs");
    const one = (mergePackaging(base, side(4, 0.2, 1), pack({ thumbnails: [thumb("k1")] })) as Packaging).thumbnails[0];
    assert.deepEqual([one?.layers.ada, one?.cleared], [layer(4, 0.2), { ada: 1 }], "a layer on one side only is kept");
  }
});

test("merge: a clear racing a new mark leaves the new mark showing", () => {
  const base = pack({ thumbnails: [thumb("k1", { layers: { ada: { by: "Ada", rev: 2, marks: [pen()] } } })] });
  const cleared = pack({ thumbnails: [thumb("k1", { layers: { ada: { by: "Ada", rev: 2, marks: [pen()] } }, cleared: { ada: 2 } })] });
  const marked = pack({ thumbnails: [thumb("k1", { layers: { ada: { by: "Ada", rev: 3, marks: [pen(), pen(0.5)] } } })] });
  for (const [mine, theirs] of [[cleared, marked], [marked, cleared]] as const) {
    const t = (mergePackaging(base, mine, theirs) as Packaging).thumbnails[0];
    assert.ok(t);
    assert.deepEqual(t.cleared, { ada: 2 });
    assert.equal(t.layers.ada?.rev, 3);
    assert.equal(layerShown(t, "ada"), true);
  }
  const unclear = pack({ thumbnails: [thumb("k1", { layers: { ada: { by: "Ada", rev: 2, marks: [pen()] } } })] });
  const t = (mergePackaging(cleared, unclear, cleared) as Packaging).thumbnails[0];
  assert.equal(t?.cleared, undefined, "an unclear on one side wins over an unchanged clear");
});

test("merge: pairs follow their thumbnail and title, and the merged list is normalised", () => {
  const base = pack({ thumbnails: [thumb("k1")], titles: [{ id: "t1", text: "One" }] });
  const mine = pack({ thumbnails: [thumb("k1")], titles: [{ id: "t1", text: "One" }], pairs: [{ id: "p1", thumb: "k1", title: "t1" }] });
  const theirs = pack({ thumbnails: [], titles: [{ id: "t1", text: "One" }] });
  const out = mergePackaging(base, mine, theirs) as Packaging;
  assert.deepEqual(out.thumbnails, []);
  assert.deepEqual(out.pairs, [], "a pair whose thumbnail the other side removed is dropped");
  const full = Array.from({ length: 6 }, (_, i) => thumb("km" + i));
  const other = Array.from({ length: 6 }, (_, i) => thumb("kt" + i));
  const both = mergePackaging(pack(), pack({ thumbnails: full }), pack({ thumbnails: other })) as Packaging;
  assert.deepEqual(both.thumbnails.map((t) => t.id), [...other, ...full].map((t) => t.id));
});

function opened(packaging?: unknown) {
  const h = harness();
  const raw = rawScript("Harbour");
  if (packaging !== undefined) raw.packaging = packaging;
  h.session.adopt(raw);
  h.log.length = 0;
  h.published.length = 0;
  return h;
}

function packagingOf(h: ReturnType<typeof harness>): Packaging | undefined {
  const text = h.session.read(function (doc: DocumentView | null) { return doc ? JSON.stringify(doc["packaging"] ?? null) : "null"; });
  return (JSON.parse(text) ?? undefined) as Packaging | undefined;
}

function applies(h: ReturnType<typeof harness>, command: Command): void {
  const out = runConfined(h.session, command);
  assert.equal(out.kind, "applied", command.name + " applied");
  const g = h.session.generation();
  assert.deepEqual(h.log, ["undo.record", "dirty:" + g, "draft:" + g, "save:" + g, "publish:edit"], command.name + " records undo once");
  h.log.length = 0;
}

function noop(h: ReturnType<typeof harness>, command: Command): void {
  const before = JSON.stringify(packagingOf(h));
  assert.deepEqual(runConfined(h.session, command), { kind: "noop" }, command.name + " is a no-op");
  assert.equal(JSON.stringify(packagingOf(h)), before);
  assert.deepEqual(h.log, []);
}

const seq = () => { let n = 0; return { id: (prefix: string) => prefix + "-" + (++n), docId: () => "d" + "1".repeat(32) }; };

test("commands: thumbnails are added up to ten, then refused; remove takes its pairs with it", () => {
  const h = opened();
  const ids = seq();
  applies(h, addThumbnailCommand({ imageRef: pic("a"), name: "First" }, ids));
  assert.deepEqual(packagingOf(h), { thumbnails: [{ id: "pk-1", imageRef: pic("a"), name: "First", note: "", layers: {} }], titles: [], pairs: [] });
  noop(h, addThumbnailCommand({ imageRef: { sha256: "bad" }, name: "Broken" }, ids));
  for (let i = 1; i < MAX_THUMBNAILS; i++) applies(h, addThumbnailCommand({ imageRef: pic(i.toString(16)), name: "" }, ids));
  noop(h, addThumbnailCommand({ imageRef: pic("f"), name: "Eleventh" }, ids));
  applies(h, addTitleCommand("A title", ids));
  const title = packagingOf(h)?.titles[0]?.id as string;
  applies(h, addPairCommand("pk-1", title, ids));
  noop(h, addPairCommand("pk-1", title, ids));
  noop(h, addPairCommand("missing", title, ids));
  applies(h, removeThumbnailCommand("pk-1"));
  assert.equal(packagingOf(h)?.thumbnails.length, MAX_THUMBNAILS - 1);
  assert.deepEqual(packagingOf(h)?.pairs, []);
  noop(h, removeThumbnailCommand("pk-1"));
});

test("commands: rename, note, favourite and reorder a thumbnail", () => {
  const h = opened({ thumbnails: [thumb("k1"), thumb("k2"), thumb("k3")] });
  applies(h, renameThumbnailCommand("k2", "  Bold <b>red</b> "));
  noop(h, renameThumbnailCommand("k2", "Bold <b>red</b>"));
  applies(h, setThumbnailNoteCommand("k2", "Bigger text"));
  applies(h, setFavouriteCommand("k2", true));
  noop(h, setFavouriteCommand("k2", true));
  applies(h, moveThumbnailCommand("k3", 0));
  noop(h, moveThumbnailCommand("k3", 0));
  noop(h, moveThumbnailCommand("k3", 7));
  const p = packagingOf(h) as Packaging;
  assert.deepEqual(p.thumbnails.map((t) => t.id), ["k3", "k1", "k2"]);
  assert.deepEqual([p.thumbnails[2]?.name, p.thumbnails[2]?.note, p.thumbnails[2]?.favourite], ["Bold <b>red</b>", "Bigger text", true]);
  applies(h, setFavouriteCommand("k2", false));
  assert.equal("favourite" in ((packagingOf(h) as Packaging).thumbnails[2] as object), false);
  noop(h, renameThumbnailCommand("k9", "Nobody"));
});

test("commands: one person's layer, cleared and uncleared; a mark after a clear shows again", () => {
  const h = opened({ thumbnails: [thumb("k1")] });
  applies(h, setLayerMarksCommand("k1", "Ada", [pen()]));
  const layer = () => (packagingOf(h) as Packaging).thumbnails[0];
  assert.deepEqual(layer()?.layers, { ada: { by: "Ada", rev: 1, marks: [pen()] } });
  noop(h, setLayerMarksCommand("k1", "ada", [pen()]));
  applies(h, setLayerMarksCommand("k1", " ADA ", [pen(), pen(0.4)]));
  assert.equal(layer()?.layers.ada?.rev, 2);
  assert.equal(layer()?.layers.ada?.by, "ADA");
  const cleared = editPackaging(packagingOf(h), clearLayer("k1", "Ada"))?.value as Packaging;
  assert.deepEqual(cleared.thumbnails[0]?.cleared, { ada: 2 });
  assert.equal(layerShown(cleared.thumbnails[0], "ada"), false);
  assert.equal(editPackaging(cleared, clearLayer("k1", "Ada")), null);
  assert.equal(editPackaging(cleared, clearLayer("k1", "Bo")), null);
  const uncleared = editPackaging(cleared, unclearLayer("k1", "Ada"))?.value as Packaging;
  assert.equal(uncleared.thumbnails[0]?.cleared, undefined);
  assert.equal(editPackaging(uncleared, unclearLayer("k1", "Ada")), null);

  const later = opened(cleared);
  const again = () => (packagingOf(later) as Packaging).thumbnails[0];
  applies(later, setLayerMarksCommand("k1", "Ada", [pen(0.7)]));
  assert.equal(again()?.layers.ada?.rev, 3);
  assert.equal(layerShown(again() as Packaging["thumbnails"][number], "ada"), true);
  applies(later, setLayerMarksCommand("k1", "Ada", []));
  assert.deepEqual(again()?.layers, {}, "erasing every mark removes the layer");
  applies(later, setLayerMarksCommand("k1", "Ada", [pen()]));
  assert.equal(again()?.layers.ada?.rev, 3, "a new layer starts above the stored clear");
  assert.equal(layerShown(again() as Packaging["thumbnails"][number], "ada"), true);
  noop(later, setLayerMarksCommand("k1", "", [pen()]));
  noop(later, setLayerMarksCommand("k9", "Ada", [pen()]));
});

test("commands: titles are added, edited, reordered and removed; a blank or overlong one is refused or capped", () => {
  const h = opened();
  const ids = seq();
  applies(h, addTitleCommand("First", ids));
  applies(h, addTitleCommand("y".repeat(140), ids));
  noop(h, addTitleCommand("   ", ids));
  const [one, two] = (packagingOf(h) as Packaging).titles.map((t) => t.id) as [string, string];
  assert.equal((packagingOf(h) as Packaging).titles[1]?.text, "y".repeat(TITLE_MAX));
  applies(h, editTitleCommand(one, "First, edited"));
  noop(h, editTitleCommand(one, "First, edited"));
  noop(h, editTitleCommand(one, " "));
  applies(h, moveTitleCommand(two, 0));
  assert.deepEqual((packagingOf(h) as Packaging).titles.map((t) => t.text), ["y".repeat(TITLE_MAX), "First, edited"]);
  applies(h, addThumbnailCommand({ imageRef: pic("a"), name: "" }, ids));
  applies(h, addPairCommand((packagingOf(h) as Packaging).thumbnails[0]?.id as string, one, ids));
  applies(h, removeTitleCommand(one));
  assert.deepEqual((packagingOf(h) as Packaging).pairs, []);
  applies(h, removeTitleCommand(two));
  applies(h, removeThumbnailCommand((packagingOf(h) as Packaging).thumbnails[0]?.id as string));
  assert.equal(packagingOf(h), undefined, "removing the last item removes the field");
});

test("commands: a pair is marked ready for approval and back, and ready is true or absent", () => {
  const h = opened({ thumbnails: [thumb("k1")], titles: [{ id: "t1", text: "One" }], pairs: [{ id: "p1", thumb: "k1", title: "t1" }] });
  applies(h, setPairReadyCommand("p1", true));
  assert.deepEqual((packagingOf(h) as Packaging).pairs, [{ id: "p1", thumb: "k1", title: "t1", ready: true }]);
  noop(h, setPairReadyCommand("p1", true));
  noop(h, setPairReadyCommand("p9", true));
  applies(h, setPairReadyCommand("p1", false));
  assert.equal("ready" in ((packagingOf(h) as Packaging).pairs[0] as object), false);
  noop(h, setPairReadyCommand("p1", false));
  const odd = normalizePackaging({ thumbnails: [thumb("k1")], titles: [{ id: "t1", text: "One" }], pairs: [{ id: "p1", thumb: "k1", title: "t1", ready: "yes" }] });
  assert.equal("ready" in ((odd as Packaging).pairs[0] as object), false);
});

test("merge: ready for approval follows the side that changed it", () => {
  const value = (ready: boolean) => pack({ thumbnails: [thumb("k1")], titles: [{ id: "t1", text: "One" }],
    pairs: [ready ? { id: "p1", thumb: "k1", title: "t1", ready: true } : { id: "p1", thumb: "k1", title: "t1" }] });
  assert.equal((mergePackaging(value(false), value(true), value(false)) as Packaging).pairs[0]?.ready, true);
  assert.equal((mergePackaging(value(false), value(false), value(true)) as Packaging).pairs[0]?.ready, true);
  assert.equal((mergePackaging(value(true), value(false), value(true)) as Packaging).pairs[0]?.ready, undefined);
  assert.equal((mergePackaging(undefined, value(true), value(false)) as Packaging).pairs[0]?.ready, undefined);
  const copy = (id: string, ready: boolean) => pack({ thumbnails: [thumb("k1")], titles: [{ id: "t1", text: "One" }],
    pairs: [ready ? { id, thumb: "k1", title: "t1", ready: true } : { id, thumb: "k1", title: "t1" }] });
  const base = pack({ thumbnails: [thumb("k1")], titles: [{ id: "t1", text: "One" }] });
  for (const [mine, theirs] of [[copy("p1", false), copy("p2", true)], [copy("p2", true), copy("p1", false)]]) {
    const kept = mergePackaging(base, mine, theirs) as Packaging;
    assert.deepEqual(kept.pairs.map((p) => [p.thumb, p.title, p.ready]), [["k1", "t1", true]], "a pair kept twice, ready on either copy, stays ready");
  }
});

test("commands: a pair is removed by id", () => {
  const h = opened({ thumbnails: [thumb("k1")], titles: [{ id: "t1", text: "One" }], pairs: [{ id: "p1", thumb: "k1", title: "t1" }] });
  applies(h, removePairCommand("p1"));
  assert.deepEqual((packagingOf(h) as Packaging).pairs, []);
  noop(h, removePairCommand("p1"));
});

test("commands are refused while editing is not allowed", () => {
  const h = opened({ thumbnails: [thumb("k1")] });
  h.deny("review");
  assert.deepEqual(runConfined(h.session, renameThumbnailCommand("k1", "No")), { kind: "rejected", reason: "review" });
});
