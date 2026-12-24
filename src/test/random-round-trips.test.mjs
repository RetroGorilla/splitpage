import "./_dom.mjs";
import "fake-indexeddb/auto";
import "./_preferences-started.mjs";
import "./_export-kit-started.mjs";
import "./_export-services-started.mjs";
import "./_project-file-services-started.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import markdownit from "markdown-it";
import { image as goldenImage } from "./golden-helpers.mjs";
import { migrateRows } from "../bootstrap/document-ports.ts";
import { exportDocumentOf } from "../bootstrap/wiring/export-capture.ts";
import { sanitizeHtml } from "../bootstrap/richtext.ts";
import { exportServices } from "../application/export/services.ts";
import { exportAssetsNow } from "../adapters/formats/export-assets.ts";
import { intern } from "../adapters/storage/02c-blobs.ts";
import { zipRead } from "../adapters/formats/zip.ts";
import { buildDocx, buildNarrationDocx, buildNarrationText, docxToRows } from "../adapters/formats/docx.ts";
import { buildBreakdownCsv, buildBrollCsv, buildCsv, csvToRows } from "../adapters/formats/csv.ts";
import { buildBreakdownXlsx, buildBrollXlsx, buildScriptXlsx } from "../adapters/formats/xlsx.ts";
import { htmlToPlainScript, toMarkdownDoc, toMarkdownTableDoc } from "../adapters/formats/export-text.ts";
import { detectTwoColumnFormat, parseImportRows } from "../adapters/formats/import-text.ts";
import { normalizeImportedRows } from "../adapters/formats/import-rows.ts";
import { buildMarkdownProject, buildSplitpageCopy, parseProjectFileState } from "../adapters/formats/project-file.ts";
import { standaloneHtmlFor } from "../adapters/page/standalone-html.ts";
import { capturePageShell } from "../adapters/page/page-shell.ts";
import { buildScriptWithListsPrintPage, buildBreakdownPrintPage, buildPackingListPrintPage, buildShotListPrintPage } from "../adapters/formats/list-print.ts";
import { toHtml } from "../core/text/html.ts";
import { normalizeCell } from "../core/text/runs.ts";
import { projectArchive } from "../core/document/archive.ts";

globalThis.Image = class { set src(value) { this.width = 3; this.height = 2; queueMicrotask(() => this.onload()); } };
window.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() {}, getImageData: () => ({ data: [0, 0, 0, 255] }) });
let drawn = 0;
window.HTMLCanvasElement.prototype.toDataURL = () => goldenImage("jpeg", 3 + (++drawn % 7), 2).dataUrl;

const FROM = Number(process.env.RT_FROM || 1);
const COUNT = Number(process.env.RT_COUNT || 40);
const AVOID = new Set(String(process.env.RT_AVOID || "").split(",").filter(Boolean));
const OUT = process.env.RT_OUT || "";
const SHRINK = Number(process.env.RT_SHRINK || 2);
const ONLY = process.env.RT_ONLY ? new RegExp(process.env.RT_ONLY) : null;

function rng(seed) {
  let a = (seed * 2654435761) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.int = (n) => Math.floor(next() * n);
  next.pick = (list) => list[next.int(list.length)];
  next.chance = (p) => next() < p;
  return next;
}

const FRAGMENTS = ["*", "_", "#", "|", "`", "[", "]", "<", ">", "&", "\"", "'", ",", ";", "=", "+", "-", "@", "\t", "  ",
  "**", "__", "~~", "<b>", "</b>", "<br>", "<u>", "<!--", "-->", "&amp;", "&lt;", "[a](b)", "![x](y)", "((", "))", "(", ")", "\\", "!",
  "{", "}", "^", "~", ".", ":", "1.", "\u{1F600}", "\u{1F469}\u200D\u{1F467}", "\u00e9", "\u00df", "\u03a9", "\u201cq\u201d", "\"\"",
  "http://x.example/a_b", "www.example.com", "$1", "%", "?"];

const LEADS = {
  hash: "# ", hash2: "## ", h3: "### Beat 02 ", mdcomments: "## Comments", mdbreakdown: "## Production breakdown",
  dash: "- ", plus: "+ ", star: "* ", num: "1. ", quote: "> ", pipe: "| ", rule: "---", equals: "===", fence: "```", tilde: "~~~",
  eq: "=", plusn: "+", minus: "-", at: "@", visual: "Visual: ", audio: "Audio: ", visualmd: "*Visual \u2014* ", sfx: "SFX: ",
  music: "MUSIC: ", time: "1:30 ", broll: "B-roll: ", play: "\u25b6 ", bracket: "[1] ", htmlc: "<!-- ", indent: "    ", tab: "\t",
  space: " ", bullet: "\u2022 ", apos: "'=", tabletag: "|---|---|", colon: ":--- ", paren: "(note) ", dquote: "\""
};

