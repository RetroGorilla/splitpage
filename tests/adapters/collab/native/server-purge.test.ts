import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import test from "node:test";
import { scriptAccess } from "../../../../collab-server/access.ts";
import { backupRelay, restoreRelay, verifyCopy } from "../../../../collab-server/backup.ts";
import { runOwnerCommand } from "../../../../collab-server/owner-command.ts";
import { DB_NAME, openWriter, verifyDatabase } from "../../../../collab-server/storage.ts";
import { contentHash, NAME, removeAccountSchema, serverHarness } from "./server-harness.ts";

const DAY = 86_400_000;
const ENTRY = new URL("./server-process.ts", import.meta.url);
const HEAD = Buffer.from([0, 0]);

function picture(directory: string, bytes: Buffer) {
  const sha = contentHash(bytes);
  const folder = join(directory, "pictures");
  mkdirSync(folder, { recursive: true });
  const path = join(folder, sha);
  writeFileSync(path, bytes);
  return { sha, path, size: bytes.length };
}

function reference(db: DatabaseSync, script: string, file: ReturnType<typeof picture>) {
  db.prepare("INSERT INTO script_pictures VALUES (?, ?, ?, 'image/png')").run(script, file.sha, file.size);
}

function tombstone(db: DatabaseSync, name: string, deletedAt: number) {
  db.prepare("INSERT INTO scripts (name, status, deleted_at) VALUES (?, 'deleted', ?)").run(name, deletedAt);
  db.prepare("INSERT INTO documents (name, state) VALUES (?, ?)").run(name, HEAD);
}

function ownerCli(run: ReturnType<ReturnType<typeof serverHarness>["launch"]>, secret: string) {
  return async (...args: string[]) => {
    const output: string[] = [];
    await runOwnerCommand(["https://relay.example.com", ...args], { SPLITPAGE_MANAGEMENT_SECRET: secret }, {
      fetch: (input, init) => {
        assert.equal(new URL(String(input)).origin, "https://relay.example.com");
        assert.equal(init?.redirect, "error");
        return run.owner(new URL(String(input)).pathname.slice("/api/".length), init, secret);
      },
      stdout: line => output.push(line)
    });
    return output.map(line => JSON.parse(line) as unknown);
  };
}

