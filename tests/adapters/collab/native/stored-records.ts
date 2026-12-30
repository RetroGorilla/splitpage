import assert from "node:assert/strict";
import * as Y from "yjs";
import { nativeRankBetween } from "../../../../src/adapters/collab/native/rank.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";

type Item = { readonly insert: unknown };

export function storedText(record: Y.Map<unknown> | undefined): Y.Text {
  const text: unknown = record?.get("text");
  assert.ok(text instanceof Y.Text);
  return text;
}

export function storedBeatId(marker: unknown): string | null {
  if (!marker || typeof marker !== "object" || !("b" in marker)) return null;
  return typeof marker.b === "string" ? marker.b : null;
}

function rankBefore(copy: NativeScript, rank: string): string {
  const ranks = [...copy.roots.beats.values(), ...copy.roots.headings.values()].map(record => record.get("rank"))
    .filter((other): other is string => typeof other === "string" && other < rank).sort();
  return nativeRankBetween(ranks.at(-1) ?? null, rank);
}

export function storeHeading(copy: NativeScript, beat: string, id: string, name: string, rank?: string): string {
  const { roots } = copy, own: unknown = roots.beats.get(beat)?.get("rank");
  const placed = rank ?? rankBefore(copy, typeof own === "string" ? own : assert.fail("no rank on " + beat));
  copy.doc.transact(() => {
    const record = new Y.Map<unknown>(), cell = new Y.Text();
    roots.headings.set(id, record);
    record.set("rank", placed);
    roots.names.set(id, cell);
    cell.insert(0, name, {});
    for (const [key, segment] of roots.segments) {
      if (storedBeatId(segment.get("head")) === beat) {
        const heading = new Y.Map<unknown>();
        roots.segments.set("h:" + id, heading);
        heading.set("head", { h: id });
        heading.set("text", new Y.Text());
        roots.order.insert(roots.order.toArray().indexOf(key), ["h:" + id]);
        return;
      }
      let at = 0;
      for (const { insert } of storedText(segment).toDelta() as Item[]) {
        if (storedBeatId(insert) === beat) { storedText(segment).insertEmbed(at, { h: id }, {}); return; }
        at += typeof insert === "string" ? insert.length : 1;
      }
    }
    assert.fail("no place for " + beat);
  }, copy.origin);
  return placed;
}

export function storeHeadingRemoved(copy: NativeScript, id: string, removed: boolean): void {
  const record = copy.roots.headings.get(id);
  assert.ok(record);
  copy.doc.transact(() => { if (removed) record.set("removed", true); else record.delete("removed"); }, copy.origin);
}

export function storeJoin(copy: NativeScript, lower: string, into: string, glue: string): void {
  const record = copy.roots.beats.get(lower);
  assert.ok(record);
  copy.doc.transact(() => { record.set("joined", { into, glue }); }, copy.origin);
}

export function storeCut(copy: NativeScript, ids: readonly string[]): void {
  copy.doc.transact(() => {
    for (const record of copy.roots.segments.values()) {
      const text = storedText(record), head = storedBeatId(record.get("head"));
      const spans = [{ id: head, start: 0, end: 0 }];
      let at = 0;
      for (const { insert } of text.toDelta() as Item[]) {
        const from = at;
        at += typeof insert === "string" ? insert.length : 1;
        if (storedBeatId(insert)) spans.push({ id: storedBeatId(insert), start: from, end: at });
        const span = spans.at(-1);
        if (span) span.end = at;
      }
      for (const span of spans.toReversed()) {
        if (span.id && ids.includes(span.id) && span.end > span.start) text.delete(span.start, span.end - span.start);
      }
      if (head && ids.includes(head)) record.delete("head");
    }
  }, copy.origin);
}
