import * as Y from "yjs";
import { NATIVE_JOIN_FORMAT } from "./roots.ts";
import { nativeWellFormed } from "./values.ts";

export interface NativeJoinValue {
  readonly into: string;
  readonly glue: string;
  readonly occurrence?: string;
  readonly inline?: true;
  readonly suppressed?: true;
  readonly tailOf?: string;
  readonly afterBeat?: string;
}

export const NATIVE_JOIN = "joined";
export const SPLIT_FROM = "splitFrom";
export const SPLIT_SOURCE = "splitSource";
export function rememberSplitSources(tail: Y.Map<unknown> | Map<string, unknown>, parent: Y.Map<unknown> | undefined,
  sources: readonly (string | undefined)[]): void {
  // why: the earlier tail can be moved or deleted while a later split still separates the original members.
  const inherited: unknown = parent?.get(SPLIT_SOURCE);
  const ids = new Set(sources.filter(id => typeof id === "string"));
  if (Array.isArray(inherited)) for (const id of inherited) if (typeof id === "string") ids.add(id);
  if (ids.size) tail.set(SPLIT_SOURCE, [...ids]);
}

const NARRATION_SEPARATOR = "narrationSeparator";
const VISUAL_SEPARATOR = "visualSeparator";

export function isNativeSeparatorKey(key: string): boolean {
  return key === NARRATION_SEPARATOR || key === VISUAL_SEPARATOR
    || key.startsWith(NARRATION_SEPARATOR + ":") || key.startsWith(VISUAL_SEPARATOR + ":");
}

export function nativeJoinOf(record: unknown): NativeJoinValue | null {
  const stored: unknown = record instanceof Y.Map ? record.get(NATIVE_JOIN) : undefined;
  if (!stored || typeof stored !== "object") return null;
  const value = stored as Readonly<Record<string, unknown>>;
  if (!nativeWellFormed(value.into) || !nativeWellFormed(value.glue)) return null;
  const join = { into: value.into, glue: value.glue };
  if (!nativeWellFormed(value.occurrence) || !value.occurrence) return join;
  const identified = { ...join, occurrence: value.occurrence };
  if (!(record instanceof Y.Map) || (value.inline !== true && !value.tailOf) ||
      record.doc?.getMap("meta").get("format") !== NATIVE_JOIN_FORMAT) return identified;
  if (nativeWellFormed(value.tailOf) && value.tailOf) return { ...identified, tailOf: value.tailOf };
  if (value.inline !== true) return identified;
  return { ...identified, inline: true, ...(nativeWellFormed(value.afterBeat) && { afterBeat: value.afterBeat }),
    ...(value.suppressed === true && { suppressed: true as const }) };
}

function occurrence(join: NativeJoinValue): string {
  return join.occurrence ?? JSON.stringify([join.into, join.glue]);
}

function retainedKey(join: NativeJoinValue, visual: boolean, side: "left" | "right"): string {
  return (visual ? VISUAL_SEPARATOR : NARRATION_SEPARATOR) + ":retained:" + side + ":" + occurrence(join);
}

export function retainNativeSeparator(record: Y.Map<unknown>, join: NativeJoinValue, visual: boolean, side: "left" | "right"): void {
  // why: undoing a clear on one side must not remove a concurrent clear's claim on the other side.
  const key = retainedKey(join, visual, side);
  if (record.get(key) !== true) record.set(key, true);
}

export function nativeSeparatorRetained(record: Y.Map<unknown>, join: NativeJoinValue, visual: boolean): boolean {
  return record.get(retainedKey(join, visual, "left")) === true || record.get(retainedKey(join, visual, "right")) === true;
}

export function nativeSeparatorOf(record: Y.Map<unknown>, join: NativeJoinValue, visual: boolean): string {
  if (!visual && join.inline) return "";
  return storedNativeSeparator(record, join, visual);
}

export function storedNativeSeparator(record: Y.Map<unknown>, join: NativeJoinValue, visual: boolean): string {
  const field = visual ? VISUAL_SEPARATOR : NARRATION_SEPARATOR, id = occurrence(join);
  const current: unknown = record.get(field + ":" + id);
  if (nativeWellFormed(current)) return current;
  const value: unknown = record.get(field);
  if (value && typeof value === "object") {
    const override = value as Readonly<Record<string, unknown>>;
    if (override.occurrence === id && nativeWellFormed(override.glue)) return override.glue;
  }
  return visual ? "\n" : join.glue;
}

export function writeNativeSeparator(record: Y.Map<unknown>, join: NativeJoinValue, visual: boolean, glue: string): void {
  record.set((visual ? VISUAL_SEPARATOR : NARRATION_SEPARATOR) + ":" + occurrence(join), glue);
}

function taggedPrefix(visual: boolean): string {
  return (visual ? VISUAL_SEPARATOR : NARRATION_SEPARATOR) + ":tagged:";
}

// why: a separator holds no marks, so a tag across it is noted per application; simultaneous tags keep their own keys
export function tagNativeSeparator(record: Y.Map<unknown>, join: NativeJoinValue, visual: boolean, application: string): void {
  const key = taggedPrefix(visual) + application + ":" + occurrence(join);
  if (record.get(key) !== true) record.set(key, true);
}

export function nativeSeparatorTags(record: Y.Map<unknown>, join: NativeJoinValue, visual: boolean): readonly string[] {
  const prefix = taggedPrefix(visual), id = occurrence(join), found: string[] = [];
  for (const [key, value] of record.entries()) {
    if (value !== true || !key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length), at = rest.indexOf(":");
    if (at > 0 && rest.slice(at + 1) === id) found.push(rest.slice(0, at));
  }
  return found.sort();
}