function makeSpec(seed) {
  const r = rng(seed);
  let n = 0;
  const tok = () => (r.chance(0.12) ? "zq\u00e9" : "zq") + (++n) + "z";
  const frag = () => {
    for (let i = 0; i < 20; i++) {
      const f = r.pick(FRAGMENTS);
      if (!AVOID.has("frag:" + f)) return f;
    }
    return "";
  };
  const marks = (field) => {
    const m = {};
    if (AVOID.has("marks") || !r.chance(0.22)) return m;
    for (const k of ["b", "i", "u", "s", "hl"]) if (r.chance(0.25) && !AVOID.has("mark:" + k)) m[k] = true;
    if (field === "audio" && r.chance(0.12) && !AVOID.has("mark:dir")) m.dir = true;
    return m;
  };
  const tags = [];
  const tagFor = (t) => {
    const cat = r.pick(["prop", "location", "cast", "vfx", "sound", "gear"]);
    tags.push({ id: "t" + tags.length, cat, name: t, status: r.pick(["needed", "sourcing", "have", "returned"]),
      notes: r.chance(0.4) ? tok() + " " + frag() : "", owner: r.chance(0.3) ? "p1" : "",
      path: (cat === "vfx" || cat === "sound") && r.chance(0.3) ? "files/" + tok() + ".mov" : undefined });
    return "t:" + cat + ":" + t;
  };
  const seg = (field) => {
    const out = { marks: marks(field) };
    let t = "";
    if (r.chance(0.3)) t += frag();
    const word = tok();
    t += word;
    if (r.chance(0.3)) t += frag();
    out.t = t;
    if (!out.marks.dir && r.chance(0.07) && !AVOID.has("link")) out.href = r.pick(["https://example.com/a_b?c=1&d=2", "https://example.com/(x)", "mailto:a@example.com", "https://example.com/a%20b"]);
    if (!out.marks.dir && r.chance(0.08) && !AVOID.has("tag")) { out.t = word; out.tag = tagFor(word); }
    return out;
  };
  const line = (field) => {
    if (r.chance(0.1) && !AVOID.has("emptyline")) return { kind: "plain", segs: [] };
    const segs = [];
    const many = 1 + r.int(3);
    for (let i = 0; i < many; i++) {
      if (i) segs.push({ t: r.chance(0.8) ? " " : "", marks: {} });
      segs.push(seg(field));
    }
    let kind = "plain";
    if (r.chance(0.22)) kind = r.pick(Object.keys(LEADS));
    if (AVOID.has("lead:" + kind)) kind = "plain";
    if (kind === "broll" && field === "visual") kind = "plain";
    if (field === "audio" && !AVOID.has("cue") && r.chance(0.05)) kind = "cue";
    if (!AVOID.has("trail") && r.chance(0.04)) segs.push({ t: r.chance(0.5) ? " " : "  ", marks: {} });
    return { kind, segs };
  };
  const cell = (field) => {
    if (r.chance(0.15)) return [];
    const many = 1 + (r.chance(0.35) ? r.int(4) : 0);
    const lines = [];
    for (let i = 0; i < many; i++) lines.push(line(field));
    return lines;
  };
  const beatCount = r.int(13);
  const beats = [];
  for (let i = 0; i < beatCount; i++) {
    const beat = { visual: cell("visual"), audio: cell("audio"), status: r.pick(["todo", "ready", "shot"]) };
    if (r.chance(0.1)) { beat.visual = []; beat.audio = []; }
    if (r.chance(0.1)) beat.length = 1 + r.int(200);
    if (r.chance(0.08) && !AVOID.has("archive")) beat.archived = true;
    if (r.chance(0.15) && !AVOID.has("heading")) beat.heading = tok() + (r.chance(0.4) ? " " + frag() + tok() : "");
    if (r.chance(0.1) && !AVOID.has("picture")) beat.pics = 1 + r.int(2);
    if (r.chance(0.08) && !AVOID.has("vlink")) beat.links = [r.chance(0.5) ? { href: "https://www.youtube.com/watch?v=abc_123" } : { name: tok() + (r.chance(0.3) ? frag() : "") + ".mov" }];
    if (r.chance(0.18) && !AVOID.has("shot")) {
      beat.shot = { name: tok() + (r.chance(0.4) ? " " + frag() + tok() : ""), note: r.chance(0.6) ? tok() + (r.chance(0.3) ? " " + frag() : "") + (r.chance(0.2) ? "\n" + tok() : "") : "",
        status: r.pick(["unshot", "shot"]), reshoot: r.chance(0.2), owner: r.chance(0.3) ? "p1" : "" };
    }
    if (r.chance(0.03) && !AVOID.has("long")) beat.audio = [{ kind: "plain", segs: [{ t: "zq" + "a".repeat(5000) + (++n) + "z", marks: {} }] }];
    beats.push(beat);
  }
  const comments = [];
  if (beats.length && !AVOID.has("comment")) {
    const many = r.chance(0.35) ? 1 + r.int(3) : 0;
    for (let c = 0; c < many; c++) {
      const b = r.int(beats.length);
      const field = r.pick(["visual", "audio"]);
      const l = beats[b][field].find(x => x.segs.length && x.kind !== "cue");
      if (!l) continue;
      const s = l.segs.find(x => x.t.includes("zq") && !x.cmt);
      if (!s) continue;
      const id = "c" + c;
      s.cmt = id;
      const body = () => tok() + (r.chance(0.5) ? " " + frag() : "") + (r.chance(0.25) ? "\n" + frag() + tok() : "");
      comments.push({ id, beat: b, field, body: body(), resolved: r.chance(0.3),
        replies: r.chance(0.5) ? [body()] : [], image: r.chance(0.1) });
    }
  }
  const title = r.chance(0.1) ? tok() + " " + frag() + tok() : tok();
  return { seed, title, beats, comments, tags, picKind: r.chance(0.5) ? "jpeg" : "png" };
}

function runsOf(lines, shotId) {
  const runs = [];
  let keyed = false;
  lines.forEach((l, i) => {
    if (i) runs.push({ text: "\n", marks: {} });
    const cue = l.kind === "cue";
    if (cue) runs.push({ text: "SFX: ", marks: { cue: true } });
    else if (l.kind !== "plain" && LEADS[l.kind] !== undefined) runs.push({ text: LEADS[l.kind], marks: {} });
    for (const s of l.segs) {
      const marks = { ...s.marks };
      if (s.href) marks.href = s.href;
      if (s.tag) marks.tag = s.tag;
      if (s.cmt) marks.cmt = [s.cmt];
      if (cue) marks.cue = true;
      runs.push({ text: s.t, marks });
    }
  });
  if (shotId && !keyed) {
    if (runs.length) runs.push({ text: "\n", marks: {} });
    runs.push({ atom: "broll", id: shotId.id, text: "B-roll:", marks: {} }, { text: " " + shotId.name, marks: {} });
  }
  return runs;
}

const cellHtmlOf = (runs) => toHtml(normalizeCell(runs));
const pictures = new Map();
function picture(kind, k) {
  const key = kind + k;
  if (!pictures.has(key)) pictures.set(key, intern(goldenImage(kind, 3 + k, 2 + k).bytes));
  return pictures.get(key);
}

