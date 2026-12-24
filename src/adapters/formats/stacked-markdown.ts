import markdownit from "markdown-it";
import type { MarkdownIt, StateInline, Token } from "markdown-it";
import { sha256Hex } from "../../core/document/ids.ts";
import { safeHref } from "../../core/document/text-policy.ts";
import { importCues } from "../../core/text/cues.ts";
import { normalizeCell } from "../../core/text/runs.ts";
import type { Marks, Run } from "../../core/text/runs.ts";
import { MD_EXPORT_TAIL_RE } from "./markdown-table.ts";

type CountedMark = "b" | "i" | "s" | "u" | "hl";

type Piece =
  | { kind: "text"; text: string }
  | { kind: "mark"; mark: CountedMark; on: boolean; literal: string }
  | { kind: "link"; href: string | null; on: boolean }
  | { kind: "dir"; on: boolean; literal: string };

const TOKEN_MARKS: Readonly<Record<string, CountedMark>> = Object.freeze({
  strong_open: "b", strong_close: "b", em_open: "i", em_close: "i", s_open: "s", s_close: "s"
});

const HTML_MARKS: Readonly<Record<string, CountedMark>> = Object.freeze({ strong: "b", em: "i", s: "s", u: "u", mark: "hl" });

const HTML_TAG_RE = /^<(\/?)(strong|em|s|u|mark)>$/i;
const BR_TAG_RE = /^<br\s*\/?>$/i;

const INDENT_ENTITY = /^&#0(32|09);/;

function writtenIndent(state: StateInline, silent: boolean): boolean {
  if (state.pos && state.src.charCodeAt(state.pos - 1) !== 0x0a) return false;
  const written = INDENT_ENTITY.exec(state.src.slice(state.pos, state.pos + 6));
  if (!written) return false;
  if (!silent) state.pending += String.fromCharCode(Number(written[1]));
  state.pos += written[0].length;
  return true;
}

function lineBreakKeepingSpaces(state: StateInline, silent: boolean): boolean {
  if (state.src.charCodeAt(state.pos) !== 0x0a) return false;
  if (!silent) state.push("softbreak", "br", 0);
  state.pos++;
  return true;
}

function backslashBreakKeepingSpaces(state: StateInline, silent: boolean): boolean {
  if (state.src.charCodeAt(state.pos) !== 0x5c || state.src.charCodeAt(state.pos + 1) !== 0x0a) return false;
  if (!silent) state.push("hardbreak", "br", 0);
  state.pos += 2;
  return true;
}

function stackedParser(): MarkdownIt {
  const md = markdownit("default", { html: true, linkify: false, typographer: false });
  md.disable(["linkify", "backticks", "image", "autolink", "entity", "text_join"]);
  // why: a cell keeps the spaces round its line breaks; CommonMark's paragraph rule would drop them.
  md.inline.ruler.at("newline", lineBreakKeepingSpaces);
  md.inline.ruler.before("escape", "backslash_break", backslashBreakKeepingSpaces);
  md.inline.ruler.before("escape", "written_indent", writtenIndent);
  md.normalizeLink = function (url: string): string { return url; };
  md.validateLink = function (url: string): boolean { return safeHref(url) !== null; };
  return md;
}

let parser: MarkdownIt | null = null;

function inlineTokens(md: string): Token[] {
  parser = parser || stackedParser();
  const block = parser.parseInline(md, {})[0];
  return block && block.children ? block.children : [];
}

function splitDirections(text: string, pieces: Piece[], state: { inDir: boolean }): void {
  let rest = text;
  for (;;) {
    const marker = state.inDir ? "))" : "((";
    const at = rest.indexOf(marker);
    if (at < 0) break;
    if (at) pieces.push({ kind: "text", text: rest.slice(0, at) });
    pieces.push({ kind: "dir", on: !state.inDir, literal: marker });
    state.inDir = !state.inDir;
    rest = rest.slice(at + 2);
  }
  if (rest) pieces.push({ kind: "text", text: rest });
}

function tokenPieces(tokens: readonly Token[], directions: boolean, brTags: boolean): Piece[] {
  const pieces: Piece[] = [];
  const state = { inDir: false };
  let marker = false;
  tokens.forEach(function (t) {
    // why: a comment's number is dropped only after parsing, so the marks on either side of it still pair.
    if (t.type === "html_inline" && /^<\/?sup>$/.test(t.content)) { marker = t.content === "<sup>"; return; }
    if (marker) return;
    const mark = TOKEN_MARKS[t.type];
    if (mark) { pieces.push({ kind: "mark", mark: mark, on: t.nesting > 0, literal: "" }); return; }
    if (t.type === "text") {
      if (directions) splitDirections(t.content, pieces, state);
      else pieces.push({ kind: "text", text: t.content });
      return;
    }
    if (t.type === "softbreak" || t.type === "hardbreak" || (brTags && t.type === "html_inline" && BR_TAG_RE.test(t.content))) {
      pieces.push({ kind: "text", text: "\n" });
      return;
    }
    if (t.type === "link_open") { pieces.push({ kind: "link", href: safeHref(t.attrGet("href")), on: true }); return; }
    if (t.type === "link_close") { pieces.push({ kind: "link", href: null, on: false }); return; }
    const tag = t.type === "html_inline" ? HTML_TAG_RE.exec(t.content) : null;
    if (tag) {
      pieces.push({ kind: "mark", mark: HTML_MARKS[(tag[2] as string).toLowerCase()] as CountedMark, on: !tag[1], literal: t.content });
      return;
    }
    if (t.content) pieces.push({ kind: "text", text: t.content });
  });
  return pieces;
}

