import * as Y from "yjs";
import { BROLL_CLOSERS } from "../../../core/document/broll.ts";
import { brollLabelForEdit, brollLineKey, planBrollAnchorsInState } from "../../../core/production/broll.ts";
import { NATIVE_BROLL_EDIT, NATIVE_BROLL_SOURCE, nativeBrollMarkerAt, nativeBrollSource } from "./broll-claims.ts";
import { nativeShownSpan, nativeStoredOffset, prepareNativeRuns, type NativeCellView, type NativeDeltaItem } from "./inline.ts";
import { nativeRegistryProduction } from "./registry-projection.ts";
import type { NativeEditingScript } from "./script.ts";

const newLabels = new WeakMap<Y.Doc, Set<string>>();
const sourceAt = (text: Y.Text, at: number) => {
  const { item } = Y.createRelativePositionFromTypeIndex(text, at);
  return item && nativeBrollSource(item);
};

// why: a line still being typed can pass through a stored shot's name, and it must not take that shot over
function noteNewLabel(doc: Y.Doc, source: string) {
  newLabels.set(doc, (newLabels.get(doc) ?? new Set()).add(source));
}

export function noteNewNativeLabels(doc: Y.Doc, text: Y.Text, from: number, runs: readonly { insert: NativeDeltaItem["insert"] }[]) {
  let at = from;
  for (const { insert } of runs) {
    if (typeof insert !== "string") { at++; continue; }
    for (let end = 0; end < insert.length; end++) {
      const source = BROLL_CLOSERS.includes(insert.charAt(end)) && sourceAt(text, at + end);
      if (source) noteNewLabel(doc, source);
    }
    at += insert.length;
  }
}

export function planNativeBrollEdit(script: NativeEditingScript, beat: string,
  live: { text: Y.Text; start: number; from: number; until: number; items: readonly NativeDeltaItem[] }, view: NativeCellView) {
  if (!/[bB]/.test(view.text) || !script.roots.shots.size) return null;
  const span = nativeShownSpan(view, live.from - live.start, live.until - live.start);
  const label = span && brollLabelForEdit(view.runs, view.text, span[0]);
  if (!label || script.reader.visualCells(beat).length !== 1) return null;
  const from = nativeStoredOffset(view, label.from), to = nativeStoredOffset(view, label.to);
  if (to - from !== label.to - label.from) return null;
  const { text, start } = live, delimiter = sourceAt(text, start + to - 1);
  if (!delimiter || newLabels.get(script.doc)?.has(delimiter)) return null;
  const { readers } = nativeRegistryProduction(script.reader.rows());
  const id = planBrollAnchorsInState(script.reader.document(), readers)[brollLineKey(beat, label.ordinal)];
  if (!id || !script.roots.shots.has(id)) {
    noteNewLabel(script.doc, delimiter);
    return null;
  }
  const source = nativeBrollMarkerAt(live.items, to - 1) ?? delimiter;
  const prepared = prepareNativeRuns([{ atom: "broll", id, text: label.label, marks: label.marks }])?.[0];
  if (!prepared) return null;
  return { at: start + from, write() {
    text.insertEmbed(start + from, { k: id, label: label.label, [NATIVE_BROLL_SOURCE]: source, [NATIVE_BROLL_EDIT]: true }, prepared.plain);
    text.delete(start + from + 1, to - from);
    return from + 1 - to;
  } };
}