function documentOf(spec) {
  const comments = [];
  const shots = [];
  const sections = [];
  const archived = new Set();
  const rows = spec.beats.map((beat, i) => {
    const id = "r" + i;
    let shot = null;
    if (beat.shot) {
      shot = { id: "bs" + i, name: beat.shot.name };
      shots.push({ id: shot.id, name: beat.shot.name, desc: "", status: beat.shot.status, reshoot: beat.shot.reshoot,
        notes: beat.shot.note, owner: beat.shot.owner, audioRef: "", location: "", props: [], origin: "script" });
    }
    const row = { id, status: beat.status, visualText: cellHtmlOf(runsOf(beat.visual, shot)), audioText: cellHtmlOf(runsOf(beat.audio)) };
    if (beat.length) row.lengthSeconds = beat.length;
    if (beat.pics) {
      row.imageRef = picture(spec.picKind, 0);
      if (beat.pics > 1) row.moreImages = [{ imageRef: picture(spec.picKind, 1) }];
    }
    if (beat.links) row.moreImages = [...(row.moreImages || []), { links: beat.links }];
    if (beat.heading) sections.push({ id: "s" + i, name: beat.heading, firstSceneId: id });
    if (beat.archived) archived.add(id);
    return row;
  });
  for (const c of spec.comments) {
    if (!spec.beats[c.beat]) continue;
    const field = c.field + "Text";
    if (!rows[c.beat][field].includes('data-cmt="' + c.id + '"')) continue;
    const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");
    comments.push({ id: c.id, rowId: "r" + c.beat, field, author: "Ann", quotedText: "quoted", resolved: c.resolved,
      body: esc(c.body) + (c.image ? '<img class="comment-img" data-blob="' + picture("png", 0).sha256 + '">' : ""),
      createdAt: "2026-10-01T09:00:0" + comments.length + ".000Z",
      replies: c.replies.map((body, k) => ({ id: c.id + "r" + k, author: "Bo", body: esc(body), createdAt: "2026-10-02T09:00:00.000Z" })) });
  }
  const used = rows.map(row => row.visualText + row.audioText).join("");
  const raw = { schema: 5, title: spec.title, docId: "d" + "7".repeat(32), people: [{ id: "p1", name: "Pat" }],
    productionTags: spec.tags.filter(t => used.includes('data-tag-name="' + t.name + '"')),
    brollShots: shots, rows, comments, sections, wordsPerMinute: 150 };
  const state = migrateRows(raw);
  if (archived.size) projectArchive(state, archived);
  return migrateRows(state);
}

const TOKEN = /zq\u00e9?a*\d+z/g;
const tokensIn = (s) => String(s).match(TOKEN) || [];
const short = (s) => JSON.stringify(s && s.length > 300 ? s.slice(0, 300) + "\u2026" : s);
const norm = (s) => String(s).replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n+/g, "\n").trim();
const exact = (s) => String(s).replace(/\u00a0/g, " ").trim();

const runsIn = (html) => normalizeCell(exportServices().fromHtml(html || ""));

function plainOf(html, opts = {}) {
  const [open, close] = opts.doubled ? ["((", "))"] : ["(", ")"];
  let runs = runsIn(html);
  let lines = [[]];
  for (const run of runs) {
    if (run.atom) { lines[lines.length - 1].push({ text: run.atom === "broll" && opts.brollChip ? "B-roll" : run.text, marks: run.marks }); continue; }
    run.text.split("\n").forEach((part, i) => {
      if (i) lines.push([]);
      if (part) lines[lines.length - 1].push({ text: part, marks: run.marks });
    });
  }
  if (opts.noCues) lines = lines.filter(l => !l.some(x => x.marks.cue));
  const flat = [];
  lines.forEach((l, i) => { if (i) flat.push({ text: "\n", marks: {} }); flat.push(...l); });
  let out = "";
  flat.forEach((x, i) => {
    if (x.marks.dir && !(flat[i - 1] && flat[i - 1].marks.dir)) out += open;
    out += x.text;
    if (x.marks.dir && !(flat[i + 1] && flat[i + 1].marks.dir)) out += close;
  });
  return out;
}

function styled(html, keys) {
  const out = [];
  for (let run of runsIn(html)) {
    if (run.marks.dir || run.marks.cue) run = { ...run, marks: { ...run.marks, i: false } };
    if (run.marks.href) run = { ...run, marks: { ...run.marks, u: false } };
    const sig = keys.map(k => k === "href" ? (run.marks.href ? "@" + run.marks.href : "") : run.marks[k] ? k + " " : "").join("");
    for (const ch of String(run.text || "").replace(/\u00a0/g, " ")) out.push([ch, /\s/.test(ch) ? "" : sig]);
  }
  while (out.length && /\s/.test(out[0][0])) out.shift();
  while (out.length && /\s/.test(out[out.length - 1][0])) out.pop();
  return out;
}

class Faults {
  constructor() { this.list = []; }
  add(check, detail) { if (!this.list.some(f => f.check === check)) this.list.push({ check, detail }); }
  text(check, want, got) {
    if (want === got) return;
    let at = 0;
    while (at < want.length && want[at] === got[at]) at++;
    this.add(check, "want " + short(want.slice(Math.max(0, at - 40), at + 80)) + " got " + short(got.slice(Math.max(0, at - 40), at + 80)));
  }
  tokens(check, want, got) { this.text(check, want.join(" "), got.join(" ")); }
}

function parseXml(text, name) {
  const xml = new DOMParser().parseFromString(text, "application/xml");
  if (xml.getElementsByTagName("parsererror").length) throw new Error("invalid XML in " + name);
  return xml;
}

async function openZip(bytes) {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  while (view.readUInt32LE(at) === 0x04034b50) {
    const size = view.readUInt32LE(at + 18);
    const start = at + 30 + view.readUInt16LE(at + 26) + view.readUInt16LE(at + 28);
    if (view.readUInt16LE(at + 8) !== 0) throw new Error("compressed entry");
    if (crc32(view.subarray(start, start + size)) !== view.readUInt32LE(at + 14)) throw new Error("bad CRC");
    at = start + size;
  }
  if (view.readUInt32LE(at) !== 0x02014b50) throw new Error("bad central directory");
  const zip = await zipRead(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const parts = {};
  for (const name of zip.names) {
    if (/\.(xml|rels)$/.test(name)) parts[name] = parseXml(new TextDecoder().decode(await zip.get(name)), name);
  }
  for (const [name, xml] of Object.entries(parts)) {
    if (!name.endsWith(".rels")) continue;
    const base = name.replace(/_rels\/[^/]*\.rels$/, "");
    for (const rel of xml.getElementsByTagName("Relationship")) {
      if (rel.getAttribute("TargetMode") === "External") continue;
      const target = rel.getAttribute("Target");
      const path = target.startsWith("/") ? target.slice(1) : base + target;
      if (!zip.names.includes(path)) throw new Error("missing part " + path);
    }
  }
  return parts;
}

function strictCsv(text) {
  const src = text.replace(/^\uFEFF/, "");
  const rows = [[]];
  let i = 0;
  for (;;) {
    let field = "";
    if (src[i] === '"') {
      i++;
      for (;;) {
        if (i >= src.length) throw new Error("unterminated quote");
        if (src[i] === '"') {
          if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
          i++;
          break;
        }
        field += src[i++];
      }
      if (i < src.length && src[i] !== "," && src[i] !== "\r") throw new Error("text after closing quote");
    } else {
      while (i < src.length && src[i] !== "," && src[i] !== "\r" && src[i] !== "\n") {
        if (src[i] === '"') throw new Error("bare quote");
        field += src[i++];
      }
    }
    rows[rows.length - 1].push(field);
    if (i >= src.length) return rows;
    if (src[i] === ",") { i++; continue; }
    if (src[i] === "\r" && src[i + 1] === "\n") { i += 2; rows.push([]); continue; }
    throw new Error("bare line break");
  }
}

function xlsxSheet(parts) {
  const shared = parts["xl/sharedStrings.xml"];
  const strings = shared ? [...shared.getElementsByTagName("si")].map(si => [...si.getElementsByTagName("t")].map(t => t.textContent).join("")
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)))) : [];
  const out = [];
  for (const name of Object.keys(parts).filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()) {
    const sheet = parts[name];
    if (sheet.getElementsByTagName("f").length) throw new Error("formula in " + name);
    out.push([...sheet.getElementsByTagName("row")].map(row => {
      const cells = [];
      for (const c of row.getElementsByTagName("c")) {
        const col = c.getAttribute("r").replace(/\d+/g, "").split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
        const v = c.getElementsByTagName("v")[0];
        cells[col] = c.getAttribute("t") === "s" ? strings[Number(v.textContent)] : c.getAttribute("t") === "inlineStr"
          ? c.getElementsByTagName("t")[0].textContent : v ? v.textContent : "";
      }
      return Array.from(cells, x => x === undefined ? "" : x);
    }));
  }
  return out;
}

