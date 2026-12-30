import assert from "node:assert/strict";
import fsp, { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readSharedScriptCatalogueEntry, readSharedScriptIdentity } from "../../shared/shared-script.ts";
import { NO_NUMBERS, SILENT_DRIVES, cutOffDrive, fileNumbers, otherServerName, slowDrive } from "./support.mjs";

const require = createRequire(import.meta.url);
const { createSharedFileCopies } = require("../shared-file-copy.ts");
const { createDesktopStateStore } = require("../desktop-state.ts");
const { createFileKeys, createFileRegistry, fileFingerprint, pathKey } = require("../file-service.ts");
const { createTabRegistry } = require("../tab-registry.ts");
const identity = { deployment: "test-deployment", script: "test-script" };
const key = identity.deployment + "/" + identity.script;
const docId = "d" + "a".repeat(32);
const anotherId = "d" + "b".repeat(32);

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "splitpage-shared-file-copy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const absPath = join(root, "Pilot.splitpage");
  const original = Buffer.from(JSON.stringify({ docId, title: "Original" }));
  await writeFile(absPath, original);
  const options = {
    filePath: () => join(root, "desktop-state.json"), pathKey,
    shared: { identity: readSharedScriptIdentity, entry: readSharedScriptCatalogueEntry }
  };
  const store = createDesktopStateStore(options);
  const files = createFileRegistry();
  const occupied = new Set();
  const reopen = () => createSharedFileCopies(createDesktopStateStore(options), files, async chosen => occupied.has(pathKey(chosen)));
  const record = { ...identity, absPath, docId, fingerprint: fileFingerprint(original), missing: 0 };
  assert.ok(await store.write(state => { state.sharedFileCopies = [record]; }));
  const body = (title, fileId = docId) => Buffer.from(JSON.stringify({ docId: fileId, title }));
  const neverPick = () => { throw new Error("Unexpected save dialog"); };
  return { root, absPath, store, files, occupied, reopen, record, body, neverPick };
}

test("writes are checked, reserve the source path, and remember a fingerprint across restarts", async t => {
  const h = await setup(t);
  let service = h.reopen();
  assert.ok(service.reserved(h.absPath));
  assert.deepEqual(service.forPath(h.absPath), h.record);
  assert.equal(await service.matches(h.record), true);

  const body = h.body("Edited by a peer");
  const result = await service.write(key, body, 2, "check", docId, h.neverPick);
  assert.equal(result.kind, "file-copy-written");
  assert.equal(result.file.missing, 2);
  assert.equal(h.files.pathOf(result.id), h.absPath);
  assert.deepEqual(await readFile(h.absPath), body);

  service = h.reopen();
  const saved = service.forPath(h.absPath);
  assert.equal(saved.fingerprint, fileFingerprint(body));
  assert.equal(await service.matches(saved), true);
  assert.deepEqual(await service.status(key), { kind: "file-copy", file: { name: "Pilot.splitpage", docId, missing: 2 } });
  assert.deepEqual(await service.status("different/script"), { kind: "file-copy", file: null });

  const external = h.body("External edit");
  await writeFile(h.absPath, external);
  assert.equal(await service.matches(saved), false);
  assert.deepEqual(await service.write(key, body, 0, "check", docId, h.neverPick), { kind: "file-copy-problem", problem: "changed" });
  assert.deepEqual(await readFile(h.absPath), external);
  const changedAgain = h.body("Another external edit");
  await writeFile(h.absPath, changedAgain);
  assert.deepEqual(await service.write(key, body, 0, "overwrite", docId, h.neverPick), { kind: "file-copy-problem", problem: "changed" });
  assert.deepEqual(await readFile(h.absPath), changedAgain);
  assert.equal((await service.write(key, body, 0, "overwrite", docId, h.neverPick)).kind, "file-copy-written");
  assert.deepEqual(await readFile(h.absPath), body);
});

test("a read gives the original's bytes, and a missing or unreadable original is no error", async t => {
  const h = await setup(t);
  const service = h.reopen();
  assert.deepEqual(await service.read(key), { kind: "file-copy-read", bytes: await readFile(h.absPath), fingerprint: fileFingerprint(await readFile(h.absPath)) });
  assert.deepEqual(await service.read("different/script"), { kind: "file-copy", file: null });
  await rm(h.absPath);
  assert.deepEqual(await service.read(key), { kind: "file-copy-read", bytes: null, fingerprint: null });
  await mkdir(h.absPath);
  assert.deepEqual(await service.read(key), { kind: "file-copy-problem", problem: "unavailable" });
});

test("a read waits for a write of the same script that is still running", async t => {
  const h = await setup(t);
  const service = h.reopen(), body = h.body("Edited");
  const writing = service.write(key, body, 0, "check", docId, h.neverPick);
  assert.deepEqual(await service.read(key), { kind: "file-copy-read", bytes: Buffer.from(body), fingerprint: fileFingerprint(body) });
  assert.equal((await service.write(key, h.body("Again"), 0, "check", docId, h.neverPick, fileFingerprint(body))).kind, "file-copy-written");
  assert.equal((await writing).kind, "file-copy-written");
});

test("a write replaces only the bytes its places were read from", async t => {
  const h = await setup(t);
  const service = h.reopen(), original = await readFile(h.absPath), now = fileFingerprint(original);
  for (const readFrom of [null, fileFingerprint(h.body("Another version"))]) {
    assert.deepEqual(await service.write(key, h.body("Edited"), 0, "check", docId, h.neverPick, readFrom), { kind: "file-copy-stale" });
    assert.deepEqual(await readFile(h.absPath), original);
  }
  assert.equal((await service.write(key, h.body("Edited"), 0, "check", docId, h.neverPick, now)).kind, "file-copy-written");
  const outside = h.body("Outside");
  await writeFile(h.absPath, outside);
  assert.deepEqual(await service.write(key, h.body("Again"), 0, "check", docId, h.neverPick, fileFingerprint(outside)), { kind: "file-copy-problem", problem: "changed" });
  assert.deepEqual(await service.write(key, h.body("Again"), 0, "overwrite", docId, h.neverPick, now), { kind: "file-copy-stale" });
  assert.deepEqual(await readFile(h.absPath), outside);
  assert.equal((await service.write(key, h.body("Again"), 0, "overwrite", docId, h.neverPick, fileFingerprint(outside))).kind, "file-copy-written");
});

