import * as Y from "yjs";
import { nativeBrollUndoFilter } from "../native/broll-claims.ts";
import { nativeTagEntryUndoFilter } from "../native/registry-commands.ts";

export type Format4Doc = Y.Doc;
export type Format4Text = Y.Text;
export type Format4Map<T> = Y.Map<T>;
export type Format4Order = Y.Array<string>;

export function format4Extras(value: unknown): Record<string, unknown> {
  return value instanceof Y.Map ? value.toJSON() as Record<string, unknown>
    : typeof value === "string" ? JSON.parse(value) as Record<string, unknown> : {};
}

export function createFormat4Text(value?: string) {
  return new Y.Text(value);
}
export function createFormat4Doc(clientId?: number) {
  const doc = new Y.Doc({ gc: false });
  if (clientId != null) doc.clientID = clientId;
  return doc;
}
export function loadFormat4Update(doc: Y.Doc, bytes: Uint8Array) {
  Y.applyUpdate(doc, bytes);
}
export function trackFormat4Changes(doc: Y.Doc, scope: ConstructorParameters<typeof Y.UndoManager>[0], origin: unknown) {
  const allowsBrollUndo = nativeBrollUndoFilter(doc), allowsTagUndo = nativeTagEntryUndoFilter(doc);
  return new Y.UndoManager(scope, {
    trackedOrigins: new Set([origin]), captureTimeout: Infinity,
    deleteFilter: item => allowsBrollUndo(item) && allowsTagUndo(item)
  });
}
export function copyBounds(text: Y.Text, start: number, end: number) {
  return {
    start: Y.createRelativePositionFromTypeIndex(text, start),
    end: Y.createRelativePositionFromTypeIndex(text, end, -1),
  };
}
export function localCopyOffset(
  doc: Y.Doc,
  text: Y.Text,
  bounds: ReturnType<typeof copyBounds>,
  length: number,
) {
  const a = Y.createAbsolutePositionFromRelativePosition(bounds.start, doc);
  const b = Y.createAbsolutePositionFromRelativePosition(bounds.end, doc);
  if (a?.type !== text || b?.type !== text || b.index - a.index !== length) return null;
  // why: Replacing an interior character with identical peer text survives both length and content checks.
  let at = 0;
  for (const item of Y.getTypeChildren(text)) {
    if (item.deleted || !item.countable) continue;
    at += item.length;
    if (at > a.index && item.id.client !== doc.clientID) return null;
    if (at >= b.index) break;
  }

  return a.index;
}
