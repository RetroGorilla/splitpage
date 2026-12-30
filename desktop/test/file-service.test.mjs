import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cleanUp } from "./support.mjs";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const {
  filesToOpenFrom, pathKey, createFileKeys, createFileRegistry, readFileEntry, toBuffer, atomicWrite, writeFileEntry
} = require(path.join(here, "..", "file-service.ts"));

cleanUp(() => fs.rmSync(root, { recursive: true, force: true }));

const root = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-file-service-"));

test("launch arguments open existing files with a document extension, skip flags, and name the files they refuse", () => {
  for (const n of ["a.splitpage", "b.MD", "c.html", "d.htm", "e.docx", "f.txt", "g.csv", "h.pdf", "-flag.md"]) fs.writeFileSync(path.join(root, n), "x");
  fs.mkdirSync(path.join(root, "folder.md"));
  const list = ["a.splitpage", "b.MD", "c.html", "d.htm", "e.docx", "f.txt", "g.csv", "h.pdf", "-flag.md", "--inspect", "folder.md", "missing.md", path.join(root, "a.splitpage")];
  const { files, refused } = filesToOpenFrom(list, root);
  assert.deepEqual(files, [
    "a.splitpage", "b.MD", "c.html", "d.htm", "e.docx", "f.txt", "g.csv", "a.splitpage"
  ].map((n) => path.join(root, n)));
  assert.deepEqual(refused, [
    { name: "h.pdf", reason: "unsupported" },
    { name: "folder.md", reason: "unsupported" },
    { name: "missing.md", reason: "missing" }
  ]);
});

test("a launch argument given as a file: address opens or is refused as the file it names", () => {
  const spaced = path.join(root, "My script #1 100%.md");
  fs.writeFileSync(spaced, "x");
  const address = pathToFileURL(spaced).href;
  const gone = pathToFileURL(path.join(root, "Gone script.md")).href;
  const { files, refused } = filesToOpenFrom([address, address.replace("file:", "FILE:"), gone, "file:///bad%2Fname.md"], root);
  assert.deepEqual(files, [spaced, spaced]);
  assert.deepEqual(refused, [
    { name: "Gone script.md", reason: "missing" },
    { name: "bad%2Fname.md", reason: "missing" }
  ]);
});

test("path keys resolve the path, and fold case only on Windows", () => {
  assert.equal(pathKey(path.join(root, "x", "..", "Doc.md"), "linux"), path.join(root, "Doc.md"));
  assert.equal(pathKey(path.join(root, "Doc.md"), "win32"), path.join(root, "Doc.md").toLowerCase());
  assert.equal(pathKey(path.join(root, "Doc.md"), "darwin"), path.join(root, "Doc.md"));
  assert.equal(pathKey(path.join(root, "Doc.md")), pathKey(path.join(root, "Doc.md"), process.platform));
});

test("a file reached through a folder link is known by its real path once that was read, and by the path as written before", async () => {
  const real = path.join(root, "keys-real"), linked = path.join(root, "keys-linked");
  fs.mkdirSync(real);
  fs.symlinkSync(real, linked, "junction");
  const direct = path.join(real, "Doc.md"), through = path.join(linked, "Doc.md");
  fs.writeFileSync(direct, "x");
  const realKey = pathKey(fs.realpathSync.native(direct));
  for (const learn of [(keys) => keys.reached(through), (keys) => keys.read(through),
    (keys) => assert.equal(keys.resolveFile(through), through)]) {
    const keys = createFileKeys();
    assert.deepEqual(keys.known(through), [pathKey(through)]);
    await learn(keys);
    assert.deepEqual(keys.known(through), [pathKey(through), realKey]);
    assert.equal(await keys.same(through, direct), true);
    assert.equal(await keys.same(direct, path.join(linked, "Else.md")), false);
  }
  const keys = createFileKeys();
  assert.equal(keys.resolveFile(linked), null);
  assert.equal(keys.resolveFile(path.join(linked, "Missing.md")), null);
  keys.reached(path.join(linked, "Missing.md"));
  assert.deepEqual(keys.known(path.join(linked, "Missing.md")), [pathKey(path.join(linked, "Missing.md"))]);
});

