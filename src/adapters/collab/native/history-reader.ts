import type * as Y from "yjs";
import { liveReader } from "../format4/live-reader.ts";
import { declareFormat4Roots, FORMAT4_VERSION } from "../format4/roots.ts";
import { attachFormat4Session } from "../format4/session.ts";
import { readNativeOnce } from "./reader.ts";
import type { NativeScriptReader } from "./reader.ts";
import { declareNativeRoots, readableNativeFormat } from "./roots.ts";
import type { StrandEditingScript } from "./script.ts";

export function declareHistoryRoots(doc: Y.Doc) {
  declareNativeRoots(doc);
  declareFormat4Roots(doc);
}

export function readHistoryCut<T>(doc: Y.Doc, read: (reader: NativeScriptReader | StrandEditingScript["reader"]) => T): T {
  const format = doc.getMap("meta").get("format");
  if (format === FORMAT4_VERSION) {
    const session = attachFormat4Session(doc, declareFormat4Roots(doc));
    try { return read(liveReader(session, () => doc.isDestroyed).reader); }
    finally { session.undoManager.destroy(); }
  }
  if (!readableNativeFormat(format)) throw new Error("Invalid shared version.");
  return readNativeOnce(declareNativeRoots(doc), read);
}
