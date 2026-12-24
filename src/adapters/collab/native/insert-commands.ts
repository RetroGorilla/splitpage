import * as Y from "yjs";
import { normalizeBeatLength, rowStatusId } from "../../../core/document/timing.ts";
import { cellLength } from "../../../core/text/runs.ts";
import { nativeGalleryEncoder } from "./gallery-items.ts";
import { nativeBeatEntries } from "./convert.ts";
import { NATIVE_BROLL_SOURCE } from "./broll-claims.ts";
import { hasInlineJoins, writeBeatStart } from "./joined-text.ts";
import { SPLIT_FROM, rememberSplitSources } from "./join-separators.ts";
import { VISUAL_PREFIX, visualPrefixOf } from "./visual-prefix.ts";
import { NATIVE_BROLL_GAP, nativeCellView, nativeItemLength, prepareNativeRuns, writeNativeRuns } from "./inline.ts";
import type { NativeDeltaItem } from "./inline.ts";
import type { NativeSavedBeat } from "./pending-edits.ts";
import { isValidNativeRank, nativeEndBound, nativeRankBetween, NativeRankError } from "./rank.ts";
import type { NativeRankedBlock } from "./reader.ts";
import { copyRecordValue } from "./record-values.ts";
import { transactPreparedNativeCommand } from "./script.ts";
import type { NativeScript } from "./script.ts";
import { encodeNativeEditStamp, nativeAvailability, nativeFlowPieces, nativeSeparatorWrites, planNativeSeparatorEdit, writeNativeEditStamp } from "./text-commands.ts";
import type { NativeEditStamp, NativeLivePiece, NativeRefusal, NativeSeparatorEdits } from "./text-commands.ts";
import { decodeNativeValue, mintNativeId, nativeWellFormed, recordBag } from "./values.ts";

export type NativePutBackBeat = Pick<NativeSavedBeat, "id" | "placement" | "narration" | "visual" | "fields" | "records">;

export type NativePutBackOutcome =
  | { readonly kind: "written"; readonly created: string }
  | { readonly kind: "refused"; readonly reason: NativeRefusal | "stored" | "taken" };

function refused(reason: Extract<NativePutBackOutcome, { kind: "refused" }>["reason"]): NativePutBackOutcome {
  return Object.freeze({ kind: "refused", reason });
}

function prepare(saved: NativePutBackBeat, script: NativeScript) {
  try {
    const { id, placement, narration, visual, fields } = saved;
    const { scene, sceneOrder } = placement;
    if (!Array.isArray(sceneOrder)) return null;
    const old = Array.from(structuredClone(sceneOrder) as readonly unknown[]), record = copyRecordValue(fields, "stored");
    if (!id || (scene !== null && !nativeWellFormed(scene)) ||
      !old.every(nativeWellFormed) || !old.includes(id) || !recordBag(record)) return null;
    const audio = prepareNativeRuns(structuredClone(narration)), picture = prepareNativeRuns(structuredClone(visual));
    if (!audio || !picture) return null;
    const content: Record<string, unknown> = {
      ...record, status: rowStatusId(record.status) ?? "todo", lengthSeconds: normalizeBeatLength(record.lengthSeconds)
    };
    for (const key of ["rank", "joined"]) Reflect.deleteProperty(content, key);
    if (content.paragraphStart !== true) Reflect.deleteProperty(content, "paragraphStart");
    return { id, scene, old, audio, picture, entries: nativeBeatEntries(content, script.galleryOwnership ? nativeGalleryEncoder(script.doc) : undefined) };
  } catch { return null; }
}

type SavedInsertPlan = NonNullable<ReturnType<typeof prepare>>;
type InsertPlan = Omit<SavedInsertPlan, "id"> & { readonly id: string | null };

