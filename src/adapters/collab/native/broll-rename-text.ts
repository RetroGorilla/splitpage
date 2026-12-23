import type * as Y from "yjs";
import type { BrollRename } from "../../../core/production/broll-rename.ts";
import { nativeItemLength, nativeStoredOffset, PLAIN_MARKS } from "./inline.ts";
import type { NativeCellView, NativeDeltaItem } from "./inline.ts";

type Attributes = Readonly<Record<string, unknown>>;

function attributesAt(items: readonly NativeDeltaItem[], offset: number): Attributes | undefined {
  let end = 0;
  if (offset < 0) return undefined;
  for (const item of items) {
    end += nativeItemLength(item);
    if (offset < end) return item.attributes ?? {};
  }
  return undefined;
}

// why: typed text takes the formatting before it, but a tag, comment or link only when the other side has it too
function typed(items: readonly NativeDeltaItem[], offset: number): Record<string, unknown> {
  const left = attributesAt(items, offset - 1), right = attributesAt(items, offset);
  return Object.fromEntries(Object.entries(left ?? right ?? {}).filter(([key, value]) =>
    key !== "dir" && (PLAIN_MARKS as readonly string[]).includes(key) || right?.[key] === value));
}

export function planNativeBrollRename(text: Y.Text, base: number, view: NativeCellView, items: readonly NativeDeltaItem[],
  { edits, spaceAt, typedLabel }: BrollRename, id: string): (() => void)[] | null {
  const span = (from: number, to: number) => {
    // why: a folded peer key or its separator can sit between the visible key and the first letter
    const offset = from === to ? nativeStoredOffset(view, from) : nativeStoredOffset(view, from + 1) - 1;
    return from !== to && nativeStoredOffset(view, to) - offset !== to - from ? null : { offset, length: to - from };
  };
  const writes: (() => void)[] = [];
  for (const { from, to, put } of edits) {
    const at = span(from, to);
    if (!at) return null;
    const attributes = at.length ? attributesAt(items, at.offset) ?? {} : typed(items, at.offset);
    writes.push(() => {
      if (at.length) text.delete(base + at.offset, at.length);
      if (put) text.insert(base + at.offset, put, attributes);
    });
  }
  if (spaceAt !== null) {
    const offset = nativeStoredOffset(view, spaceAt), attributes = typed(items, offset);
    writes.push(() => { text.insert(base + offset, " ", attributes); });
  }
  for (const [index, stretch] of [...typedLabel.entries()].reverse()) {
    const at = span(stretch.from, stretch.to);
    if (!at) return null;
    const kept = Object.entries(attributesAt(items, at.offset) ?? {}).filter(([key]) => key.startsWith("c:") || key.startsWith("l:"));
    writes.push(() => {
      text.delete(base + at.offset, at.length);
      if (!index) text.insertEmbed(base + at.offset, { k: id, label: "B-roll:" }, Object.fromEntries(kept));
    });
  }
  return writes;
}
