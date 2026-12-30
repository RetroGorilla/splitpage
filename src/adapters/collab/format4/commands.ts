import * as Y from "yjs";
import { writeGallery } from "./gallery.ts";
import type { Format4Text } from "./runtime.ts";
import { foldGallerySlots, galleryJoinRefusal } from "../../../core/document/gallery.ts";
import type { Slot } from "../../../core/document/gallery.ts";
import { OPENING_SCENE_NAME } from "../../../core/document/scenes.ts";
import type { NativeDeltaItem } from "../native/inline.ts";
import { ROW_STATUS_IDS } from "../../../core/document/timing.ts";
import { nativeItemLength, nativeJoinedKeys, nativeTextAllowed } from "../native/inline.ts";
import { beatKey, headingKey, orderEntry } from "./order.ts";
import { encodeNativeValue, nativeFieldKey, nativeWellFormed } from "../native/values.ts";
import { get, visible, readSingleBeat, runs } from "./reader.ts";
import type { Format4Field } from "./reader.ts";
import type { Format4Session } from "./session.ts";
import { size, delta, locate, validCut, range, partition, put, copy } from "./strand-spans.ts";
import type { StrandSpan } from "./strand-spans.ts";
import { ALLOC, LOCAL, structure, sliceGuard } from "./undo-guard.ts";
import type { CopyGuard } from "./undo-guard.ts";
import { commentUnitSpans, recordCommentCopy } from "./comment-copies.ts";
function visual(s: Format4Session, id: string) {
  const text = s.roots.visuals.get(id);
  if (!text) throw new Error("Missing visual");
  return text;
}
function lastSpan(spans: StrandSpan[]) {
  const span = spans.at(-1);
  if (!span) throw new Error("Missing strand");
  return span;
}
const set = (s: Format4Session, id: string, key: string, value: unknown) => {
  if (get(s, id, key) !== value) s.roots.fields.set(id + "/" + key, value);
};
function rescue(s: Format4Session, beat: string) {
  const id = beatKey(beat);
  if (get(s, id, "removed")) set(s, id, "removed", false);
}
export function addGallery(s: Format4Session, id: string, key: string, item: Slot) {
  if (!readSingleBeat(s, id) || !nativeWellFormed(key) || !key || s.roots.fields.has(key + "/ref")) return false;
  return structure(s, () => {
    writeGallery(s.roots.fields, key, id, (s.gallery(id).at(-1)?.rank ?? -1) + 1, item);
    rescue(s, id);
  });
}
function insertion(s: Format4Session, rows: string[], end: number, moving = new Set<string>()) {
  const { winner } = s.order;
  let index = s.roots.order.length;
  for (const key of rows.slice(end)) {
    if (!moving.has(key)) index = Math.min(index, winner.get(key)?.index ?? index);
  }
  // why: A new run divides concurrent cuts. Keep earlier cuts on the left even when stored after the target.
  const preceding: string[] = [];
  for (const key of rows.slice(0, end)) {
    const slot = winner.get(key);
    if (slot && slot.index > index && !moving.has(key)) preceding.push(orderEntry(key, slot.count, slot.runId));
  }
  return { index, preceding };
}
export function beforeBlock(s: Format4Session, before: string | null) {
  if (before === null) return { index: s.roots.order.length, preceding: [] };
  const rows = [...s.order.ids()].filter(key => visible(s, key));
  return insertion(s, rows, rows.indexOf(before));
}
// why: Write lists only the scenes it shows, so a beat it puts at a scene's end must not land in a hidden one below
export function aboveHiddenScenes(s: Format4Session, before: string | null, listed: ReadonlySet<string>,
  leaving: ReadonlySet<string>) {
  if (before?.startsWith("b:")) return before;
  const keys = [...s.order.ids()];
  let target = before;
  for (let i = (before === null ? keys.length : keys.indexOf(before)) - 1; i >= 0; i--) {
    const key = keys[i] as string;
    if (!visible(s, key) || leaving.has(key)) continue;
    if (key.startsWith("b:") || listed.has(key)) break;
    target = key;
  }
  return target;
}
export function allocate(
  s: Format4Session,
  { index, preceding = [] }: { index: number; preceding?: string[] },
  ids: string[],
  roll = false,
  parent?: { count: number; runId: string },
) {
  s.doc.transact(() => {
    for (const id of ids) {
      s.roots.visuals.set(id, new Y.Text());
      set(s, beatKey(id), "removed", true);
      if (roll) {
        const text = new Y.Text();
        s.roots.narration.set("roll/" + id, text);
        text.insertEmbed(0, { b: id }, {});
      }
    }
    s.roots.order.insert(
      index,
      [...preceding, ...ids.map(id => orderEntry(beatKey(id), parent?.count, parent?.runId))],
    );
  }, ALLOC);
}
function materialize(s: Format4Session, id: string): StrandSpan[] {
  let key;
  do key = "rescue" + s.doc.clientID + "-" + ++s.rescueCounter + "/" + id;
  while (s.roots.narration.has(key));
  const text = new Y.Text();
  s.doc.transact(() => s.roots.narration.set(key, text), ALLOC);
  return [{ text, key, id, start: 1, end: 1, marker: 0, delta: [] }];
}
// why: a join that meets a co-writer's edit in the lower Visual keeps that beat without any narration text to anchor in
export function mendNarration(s: Format4Session, id: string) {
  if (!visible(s, beatKey(id)) || s.spans.get(id).length) return;
  s.doc.transact(() => lastSpan(materialize(s, id)).text.insertEmbed(0, { b: id }, {}), ALLOC);
}
function edit(
  s: Format4Session,
  id: string,
  index: number,
  length: number,
  field: Format4Field,
  fn: (text: Format4Text, at: number, n: number) => void,
) {
  if (!Number.isInteger(index) || index < 0 || !Number.isInteger(length) || length < 0) return false;
  const v = s.roots.visuals.get(id);
  if (!v || !visible(s, beatKey(id))) return false;
  let spans = field === "visual" ? [{ text: v, start: 0, end: v.length }] : s.spans.get(id);
  const total = size(spans);
  if (index + length > total) return false;
  if ((index > 0 && index < total) || (length > 0 && index + length < total)) {
    const ops = runs(s, id, field);
    if (!validCut(ops, index) || !validCut(ops, index + length)) return false;
  }
  const missing = !spans.length;
  if (missing) spans = materialize(s, id);
  s.doc.transact(() => {
    if (missing) locate(spans, 0).text.insertEmbed(0, { b: id }, {});
    if (length) range(spans, index, length, fn);
    else {
      const { text, at } = locate(spans, index);
      fn(text, at, 0);
    }
    rescue(s, id);
  }, LOCAL);
  return true;
}
export function insertText(
  s: Format4Session,
  id: string,
  index: number,
  value: NativeDeltaItem["insert"],
  attrs: NativeDeltaItem["attributes"] = {},
  field: Format4Field = "narration",
) {
  if (!value) return false;
  return edit(s, id, index, 0, field, (t, i) => put(t, i, value, attrs));
}
export function deleteText(
  s: Format4Session,
  id: string,
  index: number,
  len: number,
  field: Format4Field = "narration",
) {
  return len > 0 && edit(s, id, index, len, field, (t, i, n) => t.delete(i, n));
}
export function formatRange(
  s: Format4Session,
  id: string,
  index: number,
  len: number,
  attrs: Record<string, unknown>,
  field: Format4Field = "narration",
) {
  return len > 0 && edit(s, id, index, len, field, (t, i, n) => t.format(i, n, { ...attrs }));
}
function freshId(s: Format4Session, id: string) {
  return !!id && nativeWellFormed(id) && !s.roots.visuals.has(id);
}
export function splitBeat(s: Format4Session, id: string, at: number, next: string, para = false, until = at, status?: string) {
  const slot = s.order.winner.get(beatKey(id));
  let spans = s.spans.get(id);
  if (
    !slot ||
    !readSingleBeat(s, id) ||
    !freshId(s, next) ||
    !Number.isInteger(at) ||
    at < 0 ||
    !Number.isInteger(until) || until < at || until > size(spans) || !validCut(delta(spans), until) ||
    !validCut(delta(spans), at)
  )
    return false;
  const missing = !spans.length;
  if (missing) spans = materialize(s, id);
  const last = lastSpan(spans);
  const roll = at === size(spans) && last.end === last.text.length && s.spans.count(last.key) >= 60;
  if (roll) {
    const rows = [...s.order.ids()].filter(key => visible(s, key));
    allocate(s, insertion(s, rows, rows.indexOf(beatKey(id)) + 1), [next], true, slot);
  } else allocate(s, { index: slot.index + 1 }, [next], false, slot);
  return structure(s, () => {
    if (missing) last.text.insertEmbed(0, { b: id }, {});
    if (until > at) range(spans, at, until - at, (text, start, length) => text.delete(start, length));
    if (!roll) partition(spans, id, [{ offset: at, id: next }]);
    if (status) set(s, beatKey(next), "status", status);
    if (para) set(s, beatKey(next), "paraStart", true);
    rescue(s, id);
    rescue(s, next);
  });
}
function sharedGlueMarks(a: readonly StrandSpan[], b: readonly StrandSpan[]): NativeDeltaItem["attributes"] {
  const before = delta(a).at(-1)?.attributes ?? {}, after = delta(b)[0]?.attributes ?? {};
  return Object.fromEntries(Object.entries(before).filter(([key, value]) =>
    value === true && after[key] === true && (key === "dir" || key.startsWith("c:") || key.startsWith("l:"))));
}
function continueTags(text: Format4Text, at: number, items: readonly NativeDeltaItem[], keys: ReadonlyMap<string, string>) {
  for (const item of items) {
    const attributes = item.attributes ?? {}, length = nativeItemLength(item);
    const moved = [...keys].filter(([from]) => attributes[from] === true);
    if (moved.length) text.format(at, length, Object.fromEntries(moved.flatMap(([from, to]) => [[from, null], [to, true]])));
    at += length;
  }
}
export function joinBeats(s: Format4Session, upper: string, lower: string, glue = "") {
  const rows = [...s.order.ids()].filter((id) => visible(s, id)),
    i = rows.indexOf(beatKey(upper));
  if (
    !nativeTextAllowed(glue) ||
    i < 0 ||
    rows[i + 1] !== beatKey(lower) ||
    !readSingleBeat(s, upper) ||
    !readSingleBeat(s, lower)
  )
    return false;
  const items = s.gallery(lower),
    pictures = s.gallery(upper);
  const status = get(s, beatKey(lower), "status");
  const upperStatus = get(s, beatKey(upper), "status");
  const higher = ROW_STATUS_IDS.findIndex((id) => id === status) > ROW_STATUS_IDS.findIndex((id) => id === upperStatus);
  if (galleryJoinRefusal(foldGallerySlots([...pictures, ...items].map((e) => e.item)))) return false;
  let a = s.spans.get(upper);
  const b = s.spans.get(lower),
    v = visual(s, upper),
    w = visual(s, lower);
  const missing = !a.length;
  if (missing) a = materialize(s, upper);
  const last = lastSpan(a);
  let edge = last.end;
  const adjacent = b.every((p) => {
    const match = p.text === last.text && p.marker === edge;
    edge = p.end;
    return match;
  });
  const glueMarks = sharedGlueMarks(a, b), guard: CopyGuard = { undo: [], redo: [] };
  const continued = glue ? new Map<string, string>() : nativeJoinedKeys(delta(a), delta(b));
  const narrationCopy = adjacent ? [] : b.flatMap(p => commentUnitSpans(p.text, p.start, p.end));
  const visualCopy = commentUnitSpans(w, 0, w.length);
  if (!adjacent) for (const p of b) if (p.end > p.start) guard.redo.push(sliceGuard(p.text, p.start, p.end));
  if (w.length) guard.redo.push(sliceGuard(w, 0, w.length));
  return structure(
    s,
    () => {
      if (missing) last.text.insertEmbed(0, { b: upper }, {});
      if (adjacent) {
        for (const p of b.slice().reverse()) p.text.delete(p.marker, 1);
        put(last.text, last.end, glue, glueMarks);
        continueTags(last.text, last.end + glue.length, delta(b), continued);
        recordCommentCopy(s, lower, upper, "narration", [], last.text, last.end, last.end);
      } else {
        let end = last.end;
        range(b, 0, size(b), (t, start, n) => {
          if (t === last.text && start < last.end) end -= n;
          t.delete(start, n);
        });
        put(last.text, end, glue, glueMarks);
        const start = end + glue.length;
        copy(last.text, start, delta(b));
        continueTags(last.text, start, delta(b), continued);
        recordCommentCopy(s, lower, upper, "narration", narrationCopy, last.text, start, start + size(b));
        if (size(b)) guard.undo.push(sliceGuard(last.text, start, start + size(b)));
      }
      if (w.length) {
        if (v.length) v.insert(v.length, "\n", {});
        const start = v.length;
        copy(v, start, w.toDelta() as NativeDeltaItem[]);
        recordCommentCopy(s, lower, upper, "visual", visualCopy, v, start, v.length);
        guard.undo.push(sliceGuard(v, start, v.length));
        w.delete(0, w.length);
      }
      let rank = pictures.at(-1)?.rank ?? -1;
      for (const { key } of items) {
        set(s, key, "owner", upper);
        set(s, key, "rank", ++rank);
      }
      if (higher) set(s, beatKey(upper), "status", status);
      rescue(s, upper);
      set(s, beatKey(lower), "removed", true);
      const rowKey = nativeFieldKey("rowId");
      for (const record of s.roots.comments.values()) {
        if (record.get(rowKey) === encodeNativeValue(lower) &&
            record.get(nativeFieldKey("kind")) !== encodeNativeValue("conflict") &&
            record.get(nativeFieldKey("field")) !== encodeNativeValue("title")) {
          record.set(rowKey, encodeNativeValue(upper));
        }
      }
    },
    guard,
  );
}
export function deleteBeat(s: Format4Session, id: string, next?: string) {
  if ((next !== undefined && (!readSingleBeat(s, next) || next === id)) || !readSingleBeat(s, id))
    return false;
  const spans = s.spans.get(id),
    v = visual(s, id);
  return structure(s, () => {
    range(spans, 0, size(spans), (t, i, n) => t.delete(i, n));
    if (v.length) v.delete(0, v.length);
    for (const { key } of s.gallery(id)) s.roots.fields.delete(key + "/owner");
    set(s, beatKey(id), "removed", true);
    if (next) set(s, beatKey(next), "paraStart", true);
  });
}
type Block = string | { kind: "beat" | "heading"; id: string };
function blockKey(s: Format4Session, block: Block) {
  if (typeof block === "string") return s.roots.visuals.has(block) ? beatKey(block) : headingKey(block);
  return block.kind === "beat" ? beatKey(block.id) : headingKey(block.id);
}

