import assert from "node:assert/strict";
import * as Y from "yjs";
import * as f from "../../../../src/adapters/collab/format4/index.ts";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";

export function openLive(state: Uint8Array, client: number) {
  const session = openFormat4LiveSession({ kind: "state", state }, { actor: "Ann", sanitize: value => String(value), noticeJournal: true });
  session.ydoc.clientID = client;
  return session;
}
export function seed(words = ["abc", "defghi"], apart = false) {
  const s = f.createFormat4Session(null, 1001);
  let previous = "";
  for (const [i, word] of words.entries()) {
    const id = String.fromCharCode(65 + i);
    assert(
      !previous || apart ? f.createBeat(s, id) : f.splitBeat(s, previous, words[i - 1]?.length ?? 0, id),
    );
    if (word) assert(f.insertText(s, id, 0, word));
    previous = id;
  }
  const bytes = Y.encodeStateAsUpdate(s.doc);
  s.doc.destroy();
  return bytes;
}
export function pair(bytes = seed(), client = 1) {
  return [f.createFormat4Session(bytes, client), f.createFormat4Session(bytes, 3 - client)] as const;
}
export function beats(s: f.Format4Session) {
  return f.readRows(s).filter((row) => row.kind === "beat");
}
function snapshot(s: f.Format4Session) {
  return [
    f.readRows(s),
    s.roots.order.toArray(),
    [...s.roots.fields].sort(),
    beats(s).map((r) => [f.runs(s, r.id), f.runs(s, r.id, "visual")]),
  ];
}
export function sync(a: f.Format4Session, b: f.Format4Session) {
  const left = Y.encodeStateAsUpdate(a.doc);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, left);
  const live = snapshot(a);
  assert.deepEqual(snapshot(b), live, "divergence");
  const fresh = f.createFormat4Session(Y.encodeStateAsUpdate(a.doc), 9999);
  try {
    assert.deepEqual(snapshot(fresh), live, "reopen");
  } finally {
    fresh.doc.destroy();
  }
  return beats(a);
}
