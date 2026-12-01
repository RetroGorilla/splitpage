"use strict";

function driveFormatSize(bytes: unknown) {
  const n = Number(bytes);
  if (!n) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return Math.round(n / 1024) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}

function formatVideoLength(sec: number | undefined) {
  if (!((sec as number) > 0)) return "";
  const s = Math.round(sec as number);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return (h ? h + ":" + (m < 10 ? "0" : "") + m : m) + ":" + (r < 10 ? "0" : "") + r;
}

const SLUG_MAX_BYTES = 150;
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/;

const SLUG_BASE = /^[\p{L}\p{N}]/u;
const SLUG_KEPT = /[\p{L}\p{N}\p{M}\u200C\u200D]/u;

function utf8Length(text: string) {
  let bytes = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) as number;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

function slugify(s: unknown) {
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let marked = "";
  for (const { segment } of graphemes.segment(String(s || "").normalize("NFC").toLowerCase())) {
    if (!SLUG_BASE.test(segment)) marked += "-";
    else for (const ch of segment) marked += SLUG_KEPT.test(ch) ? ch : "-";
  }
  const joined = marked.replace(/[-\u200C\u200D]*-[-\u200C\u200D]*/g, "-").replace(/^[-\u200C\u200D]+/, "");
  let bytes = 0, cut = "";
  for (const { segment } of graphemes.segment(joined)) {
    bytes += utf8Length(segment);
    if (bytes > SLUG_MAX_BYTES) break;
    cut += segment;
  }
  const slug = cut.replace(/[-\u200C\u200D]+$/, "");
  return slug && !WINDOWS_DEVICE_NAME.test(slug) ? slug : "splitpage";
}

function checksumText(str: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

export {
  checksumText,
  driveFormatSize,
  formatVideoLength,
  slugify
};