test("retry after a state write failure recognizes the file copy's own write", async t => {
  const h = await setup(t);
  let stateWritable = false;
  const service = createSharedFileCopies({
    read: h.store.read,
    write: async update => stateWritable && await h.store.write(update)
  }, h.files, async () => false);
  const write = (body) => service.write(key, body, 0, "check", docId, h.neverPick);
  const edited = h.body("Edited by a peer");
  assert.deepEqual(await write(edited), { kind: "file-copy-problem", problem: "unavailable" });
  assert.deepEqual(await readFile(h.absPath), edited);
  stateWritable = true;
  assert.equal((await write(edited)).kind, "file-copy-written");
  assert.equal(h.reopen().lookup(key).fingerprint, fileFingerprint(edited));

  stateWritable = false;
  const newer = h.body("Another peer edit");
  assert.deepEqual(await write(newer), { kind: "file-copy-problem", problem: "unavailable" });
  const outside = h.body("Outside edit");
  await writeFile(h.absPath, outside);
  stateWritable = true;
  assert.deepEqual(await write(newer), { kind: "file-copy-problem", problem: "changed" });
  assert.deepEqual(await readFile(h.absPath), outside);
});

test("a write whose rename meets a lock while another program changes the file reports the change and keeps that program's bytes", async t => {
  const h = await setup(t);
  const service = h.reopen();
  const external = h.body("Written by the program holding the file");
  const rename = fsp.rename;
  let tries = 0;
  fsp.rename = async (from, to) => {
    if (to === h.absPath && tries++ === 0) {
      await writeFile(h.absPath, external);
      throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
    }
    return rename(from, to);
  };
  let result;
  try { result = await service.write(key, h.body("Edited by a peer"), 0, "check", docId, h.neverPick); }
  finally { fsp.rename = rename; }
  assert.deepEqual(result, { kind: "file-copy-problem", problem: "changed" });
  assert.equal(tries, 1);
  assert.deepEqual(await readFile(h.absPath), external);
  assert.deepEqual((await readdir(h.root)).filter(name => name.includes(".tmp-")), []);
});

test("failed writes and cancelled or reserved destinations leave the association intact", async t => {
  const h = await setup(t);
  const service = h.reopen(), body = h.body("Current script", anotherId);
  const blocked = join(h.root, "Directory.splitpage");
  await mkdir(blocked);
  for (const choice of [null, h.absPath, blocked]) {
    assert.deepEqual(await service.write(key, body, 0, "new", anotherId, async () => choice),
      { kind: "file-copy-problem", problem: "unavailable" });
    assert.deepEqual(service.forPath(h.absPath), h.record);
  }
  const replacement = join(h.root, "New copy.splitpage");
  h.occupied.add(pathKey(replacement));
  assert.equal((await service.write(key, body, 0, "new", anotherId, async () => replacement)).kind, "file-copy-problem");
  h.occupied.clear();
  assert.equal((await service.write(key, body, 0, "export", anotherId, async () => replacement)).kind, "file-copy-written");
  assert.deepEqual(service.forPath(h.absPath), h.record);
  assert.equal(service.reserved(replacement), false);
  assert.deepEqual(await readFile(replacement), body);

  assert.equal((await service.write(key, body, 0, "new", anotherId, async () => replacement)).kind, "file-copy-written");
  assert.equal(service.reserved(h.absPath), false);
  assert.equal(service.forPath(replacement).docId, anotherId);
  assert.ok(await service.forget(key));
  assert.equal(h.reopen().reserved(replacement), false);
  assert.deepEqual(await readFile(replacement), body);
});

test("a new copy's path is kept from other tabs while it is checked, and a refused or failed check gives it back", async t => {
  const h = await setup(t);
  const replacement = join(h.root, "New copy.splitpage");
  for (const answer of [() => true, () => { throw new Error("no answer"); }]) {
    const asked = Promise.withResolvers(), proceed = Promise.withResolvers();
    const service = createSharedFileCopies(h.store, h.files, async () => { asked.resolve(); await proceed.promise; return answer(); });
    const writing = service.write(key, h.body("Current script", anotherId), 0, "new", anotherId, async () => replacement)
      .catch(error => error);
    await asked.promise;
    assert.equal(service.reserved(replacement), true);
    proceed.resolve();
    await writing;
    assert.equal(service.reserved(replacement), false);
    assert.equal((await readdir(h.root)).includes("New copy.splitpage"), false, "nothing was written");
  }
});

for (const mode of ["new", "export"]) {
  test(`${mode} refuses the original through a folder link and still writes a different file through it`, async t => {
    const h = await setup(t);
    const linked = join(h.root, "linked");
    symlinkSync(h.root, linked, "junction");
    const service = h.reopen(), copy = h.body("Current script", anotherId);
    const external = h.body("External edit");
    await writeFile(h.absPath, external);
    assert.deepEqual(await service.write(key, h.body("Peer edit"), 0, "check", docId, h.neverPick), { kind: "file-copy-problem", problem: "changed" });
    const through = join(linked, "Pilot.splitpage");
    assert.deepEqual(await service.write(key, copy, 0, mode, anotherId, async () => through), { kind: "file-copy-problem", problem: "unavailable" });
    assert.deepEqual(await readFile(h.absPath), external);
    assert.deepEqual(service.forPath(h.absPath), h.record);

    const different = join(linked, "Different.splitpage");
    await writeFile(different, "Replaced on purpose");
    assert.equal((await service.write(key, copy, 0, mode, anotherId, async () => different)).kind, "file-copy-written");
    assert.deepEqual(await readFile(join(h.root, "Different.splitpage")), copy);
    assert.deepEqual(await readFile(h.absPath), external);
    assert.equal(service.reserved(join(h.root, "Different.splitpage")), mode === "new");
    assert.equal(service.reserved(h.absPath), mode === "export");
  });
}

for (const mode of ["new", "export"]) for (const sameBytes of [false, true]) {
  test(`${mode} stops when the chosen folder link is pointed at the original${sameBytes ? ", which already holds the same bytes," : ""} during the check`, async t => {
    const h = await setup(t);
    const elsewhere = join(h.root, "elsewhere"), linked = join(h.root, "linked");
    await mkdir(elsewhere);
    symlinkSync(elsewhere, linked, "junction");
    const copy = h.body("Current script", anotherId), external = sameBytes ? copy : h.body("External edit");
    await writeFile(h.absPath, external);
    const service = createSharedFileCopies(h.store, h.files, async () => {
      unlinkSync(linked);
      symlinkSync(h.root, linked, "junction");
      return false;
    });
    const through = join(linked, "Pilot.splitpage");
    assert.deepEqual(await service.write(key, copy, 0, mode, anotherId, async () => through), { kind: "file-copy-problem", problem: "unavailable" });
    assert.deepEqual(await readFile(h.absPath), external);
    assert.deepEqual(h.store.read().sharedFileCopies, [h.record]);
    assert.deepEqual(await readdir(elsewhere), []);
    assert.deepEqual((await readdir(h.root)).filter(name => name.includes(".tmp-")), []);
  });
}

