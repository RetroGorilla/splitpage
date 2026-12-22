import test from "node:test";
import assert from "node:assert/strict";
import { importedFileText } from "../../../src/adapters/files/local-files.ts";

const utf8 = (text: string) => new TextEncoder().encode(text);
const read = (...parts: BlobPart[]) => importedFileText(new File(parts, "script.csv"));

test("a file saved in the Windows code page keeps its curly quotes, dashes and accents", async () => {
  const excel = Uint8Array.from([0x43, 0x61, 0x66, 0xe9, 0x2c, 0x49, 0x74, 0x92, 0x73, 0x20, 0x96, 0x20, 0x93, 0x6d, 0x69, 0x6e, 0x65, 0x94]);
  assert.equal(await read(excel), "Café,It’s – “mine”");
});

test("a UTF-8 file is read as UTF-8, its byte order mark left out", async () => {
  assert.equal(await read(utf8("Café,It’s – “mine” 🎬")), "Café,It’s – “mine” 🎬");
  assert.equal(await read(utf8("\uFEFFVisual,Audio")), "Visual,Audio");
});

test("a UTF-8 file that holds a replacement character is still UTF-8", async () => {
  assert.equal(await read(utf8("\uFEFFCafé \uFFFD")), "Café \uFFFD");
  assert.equal(await read(utf8("Cut \uFFFD here \uFFFD")), "Cut \uFFFD here \uFFFD");
});

test("one damaged byte in a UTF-8 file leaves its other quotes, dashes, accents and emoji alone", async () => {
  assert.equal(await read(utf8("It’s a café – “really”. 🎬 "), Uint8Array.of(0xe9), utf8(" tail.")), "It’s a café – “really”. 🎬 \uFFFD tail.");
  assert.equal(await read(utf8("It’s a café").slice(0, -1)), "It’s a caf\uFFFD");
});

test("two code page letters that happen to read as UTF-8 do not make the file UTF-8", async () => {
  const shout = Uint8Array.from([0x43, 0x41, 0x46, 0xc9, 0x92, 0x53, 0x20, 0x93, 0x79, 0x65, 0x73, 0x94]);
  assert.equal(await read(shout), "CAFÉ’S “yes”");
});