export function moveBlocks(s: Format4Session, blocks: readonly Block[], target: Block | null, openingId?: string, includeArchived = false) {
  const ids = blocks.map(block => blockKey(s, block));
  const before = target === null ? null : blockKey(s, target);
  const { winner } = s.order;
  const moving = new Set(ids);
  if (
    !ids.length ||
    moving.size !== ids.length ||
    (before !== null && moving.has(before)) ||
    ids.some((id) => !visible(s, id, includeArchived)) ||
    (before !== null && !visible(s, before))
  )
    return false;
  const rows = [...s.order.ids()].filter((id) => visible(s, id, includeArchived));
  const beats = openingId === undefined && ids.every(id => id.startsWith("b:"));
  const filled = beats ? headingsWithBeats(rows) : new Set<string>();
  let end = openingId !== undefined && includeArchived ? 0 : before === null ? rows.length : rows.indexOf(before);
  // why: a heading left with no beats is not shown, so a drop at the next scene or the end lands above it, at the
  // end of the shown scene, rather than inside the hidden one
  for (let i = end - 1; beats && (before === null || before.startsWith("h:")) && i >= 0; i--) {
    const key = rows[i] as string;
    if (moving.has(key)) continue;
    if (!key.startsWith("h:") || filled.has(key)) break;
    end = i;
  }
  if (ids.every((id, i) => rows[end - ids.length + i] === id)) return false;
  const { index, preceding } = insertion(s, rows, end, moving);
  if (openingId !== undefined && !allocateHeading(s, openingId, OPENING_SCENE_NAME, index)) return false;
  const moved = ids.map(id => orderEntry(id, (winner.get(id)?.count ?? 0) + 1, crypto.randomUUID()));
  return structure(s, () => {
    s.roots.order.insert(index, [...preceding, ...moved]);
    if (openingId !== undefined) set(s, headingKey(openingId), "removed", false);
    for (const key of ids) if (key.startsWith("b:") && !get(s, key, "archived")) rescue(s, key.slice(2));
  });
}