test("owner purge previews exact payload bytes, removes every owned row and keeps shared pictures and the tombstone",
  { timeout: 30_000 }, async t => {
    const kit = serverHarness(t);
    const head = kit.seed();
    const secret = randomBytes(32).toString("base64url");
    const run = kit.launch({ SPLITPAGE_MANAGEMENT_SECRET: secret });
    const port = await run.port();
    const creation = randomUUID();
    const { scriptId: id, owner, guest } = await run.createScriptWithCredentials(creation, head, secret);
    assert.ok(owner && guest);
    const cli = ownerCli(run, secret);
    const dbPath = join(kit.directory, DB_NAME);
    using db = new DatabaseSync(dbPath, { timeout: 5000 });
    using observer = new DatabaseSync(dbPath, { readOnly: true });
    const script = db.prepare("SELECT status, deleted_at FROM scripts WHERE name = ?");
    const beforeDelete = Date.now();
    assert.equal((await run.owner(`scripts/${id}`, { method: "DELETE" }, owner.token)).status, 204);
    const deletedAt = Number(script.get(id)?.deleted_at);
    assert.ok(deletedAt >= beforeDelete && deletedAt <= Date.now());
    const unchanged = deletedAt - DAY;
    db.prepare("UPDATE scripts SET deleted_at = ? WHERE name = ?").run(unchanged, id);
    assert.equal((await run.owner(`scripts/${id}`, { method: "DELETE" }, owner.token)).status, 204);
    assert.deepEqual(await cli("delete", id), []);
    assert.equal(script.get(id)?.deleted_at, unchanged);

    const viaCli = await run.createScriptWithCredentials(randomUUID(), head, secret);
    const beforeCliDelete = Date.now();
    await cli("delete", viaCli.scriptId);
    const cliDeletedAt = Number(script.get(viaCli.scriptId)?.deleted_at);
    assert.ok(cliDeletedAt >= beforeCliDelete && cliDeletedAt <= Date.now());

    const sharedBytes = Buffer.from([1, 2, 3]);
    const shared = picture(kit.directory, sharedBytes);
    const exclusiveBytes = Buffer.from([4, 5, 6, 7]);
    const exclusive = picture(kit.directory, exclusiveBytes);
    reference(db, NAME, shared);
    reference(db, id, shared);
    reference(db, id, exclusive);
    const pending = "pending-script";
    scriptAccess(db).register(pending, "pending");
    db.prepare("INSERT INTO documents (name, state) VALUES (?, ?)").run(pending, HEAD);
    db.prepare("INSERT INTO history_snapshots VALUES (?, 1, 1, 'test', ?, '[]', 'store')").run(id, Buffer.alloc(3));
    const marker = "Scène";
    db.prepare("INSERT INTO history_markers (id, script, sequence, kind, name, protected_until) VALUES (1, ?, 1, 'named', ?, NULL)").run(id, marker);
    db.prepare("INSERT INTO update_journal VALUES (?, 1, ?, 1, NULL, 0)").run(id, Buffer.alloc(5));
    db.prepare("INSERT INTO update_quarantine VALUES (?, 2, ?, 1, NULL, 0, 'uncovered', 2, NULL)").run(id, Buffer.alloc(7));
    db.prepare("INSERT INTO version_editors VALUES (?, 'Editor', 1)").run(id);
    db.prepare("INSERT INTO link_passwords VALUES (?, ?, ?)").run(id, randomBytes(32), randomBytes(32));
    db.prepare("INSERT INTO invitations (id, script, label, token_hash, kind, parent_link) VALUES (?, ?, 'Device', ?, 'device', ?)")
      .run(randomUUID(), id, randomBytes(32), guest.id);
    const legacy = kit.seedLegacyVersion(id, head);
    const payloadBytes = head.length + 3 + Buffer.byteLength(marker) + 5 + 7 + legacy.bytes;

    const snapshot = () => ({
      tables: db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map(({ name }) =>
        [name, db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]),
      files: readdirSync(join(kit.directory, "pictures")).map(file => [file, readFileSync(join(kit.directory, "pictures", file))])
    });
    const before = snapshot();
    const dataVersion = observer.prepare("PRAGMA data_version").get()?.data_version;
    for (const candidate of [NAME, pending]) {
      await assert.rejects(cli("purge", candidate), /requires a deleted script/);
    }
    await assert.rejects(cli("purge", "unknown"), /requires an existing script/);
    await assert.rejects(cli("purge", "--older-than", "-1"), /Usage/);
    await assert.rejects(cli("purge", "--older-than", "0", id), /Usage/);
    const unauthorized = await run.owner("purge", { method: "POST", body: JSON.stringify({ script: id, dryRun: false }) }, owner.token);
    assert.equal(unauthorized.status, 401);
    const preview = {
      dryRun: true, scripts: [{ id, payloadBytes, pictureBytes: exclusive.size }],
      sharedPictureBytes: 0, orphanPictureBytes: 0, reclaimableBytes: payloadBytes + exclusive.size
    };
    assert.deepEqual(await cli("purge", id, "--dry-run"), [preview]);
    assert.deepEqual(snapshot(), before);
    assert.equal(observer.prepare("PRAGMA data_version").get()?.data_version, dataVersion);

    const archive = async (label: string) => {
      const bundle = await backupRelay({ SPLITPAGE_DATA_DIR: kit.directory });
      const target = join(kit.directory, label);
      await restoreRelay(join(kit.directory, "backups", bundle), target);
      return target;
    };
    const restoredBefore = await archive("restore-before");
    using prior = new DatabaseSync(join(restoredBefore, DB_NAME), { readOnly: true });
    assert.equal(verifyDatabase(prior), 15);
    assert.equal(prior.prepare("SELECT deleted_at FROM scripts WHERE name = ?").get(id)?.deleted_at, unchanged);
    assert.deepEqual(readFileSync(join(restoredBefore, "pictures", exclusive.sha)), exclusiveBytes);
    assert.deepEqual(await cli("purge", id), [{ ...preview, dryRun: false }]);
    assert.deepEqual({ ...script.get(id) }, { status: "deleted", deleted_at: unchanged });
    for (const table of ["history_markers", "history_snapshots", "update_journal", "update_quarantine", "version_editors",
      "versions", "script_pictures", "invitations", "link_passwords"]) {
      assert.equal(db.prepare(`SELECT count(*) AS rows FROM ${table} WHERE script = ?`).get(id)?.rows, 0, table);
    }
    assert.equal(db.prepare("SELECT count(*) AS rows FROM version_chunks WHERE version_id = ?").get(legacy.id)?.rows, 0);
    assert.equal(db.prepare("SELECT state FROM documents WHERE name = ?").get(id), undefined);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(existsSync(exclusive.path), false);
    assert.deepEqual(readFileSync(shared.path), sharedBytes);
    const activePicture = await run.owner(`scripts/${NAME}/pictures/${shared.sha}`, {}, kit.invitation().token);
    assert.equal(activePicture.status, 200);
    assert.deepEqual(Buffer.from(await activePicture.arrayBuffer()), sharedBytes);
    assert.deepEqual(await run.createScriptWithCredentials(creation, head, secret), { scriptId: id });
    assert.throws(() => scriptAccess(db).register(id, "active"), /UNIQUE constraint/);
    const stale = kit.copy(port, { kind: "empty" }, id, owner.token);
    await kit.until(() => stale.events.find(event => "reason" in event && event.reason === "script-deleted"));

    const restoredAfter = await archive("restore-after");
    using after = new DatabaseSync(join(restoredAfter, DB_NAME), { readOnly: true });
    assert.equal(after.prepare("SELECT deleted_at FROM scripts WHERE name = ?").get(id)?.deleted_at, unchanged);
    assert.equal(after.prepare("SELECT 1 FROM documents WHERE name = ?").get(id), undefined);
    assert.equal(existsSync(join(restoredAfter, "pictures", exclusive.sha)), false);
    assert.deepEqual(readFileSync(join(restoredAfter, "pictures", shared.sha)), sharedBytes);
    assert.deepEqual(await cli("delete", id), []);
    assert.equal(script.get(id)?.deleted_at, unchanged);
  }
);