function gap(order: readonly NativeRankedBlock[], saved: InsertPlan): string {
  const heading = order.findIndex(block => block.kind === "heading" && block.id === saved.scene);
  const start = heading + 1, next = order.findIndex((block, index) => index >= start && block.kind === "heading");
  const stop = next === -1 ? order.length : next;
  const neighbourhood = new Map(order.slice(start, stop).map((block, index) => [block.id, start + index]));
  const oldAt = saved.id === null ? -1 : saved.old.indexOf(saved.id), sameScene = saved.scene === null || heading !== -1;
  const left = sameScene ? saved.old.slice(0, oldAt).findLast(id => neighbourhood.has(id)) : undefined;
  const right = sameScene ? saved.old.slice(oldAt + 1).find(id => neighbourhood.has(id)) : undefined;
  const leftAt = left === undefined ? undefined : neighbourhood.get(left), rightAt = right === undefined ? undefined : neighbourhood.get(right);
  let at = leftAt === undefined ? (rightAt ?? stop) : leftAt + 1;
  const overlaps = (index: number) => {
    const previous = order[index - 1], following = order[index];
    return previous && following && (previous.rank === following.rank || previous.head !== null && previous.head === following.head);
  };
  if (leftAt === undefined && rightAt !== undefined) {
    while (at > start && order[at]?.head !== null && order[at]?.head === order[at - 1]?.head) at--;
  }
  while (at < stop && (overlaps(at) || order[at]?.rank === "" && order[at]?.bound === null)) at++;
  while (at > start && overlaps(at)) at--;
  const lower = order[at - 1], upper = order[at];
  return nativeRankBetween(lower?.rank === "" && lower.bound === null ? null : lower?.rank ?? null, upper?.rank ?? null);
}

function insertBeat(script: NativeScript, plan: Pick<InsertPlan, "id" | "audio" | "picture" | "entries">,
  placement: (blank?: string) => AdjacentPlacement | null,
  stamp?: NonNullable<ReturnType<typeof encodeNativeEditStamp>>): NativePutBackOutcome {
  const { doc, roots, reader } = script;
  const created = mintNativeId(doc, "r"), key = "b:" + created;
  if (created === plan.id || roots.beats.has(created) || roots.visuals.has(created) || roots.segments.has(key) ||
    roots.order.toArray().includes(key) || reader.hasBeatMarker(created)) return refused("taken");
  let place: ReturnType<typeof placement>;
  try { place = placement(plan.audio.length ? undefined : created); }
  catch (error) { if (error instanceof NativeRankError) return refused("stored"); throw error; }
  if (!place) return refused("stored");
  for (const [record, rank] of place.writes ?? []) record.set("rank", rank);
  const record = new Y.Map<unknown>(), visual = new Y.Text();
  if (place.writeBlank) place.writeBlank(record);
  else {
    const segment = new Y.Map<unknown>(), audio = new Y.Text();
    roots.segments.set(key, segment);
    segment.set("head", { b: created });
    segment.set("text", audio);
    writeNativeRuns(doc, audio, writeBeatStart(audio, 0, created), plan.audio, null);
    roots.order.push([key]);
  }
  roots.beats.set(created, record);
  record.set("rank", place.rank);
  for (const [field, value] of plan.entries) record.set(field, value);
  roots.visuals.set(created, visual);
  writeNativeRuns(doc, visual, 0, plan.picture, null);
  if (stamp) roots.edited.set(created, stamp);
  return Object.freeze({ kind: "written", created });
}

function blankBeat(audio: InsertPlan["audio"] = [], paragraphStart?: true) {
  return { id: null, audio, picture: [], entries: nativeBeatEntries({ status: "todo", lengthSeconds: normalizeBeatLength(undefined), paragraphStart }) };
}

// why: a moved beat can still appear at its Visual cut. Make room before the cut or the blank
// will appear below the entire remainder instead of between the two visible rows.
function beforeMovedCut(script: NativeScript, oldOrder: readonly NativeRankedBlock[], gap: number) {
  const left = oldOrder[gap - 1], right = oldOrder[gap];
  if (!left?.rank || left.kind !== "beat" || right?.kind !== "beat" || right.head !== right.id ||
      left.rank >= right.rank) return null;
  const { roots, reader } = script;
  for (let i = gap + 1; i < oldOrder.length; i++) {
    const part = oldOrder[i];
    if (!part || part.head !== right.id) break;
    if (part.rank !== left.rank) continue;
    const record = roots.beats.get(part.id), prefix = visualPrefixOf(record?.get(VISUAL_PREFIX));
    if (!record || record.get("rank") !== left.rank || prefix?.kind !== "cut" || prefix.owner !== right.id) continue;
    let upper = right.rank;
    for (const { rank } of oldOrder) if (rank > left.rank && rank < upper) upper = rank;
    const rank = nativeRankBetween(left.rank, upper), after = nativeRankBetween(rank, upper);
    const overrides = new Map([["b:" + part.id, after]]);
    const preview = reader.previewMoveOrder(overrides);
    if (preview.some((block, j) => block.id !== oldOrder[j]?.id || block.kind !== oldOrder[j]?.kind)) return null;
    return { rank, after, overrides, writes: new Map([[record, after]]) };
  }
  return null;
}

