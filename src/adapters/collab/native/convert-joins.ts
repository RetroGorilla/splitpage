import * as Y from "yjs";
import { nativeHistoryOutline } from "./pending-edits.ts";
import { readNativeOnce } from "./reader.ts";
import { NATIVE_JOIN_FORMAT } from "./roots.ts";
import type { NativeRoots } from "./roots.ts";

function project(roots: NativeRoots) {
  const format = roots.meta.get("format");
  if ((format !== 1 && format !== 2 && format !== NATIVE_JOIN_FORMAT) || !roots.births.size ||
      !(roots.meta.get("title") instanceof Y.Text)) throw new Error("Incomplete or unexpected script format");
  return readNativeOnce(roots, reader => {
    const document = reader.document();
    if (!document.docId) throw new Error("Missing script identity");
    const problems = reader.problems();
    if (problems.some(({ kind }) => ["bad-value", "bad-key", "no-text", "no-segment", "no-order", "unknown-embed",
      "missing-beat-record", "missing-visual", "missing-heading-record", "missing-name"].includes(kind))) {
      throw new Error("Incomplete or malformed script records");
    }
    return { document, rows: reader.rows(), outline: nativeHistoryOutline(reader), pictures: reader.pictureReferences(), problems };
  });
}

export function validateJoinUpgradeSource(roots: NativeRoots) {
  return project(roots).problems;
}

export function sameBytes(left: Uint8Array, right: Uint8Array) {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}
