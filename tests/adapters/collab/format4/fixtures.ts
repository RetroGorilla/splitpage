import assert from "node:assert/strict";
import * as Y from "yjs";
import * as f from "../../../../src/adapters/collab/format4/index.ts";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { allocate } from "../../../../src/adapters/collab/format4/commands.ts";
import { beatKey, headingKey } from "../../../../src/adapters/collab/format4/order.ts";
import { get, visible } from "../../../../src/adapters/collab/format4/reader.ts";
import { partition, put, size } from "../../../../src/adapters/collab/format4/strand-spans.ts";
import { structure } from "../../../../src/adapters/collab/format4/undo-guard.ts";

const set = (s: f.Format4Session, key: string, value: unknown) => { s.roots.fields.set(key, value); };
function rescue(s: f.Format4Session, id: string) {
  if (get(s, beatKey(id), "removed")) set(s, beatKey(id) + "/removed", false);
}

export function assignVisual(s: f.Format4Session, id: string, from: number, to: number, label: string, newId: () => string) {
  const slot = s.order.winner.get(beatKey(id)), row = f.readSingleBeat(s, id), spans = s.spans.get(id), length = size(spans);
  assert(slot && row);
  if (!from && to === length) return structure(s, () => {
    const visual = s.roots.visuals.get(id);
    assert(visual);
    if (visual.length) visual.delete(0, visual.length);
    put(visual, 0, label);
    rescue(s, id);
  });
  const chosen = newId(), ids = [chosen], cuts: { offset: number; id: string }[] = [];
  if (from) cuts.push({ offset: from, id: chosen });
  if (to < length) {
    const tail = from ? newId() : id;
    if (from) ids.push(tail);
    cuts.push({ offset: to, id: tail });
  }
  allocate(s, { index: slot.index + Number(from > 0) }, ids, false, slot);
  return structure(s, () => {
    partition(spans, from ? id : chosen, cuts);
    if (!from && row.paraStart) {
      set(s, beatKey(chosen) + "/paraStart", true);
      set(s, beatKey(id) + "/paraStart", false);
    }
    const visual = s.roots.visuals.get(chosen);
    assert(visual);
    put(visual, 0, label);
    for (const key of [id, ...ids]) rescue(s, key);
  });
}

export function renameHeading(s: f.Format4Session, id: string, name: string) {
  const heading = s.roots.headings.get(id);
  if (!heading || !visible(s, headingKey(id)) || heading.toString() === name) return false;
  return structure(s, () => {
    heading.delete(0, heading.length);
    put(heading, 0, name);
  });
}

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