interface AdjacentPlacement {
  readonly rank: string;
  readonly writeBlank?: (record: Y.Map<unknown>) => void;
  readonly after?: string;
  readonly writes?: ReadonlyMap<Y.Map<unknown>, string>;
  readonly overrides?: ReadonlyMap<string, string>;
}

// why: a joined row's last member can sort below the next visible row. Rewriting those ranks can defeat
// a peer's simultaneous move. A tied marker must preserve both the visible order and every text owner.
function tiedBlank(script: NativeScript, left: NativeRankedBlock, right: NativeRankedBlock, id: string): AdjacentPlacement | null {
  if (left.kind !== "beat" || right.kind !== "beat" || right.head !== right.id || !hasInlineJoins(script.doc)) return null;
  const { roots, reader } = script;
  const source = roots.beats.get(right.id);
  const split = left.rank > right.rank && left.head && left.head !== left.id && source?.get(SPLIT_FROM) === left.head;
  for (const neighbour of [right, left]) {
    let { rank } = neighbour;
    if (!isValidNativeRank(rank)) continue;
    const fields = new Map<string, unknown>(), parent = roots.beats.get(neighbour.id);
    const prefix = visualPrefixOf(parent?.get(VISUAL_PREFIX));
    // why: a peer can move the remainder above the split. The blank must then follow the last joined
    // member too, even if its marker can only be placed on the other side of the gap.
    if (neighbour === right) rememberSplitSources(fields, parent, split ? [left.id] : []);
    else if (prefix?.kind === "start") fields.set(SPLIT_FROM, neighbour.id);
    let place = reader.blankPlacement(right.id, { id, fields }, rank, neighbour.id, neighbour === right ? "before" : "after");
    // why: a rejoined Visual can store its parts in reverse order. Its matching cut can still mark the visible gap.
    if (!place && neighbour === left && !split && prefix?.kind === "part" && prefix.root === left.head && prefix.owner === right.id) {
      const tail = reader.rowMembers(right.id).at(-1);
      const cut = tail && visualPrefixOf(roots.beats.get(tail.id)?.get(VISUAL_PREFIX));
      if (tail && cut?.kind === "cut" && cut.root === prefix.root && cut.owner === prefix.owner && cut.last === prefix.last) {
        place = reader.blankPlacement(right.id, { id, fields }, rank, tail.id, "before");
      }
    }
    if (!place && neighbour === left && split && isValidNativeRank(right.rank)) {
      rank = right.rank;
      fields.set(SPLIT_FROM, left.head);
      rememberSplitSources(fields, source, [left.id]);
      place = reader.blankPlacement(right.id, { id, fields }, rank, left.id, "after");
    }
    if (!place) continue;
    const { at, segment } = place, text = roots.segments.get(segment)?.get("text");
    if (!(text instanceof Y.Text)) return null;
    const index = at === null ? roots.order.toArray().indexOf(segment) : -1;
    if (at === null && index < 0) return null;
    return { rank, writeBlank(record) {
      for (const [field, value] of fields) record.set(field, value);
      if (at !== null) {
        text.insertEmbed(at, { b: id }, {});
        writeBeatStart(text, at + 1, id);
        return;
      }
      const key = "b:" + id, block = new Y.Map<unknown>(), audio = new Y.Text();
      roots.segments.set(key, block);
      block.set("head", { b: id });
      block.set("text", audio);
      writeBeatStart(audio, 0, id);
      roots.order.insert(index, [key]);
    } };
  }
  return null;
}

