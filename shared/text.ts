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

function utf8Length(ch: string) {
  const code = ch.codePointAt(0) as number;
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
}

function slugify(s: unknown) {
  let bytes = 0, cut = "";
  for (const ch of String(s || "").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, "-").replace(/^-+/, "")) {
    bytes += utf8Length(ch);
    if (bytes > SLUG_MAX_BYTES) break;
    cut += ch;
  }
  const slug = cut.replace(/-+$/, "");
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
