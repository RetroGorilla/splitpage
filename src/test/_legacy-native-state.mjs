import { createNativeShareSnapshot } from "../adapters/collab/native/convert.ts";
import { scriptCellOf } from "../bootstrap/richtext.ts";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";

export function legacyNativeState(doc = currentDocument()) {
  return createNativeShareSnapshot(doc, { cells: scriptCellOf, creation: doc.docId, at: "2026-11-20", by: "Writer" });
}
