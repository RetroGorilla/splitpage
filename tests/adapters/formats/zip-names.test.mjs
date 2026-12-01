import test from "node:test";
import assert from "node:assert/strict";
import { TextDecoder, TextEncoder } from "node:util";
import { zipRead, zipWrite } from "../../../src/adapters/formats/zip.ts";

const UTF8_NAME_FLAG = 0x0800;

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
