import assert from "node:assert/strict";
import { test } from "node:test";
import { changeNativePackaging } from "../../../../src/adapters/collab/native/packaging.ts";
import type { NativePackagingChange } from "../../../../src/adapters/collab/native/packaging.ts";
import { readNativeOnce } from "../../../../src/adapters/collab/native/reader.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { openNativeUndo } from "../../../../src/adapters/collab/native/undo-commands.ts";
import { decodeNativeValue, encodeNativeValue } from "../../../../src/adapters/collab/native/values.ts";
import { sharedPackagingClearedField, sharedPackagingKey } from "../../../../src/core/collab/projection/packaging.ts";
import { layerShown } from "../../../../src/core/document/packaging.ts";
import type { Packaging } from "../../../../src/core/document/packaging.ts";
import { publishKit } from "../../../../src/core/production/publish-kit.ts";
import { convertedScript, joinedScript } from "./helpers.ts";
import { registryCopies, registryReload, registrySource } from "./registry-harness.ts";

const picture = (ch: string) => ({ sha256: ch.repeat(64), width: 1280, height: 720, mime: "image/png" });
const pen = (x: number) => ({ kind: "pen" as const, color: "#e5383b", width: 0.01, points: [x, 0.1, 0.25, 0.3] });
const seeded: Packaging = {
  thumbnails: [
    { id: "K1", imageRef: picture("a"), name: "First", note: "", layers: { ada: { by: "Ada", rev: 1, marks: [pen(0.1)] } } },
    { id: "K2", imageRef: picture("b"), name: "Second", note: "", layers: {} },
    { id: "K3", imageRef: picture("c"), name: "Third", note: "", layers: {} }
  ],
  titles: [{ id: "T1", text: "One" }, { id: "T2", text: "Two" }],
  pairs: [{ id: "P1", thumb: "K1", title: "T1" }]
};
const source = () => registrySource({ packaging: structuredClone(seeded) });

function packagingOf(script: NativeScript): Packaging | undefined {
  return script.reader.document().packaging;
}

function write(script: NativeScript, change: NativePackagingChange): string | undefined {
  const outcome = changeNativePackaging(script, change);
  assert.equal(outcome.kind, "written", JSON.stringify(change));
  return "created" in outcome ? outcome.created : undefined;
}

function thumb(script: NativeScript, id: string) {
  return packagingOf(script)?.thumbnails.find(item => item.id === id);
}

test("conversion writes the packaging root and keeps packaging out of meta.extra", () => {
  const script = convertedScript(source());
  try {
    assert.deepEqual(packagingOf(script), seeded);
    const extra = decodeNativeValue(script.roots.meta.get("extra"))?.value as Record<string, unknown>;
    assert.equal(Object.hasOwn(extra, "packaging"), false);
    assert.deepEqual([...script.roots.packaging.keys()].sort(),
      ["pair:P1", "thumb:K1", "thumb:K2", "thumb:K3", "title:T1", "title:T2"]);
    const again = convertedScript(registryReload(script.reader.document()), 3);
    try { assert.deepEqual(packagingOf(again), seeded); } finally { again.doc.destroy(); }
  } finally { script.doc.destroy(); }
});

test("concurrent thumbnail adds both survive in both delivery orders", () => {
  registryCopies((left, right, settle) => {
    const one = write(left, { kind: "addThumbnail", imageRef: picture("d"), name: "Left" });
    const two = write(right, { kind: "addThumbnail", imageRef: picture("e"), name: "Right" });
    assert.ok(one && two && one !== two);
    settle();
    assert.deepEqual(packagingOf(left)?.thumbnails.map(item => item.name).sort(), ["First", "Left", "Right", "Second", "Third"]);
  }, undefined, source());
});

test("two people's description fields all survive, and a cleared one goes for both", () => {
  registryCopies((left, right, settle) => {
    write(left, { kind: "publish", patch: { opening: "Hi", "link-a-on": true } });
    write(right, { kind: "publish", patch: { ending: "Bye", "chapter-S1-at": 65 } });
    settle();
    const all = { opening: "Hi", "link-a-on": true, ending: "Bye", "chapter-S1-at": 65 };
    assert.deepEqual([packagingOf(left)?.publish, packagingOf(right)?.publish], [all, all]);
    write(left, { kind: "publish", patch: { opening: null } });
    settle();
    assert.equal(packagingOf(right)?.publish?.["opening"], undefined);
    write(right, { kind: "publish", patch: { opening: "Again" } });
    settle();
    assert.equal(packagingOf(left)?.publish?.["opening"], "Again");
    assert.deepEqual(packagingOf(left)?.titles, seeded.titles);
  }, undefined, source());
});

