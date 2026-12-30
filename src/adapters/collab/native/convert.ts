import { tagStack, withTagStack } from "../../../core/text/runs.ts";
import type { Run } from "../../../core/text/runs.ts";
import { prepareNativeRuns } from "./inline.ts";
import type { NativePreparedRun } from "./inline.ts";

export interface NativeConversionPorts {
  readonly cells: (html: string) => readonly Run[];
  readonly creation: string;
  readonly at: string;
  readonly by: string;
}

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export function nativeInitialRank(index: number): string {
  let value = (index + 1) * 32, result = "";
  for (let place = 0; place < 6; place++) { result = DIGITS[value % DIGITS.length] + result; value = Math.floor(value / DIGITS.length); }
  if (value !== 0) throw new RangeError("The script holds more blocks than a first rank can number");
  return result + "V";
}

// why: a file can nest a tag inside itself; one key per tag and unit keeps the inner application on those units,
// so from the first repeated tag down they share no key with a neighbour
export function nativeFileRun(run: Run): { readonly run: Run; readonly shared?: number } {
  if (run.atom) return { run };
  const stack = tagStack(run.marks), kept = [...new Set(stack)];
  if (kept.length === stack.length) return { run };
  const repeated = stack.find((id, depth) => stack.indexOf(id) !== depth) as string;
  return { run: { ...run, marks: withTagStack(run.marks, kept) }, shared: kept.indexOf(repeated) };
}

export function prepareNativeFileRuns(runs: readonly Run[], where: string): NativePreparedRun[] {
  return runs.flatMap(source => {
    const { run, shared } = nativeFileRun(source), prepared = prepareNativeRuns([run]);
    if (!prepared) throw new Error("The rich-text reader returned a cell the shared script cannot hold: " + where);
    return shared === undefined ? prepared : prepared.map(item => ({ ...item, shared }));
  });
}
