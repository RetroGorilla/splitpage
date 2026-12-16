import { createFormat4Doc, trackFormat4Changes } from "../native/format4-runtime.ts";
import type { Format4Doc } from "../native/format4-runtime.ts";
import { declareFormat4Roots, FORMAT4_VERSION } from "./roots.ts";
import { strandIndex } from "./strand-spans.ts";
import { orderIndex } from "./order.ts";
import { galleryIndex } from "./gallery.ts";
import { history, LOCAL, ALLOC } from "./undo-guard.ts";

export interface Format4Session {
  doc: Format4Doc;
  roots: ReturnType<typeof declareFormat4Roots>;
  spans: ReturnType<typeof strandIndex>;
  order: ReturnType<typeof orderIndex>;
  gallery: ReturnType<typeof galleryIndex>;
  undoManager: ReturnType<typeof trackFormat4Changes>;
  rescueCounter: number;
  undo: () => ReturnType<typeof history>;
  redo: () => ReturnType<typeof history>;
}
export function createFormat4Session(bytes?: Uint8Array | null, clientId?: number): Format4Session {
  const doc = createFormat4Doc(clientId);
  const roots = declareFormat4Roots(doc);
  const undoManager = trackFormat4Changes(doc, bytes, LOCAL);
  if (!bytes) doc.transact(() => roots.meta.set("format", FORMAT4_VERSION), ALLOC);
  if (roots.meta.get("format") !== FORMAT4_VERSION) {
    doc.destroy();
    throw new Error("Expected Format 4");
  }

  return attachFormat4Session(doc, roots, undoManager);
}

export function attachFormat4Session(
  doc: Format4Doc,
  roots: Format4Session["roots"],
  undoManager: Format4Session["undoManager"],
): Format4Session {
  const spans = strandIndex(roots.narration);
  const s: Format4Session = {
    doc,
    roots,
    spans,
    order: orderIndex(roots.order, spans),
    gallery: galleryIndex(roots.fields),
    undoManager,
    rescueCounter: 0,
    undo: () => history(s, "undo"),
    redo: () => history(s, "redo"),
  };
  return s;
}
