import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { archivedBeats } from "../../../../src/core/document/archive.ts";
import { toHtml } from "../../../../src/core/text/html.ts";
import { writeGalleryLink } from "../../../../src/adapters/collab/format4/gallery.ts";
import { structure } from "../../../../src/adapters/collab/format4/undo-guard.ts";
import { newNativeShotProp } from "../../../../src/adapters/collab/native/shot-props.ts";
import * as f from "../../../../src/adapters/collab/format4/index.ts";
import type { DocumentShape } from "../../../../src/core/document/validated.ts";
import { cells } from "../native/helpers.ts";
import { pair, sync } from "./fixtures.ts";

after(() => { dom.window.close(); });

const written = (result: { kind: string }) => assert.equal(result.kind, "written");
const clients = [1, 2] as const;
const image = { sha256: "a".repeat(64), width: 10, height: 20, mime: "image/png" };
const other = { ...image, sha256: "b".repeat(64) };

function reopened(s: f.Format4Session, document: DocumentShape) {
  const fresh = f.createFormat4Session(Y.encodeStateAsUpdate(s.doc), 9999);
  try { assert.deepEqual(f.format4ToDocument(fresh), document); }
  finally { fresh.doc.destroy(); }
  const copy = f.createFormat4Session(f.documentToFormat4(document, cells));
  try { assert.deepEqual(f.format4ToDocument(copy), document); }
  finally { copy.doc.destroy(); }
}

function settled(a: f.Format4Session, b: f.Format4Session) {
  sync(a, b);
  const document = f.format4ToDocument(a);
  assert.deepEqual(f.format4ToDocument(b), document);
  reopened(a, document);
  return document;
}

function converted(source: DocumentShape) {
  const s = f.createFormat4Session(f.documentToFormat4(source, cells));
  try { return f.format4ToDocument(s); }
  finally { s.doc.destroy(); }
}

const archive = (s: f.Format4Session, id: string) => structure(s, () => s.roots.fields.set("b:" + id + "/archived", true));

for (const client of clients)
  test(`concurrent archives of different beats merge, Undo unarchives and archived IDs refuse creation, client ${client}`, () => {
    const source = migrateRows({ rows: ["A", "B", "C", "D"].map(id => ({ id, audioText: id.toLowerCase() })) });
    const [a, b] = pair(f.documentToFormat4(source, cells), client);
    try {
      archive(a, "B");
      archive(b, "C");
      assert(f.insertText(b, "B", 1, "!"));
      assert.deepEqual(sync(a, b).map(row => row.id), ["A", "D"]);
      const document = settled(a, b);
      assert.deepEqual(archivedBeats(document).map(row => [row.id, row.audioText]), [["B", "b!"], ["C", "c"]]);
      for (const s of [a, b]) {
        const before = Y.encodeStateAsUpdate(s.doc);
        for (const id of ["A", "B", "C", "D"]) assert.equal(f.createBeat(s, id), false);
        assert.deepEqual(Y.encodeStateAsUpdate(s.doc), before);
      }
      assert(f.createBeat(a, "E"));
      sync(a, b);
      assert.equal(f.createBeat(b, "E"), false);
      written(a.undo());
      written(a.undo());
      assert.deepEqual(sync(a, b).map(row => [row.id, row.audioText]), [["A", "a"], ["B", "b!"], ["D", "d"]]);
      written(b.undo());
      written(b.undo());
      assert.deepEqual(sync(a, b).map(row => [row.id, row.audioText]), [["A", "a"], ["B", "b"], ["C", "c"], ["D", "d"]]);
      assert.deepEqual(settled(a, b), converted(source));
      written(a.redo());
      assert.deepEqual(sync(a, b).map(row => row.id), ["A", "C", "D"]);
      assert.deepEqual(archivedBeats(settled(a, b)).map(row => row.id), ["B"]);
    } finally { a.doc.destroy(); b.doc.destroy(); }
  });

const one = { href: "https://example.test/one" };
const two = { href: "https://example.test/two" };
const three = { name: "notes.pdf", size: 42 };

