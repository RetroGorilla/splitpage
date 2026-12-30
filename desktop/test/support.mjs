import assert from "node:assert/strict";
import { after } from "node:test";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const NO_SYMLINKS = "  (file symlinks need a privilege this account lacks; the link case runs where they don't)";

// why: run as a script, a test file prints a failed top-level after() and still exits 0.
export function cleanUp(fn) {
  after(async () => {
    try { await fn(); } catch (e) { process.exitCode = 1; throw e; }
  });
}

export function gate() {
  let open = () => {};
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

export function junction(target, at) {
  try { fs.symlinkSync(target, at, "junction"); return true; } catch { return false; }
}

export function trySymlink(target, at) {
  try { fs.symlinkSync(target, at, "file"); return true; } catch { return false; }
}

export function makeSender(id, onSend = () => {}) {
  const sent = [];
  const sender = { id, destroyed: false, isDestroyed: () => sender.destroyed, send: (channel, payload) => { sent.push([channel, payload]); onSend(channel, payload); } };
  return { sender, sent };
}

const under = (given, folder) => path.resolve(given).toLowerCase().startsWith(path.resolve(folder).toLowerCase());

export function slowDrive(t, folder) {
  const fsp = fs.promises, realpath = fsp.realpath;
  const drive = { asleep: false, staysAsleep: false, lateAnswers: 0 };
  const turn = () => new Promise(resolve => setImmediate(resolve));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => { fsp.realpath = realpath; });
  fsp.realpath = async given => {
    if (!drive.asleep || !under(given, folder)) return realpath(given);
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

export function cutOffDrive(t, folder, failure) {
  const fsp = fs.promises, realpath = fsp.realpath;
  const drive = { reachable: false, asked: 0 };
  if (failure === "hangs") t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => { fsp.realpath = realpath; });
  fsp.realpath = async given => {
    if (drive.reachable || !under(given, folder)) return realpath(given);
    drive.asked++;
    if (failure !== "hangs") throw Object.assign(new Error(failure), { code: failure });
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(1000);
    return new Promise(() => {});
  };
  return drive;
}

// why: a file on a share has another real name under each server name, and neither shows the other
export function otherServerName(t, folder) {
  const fsp = fs.promises, realpath = fsp.realpath;
  t.after(() => { fsp.realpath = realpath; });
  fsp.realpath = async given => {
    const real = await realpath(given);
    return under(given, folder) ? path.resolve(given) : real;
  };
}

export function fileNumbers(t, change) {
  const fsp = fs.promises, stat = fsp.stat;
  t.after(() => { fsp.stat = stat; });
  fsp.stat = async (given, options) => {
    const found = await stat(given, options);
    return options?.bigint ? Object.assign(found, await change(given, found)) : found;
  };
}

export const NO_NUMBERS = [
  ["no volume number", () => ({ dev: 0n })],
  ["no file number", () => ({ ino: 0n })]
];

export const SILENT_DRIVES = [
  ["always gives its real name late", (t, folder) => Object.assign(slowDrive(t, folder), { asleep: true, staysAsleep: true })],
  ["never answers", (t, folder) => cutOffDrive(t, folder, "hangs")],
  ["is offline and says the file is not there", (t, folder) => cutOffDrive(t, folder, "ENOENT")],
  ["is offline and gives an error", (t, folder) => cutOffDrive(t, folder, "EIO")]
];

export function walk(dir) {
  const out = [];
  (function go(d) {
    let names;
    try { names = fs.readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = path.join(d, n);
      out.push(path.relative(dir, p));
      if (fs.statSync(p).isDirectory()) go(p);
    }
  })(dir);
  return out.sort();
}

export function readZip(file) {
  const buf = fs.readFileSync(file);
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  assert.ok(e >= 0, "the zip has an end record");
  let count = buf.readUInt16LE(e + 10);
  let cdSize = buf.readUInt32LE(e + 12);
  let cdOffset = buf.readUInt32LE(e + 16);
  let zip64 = false;
  if (count === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
    const locator = e - 20;
    assert.equal(buf.readUInt32LE(locator), 0x07064b50, "a ZIP64 locator sits before the end record");
    const z = Number(buf.readBigUInt64LE(locator + 8));
    assert.equal(buf.readUInt32LE(z), 0x06064b50, "the locator points at the ZIP64 end record");
    count = Number(buf.readBigUInt64LE(z + 32));
    cdSize = Number(buf.readBigUInt64LE(z + 40));
    cdOffset = Number(buf.readBigUInt64LE(z + 48));
    zip64 = true;
  }
  const entries = new Map();
  let wideEntries = 0;
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, "central entry " + i);
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    let packed = buf.readUInt32LE(p + 20);
    let size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    let offset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const extra = buf.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
    if (size === 0xFFFFFFFF || packed === 0xFFFFFFFF || offset === 0xFFFFFFFF) {
      wideEntries++;
      assert.equal(extra.readUInt16LE(0), 1, name + " has a ZIP64 extra field");
      let at = 4;
      if (size === 0xFFFFFFFF) { size = Number(extra.readBigUInt64LE(at)); at += 8; }
      if (packed === 0xFFFFFFFF) { packed = Number(extra.readBigUInt64LE(at)); at += 8; }
      if (offset === 0xFFFFFFFF) offset = Number(extra.readBigUInt64LE(at));
    }
    assert.ok(flags & 0x0800, name + " is flagged as a UTF-8 name");
    assert.equal(buf.readUInt32LE(offset), 0x04034b50, name + " has a local header");
    const localName = buf.readUInt16LE(offset + 26), localExtra = buf.readUInt16LE(offset + 28);
    assert.equal(buf.readUInt32LE(offset + 14), crc, name + ": the local header's CRC matches the directory");
    assert.equal(buf.subarray(offset + 30, offset + 30 + localName).toString("utf8"), name);
    const data = buf.subarray(offset + 30 + localName + localExtra, offset + 30 + localName + localExtra + packed);
    const bytes = method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data);
    assert.equal(bytes.length, size, name + " has its size");
    assert.equal(zlib.crc32(bytes), crc, name + " has its CRC");
    entries.set(name, { bytes, method });
    p += 46 + nameLen + extraLen + commentLen;
  }
  assert.equal(p, cdOffset + cdSize, "the central directory size adds up");
  return { entries, zip64, wideEntries };
}