test("undoing a description edit keeps what a co-writer changed in another field", () => {
  registryCopies((left, right, settle) => {
    write(left, { kind: "publish", patch: { opening: "Old", ending: "Bye" } });
    settle();
    const undo = openNativeUndo(right);
    try {
      undo.stopCapturing();
      write(right, { kind: "publish", patch: { opening: "New", "credit-a-own": true } });
      write(left, { kind: "publish", patch: { ending: "See you" } });
      settle();
      assert.equal(undo.undo().kind, "written");
      settle();
      for (const script of [left, right]) assert.deepEqual(packagingOf(script)?.publish, { opening: "Old", ending: "See you" });
      assert.equal(undo.redo().kind, "written");
      settle();
      assert.deepEqual(packagingOf(left)?.publish, { opening: "New", ending: "See you", "credit-a-own": true });
    } finally { undo.destroy(); }
  }, undefined, source(), true);
});

const NO_SOURCES = { scenes: [], total: 0, links: [], credits: [], firstWords: "" };
const linkNames = (script: NativeScript) => publishKit(NO_SOURCES, packagingOf(script)?.publish ?? {}).links.map(link => link.name);

test("a hand-added row renamed by one person while another removes it still shows its new name", () => {
  registryCopies((left, right, settle) => {
    write(left, { kind: "publish", patch: { "link-own-a-own": true, "link-own-a-name": "Shop" } });
    settle();
    write(left, { kind: "publish", patch: { "link-own-a-own": true, "link-own-a-name": "My shop" } });
    write(right, { kind: "publish", patch: { "link-own-a-own": null, "link-own-a-name": null } });
    settle();
    assert.deepEqual([linkNames(left), linkNames(right)], [["My shop"], ["My shop"]]);
  }, undefined, source());
});

test("undoing an added row keeps the row while it holds a co-writer's words", () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(right);
    try {
      write(right, { kind: "publish", patch: { "link-own-a-own": true } });
      settle();
      write(left, { kind: "publish", patch: { "link-own-a-own": true, "link-own-a-name": "Their shop" } });
      settle();
      undo.undo();
      settle();
      assert.deepEqual([linkNames(left), linkNames(right)], [["Their shop"], ["Their shop"]]);
    } finally { undo.destroy(); }
  }, undefined, source(), true);
});

test("a script with a description converts and comes back the same", () => {
  const publish = { opening: "Hi\nthere", "chapter-S1-at": 0, "link-a-on": false };
  const script = convertedScript(registrySource({ packaging: { ...structuredClone(seeded), publish } }));
  try { assert.deepEqual(packagingOf(script)?.publish, publish); } finally { script.doc.destroy(); }
});

test("edits on different fields of one thumbnail all survive", () => {
  registryCopies((left, right, settle) => {
    write(left, { kind: "renameThumbnail", id: "K2", name: "Renamed" });
    write(right, { kind: "thumbnailNote", id: "K2", note: "Brighter" });
    write(right, { kind: "favourite", id: "K2", on: true });
    settle();
    const k2 = thumb(left, "K2");
    assert.deepEqual([k2?.name, k2?.note, k2?.favourite], ["Renamed", "Brighter", true]);
  }, undefined, source());
});

test("a pair marked ready for approval reaches the other copy and survives a reload", () => {
  registryCopies((left, right, settle) => {
    write(left, { kind: "pairReady", id: "P1", on: true });
    write(right, { kind: "addPair", thumb: "K2", title: "T2" });
    settle();
    assert.deepEqual(packagingOf(right)?.pairs.map(pair => [pair.thumb, pair.title, pair.ready ?? false]),
      [["K1", "T1", true], ["K2", "T2", false]]);
    assert.deepEqual(packagingOf(left)?.pairs, packagingOf(right)?.pairs);
    assert.equal(changeNativePackaging(right, { kind: "pairReady", id: "P1", on: true }).kind, "unchanged");
    const again = convertedScript(registryReload(right.reader.document()), 3);
    try { assert.deepEqual(packagingOf(again), packagingOf(right)); } finally { again.doc.destroy(); }
  }, undefined, source());
});

