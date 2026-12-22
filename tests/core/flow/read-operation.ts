import { normalizeImageRef } from "../../../shared/blob-policy.ts";
import type { SharedMarkValue, SharedOperation } from "../../../src/core/flow/operation-types.ts";

type OperationReader = (value: unknown) => unknown;
type OperationFields = Readonly<Record<string, OperationReader>>;

function storedString(raw: string): string { return raw.replace(/\p{Cs}/gu, "\uFFFD"); }

function object(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function need(condition: boolean): asserts condition {
  if (!condition) throw new Error("Invalid operation");
}

function ordered(entries: [string, unknown][]): Record<string, unknown> {
  const keys = new Set<string>();
  for (const [key] of entries) {
    need(!keys.has(key));
    keys.add(key);
  }
  return Object.fromEntries(entries.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
}

function fields(raw: unknown, shape: OperationFields, optional: OperationFields = {}): Record<string, unknown> {
  need(object(raw));
  const entries: [string, unknown][] = [];
  for (const key of Object.keys(shape)) {
    const read = shape[key];
    need(Object.hasOwn(raw, key) && read !== undefined);
    entries.push([key, read(raw[key])]);
  }
  for (const key of Object.keys(optional)) {
    const read = optional[key];
    if (Object.hasOwn(raw, key) && read) entries.push([key, read(raw[key])]);
  }
  for (const key of Object.keys(raw)) need(Object.hasOwn(shape, key) || Object.hasOwn(optional, key));
  return ordered(entries);
}

function oneOf(...values: readonly unknown[]): OperationReader { return raw => { need(values.includes(raw)); return raw; }; }
function string(raw: unknown): string { need(typeof raw === "string"); return storedString(raw); }
function numeric(raw: unknown): number { need(typeof raw === "number" && Number.isFinite(raw)); return raw; }
function ref(raw: unknown): string { need(typeof raw === "string" && raw.length > 0); return storedString(raw); }
function nullableRef(raw: unknown): string | null { return raw === null ? null : ref(raw); }
function list(read: OperationReader): OperationReader {
  return raw => { need(Array.isArray(raw)); return raw.map(value => read(value)); };
}
function address(raw: unknown): unknown {
  return fields(raw, { segment: ref, owner: ref, field: oneOf("audioText", "visualText", "heading", "title") });
}
function gap(raw: unknown): unknown {
  return fields(raw, { left: nullableRef, right: nullableRef, affinity: oneOf("before", "after") });
}
function recordAddress(raw: unknown): unknown {
  return fields(raw, { collection: oneOf("comments", "replies", "people", "tags", "shots", "gallery", "visuals"), record: ref });
}
function scalarAddress(raw: unknown): unknown {
  return fields(raw, { scope: oneOf("document", "beat", "heading"), record: ref });
}
function mark(raw: unknown): unknown {
  need(object(raw));
  if (typeof raw.kind === "string" && ["b", "i", "u", "s", "hl", "dir", "cue"].includes(raw.kind)) {
    return fields(raw, { kind: oneOf("b", "i", "u", "s", "hl", "dir", "cue"), value: oneOf(true, null) });
  }
  if (raw.kind === "comment") return fields(raw, { kind: oneOf("comment"), id: ref, value: oneOf(true, null) });
  if (raw.kind === "tag") return fields(raw, { kind: oneOf("tag"), id: ref, value: nullableRef });
  return fields(raw, { kind: oneOf("link"), id: ref, value: value => value === null ? null : string(value) });
}
function image(raw: unknown): unknown {
  const result = fields(raw, { sha256: string }, { width: numeric, height: numeric, mime: string });
  need(normalizeImageRef({ width: 1, height: 1, mime: "image/png", ...result }) !== null);
  return result;
}
function inline(raw: unknown): unknown {
  if (typeof raw === "string") return string(raw);
  need(object(raw));
  if (raw.atom === "broll") return fields(raw, { atom: oneOf("broll"), id: ref }, { text: string });
  if (raw.atom === "who") return fields(raw, { atom: oneOf("who"), name: string });
  if (raw.atom === "image") return fields(raw, { atom: oneOf("image"), ref: image });
  return fields(raw, { atom: oneOf("video"), href: string, host: string });
}
function chunk(raw: unknown): unknown {
  const result = fields(raw, { value: inline, marks: list(mark) });
  const keys = new Set<string>();
  for (const item of result.marks as SharedMarkValue[]) {
    const key = "id" in item ? item.kind + ":" + item.id : item.kind;
    need(!keys.has(key));
    keys.add(key);
  }
  return result;
}

function normalize(raw: unknown): unknown {
  if (typeof raw === "string") return storedString(raw);
  if (Array.isArray(raw)) return raw.map(value => normalize(value));
  return object(raw) ? ordered(Object.keys(raw).map(key => [storedString(key), normalize(raw[key])])) : raw;
}
function jsonFields(raw: unknown): unknown { need(object(raw)); return normalize(raw); }

const split: OperationFields = { target: address, at: gap, observed: list(ref), boundary: ref, beat: ref, fields: jsonFields };
const SHAPES: Readonly<Record<Exclude<SharedOperation["kind"], "scalar">, OperationFields>> = {
  "text-insert": { target: address, at: gap, content: list(chunk) },
  "text-delete": { target: address, observed: list(ref) },
  mark: { target: address, observed: list(ref), mark },
  "segment-create": { segment: ref, beat: ref, at: gap, fields: jsonFields },
  split,
  "split-before": split,
  join: { from: ref, into: ref, glue: oneOf(" ", "") },
  remove: { removalKind: oneOf("beat", "range", "header", "became-heading"), targets: list(ref), observed: list(ref),
    boundaries: list(ref), components: list(ref), gallery: list(ref), at: numeric },
  "segment-move": { segments: list(ref), observedOrder: list(ref), at: gap },
  "heading-create": { segment: ref, heading: ref, firstBeat: ref, at: gap },
  "heading-finalize": { target: address, heading: ref, prefix: list(ref), name: list(ref), separator: list(ref),
    tail: gap, retainedBeat: nullableRef, emptyBeat: nullableRef },
  "heading-remove": { heading: ref, observed: list(ref), newBeat: nullableRef, nextBeat: nullableRef },
  "record-create": { target: recordAddress, fields: jsonFields }
};

export function readOperation(raw: unknown): SharedOperation | null {
  try {
    const value = JSON.parse(JSON.stringify(raw)) as unknown;
    need(object(value) && typeof value.kind === "string");
    const kind = value.kind, own = { kind: oneOf(kind), id: ref, by: string };
    if (kind === "scalar") {
      const target = { ...own, target: scalarAddress, field: ref };
      return (value.clear === true ? fields(value, { ...target, clear: oneOf(true) })
        : fields(value, { ...target, value: normalize }, { clear: oneOf(false) })) as unknown as SharedOperation;
    }
    need(Object.hasOwn(SHAPES, kind));
    return fields(value, { ...own, ...SHAPES[kind as keyof typeof SHAPES] }, kind === "remove" ? { comments: list(ref) } : {}) as unknown as SharedOperation;
  } catch { return null; }
}
