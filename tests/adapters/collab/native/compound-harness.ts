import assert from "node:assert/strict";
import * as Y from "yjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { sharedState } from "./helpers.ts";
import { noticeCopy, noticeDeliver } from "./notice-harness.ts";
import { structureScript } from "./structure-harness.ts";

type Copy = ReturnType<typeof noticeCopy>;

export function compoundSeed(narration: Record<string, string>, visual: Record<string, string> = {}): Uint8Array {
  return sharedState(structureScript(narration, visual));
}

// why: a new beat's empty cells go out before the edit, so what a co-writer can see is checked after every update
export function shownDuring(copy: Copy, write: () => void) {
  const watcher = noticeCopy(copy.encodeState(), 90), shown = [watcher.document()];
  const see = (update: Uint8Array) => {
    Y.applyUpdate(watcher.ydoc, update, "peer");
    const document = watcher.document();
    if (JSON.stringify(document) !== JSON.stringify(shown.at(-1))) shown.push(document);
  };
  copy.ydoc.on("update", see);
  try { write(); }
  finally { copy.ydoc.off("update", see); watcher.close(); }
  return shown;
}

export function settleCompound(first: Copy, second: Copy, expected: readonly string[]): void {
  noticeDeliver(first, second);
  noticeDeliver(second, first);
  const document = first.document();
  assert.deepEqual(second.document(), document);
  assert.deepEqual(document.rows.map(row => row.audioText ?? ""), expected, "issued narration");
  assert.deepEqual(migrateRows(structuredClone(document)), {
    ...document,
    rows: document.rows.map(row => ({
      imageRef: null, status: "todo", updatedAt: "", updatedBy: null, ...row,
      id: row.id === "~stray" ? "stray" : row.id
    }))
  });
}
