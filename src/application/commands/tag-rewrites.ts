import type { CellRewrite, RewritePlanner } from "./document-edit.ts";
import type { DocumentView } from "../session/document-session.ts";
import type { TextServices } from "../text/services.ts";
import { isRuledTagCategory, normalizeTagName } from "../../core/document/tags.ts";
import type { TagName } from "../../core/document/tags.ts";
import { keepEditedOccurrence, renameTagCascade } from "../../core/production/tag-rename.ts";
import type { TagRenameBlock, TagRenameStep } from "../../core/production/tag-rename.ts";
import { registryEntry, retagCell } from "../../core/production/tags.ts";
import { toHtml } from "../../core/text/html.ts";
import { cappedName } from "../../core/document/text-policy.ts";
import { editCues } from "../../core/text/cues.ts";
import { holdsMedia, namedTagId } from "../../core/text/runs.ts";
import type { Run } from "../../core/text/runs.ts";

type RetagText<Body> = Pick<TextServices<Body>, "cellOf" | "scriptCellOf" | "productionReaders" | "inertBody" | "retagBody" | "sanitizeHtml">;

interface CellCopy {
  readonly id: string;
  visualText: unknown;
  audioText: unknown;
  [field: string]: unknown;
}

const TAGGED_FIELDS = Object.freeze(["visualText", "audioText"] as const);

function htmlOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function retagInHtml<Body>(text: RetagText<Body>, html: string, cat: string, target: string, toName: string | null): string {
  const body = text.inertBody(html);
  return text.sanitizeHtml(text.retagBody(body, cat, target, toName));
}

function copies(doc: DocumentView): CellCopy[] {
  return doc.rows.map(function (row) { return { id: row.id, visualText: row.visualText, audioText: row.audioText }; });
}

function retagOne<Body>(text: RetagText<Body>, rows: CellCopy[], tag: TagName, toName: string | null): { mentions: number; rewrites: CellRewrite[] } {
  const target = normalizeTagName(tag.name);
  const toId = toName === null ? null : namedTagId(tag.cat, toName);
  const out = { mentions: 0, rewrites: [] as CellRewrite[] };
  rows.forEach(function (row) {
    TAGGED_FIELDS.forEach(function (field) {
      const html = htmlOf(row[field]);
      const mentions = text.productionReaders.tagsInField(html).filter(function (t) {
        return t.catId === tag.cat && normalizeTagName(t.name) === target;
      }).length;
      if (!mentions) return;
      out.mentions += mentions;
      const next = holdsMedia(text.scriptCellOf(html)) ? retagInHtml(text, html, tag.cat, target, toName) : retagCell(html, tag.cat, target, toId, text);
      row[field] = next;
      out.rewrites.push({ rowId: row.id, field: field, html: next });
    });
  });
  return out;
}

function retagAll<Body>(text: RetagText<Body>, doc: DocumentView, tags: readonly TagName[], toName: string | null): { mentions: number; rewrites: CellRewrite[] } {
  const rows = copies(doc);
  const latest = new Map<string, CellRewrite>();
  let mentions = 0;
  tags.forEach(function (tag) {
    const found = retagOne(text, rows, tag, toName);
    mentions += found.mentions;
    found.rewrites.forEach(function (r) { latest.set(r.rowId + "\u0000" + r.field, r); });
  });
  return { mentions: mentions, rewrites: Array.from(latest.values()) };
}

export interface TagRenamePlan {
  readonly rewrites: readonly CellRewrite[];
  readonly updated: number;
  readonly blocked: TagRenameBlock | null;
  readonly cascade: readonly TagRenameStep[];
}

export type TagRenamePlanner = (doc: DocumentView) => TagRenamePlan;

export interface TagRenameOccurrence {
  readonly rowId: string;
  readonly field: (typeof TAGGED_FIELDS)[number];
  readonly ordinal: number;
  readonly offset?: number;
  readonly original?: string;
  readonly before: readonly Run[];
  readonly edited: readonly Run[];
}

function renamedName(doc: DocumentView, tag: TagName, toName: string): string {
  const from = registryEntry(doc.productionTags, tag.cat, tag.name), into = registryEntry(doc.productionTags, tag.cat, toName);
  return into && into !== from ? into.name : toName;
}

function renameRuled<Body>(text: RetagText<Body>, doc: DocumentView, tag: TagName, toName: string, occurrence?: TagRenameOccurrence): TagRenamePlan {
  const places: { rowId: string; field: string; cell: readonly Run[] }[] = [];
  for (const row of doc.rows) {
    for (const field of TAGGED_FIELDS) {
      const html = htmlOf(row[field]);
      if (!text.productionReaders.tagsInField(html).some(function (t) { return isRuledTagCategory(t.catId); })) continue;
      places.push({ rowId: row.id, field: field, cell: text.scriptCellOf(html) });
    }
  }
  const done = renameTagCascade(places.map(function (p) { return p.cell; }), doc.productionTags, tag.cat, tag.name, renamedName(doc, tag, toName));
  if ("blocked" in done) return { rewrites: [], updated: 0, blocked: done.blocked, cascade: [] };
  const rewrites: CellRewrite[] = [];
  for (let i = 0; i < done.cells.length; i++) {
    let cell = done.cells[i] as readonly Run[];
    const place = places[i] as (typeof places)[number];
    if (cell === place.cell) continue;
    if (occurrence && occurrence.rowId === place.rowId && occurrence.field === place.field) {
      const kept = keepEditedOccurrence(cell, tag.cat, toName, occurrence.ordinal, occurrence.before, occurrence.edited);
      if ("blocked" in kept) return { rewrites: [], updated: 0, blocked: { why: "inner", label: kept.blocked, other: tag, to: toName }, cascade: [] };
      cell = kept.cell;
    }
    rewrites.push({ rowId: place.rowId, field: place.field, html: toHtml(cell) });
  }
  return { rewrites: rewrites, updated: done.updated, blocked: null, cascade: done.steps };
}

export function renameRewrites<Body>(text: RetagText<Body>, tag: TagName, toName: string, occurrence?: TagRenameOccurrence): TagRenamePlanner {
  return function (doc) {
    if (isRuledTagCategory(tag.cat)) return renameRuled(text, doc, tag, toName, occurrence);
    return { rewrites: retagAll(text, doc, [tag], toName).rewrites, updated: 0, blocked: null, cascade: [] };
  };
}

export function retagRewrites<Body>(text: RetagText<Body>, tags: readonly TagName[], toName: string | null): RewritePlanner {
  return function (doc) { return retagAll(text, doc, tags, toName).rewrites; };
}

export function removeCueRewrites<Body>(text: RetagText<Body>, name: string): RewritePlanner {
  const key = normalizeTagName(name);
  return doc => doc.rows.flatMap(row => TAGGED_FIELDS.flatMap(field => {
    const html = htmlOf(row[field]);
    if (!text.productionReaders.tagsInField(html).some(tag => tag.cue && normalizeTagName(tag.name) === key)) return [];
    const next = editCues(text.scriptCellOf(html), cue => normalizeTagName(cappedName(cue, 80)) === key, null);
    return [{ rowId: row.id, field, html: toHtml(next) }];
  }));
}

export function retagMentions<Body>(text: RetagText<Body>, doc: DocumentView | null, tags: readonly TagName[]): number {
  return doc ? retagAll(text, doc, tags, null).mentions : 0;
}