test("the same pair kept on both copies stays ready whichever copy was marked, and unmarking clears both", () => {
  registryCopies((left, right, settle) => {
    const one = write(left, { kind: "addPair", thumb: "K3", title: "T2" });
    const two = write(right, { kind: "addPair", thumb: "K3", title: "T2" });
    assert.ok(one && two && one !== two);
    const later = [one, two].sort()[1] as string, marker = later === one ? left : right;
    write(marker, { kind: "pairReady", id: later, on: true });
    settle();
    const shown = (script: NativeScript) => packagingOf(script)?.pairs.filter(pair => pair.thumb === "K3");
    assert.deepEqual(shown(left)?.map(pair => pair.ready), [true]);
    assert.deepEqual(shown(right)?.map(pair => pair.ready), [true]);
    const again = convertedScript(registryReload(left.reader.document()), 3);
    try { assert.equal(packagingOf(again)?.pairs.find(pair => pair.thumb === "K3")?.ready, true); } finally { again.doc.destroy(); }
    const undo = openNativeUndo(right);
    try {
      undo.stopCapturing();
      write(right, { kind: "pairReady", id: (shown(right)?.[0]?.id) as string, on: false });
      settle();
      assert.deepEqual([shown(left)?.[0]?.ready, shown(right)?.[0]?.ready], [undefined, undefined]);
      assert.equal(undo.undo().kind, "written");
      settle();
      assert.deepEqual([shown(left)?.[0]?.ready, shown(right)?.[0]?.ready], [true, true]);
    } finally { undo.destroy(); }
  }, undefined, source(), true);
});

test("clearing a ready pair also clears a removed copy, so undoing that removal does not bring the mark back", () => {
  registryCopies((left, right, settle) => {
    const first = write(left, { kind: "addPair", thumb: "K3", title: "T2" }) as string;
    write(left, { kind: "pairReady", id: first, on: true });
    settle();
    const undo = openNativeUndo(right);
    try {
      undo.stopCapturing();
      write(right, { kind: "removePair", id: first });
      undo.stopCapturing();
      settle();
      const second = write(left, { kind: "addPair", thumb: "K3", title: "T2" }) as string;
      write(left, { kind: "pairReady", id: second, on: true });
      write(left, { kind: "pairReady", id: second, on: false });
      settle();
      assert.equal(undo.undo().kind, "written");
      settle();
      const shown = packagingOf(left)?.pairs.filter(pair => pair.thumb === "K3") ?? [];
      assert.equal(shown.length, 1);
      assert.equal(shown[0]?.ready, undefined);
      assert.deepEqual(packagingOf(right)?.pairs, packagingOf(left)?.pairs);
    } finally { undo.destroy(); }
  }, undefined, source(), true);
});

test("two people marking the same thumbnail keep both layers", () => {
  registryCopies((left, right, settle) => {
    write(left, { kind: "layerMarks", id: "K2", person: "Ada", marks: [pen(0.2)] });
    write(right, { kind: "layerMarks", id: "K2", person: "Bo", marks: [pen(0.3)] });
    settle();
    const k2 = thumb(left, "K2");
    assert.deepEqual(Object.keys(k2?.layers ?? {}).sort(), ["ada", "bo"]);
    assert.ok(layerShown(k2, "Ada") && layerShown(k2, "Bo"));
  }, undefined, source());
});

test("a stored clear racing a new mark leaves the new mark shown", () => {
  registryCopies((left, right, settle) => {
    const record = left.roots.packaging.get(sharedPackagingKey("thumb", "K1"));
    assert.ok(record);
    record.set(sharedPackagingClearedField("ada"), encodeNativeValue(1));
    assert.equal(layerShown(thumb(left, "K1"), "Ada"), false);
    write(right, { kind: "layerMarks", id: "K1", person: "Ada", marks: [pen(0.4)] });
    settle();
    const k1 = thumb(left, "K1");
    assert.ok(layerShown(k1, "Ada"));
    assert.deepEqual(k1?.layers.ada?.marks, [pen(0.4)]);
  }, undefined, source());
});

test("a removal racing an edit removes the thumbnail, and undoing the removal shows the edit", () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      write(left, { kind: "removeThumbnail", id: "K2" });
      write(right, { kind: "renameThumbnail", id: "K2", name: "Kept edit" });
      write(right, { kind: "removeTitle", id: "T1" });
      settle();
      assert.equal(thumb(left, "K2"), undefined);
      assert.deepEqual(packagingOf(left)?.pairs, []);
      assert.equal(undo.undo().kind, "written");
      settle();
      assert.equal(thumb(left, "K2")?.name, "Kept edit");
    } finally { undo.destroy(); }
  }, undefined, source(), true);
  const script = convertedScript(source());
  try { assert.equal(changeNativePackaging(script, { kind: "renameThumbnail", id: "K9", name: "x" }).kind, "refused"); }
  finally { script.doc.destroy(); }
});

