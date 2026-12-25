import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { scriptAccess } from "../../../../collab-server/access.ts";
import { openWriter } from "../../../../collab-server/storage.ts";

function relayDatabase(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "splitpage-transaction-"));
  const db = openWriter(directory);
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return db;
}

test("a reset that cannot issue the new guest link keeps the old guest", t => {
  const db = relayDatabase(t);
  const access = scriptAccess(db);
  access.register("script", "active");
  const guest = access.issue("script", "Guest", "guest");
  db.exec("CREATE TRIGGER refuse_link BEFORE INSERT ON invitations BEGIN SELECT RAISE(ABORT, 'link refused'); END");
  assert.throws(() => access.resetGuests("script"), /link refused/);
  assert.equal(access.authenticate("script", guest.token).id, guest.id);
});

test("guests cannot be reset on a deleted script, and no link is issued", t => {
  const db = relayDatabase(t);
  const access = scriptAccess(db);
  access.register("script", "active");
  assert.equal(access.deleteScript("script"), true);
  assert.throws(() => access.resetGuests("script"), /Script is not active/);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM invitations").get()?.total, 0);
});