test("a file copy recorded through a folder link reserves the real file after a restart", async t => {
  const h = await setup(t);
  const linked = join(h.root, "linked");
  symlinkSync(h.root, linked, "junction");
  const record = { ...h.record, absPath: join(linked, "Pilot.splitpage") };
  assert.ok(await h.store.write(state => { state.sharedFileCopies = [record]; }));
  const service = h.reopen();
  await service.readIdentities();
  assert.deepEqual(service.forPath(h.absPath), record);
  assert.equal(service.reserved(h.absPath), true);
  assert.equal(service.reserved(join(h.root, "Other.splitpage")), false);
  assert.equal(await service.matches(record), true);
  assert.equal((await h.reopen().write(key, h.body("New", anotherId), 0, "new", anotherId, async () => h.absPath)).kind, "file-copy-problem");
  assert.ok(await service.forget(key));
  assert.equal(service.reserved(h.absPath), false);
});

test("two scripts cannot write one new file at once through two folder names", async t => {
  const h = await setup(t);
  const linked = join(h.root, "linked");
  symlinkSync(h.root, linked, "junction");
  const second = { ...h.record, script: "second-script", absPath: join(h.root, "Second.splitpage"), docId: "d" + "c".repeat(32) };
  assert.ok(await h.store.write(state => { state.sharedFileCopies = [h.record, second]; }));
  const asked = Promise.withResolvers(), proceed = Promise.withResolvers();
  const service = createSharedFileCopies(h.store, h.files, async () => { asked.resolve(); await proceed.promise; return false; }, createFileKeys());
  const target = join(h.root, "New copy.splitpage"), through = join(linked, "New copy.splitpage");
  const body = h.body("First", anotherId);
  const first = service.write(key, body, 0, "export", anotherId, async () => target);
  await asked.promise;
  const other = service.write(identity.deployment + "/second-script", h.body("Second", anotherId), 0, "export", anotherId, async () => through);
  const settled = await Promise.race([other, new Promise(resolve => setTimeout(resolve, 500, "still writing"))]);
  assert.equal(service.reserved(through), true);
  proceed.resolve();
  assert.equal((await first).kind, "file-copy-written");
  await other;
  assert.deepEqual(settled, { kind: "file-copy-problem", problem: "unavailable" });
  assert.deepEqual(await readFile(target), body);
  assert.equal(service.reserved(through), false);
});

const unavailable = { kind: "file-copy-problem", problem: "unavailable" };

for (const mode of ["new", "export"]) for (const staysAsleep of [false, true]) {
  const slow = staysAsleep ? "always gives the real name late" : "gives the real name late the first time";

  test(`${mode} writes a good file on a drive that ${slow}`, async t => {
    const h = await setup(t);
    const share = join(h.root, "share"), mapped = join(h.root, "mapped");
    await mkdir(share);
    symlinkSync(share, mapped, "junction");
    const drive = Object.assign(slowDrive(t, mapped), { asleep: true, staysAsleep });
    const body = h.body("Current script", anotherId), picked = join(mapped, "Copy.splitpage");
    assert.equal((await h.reopen().write(key, body, 0, mode, anotherId, async () => picked)).kind, "file-copy-written");
    assert.ok(drive.lateAnswers > 0);
    assert.deepEqual(await readFile(join(share, "Copy.splitpage")), body);
  });

  for (const sameBytes of [false, true]) {
    test(`${mode} refuses the original${sameBytes ? " with the same bytes" : ""} on a drive that ${slow}`, async t => {
      const h = await setup(t);
      const mapped = join(h.root, "mapped");
      symlinkSync(h.root, mapped, "junction");
      const copy = h.body("Current script", anotherId), external = sameBytes ? copy : h.body("External edit");
      await writeFile(h.absPath, external);
      const drive = Object.assign(slowDrive(t, mapped), { asleep: true, staysAsleep });
      assert.deepEqual(await h.reopen().write(key, copy, 0, mode, anotherId, async () => join(mapped, "Pilot.splitpage")), unavailable);
      assert.ok(drive.lateAnswers > 0);
      assert.deepEqual(await readFile(h.absPath), external);
      assert.deepEqual(h.store.read().sharedFileCopies, [h.record]);
    });
  }

  test(`${mode} refuses a file open in a tab on a drive that ${slow}`, async t => {
    const h = await setup(t);
    const mapped = join(h.root, "mapped"), open = join(h.root, "Open.splitpage"), theirs = h.body("Open in a tab");
    symlinkSync(h.root, mapped, "junction");
    await writeFile(open, theirs);
    const fileKeys = createFileKeys();
    const registry = createTabRegistry({ pathKey, fileKeys, sharedScriptKey: () => "" });
    const tab = { id: registry.mintUniqueTabId(), source: { kind: "file", absPath: open } };
    registry.tabs.set(tab.id, tab);
    registry.indexTabSource(tab);
    const drive = Object.assign(slowDrive(t, mapped), { asleep: true, staysAsleep });
    const service = createSharedFileCopies(h.store, h.files, async chosen => !!registry.tabOnFile(chosen), fileKeys);
    const picked = join(mapped, "Open.splitpage");
    assert.deepEqual(await service.write(key, h.body("Current script", anotherId), 0, mode, anotherId, async () => picked), unavailable);
    assert.ok(drive.lateAnswers > 0);
    assert.deepEqual(await readFile(open), theirs);
  });

  test(`${mode} refuses a file another script is writing on a drive that ${slow}`, async t => {
    const h = await setup(t);
    const mapped = join(h.root, "mapped"), target = join(h.root, "New copy.splitpage");
    symlinkSync(h.root, mapped, "junction");
    const second = { ...h.record, script: "second-script", absPath: join(h.root, "Second.splitpage"), docId: "d" + "c".repeat(32) };
    assert.ok(await h.store.write(state => { state.sharedFileCopies = [h.record, second]; }));
    const drive = Object.assign(slowDrive(t, mapped), { asleep: true, staysAsleep });
    const asked = Promise.withResolvers(), proceed = Promise.withResolvers();
    let checks = 0;
    const service = createSharedFileCopies(h.store, h.files, async () => {
      if (checks++ === 0) { asked.resolve(); await proceed.promise; }
      return false;
    });
    const body = h.body("First", anotherId);
    const first = service.write(key, body, 0, "export", anotherId, async () => target);
    await asked.promise;
    const other = await service.write(identity.deployment + "/second-script", h.body("Second", anotherId), 0, mode, anotherId,
      async () => join(mapped, "New copy.splitpage"));
    proceed.resolve();
    assert.equal((await first).kind, "file-copy-written");
    assert.deepEqual(other, unavailable);
    assert.ok(drive.lateAnswers > 0);
    assert.deepEqual(await readFile(target), body);
  });
}