test("age selection counts jointly reclaimed pictures once and rolls back the entire batch on error", async t => {
  const kit = serverHarness(t);
  using db = openWriter(kit.directory);
  const now = Date.now();
  for (const script of ["first", "second"]) tombstone(db, script, now - 3 * DAY);
  tombstone(db, "recent", now - DAY);
  const joint = picture(kit.directory, Buffer.alloc(6, 1));
  const kept = picture(kit.directory, Buffer.alloc(4, 2));
  for (const script of ["first", "second"]) reference(db, script, joint);
  for (const script of ["second", "recent"]) reference(db, script, kept);
  const secret = randomBytes(32).toString("base64url");
  const relay = kit.launch({ SPLITPAGE_MANAGEMENT_SECRET: secret });
  const command = ownerCli(relay, secret);
  await relay.port();
  const report = {
    dryRun: true, scripts: ["first", "second"].map(id => ({ id, payloadBytes: HEAD.length, pictureBytes: 0 })),
    sharedPictureBytes: joint.size, orphanPictureBytes: 0, reclaimableBytes: 2 * HEAD.length + joint.size
  };
  assert.deepEqual(await command("purge", "--older-than", "2", "--dry-run"), [report]);
  db.exec(`CREATE TRIGGER refuse_second BEFORE DELETE ON documents WHEN OLD.name = 'second'
    BEGIN SELECT RAISE(ABORT, 'fixture'); END`);
  const refused = await relay.owner("purge", { method: "POST", body: JSON.stringify({ olderThanDays: 2, dryRun: false }) }, secret);
  assert.equal(refused.status, 500);
  assert.equal(existsSync(joint.path), true);
  assert.deepEqual(await command("purge", "--older-than", "2", "--dry-run"), [report]);
  db.exec("DROP TRIGGER refuse_second");
  assert.deepEqual(await command("purge", "--older-than", "2"), [{ ...report, dryRun: false }]);
  assert.equal(existsSync(joint.path), false);
  assert.equal(existsSync(kept.path), true);
  assert.deepEqual(await command("purge", "--older-than", "2"), [
    { dryRun: false, scripts: [], sharedPictureBytes: 0, orphanPictureBytes: 0, reclaimableBytes: 0 }
  ]);
});

