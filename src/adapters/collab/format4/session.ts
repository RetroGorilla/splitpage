import * as Y from "yjs";
import { trackNativeChanges } from "../native/shot-undo.ts";
import { createFormat4Doc } from "./runtime.ts";
import type { Format4Doc } from "./runtime.ts";
import { declareFormat4Roots, FORMAT4_VERSION } from "./roots.ts";
import { strandIndex } from "./strand-spans.ts";
import { orderIndex } from "./order.ts";
import { galleryIndex } from "./gallery.ts";
import { history, LOCAL, ALLOC } from "./undo-guard.ts";

export interface Format4Session {
  doc: Format4Doc;
  roots: ReturnType<typeof declareFormat4Roots>;
  spans: ReturnType<typeof strandIndex>;
  visualId: (text: Y.Text) => string | undefined;
  order: ReturnType<typeof orderIndex>;
  gallery: ReturnType<typeof galleryIndex>;
  // why: scripts shared by older versions still store where a linked file is, which only a solo script may show
  showsPlaces: boolean;
  undoManager: Y.UndoManager;
  untouched: Map<string, { raw: string; canonical: string; keepForUndo?: boolean }>;
  rescueCounter: number;
  stopCapturing: () => void;
  undo: () => ReturnType<typeof history>;
  redo: () => ReturnType<typeof history>;
}
export function createFormat4Session(bytes?: Uint8Array | null, clientId?: number): Format4Session {
  const doc = createFormat4Doc(clientId);
  const roots = declareFormat4Roots(doc);
  if (bytes) Y.applyUpdate(doc, bytes);
  else doc.transact(() => {
    roots.meta.set("format", FORMAT4_VERSION);
    roots.meta.set("generation", crypto.randomUUID());
  }, ALLOC);
  if (roots.meta.get("format") !== FORMAT4_VERSION) {
    doc.destroy();
    throw new Error("Expected Format 4");
  }

  return attachFormat4Session(doc, roots);
}

export function attachFormat4Session(
  doc: Format4Doc,
  roots: Format4Session["roots"],
): Format4Session {
  const { meta, fields, order, narration, visuals, headings, comments, replies, people, tags, shots, packaging } = roots;
  const undoManager = trackNativeChanges(doc, roots, [
    meta, fields, order, narration, visuals, headings, comments, replies, people, tags, shots, packaging
  ], LOCAL);
  const spans = strandIndex(roots.narration);
  const visualIds = new WeakMap<Y.Text, string>();
  function indexVisual(id: string) {
    const text = roots.visuals.get(id);
    if (text) visualIds.set(text, id);
  }
  for (const id of roots.visuals.keys()) indexVisual(id);
  roots.visuals.observe(event => {
    for (const id of event.changes.keys.keys()) indexVisual(id);
  });
  const s: Format4Session = {
    doc,
    roots,
    spans,
    visualId: text => visualIds.get(text),
    order: orderIndex(roots.order, spans),
    gallery: galleryIndex(roots.fields, () => s.showsPlaces),
    showsPlaces: false,
    undoManager,
    untouched: new Map(),
    rescueCounter: 0,
    stopCapturing: () => undoManager.stopCapturing(),
    undo: () => history(s, "undo"),
    redo: () => history(s, "redo"),
  };
  return s;
}
