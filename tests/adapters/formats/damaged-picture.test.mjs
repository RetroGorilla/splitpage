import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync, constants } from "node:zlib";
import { pictureDamaged } from "../../../src/adapters/formats/damaged-picture.ts";
import { imageDims, sniffImageMime } from "../../../shared/blob-policy.ts";
import { damagedFiles, irregularFiles, jpeg, png, pngParts } from "../print/damaged-picture-files.js";

const DEFLATE = {
  stored: {},
  "dynamic codes": { deflate: (raw) => new Uint8Array(deflateSync(raw)) },
  "fixed codes": { deflate: (raw) => new Uint8Array(deflateSync(raw, { strategy: constants.Z_FIXED })) },
  "literals only": { deflate: (raw) => new Uint8Array(deflateSync(raw, { strategy: constants.Z_HUFFMAN_ONLY })) },
  "a small window": { deflate: (raw) => new Uint8Array(deflateSync(raw, { windowBits: 9, memLevel: 1 })) }
};

for (const [name, options] of Object.entries(DEFLATE)) {
  test(`pictures with part of their data missing or unreadable are damaged (${name})`, () => {
    for (const [file, bytes] of Object.entries(damagedFiles(options))) {
      assert.ok(imageDims(bytes), file + " still has a readable header");
      assert.equal(pictureDamaged(bytes), true, file);
    }
  });

  test(`pictures that are irregular but whole are not damaged (${name})`, () => {
    for (const [file, bytes] of Object.entries(irregularFiles(options))) {
      assert.ok(imageDims(bytes), file + " has a readable header");
      assert.equal(pictureDamaged(bytes), false, file);
    }
  });
}

test("a PNG cut off anywhere before its last row of data is damaged, and anywhere after it is not", () => {
  const parts = pngParts(40, 30, DEFLATE["dynamic codes"]);
  const whole = png(parts);
  const dataEnd = whole.length - parts.end.length - 4 - 4;
  for (let size = 33; size <= whole.length; size++) {
    const damaged = pictureDamaged(whole.subarray(0, size));
    if (size < dataEnd - 4) assert.equal(damaged, true, "cut to " + size);
    if (size >= dataEnd) assert.equal(damaged, false, "cut to " + size);
  }
});

test("a JPEG with no end marker is damaged only while more than its last row of blocks is missing", () => {
  const whole = jpeg(64, 80), last = [];
  for (let size = whole.length; size > 200; size--) last.push(pictureDamaged(whole.subarray(0, size)));
  const from = last.indexOf(true);
  assert.ok(from > 2, "the last bytes can go");
  assert.ok(last.slice(from).every(Boolean), "every shorter cut is damaged");
  assert.ok(from < (whole.length - 200) / 4, "no more than about one row of ten is let go");
});

test("a progressive JPEG whose first pass is whole is left alone, because the whole picture still shows", () => {
  const whole = jpeg(160, 240, { progressive: true });
  const second = whole.lastIndexOf(0xda);
  assert.equal(pictureDamaged(whole.subarray(0, second + 12)), false);
});

test("a JPEG closed early, a picture of another kind and anything unreadable are left to the browser", () => {
  const photo = jpeg(160, 240);
  const closed = photo.slice(0, photo.length >> 1);
  closed.set([0xff, 0xd9], closed.length - 2);
  assert.equal(pictureDamaged(closed), false);
  const gif = Uint8Array.from([..."GIF89a"].map((char) => char.charCodeAt(0)).concat([10, 0, 10, 0, 0, 0, 0]));
  const webp = Uint8Array.from("RIFF\0\0\0\0WEBPVP8 ", (char) => char.charCodeAt(0));
  for (const bytes of [gif, webp, new Uint8Array(0), Uint8Array.of(1, 2, 3)]) assert.equal(pictureDamaged(bytes), false, String(sniffImageMime(bytes)));
  const unknownColor = png(pngParts(20, 20));
  unknownColor[25] = 5;
  assert.equal(pictureDamaged(unknownColor), false);
  const arithmetic = photo.slice(0, 300);
  arithmetic[arithmetic.findIndex((byte, at) => byte === 0xff && arithmetic[at + 1] === 0xc0) + 1] = 0xc9;
  assert.equal(pictureDamaged(arithmetic), false);
});

test("no bytes make the check throw", () => {
  let seed = 11;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8;
  const sources = [png(pngParts(40, 30, DEFLATE["dynamic codes"])), jpeg(64, 80, { sampling: 2 }), jpeg(64, 80, { progressive: true, restart: 5 })];
  for (let round = 0; round < 3000; round++) {
    const bytes = sources[round % 3].slice(0, 20 + next() % sources[round % 3].length);
    for (let n = next() % 6; n > 0; n--) bytes[3 + next() % (bytes.length - 3)] = next();
    assert.equal(typeof pictureDamaged(bytes), "boolean");
  }
});

test("the rows a PNG's data holds are counted exactly, however it was compressed", () => {
  let seed = 5;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8;
  const strategies = [constants.Z_DEFAULT_STRATEGY, constants.Z_FILTERED, constants.Z_HUFFMAN_ONLY, constants.Z_RLE, constants.Z_FIXED];
  for (let round = 0; round < 150; round++) {
    const width = 1 + next() % 400, height = 1 + next() % 120, spread = 1 + next() % 256, repeat = next() % 100, skew = next() % 3;
    const raw = new Uint8Array((width + 1) * height);
    for (let at = 0; at < raw.length; at++) {
      const far = 1 + next() % Math.min(32768, at + 1);
      raw[at] = at > 40 && next() % 100 < repeat ? raw[at - (far > at ? 1 : far)] : skew ? (next() % spread) * (next() % spread) >> 8 * (skew - 1) : next() % spread;
      if (next() % 200 === 0) { const run = Math.min(next() % 300, raw.length - at, at); raw.copyWithin(at, at - run, at); at += run; }
    }
    const options = { level: next() % 10, memLevel: 1 + next() % 9, windowBits: 9 + next() % 7, strategy: strategies[next() % 5] };
    const make = (rows) => png({ ...pngParts(width, rows, { color: 0 }), data: new Uint8Array(deflateSync(raw, options)) });
    assert.equal(pictureDamaged(make(height)), false, JSON.stringify({ round, width, height, ...options }));
    assert.equal(pictureDamaged(make(height + 1)), true, "one row more: " + JSON.stringify({ round, width, height, ...options }));
  }
});
