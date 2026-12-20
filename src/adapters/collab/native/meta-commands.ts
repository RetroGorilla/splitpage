import { normalizeTargetLength, normalizeWordsPerMinute, targetLengthOf } from "../../../core/document/timing.ts";
import { copyArgument, RECORD_UNCHANGED, RECORD_WRITTEN, refuseRecord, transactRecord } from "./record-values.ts";
import type { NativeRecordOutcome } from "./record-values.ts";
import type { NativeEditingScript } from "./script.ts";
import { decodeNativeValue, encodeNativeValue } from "./values.ts";
import type { DocumentSetting } from "../../../application/commands/document-settings.ts";

function shown(field: DocumentSetting["field"], stored: unknown): number | null {
  return field === "targetSeconds" ? targetLengthOf({ targetSeconds: stored }) : normalizeWordsPerMinute(stored);
}

function canonical({ field, value }: DocumentSetting): boolean {
  if (field === "targetSeconds") return value === null || normalizeTargetLength(value) === value;
  return typeof value === "number" && normalizeWordsPerMinute(value) === value;
}

export function setNativeMeta(script: NativeEditingScript, setting: DocumentSetting): NativeRecordOutcome {
  return transactRecord(script, () => copyArgument(() => {
    const { field, value } = setting;
    return { field, value } as DocumentSetting;
  }), input => {
    if ((input.field !== "targetSeconds" && input.field !== "wordsPerMinute") || !canonical(input)) return refuseRecord("value");
    const meta = script.roots.meta, stored = meta.has(input.field) ? decodeNativeValue(meta.get(input.field))?.value : undefined;
    if (shown(input.field, stored) === input.value) return RECORD_UNCHANGED;
    if (input.value === null) meta.delete(input.field);
    else meta.set(input.field, encodeNativeValue(input.value));
    return RECORD_WRITTEN;
  });
}