test("a path whose real path cannot be read, or not in time, falls back to the path as written", async () => {
  const realpath = fsp.realpath, timeout = globalThis.setTimeout;
  const file = path.join(root, "offline", "Doc.md");
  const limits = [];
  try {
    fs.promises.realpath = async () => { throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" }); };
    const keys = createFileKeys();
    assert.deepEqual(await keys.read(file), [pathKey(file)]);
    fs.promises.realpath = () => new Promise(() => {});
    globalThis.setTimeout = (fn, ms) => { limits.push(ms); return timeout(fn, 0); };
    assert.deepEqual(await keys.read(file), [pathKey(file)]);
    assert.equal(await keys.same(file, path.join(root, "offline", "Else.md")), false);
    assert.equal(await keys.same(file, path.join(root, "offline", ".", "Doc.md")), true, "one path needs no disk");
  } finally {
    fs.promises.realpath = realpath;
    globalThis.setTimeout = timeout;
  }
  assert.deepEqual(limits, [1000, 1000, 1000]);
});

test("a missing file counts as answered when the nearest folder that answers lacks the next part", async () => {
  const keys = createFileKeys();
  const answered = async (...parts) => (await keys.readAnswered(path.join(root, ...parts))).answered;
  fs.writeFileSync(path.join(root, "Answered.md"), "x");
  assert.equal(await answered("Answered.md"), true);
  assert.equal(await answered("Not there.md"), true);
  assert.equal(await answered("no such folder", "deeper", "Doc.md"), true);

  const target = path.join(root, "link-target");
  fs.mkdirSync(target);
  fs.symlinkSync(target, path.join(root, "dangling"), "junction");
  fs.rmdirSync(target);
  assert.equal(await answered("dangling", "deeper", "Doc.md"), false, "a link that leads nowhere may be a drive that is offline");
});

test("a missing file on a drive with no root that answers stays unanswered", async (t) => {
  const realpath = fsp.realpath;
  t.after(() => { fsp.realpath = realpath; });
  fsp.realpath = async () => { throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); };
  assert.equal((await createFileKeys().readAnswered(path.join(root, "gone", "Doc.md"))).answered, false);
});

test("under a folder for mounts, a missing file is answered only from a mounted drive", async (t) => {
  const mounts = path.join(root, "mounts"), drive = path.join(mounts, "nas");
  fs.mkdirSync(mounts);
  const keys = createFileKeys(process.platform, [fs.realpathSync.native(mounts)]);
  const answered = async () => (await keys.readAnswered(path.join(drive, "Old", "Doc.md"))).answered;
  assert.equal(await answered(), false, "the mount point is gone");
  fs.mkdirSync(drive);
  assert.equal(await answered(), false, "the mount point is an empty folder");
  const stat = fsp.stat;
  t.after(() => { fsp.stat = stat; });
  const real = pathKey(fs.realpathSync.native(drive));
  fsp.stat = async (given, ...rest) => {
    const found = await stat(given, ...rest);
    if (pathKey(given) === real) found.dev += 1;
    return found;
  };
  assert.equal(await answered(), true, "the mounted drive answers");
});

test("the known mount folders apply on macOS and Linux and not on Windows", async () => {
  for (const [platform, given, answered] of [
    ["linux", "/mnt/splitpage-not-there/Doc.md", false], ["linux", "/media/splitpage-user/not-there/Doc.md", false],
    ["linux", "/run/media/splitpage-user/not-there/Doc.md", false], ["darwin", "/Volumes/splitpage-not-there/Doc.md", false],
    ["win32", "/Volumes/splitpage-not-there/Doc.md", true]
  ]) assert.equal((await createFileKeys(platform).readAnswered(given)).answered, answered, platform + " " + given);
});

test("each registration mints a fresh opaque id for its path", () => {
  const ids = createFileRegistry();
  const a = ids.register("/docs/a.md");
  const b = ids.register("/docs/a.md");
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, b);
  assert.equal(ids.pathOf(a), "/docs/a.md");
  assert.equal(ids.pathOf(b), "/docs/a.md");
  assert.equal(ids.pathOf("unknown"), undefined);
  assert.equal(createFileRegistry().pathOf(a), undefined);
});

