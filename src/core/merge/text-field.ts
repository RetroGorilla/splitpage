import { idMap } from "../document/id-map.ts";
import { ensureTagIds, registryTagHooks } from "../document/tags.ts";
import type { TagHooks, TagName, TagRecord } from "../document/tags.ts";
import { explode } from "../text/edits.ts";
import { replaceTagAnchorLabels, toHtml } from "../text/html.ts";
import type { DecodeOptions } from "../text/ports.ts";
import { sameCell, tagStack, withTagStack } from "../text/runs.ts";
import type { Run } from "../text/runs.ts";
import { mergeCells } from "./cells.ts";
import { mergeProductionTags } from "./lists.ts";
import type { TagInput, TagList } from "./lists.ts";

export type MergeDecoder = (html: string, opts: DecodeOptions) => readonly Run[];

interface TagCellRow {
  readonly id: string;
  readonly visualText?: unknown;
  readonly audioText?: unknown;
}

export interface TagSide {
  productionTags?: TagList;
  rows?: readonly TagCellRow[];
}

type Registry = readonly (TagRecord | null | undefined)[] | null | undefined;

export interface TextMergeContext {
  hasBase: boolean;
  base: TagHooks;
  mine: TagHooks;
  theirs: TagHooks;
  out: {
    tagId: (cat: string, name: string) => string;
    tagOf: (id: unknown) => TagName | null;
  };
  refit: { mine: boolean; theirs: boolean };
  refitTag: (id: string, includeFolds: boolean) => TagName | null;
  decode: MergeDecoder;
}

type TextOutcome = "same" | "mine" | "theirs" | "merged" | "conflict";

interface TextMerge {
  html: string;
  outcome: TextOutcome;
  marks?: boolean;
  withMine?: boolean;
}

interface CellRead {
  cell: readonly Run[];
  media: boolean;
}

function tagHooksFor(tags: TagList): TagHooks {
  let list = tags || [];
  if (list.some(function (t) { return t && !t.id; })) {
    list = list.map(function (t) { return t && Object.assign({}, t); });
    ensureTagIds(list as (TagRecord | null | undefined)[]);
  }
  return registryTagHooks(list as Registry);
}

function tagsById(tags: TagList): Record<string, TagInput> {
  const byId = idMap<TagInput>();
  for (const tag of tags ?? []) if (tag?.id && tag.name) byId[tag.id] = tag;
  return byId;
}

function registryRenamed(sideTags: Record<string, TagInput>, merged: Record<string, TagInput>, folded: ReadonlyMap<string, string>): boolean {
  return Object.entries(sideTags).some(function ([id, t]) {
    const m = merged[folded.get(id) ?? id];
    return !!m && (m.cat !== t.cat || m.name !== t.name);
  });
}

function withoutTags(r: Run): Run {
  return r.atom ? r : { text: r.text, marks: withTagStack(r.marks, []) };
}

function recordFolds(base: TagSide, side: TagSide, hb: TagHooks, hs: TagHooks, decode: MergeDecoder,
  missing: ReadonlySet<string>, targetMatches: (from: string, to: string) => boolean, record: (from: string, to: string | null) => void): void {
  if (!missing.size) return;
  const sideRows = new Map(side.rows?.map(row => [row.id, row]));
  for (const row of base.rows ?? []) {
    const other = sideRows.get(row.id);
    if (!other) continue;
    for (const field of ["visualText", "audioText"] as const) {
      const before = row[field], after = other[field];
      if (typeof before !== "string" || !before.includes("tag-anchor") || typeof after !== "string") continue;
      const b = decode(before, { tagId: hb.tagId, media: true });
      if (!b.some(run => tagStack(run.marks).some(id => missing.has(id)))) continue;
      const s = decode(after, { tagId: hs.tagId, media: true });
      if (!sameCell(b.map(withoutTags), s.map(withoutTags))) continue;
      const bc = explode(b), sc = explode(s);
      for (const [i, char] of bc.entries()) {
        if (char.atom) continue;
        const from = tagStack(char.marks), to = tagStack(sc[i]?.marks ?? {});
        for (const [depth, id] of from.entries()) {
          if (!missing.has(id)) continue;
          const target = to[depth];
          record(id, target && from.length === to.length && targetMatches(id, target) ? target : null);
        }
      }
    }
  }
}

