import type { BrollMarkerLine } from "./broll.ts";
import { mergeDiffOps } from "../text/token-diff.ts";
import { deleteRange, explode, insertBrollKey, insertText, replaceText, typingMarks } from "../text/edits.ts";
import type { Char } from "../text/edits.ts";
import { tagStack, withTagStack } from "../text/runs.ts";
import type { Run } from "../text/runs.ts";

export type BrollNameEdit = { readonly from: number; readonly to: number; readonly put: string };

export type BrollRename = {
  readonly edits: readonly BrollNameEdit[];
  readonly spaceAt: number | null;
  readonly typedLabel: readonly { readonly from: number; readonly to: number }[];
};

type Unit = { readonly text: string; readonly at: number; readonly from: number; readonly to: number };

const TOKENS = /[\p{L}\p{M}\p{N}_]+|[\s\S]/gu;

function unitsOf(target: BrollMarkerLine): Unit[] {
  const out: Unit[] = [];
  let at = 0;
  for (const item of target.marker.rest ?? target.line.items) {
    let pos = item.pos;
    for (const text of item.atom ? [item.text] : Array.from(item.text)) {
      const length = item.atom ? 1 : text.length;
      out.push({ text, at, from: pos, to: pos + length });
      at += text.length;
      pos += length;
    }
  }
  return out;
}

function shared(a: readonly string[], b: readonly string[], most: number, back: number): string {
  let n = 0;
  while (n < most && a[back ? a.length - 1 - n : n] === b[back ? b.length - 1 - n : n]) n++;
  return (back ? a.slice(a.length - n) : a.slice(0, n)).join("");
}

function changes(was: string, now: string): BrollNameEdit[] {
  const out: BrollNameEdit[] = [];
  let at = 0, old = "", put = "";
  function close(): void {
    const a = Array.from(old), b = Array.from(put), most = Math.min(a.length, b.length);
    const head = shared(a, b, most, 0), tail = shared(a, b, most - Array.from(head).length, 1);
    if (old !== put) out.push({ from: at + head.length, to: at + old.length - tail.length, put: put.slice(head.length, put.length - tail.length) });
    at += old.length;
    old = put = "";
  }
  const before = was.match(TOKENS) ?? [], after = now.match(TOKENS) ?? [];
  for (const part of mergeDiffOps(before, after, Math.max(before.length, after.length)) ?? []) {
    if (part.op === "del") old += part.text;
    else if (part.op === "add") put += part.text;
    else {
      close();
      at += part.text.length;
    }
  }
  close();
  return out;
}

function widened(text: string, units: readonly Unit[], { from, to, put }: BrollNameEdit): BrollNameEdit {
  const covered = units.filter(unit => unit.at < to && unit.at + unit.text.length > from);
  const start = Math.min(from, covered[0]?.at ?? from), end = covered.at(-1);
  const until = Math.max(to, end ? end.at + end.text.length : to);
  return { from: start, to: until, put: text.slice(start, from) + put + text.slice(to, until) };
}

// why: a second key is one unit in the cell, so two changes inside its label have to be written as one
function wholeUnits(text: string, units: readonly Unit[], edits: readonly BrollNameEdit[]): BrollNameEdit[] {
  const out: { raw: BrollNameEdit; wide: BrollNameEdit }[] = [];
  for (const edit of edits) {
    let raw = edit, wide = widened(text, units, raw), last = out.at(-1);
    while (last && wide.from < last.wide.to) {
      raw = { from: last.raw.from, to: raw.to, put: last.raw.put + text.slice(last.raw.to, raw.from) + raw.put };
      wide = widened(text, units, raw);
      out.pop();
      last = out.at(-1);
    }
    out.push({ raw, wide });
  }
  return out.map(item => item.wide);
}

// why: a mention chip is not part of the name, so a change across it has to leave it where it is
function stretches(units: readonly Unit[]): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const unit of units) {
    const last = out.at(-1);
    if (last?.to === unit.from) last.to = unit.to;
    else out.push({ from: unit.from, to: unit.to });
  }
  return out;
}

function cellEdits(units: readonly Unit[], { from, to, put }: BrollNameEdit): BrollNameEdit[] {
  const covered = stretches(units.filter(unit => unit.at < to && unit.at + unit.text.length > from));
  if (covered.length) return covered.map((span, i) => ({ ...span, put: i ? "" : put }));
  const before = units.findLast(unit => unit.at < from);
  const at = before ? before.to : units[0]?.from ?? 0;
  return [{ from: at, to: at, put }];
}

export function renameBrollCell(cell: readonly Run[], target: BrollMarkerLine, id: string, name: string): Run[] {
  const { edits, spaceAt, typedLabel } = brollRename(target, name);
  let next = [...cell];
  const typed = (pos: number) => {
    const chars = explode(next), left = tagStackAt(chars[pos - 1]), right = tagStackAt(chars[pos]);
    let kept = 0;
    while (kept < left.length && left[kept] === right[kept]) kept++;
    return withTagStack(typingMarks(next, pos), left.slice(0, kept));
  };
  for (const { from, to, put } of edits) next = from === to ? insertText(next, from, put, typed(from)) : replaceText(next, from, to, put);
  if (spaceAt !== null) next = insertText(next, spaceAt, " ", typed(spaceAt));
  const [key, ...rest] = typedLabel;
  if (key) {
    const first = explode(next)[key.from];
    const { cmt, href } = (first?.atom ?? first)?.marks ?? {};
    for (const { from, to } of [key, ...rest].reverse()) next = deleteRange(next, from, to);
    next = insertBrollKey(next, key.from, id, "B-roll:",
      { ...(cmt && { cmt }), ...(href && { href }) });
  }
  return next;
}

function tagStackAt(char: Char | undefined): readonly string[] {
  return !char || char.atom ? [] : tagStack(char.marks);
}

export function brollRename(target: BrollMarkerLine, name: string): BrollRename {
  const { marker, line } = target;
  const units = unitsOf(target), text = units.map(unit => unit.text).join("");
  const strip = marker.rest ? 0 : marker.strip ?? 0;
  const start = text.length - text.slice(strip).trimStart().length, was = text.slice(strip).trim();
  const label = units.filter(unit => unit.at < strip && unit.text.trim());
  const labelEnd = marker.key ? marker.key.pos + 1 : label.at(-1)?.to ?? line.start;
  const after = units.find(unit => unit.from >= labelEnd);
  const gap = !!after && /^\s/.test(after.text);
  const edits = was
    ? wholeUnits(text, units, changes(was, name).map(edit => ({ from: start + edit.from, to: start + edit.to, put: edit.put })))
      .flatMap(edit => cellEdits(units, edit))
    : [{ from: gap ? after.to : labelEnd, to: gap ? after.to : labelEnd, put: name }];
  return {
    edits: edits.reverse(),
    spaceAt: gap ? null : labelEnd,
    typedLabel: marker.key ? [] : stretches(units.filter(unit => unit.at >= (label[0]?.at ?? 0) && unit.from < labelEnd))
  };
}
