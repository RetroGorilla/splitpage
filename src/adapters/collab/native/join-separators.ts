import * as Y from "yjs";
import { nativeWellFormed } from "./values.ts";

export interface NativeJoinValue {
  readonly into: string;
  readonly glue: string;
  readonly occurrence?: string;
}

export const NATIVE_JOIN = "joined";
const NARRATION_SEPARATOR = "narrationSeparator";
const VISUAL_SEPARATOR = "visualSeparator";

export function isNativeSeparatorKey(key: string): boolean {
  return key === NARRATION_SEPARATOR || key === VISUAL_SEPARATOR;
}

export function nativeJoinOf(record: unknown): NativeJoinValue | null {
  const stored: unknown = record instanceof Y.Map ? record.get(NATIVE_JOIN) : undefined;
  if (!stored || typeof stored !== "object") return null;
  const value = stored as Readonly<Record<string, unknown>>;
  if (!nativeWellFormed(value.into) || !nativeWellFormed(value.glue)) return null;
  return nativeWellFormed(value.occurrence) && value.occurrence
    ? { into: value.into, glue: value.glue, occurrence: value.occurrence }
    : { into: value.into, glue: value.glue };
}

function occurrence(join: NativeJoinValue): string {
  return join.occurrence ?? JSON.stringify([join.into, join.glue]);
}

export function nativeSeparatorOf(record: Y.Map<unknown>, join: NativeJoinValue, visual: boolean): string {
  const value: unknown = record.get(visual ? VISUAL_SEPARATOR : NARRATION_SEPARATOR);
  if (value && typeof value === "object") {
    const override = value as Readonly<Record<string, unknown>>;
    if (override.occurrence === occurrence(join) && nativeWellFormed(override.glue)) return override.glue;
  }
  return visual ? "\n" : join.glue;
}

export function writeNativeSeparator(record: Y.Map<unknown>, join: NativeJoinValue, visual: boolean, glue: string): void {
  record.set(visual ? VISUAL_SEPARATOR : NARRATION_SEPARATOR, { occurrence: occurrence(join), glue });
}