export function textMergeContext(decode: MergeDecoder, base: TagSide | null | undefined, mine: TagSide | null, theirs: TagSide, mergedTags?: Registry): TextMergeContext {
  const baseTags = base && base.productionTags;
  if (mergedTags === undefined) mergedTags = mergeProductionTags(baseTags, (mine as TagSide).productionTags, theirs.productionTags);
  const hb = tagHooksFor(baseTags), hm = tagHooksFor((mine as TagSide).productionTags), ht = tagHooksFor(theirs.productionTags);
  const hout = registryTagHooks(mergedTags);
  const baseById = tagsById(baseTags), mineById = tagsById(mine?.productionTags), theirById = tagsById(theirs.productionTags);
  const mergedById = tagsById(mergedTags);
  const folded = new Map<string, string>();
  for (const tags of [mineById, theirById]) {
    for (const [id, tag] of Object.entries(tags)) {
      if (mergedById[id]) continue;
      const target = hout.tagId(tag.cat as string, tag.name as string);
      if (mergedById[target]) folded.set(id, target);
    }
  }
  if (base) {
    // why: A saved registry drops the source id of a fold, so surviving tag occurrences must identify its destination.
    const evidence = new Map<string, string | null>();
    for (const [side, byId, hooks] of [[mine, mineById, hm], [theirs, theirById, ht]] as const) {
      if (!side?.rows || !base.rows) continue;
      const missing = new Set(Object.keys(baseById).filter(id => !byId[id] && !mergedById[id] && !folded.has(id)));
      recordFolds(base, side, hb, hooks, decode, missing, (from, to) => {
        const target = byId[to], prior = baseById[to];
        return !!target && !!prior && !!mergedById[to] && target.cat === baseById[from]?.cat;
      }, (from, to) => {
        if (evidence.has(from) && evidence.get(from) !== to) evidence.set(from, null);
        else evidence.set(from, to);
      });
    }
    for (const [from, to] of evidence) if (to) folded.set(from, to);
  }
  return {
    hasBase: !!base,
    base: hb,
    mine: hm,
    theirs: ht,
    out: {
      tagId: hout.tagId,
      tagOf: function (id) { return hout.tagOf(id) || ht.tagOf(id) || hm.tagOf(id) || hb.tagOf(id); }
    },
    refit: {
      mine: registryRenamed(mineById, mergedById, folded),
      theirs: registryRenamed(theirById, mergedById, folded)
    },
    refitTag: (id, includeFolds) => hout.tagOf(includeFolds ? folded.get(id) ?? id : id),
    decode: decode
  };
}

function readCell(html: string, hooks: TagHooks, decode: MergeDecoder): CellRead {
  let media = false;
  const cell = decode(html, { tagId: hooks.tagId, onMedia: function () { media = true; } });
  return { cell: cell, media: media };
}

export function refitCell(html: string, side: "mine" | "theirs", ctx: TextMergeContext): string {
  if (!ctx.refit[side] || html.indexOf("tag-anchor") === -1) return html;
  const relabel = (includeFolds: boolean) => replaceTagAnchorLabels(html, (cat, name) => {
    const id = ctx[side].tagId(cat, name);
    const previous = ctx[side].tagOf(id), next = ctx.refitTag(id, includeFolds);
    return previous && next && (previous.cat !== next.cat || previous.name !== next.name) ? next : null;
  });
  const refitted = relabel(true);
  if (refitted === html) return html;
  // why: Reading adjacent occurrences of the same tag can spread a link, comment anchor or direction across them.
  const marks = (value: string) => ctx.decode(value, { media: true }).map(withoutTags);
  const original = marks(html);
  if (sameCell(original, marks(refitted))) return refitted;
  const renamed = relabel(false);
  return renamed !== refitted && sameCell(original, marks(renamed)) ? renamed : html;
}

export function textFieldUnchanged(base: unknown, value: unknown, side: "mine" | "theirs", ctx: TextMergeContext): boolean {
  if (typeof base !== "string" || typeof value !== "string") return base === value;
  let sameIds = true;
  const renamed = replaceTagAnchorLabels(base, (cat, name) => {
    const id = ctx.base.tagId(cat, name);
    const previous = ctx.base.tagOf(id), next = ctx[side].tagOf(id);
    if (previous && next && previous.cat === next.cat && previous.name !== next.name &&
        ctx[side].tagId(next.cat, next.name) === id) return next;
    if (ctx[side].tagId(cat, name) !== id) sameIds = false;
    return null;
  });
  return sameIds && renamed === value;
}

export function mergeTextField(base: unknown, mine: unknown, theirs: unknown, ctx: TextMergeContext): TextMerge {
  const bv = base == null ? "" : String(base), mv = mine == null ? "" : String(mine), tv = theirs == null ? "" : String(theirs);
  const hasBase = ctx.hasBase && base !== undefined;
  if (mv === tv) return { html: refitCell(tv, "theirs", ctx), outcome: "same" };

  const M = readCell(mv, ctx.mine, ctx.decode), T = readCell(tv, ctx.theirs, ctx.decode);
  const B = !hasBase ? null : bv === mv ? M : bv === tv ? T : readCell(bv, ctx.base, ctx.decode);
  if (M.media || T.media || (B && B.media)) {
    if (hasBase && mv === bv) return { html: tv, outcome: "theirs" };
    if (hasBase && tv === bv) return { html: mv, outcome: "mine" };
    return { html: tv, outcome: "conflict" };
  }
  if (sameCell(M.cell, T.cell)) return { html: refitCell(tv, "theirs", ctx), outcome: "same" };
  if (!hasBase) return { html: refitCell(tv, "theirs", ctx), outcome: "conflict" };

  const O = B as CellRead;
  const mineChanged = mv !== bv && !sameCell(M.cell, O.cell);
  const theirsChanged = tv !== bv && !sameCell(T.cell, O.cell);
  if (!mineChanged) return { html: refitCell(tv, "theirs", ctx), outcome: "theirs" };
  if (!theirsChanged) return { html: refitCell(mv, "mine", ctx), outcome: "mine" };

  const r = mergeCells(O.cell, M.cell, T.cell);
  if (r.conflict) return { html: refitCell(tv, "theirs", ctx), outcome: "conflict" };
  const res: TextMerge = sameCell(r.cell, T.cell) ? { html: refitCell(tv, "theirs", ctx), outcome: "theirs" }
    : sameCell(r.cell, M.cell) ? { html: refitCell(mv, "mine", ctx), outcome: "mine" }
    : { html: toHtml(r.cell, { tagOf: ctx.out.tagOf }), outcome: "merged" };
  if (!r.markConflicts) return res;
  return { html: res.html, outcome: "conflict", marks: true, withMine: res.outcome !== "theirs" };
}
