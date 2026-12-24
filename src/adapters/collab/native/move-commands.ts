import { prepareNativeHeading, writeNativeHeading } from "./heading-commands.ts";
import * as Y from "yjs";
import { OPENING_SCENE_NAME } from "../../../core/document/scenes.ts";
import { NativeRankError, isValidNativeRank, nativeEndBound, nativeRankBetween } from "./rank.ts";
import type { NativeRankedBlock } from "./reader.ts";
import { transactNativeCommand } from "./script.ts";
import type { NativeScript } from "./script.ts";
import { nativeWriteAvailability } from "./text-commands.ts";
import { nativeWellFormed } from "./values.ts";
import { VISUAL_PREFIX, visualPrefixOf } from "./visual-prefix.ts";

export interface NativeMoveBlock {
  readonly kind: "beat" | "heading";
  readonly id: string;
}

export type NativeMoveRefusal = "missing" | "drop" | "list" | "stored" | "range" | "busy" | "closed" | "full";

export type NativeMoveOutcome =
  | { readonly kind: "written" }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused"; readonly reason: NativeMoveRefusal };

interface BlockSlot {
  readonly block: NativeRankedBlock;
  readonly record: Y.Map<unknown>;
}

interface PlannedWrite extends BlockSlot {
  readonly rank: string;
}

interface RawBlock {
  readonly ok: boolean;
  readonly kind?: unknown;
  readonly id?: unknown;
}

const WRITTEN: NativeMoveOutcome = Object.freeze({ kind: "written" });
const UNCHANGED: NativeMoveOutcome = Object.freeze({ kind: "unchanged" });

function refused(reason: NativeMoveRefusal): NativeMoveOutcome {
  return Object.freeze({ kind: "refused", reason });
}

function blockKey(block: { readonly kind: "beat" | "heading"; readonly id: string }): string {
  return block.kind + ":" + block.id;
}

function storedKey(block: { readonly kind: "beat" | "heading"; readonly id: string }): string {
  return (block.kind === "heading" ? "h:" : "b:") + block.id;
}

function readRawBlock(value: unknown): RawBlock {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false };
  const raw = value as Readonly<Record<string, unknown>>;
  return { ok: true, kind: raw.kind, id: raw.id };
}

function validateRawBlock(raw: RawBlock | null): NativeMoveBlock | null {
  if (!raw || !raw.ok) return null;
  if ((raw.kind !== "beat" && raw.kind !== "heading") || !nativeWellFormed(raw.id) || !raw.id) return null;
  return Object.freeze({ kind: raw.kind, id: raw.id });
}

// why: copy every caller index and field of blocks and drop before validating any so no iterator runs and side-effect
// getters run before availability checks; indexed reads match readIds on prototype-supplied holes
function readRawBlocks(blocks: readonly NativeMoveBlock[]): readonly RawBlock[] | null {
  try {
    if (!Array.isArray(blocks)) return null;
    const list: readonly unknown[] = blocks, length = list.length;
    if (!Number.isSafeInteger(length) || length < 0) return null;
    const rawEntries: RawBlock[] = [];
    for (let index = 0; index < length; index++) rawEntries.push(readRawBlock(list[index]));
    return rawEntries;
  } catch { return null; }
}

function readRawDrop(drop: NativeMoveBlock | null): { readonly raw: RawBlock | null } | null {
  try {
    if (drop === null) return { raw: null };
    return { raw: readRawBlock(drop) };
  } catch { return null; }
}

function validateBlocks(rawEntries: readonly RawBlock[] | null): readonly NativeMoveBlock[] | null {
  if (!rawEntries) return null;
  const copied: NativeMoveBlock[] = [], seen = new Set<string>();
  for (const raw of rawEntries) {
    const block = validateRawBlock(raw);
    if (!block) return null;
    const key = blockKey(block);
    if (seen.has(key)) return null;
    seen.add(key);
    copied.push(block);
  }
  return copied;
}

function validateDrop(copied: { readonly raw: RawBlock | null } | null): { readonly target: NativeMoveBlock | null } | null {
  if (!copied) return null;
  if (copied.raw === null) return { target: null };
  const target = validateRawBlock(copied.raw);
  return target ? { target } : null;
}

function liveRecord(script: NativeScript, block: NativeRankedBlock): Y.Map<unknown> | null {
  const { roots, reader } = script;
  if (block.kind === "beat") {
    const record = roots.beats.get(block.id);
    return record instanceof Y.Map && roots.visuals.get(block.id) instanceof Y.Text && reader.beatBoundary(block.id) !== null ? record : null;
  }
  const record = roots.headings.get(block.id);
  return record instanceof Y.Map && roots.names.get(block.id) instanceof Y.Text && record.get("removed") !== true && reader.headingBoundary(block.id, false) !== null ? record : null;
}