test("a purge reports a failed unlink, attempts the remaining files and reclaims the orphan on retry", async t => {
  const kit = serverHarness(t);
  using db = openWriter(kit.directory);
  tombstone(db, "deleted", 1);
  const files = [picture(kit.directory, Buffer.alloc(6, 1)), picture(kit.directory, Buffer.alloc(4, 2))];
  files.sort((a, b) => a.sha.localeCompare(b.sha));
  const [blocked, removed] = files;
  assert.ok(blocked && removed);
  for (const file of files) reference(db, "deleted", file);
  const secret = randomBytes(32).toString("base64url");
  const relay = kit.launch({ SPLITPAGE_MANAGEMENT_SECRET: secret }, ENTRY);
  await relay.port();
  const cli = ownerCli(relay, secret);
  const upload = join(kit.directory, "pictures", "upload-0");
  writeFileSync(upload, "staged upload");
  relay.send({ failPictureUnlink: blocked.path });
  await kit.until(() => relay.messages.includes("picture-unlink-armed") || undefined);
  await assert.rejects(cli("purge", "--older-than", "1"), /Purge committed.*Retry the purge/);
  assert.equal(db.prepare("SELECT 1 FROM script_pictures").get(), undefined);
  assert.equal(db.prepare("SELECT 1 FROM documents").get(), undefined);
  assert.equal(existsSync(removed.path), false);
  assert.equal(existsSync(blocked.path), true);

  relay.send({ failPictureUnlink: null });
  await kit.until(() => relay.messages.includes("picture-unlink-restored") || undefined);
  const report = { scripts: [], sharedPictureBytes: 0, orphanPictureBytes: blocked.size, reclaimableBytes: blocked.size };
  assert.deepEqual(await cli("purge", "--older-than", "1", "--dry-run"), [{ ...report, dryRun: true }]);
  assert.equal(existsSync(blocked.path), true);
  assert.deepEqual(await cli("purge", "--older-than", "1"), [{ ...report, dryRun: false }]);
  assert.equal(existsSync(blocked.path), false);
  assert.equal(readFileSync(upload, "utf8"), "staged upload");
});

test("storage verification rejects a deleted script with no deletion timestamp", t => {
  const kit = serverHarness(t);
  using db = openWriter(kit.directory);
  db.exec("INSERT INTO scripts (name, status) VALUES ('invalid', 'deleted')");
  assert.throws(() => verifyDatabase(db), /deleted script without a deletion timestamp/);
  db.exec("UPDATE scripts SET deleted_at = 1 WHERE name = 'invalid'");
  assert.equal(verifyDatabase(db), 15);
});

for (const version of [8, 9, 10, 11, 12, 13]) {
  test(`v${version} upgrade carries the deletion clock and content forward and backs up the earlier schema`, async t => {
    const kit = serverHarness(t);
    using db = openWriter(kit.directory);
    tombstone(db, "deleted", 1);
    scriptAccess(db).register("active", "active");
    removeAccountSchema(db);
    if (version < 13) db.exec("ALTER TABLE scripts DROP COLUMN deleted_at");
    if (version < 12) db.exec("DROP TABLE update_journal; DROP TABLE update_quarantine");
    if (version < 11) db.exec("ALTER TABLE invitations DROP COLUMN access_level");
    if (version < 10) db.exec("ALTER TABLE scripts DROP COLUMN editors_can_name");
    if (version < 9) db.exec("DROP TABLE history_markers; DROP TABLE history_snapshots");
    db.exec(`PRAGMA user_version=${version}`);
    assert.equal(verifyDatabase(db), version);
    const before = Date.now();
    const run = kit.launch(version < 13 ? { SPLITPAGE_PURGE_DELETED_AFTER_DAYS: "1" } : {}, ENTRY);
    await run.port();
    assert.equal(verifyDatabase(db), 15);
    const stamp = Number(db.prepare("SELECT deleted_at FROM scripts WHERE name = 'deleted'").get()?.deleted_at);
    if (version === 13) assert.equal(stamp, 1);
    else assert.ok(stamp >= before && stamp <= Date.now());
    assert.equal(db.prepare("SELECT deleted_at FROM scripts WHERE name = 'active'").get()?.deleted_at, null);
    assert.equal(db.prepare("SELECT 1 FROM documents WHERE name = 'deleted'").get()?.["1"], 1);
    const backups = join(kit.directory, "backups");
    const [bundle] = readdirSync(backups);
    assert.ok(bundle);
    const restored = join(kit.directory, "restored-old-storage");
    await restoreRelay(join(backups, bundle), restored);
    using previous = new DatabaseSync(join(restored, DB_NAME), { readOnly: true });
    assert.equal(verifyDatabase(previous), version);
  });
}

test("automatic purge is opt-in, and only deleted scripts past the configured age are removed", async t => {
  const kit = serverHarness(t);
  using db = openWriter(kit.directory);
  const now = Date.now();
  tombstone(db, "expired", now - 5 * DAY);
  tombstone(db, "fresh", now - DAY);
  for (const status of ["active", "pending"]) {
    db.prepare("INSERT INTO scripts (name, status, deleted_at) VALUES (?, ?, ?)").run(status, status, now - 5 * DAY);
    db.prepare("INSERT INTO documents (name, state) VALUES (?, ?)").run(status, HEAD);
  }
  const retained = () => db.prepare("SELECT name FROM documents ORDER BY name").all().map(row => row.name);
  for (const value of [undefined, "0", "2"]) {
    const relay = kit.launch({ SPLITPAGE_PURGE_DELETED_AFTER_DAYS: value }, ENTRY);
    await relay.port();
    assert.deepEqual(retained(), value === "2" ? ["active", "fresh", "pending"] : ["active", "expired", "fresh", "pending"]);
    assert.deepEqual(await relay.stop("clean"), { code: 0, exitSignal: null });
  }
});