export function nativeAdjacentPlacement(script: NativeScript, order: readonly NativeRankedBlock[], at: number, blank?: string): AdjacentPlacement | null {
  const plan = adjacentRanks(script, order, at, blank), left = order[at - 1], right = order[at];
  if (!blank || !plan || plan.writeBlank || left?.kind !== "beat" || right?.kind !== "beat" || right.head !== right.id ||
      !hasInlineJoins(script.doc) || !order.some((entry, i) => entry.rank < (order[i - 1]?.rank ?? ""))) return plan;
  // why: preserving the old order alone can still insert the new row above a displaced cut.
  if (script.reader.acceptsBlankBefore(right.id, blank, plan.rank, plan.overrides)) return plan;
  const tied = tiedBlank(script, left, right, blank);
  if (tied) return tied;
  const next = order[at + 1];
  if (!next || next.head !== right.id || next.rank <= right.rank || !right.rank || next.bound === "") return null;
  const rank = nativeRankBetween(right.rank, next.rank);
  return script.reader.acceptsBlankBefore(right.id, blank, rank) ? { rank } : null;
}

function adjacentRanks(script: NativeScript, order: readonly NativeRankedBlock[], at: number, blank?: string): AdjacentPlacement | null {
  const left = order[at - 1], right = order[at];
  if (left?.bound === "" || right?.bound === "") return null;
  if (!right && left?.rank) return { rank: nativeRankBetween(nativeEndBound(order), null) };
  if (blank && left && right && left.rank > right.rank) return tiedBlank(script, left, right, blank);
  if (left?.rank !== "" && right?.rank !== "" && left?.rank !== right?.rank) {
    const cut = hasInlineJoins(script.doc) && beforeMovedCut(script, order, at);
    if (cut) return cut;
    return { rank: nativeRankBetween(left?.rank ?? null, right?.rank ?? null) };
  }
  const lower = left?.rank || null;
  let end = at;
  while (end < order.length && order[end]?.rank === (lower ?? "")) end++;
  const upper = order[end]?.rank ?? null;
  if (blank && left && right && lower && upper && upper < lower) return tiedBlank(script, left, right, blank);
  const rank = nativeRankBetween(lower, upper);
  const writes = new Map<Y.Map<unknown>, string>(), overrides = new Map<string, string>();
  function assign(block: NativeRankedBlock, value: string): boolean {
    const record = (block.kind === "beat" ? script.roots.beats : script.roots.headings).get(block.id);
    if (!(record instanceof Y.Map) || record.has("rank") && !isValidNativeRank(record.get("rank"))) return false;
    writes.set(record, value);
    overrides.set((block.kind === "beat" ? "b:" : "h:") + block.id, value);
    return true;
  }
  if (lower === null) {
    let cursor: string | null = null;
    for (const block of order.slice(0, at)) {
      cursor = nativeRankBetween(cursor, rank);
      if (!assign(block, cursor)) return null;
    }
  }
  let cursor = rank;
  for (const block of order.slice(at, end)) {
    cursor = nativeRankBetween(cursor, upper);
    if (!assign(block, cursor)) return null;
  }
  if (script.reader.previewMoveOrder(overrides).some((block, index) => block.id !== order[index]?.id || block.kind !== order[index]?.kind)) {
    return blank && left && right ? tiedBlank(script, left, right, blank) : null;
  }
  return { rank, writes, overrides };
}

function adjacent(script: NativeScript, beat: string, side: "above" | "below", visual = false) {
  const order = script.reader.rankedOrder();
  let at = order.findIndex(block => block.kind === "beat" && block.id === beat && block.head === beat);
  if (at < 0 || !script.reader.beatBoundary(beat)) return null;
  if (side === "below") {
    do at++; while (order[at]?.head === beat);
  }
  if (visual) {
    const cells = script.reader.visualCells(beat), cell = cells[0];
    // why: another offline cut can fall between two successive cuts. Keep consecutive sections on one rank.
    if (cell && (cell.start || cell.source === beat)) {
      const rank = cell.start ? order[at - 1]?.rank : order[at]?.rank;
      const siblings = order.filter(entry => entry.rank === rank);
      let prior = -1;
      if (rank && siblings.length && siblings.every(entry => {
        const parts = script.reader.visualCells(entry.id), part = parts[0];
        if (!part || !part.start || part.group !== cell.group || entry.head !== entry.id) return false;
        const position = part.source === cell.group && !part.cut ? part.start : part.cut;
        if (position < prior) return false;
        prior = position;
        return true;
      })) return () => ({ rank });
    }
  }
  return (blank?: string) => nativeAdjacentPlacement(script, order, at, visual ? undefined : blank);
}

