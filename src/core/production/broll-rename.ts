import type { BrollMarkerLine } from "./broll.ts";
import { lcsParts } from "../text/diff.ts";
import { deleteRange, explode, insertBrollKey, insertText, replaceText, typingMarks } from "../text/edits.ts";
import type { Char } from "../text/edits.ts";
import { tagStack, withTagStack } from "../text/runs.ts";
import type { Run } from "../text/runs.ts";

export type BrollNameEdit = { readonly from: number; readonly to: number; readonly put: string };

export type BrollRename = {
  readonly edits: readonly BrollNameEdit[];
  readonly spaceAt: number | null;
  readonly typedLabel: { readonly from: number; readonly to: number } | null;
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
  for (const part of lcsParts(was.match(TOKENS) ?? [], now.match(TOKENS) ?? [])) {
    if (part.kind === "removed") old += part.text;
    else if (part.kind === "added") put += part.text;
    else {
      close();
      at += part.text.length;
    }
  }
  close();
  return out;
}

// why: a change that reaches into a mention takes the whole of it, which is one unit in the cell
function cellEdit(units: readonly Unit[], { from, to, put }: BrollNameEdit): BrollNameEdit {
  const covered = units.filter(unit => unit.at < to && unit.at + unit.text.length > from);
  const first = covered[0], last = covered.at(-1);
  if (!first || !last) {
    const before = units.findLast(unit => unit.at < from);
    const at = before ? before.to : units[0]?.from ?? 0;
    return { from: at, to: at, put };
  }
  const head = first.text.slice(0, Math.max(0, from - first.at)), tail = last.text.slice(Math.max(0, to - last.at));
  return { from: first.from, to: last.to, put: head + put + tail };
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
  if (typedLabel) {
    const first = explode(next)[typedLabel.from];
    const { cmt, href } = (first?.atom ?? first)?.marks ?? {};
    next = insertBrollKey(deleteRange(next, typedLabel.from, typedLabel.to), typedLabel.from, id, "B-roll:",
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
    ? changes(was, name).map(edit => cellEdit(units, { from: start + edit.from, to: start + edit.to, put: edit.put }))
    : [{ from: gap ? after.to : labelEnd, to: gap ? after.to : labelEnd, put: name }];
  return {
    edits: edits.reverse(),
    spaceAt: gap ? null : labelEnd,
    typedLabel: marker.key ? null : { from: label[0]?.from ?? line.start, to: labelEnd }
  };
}
