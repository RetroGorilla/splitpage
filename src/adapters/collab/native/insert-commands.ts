import * as Y from "yjs";
import { normalizeBeatLength, rowStatusId } from "../../../core/document/timing.ts";
import { sliceCell } from "../../../core/text/edits.ts";
import { cellLength } from "../../../core/text/runs.ts";
import { nativeGalleryEncoder } from "./gallery-items.ts";
import { nativeBeatEntries } from "./convert.ts";
import { NATIVE_BROLL_SOURCE } from "./broll-claims.ts";
import { NATIVE_BROLL_GAP, nativeCellView, nativeItemLength, prepareNativeRuns, writeNativeRuns } from "./inline.ts";
import type { NativePreparedRun } from "./inline.ts";
import type { NativeSavedBeat } from "./pending-edits.ts";
import { isValidNativeRank, nativeRankBetween, NativeRankError } from "./rank.ts";
import type { NativeRankedBlock } from "./reader.ts";
import { copyRecordValue } from "./record-values.ts";
import { transactPreparedNativeCommand } from "./script.ts";
import type { NativeScript } from "./script.ts";
import { encodeNativeEditStamp, nativeAvailability, nativeFlowPieces, nativeSeparatorWrites, planNativeSeparatorEdit, writeNativeEditStamp } from "./text-commands.ts";
import type { NativeEditStamp, NativeLivePiece, NativeRefusal, NativeSeparatorEdits } from "./text-commands.ts";
import { decodeNativeValue, mintNativeId, nativeWellFormed, recordBag } from "./values.ts";

export type NativePutBackBeat = Pick<NativeSavedBeat, "id" | "placement" | "narration" | "visual" | "fields">;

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
  placement: () => { rank: string; writes?: ReadonlyMap<Y.Map<unknown>, string> } | null,
  stamp?: NonNullable<ReturnType<typeof encodeNativeEditStamp>>): NativePutBackOutcome {
  const { doc, roots, reader } = script;
  const created = mintNativeId(doc, "r"), key = "b:" + created;
  if (created === plan.id || roots.beats.has(created) || roots.visuals.has(created) || roots.segments.has(key) ||
    roots.order.toArray().includes(key) || reader.hasBeatMarker(created)) return refused("taken");
  let place: ReturnType<typeof placement>;
  try { place = placement(); }
  catch (error) { if (error instanceof NativeRankError) return refused("stored"); throw error; }
  if (!place) return refused("stored");
  for (const [record, rank] of place.writes ?? []) record.set("rank", rank);
  const segment = new Y.Map<unknown>(), record = new Y.Map<unknown>(), audio = new Y.Text(), visual = new Y.Text();
  roots.segments.set(key, segment);
  segment.set("head", { b: created });
  segment.set("text", audio);
  writeNativeRuns(doc, audio, 0, plan.audio, null);
  roots.order.push([key]);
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

export function nativeAdjacentPlacement(script: NativeScript, order: readonly NativeRankedBlock[], at: number) {
  const left = order[at - 1], right = order[at];
  if (left?.bound === "" || right?.bound === "") return null;
  if (left?.rank !== "" && right?.rank !== "" && left?.rank !== right?.rank) {
    return { rank: nativeRankBetween(left?.rank ?? null, right?.rank ?? null) };
  }
  const lower = left?.rank || null;
  let end = at;
  while (end < order.length && order[end]?.rank === (lower ?? "")) end++;
  const upper = order[end]?.rank ?? null, rank = nativeRankBetween(lower, upper);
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
  if (script.reader.previewMoveOrder(overrides).some((block, index) => block.id !== order[index]?.id || block.kind !== order[index]?.kind)) return null;
  return { rank, writes, overrides };
}

function adjacent(script: NativeScript, beat: string, side: "above" | "below") {
  const order = script.reader.rankedOrder();
  let at = order.findIndex(block => block.kind === "beat" && block.id === beat && block.head === beat);
  if (at < 0 || !script.reader.beatBoundary(beat)) return null;
  if (side === "below") {
    do at++; while (order[at]?.head === beat);
  }
  return () => nativeAdjacentPlacement(script, order, at);
}

// why: concurrent closes project one label. Moving just the winning embed would uncover another label in the old beat.
function splitVisualClaims(pieces: readonly NativeLivePiece[], picture: readonly NativePreparedRun[]) {
  const cuts = pieces.slice(), labels = new Map<string, Record<string, string>[]>();
  const seen = new Set<Y.Text>();
  for (const piece of pieces) {
    if (seen.has(piece.text)) continue;
    seen.add(piece.text);
    const view = nativeCellView(piece.items);
    if (view.unknown) return null;
    const winners = new Map<string, string>();
    let offset = piece.start;
    for (const item of piece.items) {
      const embed = item.insert, source = typeof embed === "string" ? null : embed[NATIVE_BROLL_SOURCE];
      if (!item.brollFolded && offset >= piece.from && typeof embed !== "string" && typeof source === "string"
        && typeof embed.k === "string") winners.set(source, embed.k);
      offset += nativeItemLength(item);
    }
    if (!winners.size) continue;
    const moved = new Set<string>();
    for (const { insert } of piece.items) {
      if (typeof insert === "string") continue;
      const source = insert[NATIVE_BROLL_SOURCE], { k, label } = insert;
      if (typeof source !== "string" || typeof k !== "string" || typeof label !== "string") continue;
      const winner = winners.get(source);
      if (!winner) continue;
      moved.add(k);
      const group = labels.get(winner) ?? [];
      group.push({ k, label, [NATIVE_BROLL_SOURCE]: source });
      labels.set(winner, group);
    }
    offset = piece.start;
    for (const item of piece.items) {
      const id = typeof item.insert === "string" ? item.attributes?.[NATIVE_BROLL_GAP] : item.insert.k;
      const until = offset + nativeItemLength(item);
      if (item.brollFolded && typeof id === "string" && moved.has(id)) cuts.push({ ...piece, from: offset, until });
      offset = until;
    }
  }
  const runs = picture.flatMap(run => {
    const group = typeof run.insert === "string" ? null : labels.get(run.insert.k ?? "");
    return group ? group.map(insert => ({ ...run, insert })) : [run];
  });
  return { cuts: cuts.sort((a, b) => b.from - a.from), runs };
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
    const place = adjacent(script, beat, "below");
    if (!place) return refused("missing");
    const picture = prepareNativeRuns(sliceCell(row.visual, to));
    if (!picture) return refused("text");
    // why: a join separator disappears when its right member empties, so keep the part before the cut as text
    const seam = script.reader.projectedSeams(beat, true).find(item => item.start < from && from <= item.end);
    const start = seam?.start ?? from, pieces = nativeFlowPieces(script, beat, false, start, end, true);
    const first = pieces?.[0];
    if (!first) return refused("range");
    const plan = splitVisualClaims(pieces, picture);
    if (!plan) return refused("range");
    const edits: NativeSeparatorEdits = new Map();
    if (planNativeSeparatorEdit(script, edits, beat, true, start, end, false) === null) return refused("range");
    const writes = nativeSeparatorWrites(edits);
    if (!writes) return refused("range");
    const result = insertBeat(script, { ...blankBeat(), picture: plan.runs }, place, encoded);
    if (result.kind === "refused") return result;
    for (const { text, from, until } of plan.cuts) if (until > from) text.delete(from, until - from);
    for (const write of writes) write();
    if (seam) first.text.insert(first.from, seam.glue.slice(0, from - start), {});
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
