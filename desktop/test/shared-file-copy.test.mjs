import assert from "node:assert/strict";
import fsp, { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readSharedScriptCatalogueEntry, readSharedScriptIdentity } from "../../shared/shared-script.ts";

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

function slowDrive(t, folder) {
  const realpath = fsp.realpath;
  const drive = { asleep: false, staysAsleep: false, lateAnswers: 0 };
  const turn = () => new Promise(resolve => setImmediate(resolve));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => { fsp.realpath = realpath; });
  fsp.realpath = async given => {
    if (!drive.asleep || !pathKey(given).startsWith(pathKey(folder))) return realpath(given);
    await turn();
    t.mock.timers.tick(1000);
    await turn();
    drive.lateAnswers++;
    await drive.onLate?.();
    drive.asleep = drive.staysAsleep;
    return realpath(given);
  };
  return drive;
}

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

function cutOffDrive(t, folder, failure) {
  const realpath = fsp.realpath;
  const drive = { reachable: false, asked: 0 };
  if (failure === "hangs") t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => { fsp.realpath = realpath; });
  fsp.realpath = async given => {
    if (drive.reachable || !pathKey(given).startsWith(pathKey(folder))) return realpath(given);
    drive.asked++;
    if (failure !== "hangs") throw Object.assign(new Error(failure), { code: failure });
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(1000);
    return new Promise(() => {});
  };
  return drive;
}

for (const mode of ["new", "export"]) for (const [state, cutOff] of [
  ["always gives its real name late", (t, folder) => Object.assign(slowDrive(t, folder), { asleep: true, staysAsleep: true })],
  ["never answers", (t, folder) => cutOffDrive(t, folder, "hangs")],
  ["is offline and says the file is not there", (t, folder) => cutOffDrive(t, folder, "ENOENT")],
  ["is offline and gives an error", (t, folder) => cutOffDrive(t, folder, "EIO")]
]) {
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
