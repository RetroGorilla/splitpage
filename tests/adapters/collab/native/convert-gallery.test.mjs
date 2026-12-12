import { Buffer } from "node:buffer";
import { URL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import { claimWriter, openWriter } from "../../../../collab-server/storage.ts";
import { declareNativeRoots } from "../../../../src/adapters/collab/native/roots.ts";
import { convertRelay } from "../../../../tools/convert-gallery.mjs";

const bytes = Buffer.from(readFileSync(new URL("./gallery-main-0322ae67.b64", import.meta.url), "utf8"), "base64");

test("offline conversion keeps old cuts, refuses live writers and rolls back exactly", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gallery-upgrade-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  using db = openWriter(dir);
  const head = () => Buffer.from(db.prepare("SELECT state FROM documents WHERE name='A'").get().state);
  db.prepare("INSERT INTO documents(name,state) VALUES ('A',?)").run(bytes);
  {
    using lock = claimWriter(dir);
    assert.ok(lock.isTransaction);
    await assert.rejects(convertRelay(dir, "apply"), /already owns/);
  }
  await convertRelay(dir, "check");
  assert.deepEqual(head(), bytes);
  db.prepare("INSERT INTO documents(name,state) VALUES ('B',?)").run(new Uint8Array([0,0]));
  await assert.rejects(convertRelay(dir, "apply"), /unexpected script/);
  assert.deepEqual(head(), bytes);
  db.exec("DELETE FROM documents WHERE name='B'");
  const { archive } = await convertRelay(dir, "apply");
  const old = new Y.Doc({ gc: false }), current = new Y.Doc({ gc: false });
  declareNativeRoots(old);
  Y.applyUpdate(old, bytes);
  const roots = declareNativeRoots(current);
  Y.applyUpdate(current, head());
  assert.equal(roots.meta.get("format"), 2);
  assert.ok([...roots.beats.get("A").keys()].some(key => key.startsWith("g:")));
  const cut = Y.createDocFromSnapshot(current, Y.snapshot(old));
  assert.equal(declareNativeRoots(cut).beats.get("A").get("gallery"), declareNativeRoots(old).beats.get("A").get("gallery"));
  cut.destroy();
  current.destroy();
  old.destroy();
  await assert.rejects(convertRelay(dir, "apply"), /unexpected script/);
  const converted = head();
  db.prepare("UPDATE documents SET state=?").run(bytes);
  await assert.rejects(convertRelay(dir, "rollback", archive), /changed/);
  db.prepare("UPDATE documents SET state=?").run(converted);
  await convertRelay(dir, "rollback", archive);
  assert.deepEqual(head(), bytes);
});
