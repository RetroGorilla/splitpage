import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as Y from "yjs";
import * as paths from "../../shared/video-path.ts";
import { readNativeMembership } from "../../shared/native-membership.ts";

const require = createRequire(import.meta.url);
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
