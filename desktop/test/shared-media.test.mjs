import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as Y from "yjs";
import * as paths from "../../shared/video-path.ts";
import { readNativeMembership } from "../../shared/native-membership.ts";

const require = createRequire(import.meta.url);
const disk = require("node:fs/promises");
const { createSharedMedia } = require("../shared-media.ts");
const { createNativeReplicaIpc } = require("../native-replica-ipc.ts");
const media = createSharedMedia(paths);
const clip = { name: "take.mp4", size: 4 };
const notes = { name: "notes.pdf", size: 5 };
const key = "deployment/script";

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "splitpage-shared-media-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return (name, contents) => {
    const folder = join(root, name);
    mkdirSync(folder);
    const file = join(folder, clip.name);
    writeFileSync(file, contents);
    writeFileSync(join(folder, notes.name), "notes");
    return { folder, file };
  };
}

async function device(userData) {
  const ipc = createNativeReplicaIpc(userData, readNativeMembership);
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  let lease;
  async function reopen() {
    const result = await ipc(owner, ["open", key]);
    assert.equal(result.kind, "opened");
    lease = result.lease;
  }
  await reopen();
  const opened = [], confirmations = [], defaults = [];
  const run = (op, links, pick, confirm = true) => {
    assert.ok(media.validate(op, links));
    return ipc.media(owner, key, op === "locate" || op === "folder", () => true, access => media.run(access, {
      pick: async (_folder, suggested) => { defaults.push(suggested); return typeof pick === "function" ? pick() : pick; },
      confirm: async (message, detail) => { confirmations.push({ message, detail }); return typeof confirm === "function" ? confirm() : confirm; },
      open: async file => { opened.push(file); return { ok: true }; }
    }, op, links));
  };
  return {
    run, opened, confirmations, defaults, reopen, ipc, owner,
    read: () => ipc(owner, ["read", key, lease, null]),
    write: bytes => ipc(owner, ["write", key, lease, 1, true, bytes]),
    close: () => ipc(owner, ["close", key, lease]),
    forget: () => ipc(owner, ["forget", key, lease])
  };
}

test("two devices open their confirmed local file from the same replica without writing paths into the replica", async t => {
  const make = fixture(t);
  const a = make("device-a", "aaaa"), b = make("device-b", "bbbb");
  const first = await device(a.folder), second = await device(b.folder);
  const doc = new Y.Doc();
  doc.getMap("gallery").set("link", clip);
  const replicaBytes = Y.encodeStateAsUpdate(doc);
  assert.equal((await first.write(replicaBytes)).kind, "stored");
  assert.equal((await second.write(replicaBytes)).kind, "stored");
  for (const [client, file] of [[first, a.file], [second, b.file]]) {
    assert.deepEqual(await client.run("status", [clip]), { outcome: "ok", available: [false] });
    assert.deepEqual(await client.run("locate", [clip], file), { outcome: "ok" });
    assert.match(client.confirmations[0].message, /^Link this file/);
    assert.equal((await client.close()).kind, "stored");
    await client.reopen();
    assert.deepEqual(await client.run("open", [clip]), { outcome: "ok" });
    assert.deepEqual(client.opened, [file]);
    const stored = (await client.read()).entries[0].bytes;
    assert.deepEqual(stored, replicaBytes);
    const received = new Y.Doc();
    Y.applyUpdate(received, stored);
    assert.deepEqual(received.getMap("gallery").get("link"), clip);
    received.destroy();
  }
  doc.destroy();
});

test("same-name same-size replacement needs consent, and a different name or size is called out", async t => {
  const make = fixture(t);
  const a = make("first", "aaaa"), b = make("second", "bbbb");
  const client = await device(a.folder);
  await client.run("locate", [clip], a.file);
  assert.deepEqual(await client.run("locate", [clip], b.file, false), { outcome: "cancelled" });
  assert.match(client.confirmations[1].message, /^Replace this file/);
  assert.ok(client.confirmations[1].detail.includes(b.file));
  await client.run("open", [clip]);
  assert.deepEqual(client.opened, [a.file]);
  assert.deepEqual(await client.run("locate", [clip], b.file), { outcome: "ok" });
  await client.run("open", [clip]);
  assert.deepEqual(client.opened, [a.file, b.file]);
  await client.run("locate", [clip], join(b.folder, notes.name), false);
  assert.match(client.confirmations[3].detail, /file name or size differs/);
});