function joinMember(item: NativeDeltaItem) {
  const join = item.attributes?.visualJoin;
  return join && typeof join === "object" && "member" in join && typeof join.member === "string" ? join.member : null;
}

// why: removing just the visible claim would reveal a peer's copy of the same label or generated separator
function foldedCuts(selected: readonly NativeLivePiece[]) {
  const groups = new Map<Y.Text, { labels: Set<string>; joins: Set<string> }>();
  for (const { text, start, items, from, until } of selected) {
    if (from === until) continue;
    const group = groups.get(text) ?? { labels: new Set<string>(), joins: new Set<string>() };
    let offset = start;
    for (const item of items) {
      if (offset >= until) break;
      if (offset >= from) {
        const id = typeof item.insert === "string" ? undefined : item.insert[NATIVE_BROLL_SOURCE];
        if (typeof id === "string") group.labels.add(id);
        const member = joinMember(item);
        if (member) group.joins.add(member);
      }
      offset += nativeItemLength(item);
    }
    if (group.labels.size || group.joins.size) groups.set(text, group);
  }
  const cuts: { at: number; apply: () => void }[] = [];
  for (const [text, group] of groups) {
    const items = text.toDelta() as NativeDeltaItem[], gaps = new Set<string>();
    let offset = 0;
    for (const item of items) {
      const at = offset, length = nativeItemLength(item);
      offset += length;
      if (selected.some(piece => piece.text === text && at >= piece.from && at < piece.until)) continue;
      const { insert } = item, gap = item.attributes?.[NATIVE_BROLL_GAP], member = joinMember(item);
      const id = typeof insert === "string" ? undefined : insert[NATIVE_BROLL_SOURCE];
      if (typeof insert !== "string" && typeof id === "string" && group.labels.has(id) && typeof insert.k === "string") {
        gaps.add(insert.k);
      } else if (!(typeof gap === "string" && gaps.has(gap)) && !(member && group.joins.has(member))) continue;
      cuts.push({ at, apply: () => text.delete(at, length) });
    }
  }
  return cuts;
}

function planVisualCut(script: NativeScript, beat: string, from: number, to: number, end: number) {
  const seams = script.reader.projectedSeams(beat, true);
  const before = seams.find(item => item.start < from && from <= item.end);
  const start = before?.start ?? from;
  const selected = nativeFlowPieces(script, beat, false, start, to, true);
  const suffix = nativeFlowPieces(script, beat, false, to, end, true);
  if (!selected?.length || !suffix?.length) return null;
  const edits: NativeSeparatorEdits = new Map();
  if (planNativeSeparatorEdit(script, edits, beat, true, start, end, false) === null) return null;
  const writes = nativeSeparatorWrites(edits);
  if (!writes) return null;
  const changes: { at: number; apply: (id: string) => void }[] = foldedCuts(selected);
  for (const { text, from: at, until, items } of selected) {
    if (nativeCellView(items).unknown) return null;
    if (until > at) changes.push({ at, apply: () => text.delete(at, until - at) });
  }
  const cells = script.reader.visualCells(beat), first = cells[0], members = script.reader.rowMembers(beat);
  const continuation = members.length === 1 && first?.start && (cells.length > 1 || first.cut || first.group !== first.source);
  const joined = continuation ? { group: first.group, cut: first.cut + to } : members.length > 1 ? { group: beat, cut: to } : null;
  const owners = new Map<readonly NativeDeltaItem[], string>();
  if (joined) for (const { id } of members) {
    for (const cell of script.reader.visualCells(id)) owners.set(cell.items, continuation ? cell.parent : id);
  }
  let part = 0;
  const seen = new Set<readonly NativeDeltaItem[]>();
  for (const { text, items, from: at } of suffix) {
    if (seen.has(items)) continue;
    seen.add(items);
    if (nativeCellView(items).unknown) return null;
    const index = part++;
    const context = joined && { ...joined, parent: owners.get(items) };
    changes.push({ at, apply: v => text.insertEmbed(at, index ? { v, ...context, part: index } : { v, ...context }, {}) });
  }
  // why: a generated join separator disappears when its right member empties
  for (const { start, end, glue, member } of seams) {
    const keep = end > to ? glue.slice(Math.max(0, to - start)) : start === before?.start ? glue.slice(0, from - start) : "";
    if (!keep) continue;
    const left = nativeFlowPieces(script, beat, false, start, start, true)?.[0];
    if (!left) return null;
    const { text, from: at } = left;
    const write = { at, apply: (id: string) => text.insert(at, keep, { visualJoin: { member, id } }) };
    if (end > to) changes.unshift(write);
    else changes.push(write);
  }
  changes.sort((a, b) => b.at - a.at);
  return (created: string) => {
    for (const change of changes) change.apply(created);
    for (const write of writes) write();
  };
}

