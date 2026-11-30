import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { scriptAccess } from "../../../../collab-server/access.ts";
import { backupRelay, verifyCopy } from "../../../../collab-server/backup.ts";
import { scriptUsageKey } from "../../../../collab-server/diagnostics.ts";
import { runOwnerCommand } from "../../../../collab-server/owner-command.ts";
import type { RelayStatusSnapshot } from "../../../../collab-server/status.ts";
import { storageInventory } from "../../../../collab-server/storage-inventory.ts";
import { DB_NAME } from "../../../../collab-server/storage.ts";
import { contentHash, NAME, serverHarness } from "./server-harness.ts";

test("storage inventory deduplicates pictures, keeps pending data pinned and reconciles against a verified backup",
  { timeout: 30_000 }, async t => {
    const kit = serverHarness(t);
    const state = kit.seed();
    const secret = randomBytes(32).toString("base64url");
    const run = kit.launch({ SPLITPAGE_MANAGEMENT_SECRET: secret });
    await run.port();
    const deleted = "private-deleted-script";
    const otherDeleted = "private-other-deleted-script";
    const pending = "private-pending-script";
    const unattributed = "private-unattributed-head";
    const head = Buffer.from("private script text");
    const snapshot = Buffer.from("private snapshot data");
    const marker = "private marker 🎬";
    const restoreMarker = "private before-restore";
    const label = "private invitation label";
    const activeOwner = "private-active-account";
    const inactiveOwner = "private-disabled-account";
    const accountName = "private account display name";
    const dbPath = join(kit.directory, DB_NAME);
    const pictures = join(kit.directory, "pictures");
    function picture(bytes: number) {
      const data = randomBytes(bytes);
      const sha = contentHash(data);
      writeFileSync(join(pictures, sha), data);
      return sha;
    }
    const unique = picture(11);
    const sharedActive = picture(13);
    const sharedPending = picture(17);
    const sharedDeleted = picture(19);
    const orphan = picture(23);
    const activeOnly = picture(29);
    writeFileSync(join(pictures, "upload-0"), Buffer.alloc(31));

    let guestToken: string;
    let invitationId: string;
    const deviceHash = randomBytes(32);
    const passwordKey = randomBytes(32);
    {
      using db = new DatabaseSync(dbPath);
      const access = scriptAccess(db);
      access.register(pending, "pending");
      const register = db.prepare("INSERT INTO scripts (name, status, deleted_at) VALUES (?, 'deleted', 1)");
      register.run(deleted);
      register.run(otherDeleted);
      const addOwner = db.prepare("INSERT INTO accounts (id, display_name, status, created_at) VALUES (?, ?, ?, 1)");
      addOwner.run(activeOwner, accountName, "active");
      addOwner.run(inactiveOwner, accountName, "disabled");
      const assign = db.prepare("UPDATE scripts SET owner_account_id = ? WHERE name = ?");
      assign.run(activeOwner, NAME);
      assign.run(activeOwner, pending);
      assign.run(inactiveOwner, deleted);
      const save = db.prepare("INSERT INTO documents (name, state) VALUES (?, ?)");
      save.run(deleted, head);
      save.run(pending, Buffer.alloc(2));
      save.run(unattributed, Buffer.alloc(4));

      const guest = access.issue(NAME, label, "guest");
      guestToken = guest.token;
      invitationId = guest.id;
      db.prepare("INSERT INTO invitations (id, script, label, token_hash, kind) VALUES (?, ?, ?, ?, 'device')")
        .run("private-device", NAME, label, deviceHash);
      db.prepare("INSERT INTO link_passwords VALUES (?, ?, ?)").run(NAME, randomBytes(32), passwordKey);
      db.prepare("INSERT INTO invitations (id, script, label, token_hash, revoked) VALUES (?, ?, ?, ?, 1)")
        .run("private-revoked-invitation", deleted, label, randomBytes(32));

      db.prepare("INSERT INTO history_snapshots VALUES (?, 1, 1, 'test', ?, '[]', 'store')").run(deleted, snapshot);
      db.prepare("INSERT INTO history_markers (id, script, sequence, kind, name, protected_until) VALUES (1, ?, 1, 'named', ?, NULL)").run(deleted, marker);
      db.prepare("INSERT INTO history_markers (id, script, sequence, kind, name, protected_until) VALUES (2, ?, 1, 'before-restore', ?, 1)").run(deleted, restoreMarker);
      db.prepare("INSERT INTO update_journal VALUES (?, 1, ?, 1, NULL, 0)").run(deleted, Buffer.alloc(3));
      const quarantine = db.prepare("INSERT INTO update_quarantine VALUES (?, ?, ?, 1, NULL, 0, 'uncovered', 2, ?)");
      quarantine.run(deleted, 2, Buffer.alloc(5), null);
      quarantine.run(deleted, 3, Buffer.alloc(7), 3);
      const reference = db.prepare("INSERT INTO script_pictures VALUES (?, ?, ?, 'image/png')");
      for (const [sha, bytes, scripts] of [
        [unique, 11, [deleted]], [sharedActive, 13, [NAME, deleted]], [sharedPending, 17, [pending, deleted]],
        [sharedDeleted, 19, [deleted, otherDeleted]], [activeOnly, 29, [NAME]]
      ] as const) {
        for (const script of scripts) reference.run(script, sha, bytes);
      }
    }
    const legacy = kit.seedLegacyVersion(deleted, state);
    {
      using db = new DatabaseSync(dbPath);
      db.prepare("UPDATE versions SET status = 'retired' WHERE id = ?").run(legacy.id);
    }
    const archive = join(kit.directory, "backups", await backupRelay({ SPLITPAGE_DATA_DIR: kit.directory }));
    using live = new DatabaseSync(dbPath, { readOnly: true });
    using copy = new DatabaseSync(join(archive, DB_NAME), { readOnly: true });
    const versionBefore = live.prepare("PRAGMA data_version").get()?.data_version;

    const reply = await run.owner("status", undefined, secret);
    assert.equal(reply.status, 200);
    assert.equal(reply.headers.get("cache-control"), "no-store");
    const raw = await reply.text();
    const report = JSON.parse(raw) as RelayStatusSnapshot;
    const inventory = report.inventory;
    const historyBytes = snapshot.length + Buffer.byteLength(marker) + Buffer.byteLength(restoreMarker) + legacy.bytes;
    const deletedData = head.length + historyBytes + 3 + 12;
    const byKey = new Map(inventory.scripts.map(row => [row.key, row]));
    assert.equal(byKey.size, 4);
    assert.deepEqual(byKey.get(scriptUsageKey(deleted)), {
      key: scriptUsageKey(deleted), status: "deleted", headBytes: head.length, historyBytes,
      journalBytes: 3, quarantineBytes: 12, pictureBytes: 60, sharedPictureBytes: 49,
      invitationCount: 1, credentialCount: 1, reclaimableBytes: deletedData + 11, pinnedBytes: 49
    });
    assert.deepEqual(byKey.get(scriptUsageKey(NAME)), {
      key: scriptUsageKey(NAME), status: "active", headBytes: state.length, historyBytes: 0,
      journalBytes: 0, quarantineBytes: 0, pictureBytes: 42, sharedPictureBytes: 13,
      invitationCount: 2, credentialCount: 4, reclaimableBytes: 0, pinnedBytes: state.length + 42
    });
    assert.deepEqual(byKey.get(scriptUsageKey(pending)), {
      key: scriptUsageKey(pending), status: "pending", headBytes: 2, historyBytes: 0,
      journalBytes: 0, quarantineBytes: 0, pictureBytes: 17, sharedPictureBytes: 17,
      invitationCount: 0, credentialCount: 0, reclaimableBytes: 0, pinnedBytes: 19
    });
    assert.deepEqual(byKey.get(scriptUsageKey(otherDeleted)), {
      key: scriptUsageKey(otherDeleted), status: "deleted", headBytes: 0, historyBytes: 0, journalBytes: 0,
      quarantineBytes: 0, pictureBytes: 19, sharedPictureBytes: 19,
      invitationCount: 0, credentialCount: 0, reclaimableBytes: 0, pinnedBytes: 19
    });
    assert.equal(report.pictureBytes, 112);
    assert.equal(inventory.pictureBytes, 112);
    assert.equal(inventory.orphanPictureBytes, 23);
    assert.equal(inventory.jointlyReclaimablePictureBytes, 19);
    assert.equal(inventory.unattributedHeadBytes, 4);
    assert.equal(inventory.reclaimableBytes, deletedData + 11 + 19 + 23);
    assert.equal(inventory.pinnedBytes, state.length + 2 + 4 + 13 + 17 + 29);
    assert.deepEqual(report.updateQuarantine, [{ key: scriptUsageKey(deleted), rows: 1, bytes: 5 }]);
    const ownerUsage = inventory.ownerUsage;
    const empty = { scriptCount: 0, headBytes: 0, historyBytes: 0, legacyBytes: 0, journalBytes: 0, quarantineBytes: 0, pictureBytes: 0 };
    assert.equal(ownerUsage.accounts.length, 2);
    const active = ownerUsage.accounts.find(account => account.live.scriptCount === 2);
    const disabled = ownerUsage.accounts.find(account => account.deleted.scriptCount === 1);
    assert.ok(active && disabled);
    assert.match(active.key, /^[0-9a-f]{16}$/);
    assert.match(disabled.key, /^[0-9a-f]{16}$/);
    assert.notEqual(active.key, disabled.key);
    assert.deepEqual(active.live, { ...empty, scriptCount: 2, headBytes: state.length + 2, pictureBytes: 59 });
    assert.deepEqual(active.deleted, empty);
    assert.deepEqual(disabled.live, empty);
    assert.deepEqual(disabled.deleted, {
      scriptCount: 1, headBytes: head.length, historyBytes: historyBytes - legacy.bytes, legacyBytes: legacy.bytes,
      journalBytes: 3, quarantineBytes: 12, pictureBytes: 60
    });
    assert.deepEqual(ownerUsage.unclaimed, { live: empty, deleted: { ...empty, scriptCount: 1, pictureBytes: 19 } });

    for (const value of [NAME, deleted, otherDeleted, pending, unattributed, label, marker, restoreMarker, secret,
      guestToken, invitationId, unique, orphan, head.toString(), snapshot.toString(), legacy.id, "private-device",
      "private-revoked-invitation", deviceHash.toString("hex"), passwordKey.toString("base64"), activeOwner, inactiveOwner, accountName]) {
      assert.equal(raw.includes(value), false);
    }
    let cliStatus = "";
    await runOwnerCommand(["https://relay.test", "status"], { SPLITPAGE_MANAGEMENT_SECRET: secret }, {
      fetch: (url, init) => run.owner(new URL(String(url)).pathname.slice("/api/".length), init, secret),
      stdout: line => { cliStatus = line; }
    });
    assert.deepEqual((JSON.parse(cliStatus) as RelayStatusSnapshot).inventory.ownerUsage, ownerUsage);
    for (const value of [activeOwner, inactiveOwner, accountName, guestToken, invitationId, secret, NAME]) {
      assert.equal(cliStatus.includes(value), false);
    }
    const refused = await run.owner("status", undefined, guestToken);
    assert.equal(refused.status, 401);
    assert.equal(await refused.text(), "");

    assert.equal(live.prepare("PRAGMA data_version").get()?.data_version, versionBefore);
    verifyCopy(live, copy);
    assert.deepEqual(storageInventory(copy, archive)(), {
      ...inventory, pictureBytes: inventory.pictureBytes - 23, orphanPictureBytes: 0,
      reclaimableBytes: inventory.reclaimableBytes - 23
    });
    assert.equal(readFileSync(join(pictures, orphan)).length, 23);
    assert.equal(readFileSync(join(pictures, "upload-0")).length, 31);
    assert.deepEqual(await run.stop("clean"), { code: 0, exitSignal: null });
  }
);
