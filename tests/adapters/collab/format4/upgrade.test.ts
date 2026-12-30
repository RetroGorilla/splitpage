import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import * as f from "../../../../src/adapters/collab/format4/index.ts";
import { open, seed } from "../native/restore-harness.ts";
import { storedCopy } from "../native/stored-old-formats.ts";

after(() => { dom.window.close(); });

function edit(bytes: Uint8Array, change: (title: Y.Text) => void) {
  const session = open(bytes);
  try {
    const title = session.ydoc.getMap("meta").get("title");
    assert(title instanceof Y.Text);
    change(title);
    return session.encodeState();
  } finally { session.close(); }
}

for (const format of [1, 2, 3]) {
  test("Format " + format + " upgrades once and retains the conversion cut after new edits", () => {
    const first = storedCopy("restore 1"), source = storedCopy("restore " + String(format));
    const original = source.slice();
    const head = edit(source, title => title.insert(0, "New "));
    const state = f.upgradeNativeToFormat4(head);
    const current = f.createFormat4Session(state);
    try {
      const { meta } = current.roots;
      assert.equal(meta.get("sourceFormat"), format);
      assert.deepEqual(meta.get("sourceBaseline"), head);
      assert.deepEqual(meta.get("sourceStateVector"), Y.encodeStateVectorFromUpdate(head));
      assert.ok(meta.get("conversionId"));
      assert.ok(meta.get("generation"));
      assert.throws(() => f.upgradeNativeToFormat4(state));
      assert(f.insertText(current, "A", 0, "after"));
      const updated = Y.encodeStateAsUpdate(current.doc);
      for (const copy of [first, source, head]) {
        assert.deepEqual(f.returningNativeCopyToFormat4(updated, copy), { kind: "covered" });
      }
      assert.deepEqual(source, original);
      for (const [copy, expected] of [[edit(source, title => title.insert(0, "Old ")), "Old Before"],
        [edit(source, title => title.delete(0, 1)), "efore"]] as const) {
        const result = f.returningNativeCopyToFormat4(updated, copy);
        assert.equal(result.kind, "recovery");
        assert.deepEqual(result.original, copy);
        const file = JSON.parse(result.file) as Record<string, unknown>;
        assert.equal(file.docId, undefined);
        assert.equal(file.title, expected);
      }
    } finally { current.doc.destroy(); }
  });
}

test("a returning copy that only gained a picture is kept for recovery with that picture", () => {
  const source = seed(), state = f.upgradeNativeToFormat4(source), session = open(source);
  try {
    const imageRef = { sha256: "1".repeat(64), width: 1, height: 1, mime: "image/png" };
    session.ydoc.getMap<Y.Map<unknown>>("beats").get("A")?.set("gallery", JSON.stringify({ imageRef }));
    assert.deepEqual(session.document().rows[0]?.imageRef, imageRef);
    const device = session.encodeState(), result = f.returningNativeCopyToFormat4(state, device);
    assert.equal(result.kind, "recovery");
    assert.deepEqual(result.original, device);
    assert.match(result.file, new RegExp(imageRef.sha256));
  } finally { session.close(); }
});

test("unrelated scripts, malformed states, fresh Format 4 and invalid metadata are invalid", () => {
  const source = seed(), state = f.upgradeNativeToFormat4(source);
  const current = f.createFormat4Session(state), fresh = f.createFormat4Session();
  try {
    for (const bytes of [seed({ docId: "other" }), state, source.slice(0, -1)]) {
      assert.deepEqual(f.returningNativeCopyToFormat4(state, bytes), { kind: "invalid" });
    }
    for (const key of ["generation", "conversionId", "sourceFormat", "sourceBaseline", "sourceStateVector"]) {
      const value = current.roots.meta.get(key);
      current.roots.meta.delete(key);
      assert.equal(f.returningNativeCopyToFormat4(Y.encodeStateAsUpdate(current.doc), source).kind, "invalid");
      current.roots.meta.set(key, value);
    }
    for (const bytes of [state.slice(0, -1), Y.encodeStateAsUpdate(fresh.doc)]) {
      assert.equal(f.returningNativeCopyToFormat4(bytes, source).kind, "invalid");
    }
  } finally { current.doc.destroy(); fresh.doc.destroy(); }
});

test("a copy of another conversion of the same file and a partial copy are invalid", () => {
  const source = storedCopy("restore 1"), state = f.upgradeNativeToFormat4(source), foreign = new Y.Doc(), edited = open(source);
  try {
    Y.applyUpdate(foreign, source);
    const births = foreign.getMap("births");
    births.clear();
    births.set("creation-2", { at: "2026-11-19T00:00:00Z", by: "converter" });
    assert.deepEqual(f.returningNativeCopyToFormat4(state, Y.encodeStateAsUpdate(foreign)), { kind: "invalid" });
    const vector = Y.encodeStateVector(edited.ydoc);
    edited.ydoc.getMap("meta").set("wordsPerMinute", "150");
    const partial = Y.encodeStateAsUpdate(edited.ydoc, vector);
    assert.throws(() => f.upgradeNativeToFormat4(partial), /Incomplete script/);
    assert.deepEqual(f.returningNativeCopyToFormat4(state, partial), { kind: "invalid" });
  } finally { foreign.destroy(); edited.close(); }
});

test("hidden units refuse conversion but preserve a returning device copy for recovery", () => {
  const source = seed(), session = open(source);
  try {
    const visual = session.ydoc.getMap<Y.Text>("visuals").get("A");
    assert(visual);
    visual.insert(0, "offline\u200b");
    const device = session.encodeState();
    assert.throws(() => f.upgradeNativeToFormat4(device), /Malformed native cell/);
    const result = f.returningNativeCopyToFormat4(f.upgradeNativeToFormat4(source), device);
    assert.equal(result.kind, "recovery");
    assert.deepEqual(result.original, device);
    assert.match(result.file, /offline/);
  } finally { session.close(); }
});
