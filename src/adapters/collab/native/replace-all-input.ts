import { copyNativeDenseList } from "./compound-input.ts";
import { nativeWellFormed, plainRecordArgument } from "./values.ts";

export interface NativeReplaceAllRange {
  readonly row: string;
  readonly cell: "narration" | "visual" | "name";
  readonly start: number;
  readonly end: number;
  readonly projected?: true;
  readonly continuation?: true;
}

const wholeNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

export function readReplaceAllRanges(ranges: readonly NativeReplaceAllRange[]): NativeReplaceAllRange[] | null {
  try {
    const copied: NativeReplaceAllRange[] = [], seen = new Set<unknown>();
    for (const range of copyNativeDenseList(ranges)) {
      if (seen.has(range) || !plainRecordArgument(range)) return null;
      seen.add(range);
      const fields = Object.getOwnPropertyDescriptors(range);
      const row: unknown = fields.row?.value, cell: unknown = fields.cell?.value;
      const start: unknown = fields.start?.value, end: unknown = fields.end?.value;
      const projected: unknown = fields.projected?.value;
      const continuation: unknown = fields.continuation?.value;
      if (continuation === true && (cell !== "narration" || start !== 0 || !end || copied.at(-1)?.cell !== "narration")) return null;
      if (Reflect.ownKeys(fields).length !== 4 + Number(projected === true) + Number(continuation === true) || !nativeWellFormed(row) || !row ||
        (cell !== "narration" && cell !== "visual" && cell !== "name") || !wholeNumber(start) || !wholeNumber(end) || end < start
        || (projected === true && cell === "name")) return null;
      copied.push({ row, cell, start, end, ...(projected === true && { projected }), ...(continuation === true && { continuation }) });
    }
    return copied;
  } catch { return null; }
}
