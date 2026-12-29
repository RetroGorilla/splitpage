import test from "node:test";
import assert from "node:assert/strict";
import { TextDecoder, TextEncoder } from "node:util";
import { crc32, deflateRawSync } from "node:zlib";
import { zipRead, zipWrite } from "../../../src/adapters/formats/zip.ts";

const UTF8_NAME_FLAG = 0x0800;

for (const method of [0, 8]) {
  test("zipRead checks the expanded length and checksum for method " + method, async () => {
    const data = new TextEncoder().encode("A long story. ".repeat(12));
    const zip = zipWrite([{ name: "story", data: method === 8 ? deflateRawSync(data) : data }]);
    const view = new DataView(zip.buffer);
    const central = view.getUint32(zip.length - 6, true);
    for (const offset of [8, central + 10]) {
      view.setUint16(offset, method, true);
      view.setUint32(offset + 6, crc32(data), true);
      view.setUint32(offset + 14, data.length, true);
    }
    const read = async () => (await zipRead(zip.buffer)).get("story");
    assert.deepEqual(await read(), data);
    for (const field of [central + 16, central + 24]) {
      zip[field] ^= 1;
      await assert.rejects(read(), /damaged-zip-entry/);
      zip[field] ^= 1;
    }
    if (method === 8) {
      zip[30 + "story".length] |= 6;
      await assert.rejects(read(), /damaged-zip-entry/);
    }
  });
}

function headers(zip) {
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const found = [];
  for (let p = 0; p + 4 <= zip.length; p++) {
    const sig = dv.getUint32(p, true);
    if (sig === 0x04034b50) {
      const nameLen = dv.getUint16(p + 26, true);
      found.push({ kind: "local", flags: dv.getUint16(p + 6, true), name: zip.subarray(p + 30, p + 30 + nameLen) });
    } else if (sig === 0x02014b50) {
      const nameLen = dv.getUint16(p + 28, true);
      found.push({ kind: "central", flags: dv.getUint16(p + 8, true), name: zip.subarray(p + 46, p + 46 + nameLen) });
    }
  }
  return found;
}

test("zipWrite marks a non-ASCII entry name as UTF-8 in both headers so unzip tools show it right", async () => {
  const name = "café-review.md";
  const zip = zipWrite([{ name, data: new TextEncoder().encode("# Café") }, { name: "images/a.png", data: new Uint8Array([1, 2]) }]);
  const found = headers(zip);
  assert.deepEqual(found.map((h) => h.kind), ["local", "local", "central", "central"]);
  for (const h of found) {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(h.name);
    if (decoded === name) {
      assert.equal(h.flags & UTF8_NAME_FLAG, UTF8_NAME_FLAG, h.kind);
      assert.deepEqual([...h.name], [...new TextEncoder().encode(name)]);
    } else {
      assert.equal(decoded, "images/a.png");
      assert.equal(h.flags, 0, h.kind);
    }
  }
  const reader = await zipRead(zip.buffer);
  assert.deepEqual(reader.names, [name, "images/a.png"]);
});