test("reorders converge, and a single reorder lands where it was dropped", () => {
  registryCopies((left, right, settle) => {
    write(left, { kind: "moveThumbnail", id: "K1", to: 2 });
    write(right, { kind: "moveThumbnail", id: "K3", to: 0 });
    write(right, { kind: "moveTitle", id: "T2", to: 0 });
    settle();
    const order = packagingOf(left)?.thumbnails.map(item => item.id);
    assert.deepEqual(order?.slice().sort(), ["K1", "K2", "K3"]);
    assert.ok(order && order.indexOf("K3") < order.indexOf("K2") && order.indexOf("K2") < order.indexOf("K1"));
    assert.deepEqual(packagingOf(left)?.titles.map(item => item.id), ["T2", "T1"]);
  }, undefined, source());
});

test("pairs: a pair added twice shows once, and a pair to a removed title is dropped", () => {
  registryCopies((left, right, settle) => {
    write(left, { kind: "addPair", thumb: "K2", title: "T1" });
    write(right, { kind: "addPair", thumb: "K2", title: "T1" });
    write(left, { kind: "addPair", thumb: "K3", title: "T2" });
    write(right, { kind: "removeTitle", id: "T2" });
    settle();
    assert.deepEqual(packagingOf(left)?.pairs.map(pair => [pair.thumb, pair.title]), [["K1", "T1"], ["K2", "T1"]]);
  }, undefined, source());
});

test("removing a pair added twice at once removes every copy, and undo brings one back", () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      write(left, { kind: "addPair", thumb: "K2", title: "T2" });
      write(right, { kind: "addPair", thumb: "K2", title: "T2" });
      settle();
      const shown = packagingOf(left)?.pairs.find(pair => pair.thumb === "K2");
      assert.ok(shown);
      undo.stopCapturing();
      write(left, { kind: "removePair", id: shown.id });
      settle();
      assert.deepEqual(packagingOf(right)?.pairs.map(pair => pair.id), ["P1"]);
      const saved = convertedScript(registryReload(left.reader.document()), 3);
      try { assert.deepEqual(packagingOf(saved), packagingOf(left)); } finally { saved.doc.destroy(); }
      assert.equal(undo.undo().kind, "written");
      settle();
      assert.deepEqual(packagingOf(right)?.pairs.map(pair => [pair.thumb, pair.title]), [["K1", "T1"], ["K2", "T2"]]);
      const restored = convertedScript(registryReload(right.reader.document()), 3);
      try { assert.deepEqual(packagingOf(restored), packagingOf(right)); } finally { restored.doc.destroy(); }
    } finally { undo.destroy(); }
  }, undefined, source(), true);
});

test("undo and redo restore each packaging operation", () => {
  const changes: NativePackagingChange[] = [
    { kind: "addThumbnail", imageRef: picture("f"), name: "New" },
    { kind: "removeThumbnail", id: "K3" },
    { kind: "moveThumbnail", id: "K1", to: 1 },
    { kind: "renameThumbnail", id: "K1", name: "Changed" },
    { kind: "thumbnailNote", id: "K1", note: "A note" },
    { kind: "favourite", id: "K1", on: true },
    { kind: "favourite", id: "K1", on: false },
    { kind: "layerMarks", id: "K1", person: "Bo", marks: [pen(0.5)] },
    { kind: "layerMarks", id: "K1", person: "Bo", marks: [] },
    { kind: "addTitle", text: "Three" },
    { kind: "editTitle", id: "T1", text: "Uno" },
    { kind: "removeTitle", id: "T2" },
    { kind: "moveTitle", id: "T1", to: 1 },
    { kind: "addPair", thumb: "K2", title: "T1" },
    { kind: "pairReady", id: "P1", on: true },
    { kind: "pairReady", id: "P1", on: false },
    { kind: "removePair", id: "P1" }
  ];
  const script = convertedScript(source()), undo = openNativeUndo(script);
  try {
    for (const change of changes) {
      const before = packagingOf(script);
      undo.stopCapturing();
      write(script, change);
      const after = packagingOf(script);
      assert.notDeepEqual(after, before, change.kind);
      assert.equal(undo.undo().kind, "written", change.kind);
      assert.deepEqual(packagingOf(script), before, change.kind);
      assert.equal(undo.redo().kind, "written", change.kind);
      assert.deepEqual(packagingOf(script), after, change.kind);
    }
  } finally { undo.destroy(); script.doc.destroy(); }
});