test("folder relinking confirms matching siblings, excludes wrong sizes and rechecks before saving", async t => {
  const make = fixture(t);
  const a = make("project", "aaaa"), spare = { name: "spare.mp4", size: 4 };
  writeFileSync(join(a.folder, spare.name), "aaaa");
  const client = await device(a.folder);
  const links = [clip, notes, spare, { ...clip, size: 5 }, clip];
  assert.deepEqual(await client.run("folder", links, a.folder, false), { outcome: "cancelled" });
  assert.deepEqual(await client.run("status", [clip, notes]), { outcome: "ok", available: [false, false] });
  assert.deepEqual(await client.run("folder", links, a.folder, () => {
    renameSync(join(a.folder, spare.name), join(a.folder, "moved.mp4"));
    writeFileSync(join(a.folder, spare.name), "bbbb");
    return true;
  }), { outcome: "ok", matched: 2 });
  assert.equal(client.confirmations[1].message, "Link 3 matching files?");
  assert.deepEqual(await client.run("status", links), { outcome: "ok", available: [true, true, false, false, true] });
  await client.close();
  await client.reopen();
  await client.run("folder", links, undefined);
  assert.equal(client.defaults.at(-1), a.folder);
  renameSync(a.file, join(a.folder, "old.mp4"));
  assert.deepEqual(await client.run("open", [clip]), { outcome: "missing" });
  assert.deepEqual(await client.run("status", [clip, notes]), { outcome: "ok", available: [false, true] });
});

test("folder matching rejects a symlink to an outside target before resolving or inspecting it", async t => {
  const make = fixture(t);
  const project = make("project", "aaaa"), outside = make("outside", "bbbb");
  const name = "escape.mp4";
  const link = join(project.folder, name);
  const windows = process.platform === "win32";
  const target = windows ? outside.folder : outside.file;
  symlinkSync(target, link, windows ? "junction" : "file");
  const stat = disk.stat, realpath = disk.realpath;
  const touched = [];
  t.mock.method(disk, "realpath", async (file, ...args) => {
    if (file === link || file === target) touched.push(["realpath", file]);
    return realpath(file, ...args);
  });
  t.mock.method(disk, "stat", async (file, ...args) => {
    if (file === link || file === target) touched.push(["stat", file]);
    return stat(file, ...args);
  });
  const client = await device(project.folder);
  const escaped = { name, size: 4 };
  assert.deepEqual(await client.run("folder", [clip, escaped], project.folder), { outcome: "ok", matched: 1 });
  assert.deepEqual(await client.run("status", [clip, escaped]), { outcome: "ok", available: [true, false] });
  assert.doesNotMatch(client.confirmations[0].detail, /escape\.mp4/);
  assert.deepEqual(touched, []);
});

test("status distinguishes missing files from inspection errors and keeps the binding", async t => {
  const project = fixture(t)("project", "aaaa");
  const client = await device(project.folder);
  assert.deepEqual(await client.run("locate", [clip], project.file), { outcome: "ok" });
  const lstat = disk.lstat;
  let error;
  t.mock.method(disk, "lstat", async (file, ...args) => {
    if (file === project.file && error) throw error;
    return lstat(file, ...args);
  });
  for (const code of ["ENOENT", "ENOTDIR"]) {
    error = Object.assign(new Error(code), { code });
    assert.deepEqual(await client.run("status", [clip]), { outcome: "ok", available: [false] });
  }
  for (const code of ["EACCES", "EIO"]) {
    error = Object.assign(new Error(code), { code });
    await assert.rejects(client.run("status", [clip]), { code });
  }
  error = undefined;
  assert.deepEqual(await client.run("status", [clip]), { outcome: "ok", available: [true] });
});