test("a file entry carries its id, name, whole-millisecond time, size and bytes", async () => {
  const file = path.join(root, "entry.md");
  fs.writeFileSync(file, "hello");
  const when = new Date(1700000000123.7);
  fs.utimesSync(file, when, when);
  const entry = await readFileEntry("id-1", file);
  assert.equal(entry.id, "id-1");
  assert.equal(entry.name, "entry.md");
  assert.equal(entry.lastModified, Math.floor(fs.statSync(file).mtimeMs));
  assert.equal(entry.size, 5);
  assert.ok(entry.bytes instanceof Uint8Array);
  assert.equal(Buffer.from(entry.bytes).toString("utf8"), "hello");
  await assert.rejects(readFileEntry("id-2", path.join(root, "nope.md")), { code: "ENOENT" });
});

test("strings, byte views and array buffers become buffers, and anything else throws", () => {
  assert.equal(toBuffer("hé").toString("utf8"), "hé");
  const backing = new Uint8Array([9, 1, 2, 3, 9]);
  assert.deepEqual([...toBuffer(backing.subarray(1, 4))], [1, 2, 3]);
  assert.deepEqual([...toBuffer(new Uint8Array([4, 5]).buffer)], [4, 5]);
  assert.throws(() => toBuffer(42), /writeFile: unsupported data type/);
  assert.throws(() => toBuffer(null), /writeFile: unsupported data type/);
});

test("an atomic write replaces the file and leaves no temp file", async () => {
  const dir = fs.mkdtempSync(path.join(root, "write-"));
  const file = path.join(dir, "doc.splitpage");
  fs.writeFileSync(file, "old");
  await atomicWrite(file, Buffer.from("new"));
  assert.equal(fs.readFileSync(file, "utf8"), "new");
  assert.deepEqual(fs.readdirSync(dir), ["doc.splitpage"]);
});

test("an atomic write whose rename fails removes its temp file and throws", async () => {
  const dir = fs.mkdtempSync(path.join(root, "fail-"));
  const target = path.join(dir, "taken");
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "inside"), "x");
  await assert.rejects(atomicWrite(target, Buffer.from("new")));
  assert.deepEqual(fs.readdirSync(dir), ["taken"]);
});

function recordingIo(log, fail) {
  return {
    open: async (p, flags) => {
      const fh = await fsp.open(p, flags);
      log.push("open:" + flags);
      return {
        writeFile: async (data) => { log.push("write"); if (fail === "write") throw new Error("disk full"); return fh.writeFile(data); },
        sync: async () => { log.push("sync"); if (fail === "sync") throw new Error("sync failed"); return fh.sync(); },
        close: async () => { log.push("close"); return fh.close(); }
      };
    },
    rename: async (from, to) => { log.push("rename"); if (fail === "rename") throw new Error("rename refused"); return fsp.rename(from, to); },
    unlink: async (p) => { log.push("unlink"); return fsp.unlink(p); }
  };
}

test("an atomic write flushes the temp file to disk before it renames it over the document", async () => {
  const dir = fs.mkdtempSync(path.join(root, "sync-"));
  const file = path.join(dir, "doc.splitpage");
  fs.writeFileSync(file, "old");
  const log = [];
  await atomicWrite(file, Buffer.from("new"), recordingIo(log));
  assert.deepEqual(log, ["open:wx", "write", "sync", "close", "rename"]);
  assert.equal(fs.readFileSync(file, "utf8"), "new");
  assert.deepEqual(fs.readdirSync(dir), ["doc.splitpage"]);
});

