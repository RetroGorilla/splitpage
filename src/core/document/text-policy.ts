import { normalizeImageRef } from "../../../shared/blob-policy.ts";
import type { IdSource, ImageRef } from "./ports.ts";

export function safeImageSrc(src: unknown): string | null {
  if (typeof src !== "string") return null;
  return /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]*$/.test(src) ? src : null;
}

export function safeHref(href: unknown): string | null {
  if (typeof href !== "string") return null;
  const trimmed = href.trim();
  const probe = trimmed.replace(/[\u0000-\x20]/g, "").toLowerCase();
  if (probe.indexOf("javascript:") === 0 || probe.indexOf("vbscript:") === 0) return null;
  if (probe.indexOf("data:") === 0) return null;
  if (/^https?:\/\//i.test(trimmed) || trimmed.indexOf("mailto:") === 0) return trimmed;
  return null;
}

export function textOf(v: unknown): string {
  if (typeof v === "string") return v;
  return typeof v === "number" ? String(v) : "";
}

export function plainText(v: unknown): string {
  return textOf(v).replace(/<[^>]*>/g, "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

const SURROGATE_RE = /[\uD800-\uDFFF]/;
const LONE_SURROGATE_RE = /\p{Cs}/u;
const LONE_SURROGATES_RE = /\p{Cs}/gu;

export function hasLoneSurrogate(s: string): boolean {
  return SURROGATE_RE.test(s) && LONE_SURROGATE_RE.test(s);
}

export function withoutLoneSurrogates(s: string): string {
  return hasLoneSurrogate(s) ? s.replace(LONE_SURROGATES_RE, "") : s;
}

export function codePointPrefix(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = 0;
  for (let n = 0; n < max && end < s.length; n++) {
    end += (s.codePointAt(end) as number) > 0xffff ? 2 : 1;
  }
  return s.slice(0, end);
}

export function unitSafePrefix(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = max;
  const last = s.charCodeAt(end - 1), next = s.charCodeAt(end);
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
  return s.slice(0, end);
}

export function cappedLongText(s: string, max: number): string {
  return codePointPrefix(withoutLoneSurrogates(s), max);
}

export function cappedName(s: string, max: number): string {
  return codePointPrefix(withoutLoneSurrogates(s).trim(), max).trimEnd();
}

export function cappedText(v: unknown, max: number): string {
  return cappedName(plainText(v), max);
}

export function unitCutName(s: string, max: number): string {
  return s.trim().slice(0, max).trimEnd();
}

export function brokenCutOf(stored: string, name: string, max: number): boolean {
  const s = stored.trim();
  if (s.length < max - 3 || !hasLoneSurrogate(s)) return false;
  const kept = withoutLoneSurrogates(s).trimStart();
  return name.length > kept.trimEnd().length && name.startsWith(kept);
}

const LONE_ONE_RE = /^\p{Cs}$/u;
const SPACE_RE = /^\s$/;

function keptAsStored(text: string, healed: string, max: number): string {
  if (!healed) return codePointPrefix(text, max).trimEnd();
  let seen = 0, end = 0;
  for (const ch of text) {
    end += ch.length;
    if (LONE_ONE_RE.test(ch) || (!seen && SPACE_RE.test(ch))) continue;
    seen += ch.length;
    if (seen >= healed.length) break;
  }
  let keep = end;
  for (const ch of text.slice(end)) {
    if (LONE_ONE_RE.test(ch)) { end += 1; keep = end; continue; }
    if (!SPACE_RE.test(ch)) break;
    end += ch.length;
  }
  return text.slice(0, keep);
}

type NameKey = (name: string, at: number) => string;

export function settledNames(texts: readonly string[], max: number, keyOf: NameKey, wanted?: readonly (string | undefined)[]): string[] {
  const out: string[] = [], stored: string[] = [];
  const taken: Record<string, string> = Object.create(null), asked: Record<string, string> = Object.create(null);
  const open: number[] = [], heal: number[] = [];
  function hold(map: Record<string, string>, at: number): void {
    if (!out[at]) return;
    map[keyOf(out[at] as string, at)] = stored[at] as string;
  }
  function free(map: Record<string, string>, key: string, at: number): boolean {
    const was = map[key];
    return was === undefined || was === stored[at];
  }
  texts.forEach(function (text, at) {
    out.push(cappedName(text, max));
    stored.push(hasLoneSurrogate(text) ? keyOf(text.trim(), at) : "\u0000" + at);
    if (wanted && wanted[at]) open.push(at);
    else if (hasLoneSurrogate(text)) heal.push(at);
    else hold(taken, at);
  });
  function settle(at: number, want: string, blocked: Record<string, string>): void {
    const text = texts[at] as string, healed = out[at] as string;
    if (want && free(taken, keyOf(want, at), at) && free(blocked, keyOf(want, at), at)) { out[at] = want; return; }
    out[at] = hasLoneSurrogate(text) ? keptAsStored(text.trim(), healed, max) : healed;
    hold(taken, at);
  }
  const none: Record<string, string> = Object.create(null);
  open.forEach(function (at) {
    settle(at, (wanted as readonly (string | undefined)[])[at] as string, none);
    hold(asked, at);
  });
  heal.forEach(function (at) {
    settle(at, out[at] as string, asked);
    hold(taken, at);
  });
  return out;
}

export function plainName(v: unknown): string {
  return cappedText(v, 80) || "Anonymous";
}

export function escapeHtml(s: unknown): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}


export type MarkdownLinkSpan = { open: number; close: number; end: number };

function markdownLinkSpans(text: string, known: readonly MarkdownLinkSpan[]): MarkdownLinkSpan[] {
  const spans: MarkdownLinkSpan[] = [];
  function scan(from: number, to: number): void {
    const gap = text.slice(from, to);
    if (!gap.includes("](")) return;
    let start = 0;
    function escapedClosers(end: number): void {
      for (const match of gap.slice(start, end).matchAll(/\[[^[\]]+\\\](\([^\s)]+\))/g)) {
        const open = from + start + match.index, end = open + match[0].length;
        spans.push({ open, close: end - (match[1] as string).length - 1, end });
      }
    }
    for (const match of gap.matchAll(/\[(?:\\[\\[\]]|[^\\[\]]|\\(?![\\[\]]))+\](\([^\s)]+\))/g)) {
      escapedClosers(match.index);
      const open = from + match.index, end = open + match[0].length;
      spans.push({ open, close: end - (match[1] as string).length - 1, end });
      start = end - from;
    }
    escapedClosers(gap.length);
  }
  let from = 0;
  for (const link of known) {
    scan(from, link.open);
    spans.push(link);
    from = link.end;
  }
  scan(from, text.length);
  return spans;
}