function storedRankValid(record: Y.Map<unknown>): boolean {
  return !record.has("rank") || isValidNativeRank(record.get("rank"));
}

function checkedNeighbour(script: NativeScript, block: NativeRankedBlock): Y.Map<unknown> | "missing" | "stored" {
  const record = liveRecord(script, block);
  if (!record) return "missing";
  if (!storedRankValid(record)) return "stored";
  if (block.bound !== null && !isValidNativeRank(block.bound)) return "stored";
  return record;
}

function sameSequence(order: readonly NativeRankedBlock[], remaining: readonly NativeRankedBlock[], moving: readonly NativeRankedBlock[], insertAt: number): boolean {
  let cursor = 0;
  for (let index = 0; index < insertAt; index++) if (order[cursor++] !== remaining[index]) return false;
  for (const block of moving) if (order[cursor++] !== block) return false;
  for (let index = insertAt; index < remaining.length; index++) if (order[cursor++] !== remaining[index]) return false;
  return cursor === order.length;
}

function matchesExpected(
  preview: readonly { readonly kind: "beat" | "heading"; readonly id: string }[],
  remaining: readonly NativeRankedBlock[],
  moving: readonly NativeRankedBlock[],
  insertAt: number
): boolean {
  if (preview.length !== remaining.length + moving.length) return false;
  let cursor = 0;
  const same = (expected: NativeRankedBlock | undefined): boolean => {
    const actual = preview[cursor++];
    return !!actual && !!expected && actual.kind === expected.kind && actual.id === expected.id;
  };
  for (let index = 0; index < insertAt; index++) if (!same(remaining[index])) return false;
  for (const block of moving) if (!same(block)) return false;
  for (let index = insertAt; index < remaining.length; index++) if (!same(remaining[index])) return false;
  return true;
}

// why: design section 2 and decision 9: a move writes ranks only, carrying a joined row's members together without
// changing `joined`, pinning rankless drop neighbours and followers (rule (e)), and previewing via the reader's ranking
export function moveNativeBlocks(script: NativeScript, blocks: readonly NativeMoveBlock[], drop: NativeMoveBlock | null): NativeMoveOutcome {
  const rawBlocks = readRawBlocks(blocks), rawDrop = readRawDrop(drop), unavailable = nativeWriteAvailability(script);
  if (unavailable) return refused(unavailable);
  const copiedBlocks = validateBlocks(rawBlocks);
  if (!copiedBlocks) return refused("list");
  const copiedDrop = validateDrop(rawDrop);
  if (!copiedDrop) return refused("drop");
  let outcome: NativeMoveOutcome = refused("missing");
  transactNativeCommand(script, () => {
    if (script.closed() || script.reader.isClosed()) { outcome = refused("closed"); return; }
    outcome = writeMove(script, copiedBlocks, copiedDrop.target);
  });
  return outcome;
}

// why: the scene is read inside the transaction, so a beat a peer added to it before this press moves with it
export function moveNativeHeading(script: NativeScript, id: string, drop: NativeMoveBlock | null, openingId?: string): NativeMoveOutcome {
  const rawDrop = readRawDrop(drop), unavailable = nativeWriteAvailability(script);
  if (unavailable) return refused(unavailable);
  if (!nativeWellFormed(id) || !id) return refused("list");
  const copiedDrop = validateDrop(rawDrop);
  if (!copiedDrop) return refused("drop");
  let outcome: NativeMoveOutcome = refused("missing");
  transactNativeCommand(script, () => {
    if (script.closed() || script.reader.isClosed()) { outcome = refused("closed"); return; }
    const order = script.reader.rankedOrder(), at = order.findIndex(entry => entry.kind === "heading" && entry.id === id);
    if (at < 0) return;
    const scene: NativeMoveBlock[] = [{ kind: "heading", id }];
    for (const entry of order.slice(at + 1)) {
      if (entry.kind === "heading") break;
      if (entry.head === entry.id) scene.push({ kind: "beat", id: entry.id });
    }
    const target = copiedDrop.target;
    if (openingId === undefined) {
      outcome = writeMove(script, scene, target);
      return;
    }
    const first = order[0];
    if (target?.kind !== "beat" || first?.kind !== "beat" || script.reader.document().rows[0]?.id !== target.id) return;
    const plan = prepareNativeHeading(script, first.id, openingId, OPENING_SCENE_NAME);
    if (typeof plan === "string" || plan.writes) return;
    outcome = writeMove(script, scene, first, plan.rank);
    if (outcome.kind === "written") writeNativeHeading(script, plan);
  });
  return outcome;
}

