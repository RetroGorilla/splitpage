import * as Y from "yjs";
import { joinGeneration } from "../../../../shared/collaboration-schema.ts";
import { validateJoinUpgradeSource } from "../native/convert-joins.ts";
import { declareNativeRoots } from "../native/roots.ts";
import type { NativeRoots } from "../native/roots.ts";
import { readNativeOnce } from "../native/reader.ts";
import { declareFormat4Roots, FORMAT4_VERSION } from "./roots.ts";

function load(doc: Y.Doc, bytes: Uint8Array) {
  Y.applyUpdate(doc, bytes);
  if (!Y.snapshotContainsUpdate(Y.snapshot(doc), bytes)) throw new Error("Incomplete script");
}

export function withNativeSource<T>(bytes: Uint8Array, read: (doc: Y.Doc, roots: NativeRoots) => T, returning = false): T {
  const doc = new Y.Doc({ gc: false });
  try {
    const roots = declareNativeRoots(doc);
    load(doc, bytes);
    if (roots.meta.has("conversionId")) throw new Error("Already converted");
    const problems = validateJoinUpgradeSource(roots);
    if (!returning && problems.some(problem => problem.kind === "hidden-units")) throw new Error("Malformed native cell");
    const title = roots.meta.get("title") as Y.Text;
    if (title.toDelta().some((item: { insert: unknown }) => typeof item.insert !== "string")) {
      throw new Error("Malformed native title");
    }
    return read(doc, roots);
  } finally { doc.destroy(); }
}

export function conversionMetadata(doc: Y.Doc, bytes: Uint8Array) {
  return {
    conversionId: crypto.randomUUID(),
    generation: crypto.randomUUID(),
    sourceFormat: doc.getMap("meta").get("format"),
    sourceStateVector: Y.encodeStateVector(doc),
    sourceBaseline: Uint8Array.from(bytes),
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((byte, i) => b[i] === byte);
}

function covered(base: Y.Doc, local: Y.Doc, device: Uint8Array) {
  if (!Y.snapshotContainsUpdate(Y.snapshot(base), device)) return false;
  // why: Two offline writers can reuse a client clock. Compare the actual content at the device's cut.
  const cut = new Y.Doc({ gc: false });
  try {
    declareNativeRoots(cut);
    Y.createDocFromSnapshot(base, Y.snapshot(local), cut);
    return sameBytes(Y.encodeStateAsUpdate(cut), Y.encodeStateAsUpdate(local));
  } catch {
    return false;
  } finally { cut.destroy(); }
}

export function returningNativeCopyToFormat4(converted: Uint8Array, device: Uint8Array) {
  const current = new Y.Doc(), invalid = { kind: "invalid" } as const;
  try {
    const { meta } = declareFormat4Roots(current);
    load(current, converted);
    const baseline = meta.get("sourceBaseline"), vector = meta.get("sourceStateVector");
    if (meta.get("format") !== FORMAT4_VERSION || !(meta.get("title") instanceof Y.Text) ||
        !joinGeneration(meta.get("conversionId")) || !joinGeneration(meta.get("generation")) ||
        !(baseline instanceof Uint8Array) || !(vector instanceof Uint8Array)) return invalid;
    return withNativeSource(baseline, (base, source) => {
      if (source.meta.get("format") !== meta.get("sourceFormat") || !sameBytes(vector, Y.encodeStateVector(base)) ||
          source.meta.get("docId") !== meta.get("docId")) return invalid;
      return withNativeSource(device, (local, older) => {
        if (source.meta.get("docId") !== older.meta.get("docId") ||
            ![...older.births.keys()].some(id => source.births.has(id))) return invalid;
        if (covered(base, local, device)) return { kind: "covered" } as const;
        const saved = readNativeOnce(older, reader => reader.document());
        const copy: Partial<typeof saved> = { ...saved };
        delete copy.docId;
        return { kind: "recovery", original: Uint8Array.from(device), file: JSON.stringify(copy, null, 2) } as const;
      }, true);
    });
  } catch {
    return invalid;
  } finally { current.destroy(); }
}