for (const mode of ["new", "export"]) for (const lateRead of ["first", "last", "every"]) for (const sameBytes of [false, true]) {
  test(`${mode} stops when a folder link is pointed at the original${sameBytes ? " with the same bytes" : ""} and ${lateRead === "every" ? "every read" : `the ${lateRead} read`} of its real name is late`, async t => {
    const h = await setup(t);
    const elsewhere = join(h.root, "elsewhere"), linked = join(h.root, "linked");
    await mkdir(elsewhere);
    symlinkSync(elsewhere, linked, "junction");
    const copy = h.body("Current script", anotherId), external = sameBytes ? copy : h.body("External edit");
    await writeFile(h.absPath, external);
    const drive = Object.assign(slowDrive(t, linked), { asleep: lateRead !== "last", staysAsleep: lateRead === "every" });
    const service = createSharedFileCopies(h.store, h.files, async () => {
      unlinkSync(linked);
      symlinkSync(h.root, linked, "junction");
      if (lateRead === "last") drive.asleep = true;
      return false;
    });
    assert.deepEqual(await service.write(key, copy, 0, mode, anotherId, async () => join(linked, "Pilot.splitpage")), unavailable);
    assert.ok(drive.lateAnswers > 0);
    assert.deepEqual(await readFile(h.absPath), external);
    assert.deepEqual(h.store.read().sharedFileCopies, [h.record]);
    assert.deepEqual(await readdir(elsewhere), []);
    assert.deepEqual((await readdir(h.root)).filter(name => name.includes(".tmp-")), []);
  });
}

for (const mode of ["new", "export"]) {
  for (const existed of [true, false]) {
    test(`${mode} keeps an outside edit to ${existed ? "an existing" : "a missing"} chosen file made while its last real name is late`, async t => {
      const h = await setup(t);
      const share = join(h.root, "share"), mapped = join(h.root, "mapped");
      await mkdir(share);
      symlinkSync(share, mapped, "junction");
      const picked = join(mapped, "Copy.splitpage"), outside = h.body("Outside edit");
      if (existed) await writeFile(picked, "Replaced on purpose");
      const drive = slowDrive(t, mapped);
      drive.onLate = () => writeFile(picked, outside);
      const service = createSharedFileCopies(h.store, h.files, async () => { drive.asleep = true; return false; });
      assert.deepEqual(await service.write(key, h.body("Current script", anotherId), 0, mode, anotherId, async () => picked), unavailable);
      assert.equal(drive.lateAnswers, 1);
      assert.deepEqual(await readFile(picked), outside);
      assert.deepEqual(await readdir(share), ["Copy.splitpage"]);
    });
  }

  test(`${mode} keeps the original when a folder link is pointed at it right after the last content check`, async t => {
    const h = await setup(t);
    const elsewhere = join(h.root, "elsewhere"), linked = join(h.root, "linked"), external = h.body("External edit");
    await mkdir(elsewhere);
    symlinkSync(elsewhere, linked, "junction");
    await writeFile(h.absPath, external);
    const picked = join(linked, "Pilot.splitpage");
    await writeFile(picked, "Replaced on purpose");
    const read = fsp.readFile;
    let reads = 0;
    t.after(() => { fsp.readFile = read; });
    fsp.readFile = async (path, ...rest) => {
      const bytes = await read(path, ...rest);
      if (path === picked && ++reads === 2) {
        unlinkSync(linked);
        symlinkSync(h.root, linked, "junction");
      }
      return bytes;
    };
    assert.deepEqual(await h.reopen().write(key, h.body("Current script", anotherId), 0, mode, anotherId, async () => picked), unavailable);
    assert.equal(reads, 2);
    assert.deepEqual(await read(h.absPath), external);
    assert.deepEqual(await read(join(elsewhere, "Pilot.splitpage"), "utf8"), "Replaced on purpose");
    assert.deepEqual(h.store.read().sharedFileCopies, [h.record]);
  });

  test(`${mode} refuses the original by its own name at once when its drive never answers`, async t => {
    const h = await setup(t);
    const realpath = fsp.realpath;
    t.after(() => { fsp.realpath = realpath; });
    fsp.realpath = () => new Promise(() => {});
    const service = h.reopen();
    const writing = service.write(key, h.body("Current script", anotherId), 0, mode, anotherId, async () => h.absPath);
    assert.deepEqual(await Promise.race([writing, new Promise(resolve => setTimeout(resolve, 500, "still waiting"))]), unavailable);
    assert.equal(await service.forget(key), true, "the script is free again");
  });

  test(`${mode} writes through a folder link that led to the original at an earlier try`, async t => {
    const h = await setup(t);
    const elsewhere = join(h.root, "elsewhere"), linked = join(h.root, "linked"), picked = join(linked, "Pilot.splitpage");
    await mkdir(elsewhere);
    symlinkSync(h.root, linked, "junction");
    const service = h.reopen(), body = h.body("Current script", anotherId), original = await readFile(h.absPath);
    assert.deepEqual(await service.write(key, body, 0, mode, anotherId, async () => picked), unavailable);
    unlinkSync(linked);
    symlinkSync(elsewhere, linked, "junction");
    assert.equal((await service.write(key, body, 0, mode, anotherId, async () => picked)).kind, "file-copy-written");
    assert.deepEqual(await readFile(join(elsewhere, "Pilot.splitpage")), body);
    assert.deepEqual(await readFile(h.absPath), original);
  });

  test(`${mode} refuses the original when the original's own real name was late`, async t => {
    const h = await setup(t);
    const mapped = join(h.root, "mapped"), external = h.body("External edit");
    symlinkSync(h.root, mapped, "junction");
    await writeFile(h.absPath, external);
    const record = { ...h.record, absPath: join(mapped, "Pilot.splitpage") };
    assert.ok(await h.store.write(state => { state.sharedFileCopies = [record]; }));
    const drive = Object.assign(slowDrive(t, h.root), { asleep: true });
    assert.deepEqual(await h.reopen().write(key, h.body("Current script", anotherId), 0, mode, anotherId, async () => h.absPath), unavailable);
    assert.ok(drive.lateAnswers > 0);
    assert.deepEqual(await readFile(h.absPath), external);
  });
}