for (const fail of ["write", "sync"]) {
  test("an atomic write whose " + fail + " fails closes and removes its temp file, keeps the old document and throws", async () => {
    const dir = fs.mkdtempSync(path.join(root, "fail-" + fail + "-"));
    const file = path.join(dir, "doc.splitpage");
    fs.writeFileSync(file, "old");
    const log = [];
    await assert.rejects(atomicWrite(file, Buffer.from("new"), recordingIo(log, fail)));
    assert.equal(log.includes("rename"), false);
    assert.deepEqual(log.slice(-2), ["close", "unlink"]);
    assert.equal(fs.readFileSync(file, "utf8"), "old");
    assert.deepEqual(fs.readdirSync(dir), ["doc.splitpage"]);
  });
}

test("an atomic write into a missing folder throws and creates nothing", async () => {
  const dir = path.join(root, "absent");
  await assert.rejects(atomicWrite(path.join(dir, "doc.md"), Buffer.from("x")), { code: "ENOENT" });
  assert.equal(fs.existsSync(dir), false);
});

test("a write answers the stamp and size of the file it just replaced", async () => {
  const dir = fs.mkdtempSync(path.join(root, "stamp-"));
  const file = path.join(dir, "doc.splitpage");
  fs.writeFileSync(file, "old");
  const answer = await writeFileEntry(file, Buffer.from("newer"));
  const stat = fs.statSync(file);
  assert.deepEqual(answer, { lastModified: Math.floor(stat.mtimeMs), size: 5 });
  assert.equal(fs.readFileSync(file, "utf8"), "newer");
});

test("a write whose stat fails after the rename still answers that it landed, without a stamp", async () => {
  const dir = fs.mkdtempSync(path.join(root, "nostat-"));
  const file = path.join(dir, "doc.splitpage");
  fs.writeFileSync(file, "old");
  const io = { ...fsp, stat: async () => { throw Object.assign(new Error("EPERM: stat refused"), { code: "EPERM" }); } };
  assert.deepEqual(await writeFileEntry(file, Buffer.from("newer"), io), { size: 5 });
  assert.equal(fs.readFileSync(file, "utf8"), "newer");
  assert.deepEqual(fs.readdirSync(dir), ["doc.splitpage"]);
});

test("a recorded file whose number cannot be read counts as unanswered, and a deleted one as answered", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-number-")), fsp = fs.promises, stat = fsp.stat;
  t.after(() => { fsp.stat = stat; fs.rmSync(root, { recursive: true, force: true }); });
  const given = path.join(root, "Doc.md"), keys = createFileKeys();
  fs.writeFileSync(given, "Doc");
  for (const [code, answered] of [["EIO", false], ["ENOENT", true]]) {
    fsp.stat = async (file, options) => {
      if (options?.bigint) throw Object.assign(new Error(code), { code });
      return stat(file, options);
    };
    assert.equal((await keys.readAnswered(given)).answered, answered, code);
  }
});

test("asking again for a file number that never comes joins the request still open", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-number-")), fsp = fs.promises, stat = fsp.stat;
  t.after(() => { fsp.stat = stat; fs.rmSync(root, { recursive: true, force: true }); });
  const given = path.join(root, "Doc.md"), keys = createFileKeys();
  fs.writeFileSync(given, "Doc");
  let asked = 0;
  fsp.stat = (file, options) => options?.bigint ? (asked++, new Promise(() => {})) : stat(file, options);
  const checks = await Promise.all([1, 2, 3, 4].map(() => keys.readAnswered(given)));
  assert.deepEqual(checks.map(check => check.answered), [false, false, false, false]);
  assert.equal(asked, 1);
});

