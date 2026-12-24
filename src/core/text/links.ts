import { safeHref } from "../document/text-policy.ts";
import { clamp, explode, implode } from "./edits.ts";
import type { Char, TextChar } from "./edits.ts";
import { normalizeCell, projection } from "./runs.ts";
import type { CellInput, Marks, Run } from "./runs.ts";

export type AutoLink = { from: number; to: number; href: string };

const URL_RE = /(?:https?:\/\/[^\s<>"'`\uFFFC\u200B]+|www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#][^\s<>"'`\uFFFC\u200B]*)?|mailto:[^\s<>"'`@\uFFFC\u200B]+@[^\s<>"'`@\uFFFC\u200B]+\.[^\s<>"'`@\uFFFC\u200B]+)/gi;
const URL_START_RE = /(?:https?:\/\/|www\.|mailto:)/i;
const LEAD_OK_RE = /[\s\u00a0([{<"'“‘]/;
const TRAIL_DROP_RE = /[.,;:!?"'”’]$/;
const SPACE_OR_NBSP_RE = /[\s\u00a0]/;

function surplus(text: string, close: string, open: string): number {
  return text.split(close).length - text.split(open).length;
}

function trimTrailing(raw: string): string {
  let round = surplus(raw, ")", "("), square = surplus(raw, "]", "[");
  let end = raw.length;
  for (; end > 0; end--) {
    const last = raw.charAt(end - 1);
    if (TRAIL_DROP_RE.test(last)) continue;
    if (last === ")" && round > 0) { round--; continue; }
    if (last === "]" && square > 0) { square--; continue; }
    break;
  }
  return raw.slice(0, end);
}

const HTTP_HOST_RE = /^https?:\/\/([^/?#\\:@\s]+)(?::\d+)?(?:[/?#]|$)/i;

function normalizedHref(raw: string): string | null {
  const candidate = /^www\./i.test(raw) ? "https://" + raw : raw;
  const safe = safeHref(candidate);
  if (!safe) return null;
  if (safe.indexOf("mailto:") === 0) return safe;
  const match = HTTP_HOST_RE.exec(safe);
  const host = match?.[1];
  if (!host) return null;
  if (/^www\./i.test(raw) && host.indexOf(".") === -1) return null;
  return safe;
}

export function linkSpans(text: string): AutoLink[] {
  const out: AutoLink[] = [];
  URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_RE.exec(text)) !== null) {
    const index = match.index;
    if (index > 0 && !LEAD_OK_RE.test(text.charAt(index - 1))) continue;
    const raw = trimTrailing(match[0]);
    if (!raw) continue;
    const href = normalizedHref(raw);
    if (!href) continue;
    out.push({ from: index, to: index + raw.length, href });
  }
  return out;
}

function canLinkRange(chars: readonly Char[], from: number, to: number): boolean {
  if (to <= from) return false;
  for (let i = from; i < to; i++) {
    const c = chars[i];
    if (!c || c.atom || c.marks.href) return false;
  }
  return true;
}

export function autoLinkCell(cell: CellInput): Run[] {
  const runs = normalizeCell(cell);
  const spans = linkSpans(projection(runs));
  if (!spans.length) return runs;
  const chars = explode(runs);
  let linked = false;
  for (const span of spans) {
    if (!canLinkRange(chars, span.from, span.to)) continue;
    const marked = new Map<Marks, Marks>();
    for (let i = span.from; i < span.to; i++) {
      const char = chars[i] as TextChar;
      const marks = marked.get(char.marks) ?? { ...char.marks, href: span.href };
      marked.set(char.marks, marks);
      chars[i] = { ch: char.ch, marks };
    }
    linked = true;
  }
  return linked ? implode(chars) : runs;
}

export function endsWithTypedUrl(text: string): boolean {
  const end = text.length - 1;
  if (end < 1 || !SPACE_OR_NBSP_RE.test(text.charAt(end))) return false;
  let start = end;
  while (start > 0 && !SPACE_OR_NBSP_RE.test(text.charAt(start - 1))) start--;
  return URL_START_RE.test(text.slice(start, end));
}

export function autoLinkBefore(cell: CellInput, pos: number): AutoLink | null {
  const runs = normalizeCell(cell);
  const p = projection(runs);
  let end = clamp(runs, pos);
  // why: a second space after Undo took the link off must not put it back
  if (SPACE_OR_NBSP_RE.test(p.charAt(end - 1))) end--;
  if (end <= 0) return null;
  let start = end;
  while (start > 0 && !SPACE_OR_NBSP_RE.test(p.charAt(start - 1))) start--;
  const token = p.slice(start, end);
  const found = linkSpans(token);
  if (!found.length) return null;
  const last = found[found.length - 1] as AutoLink;
  const from = start + last.from;
  const to = start + last.to;
  if (to !== end && trimTrailing(token.slice(last.from)).length !== last.to - last.from) return null;
  const chars = explode(runs);
  if (!canLinkRange(chars, from, to)) return null;
  return { from, to, href: last.href };
}

export function pastedRuns(pasted: string | readonly Run[], linked: boolean): readonly Run[] {
  if (typeof pasted !== "string") return pasted;
  const runs = pasted ? [{ text: pasted, marks: {} }] : [];
  return linked ? autoLinkCell(runs) : runs;
}