const html = (text) => new DOMParser().parseFromString(text, "text/html");

function blockText(el) {
  let out = "";
  (function walk(node) {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) out += node.tagName === "PRE" || node.tagName === "CODE" ? child.nodeValue : child.nodeValue.replace(/\n/g, "");
      else if (child.nodeType === 1) {
        if (child.tagName === "BR") out += "\n";
        else if (child.tagName === "SUP") continue;
        else if (child.tagName === "IMG") out += "";
        else { walk(child); if (/^(P|LI|H[1-6]|PRE|TR|BLOCKQUOTE|DIV)$/.test(child.tagName)) out += "\n"; }
      }
    }
  })(el);
  return out;
}

const reader = markdownit({ html: true });
const RENDERED = { b: "STRONG", i: "EM", u: "U", s: "S", hl: "MARK" };

const videoText = (row) => (row.moreImages || []).flatMap(m => m.links || []);

function visibleRows(state) { return state.rows; }
const isBlankRow = (row) => !plainOf(row.visualText).trim() && !plainOf(row.audioText).trim();
const hasMedia = (row) => !!row.imageRef || !!(row.moreImages || []).length || !!(row.imageLinks || []).length;

function compareRows(f, label, want, got, keys, opts = {}) {
  if (!label.startsWith("docx")) opts = { cueText: true, ...opts };
  if (got.length !== want.length) {
    f.add(label + ":beat-count", "want " + want.length + " got " + got.length + " :: " +
      short(got.map(x => [plainOf(x.visualText), plainOf(x.audioText)])) + " from " + short(want.map(x => [plainOf(x.visualText), plainOf(x.audioText)])));
    return;
  }
  const norms = opts.loose ? norm : exact;
  want.forEach((row, i) => {
    for (const side of ["visualText", "audioText"]) {
      const a = norms(plainOf(row[side])), b = norms(plainOf(got[i][side]));
      if (a !== b) { f.text(label + ":" + side + "-words", a, b); continue; }
      if (opts.loose) continue;
      const typedCue = opts.cueText && /^(SFX|MUSIC):/im.test(plainOf(row[side]));
      const used = typedCue ? keys.filter(k => k !== "cue" && k !== "i") : keys;
      const x = styled(row[side], used), y = styled(got[i][side], used);
      for (let k = 0; k < Math.min(x.length, y.length); k++) {
        if (x[k][1] !== y[k][1]) {
          f.add(label + ":" + side + "-format", "at " + short(plainOf(row[side])) + " char " + k + " " + short(x[k][0]) + " want [" + x[k][1] + "] got [" + y[k][1] + "]");
          break;
        }
      }
    }
  });
}

const VOLATILE = new Set(["docId", "rev", "lastEditedBy", "lastEditedAt", "updatedAt", "updatedBy"]);
const canon = (v) => JSON.stringify(v, (k, x) => VOLATILE.has(k) ? undefined : x && typeof x === "object" && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map(key => [key, x[key]])) : x);

async function openState(f, label, name, text) {
  const parsed = await parseProjectFileState({ name, text: async () => text }, { noAsk: true });
  if (!parsed || parsed.error) { f.add(label + ":open", "could not open: " + (parsed && parsed.error)); return null; }
  return parsed.state;
}

function sameState(f, label, a, b) {
  for (const key of ["title", "rows", "archivedBeats", "sections", "comments", "productionTags", "brollShots", "people"]) {
    f.text(label + ":" + key, canon(a[key] ?? null), canon(b[key] ?? null));
  }
}

function importedState(title, rows) {
  return migrateRows({ schema: 5, title: title || "Imported", docId: "d" + "8".repeat(32), rows: rows.map(x => ({ ...x })), wordsPerMinute: 150 });
}

function openText(text) {
  const mode = detectTwoColumnFormat(text) ? "twocolumn" : "paragraph";
  return { mode, rows: normalizeImportedRows(parseImportRows(text, mode), sanitizeHtml) };
}

function docxBeatTables(xml) {
  return [...xml.getElementsByTagName("w:tbl")].filter(t => t.getElementsByTagName("w:tblStyle")[0]?.getAttribute("w:val") === "SplitpageTable");
}

function wordText(p) {
  let out = "";
  for (const r of p.getElementsByTagName("w:r")) {
    const style = r.getElementsByTagName("w:rStyle")[0]?.getAttribute("w:val");
    if (style === "SplitpageMarker" || style === "SplitpageSceneNo") continue;
    let piece = "";
    for (const c of r.childNodes) {
      if (c.nodeName === "w:t") piece += c.textContent;
      else if (c.nodeName === "w:br") piece += "\n";
      else if (c.nodeName === "w:tab") piece += "\t";
    }
    out += style === "SplitpageBroll" ? piece.replace(/\u2009/g, "") : piece;
  }
  return out;
}

const cellsOf = (tr) => [...tr.childNodes].filter(n => n.nodeName === "w:tc");
const parasOf = (tc) => [...tc.childNodes].filter(n => n.nodeName === "w:p");
const wordCell = (tc, videos) => parasOf(tc).filter(p => !p.getElementsByTagName("w:drawing").length).map(wordText).filter(t => !videos || !t.startsWith("\u25b6 ")).join("\n");

