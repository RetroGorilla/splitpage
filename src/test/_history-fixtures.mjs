import { createHash } from "node:crypto";

export const DOC_A = "d" + "a".repeat(32);
export const DOC_B = "d" + "b".repeat(32);
export const DOC_C = "d" + "c".repeat(32);

export const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
export const meta = (id, atMs, over = {}) => ({ id, atMs, label: "L " + id, title: "T", ...over });
export const body = (tag, pad = 0) => JSON.stringify({ rows: [], tag, pad: "x".repeat(pad) });

export async function ids(store, docId) {
  return (await store.list(docId)).entries.map((m) => m.id);
}
