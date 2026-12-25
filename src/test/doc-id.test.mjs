import { normalizeDocId } from "../../shared/doc-id-policy.ts";
import { deriveDocId, sha256Bytes } from "../core/document/ids.ts";
import "./_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { decideDuplicateLoser } from "../../shared/doc-id-policy.ts";
import { migrateDocument } from "../bootstrap/startup/document-entry.ts";
import { createHash } from "node:crypto";
import { migrateRows } from "../bootstrap/document-ports.ts";

const ID_A = "d" + "1".repeat(32);
const ID_B = "d" + "2".repeat(32);

test("sha256Bytes agrees with node:crypto at every padding boundary, and on views", () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) >>> 24;
  for (let n = 0; n <= 200; n++) {
    const b = new Uint8Array(n).map(rnd);
    assert.equal(sha256Bytes(b), createHash("sha256").update(b).digest("hex"), "length " + n);
  }
  const big = new Uint8Array(300).map(rnd);
  const view = big.subarray(37, 37 + 150);
  assert.equal(sha256Bytes(view), createHash("sha256").update(view).digest("hex"));
  assert.equal(sha256Bytes(Array.from(view)), sha256Bytes(view));
});

test("normalizeDocId treats anything but the canonical shape as absent", () => {
  assert.equal(normalizeDocId(ID_A), ID_A);
  assert.equal(normalizeDocId("../../x"), "");
  assert.equal(normalizeDocId(("d" + "a".repeat(32)).toUpperCase()), "");
  assert.equal(normalizeDocId(" " + ID_A), "");
  assert.equal(normalizeDocId(ID_A + "0"), "");
  assert.equal(normalizeDocId("d" + "1".repeat(31)), "");
  assert.equal(normalizeDocId(42), "");
  assert.equal(normalizeDocId(null), "");
  assert.equal(normalizeDocId("<img>"), "");
});

test("a hostile or missing id is re-minted; a valid one is kept", () => {
  const h = (v) => migrateRows({ title: "T", rows: [], docId: v }).docId;
  for (const hostile of ["../../x", ("d" + "a".repeat(32)).toUpperCase(), 42, "<img>", "", null]) {
    const out = h(hostile);
    assert.match(out, /^d[0-9a-f]{32}$/, "re-minted from " + JSON.stringify(hostile));
    assert.notEqual(out, hostile);
  }
  assert.equal(h("d" + "0".repeat(32)), "d" + "0".repeat(32));
});

test("migrateDocument derives a file's id from its bytes, not from today's migration", () => {
  const raw = { title: "Legacy", rows: [{ id: "r1", audioText: "one" }] };
  const seed = JSON.stringify(raw);
  const out = migrateDocument(JSON.parse(seed), { kind: "file" });
  assert.equal(out.docId, deriveDocId("splitpage-file", seed));
  assert.equal(migrateDocument(JSON.parse(seed), { kind: "file" }).docId, out.docId);
  const other = { title: "Legacy!", rows: [{ id: "r1", audioText: "one" }] };
  assert.notEqual(migrateDocument(other, { kind: "file" }).docId, out.docId);
});

test("a legacy file with a picture keeps its id: the seed is read before the image is interned (#82)", () => {
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const seed = JSON.stringify({ title: "Legacy", rows: [{ id: "r1", audioText: "one", visualImage: png }] });
  const out = migrateDocument(JSON.parse(seed), { kind: "file" });
  assert.equal(out.docId, deriveDocId("splitpage-file", seed));
  assert.ok(out.rows[0].imageRef && !("visualImage" in out.rows[0]), "and the picture did become a ref");
});

test("migrateDocument keeps an id the file already carries", () => {
  const out = migrateDocument({ docId: ID_A, title: "T", rows: [] }, { kind: "file" });
  assert.equal(out.docId, ID_A);
});

test("migrateDocument's server origin: the known id wins, then the derived one", () => {
  const known = migrateDocument({ title: "T", rows: [] },
    { kind: "server", serverId: "srv-1", fallbackId: ID_B });
  assert.equal(known.docId, ID_B);

  const derived = migrateDocument({ title: "T", rows: [] }, { kind: "server", serverId: "srv-1" });
  assert.equal(derived.docId, deriveDocId("splitpage-server-doc", "srv-1"));

  const nothing = migrateDocument({ title: "T", rows: [] }, { kind: "server" });
  assert.match(nothing.docId, /^d[0-9a-f]{32}$/);
  assert.notEqual(nothing.docId, deriveDocId("splitpage-server-doc", ""));
});

test("migrateDocument with nothing to derive from keeps migrateRows' random id", () => {
  const a = migrateDocument({ title: "T", rows: [] }, { kind: "fresh" });
  const b = migrateDocument({ title: "T", rows: [] }, { kind: "fresh" });
  assert.match(a.docId, /^d[0-9a-f]{32}$/);
  assert.notEqual(a.docId, b.docId);
});

test("decideDuplicateLoser: pure, and symmetric", () => {
  const claim = (over) => Object.assign({ docId: ID_A, home: "file:a.md", at: 100, nonce: "n1" }, over);

  assert.equal(decideDuplicateLoser(claim(), claim({ home: "file:b.md", at: 200, nonce: "n2" })).nonce, "n2");
  assert.equal(decideDuplicateLoser(claim(), claim({ docId: ID_B, home: "file:b.md", at: 200, nonce: "n2" })), null);
  assert.equal(decideDuplicateLoser(claim(), claim({ at: 200, nonce: "n2" })), null);
  assert.equal(decideDuplicateLoser(claim({ nonce: "nX" }), claim({ home: "file:b.md", nonce: "nX" })), null);
  assert.equal(decideDuplicateLoser(claim({ nonce: "aaa" }), claim({ home: "file:b.md", nonce: "bbb" })).nonce, "bbb");

  const a = claim({ nonce: "aaa" }), b = claim({ home: "file:b.md", at: 200, nonce: "bbb" });
  assert.equal(decideDuplicateLoser(a, b), decideDuplicateLoser(b, a));

  assert.equal(decideDuplicateLoser(null, claim()), null);
  assert.equal(decideDuplicateLoser(claim(), "not an object"), null);
});