async function check(spec, focus) {
  const f = new Faults();
  let state;
  try { state = documentOf(spec); } catch (e) { f.add("generator:throw", String(e && e.stack)); return f.list; }
  const before = JSON.stringify(state);
  const doc = exportDocumentOf(state);
  const assets = exportAssetsNow(doc);
  const services = exportServices();
  const rows = visibleRows(state);
  const archivedTokens = new Set(tokensIn(JSON.stringify((state.archivedBeats || []).map(r => [r.visualText, r.audioText]))));
  const liveText = rows.map(r => plainOf(r.visualText) + "\n" + plainOf(r.audioText)).join("\n");
  const liveTokens = new Set(tokensIn(liveText));
  const listed = new Set(tokensIn(JSON.stringify([(state.brollShots || []).map(x => [x.name, x.notes]), (state.productionTags || []).map(x => [x.name, x.notes, x.path])])));
  const gone = [...archivedTokens].filter(t => !liveTokens.has(t) && !listed.has(t));
  const notGone = (label, text) => { const hit = gone.find(t => text.includes(t)); if (hit) f.add(label + ":archived-leaked", hit); };
  const liveComments = doc.comments.filter(c => rows.some(r => r.id === c.rowId));
  const commentTokens = liveComments.flatMap(c => [c.body, ...(c.replies || []).map(x => x.body)]).flatMap(b => tokensIn(services.htmlToPlainText(b)));
  const once = (label, text, tokens) => {
    for (const t of tokens) {
      const n = text.split(t).length - 1;
      if (n !== 1) { f.add(label + ":comment-" + (n ? "doubled" : "lost"), t + " x" + n); return; }
    }
  };
  const inOrder = (label, text, tokens) => {
    let at = 0;
    for (const t of tokens) {
      const i = text.indexOf(t, at);
      if (i < 0) { f.add(label + ":title-or-heading-lost", t); return; }
      at = i + t.length;
    }
  };
  const headingTokens = [...tokensIn(state.title), ...doc.numbering.scenes.flatMap(s => tokensIn(s.name))];
  const tagNames = doc.production.filter(e => !e.orphaned).map(e => e.name);
  const run = async (label, fn) => {
    if (ONLY && !ONLY.test(label)) return;
    if (focus && label !== focus) return;
    const began = performance.now();
    try {
      await fn();
    } catch (e) {
      f.add(label + ":throw", String(e && e.stack).slice(0, 800));
    }
    if (process.env.RT_TIME) appendFileSync(process.env.RT_TIME, spec.seed + " " + label + " " + Math.round(performance.now() - began) + " " + liveText.length + "\n");
    if (JSON.stringify(state) !== before) f.add(label + ":source-changed", "");
  };

  await run("splitpage", async () => {
    const first = buildSplitpageCopy(doc, undefined, assets);
    JSON.parse(first);
    const opened = await openState(f, "splitpage", "a.splitpage", first);
    if (!opened) return;
    sameState(f, "splitpage", state, opened);
    const again = buildSplitpageCopy(exportDocumentOf(opened), undefined, exportAssetsNow(exportDocumentOf(opened)));
    f.text("splitpage:second-differs", canon(JSON.parse(first)), canon(JSON.parse(again)));
  });

  await run("splitshare", async () => {
    const page = standaloneHtmlFor(doc, { title: doc.title, description: "d" }, assets);
    const opened = await openState(f, "splitshare", "a.html", page);
    if (!opened) return;
    sameState(f, "splitshare", state, opened);
  });

  await run("mdproject", async () => {
    const first = buildMarkdownProject(doc);
    const opened = await openState(f, "mdproject", "a.md", first);
    if (!opened) return;
    sameState(f, "mdproject", state, opened);
    const again = buildMarkdownProject(exportDocumentOf(opened));
    const strip = (s) => s.replace(/"(docId|updatedAt|lastEditedAt|lastEditedBy|updatedBy)": ?("[^"]*"|null),?\n?/g, "").replace(/"rev": ?\d+,?\n?/g, "");
    f.text("mdproject:second-differs", strip(first), strip(again));
  });

  await run("md", async () => {
    const md = toMarkdownDoc(doc, { assets });
    const page = html(reader.render(md));
    const beats = [];
    let tail = "";
    let current = null;
    for (const el of page.body.children) {
      const t = el.textContent.trim();
      if (el.tagName === "H2" && /^(Production breakdown|B-roll shot list|Comments)$/.test(t)) current = "tail";
      if (current === "tail") { tail += blockText(el) + "\n"; continue; }
      if (el.tagName === "H3" && /^Beat [A-Z.]*\d+ \u00b7 /.test(t)) { current = []; beats.push(current); continue; }
      if (el.tagName === "H2" && / \u00b7 (\d+:)?\d+:\d\d$/.test(t)) continue;
      if (current) current.push(el);
    }
    if (beats.length !== rows.length) f.add("md:view-beat-count", "want " + rows.length + " got " + beats.length);
    else rows.forEach((row, i) => {
      let els = beats[i].slice();
      if (els.length && els[els.length - 1].tagName === "HR") els.pop();
      if (els[0] && /^(To do|Ready|Filmed) \u00b7 Read /.test(els[0].textContent)) els.shift();
      els = els.filter(el => !(el.tagName === "P" && (el.querySelector("img") || (videoText(row).length && el.textContent.startsWith("\u25b6"))) && !el.textContent.startsWith("Visual \u2014")));
      let got = els.map(blockText).join("\n").replace(/^Visual \u2014 ?/, "").replace(/^_?\(blank beat\)_?$/m, "");
      got = got.replace(/\u25b6 [^\n]*\n?/g, m => videoText(row).length ? "" : m);
      f.text("md:view-words", norm(plainOf(row.visualText) + "\n" + plainOf(row.audioText, { doubled: true })), norm(got));
      for (const side of ["visualText", "audioText"]) {
        for (const r of runsIn(row[side])) {
          if (r.atom) continue;
          for (const t of tokensIn(r.text)) {
            const holders = els.filter(el => el.textContent.includes(t));
            if (!holders.length) continue;
            let node = [holders[0], ...holders[0].querySelectorAll("*")].filter(n => n.textContent.includes(t));
            node = node.reverse().sort((a, b) => a.textContent.length - b.textContent.length)[0];
            const have = new Set();
            for (let n = node; n && n !== page.body; n = n.parentElement) have.add(n.tagName);
            for (const [k, tag] of Object.entries(RENDERED)) {
              const wants = !!r.marks[k] || (k === "i" && !!r.marks.cue);
              if (wants !== have.has(tag)) f.add("md:view-format", "want " + k + "=" + wants + " for " + t + " in " + short(plainOf(row[side])));
            }
          }
        }
      }
    });
    notGone("md", md);
    once("md", tail, commentTokens);
    inOrder("md", page.body.textContent, headingTokens);
    const detected = detectTwoColumnFormat(md);
    if (rows.length && detected !== "stacked") f.add("md:detect", "detected " + detected);
    if (!rows.length) return;
    const imported = openText(md);
    const back = importedState(doc.title, imported.rows);
    const kept = rows.filter(r => !isBlankRow(r) || hasMedia(r) || true);
    compareRows(f, "md:reimport", kept, back.rows, ["b", "i", "u", "s", "hl", "href", "dir", "cue"]);
    const againDoc = exportDocumentOf(back);
    const md2 = toMarkdownDoc(againDoc, { assets: exportAssetsNow(againDoc) });
    const third = importedState(doc.title, openText(md2).rows);
    compareRows(f, "md:second-reimport", back.rows, third.rows, ["b", "i", "u", "s", "hl", "href", "dir", "cue"]);
  });

  await run("mdtable", async () => {
    const md = toMarkdownTableDoc(doc, { export: true, assets });
    const page = html(reader.render(md));
    const trs = [...page.querySelectorAll("table")].filter(t => /^#\s*Start/.test(t.textContent.trim()))
      .flatMap(t => [...t.querySelectorAll("tbody tr")]);
    if (rows.length && trs.length !== rows.length) f.add("mdtable:view-beat-count", "want " + rows.length + " got " + trs.length);
    else rows.forEach((row, i) => {
      for (const [at, side] of [[3, "visualText"], [4, "audioText"]]) {
        let got = blockText(trs[i].children[at]);
        if (videoText(row).length) got = got.replace(/\u25b6 [^\n]*\n?/g, "");
        f.text("mdtable:view-words", norm(plainOf(row[side], { doubled: true })), norm(got));
      }
    });
    notGone("mdtable", md);
    once("mdtable", [...page.body.children].map(e => e.textContent).join("\n"), commentTokens);
    if (!rows.length) return;
    const imported = openText(md);
    const back = importedState(doc.title, imported.rows);
    compareRows(f, "mdtable:reimport", rows.filter(r => !isBlankRow(r) || hasMedia(r) || true), back.rows, ["b", "i", "u", "s", "hl", "href", "dir", "cue"]);
    const againDoc = exportDocumentOf(back);
    const third = importedState(doc.title, openText(toMarkdownTableDoc(againDoc, { export: true, assets: exportAssetsNow(againDoc) })).rows);
    compareRows(f, "mdtable:second-reimport", back.rows, third.rows, ["b", "i", "u", "s", "hl", "href", "dir", "cue"]);
  });

  await run("docx", async () => {
    const bytes = buildDocx(doc, assets);
    const parts = await openZip(bytes);
    const xml = parts["word/document.xml"];
    const beatRows = [];
    const headings = [];
    if (docxBeatTables(xml)[0]) {
      for (const tr of [...docxBeatTables(xml)[0].getElementsByTagName("w:tr")].slice(1)) {
        const cells = cellsOf(tr);
        if (cells.length === 4) beatRows.push(cells); else headings.push(cells.map(c => wordCell(c)).join(""));
      }
    }
    if (beatRows.length !== rows.length) f.add("docx:view-beat-count", "want " + rows.length + " got " + beatRows.length);
    else rows.forEach((row, i) => {
      f.text("docx:view-visual", exact(plainOf(row.visualText)), exact(wordCell(beatRows[i][1], videoText(row).length)));
      f.text("docx:view-audio", exact(plainOf(row.audioText)), exact(wordCell(beatRows[i][2])));
    });
    const all = [...xml.getElementsByTagName("w:p")].map(wordText).join("\n");
    notGone("docx", all);
    once("docx", all, commentTokens);
    inOrder("docx", all, headingTokens.slice(0, 1));
    const read = await docxToRows({ arrayBuffer: async () => bytes.slice().buffer });
    const jpeg = true;
    const kept = rows.filter(r => !isBlankRow(r) || (jpeg && !!r.imageRef) || videoText(r).length);
    const got = read.rows;
    const back = got.length ? importedState(read.title, got) : { rows: [] };
    compareRows(f, "docx:reimport", kept, back.rows, ["b", "i", "u", "s", "hl", "href", "dir", "cue"]);
    if (read.title !== null && exact(read.title) !== exact(doc.title || "Untitled Script")) f.text("docx:title", exact(doc.title), exact(read.title));
    if (jpeg && back.rows.length === kept.length) kept.forEach((r, i) => {
      const count = (x) => (x.imageRef ? 1 : 0) + (x.moreImages || []).filter(m => m.imageRef).length;
      if (count(r) !== count(back.rows[i])) f.add("docx:reimport:pictures", "want " + count(r) + " got " + count(back.rows[i]));
    });
    if (!back.rows.length) return;
    const againDoc = exportDocumentOf(back);
    const read2 = await docxToRows({ arrayBuffer: async () => buildDocx(againDoc, exportAssetsNow(againDoc)).slice().buffer });
    compareRows(f, "docx:second-reimport", back.rows, importedState(read2.title, read2.rows).rows, ["b", "i", "u", "s", "hl", "href", "dir", "cue"]);
  });

  const spoken = rows.map(r => plainOf(r.audioText, { noCues: true })).filter(t => exact(t));
  await run("narration-docx", async () => {
    const parts = await openZip(buildNarrationDocx(doc, { directions: true }));
    const paras = [...parts["word/document.xml"].getElementsByTagName("w:p")]
      .filter(p => p.getElementsByTagName("w:pStyle")[0]?.getAttribute("w:val") === "SplitpageNarration").map(wordText);
    f.text("narration-docx:words", norm(spoken.join("\n")), norm(paras.join("\n")));
  });
  await run("narration-txt", async () => {
    const got = buildNarrationText(doc, { directions: true }).split("\n").slice(1).join("\n");
    f.text("narration-txt:words", norm(spoken.join("\n")), norm(got));
  });

  const linesFor = (row, side) => side === "visualText"
    ? [plainOf(row.visualText), ...videoText(row).map(l => "\u25b6 ")].join("\n") : plainOf(row.audioText);
  const sheetWords = (label, table, unguard) => {
    const head = table.findIndex(r => r.includes("Visual") && r.includes("Audio"));
    if (head < 0) { f.add(label + ":no-header", short(table[0])); return; }
    const v = table[head].indexOf("Visual"), a = table[head].indexOf("Audio");
    rows.forEach((row, i) => {
      const cells = table[head + 1 + i] || [];
      const doubled = label === "csv";
      let visual = unguard(cells[v] || ""), audio = unguard(cells[a] || "");
      if (videoText(row).length) visual = visual.replace(/\n?\u25b6 [^\n]*/g, "");
      f.text(label + ":visual", exact(plainOf(row.visualText)), exact(visual));
      f.text(label + ":audio", exact(plainOf(row.audioText, { doubled })), exact(audio));
    });
    const rest = table.slice(head + 1 + rows.length).map(r => r.join("\u0001")).join("\n");
    once(label, rest, commentTokens);
    notGone(label, table.map(r => r.join(" ")).join("\n"));
  };
  const noFormula = (label, table) => {
    const bad = table.flat().find(c => /^[=+\-@\t\r]/.test(c));
    if (bad !== undefined) f.add(label + ":formula", short(bad));
  };

  await run("csv", async () => {
    const text = buildCsv(doc, services);
    const table = strictCsv(text);
    noFormula("csv", table);
    sheetWords("csv", table, c => c.replace(/^'(?='*[=+@-])/, ""));
    const got = csvToRows(text);
    const kept = rows;
    const back = got.length ? importedState(doc.title, got) : { rows: [] };
    const want = kept.map(r => ({ ...r, visualText: videoText(r).length ? null : r.visualText }));
    if (want.every(r => r.visualText !== null)) compareRows(f, "csv:reimport", want, back.rows, ["dir", "cue"]);
    if (!back.rows.length) return;
    const againDoc = exportDocumentOf(back);
    const second = csvToRows(buildCsv(againDoc, services));
    compareRows(f, "csv:second-reimport", back.rows, second.length ? importedState(doc.title, second).rows : [], ["dir", "cue"]);
  });

  await run("xlsx", async () => {
    const sheets = xlsxSheet(await openZip(buildScriptXlsx(doc, services)));
    const all = sheets.flat();
    const head = sheets[0].findIndex(r => r.includes("Visual") && r.includes("Audio"));
    const v = sheets[0][head].indexOf("Visual"), a = sheets[0][head].indexOf("Audio");
    rows.forEach((row, i) => {
      const cells = sheets[0][head + 1 + i] || [];
      let visual = cells[v] || "";
      if (videoText(row).length) visual = visual.replace(/\n?\u25b6 [^\n]*/g, "");
      f.text("xlsx:visual", exact(plainOf(row.visualText)), exact(visual));
      f.text("xlsx:audio", exact(plainOf(row.audioText)), exact(cells[a] || ""));
    });
    once("xlsx", all.slice(1).map(r => r.join("\u0001")).join("\n"), commentTokens);
    notGone("xlsx", all.map(r => r.join(" ")).join("\n"));
  });

  const listWords = (label, table, nameCol, noteCol, items) => {
    for (const item of items) {
      const found = table.filter(r => (r[nameCol] || "").includes(item.token));
      if (found.length !== 1) { f.add(label + ":item-" + (found.length ? "doubled" : "lost"), item.token + " x" + found.length + " " + short(table)); return; }
      for (const t of tokensIn(item.note)) if (!(found[0][noteCol] || "").includes(t)) { f.add(label + ":note-lost", t); return; }
    }
  };
  const tagItems = doc.production.filter(e => !e.orphaned).map(e => ({ token: e.name, note: e.notes }));
  const shotItems = doc.broll.map(s => ({ token: tokensIn(s.name)[0], note: s.notes })).filter(s => s.token);
  const unguard = (table) => table.map(r => r.map(c => c.replace(/^'(?='*[=+@-])/, "")));

  await run("breakdown-csv", async () => {
    const table = strictCsv(buildBreakdownCsv(doc, services));
    noFormula("breakdown-csv", table);
    listWords("breakdown-csv", unguard(table).slice(1), 1, 7, tagItems);
  });
  await run("broll-csv", async () => {
    const table = strictCsv(buildBrollCsv(doc, services));
    noFormula("broll-csv", table);
    listWords("broll-csv", unguard(table).slice(1), 1, 8, shotItems);
  });
  await run("breakdown-xlsx", async () => {
    const sheets = xlsxSheet(await openZip(buildBreakdownXlsx(doc, services)));
    const all = sheets.flat().flat().join("\u0001");
    for (const item of tagItems) if (!all.includes(item.token)) f.add("breakdown-xlsx:item-lost", item.token);
  });
  await run("broll-xlsx", async () => {
    const sheets = xlsxSheet(await openZip(buildBrollXlsx(doc, services)));
    const all = sheets.flat().flat().join("\u0001");
    for (const item of shotItems) if (!all.includes(item.token)) f.add("broll-xlsx:item-lost", item.token);
  });

  await run("txt", async () => {
    const text = htmlToPlainScript(doc, services);
    const body = text.split("\nPRODUCTION BREAKDOWN\n")[0].split("\nCOMMENTS\n")[0];
    const want = rows.flatMap(r => [...tokensIn(plainOf(r.visualText)), ...tokensIn(videoText(r).map(l => l.name || "").join(" ")), ...tokensIn(plainOf(r.audioText))]);
    f.tokens("txt:words", [...tokensIn(state.title), ...want], tokensIn(body));
    once("txt", text, commentTokens);
    notGone("txt", text);
    if (rows.length && openText(text).rows.length !== rows.length) f.add("txt:reimport:beat-count", "want " + rows.length + " got " + openText(text).rows.length);
  });

  await run("pdf", async () => {
    const page = html(buildScriptWithListsPrintPage({ doc, assets, services }));
    const trs = [...page.querySelectorAll("table.script-table > tbody > tr")];
    if (trs.length !== rows.length) f.add("pdf:beat-count", "want " + rows.length + " got " + trs.length);
    else rows.forEach((row, i) => {
      for (const [at, side] of [[1, "visualText"], [2, "audioText"]]) {
        const box = trs[i].children[at].querySelector(":scope > .print-text").cloneNode(true);
        box.querySelectorAll("sup").forEach(s => s.remove());
        f.text("pdf:" + side, plainOf(row[side], { brollChip: true }).replace(/\u00a0/g, " "), box.textContent.replace(/\u00a0/g, " "));
      }
    });
    const comments = page.querySelector("#comments");
    once("pdf", comments ? comments.textContent : "", commentTokens);
    notGone("pdf", page.body.textContent);
    inOrder("pdf", page.querySelector("#script").textContent, headingTokens);
  });
  await run("breakdown-pdf", async () => {
    const page = html(buildBreakdownPrintPage({ doc, services }));
    const text = [...page.querySelectorAll("table.breakdown-table tr:not(.list-group) > td:first-child")].map(td => td.firstChild?.textContent || "");
    for (const name of tagNames) if (text.filter(t => t === name).length !== 1) f.add("breakdown-pdf:item", name);
  });
  await run("packing-pdf", async () => {
    for (const cat of ["gear", "prop"]) {
      const page = html(buildPackingListPrintPage({ doc, services }, cat));
      const text = [...page.querySelectorAll("table.packing-table td > strong")].map(e => e.textContent);
      for (const e of doc.production.filter(e => e.catId === cat)) if (text.filter(t => t === e.name).length !== 1) f.add("packing-pdf:item", e.name);
    }
  });
  await run("broll-pdf", async () => {
    const page = html(buildShotListPrintPage({ doc, services }, { filter: "all", group: "scene" }));
    const text = page.body.textContent;
    for (const item of shotItems) {
      if (text.split(item.token).length - 1 !== 1) f.add("broll-pdf:item", item.token);
      for (const t of tokensIn(item.note)) if (!text.includes(t)) f.add("broll-pdf:note-lost", t);
    }
  });
  return f.list;
}

