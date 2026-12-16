import * as Y from "yjs";
import { openFormat4LiveSession } from "../format4/live-session.ts";
import { declareFormat4Roots, FORMAT4_VERSION } from "../format4/roots.ts";
import { useNativeWriterClientId } from "./client-id.ts";
import { resolveNativeSizeOptions } from "./size.ts";
import { declareNativeRoots } from "./roots.ts";
import { openLegacySession } from "./editing-session.ts";
import type { NativeSessionOptions, NativeSessionSource } from "./editing-session.ts";

function applyStoredState(doc: Y.Doc, bytes: Uint8Array): void {
  Y.applyUpdate(doc, bytes);
  if (!Y.snapshotContainsUpdate(Y.snapshot(doc), bytes)) {
    throw new Error("The stored state is missing a Yjs update");
  }
}

export function hasNativeFormat(bytes: Uint8Array): boolean {
  const doc = new Y.Doc();
  try {
    const meta = doc.getMap("meta");
    applyStoredState(doc, bytes);
    return typeof meta.get("format") === "number" && meta.get("title") instanceof Y.Text
      && (meta.get("format") === FORMAT4_VERSION || doc.getMap("births").size > 0);
  } catch {
    return false;
  } finally { doc.destroy(); }
}

export function openNativeSession(source: NativeSessionSource, options: NativeSessionOptions): ReturnType<typeof openFormat4LiveSession> {
  resolveNativeSizeOptions(options);
  const doc = new Y.Doc({ gc: false });
  try {
    useNativeWriterClientId(doc);
    if ("state" in source) {
      declareNativeRoots(doc);
      const roots = declareFormat4Roots(doc);
      if (source.kind === "stored-script") applyStoredState(doc, source.state);
      else Y.applyUpdate(doc, source.state);
      if (roots.meta.get("format") === FORMAT4_VERSION) return openFormat4LiveSession({ kind: "loaded", doc }, options);
    }
    return openLegacySession(doc, source, options);
  } catch (error) {
    doc.destroy();
    throw error;
  }
}