test("a name-only link requires manual confirmation and stays distinct from a recorded zero size", async t => {
  const project = fixture(t)("project", "");
  const client = await device(project.folder);
  const nameOnly = { name: clip.name };
  const empty = { ...nameOnly, size: 0 };
  assert.deepEqual(await client.run("folder", [nameOnly], project.folder), { outcome: "no-matches", matched: 0 });
  assert.deepEqual(client.confirmations, []);
  assert.deepEqual(await client.run("locate", [nameOnly], project.file, false), { outcome: "cancelled" });
  assert.match(client.confirmations[0].detail, /take\.mp4 \(size unknown\)/);
  assert.deepEqual(await client.run("status", [nameOnly]), { outcome: "ok", available: [false] });
  assert.deepEqual(await client.run("locate", [nameOnly], project.file), { outcome: "ok" });
  assert.deepEqual(await client.run("status", [nameOnly, empty]), { outcome: "ok", available: [true, false] });
  assert.deepEqual(await client.run("open", [nameOnly]), { outcome: "ok" });
});

test("all folder matches are displayed and cancelling any group keeps every binding unmodified", async t => {
  const project = fixture(t)("project", "aaaa");
  const client = await device(project.folder);
  const files = Array.from({ length: 10 }, (_, i) => ({ name: "clip-" + i + ".mp4", size: 4 }));
  for (const file of files) writeFileSync(join(project.folder, file.name), "clip");
  let group = 0;
  assert.deepEqual(await client.run("folder", files, project.folder, () => ++group === 1), { outcome: "cancelled" });
  assert.deepEqual(await client.run("status", files), { outcome: "ok", available: files.map(() => false) });
  assert.deepEqual(client.confirmations.map(item => item.message), ["Confirm matching files 1–8 of 10", "Confirm matching files 9–10 of 10"]);
  assert.deepEqual(client.confirmations.flatMap(item => item.detail.match(/clip-\d+\.mp4/g)), files.map(file => file.name));
  assert.deepEqual(await client.run("folder", files, project.folder), { outcome: "ok", matched: 10 });
  assert.deepEqual(await client.run("status", files), { outcome: "ok", available: files.map(() => true) });
});

test("Leave erases the remembered folder and bindings and a pending picker cannot bring them back", async t => {
  const make = fixture(t);
  const a = make("project", "aaaa");
  const client = await device(a.folder);
  await client.run("folder", [clip, notes], a.folder);
  const entered = Promise.withResolvers(), chosen = Promise.withResolvers();
  const pending = client.run("locate", [clip], () => { entered.resolve(); return chosen.promise; });
  await entered.promise;
  const foreign = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  assert.equal(await client.ipc.media(foreign, key, false, () => true, () => assert.fail()), null);
  assert.equal(await client.ipc.media(client.owner, "other/script", false, () => true, () => assert.fail()), null);
  assert.equal((await client.forget()).kind, "stored");
  assert.equal((await client.close()).kind, "stored");
  assert.ok(existsSync(a.file));
  await client.reopen();
  chosen.resolve(a.file);
  assert.deepEqual(await pending, { outcome: "cancelled" });
  assert.deepEqual(await client.run("status", [clip, notes]), { outcome: "ok", available: [false, false] });
  await client.run("folder", [clip], undefined);
  assert.equal(client.defaults.at(-1), undefined);
});

test("the file-channel validator refuses renderer paths, extra properties and invalid selectors", () => {
  for (const [op, arg] of [
    ["locate", "/tmp/take.mp4"],
    ["locate", [{ ...clip, path: "/tmp/take.mp4" }]],
    ["folder", [{ ...clip, name: "../take.mp4" }]],
    ["open", [{ ...clip, name: "C:\\Video\\take.mp4" }]],
    ["open", [clip, notes]],
    ["open", [{ ...clip, size: -1 }]],
    ["choose", [clip]]
  ]) assert.equal(media.validate(op, arg), false);
});