function* reductions(spec) {
  const copy = () => structuredClone(spec);
  for (let i = spec.comments.length - 1; i >= 0; i--) { const s = copy(); s.comments.splice(i, 1); yield s; }
  for (let i = spec.beats.length - 1; i >= 0; i--) {
    const s = copy();
    s.beats.splice(i, 1);
    s.comments = s.comments.filter(c => c.beat !== i).map(c => ({ ...c, beat: c.beat > i ? c.beat - 1 : c.beat }));
    yield s;
  }
  for (let i = 0; i < spec.beats.length; i++) {
    for (const key of ["heading", "pics", "links", "shot", "archived", "length"]) {
      if (spec.beats[i][key]) { const s = copy(); delete s.beats[i][key]; yield s; }
    }
    for (const field of ["visual", "audio"]) {
      const lines = spec.beats[i][field];
      if (lines.length) { const s = copy(); s.beats[i][field] = []; yield s; }
      for (let l = 0; l < lines.length; l++) {
        if (lines.length > 1) { const s = copy(); s.beats[i][field].splice(l, 1); yield s; }
        if (lines[l].kind !== "plain") { const s = copy(); s.beats[i][field][l].kind = "plain"; yield s; }
        for (let k = 0; k < lines[l].segs.length; k++) {
          const seg = lines[l].segs[k];
          if (lines[l].kind !== "cue" || lines[l].segs.length > 1) { const s = copy(); s.beats[i][field][l].segs.splice(k, 1); yield s; }
          if (seg.href || seg.tag || seg.cmt) for (const key of ["href", "tag", "cmt"]) if (seg[key]) { const c = copy(); delete c.beats[i][field][l].segs[k][key]; yield c; }
          for (const m of Object.keys(seg.marks)) { const c = copy(); delete c.beats[i][field][l].segs[k].marks[m]; yield c; }
          const word = tokensIn(seg.t)[0];
          if (word && word !== seg.t) {
            const at = seg.t.indexOf(word);
            for (const t of [word, seg.t.slice(0, at) + word, seg.t.slice(at)]) if (t !== seg.t) { const c = copy(); c.beats[i][field][l].segs[k].t = t; yield c; }
          }
        }
      }
    }
  }
  if (tokensIn(spec.title).join("") !== spec.title) { const s = copy(); s.title = tokensIn(spec.title)[0]; yield s; }
}

