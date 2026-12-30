import type { Format4Text, Format4Map } from "./runtime.ts";
import type { NativeDeltaItem } from "../native/inline.ts";

interface Region {
  text: Format4Text;
  start: number;
  end: number;
}
export interface StrandSpan extends Region {
  id: string;
  key: string;
  after?: string | undefined;
  held?: string;
  marker: number;
  delta: NativeDeltaItem[];
}
type Marker = { b: string; replaces?: string; replacesAfter?: string; after?: string };
function isMarker(insert: NativeDeltaItem["insert"]): insert is Marker {
  return typeof insert === "object" && typeof insert.b === "string";
}
export function strandIndex(narration: Format4Map<Format4Text>) {
  const watchers = new Map<string, { text: Format4Text; observe: () => void }>(),
    cache = new Map<string, StrandSpan[]>(),
    dirty = new Set<string>(),
    index = new Map<string, Map<string, StrandSpan[]>>();
  const keysByText = new WeakMap<Format4Text, string>();
  let parses = 0;
  function attach(key: string) {
    const text = narration.get(key);
    const old = watchers.get(key);
    if (old) old.text.unobserve(old.observe);
    watchers.delete(key);
    if (text) {
      const observe = () => dirty.add(key);
      keysByText.set(text, key);
      text.observe(observe);
      watchers.set(key, { text, observe });
    }
    dirty.add(key);
  }
  narration.observe((e) => {
    for (const key of e.changes.keys.keys()) attach(key);
  });
  for (const key of narration.keys()) attach(key);
  function refresh() {
    for (const key of dirty) {
      const text = narration.get(key),
        old = cache.get(key) ?? [];
      for (const { id } of old) {
        const keys = index.get(id);
        if (keys?.delete(key) && !keys.size) index.delete(id);
      }
      if (!text) {
        cache.delete(key);
        continue;
      }
      function record(span: StrandSpan) {
        const byKey = index.get(span.id) ?? new Map<string, StrandSpan[]>();
        index.set(span.id, byKey);
        const group = byKey.get(key) ?? [];
        group.push(span);
        byKey.set(key, group);
      }
      const list: StrandSpan[] = [], markers = new Map<StrandSpan, Marker>();
      let offset = 0,
        current: StrandSpan | undefined;
      const ops: NativeDeltaItem[] = text.toDelta();
      let replacement: Marker | undefined;
      for (const op of ops) {
        if (isMarker(op.insert)) {
          // why: Undo of a competing prefix can restore the old marker before the surviving prefix's cut.
          const restored =
            replacement &&
            replacement.replaces === op.insert.b &&
            op.insert.after === replacement.replacesAfter;
          const id = restored && replacement ? replacement.b : op.insert.b;
          if (!restored) replacement = op.insert.replaces ? op.insert : undefined;
          current = {
            id,
            key,
            text,
            after: op.insert.after,
            marker: offset,
            start: offset + 1,
            end: offset + 1,
            delta: [],
          };
          list.push(current);
          markers.set(current, op.insert);
          offset++;
        } else {
          if (!current) {
            // why: Concurrent prefix replacement and Undo can leave text before every surviving marker.
            const id = key.slice(key.indexOf("/") + 1);
            current = { id, key, text, marker: -1, start: 0, end: 0, delta: [] };
            list.push(current);
          }
          current.delta.push(op);
          offset += typeof op.insert === "string" ? op.insert.length : 1;
          current.end = offset;
        }
      }
      let next: StrandSpan | undefined;
      for (let i = list.length - 1; i >= 0; i--) {
        const span = list[i] as StrandSpan, marker = next && markers.get(next);
        // why: Undo of the upper of two competing prefixes leaves the old beat's start above the prefix that replaced
        // it, with the rest of that beat below the prefix. The start then belongs to the prefix.
        if (next && marker?.replaces === span.id && marker.replacesAfter === span.after) {
          span.held = span.id;
          span.id = next.id;
        }
        next = span;
      }
      list.forEach(record);
      cache.set(key, list);
      parses++;
    }
    dirty.clear();
  }
  return {
    get(id: string): StrandSpan[] {
      refresh();
      const byKey = index.get(id);
      if (!byKey?.size) return [];
      if (byKey.size === 1) return byKey.values().next().value?.slice() ?? [];
      return [...byKey.keys()].sort().flatMap((k) => byKey.get(k) ?? []);
    },
    position(text: Format4Text, at: number) {
      refresh();
      const key = keysByText.get(text);
      if (key === undefined || narration.get(key) !== text) return null;
      const span = cache.get(key)?.find(p => p.start <= at && at <= p.end);
      if (!span) return null;
      let offset = at - span.start;
      for (const prior of this.get(span.id)) {
        if (prior === span) return { id: span.id, offset };
        offset += prior.end - prior.start;
      }
      return null;
    },
    members(text: Format4Text) {
      refresh();
      const key = keysByText.get(text);
      return key === undefined ? [] : (cache.get(key) ?? []).map(span => span.id);
    },
    count(key: string) {
      refresh();
      return cache.get(key)?.length ?? 0;
    },
    // why: observers run only after a transaction, so a read inside one must parse the strands again
    reread(ids: readonly string[]) {
      for (const id of ids) for (const key of index.get(id)?.keys() ?? []) dirty.add(key);
    },
    get parses() {
      return parses;
    },
  };
}
export const size = (spans: readonly Region[]) => spans.reduce((n, p) => n + p.end - p.start, 0);
export const delta = (spans: readonly StrandSpan[]) => spans.flatMap((p) => p.delta);
export const plain = (ops: readonly NativeDeltaItem[]) =>
  ops.map((op) => (typeof op.insert === "string" ? op.insert : "\uFFFC")).join("");