const maybeOriginal = { kind: "file-copy-problem", problem: "maybe-original" };

for (const mode of ["new", "export"]) for (const [state, cutOff] of SILENT_DRIVES) {
  const whenCutOff = async t => {
    const h = await setup(t);
    const share = join(h.root, "share"), mapped = join(h.root, "mapped"), healthy = join(h.root, "healthy");
    await mkdir(share);
    await mkdir(healthy);
    symlinkSync(share, mapped, "junction");
    const original = join(share, "Pilot.splitpage"), external = h.body("External edit");
    await writeFile(original, external);
    const record = { ...h.record, absPath: join(mapped, "Pilot.splitpage") };
    assert.ok(await h.store.write(value => { value.sharedFileCopies = [record]; }));
    const drive = cutOff(t, mapped), copy = h.body("Current script", anotherId);
    const write = picked => h.reopen().write(key, copy, 0, mode, anotherId, async () => picked);
    return { ...h, healthy, original, external, record, drive, copy, write };
  };

  test(`${mode} refuses the original by its real path when its recorded drive ${state}`, async t => {
    const h = await whenCutOff(t);
    assert.deepEqual(await h.write(h.original), maybeOriginal);
    assert.deepEqual(await readFile(h.original), h.external);
    assert.deepEqual(h.store.read().sharedFileCopies, [h.record]);
  });

  test(`${mode} refuses the original holding another script's text or the same bytes when its recorded drive ${state}`, async t => {
    const h = await whenCutOff(t);
    for (const held of [h.body("Another script", "d" + "c".repeat(32)), h.copy]) {
      await writeFile(h.original, held);
      assert.deepEqual(await h.write(h.original), maybeOriginal);
      assert.deepEqual(await readFile(h.original), held);
    }
    assert.deepEqual(h.store.read().sharedFileCopies, [h.record]);
  });

  test(`${mode} refuses an existing file under another name that holds the original's script when the recorded drive ${state}`, async t => {
    const h = await whenCutOff(t);
    const picked = join(h.healthy, "Renamed.splitpage");
    await writeFile(picked, h.external);
    assert.deepEqual(await h.write(picked), maybeOriginal);
    assert.deepEqual(await readFile(picked), h.external);
  });

  test(`${mode} replaces a different existing file when the original's drive ${state}`, async t => {
    const h = await whenCutOff(t);
    const picked = join(h.healthy, "Pilot copy.splitpage");
    await writeFile(picked, h.body("An older copy", "d" + "c".repeat(32)));
    assert.equal((await h.write(picked)).kind, "file-copy-written");
    assert.deepEqual(await readFile(picked), h.copy);
    assert.deepEqual(await readFile(h.original), h.external);
  });

  test(`${mode} writes a new file with the original's name when the original's drive ${state}`, async t => {
    const h = await whenCutOff(t);
    const picked = join(h.healthy, "Pilot.splitpage");
    assert.equal((await h.write(picked)).kind, "file-copy-written");
    assert.deepEqual(await readFile(picked), h.copy);
    assert.deepEqual(await readFile(h.original), h.external);
  });
}

for (const mode of ["new", "export"]) {
  test(`${mode} through a folder link that used to lead to the original is refused only until the original's drive answers`, async t => {
    const h = await setup(t);
    const share = join(h.root, "share"), mapped = join(h.root, "mapped"), elsewhere = join(h.root, "elsewhere"), linked = join(h.root, "linked");
    await mkdir(share);
    await mkdir(elsewhere);
    symlinkSync(share, mapped, "junction");
    symlinkSync(share, linked, "junction");
    const original = join(share, "Pilot.splitpage"), external = h.body("External edit");
    await writeFile(original, external);
    assert.ok(await h.store.write(state => { state.sharedFileCopies = [{ ...h.record, absPath: join(mapped, "Pilot.splitpage") }]; }));
    const drive = cutOffDrive(t, mapped, "EIO");
    const service = h.reopen(), copy = h.body("Current script", anotherId), theirs = h.body("Another script", "d" + "c".repeat(32));
    const picked = join(linked, "Pilot.splitpage");
    const write = () => service.write(key, copy, 0, mode, anotherId, async () => picked);
    assert.deepEqual(await write(), maybeOriginal);
    unlinkSync(linked);
    symlinkSync(elsewhere, linked, "junction");
    await writeFile(picked, theirs);
    assert.deepEqual(await write(), maybeOriginal);
    assert.deepEqual(await readFile(picked), theirs);
    drive.reachable = true;
    assert.equal((await write()).kind, "file-copy-written");
    assert.deepEqual(await readFile(join(elsewhere, "Pilot.splitpage")), copy);
    assert.deepEqual(await readFile(original), external);
  });

  test(`${mode} replaces an older copy of the original's script when the original's drive answers`, async t => {
    const h = await setup(t);
    const picked = join(h.root, "Older.splitpage"), copy = h.body("Current script", anotherId);
    await writeFile(picked, h.body("Copied outside Splitpage"));
    assert.equal((await h.reopen().write(key, copy, 0, mode, anotherId, async () => picked)).kind, "file-copy-written");
    assert.deepEqual(await readFile(picked), copy);
  });

  test(`${mode} refuses another script's original by its real path when that drive is offline`, async t => {
    const h = await setup(t);
    const share = join(h.root, "share"), mapped = join(h.root, "mapped"), otherId = "d" + "c".repeat(32);
    await mkdir(share);
    symlinkSync(share, mapped, "junction");
    const original = join(share, "Second.splitpage"), theirs = h.body("Second", otherId);
    await writeFile(original, theirs);
    const second = { ...h.record, script: "second-script", absPath: join(mapped, "Second.splitpage"), docId: otherId };
    assert.ok(await h.store.write(state => { state.sharedFileCopies = [h.record, second]; }));
    cutOffDrive(t, mapped, "hangs");
    assert.deepEqual(await h.reopen().write(key, h.body("Current script", anotherId), 0, mode, anotherId, async () => original), maybeOriginal);
    assert.deepEqual(await readFile(original), theirs);
  });
}