function headingsWithBeats(rows: readonly string[]) {
  const filled = new Set<string>();
  let heading: string | null = null;
  for (const key of rows) {
    if (key.startsWith("h:")) heading = key;
    else if (heading) filled.add(heading);
  }
  return filled;
}

export function createBeat(s: Format4Session, id: string, target: Block | null = null) {
  const before = target === null ? null : blockKey(s, target);
  if (!freshId(s, id) || (before !== null && !visible(s, before))) return false;
  allocate(s, beforeBlock(s, before), [id], true);
  return structure(s, () => rescue(s, id));
}
export function createHeading(s: Format4Session, id: string, name: string, target: Block | null = null) {
  const before = target === null ? null : blockKey(s, target);
  if (before !== null && !visible(s, before)) return false;
  const { index, preceding } = beforeBlock(s, before);
  if (!allocateHeading(s, id, name, index, preceding)) return false;
  return structure(s, () => set(s, headingKey(id), "removed", false));
}
function allocateHeading(s: Format4Session, id: string, name: string, index: number, preceding: string[] = []) {
  if (!id || !nativeWellFormed(id) || s.roots.headings.has(id) || !nativeWellFormed(name)) return false;
  s.doc.transact(() => {
    s.roots.headings.set(id, new Y.Text(name));
    s.roots.order.insert(index, [...preceding, orderEntry(headingKey(id))]);
    set(s, headingKey(id), "removed", true);
  }, ALLOC);
  return true;
}
export function removeHeading(s: Format4Session, id: string, firstBeat?: string) {
  if (!s.roots.headings.has(id) || !visible(s, headingKey(id))) return false;
  const lower = lowerHiddenScenes(s, new Set([headingKey(id)]));
  return structure(s, () => {
    if (firstBeat) set(s, beatKey(firstBeat), "paraStart", true);
    lower();
    set(s, headingKey(id), "removed", true);
  });
}
// why: a scene whose beats are deleted or archived keeps its hidden heading for their return, and would take the
// beats of a heading removed below it, so it moves under those beats together with its own
export function lowerHiddenScenes(s: Format4Session, removed: ReadonlySet<string>, gone: ReadonlySet<string> = new Set(),
  filled: ReadonlySet<string> = new Set()) {
  const moves: { keys: string[]; before: string | null }[] = [];
  let run: string[] = [], end = 0, own = 0, waiting: string[] | null = null;
  for (const key of removed.size ? s.order.ids() : []) {
    const shown = visible(s, key) && !gone.has(key);
    if (removed.has(key)) {
      if (run.length) end = run.length;
      continue;
    }
    if (shown && key.startsWith("h:")) {
      if (waiting) moves.push({ keys: waiting, before: key });
      waiting = null;
      own = run.length;
      if (filled.has(key)) run = [];
      else run.push(key);
      if (!run.length) end = own = 0;
    } else if (shown) {
      if (end > own) waiting = run.slice(0, end);
      run = [];
      end = own = 0;
    } else if (run.length) run.push(key);
  }
  if (waiting) moves.push({ keys: waiting, before: null });
  const former = formerPlaces(s, new Set(moves.flatMap(move => move.keys)));
  return () => {
    // why: s.order still has the positions from before this edit, so the lowest scene moves before those above it
    for (const { keys, before } of moves.toReversed()) {
      const moving = new Set(keys), rows = [...s.order.ids()];
      const { index, preceding } = insertion(s, rows, before === null ? rows.length : rows.indexOf(before), moving);
      const moved = keys.flatMap(key =>
        [orderEntry(key, (s.order.winner.get(key)?.count ?? 0) + 1, crypto.randomUUID()), ...former.get(key) ?? []]);
      s.roots.order.insert(index, [...preceding, ...moved]);
    }
  };
}
// why: Undo of a move returns the beat to its former place, so a lowered scene takes the places its beats left along;
// a count below the next one leaves the beat where it is until then
function formerPlaces(s: Format4Session, lowered: ReadonlySet<string>) {
  const former = new Map<string, string[]>();
  let above: string | null = null;
  for (const { id, count, wins, next } of lowered.size ? s.order.places() : []) {
    if (wins && lowered.has(id)) above = id;
    else if (wins && id.startsWith("h:") && visible(s, id)) above = null;
    else if (above && next < Infinity && id.startsWith("b:") && !lowered.has(id)) {
      former.set(above, [...former.get(above) ?? [], orderEntry(id, (count + next) / 2, crypto.randomUUID())]);
    }
  }
  return former;
}