for (const client of clients)
  for (const later of [false, true])
    test(`concurrent per-part picture edits survive a join and replay through Undo and Redo, client ${client}, later ${later}`, () => {
      const source = migrateRows({ rows: [
        { id: "A", audioText: "a", imageRef: image, imageName: "before", imageLinks: [one, two] },
        { id: "B", audioText: "b", imageRef: other, imageName: "lower" },
      ] });
      const [a, b] = pair(f.documentToFormat4(source, cells), client);
      try {
        const start = f.format4ToDocument(a);
        const key = a.gallery("A")[0]?.key;
        assert.ok(key);
        structure(a, () => a.roots.fields.set(key + "/name", "after"));
        structure(a, () => writeGalleryLink(a.roots.fields, key, -1, two));
        structure(b, () => writeGalleryLink(b.roots.fields, key, 2, three));
        assert(f.joinBeats(b, "A", "B"));
        const merged = settled(a, b);
        assert.deepEqual(f.readSingleBeat(a, "A")?.gallery, [
          { name: "after", ref: image, links: [two, one, three], annotation: null, dataUrl: null },
          { name: "lower", ref: other, links: [], annotation: null, dataUrl: null },
        ]);
        assert.equal(f.readSingleBeat(a, "B"), null);
        assert.deepEqual(merged.rows[0]?.imageLinks, [two, one, three]);
        const [x, y] = later ? [b, a] : [a, b];
        for (const s of [x, x, y, y]) {
          written(s.undo());
          settled(a, b);
        }
        assert.deepEqual(settled(a, b), start);
        for (const s of [y, y, x, x]) written(s.redo());
        assert.deepEqual(settled(a, b), merged);
      } finally { a.doc.destroy(); b.doc.destroy(); }
    });

for (const client of clients)
  test(`concurrent B-roll prop additions and a removal survive projection, reopening and conversion, client ${client}`, () => {
    const source = migrateRows({ rows: [{ id: "A" }],
      brollShots: [{ id: "bs1", name: "Wide", props: [{ id: "t_lamp", name: "lamp" }] }] });
    const [a, b] = pair(f.documentToFormat4(source, cells), client);
    try {
      const props = (s: f.Format4Session) => {
        const map = s.roots.shots.get("bs1")?.get("props");
        assert.ok(map instanceof Y.Map);
        return map as Y.Map<unknown>;
      };
      props(a).set("t_desk", newNativeShotProp({ id: "t_desk", name: "desk" }, null));
      props(b).set("t_chair", newNativeShotProp({ id: "t_chair", name: "chair" }, null));
      const lamp = props(b).get("t_lamp");
      assert.ok(lamp instanceof Y.Map);
      lamp.set("removed", true);
      const document = settled(a, b);
      const names = document.brollShots[0]?.props?.map(prop => prop?.name);
      assert.deepEqual([...(names ?? [])].sort(), ["chair", "desk"]);
    } finally { a.doc.destroy(); b.doc.destroy(); }
  });

const marked = (text: string) => toHtml([{ text, marks: { cmt: ["c1"] } }]);
const comment = {
  id: "c1", rowId: "A", field: "audioText", anchorId: "c1", author: "Alice", body: "check",
  createdAt: "2026-11-19T00:00:00.000Z", quotedText: "alpha", kind: "anchor", resolved: false,
};

function parity(s: f.Format4Session) {
  const anchor = f.commentAnchor(s, "c1");
  const stored = f.format4ToDocument(s).comments[0];
  assert.ok(anchor && stored);
  assert.deepEqual([stored.rowId, stored.field], [anchor.id, anchor.field === "visual" ? "visualText" : "audioText"]);
  return [anchor.id, anchor.field];
}

for (const client of clients)
  test(`the visual-first comment anchor matches the stored comment across splits, moves, joins and Undo, client ${client}`, () => {
    const source = migrateRows({ schema: 2, comments: [comment], rows: [
      { id: "A", audioText: marked("alpha") + toHtml([{ text: " rest", marks: {} }]) },
      { id: "B", audioText: "beta", visualText: marked("shot") },
      { id: "C", audioText: "gamma", visualText: marked("wide") },
    ] });
    const [a, b] = pair(f.documentToFormat4(source, cells), client);
    try {
      const steps: [() => boolean, string[]][] = [
        [() => f.splitBeat(a, "A", 0, "S"), ["S", "narration"]],
        [() => f.moveBlocks(a, ["B"], "A"), ["B", "visual"]],
        [() => f.joinBeats(a, "B", "A"), ["B", "visual"]],
        [() => f.deleteText(a, "B", 0, 4, "visual"), ["S", "narration"]],
        [() => f.moveBlocks(a, ["C"], "B"), ["C", "visual"]],
        [() => f.deleteBeat(a, "C"), ["S", "narration"]],
      ];
      const seen = [parity(a)];
      assert.deepEqual(seen[0], ["A", "narration"]);
      for (const [step, expected] of steps) {
        assert(step());
        sync(a, b);
        assert.deepEqual(parity(a), expected);
        assert.deepEqual(parity(b), expected);
        seen.push(expected);
      }
      for (let i = steps.length - 1; i >= 0; i--) {
        written(a.undo());
        sync(a, b);
        assert.deepEqual(parity(b), seen[i]);
      }
      assert.deepEqual(f.format4ToDocument(b), converted(source));
      assert(f.insertText(b, "A", 0, "x", { "c:c1": true }, "visual"));
      sync(a, b);
      assert.deepEqual(parity(a), ["A", "visual"]);
      reopened(a, f.format4ToDocument(a));
    } finally { a.doc.destroy(); b.doc.destroy(); }
  });
