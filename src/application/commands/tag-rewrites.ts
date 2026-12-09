import type { CellRewrite, RewritePlanner } from "./document-edit.ts";
import type { DocumentView } from "../session/document-session.ts";
import type { TextServices } from "../text/services.ts";
import { isRuledTagCategory, normalizeTagName } from "../../core/document/tags.ts";
import type { TagName } from "../../core/document/tags.ts";
import { renameTagWords } from "../../core/production/tag-rename.ts";
import { registryEntry, retagCell } from "../../core/production/tags.ts";
import { toHtml } from "../../core/text/html.ts";
import { holdsMedia, namedTagId } from "../../core/text/runs.ts";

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
  readonly blocked: TagName | null;
}

export type TagRenamePlanner = (doc: DocumentView) => TagRenamePlan;

function renamedName(doc: DocumentView, tag: TagName, toName: string): string {
  const from = registryEntry(doc.productionTags, tag.cat, tag.name), into = registryEntry(doc.productionTags, tag.cat, toName);
  return into && into !== from ? into.name : toName;
}

function renameRuled<Body>(text: RetagText<Body>, doc: DocumentView, tag: TagName, toName: string): TagRenamePlan {
  const target = normalizeTagName(tag.name), name = renamedName(doc, tag, toName);
  const rewrites: CellRewrite[] = [];
  let updated = 0;
  for (const row of doc.rows) {
    for (const field of TAGGED_FIELDS) {
      const html = htmlOf(row[field]);
      const found = text.productionReaders.tagsInField(html).some(function (t) {
        return t.catId === tag.cat && normalizeTagName(t.name) === target;
      });
      if (!found) continue;
      const done = renameTagWords(text.scriptCellOf(html), tag.cat, target, name);
      if ("blocked" in done) return { rewrites: [], updated: 0, blocked: done.blocked };
      updated += done.updated;
      rewrites.push({ rowId: row.id, field: field, html: toHtml(done.cell) });
    }
  }
  return { rewrites: rewrites, updated: updated, blocked: null };
}

export function renameRewrites<Body>(text: RetagText<Body>, tag: TagName, toName: string): TagRenamePlanner {
  return function (doc) {
    if (isRuledTagCategory(tag.cat)) return renameRuled(text, doc, tag, toName);
    return { rewrites: retagAll(text, doc, [tag], toName).rewrites, updated: 0, blocked: null };
  };
}

export function retagRewrites<Body>(text: RetagText<Body>, tags: readonly TagName[], toName: string | null): RewritePlanner {
  return function (doc) { return retagAll(text, doc, tags, toName).rewrites; };
}

export function retagMentions<Body>(text: RetagText<Body>, doc: DocumentView | null, tags: readonly TagName[]): number {
  return doc ? retagAll(text, doc, tags, null).mentions : 0;
}