function unpairedAsText(pieces: Piece[]): void {
  const open: Record<string, number[]> = {};
  pieces.forEach(function (p, at) {
    if (p.kind !== "dir" && !(p.kind === "mark" && p.literal)) return;
    const key = p.kind === "dir" ? "dir" : p.literal.replace(/[</>]/g, "").toLowerCase();
    const stack = open[key] || (open[key] = []);
    if (p.on) stack.push(at);
    else if (stack.length) stack.pop();
    else pieces[at] = { kind: "text", text: p.literal };
  });
  Object.keys(open).forEach(function (key) {
    (open[key] as number[]).forEach(function (at) {
      const p = pieces[at] as Piece;
      if (p.kind === "dir" || p.kind === "mark") pieces[at] = { kind: "text", text: p.literal };
    });
  });
}

export function stackedAudioCell(md: string, brTags = false): Run[] {
  return importCues(stackedMarkdownCell(md, true, brTags), true);
}

export const MD_BEAT_MEDIA_RE = /^(!\[visual [^\]]*\]\(images\/[^)]*\)|▶ .*)$/;
export const MD_VISUAL_LEAD_RE = /^\*Visual —\*\s?/;

interface SignatureKind { readonly tag: string; readonly signed: RegExp; readonly hashed: (lines: readonly string[]) => readonly string[] }

const STACKED_SIGNATURE: SignatureKind = {
  tag: "CommonMark",
  signed: /^(_.*)<!-- CommonMark sha256:([0-9a-f]{64}) -->_$/,
  hashed: (lines) => lines
};

const TABLE_PICTURE_RE = /^(\| [^|]* \| [^|]* \| [^|]* \| !\[visual for beat [^\]\\]*\]\(data:[^;,()\s]*;base64,)[A-Za-z0-9+/=]*\)/;

const TABLE_SIGNATURE: SignatureKind = {
  tag: "CommonMark table",
  signed: /^(_.*)<!-- CommonMark table sha256:([0-9a-f]{64}) -->_$/,
  // why: base64 payload characters mean the same to every reader, so hashing them only costs time on big pictures.
  hashed: (lines) => {
    const tail = lines.findIndex((l) => MD_EXPORT_TAIL_RE.test(l));
    return lines.map((l, i) => (tail >= 0 && i >= tail ? l : l.replace(TABLE_PICTURE_RE, "$1)")));
  }
};

interface StackedSignature { lines: string[]; at: number; meta: string; digest: string; hex: string }

function stackedSignature(text: string, kind: SignatureKind): StackedSignature | null {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const at = lines.findIndex((l) => kind.signed.test(l));
  const signed = kind.signed.exec(lines[at] ?? "");
  if (!signed) return null;
  const meta = signed[1] as string;
  const digest = sha256Hex(kind.hashed(lines).map((l, i) => (i === at ? meta + "<!-- " + kind.tag + " -->_" : l)).join("\n").trim());
  return { lines, at, meta, digest, hex: signed[2] as string };
}

function signMarkdown(lines: readonly string[], metaAt: number, kind: SignatureKind): string {
  const marker = (hex: string) => "<!-- " + kind.tag + " sha256:" + hex + " -->_";
  const unsigned = lines.map((l, i) => (i === metaAt ? l.replace(/_$/, "") + marker("0".repeat(64)) : l));
  // why: the writer signs and writes the very lines the verifier hashes, so a CR in a field cannot break the checksum.
  const sig = stackedSignature(unsigned.join("\n"), kind);
  if (!sig) return lines.join("\n").replace(/\r\n?/g, "\n");
  return sig.lines.map((l, i) => (i === sig.at ? sig.meta + marker(sig.digest) : l)).join("\n");
}

function signedAs(text: string, kind: SignatureKind): boolean {
  if (text.indexOf("<!-- " + kind.tag + " sha256:") < 0) return false;
  const sig = stackedSignature(text, kind);
  return !!sig && sig.digest === sig.hex;
}

export function signStackedMarkdown(lines: readonly string[], metaAt: number): string {
  return signMarkdown(lines, metaAt, STACKED_SIGNATURE);
}

export function signedAsStackedCommonMark(text: string): boolean {
  return signedAs(text, STACKED_SIGNATURE);
}

export function signTableMarkdown(lines: readonly string[], metaAt: number): string {
  return signMarkdown(lines, metaAt, TABLE_SIGNATURE);
}

export function signedAsTableCommonMark(text: string): boolean {
  return signedAs(text, TABLE_SIGNATURE);
}

export function stackedMarkdownCell(md: string, directions: boolean, brTags = false): Run[] {
  const pieces = tokenPieces(inlineTokens(md), directions, brTags);
  unpairedAsText(pieces);
  const counts: Record<CountedMark, number> = { b: 0, i: 0, s: 0, u: 0, hl: 0 };
  let href: string | null = null, dir = 0;
  const runs: Run[] = [];
  pieces.forEach(function (p) {
    if (p.kind === "mark") { counts[p.mark] = Math.max(0, counts[p.mark] + (p.on ? 1 : -1)); return; }
    if (p.kind === "link") { href = p.on ? p.href : null; return; }
    if (p.kind === "dir") { dir += p.on ? 1 : -1; return; }
    const marks: Marks = {};
    (Object.keys(counts) as CountedMark[]).forEach(function (k) { if (counts[k] > 0) marks[k] = true; });
    if (href) marks.href = href;
    if (dir > 0) marks.dir = true;
    runs.push({ text: p.text, marks: marks });
  });
  return normalizeCell(runs);
}