for (const mode of ["new", "export"]) {
  test(`${mode} can replace the original in a folder that was renamed on a working disk`, async t => {
    const h = await setup(t);
    const old = join(h.root, "Old"), renamed = join(h.root, "New");
    await mkdir(old);
    await writeFile(join(old, "Pilot.splitpage"), h.body("Original"));
    const record = { ...h.record, absPath: join(old, "Pilot.splitpage") };
    assert.ok(await h.store.write(state => { state.sharedFileCopies = [record]; }));
    await rename(old, renamed);
    const service = h.reopen(), copy = h.body("Current script", anotherId), picked = join(renamed, "Pilot.splitpage");
    assert.equal((await service.write(key, copy, 0, mode, anotherId, async () => picked)).kind, "file-copy-written");
    assert.deepEqual(await readFile(picked), copy);
    assert.equal(h.store.read().sharedFileCopies[0].absPath, mode === "new" ? picked : record.absPath);
    if (mode === "new") {
      const edited = h.body("Peer edit", anotherId);
      assert.equal((await service.write(key, edited, 0, "check", anotherId, h.neverPick)).kind, "file-copy-written");
      assert.deepEqual(await readFile(picked), edited);
    }
  });

  test(`${mode} replaces an unrelated file named like another script's original whose folder was deleted`, async t => {
    const h = await setup(t);
    const second = { ...h.record, script: "second-script", absPath: join(h.root, "Deleted", "deeper", "Script.splitpage"), docId: "d" + "c".repeat(32) };
    assert.ok(await h.store.write(state => { state.sharedFileCopies = [h.record, second]; }));
    const picked = join(h.root, "Script.splitpage"), copy = h.body("Current script", anotherId);
    await writeFile(picked, "Replaced on purpose");
    assert.equal((await h.reopen().write(key, copy, 0, mode, anotherId, async () => picked)).kind, "file-copy-written");
    assert.deepEqual(await readFile(picked), copy);
  });
}

const otherKey = identity.deployment + "/second-script";

async function twoScripts(t) {
  const h = await setup(t);
  const share = join(h.root, "share"), mapped = join(h.root, "mapped");
  await mkdir(share);
  symlinkSync(share, mapped, "junction");
  const second = { ...h.record, script: "second-script", absPath: join(h.root, "Second.splitpage"), docId: "d" + "c".repeat(32) };
  assert.ok(await h.store.write(state => { state.sharedFileCopies = [h.record, second]; }));
  const target = join(share, "New copy.splitpage"), through = join(mapped, "New copy.splitpage");
  return { ...h, share, mapped, target, through, first: h.body("First", anotherId), later: h.body("Second", anotherId) };
}

for (const mode of ["new", "export"]) for (const existed of [false, true]) {
  const chosen = existed ? "a file both chose to replace" : "one new file";

  for (const late of ["real name", "text and real name"]) {
    test(`${mode} does not replace ${chosen} that another script finished while its ${late} was late`, async t => {
      const h = await twoScripts(t);
      if (existed) await writeFile(h.target, "Replaced on purpose");
      const service = h.reopen(), waiting = Promise.withResolvers(), proceed = Promise.withResolvers();
      const held = late === "real name" ? "realpath" : "readFile", answer = fsp[held];
      t.after(() => { fsp[held] = answer; });
      fsp[held] = async (given, ...rest) => {
        if (given === h.through) { waiting.resolve(); await proceed.promise; }
        return answer(given, ...rest);
      };
      const second = service.write(otherKey, h.later, 0, mode, anotherId, async () => h.through);
      await waiting.promise;
      assert.equal((await service.write(key, h.first, 0, "export", anotherId, async () => h.target)).kind, "file-copy-written");
      proceed.resolve();
      assert.deepEqual(await second, unavailable);
      assert.deepEqual(await readFile(h.target), h.first);
      assert.equal((await service.write(otherKey, h.later, 0, mode, anotherId, async () => h.through)).kind, "file-copy-written", "picked again, it is replaced as asked");
      assert.deepEqual(await readFile(h.target), h.later);
    });
  }

  test(`${mode} does not write ${chosen} that another script is writing under another server name`, async t => {
    const h = await twoScripts(t);
    if (existed) await writeFile(h.target, "Replaced on purpose");
    otherServerName(t, h.mapped);
    const asked = Promise.withResolvers(), proceed = Promise.withResolvers();
    let checks = 0;
    const service = createSharedFileCopies(h.store, h.files, async () => {
      if (checks++ === 0) { asked.resolve(); await proceed.promise; }
      return false;
    });
    const first = service.write(key, h.first, 0, "export", anotherId, async () => h.target);
    await asked.promise;
    const second = await service.write(otherKey, h.later, 0, mode, anotherId, async () => h.through);
    proceed.resolve();
    assert.equal((await first).kind, "file-copy-written");
    assert.deepEqual(second, unavailable);
    assert.deepEqual(await readFile(h.target), h.first);
  });
}

for (const mode of ["new", "export"]) {
  test(`${mode} keeps an outside edit to the chosen file made while its first real name is late`, async t => {
    const h = await twoScripts(t), outside = h.body("Outside edit");
    await writeFile(h.target, "Replaced on purpose");
    const drive = Object.assign(slowDrive(t, h.mapped), { asleep: true });
    drive.onLate = () => writeFile(h.target, outside);
    assert.deepEqual(await h.reopen().write(key, h.first, 0, mode, anotherId, async () => h.through), unavailable);
    assert.deepEqual(await readFile(h.target), outside);
  });

  test(`${mode} writes two files with one name in two folders at the same time`, async t => {
    const h = await twoScripts(t);
    const elsewhere = join(h.root, "New copy.splitpage"), service = h.reopen();
    const results = await Promise.all([
      service.write(key, h.first, 0, mode, anotherId, async () => h.target),
      service.write(otherKey, h.later, 0, mode, anotherId, async () => elsewhere)
    ]);
    assert.deepEqual(results.map(result => result.kind), ["file-copy-written", "file-copy-written"]);
    assert.deepEqual([await readFile(h.target), await readFile(elsewhere)], [h.first, h.later]);
  });
}

async function underTwoServerNames(t) {
  const h = await setup(t), other = join(h.root, "other-server");
  symlinkSync(h.root, other, "junction");
  otherServerName(t, other);
  return { ...h, other, picked: join(other, "Pilot.splitpage"), copy: h.body("Current script", anotherId) };
}