export function moveBeforeArchived(script: NativeScript, lower: string, firstArchived: string): NativeMoveOutcome {
  return writeMove(script, [{ kind: "beat", id: lower }], { kind: "beat", id: firstArchived });
}

function writeMove(script: NativeScript, copiedBlocks: readonly NativeMoveBlock[], drop: NativeMoveBlock | null, openingRank?: string): NativeMoveOutcome {
  const missing = refused("missing");
  const order = script.reader.rankedOrder(), byKey = new Map<string, NativeRankedBlock>(), membersByHead = new Map<string, NativeRankedBlock[]>();
  for (const entry of order) {
    byKey.set(blockKey(entry), entry);
    if (entry.kind === "beat" && entry.head !== null) {
      const group = membersByHead.get(entry.head) ?? [];
      group.push(entry);
      membersByHead.set(entry.head, group);
    }
  }
  const target = drop ? byKey.get(blockKey(drop)) ?? null : null;
  if (drop && (!target || (target.kind === "beat" && target.head !== target.id) || !liveRecord(script, target))) return missing;
  const moving: NativeRankedBlock[] = [], movingRecords: Y.Map<unknown>[] = [], movingKeys = new Set<string>();
  for (const ref of copiedBlocks) {
    const entry = byKey.get(blockKey(ref));
    if (!entry || (entry.kind === "beat" && entry.head !== entry.id)) return missing;
    const expanded = entry.kind === "beat" ? membersByHead.get(entry.id) ?? [] : [entry];
    if (!expanded.length) return missing;
    for (const item of expanded) {
      const record = liveRecord(script, item);
      if (!record) return missing;
      if (!storedRankValid(record)) return refused("stored");
      moving.push(item);
      movingRecords.push(record);
      movingKeys.add(blockKey(item));
    }
  }
  if (target && movingKeys.has(blockKey(target))) return refused("drop");
  const remaining = order.filter(entry => !movingKeys.has(blockKey(entry)));
  const insertAt = target ? remaining.indexOf(target) : remaining.length;
  if (insertAt < 0) return missing;

  const writes: PlannedWrite[] = [], toAllocate: BlockSlot[] = [], handledKeys = new Set<string>(movingKeys);
  const left = insertAt > 0 ? remaining[insertAt - 1] ?? null : null;
  let leftBound: string | null = null;
  if (left) {
    const record = checkedNeighbour(script, left);
    if (typeof record === "string") return refused(record);
    if (left.bound !== null) {
      leftBound = left.bound;
      if (!record.has("rank")) { writes.push({ block: left, record, rank: leftBound }); handledKeys.add(blockKey(left)); }
    } else { toAllocate.push({ block: left, record }); handledKeys.add(blockKey(left)); }
  }
  for (let index = 0; index < moving.length; index++) {
    const block = moving[index], record = movingRecords[index];
    if (block && record) toAllocate.push({ block, record });
  }
  let upper: NativeRankedBlock | null = null, upperRecord: Y.Map<unknown> | null = null;
  for (let stop = insertAt; stop < remaining.length; stop++) {
    const entry = remaining[stop];
    if (!entry) break;
    const record = checkedNeighbour(script, entry);
    if (typeof record === "string") return refused(record);
    if (entry.bound !== null && (leftBound === null || entry.bound > leftBound)) {
      upper = entry;
      upperRecord = record;
      break;
    }
    toAllocate.push({ block: entry, record });
    handledKeys.add(blockKey(entry));
  }
  const rightBound = upper ? upper.bound : null;
  if (upper && upperRecord && rightBound !== null && !upperRecord.has("rank")) {
    writes.push({ block: upper, record: upperRecord, rank: rightBound });
    handledKeys.add(blockKey(upper));
  }

  // why: a rankless block directly after a moved block inherits that moved block's new rank under rule (e) unless pinned
  const leadingFollowers: { readonly slot: BlockSlot; readonly remainingAt: number }[] = [];
  for (let index = 1; index < order.length; index++) {
    const prev = order[index - 1], current = order[index];
    if (!prev || !current || !movingKeys.has(blockKey(prev))) continue;
    const key = blockKey(current);
    if (handledKeys.has(key)) continue;
    const record = checkedNeighbour(script, current);
    if (typeof record === "string") return refused(record);
    if (record.has("rank")) continue;
    if (current.bound !== null) {
      writes.push({ block: current, record, rank: current.bound });
      handledKeys.add(key);
    } else {
      leadingFollowers.push({ slot: { block: current, record }, remainingAt: remaining.indexOf(current) });
      handledKeys.add(key);
    }
  }

  if (sameSequence(order, remaining, moving, insertAt)) return UNCHANGED;

  let allocateList = toAllocate;
  if (leadingFollowers.length) {
    leadingFollowers.sort((a, b) => a.remainingAt - b.remainingAt);
    if (leftBound === null) {
      allocateList = leadingFollowers.map(item => item.slot).concat(toAllocate);
    } else {
      const afterLast = (leadingFollowers.at(-1)?.remainingAt ?? -1) + 1;
      let ceiling: string | null = leftBound;
      for (let i = afterLast; i < remaining.length; i++) {
        const bound = remaining[i]?.bound ?? null;
        if (bound !== null) { ceiling = bound; break; }
      }
      let cursor: string | null = null;
      for (const { slot } of leadingFollowers) {
        try { cursor = nativeRankBetween(cursor, ceiling); }
        catch (error) { if (error instanceof NativeRankError) return refused("stored"); throw error; }
        writes.push({ ...slot, rank: cursor });
      }
    }
  }

  if (openingRank !== undefined && upper !== target) return refused("range");
  let cursor = !target && leftBound ? nativeEndBound(remaining) : leftBound;
  for (const slot of allocateList) {
    try { cursor = nativeRankBetween(cursor, openingRank ?? rightBound); }
    catch (error) { if (error instanceof NativeRankError) return refused("stored"); throw error; }
    writes.push({ ...slot, rank: cursor });
  }

  const overrides = new Map<string, string>();
  for (const { block, rank } of writes) overrides.set(storedKey(block), rank);
  const fits = () => matchesExpected(script.reader.previewMoveOrder(overrides), remaining, moving, insertAt);
  let accepted = fits();
  if (!accepted && openingRank === undefined && writes.length > moving.length) {
    // why: spreading a tie across a Visual remainder can pull its original members out of earlier joins.
    // Its terminal cut can place the whole remainder while those members keep their ranks.
    const last = writes.at(-1), head = last?.block.head;
    const cut = visualPrefixOf(last?.record.get(VISUAL_PREFIX));
    const members = head && membersByHead.get(head);
    if (last && members && members.length > 1 && members.at(-1) === last.block && cut?.kind === "cut" &&
        cut.owner === head && !movingKeys.has(blockKey(last.block))) {
      const start = writes.length - members.length, sources = writes.slice(start, -1);
      if (start >= moving.length && sources.every(({ block, record }, i) => block === members[i] && record.has("rank"))) {
        for (const { block } of sources) overrides.delete(storedKey(block));
        if (!fits()) return refused("range");
        writes.splice(start, sources.length);
        accepted = true;
      }
    }
  }
  if (!accepted) {
    if (openingRank !== undefined || writes.length !== moving.length) return refused("range");
    // why: a peer can move a joined row past its cut. Dropping before the head can then land inside
    // the row, while dropping before its earliest member leaves every existing join intact.
    let ceiling = rightBound;
    if (target?.head) for (const member of membersByHead.get(target.head) ?? []) {
      if (member.bound && ceiling && member.bound < ceiling) ceiling = member.bound;
    }
    const tied = ceiling === rightBound;
    let rank = leftBound;
    if (tied) {
      const head = moving[0], previous = left?.head && membersByHead.get(left.head);
      if (!head || !previous || !leftBound || moving.length < 2 || movingRecords[0]?.get("rank") !== leftBound ||
          moving.some(block => block.head !== head.id || block.bound !== leftBound) ||
          previous.some(block => block.bound !== leftBound) || order[order.indexOf(head) + moving.length] !== previous[0]) {
        return refused("range");
      }
      // why: a nested Visual's head can anchor the row left behind. Keep it tied and reserve the same
      // ranks a peer moving the next row up would allocate, so the two swaps agree.
      for (let i = 0; i < previous.length; i++) rank = nativeRankBetween(rank, ceiling);
    } else if (leftBound && ceiling && leftBound >= ceiling) {
      return refused("range");
    }
    overrides.clear();
    writes.length = 0;
    for (const slot of allocateList) {
      rank = nativeRankBetween(rank, ceiling);
      if (tied && slot.block === moving[0]) continue;
      writes.push({ ...slot, rank });
      overrides.set(storedKey(slot.block), rank);
    }
    if (!fits()) return refused("range");
  }

  for (const { record, rank } of writes) {
    if (!record.has("rank") || record.get("rank") !== rank) record.set("rank", rank);
  }
  return WRITTEN;
}