function markdownDestinations(text: string, links: readonly MarkdownLinkSpan[]): boolean[] {
  const destinations: boolean[] = Array(text.length).fill(false);
  for (const { close, end } of links) destinations.fill(true, close + 1, end);
  return destinations;
}

function markdownDelimiters(
  text: string, links: readonly MarkdownLinkSpan[], destinations: readonly boolean[], writing: boolean
): boolean[] {
  const live: boolean[] = Array(text.length).fill(false);
  for (const { open, close } of links) {
    for (let i = open; i <= close; i++) live[i] = /[[\]]/.test(text.charAt(i));
  }
  if (!/[*~]/.test(text)) return live;
  const bare: string[] = [], visible: string[] = [], escaped: string[] = [];
  const at: number[] = [];
  let slashes = 0;
  for (let i = 0; i < text.length; i++) {
    if (destinations[i]) continue;
    const ch = text.charAt(i);
    if (ch === "\\") {
      slashes++;
      continue;
    }
    const delimiter = ch === "*" || ch === "~";
    if (!delimiter && slashes) {
      bare.push("\\");
      visible.push("\\");
      escaped.push("\\");
      at.push(i - 1);
    }
    bare.push(ch);
    visible.push(delimiter && slashes % 2 ? " " : ch);
    escaped.push(delimiter && !(slashes % 2) ? " " : ch);
    at.push(i);
    slashes = 0;
  }
  const literal = bare.join(""), markup = visible.join(""), masked = escaped.join("");
  for (const [delimiter, pairs, potential] of [
    ["*", /\*{3}[^*\n]+\*{3}|\*\*[^*]+\*\*|\*[^*\n]+\*/g, /\*+[^*\n]+\*+|\*{2,}[^*]+\*{2,}|\*{2,}/g],
    ["~", /~~[^~]+~~/g, /~~[\s\S]*~~/g]
  ] as const) {
    function mark(from: number, to: number): void {
      for (let i = from; i < to; i++) if (literal.charAt(i) === delimiter) live[at[i] as number] = true;
    }
    function markPotential(text: string, from: number, to: number): void {
      for (const match of text.slice(from, to).matchAll(potential)) {
        mark(from + match.index, from + match.index + match[0].length);
      }
    }
    if (writing) {
      markPotential(literal, 0, literal.length);
      continue;
    }
    let from = 0;
    for (const match of markup.matchAll(pairs)) {
      markPotential(masked, from, match.index);
      from = match.index + match[0].length;
      mark(match.index, from);
    }
    markPotential(masked, from, literal.length);
  }
  return live;
}