for (const mode of ["new", "export"]) {
  for (const sameBytes of [false, true]) {
    test(`${mode} refuses the original${sameBytes ? " with the same bytes" : ""} through another server name`, async t => {
      const h = await underTwoServerNames(t), held = sameBytes ? h.copy : h.body("External edit");
      await writeFile(h.absPath, held);
      assert.deepEqual(await h.reopen().write(key, h.copy, 0, mode, anotherId, async () => h.picked), unavailable);
      assert.deepEqual(await readFile(h.absPath), held);
      assert.deepEqual(h.store.read().sharedFileCopies, [h.record]);
    });
  }

  test(`${mode} replaces a different file through another server name`, async t => {
    const h = await underTwoServerNames(t), picked = join(h.other, "Different.splitpage");
    await writeFile(picked, "Replaced on purpose");
    assert.equal((await h.reopen().write(key, h.copy, 0, mode, anotherId, async () => picked)).kind, "file-copy-written");
    assert.deepEqual(await readFile(join(h.root, "Different.splitpage")), h.copy);
  });

  test(`${mode} refuses the original through another server name when another program replaces it while the two are compared`, async t => {
    const h = await underTwoServerNames(t), external = h.body("External edit");
    let replaced = false;
    fileNumbers(t, async given => {
      if (given !== h.absPath || replaced) return {};
      replaced = true;
      await writeFile(join(h.root, "incoming"), external);
      await rename(join(h.root, "incoming"), h.absPath);
      return {};
    });
    assert.deepEqual(await h.reopen().write(key, h.copy, 0, mode, anotherId, async () => h.picked), unavailable);
    assert.ok(replaced);
    assert.deepEqual(await readFile(h.absPath), external);
  });

  test(`${mode} treats a recorded copy whose file number never comes like one on a silent drive`, async t => {
    const h = await underTwoServerNames(t), before = await readFile(h.absPath);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    fileNumbers(t, async given => {
      if (given !== h.absPath) return {};
      await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(1000);
      return new Promise(() => {});
    });
    assert.deepEqual(await h.reopen().write(key, h.copy, 0, mode, anotherId, async () => h.picked), maybeOriginal);
    assert.deepEqual(await readFile(h.absPath), before);
  });

  for (const [what, change] of [...NO_NUMBERS, ["one number for every file", () => ({ dev: 7n, ino: 7n })]]) {
    test(`${mode} replaces another file on a server that reports ${what}, and an ordinary save goes through`, async t => {
      const h = await setup(t), picked = join(h.root, "Older.splitpage"), copy = h.body("Current script", anotherId);
      await writeFile(picked, h.body("An older copy"));
      fileNumbers(t, change);
      const service = h.reopen(), edited = h.body("Peer edit");
      assert.equal((await service.write(key, edited, 0, "check", docId, h.neverPick)).kind, "file-copy-written");
      assert.equal((await service.write(key, copy, 0, mode, anotherId, async () => picked)).kind, "file-copy-written");
      assert.deepEqual(await readFile(picked), copy);
      assert.deepEqual(await readFile(h.absPath), edited);
    });
  }
}

const oneNumber = () => ({ dev: 7n, ino: 7n });

async function unrelatedFile(t) {
  const h = await setup(t), picked = join(h.root, "Unrelated.splitpage"), readFile = fsp.readFile;
  await writeFile(picked, "Replaced on purpose");
  fileNumbers(t, oneNumber);
  t.after(() => { fsp.readFile = readFile; });
  return { ...h, picked, readFile, copy: h.body("Current script", anotherId) };
}

test("a recorded copy that no longer answers does not hold back a pick or an export to an unrelated file with its number", { timeout: 10_000 }, async t => {
  const h = await unrelatedFile(t);
  fsp.readFile = (given, ...rest) => given === h.absPath ? new Promise(() => {}) : h.readFile(given, ...rest);
  const service = h.reopen();
  assert.equal(await service.mayBeOriginal(h.picked), null);
  for (const mode of ["new", "export"]) {
    assert.equal((await service.write(key, h.copy, 0, mode, anotherId, async () => h.picked)).kind, "file-copy-written");
    await writeFile(h.absPath, "Still another file");
    if (mode === "new") assert.ok(await h.store.write(state => { state.sharedFileCopies = [h.record]; }));
  }
});

test("a pick of an unrelated file too large to read is not refused for having a recorded copy's number", async t => {
  const h = await unrelatedFile(t);
  fsp.readFile = async (given, ...rest) => {
    if (given === h.picked) throw Object.assign(new RangeError("File size is greater than 2 GiB"), { code: "ERR_FS_FILE_TOO_LARGE" });
    return h.readFile(given, ...rest);
  };
  assert.equal(await h.reopen().mayBeOriginal(h.picked), null);
});

test("a chosen file whose number never comes is told apart by name", { timeout: 10_000 }, async t => {
  const h = await setup(t), picked = join(h.root, "Unrelated.splitpage");
  await writeFile(picked, "Replaced on purpose");
  fileNumbers(t, given => given === picked ? new Promise(() => {}) : {});
  assert.equal(await h.reopen().mayBeOriginal(picked), null);
});

for (const [what, time] of [["missing", undefined], ["zero", 0n]]) {
  test(`an unrelated file with the original's size and number is replaced as asked when its times are ${what}`, async t => {
    const h = await setup(t), picked = join(h.root, "Unrelated.splitpage"), copy = h.body("Current script", anotherId);
    fileNumbers(t, () => ({ ...oneNumber(), mtimeNs: time, birthtimeNs: time }));
    const service = h.reopen();
    for (const mode of ["new", "export"]) {
      await writeFile(picked, "x".repeat((await readFile(h.absPath)).length));
      assert.equal(await service.mayBeOriginal(picked), null);
      assert.equal((await service.write(key, copy, 0, mode, anotherId, async () => picked)).kind, "file-copy-written");
      assert.ok(await h.store.write(state => { state.sharedFileCopies = [h.record]; }));
    }
  });
}

test("the original picked through another server name is not replaced when its number comes too late", { timeout: 15_000 }, async t => {
  const h = await underTwoServerNames(t), before = await readFile(h.absPath);
  fileNumbers(t, async given => {
    if (given === h.picked) await new Promise(resolve => setTimeout(resolve, 1100));
    return {};
  });
  assert.equal(await h.reopen().mayBeOriginal(h.picked), "maybe");
  for (const mode of ["new", "export"]) {
    assert.deepEqual(await h.reopen().write(key, h.copy, 0, mode, anotherId, async () => h.picked), maybeOriginal);
  }
  assert.deepEqual(await readFile(h.absPath), before);
});