export function locate(spans: readonly Region[], offset: number) {
  for (const p of spans) {
    const len = p.end - p.start;
    if (offset <= len) return { text: p.text, at: p.start + offset };
    offset -= len;
  }
  const last = spans.at(-1);
  if (!last) throw new RangeError("No span at offset");
  return { text: last.text, at: last.end };
}
export function range(
  spans: readonly Region[],
  start: number,
  length: number,
  edit: (text: Format4Text, at: number, length: number) => void,
) {
  const chunks: [Format4Text, number, number][] = [];
  for (const p of spans) {
    const len = p.end - p.start;
    const take = Math.min(len - start, length);
    if (take > 0) {
      chunks.push([p.text, p.start + start, take]);
      length -= take;
    }
    start = Math.max(0, start - len);
  }
  for (const args of chunks.reverse()) edit(...args);
}
export function handOver(p: StrandSpan, id: string) {
  const marker: Marker = { b: id, replaces: p.held ?? p.id };
  if (p.after) marker.replacesAfter = p.after;
  p.text.insertEmbed(Math.max(0, p.marker), marker, {});
  if (p.marker >= 0) p.text.delete(p.marker + 1, 1);
}
export function partition(
  spans: readonly StrandSpan[],
  first: string,
  cuts: readonly { offset: number; id: string }[],
) {
  let base = 0,
    owner = first;
  const edits = [];
  let i = 0;
  for (const p of spans) {
    const end = base + p.end - p.start, first = cuts[i];
    // why: a cut parts a start the prefix took over from that prefix, so the start gets a marker of its own
    if (owner !== p.id || p.held !== undefined && first && first.offset <= end) {
      const id = owner;
      edits.push(() => handOver(p, id));
    }
    for (let cut = first; cut && cut.offset <= end; cut = cuts[++i]) {
      const { offset, id } = cut,
        at = p.start + offset - base;
      const marker = id === p.id && owner !== p.id ? { b: id, after: owner } : { b: id };
      edits.push(() => p.text.insertEmbed(at, marker, {}));
      owner = id;
    }
    base = end;
  }
  for (const edit of edits.reverse()) edit();
}
export function put(
  text: Format4Text,
  at: number,
  value: NativeDeltaItem["insert"],
  attrs: NativeDeltaItem["attributes"] = {},
) {
  if (typeof value === "string") {
    if (value) text.insert(at, value, { ...attrs });
    return value.length;
  }
  text.insertEmbed(at, value, { ...attrs });
  return 1;
}
export function copy(text: Format4Text, at: number, ops: readonly NativeDeltaItem[]) {
  for (const op of ops) at += put(text, at, op.insert, op.attributes);
}
export function validCut(ops: readonly NativeDeltaItem[], at: number) {
  for (const { insert } of ops) {
    const width = typeof insert === "string" ? insert.length : 1;
    if (at <= width) {
      if (!at || at === width || typeof insert !== "string") return true;
      const code = insert.charCodeAt(at);
      return code < 0xdc00 || code > 0xdfff;
    }
    at -= width;
  }
  return at === 0;
}