export function splitNativeVisual(script: NativeScript, beat: string, expected: string, from: number, to: number,
  stamp?: NativeEditStamp): NativePutBackOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refused(unavailable);
  return transactPreparedNativeCommand(script, () => encodeNativeEditStamp(stamp), encoded => {
    const row = script.reader.row(beat);
    if (!row || row.fields.beatArchived === true) return refused("missing");
    const end = cellLength(row.visual);
    if (encoded === null || row.visualText !== expected || !Number.isSafeInteger(from) || !Number.isSafeInteger(to)
      || from < 0 || from > to || to > end) return refused("range");
    const place = adjacent(script, beat, "below", true);
    if (!place) return refused("missing");
    const apply = planVisualCut(script, beat, from, to, end);
    if (!apply) return refused("range");
    const result = insertBeat(script, blankBeat(), place, encoded);
    if (result.kind === "refused") return result;
    apply(result.created);
    if (encoded) writeNativeEditStamp(script, beat, encoded);
    return result;
  }, refused, () => true, true);
}

export function insertNativeBeatAdjacent(script: NativeScript, beat: string, side: "above" | "below", stamp?: NativeEditStamp,
  transferParagraphStart = false, narration = ""): NativePutBackOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refused(unavailable);
  if (!beat || !nativeWellFormed(beat) || side !== "above" && side !== "below") return refused("missing");
  return transactPreparedNativeCommand(script, () => ({
    encoded: encodeNativeEditStamp(stamp),
    audio: typeof narration === "string" ? prepareNativeRuns(narration ? [{ text: narration, marks: {} }] : []) : null
  }), ({ encoded, audio }) => {
    if (encoded === null || !audio) return refused("text");
    const place = adjacent(script, beat, side);
    if (!place) return refused("missing");
    const record = script.roots.beats.get(beat);
    const paragraphStart = side === "above" && transferParagraphStart && decodeNativeValue(record?.get("paragraphStart"))?.value === true;
    const outcome = insertBeat(script, blankBeat(audio, paragraphStart ? true : undefined), place, encoded);
    if (outcome.kind === "written" && paragraphStart) record?.delete("paragraphStart");
    return outcome;
  }, refused, () => true, true);
}

export function putBackNativeBeat(script: NativeScript, saved: NativePutBackBeat | null): NativePutBackOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refused(unavailable);
  if (!saved) return refused("missing");
  return transactPreparedNativeCommand(script, () => prepare(saved, script), plan =>
    plan ? insertBeat(script, plan, () => ({ rank: gap(script.reader.rankedOrder(), plan) })) : refused("text"), refused);
}

export function createFirstNativeBeat(script: NativeScript, narration = "", stamp?: NativeEditStamp): NativePutBackOutcome | { readonly kind: "unchanged" } {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refused(unavailable);
  return transactPreparedNativeCommand(script, () => ({
    audio: typeof narration === "string" ? prepareNativeRuns(narration ? [{ text: narration, marks: {} }] : []) : null,
    encoded: encodeNativeEditStamp(stamp)
  }), ({ audio, encoded }) => {
    if (!audio || encoded === null) return refused("text");
    const order = script.reader.rankedOrder();
    if (order.some(block => block.kind === "beat" && block.head === block.id && script.reader.row(block.id)?.fields.beatArchived !== true)) return Object.freeze({ kind: "unchanged" });
    const plan = { ...blankBeat(audio), scene: null, old: [] };
    return insertBeat(script, plan, () => ({ rank: gap(order, plan) }), encoded);
  }, refused, () => true, true);
}
