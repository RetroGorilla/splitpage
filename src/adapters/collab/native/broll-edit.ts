import * as Y from "yjs";
import { brollLabelForEdit, brollLineKey, planBrollAnchorsInState } from "../../../core/production/broll.ts";
import { NATIVE_BROLL_EDIT, NATIVE_BROLL_SOURCE, nativeBrollMarkerAt, nativeBrollSource } from "./broll-claims.ts";
import { nativeShownSpan, nativeStoredOffset, prepareNativeRuns } from "./inline.ts";
import type { NativeCellView, NativeDeltaItem } from "./inline.ts";
import { nativeRegistryProduction } from "./registry-projection.ts";
import type { NativeEditingScript } from "./script.ts";

export function planNativeBrollEdit(script: NativeEditingScript, beat: string,
  live: { text: Y.Text; start: number; from: number; until: number; items: readonly NativeDeltaItem[] }, view: NativeCellView) {
  if (!/[bB]/.test(view.text) || !script.roots.shots.size) return null;
  const span = nativeShownSpan(view, live.from - live.start, live.until - live.start);
  const label = span && brollLabelForEdit(view.runs, view.text, span[0]);
  if (!label || script.reader.visualCells(beat).length !== 1) return null;
  const { readers } = nativeRegistryProduction(script.reader.rows());
  const id = planBrollAnchorsInState(script.reader.document(), readers)[brollLineKey(beat, label.ordinal)];
  if (!id || !script.roots.shots.has(id)) return null;
  const from = nativeStoredOffset(view, label.from), to = nativeStoredOffset(view, label.to);
  if (to - from !== label.to - label.from) return null;
  const { text, start } = live, delimiter = Y.createRelativePositionFromTypeIndex(text, start + to - 1).item;
  const source = nativeBrollMarkerAt(live.items, to - 1) ?? (delimiter && nativeBrollSource(delimiter));
  const prepared = prepareNativeRuns([{ atom: "broll", id, text: label.label, marks: label.marks }])?.[0];
  if (!source || !prepared) return null;
  return () => {
    text.insertEmbed(start + from, { k: id, label: label.label, [NATIVE_BROLL_SOURCE]: source, [NATIVE_BROLL_EDIT]: true }, prepared.plain);
    text.delete(start + from + 1, to - from);
  };
}