test("edits reload from the packaging root on a fresh copy", () => {
  const script = convertedScript(source());
  try {
    write(script, { kind: "layerMarks", id: "K2", person: "Bo", marks: [pen(0.6)] });
    write(script, { kind: "editTitle", id: "T2", text: "Changed" });
    const fresh = joinedScript(script, 7);
    try {
      assert.deepEqual(readNativeOnce(fresh.roots, reader => reader.document().packaging), packagingOf(script));
      assert.equal(thumb(fresh, "K2")?.layers.bo?.marks.length, 1);
    } finally { fresh.doc.destroy(); }
  } finally { script.doc.destroy(); }
});

test("a packaging key in meta.extra is ignored: not read, not edited, not saved", () => {
  const script = convertedScript(registrySource());
  try {
    script.doc.transact(() => { script.roots.meta.set("extra", encodeNativeValue({ packaging: seeded })); });
    assert.equal(packagingOf(script), undefined);
    assert.equal(changeNativePackaging(script, { kind: "renameThumbnail", id: "K1", name: "x" }).kind, "refused");
    assert.equal(script.roots.packaging.size, 0);
    assert.deepEqual(script.reader.pictureReferences().required, []);
    const saved = registryReload(script.reader.document());
    assert.equal(Object.hasOwn(saved, "packaging"), false);
    const again = convertedScript(saved, 3);
    try { assert.equal(packagingOf(again), undefined); } finally { again.doc.destroy(); }
  } finally { script.doc.destroy(); }
});

test("concurrent first edits on different fields of one thumbnail all survive, with reload and undo", () => {
  registryCopies((left, right, settle) => {
    const undo = openNativeUndo(left);
    try {
      write(left, { kind: "renameThumbnail", id: "K1", name: "Alice" });
      write(right, { kind: "thumbnailNote", id: "K1", note: "Bob" });
      write(right, { kind: "layerMarks", id: "K1", person: "Bo", marks: [pen(0.7)] });
      settle();
      const k1 = thumb(left, "K1");
      assert.deepEqual([k1?.name, k1?.note, Object.keys(k1?.layers ?? {}).sort()], ["Alice", "Bob", ["ada", "bo"]]);
      const fresh = joinedScript(left, 11);
      try { assert.deepEqual(packagingOf(fresh), packagingOf(left)); } finally { fresh.doc.destroy(); }
      assert.equal(undo.undo().kind, "written");
      settle();
      assert.deepEqual([thumb(right, "K1")?.name, thumb(right, "K1")?.note], ["First", "Bob"]);
    } finally { undo.destroy(); }
  }, undefined, source(), true);
});

test("removing every packaging record reads as no packaging, even with a packaging key in meta.extra", () => {
  const script = convertedScript(registrySource({ packaging: { thumbnails: [], titles: [{ id: "T1", text: "Old" }], pairs: [] } }));
  try {
    script.doc.transact(() => { script.roots.meta.set("extra", encodeNativeValue({ packaging: seeded })); });
    write(script, { kind: "removeTitle", id: "T1" });
    assert.equal(packagingOf(script), undefined);
    assert.deepEqual(script.reader.pictureReferences().required, []);
  } finally { script.doc.destroy(); }
});

test("adding a thumbnail stops at the add limit and refuses a malformed picture", () => {
  const script = convertedScript(source());
  try {
    for (const ch of "def0123") write(script, { kind: "addThumbnail", imageRef: picture(ch) });
    assert.equal(packagingOf(script)?.thumbnails.length, 10);
    assert.equal(changeNativePackaging(script, { kind: "addThumbnail", imageRef: picture("4") }).kind, "unchanged");
    assert.equal(changeNativePackaging(script, { kind: "addThumbnail", imageRef: { sha256: "nope" } }).kind, "unchanged");
    assert.equal(changeNativePackaging(script, { kind: "addTitle", text: "x".repeat(101) }).kind, "written");
    assert.equal(packagingOf(script)?.titles.at(-1)?.text.length, 100);
  } finally { script.doc.destroy(); }
});