test("a later pick that joins a number request that never ends refuses only the original's name or document id", { timeout: 15_000 }, async t => {
  const h = await underTwoServerNames(t), service = h.reopen();
  const renamed = join(h.other, "Renamed.splitpage"), unrelated = join(h.other, "Unrelated.splitpage");
  await writeFile(renamed, h.body("An older copy"));
  await writeFile(unrelated, "Replaced on purpose");
  let silent = true;
  fileNumbers(t, given => silent && given.startsWith(h.other) ? new Promise(() => {}) : {});
  const picks = () => Promise.all([h.picked, renamed, unrelated].map(service.mayBeOriginal));
  assert.deepEqual(await picks(), ["maybe", "maybe", null]);
  silent = false;
  assert.deepEqual(await picks(), ["maybe", "maybe", null]);
  assert.deepEqual(await service.write(key, h.copy, 0, "export", anotherId, async () => h.picked), maybeOriginal);
  assert.equal((await service.write(key, h.copy, 0, "export", anotherId, async () => unrelated)).kind, "file-copy-written");
});

test("the save dialog knows the original through another server name when it is replaced just after its number was read", async t => {
  const h = await underTwoServerNames(t);
  let replaced = false;
  fileNumbers(t, async given => {
    if (given !== h.picked || replaced) return {};
    replaced = true;
    await writeFile(join(h.root, "incoming"), h.body("External edit"));
    await rename(join(h.root, "incoming"), h.absPath);
    return {};
  });
  assert.equal(await h.reopen().mayBeOriginal(h.picked), "kept");
  assert.ok(replaced);
});

for (const mode of ["new", "export"]) for (const adopts of [false, true]) {
  test(`${mode} does not replace a copy that another script ${adopts ? "adopted" : "wrote"} and registered while this one was being checked`, async t => {
    const h = await twoScripts(t);
    otherServerName(t, h.mapped);
    if (adopts) await writeFile(h.target, h.first);
    const registering = Promise.withResolvers(), register = Promise.withResolvers();
    const checking = Promise.withResolvers(), proceed = Promise.withResolvers();
    fileNumbers(t, async given => {
      if (given === h.mapped) { checking.resolve(); await proceed.promise; }
      return {};
    });
    const service = createSharedFileCopies({
      read: h.store.read,
      write: async update => { registering.resolve(); await register.promise; return h.store.write(update); }
    }, h.files, async () => false);
    const first = service.write(key, h.first, 0, "new", anotherId, async () => h.target);
    await registering.promise;
    const second = service.write(otherKey, h.later, 0, mode, anotherId, async () => h.through);
    await checking.promise;
    register.resolve();
    assert.equal((await first).kind, "file-copy-written");
    proceed.resolve();
    assert.deepEqual(await second, unavailable);
    assert.deepEqual(await readFile(h.target), h.first);
  });
}

test("an export does not replace a file that another export took over with the same bytes after both were picked", async t => {
  const h = await twoScripts(t), waiting = Promise.withResolvers(), proceed = Promise.withResolvers(), realpath = fsp.realpath;
  await writeFile(h.target, h.first);
  t.after(() => { fsp.realpath = realpath; });
  fsp.realpath = async given => {
    if (given === h.through) { waiting.resolve(); await proceed.promise; }
    return realpath(given);
  };
  const service = h.reopen();
  const second = service.write(otherKey, h.later, 0, "export", anotherId, async () => h.through);
  await waiting.promise;
  assert.equal((await service.write(key, h.first, 0, "export", anotherId, async () => h.target)).kind, "file-copy-written");
  proceed.resolve();
  assert.deepEqual(await second, unavailable);
  assert.deepEqual(await readFile(h.target), h.first);
});

test("an export refuses the original through a second real server name for this computer", async t => {
  const h = await setup(t);
  const under = server => "\\\\" + server + "\\" + h.root.replace(":", "$");
  if (process.platform !== "win32" || !await fsp.stat(under("localhost")).catch(() => null)) return t.skip("no administrative share here");
  const record = { ...h.record, absPath: join(under("localhost"), "Pilot.splitpage") };
  assert.ok(await h.store.write(state => { state.sharedFileCopies = [record]; }));
  const service = h.reopen(), copy = h.body("Current script", anotherId), before = await readFile(h.absPath);
  for (const picked of [join(under("127.0.0.1"), "Pilot.splitpage"), h.absPath]) for (const mode of ["new", "export"]) {
    assert.deepEqual(await service.write(key, copy, 0, mode, anotherId, async () => picked), unavailable);
  }
  assert.deepEqual(await readFile(h.absPath), before);
  const other = join(under("127.0.0.1"), "Other.splitpage");
  assert.equal((await service.write(key, copy, 0, "export", anotherId, async () => other)).kind, "file-copy-written");
  assert.deepEqual(await readFile(join(h.root, "Other.splitpage")), copy);
});

test("an ordinary save of the recorded copy still goes through when its real name is late", async t => {
  const h = await setup(t);
  const mapped = join(h.root, "mapped");
  symlinkSync(h.root, mapped, "junction");
  assert.ok(await h.store.write(state => { state.sharedFileCopies = [{ ...h.record, absPath: join(mapped, "Pilot.splitpage") }]; }));
  cutOffDrive(t, mapped, "hangs");
  const body = h.body("Peer edit");
  assert.equal((await h.reopen().write(key, body, 0, "check", docId, h.neverPick)).kind, "file-copy-written");
  assert.deepEqual(await readFile(h.absPath), body);
});

test("an erased replica cannot keep its source reserved after a desktop state write fails", async t => {
  const h = await setup(t);
  let allowStateWrites = false;
  const service = createSharedFileCopies({
    read: h.store.read,
    write: mutate => allowStateWrites ? h.store.write(mutate) : Promise.resolve(false)
  }, h.files, async () => false);
  assert.ok(service.reserved(h.absPath));
  assert.equal(await service.releaseOrphan(key), false);
  assert.equal(service.reserved(h.absPath), false);
  assert.equal(h.store.read().sharedFileCopies?.length, 1);
  allowStateWrites = true;
  assert.equal(await service.releaseOrphan(key), true);
  assert.equal(h.reopen().reserved(h.absPath), false);
});

test("orphan cleanup checks ownership when the desktop state write takes effect", async t => {
  const h = await setup(t);
  const writing = Promise.withResolvers();
  const proceed = Promise.withResolvers();
  const service = createSharedFileCopies({
    read: h.store.read,
    async write(mutate) {
      writing.resolve();
      await proceed.promise;
      return h.store.write(mutate);
    }
  }, h.files, async () => false);
  let ownsRecovery = true;
  const removal = service.releaseOrphan(key, () => ownsRecovery);
  await writing.promise;
  ownsRecovery = false;
  proceed.resolve();
  assert.equal(await removal, false);
  assert.deepEqual(service.forPath(h.absPath), h.record);
  assert.deepEqual(h.store.read().sharedFileCopies, [h.record]);
});
