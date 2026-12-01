import test from "node:test";
import assert from "node:assert/strict";
import { checksumText, driveFormatSize, formatVideoLength, slugify } from "../../shared/text.ts";

test("driveFormatSize writes bytes, KB or MB and nothing for an empty or unreadable size", () => {
  assert.equal(driveFormatSize(0), "");
  assert.equal(driveFormatSize(undefined), "");
  assert.equal(driveFormatSize("nope"), "");
  assert.equal(driveFormatSize(1), "1 B");
  assert.equal(driveFormatSize(1023), "1023 B");
  assert.equal(driveFormatSize(1024), "1 KB");
  assert.equal(driveFormatSize(1536), "2 KB");
  assert.equal(driveFormatSize("2048"), "2 KB");
  assert.equal(driveFormatSize(1024 * 1024), "1.0 MB");
  assert.equal(driveFormatSize(5.5 * 1024 * 1024), "5.5 MB");
});

test("formatVideoLength writes m:ss or h:mm:ss, rounding to the second, and nothing for no length", () => {
  assert.equal(formatVideoLength(0), "");
  assert.equal(formatVideoLength(-3), "");
  assert.equal(formatVideoLength(NaN), "");
  assert.equal(formatVideoLength(undefined), "");
  assert.equal(formatVideoLength(5), "0:05");
  assert.equal(formatVideoLength(59.6), "1:00");
  assert.equal(formatVideoLength(75), "1:15");
  assert.equal(formatVideoLength(3599), "59:59");
  assert.equal(formatVideoLength(3600), "1:00:00");
  assert.equal(formatVideoLength(3725), "1:02:05");
});

test("slugify makes a lowercase hyphenated file stem and falls back to splitpage", () => {
  assert.equal(slugify("My Great Script!"), "my-great-script");
  assert.equal(slugify("  --Already--Slugged--  "), "already-slugged");
  assert.equal(slugify("Café 2"), "café-2");
  assert.equal(slugify(""), "splitpage");
  assert.equal(slugify(null), "splitpage");
  assert.equal(slugify("!!!"), "splitpage");
});

test("slugify keeps letters and digits of any script, and nothing a file name may not hold", () => {
  assert.equal(slugify("Café review"), "café-review");
  assert.equal(slugify("Cafe\u0301 review"), "café-review");
  assert.equal(slugify("コーヒーのレビュー"), "コーヒーのレビュー");
  assert.equal(slugify("Ψυχή: Ελλάδα"), "ψυχή-ελλάδα");
  assert.equal(slugify("Привет, мир"), "привет-мир");
  assert.equal(slugify("नमस्ते दुनिया"), "नमस्ते-दुनिया");
  assert.equal(slugify("سلام دنیا ۲"), "سلام-دنیا-۲");
  assert.equal(slugify("a<b>c:d\"e/f\\g|h?i*j"), "a-b-c-d-e-f-g-h-i-j");
  assert.equal(slugify("Ends with dots... "), "ends-with-dots");
  assert.equal(slugify("tab\tnew\nline\u0000nul\u202eflip"), "tab-new-line-nul-flip");
  assert.equal(slugify("😀🎬"), "splitpage");
  for (const name of ["CON", "prn", "Aux", "nul", "COM1", "lpt9", "COM¹", " con ", "con."]) assert.equal(slugify(name), "splitpage", name);
  assert.equal(slugify("Con game"), "con-game");
  assert.equal(slugify("console"), "console");
});

test("slugify keeps a file stem short enough for every file system, cut between whole characters", () => {
  const bytes = (s) => new TextEncoder().encode(s).length;
  for (const title of ["a".repeat(300), "あ".repeat(300), "é".repeat(300), "ab ".repeat(100), "𝒜".repeat(300)]) {
    const slug = slugify(title);
    assert.ok(bytes(slug) <= 150 && bytes(slug) > 140, title.slice(0, 3) + ": " + bytes(slug));
    assert.ok(!slug.endsWith("-") && !/\uFFFD/.test(new TextDecoder().decode(new TextEncoder().encode(slug))), slug);
    assert.ok(title.replace(/ /g, "-").toLowerCase().startsWith(slug), slug);
  }
});

test("slugify cuts a long title between whole graphemes, never inside a syllable", () => {
  assert.equal(slugify("a".repeat(146) + " कि"), "a".repeat(146));
  assert.equal(slugify("a".repeat(140) + " कि"), "a".repeat(140) + "-कि");
});

const ZWJ = String.fromCharCode(0x200d);
const ZWNJ = String.fromCharCode(0x200c);
const ACUTE = String.fromCharCode(0x301);
const PLANE = String.fromCharCode(0x2708, 0xfe0f);

test("slugify keeps a joiner between kept letters and drops one that joins nothing", () => {
  assert.equal(slugify("क्" + ZWJ + "ष"), "क्" + ZWJ + "ष");
  assert.equal(slugify("می" + ZWNJ + "خواهم"), "می" + ZWNJ + "خواهم");
  assert.equal(slugify("a" + ZWJ + " b"), "a-b");
  assert.equal(slugify(ZWNJ + "ab" + ZWNJ), "ab");
  assert.equal(slugify(["👨", "👩", "👧"].join(ZWJ) + " family"), "family");
});

test("slugify drops marks whose base character was removed, so an emoji-only title falls back", () => {
  assert.equal(slugify(PLANE), "splitpage");
  assert.equal(slugify(PLANE + " trip"), "trip");
  assert.equal(slugify(ACUTE + "abc"), "abc");
  assert.equal(slugify("a " + ACUTE + "b"), "a-b");
});

test("slugify keeps letters and digits after a prepended format character", () => {
  assert.equal(slugify("\u0600١٢٣"), "١٢٣");
  assert.equal(slugify("\u070fܐܒ"), "ܐܒ");
});

test("slugify works without Intl.Segmenter", (t) => {
  t.mock.property(Intl, "Segmenter", undefined);
  assert.equal(slugify("Café review"), "café-review");
  assert.equal(slugify("नमस्ते दुनिया 𝒜"), "नमस्ते-दुनिया-𝒜");
  assert.equal(slugify("a " + PLANE + " trip"), "a-trip");
  assert.equal(slugify("𝒜".repeat(38)), "𝒜".repeat(37));
});

test("checksumText is a stable 32-bit FNV-1a hash in hex", () => {
  assert.equal(checksumText(""), "811c9dc5");
  assert.equal(checksumText("a"), "e40c292c");
  assert.equal(checksumText("foobar"), "bf9cf968");
  assert.notEqual(checksumText("abc"), checksumText("abd"));
});