test("asking again about a recorded file on a silent drive joins the read still open, and never reuses a finished one", async t => {
  const given = path.join(root, "silent", "Doc.md"), keys = createFileKeys();
  const reads = [];
  t.mock.method(fs.promises, "realpath", () => {
    const read = Promise.withResolvers();
    reads.push(read);
    return read.promise;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (let pick = 0; pick < 3; pick++) {
    const asking = keys.readAnswered(given);
    t.mock.timers.tick(1000);
    assert.equal((await asking).answered, false);
  }
  assert.equal(reads.length, 1);

  const joined = keys.readAnswered(given);
  reads[0].resolve(path.join(root, "first", "Doc.md"));
  assert.deepEqual(await joined, { keys: [pathKey(given), pathKey(path.join(root, "first", "Doc.md"))], answered: true });
  const fresh = keys.readAnswered(given);
  assert.equal(reads.length, 2);
  reads[1].resolve(path.join(root, "second", "Doc.md"));
  assert.deepEqual((await fresh).keys, [pathKey(given), pathKey(path.join(root, "second", "Doc.md"))]);
});

function lockedRenameIo(codes) {
  const io = { ...fsp, renames: 0 };
  io.rename = async (from, to) => {
    const code = codes[io.renames++];
    if (code) throw Object.assign(new Error(code + ": file is locked"), { code });
    return fsp.rename(from, to);
  };
  return io;
}

for (const code of ["EBUSY", "EPERM", "EACCES"]) {
  test("a save whose rename meets a brief " + code + " lock retries, lands the new bytes and leaves no temp file", async () => {
    const dir = fs.mkdtempSync(path.join(root, "brief-" + code + "-"));
    const file = path.join(dir, "doc.splitpage");
    fs.writeFileSync(file, "old");
    const io = lockedRenameIo([code, code]);
    const answer = await writeFileEntry(file, Buffer.from("newer"), io);
    assert.equal(io.renames, 3);
    assert.equal(answer.size, 5);
    assert.equal(fs.readFileSync(file, "utf8"), "newer");
    assert.deepEqual(fs.readdirSync(dir), ["doc.splitpage"]);
  });
}

test("a save whose rename stays locked gives up after a bounded number of tries with the lock error, keeping the old file", async () => {
  const dir = fs.mkdtempSync(path.join(root, "held-"));
  const file = path.join(dir, "doc.splitpage");
  fs.writeFileSync(file, "old");
  const io = lockedRenameIo(Array(100).fill("EBUSY"));
  await assert.rejects(writeFileEntry(file, Buffer.from("new"), io), { code: "EBUSY" });
  assert.equal(io.renames, 5);
  assert.equal(fs.readFileSync(file, "utf8"), "old");
  assert.deepEqual(fs.readdirSync(dir), ["doc.splitpage"]);
});

test("a save whose rename fails with another error is not retried", async () => {
  const dir = fs.mkdtempSync(path.join(root, "other-"));
  const file = path.join(dir, "doc.splitpage");
  fs.writeFileSync(file, "old");
  const io = lockedRenameIo(["ENOSPC", "ENOSPC"]);
  await assert.rejects(writeFileEntry(file, Buffer.from("new"), io), { code: "ENOSPC" });
  assert.equal(io.renames, 1);
  assert.equal(fs.readFileSync(file, "utf8"), "old");
  assert.deepEqual(fs.readdirSync(dir), ["doc.splitpage"]);
});

test("a save checks the file again before each rename try", async () => {
  const dir = fs.mkdtempSync(path.join(root, "recheck-"));
  const file = path.join(dir, "doc.splitpage");
  fs.writeFileSync(file, "old");
  let checks = 0;
  await writeFileEntry(file, Buffer.from("newer"), lockedRenameIo(["EBUSY", "EBUSY"]), () => { checks++; });
  assert.equal(checks, 3);
  assert.equal(fs.readFileSync(file, "utf8"), "newer");
});

test("a save whose rename meets a lock while another program writes the file gives up with the lock error, keeping that program's bytes", async () => {
  const dir = fs.mkdtempSync(path.join(root, "outside-"));
  const file = path.join(dir, "doc.splitpage");
  fs.writeFileSync(file, "old");
  const io = { ...fsp, renames: 0 };
  io.rename = async (from, to) => {
    if (io.renames++ === 0) {
      fs.writeFileSync(file, "outside edit");
      throw Object.assign(new Error("EBUSY: file is locked"), { code: "EBUSY" });
    }
    return fsp.rename(from, to);
  };
  await assert.rejects(writeFileEntry(file, Buffer.from("ours"), io), { code: "EBUSY" });
  assert.equal(io.renames, 1);
  assert.equal(fs.readFileSync(file, "utf8"), "outside edit");
  assert.deepEqual(fs.readdirSync(dir), ["doc.splitpage"]);
});