export function liveMarkdownChars(text: string, known: readonly MarkdownLinkSpan[]): boolean[] {
  const links = markdownLinkSpans(text, known);
  return markdownDelimiters(text, links, markdownDestinations(text, links), true);
}

function unescapeMarkdown(text: string): string {
  const links = markdownLinkSpans(text, []);
  const destinations = markdownDestinations(text, links);
  const live = markdownDelimiters(text, links, destinations, false);
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (destinations[i]) {
      const from = i;
      while (destinations[i + 1]) i++;
      out += text.slice(from, i + 1).replace(/[*~[\]]|&lt;|&gt;/g, function (ch) {
        return ch === "&lt;" ? "&#60;" : ch === "&gt;" ? "&#62;" : "&#" + ch.charCodeAt(0) + ";";
      });
      continue;
    }
    let j = i;
    while (text.charAt(j) === "\\") j++;
    if (j === i) { out += text.charAt(i); continue; }
    if (!live[j]) { out += text.slice(i, j); i = j - 1; continue; }
    out += text.slice(i, i + ((j - i) >> 1));
    if ((j - i) % 2) { out += "&#" + text.charCodeAt(j) + ";"; i = j; } else i = j - 1;
  }
  return out;
}

export function legacyMdToHtml(text: unknown, directions = false): string {
  if (typeof text !== "string") return "";
  let out = unescapeMarkdown(escapeHtml(text));
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  out = out.replace(/~~([^~]+)~~/g, "<s>$1</s>");
  out = out.replace(/&lt;u&gt;([\s\S]*?)&lt;\/u&gt;/gi, "<u>$1</u>");
  out = out.replace(/&lt;mark&gt;([\s\S]*?)&lt;\/mark&gt;/gi, "<mark>$1</mark>");
  ["strong", "em", "s"].forEach(function (tag) {
    out = out.replace(new RegExp("&lt;" + tag + "&gt;([\\s\\S]*?)&lt;\\/" + tag + "&gt;", "gi"), "<" + tag + ">$1</" + tag + ">");
  });
  out = out.replace(/&lt;br\s*\/?&gt;/gi, "<br>");
  out = out.replace(/\[([^[\]]+)\]\(([^)\s]+)\)/g, function (m: string, label: string, url: string) {
    const safe = safeHref(url);
    return safe ? '<a href="' + safe + '" target="_blank" rel="noopener">' + label + '</a>' : m;
  });
  if (directions) {
    out = out.replace(/&lt;span class=&quot;stage-dir&quot;&gt;([\s\S]+?)&lt;\/span&gt;/g, '<span class="stage-dir">$1</span>');
  }
  out = out.replace(/\n/g, "<br>");
  return out;
}

export function cleanId(id: unknown): string {
  return textOf(id).replace(/[^A-Za-z0-9_-]/g, "");
}

export function safeId(id: unknown, prefix: string, ids: Pick<IdSource, "id">): string {
  return cleanId(id) || ids.id(prefix);
}

export type StoredImageRef = Pick<ImageRef, "sha256"> & Partial<Omit<ImageRef, "sha256">>;

type StoredImageAttribute = readonly [name: string, value: string];

export function storedImageAttributes(ref: StoredImageRef): StoredImageAttribute[] {
  const attrs: StoredImageAttribute[] = [["class", "comment-img"], ["data-blob", ref.sha256]];
  if (ref.width && ref.height && ref.mime) {
    attrs.push(["data-w", String(ref.width)], ["data-h", String(ref.height)], ["data-mime", ref.mime]);
  }
  return attrs;
}

export function storedImageMarkup(ref: StoredImageRef): string {
  let html = "<img";
  storedImageAttributes(ref).forEach(function (attr) {
    html += " " + attr[0] + '="' + escapeHtml(attr[1]) + '"';
  });
  return html + ">";
}

export function storedImageHtml(ref: unknown): string {
  const clean: ImageRef | null = normalizeImageRef(ref);
  if (!clean) return "";
  return storedImageMarkup(clean);
}

export function truncateForPreview(s: string | null | undefined, n: number): string {
  s = s || "";
  return s.length > n ? unitSafePrefix(s, n) + "…" : s;
}