async function shrink(spec, name) {
  let budget = 700;
  for (;;) {
    let smaller = null;
    for (const next of reductions(spec)) {
      if (--budget < 0) return spec;
      if ((await check(next, name.split(":")[0])).some(x => x.check === name)) { smaller = next; break; }
    }
    if (!smaller) return spec;
    spec = smaller;
  }
}

const page = new window.DOMParser().parseFromString(readFileSync(new URL("../page.html", import.meta.url), "utf8")
  .replace("{{VERSION}}", "0").replace("{{SEED_CHECK}}", "0").replace("{{SEED_STATE}}", () => readFileSync(new URL("../seed-state.json", import.meta.url), "utf8")), "text/html");
document.head.innerHTML = page.head.innerHTML;
document.body.innerHTML = page.body.innerHTML;
capturePageShell();

test("random scripts survive every export and import", async () => {
  const seen = new Map();
  if (OUT) writeFileSync(OUT, "");
  let done = 0;
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const spec = makeSpec(seed);
    for (const fault of await check(spec)) {
      const have = seen.get(fault.check) || { count: 0, seeds: [] };
      have.count++;
      if (have.seeds.length < 8) have.seeds.push(seed);
      seen.set(fault.check, have);
      if (have.count <= SHRINK) {
        const small = await shrink(spec, fault.check);
        const state = documentOf(small);
        const detail = (await check(small, fault.check.split(":")[0])).find(x => x.check === fault.check)?.detail ?? fault.detail;
        const shown = { seed, check: fault.check, detail, title: state.title,
          rows: state.rows.map(r => [r.visualText, r.audioText, r.imageRef ? "pic" : undefined, r.moreImages ? "more" : undefined].filter(x => x !== undefined)),
          sections: state.sections, archived: (state.archivedBeats || []).map(r => [r.visualText, r.audioText]), shots: state.brollShots.map(s => [s.name, s.notes]), tags: state.productionTags.map(t => [t.cat, t.name, t.notes]), comments: state.comments.map(c => [c.body, ...(c.replies || []).map(x => x.body)]) };
        if (OUT) appendFileSync(OUT, JSON.stringify(shown) + "\n");
        else console.log(JSON.stringify(shown));
      }
    }
    done++;
    await new Promise(resolve => setImmediate(resolve));
    if (OUT && (done % 100 === 0 || done === COUNT)) writeFileSync(OUT + ".counts", JSON.stringify({ done, from: FROM, faults: Object.fromEntries(seen) }));
  }
  assert.equal(seen.size, 0, [...seen].map(([name, v]) => name + " x" + v.count + " seeds " + v.seeds.join(",")).join("\n"));
});