test("startup sweeps an orphan left by a process exit after purge commits", async t => {
  const kit = serverHarness(t);
  using db = openWriter(kit.directory);
  tombstone(db, "deleted", 1);
  const orphan = picture(kit.directory, Buffer.alloc(4));
  reference(db, "deleted", orphan);
  const moduleUrl = new URL("../../../../collab-server/purge.ts", import.meta.url);
  const backupUrl = new URL("../../../../collab-server/backup.ts", import.meta.url);
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { join } from "node:path";
    import { DatabaseSync } from "node:sqlite";
    import { claimBackupLock, openBackupLock } from ${JSON.stringify(backupUrl.href)};
    import { purgeDeletedScripts } from ${JSON.stringify(moduleUrl.href)};
    const [directory, orphan] = process.argv.slice(1);
    const remove = fs.rmSync;
    fs.rmSync = (path, options) => {
      if (path !== orphan) return remove(path, options);
      using contender = openBackupLock(directory);
      assert.throws(() => claimBackupLock(contender), /backup lock/);
      process.exit(73);
    };
    syncBuiltinESMExports();
    using writer = new DatabaseSync(join(directory, 'relay.sqlite'));
    purgeDeletedScripts(writer, directory)({ script: 'deleted' }, false);
  `, kit.directory, orphan.path], { encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 73, result.stderr);
  assert.equal(db.prepare("SELECT 1 FROM script_pictures").get(), undefined);
  assert.equal(db.prepare("SELECT 1 FROM documents").get(), undefined);
  assert.equal(existsSync(orphan.path), true);
  const relay = kit.launch({}, ENTRY);
  await relay.port();
  assert.equal(existsSync(orphan.path), false);
});

test("a backup snapshot blocks purge and defers orphan cleanup without blocking relay startup", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  using db = openWriter(kit.directory);
  tombstone(db, "deleted", 1);
  const kept = picture(kit.directory, Buffer.alloc(6, 1));
  reference(db, "deleted", kept);
  const secret = randomBytes(32).toString("base64url");
  const relay = kit.launch({ SPLITPAGE_MANAGEMENT_SECRET: secret }, ENTRY);
  await relay.port();
  const orphan = picture(kit.directory, Buffer.alloc(4, 2));
  const settings = { SPLITPAGE_DATA_DIR: kit.directory };
  let markStaged = () => {};
  let release = () => {};
  const staged = new Promise<void>(resolve => { markStaged = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  const archive = backupRelay(settings, async (source, dest) => {
    const copied = await backup(source, dest);
    markStaged();
    await released;
    return copied;
  });
  let restarted: typeof relay;
  try {
    await Promise.race([staged, archive]);
    await assert.rejects(ownerCli(relay, secret)("purge", "deleted"), /backup lock/);
    assert.equal(db.prepare("SELECT 1 FROM script_pictures").get()?.["1"], 1);
    assert.equal(existsSync(kept.path), true);
    await relay.stop("clean");
    restarted = kit.launch({ SPLITPAGE_MANAGEMENT_SECRET: secret }, ENTRY);
    await restarted.port();
    assert.equal((await restarted.owner("status", {}, secret)).status, 200);
    assert.equal(existsSync(orphan.path), true);
  } finally {
    release();
    await archive;
  }
  const bundle = join(kit.directory, "backups", await archive);
  using copy = new DatabaseSync(join(bundle, DB_NAME));
  verifyCopy(db, copy);
  copy.exec("UPDATE scripts SET deleted_at = 2 WHERE name = 'deleted'");
  assert.throws(() => verifyCopy(db, copy), /scripts differ/);
  assert.deepEqual(readFileSync(join(bundle, "pictures", kept.sha)), readFileSync(kept.path));
  assert.equal(existsSync(join(bundle, "pictures", orphan.sha)), false);

  assert.equal(existsSync(orphan.path), true);
  await ownerCli(restarted, secret)("purge", "deleted");
  assert.equal(existsSync(orphan.path), false);
  assert.equal(existsSync(kept.path), false);
  assert.equal(existsSync(join(bundle, "pictures", kept.sha)), true);
});
