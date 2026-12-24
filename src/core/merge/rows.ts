import { normalizeImageRef } from "../../../shared/blob-policy.ts";
import { GALLERY_FIELDS, ROW_FIELDS } from "../document/fields.ts";
import { galleryFieldKey, rowSlots } from "../document/gallery.ts";
import type { GallerySide } from "../document/gallery.ts";
import { idMap } from "../document/id-map.ts";
import { canonicalSourceJson } from "../document/load-ids.ts";
import type { Clock, IdSource } from "../document/ports.ts";
import { conflictRecordLabel, conflictRecordOf, RECORD_CONFLICT_FIELD } from "../document/record-conflict.ts";
import type { ConflictRecord } from "../document/record-conflict.ts";
import { escapeHtml, storedImageHtml } from "../document/text-policy.ts";
import { hasSetLength } from "../document/timing.ts";
import { MERGED_GALLERY_FIELDS, galleryContentKey, mergeGallery } from "./gallery.ts";
import { mergeTextField, refitCell, textFieldUnchanged } from "./text-field.ts";
import type { TextMergeContext } from "./text-field.ts";

interface Identified {
  id: string;
}

export interface MergeRow extends Identified {
  status?: unknown;
  lengthSeconds?: unknown;
  paragraphStart?: unknown;
  imageRef?: unknown;
  imageName?: unknown;
  imageAnnotation?: unknown;
  updatedAt?: unknown;
  updatedBy?: unknown;
  [key: string]: unknown;
}

interface MergeReply extends Identified {
  createdAt?: string | null | undefined;
  updatedAt?: string | null | undefined;
  [key: string]: unknown;
}

export interface MergeComment extends Identified {
  body?: unknown;
  resolved?: unknown;
  resolvedBy?: unknown;
  resolvedAt?: string | null | undefined;
  assignee?: unknown;
  createdAt?: string | null | undefined;
  updatedAt?: string | null | undefined;
  replies?: MergeReply[] | null | undefined;
  [key: string]: unknown;
}

export interface RowSide {
  rows: MergeRow[];
  comments?: MergeComment[] | null | undefined;
}

export interface MergeConflict {
  rowId: string | null;
  field: string;
  mine: unknown;
  theirs: unknown;
  name?: string;
  record?: ConflictRecord;
  author?: string;
}

export interface MergeStats {
  rowsFromThem: number;
  rowsFromMe: number;
  rowsAddedByMe: number;
  rowsAddedByThem: number;
}

interface RowMergeContext {
  text: TextMergeContext;
  conflicts: MergeConflict[];
  stats: MergeStats;
  clock: Clock;
  editor: () => string;
}

interface CardPorts {
  ids: IdSource;
  clock: Clock;
  editor: () => string;
}

function jsonCopy<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }

export function byId<T extends Identified>(list: readonly T[] | null | undefined): Record<string, T> {
  const map = idMap<T>();
  (list || []).forEach(function (item) { map[item.id] = item; });
  return map;
}

export function rowFieldKey(row: Readonly<Record<string, unknown>> | null | undefined, f: string): unknown {
  if (!row) return null;
  if (GALLERY_FIELDS[f]) return galleryFieldKey(row, f);
  if (f === "imageRef") {
    const r = row.imageRef as { sha256?: unknown } | null | undefined;
    return r && typeof r === "object" && typeof r.sha256 === "string" ? r.sha256 : null;
  }
  return row[f] || null;
}

export function rowContentEqual(a: Readonly<Record<string, unknown>> | null | undefined, b: Readonly<Record<string, unknown>> | null | undefined): boolean {
  return !!a && !!b && rowEditedContentEqual(a, b) && (a.paragraphStart === true) === (b.paragraphStart === true);
}

function rowEditedContentEqual(a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>): boolean {
  return ROW_FIELDS.every(function (f) { return rowFieldKey(a, f) === rowFieldKey(b, f); }) &&
    setLengthOf(a) === setLengthOf(b);
}

function setLengthOf(row: { lengthSeconds?: unknown }): number | null {
  return hasSetLength(row) ? row.lengthSeconds : null;
}

function isTextField(f: string): boolean {
  return !GALLERY_FIELDS[f] && f !== "imageRef";
}

type BeatLinks = { readonly comments?: unknown; readonly sections?: unknown };

function linkedTo(doc: BeatLinks, id: unknown): string {
  const linked = (list: unknown, key: string) => (Array.isArray(list) ? list as unknown[] : [])
    .filter(item => !!item && typeof item === "object" && (item as Record<string, unknown>)[key] === id);
  return canonicalSourceJson([linked(doc.comments, "rowId"), linked(doc.sections, "firstSceneId")]);
}

function unstamped(row: Readonly<Record<string, unknown>>): string {
  return canonicalSourceJson(Object.fromEntries(Object.entries(row).filter(([key]) => key !== "updatedAt" && key !== "updatedBy")));
}

function pictureNames(row: unknown): string {
  return JSON.stringify(rowSlots(row).map(slot => slot.name || ""));
}

export function rowUnchanged(b: Readonly<Record<string, unknown>>, row: Readonly<Record<string, unknown>>, side: "mine" | "theirs", text: TextMergeContext,
  docs: { readonly original: BeatLinks; readonly kept: BeatLinks }): boolean {
  if (pictureNames(b) !== pictureNames(row)) return false;
  if (rowContentEqual(b, row)) return true;
  const compared = { ...row };
  for (const field of ROW_FIELDS) {
    if (!isTextField(field)) continue;
    if (!textFieldUnchanged(b[field], row[field], side, text)) return false;
    compared[field] = b[field];
  }
  return unstamped(b) === unstamped(compared) && linkedTo(docs.original, b.id) === linkedTo(docs.kept, b.id);
}

function oneSideCopy(row: MergeRow, side: "mine" | "theirs", text: TextMergeContext): MergeRow {
  const copy = jsonCopy(row);
  ROW_FIELDS.forEach(function (f) {
    const v = copy[f];
    if (isTextField(f) && typeof v === "string") copy[f] = refitCell(v, side, text);
  });
  return copy;
}

export function commentContentEqual(a: MergeComment | null | undefined, b: MergeComment | null | undefined): boolean {
  if (!a || !b) return false;
  if ((a.body || "") !== (b.body || "")) return false;
  if (!!a.resolved !== !!b.resolved) return false;
  if ((a.assignee || "") !== (b.assignee || "")) return false;
  if (JSON.stringify(a.replies || []) !== JSON.stringify(b.replies || [])) return false;
  return true;
}

const RESOLUTION_FIELDS = ["resolved", "resolvedBy", "resolvedAt"];

function recordKeys(...records: Readonly<Record<string, unknown>>[]): string[] {
  return [...new Set(records.flatMap(record => Object.keys(record)))];
}

function fieldValue(record: Readonly<Record<string, unknown>>, field: string): unknown {
  return Object.hasOwn(record, field) ? record[field] : undefined;
}

function fieldEqual(a: unknown, b: unknown): boolean {
  const left = a === "" ? null : a ?? null;
  const right = b === "" ? null : b ?? null;
  return left === right || (typeof left === "object" && typeof right === "object" &&
    canonicalSourceJson(left) === canonicalSourceJson(right));
}

function replyContentEqual(a: MergeReply, b: MergeReply): boolean {
  return recordKeys(a, b).every(field => field === "updatedAt" ||
    fieldEqual(fieldValue(a, field), fieldValue(b, field)));
}

function commentResolution(comment: MergeComment) {
  return {
    resolved: !!comment.resolved,
    resolvedBy: comment.resolved ? comment.resolvedBy || null : null,
    resolvedAt: comment.resolved ? comment.resolvedAt || null : null
  };
}

function mergeFields<T extends MergeReply>(
  base: Readonly<Record<string, unknown>>, preferred: T, other: T, except: readonly string[] = []
): T {
  const entries = recordKeys(preferred, other).map(field => {
    const first = fieldValue(preferred, field);
    if (except.includes(field)) return [field, first];
    const second = fieldValue(other, field);
    const original = fieldValue(base, field);
    return [field, fieldEqual(first, original) && !fieldEqual(second, original) ? second : first];
  });
  return Object.fromEntries(entries) as T;
}

function threadCardKey(record: Extract<ConflictRecord, { list: "comments" }>, body: unknown): string {
  return JSON.stringify([record.id, record.replyId, body || ""]);
}

function threadCards(side: RowSide): Set<string> {
  const keys = new Set<string>();
  for (const comment of side.comments || []) {
    const record = conflictRecordOf(comment);
    if (record?.list === "comments") keys.add(threadCardKey(record, comment.body));
  }
  return keys;
}

interface ThreadConflicts {
  readonly mine: ReadonlySet<string>;
  readonly theirs: ReadonlySet<string>;
  readonly conflicts: MergeConflict[] | undefined;
}

function mergeBody(
  base: MergeReply | undefined, mine: MergeReply, theirs: MergeReply, thread: MergeComment, ctx: ThreadConflicts, replyId?: string
): unknown {
  if (fieldEqual(mine.body, theirs.body)) return theirs.body;
  const record = { list: "comments", id: thread.id, field: "body", ...(replyId === undefined ? {} : { replyId }) } as const;
  const diskHasMine = ctx.theirs.has(threadCardKey(record, mine.body));
  const mineHasDisk = ctx.mine.has(threadCardKey(record, theirs.body));
  if (diskHasMine) return theirs.body;
  if (mineHasDisk) return mine.body;
  if (base && fieldEqual(theirs.body, base.body)) return mine.body;
  if (base && fieldEqual(mine.body, base.body)) return theirs.body;
  const author = typeof mine.author === "string" && mine.author ? mine.author : undefined;
  ctx.conflicts?.push({
    rowId: typeof thread.rowId === "string" ? thread.rowId : null, field: RECORD_CONFLICT_FIELD,
    mine: mine.body, theirs: theirs.body, record, ...(author && { name: author, author })
  });
  return theirs.body;
}

function mergeResolution(base: MergeComment, mine: MergeComment, theirs: MergeComment) {
  const original = commentResolution(base), m = commentResolution(mine), t = commentResolution(theirs);
  if (fieldEqual(m, original)) return t;
  if (fieldEqual(t, original)) return m;
  return t.resolved && (!m.resolved || (t.resolvedAt || "") >= (m.resolvedAt || "")) ? t : m;
}

function mergeThreadReplies(base: MergeComment | undefined, mine: MergeComment, theirs: MergeComment, thread: MergeComment, ctx: ThreadConflicts): MergeReply[] {
  const baseReplies = byId(base?.replies), mineReplies = byId(mine.replies), theirReplies = byId(theirs.replies);
  const replies: MergeReply[] = [];
  for (const id of recordKeys(mineReplies, theirReplies)) {
    const before = baseReplies[id], local = mineReplies[id], disk = theirReplies[id];
    if (local && disk) {
      const localNewer = (local.updatedAt || "") > (disk.updatedAt || "");
      const winner = localNewer ? local : disk, loser = localNewer ? disk : local;
      const merged = before ? mergeFields(before, winner, loser) : { ...disk };
      merged.body = mergeBody(before, local, disk, thread, ctx, id);
      replies.push(merged);
    } else {
      const kept = local || disk;
      if (kept && (!before || !replyContentEqual(before, kept))) replies.push(kept);
    }
  }
  return replies.sort(byReplyTime);
}

function byReplyTime(a: MergeReply, b: MergeReply): number {
  return (a.createdAt || "").localeCompare(b.createdAt || "");
}

export function mergeRows(base: RowSide | null | undefined, mine: RowSide, theirs: RowSide, ctx: RowMergeContext): MergeRow[] {
  const conflicts = ctx.conflicts, stats = ctx.stats;
  const baseRows = byId(base && base.rows), mineRows = byId(mine.rows), theirRows = byId(theirs.rows);
  const merged: MergeRow[] = [];
  const placed = idMap<boolean>();

  function mergeRow(b: MergeRow | undefined, m: MergeRow, t: MergeRow): MergeRow {
    const out = jsonCopy(t);
    let tookMine = false, tookTheirs = false;
    ROW_FIELDS.filter(isTextField).forEach(function (f) {
      const r = mergeTextField(b ? (b[f] == null ? "" : b[f]) : undefined, m[f], t[f], ctx.text);
      if (r.html !== (t[f] == null ? "" : String(t[f]))) out[f] = r.html;
      if (r.outcome === "mine" || r.outcome === "merged" || r.withMine) tookMine = true;
      if (r.outcome === "theirs" || r.outcome === "merged" || r.outcome === "conflict") tookTheirs = true;
      if (r.outcome === "conflict") conflicts.push({ rowId: t.id, field: f, mine: m[f] || null, theirs: t[f] || null });
    });
    const mineGallery = galleryContentKey(m), theirGallery = galleryContentKey(t);
    if (mineGallery !== theirGallery) {
      const gallery = mergeGallery(b as GallerySide | undefined, m as GallerySide, t as GallerySide);
      const mergedKey = galleryContentKey(gallery);
      if (mergedKey !== theirGallery) {
        MERGED_GALLERY_FIELDS.forEach(function (f) {
          if (gallery[f] === undefined) Reflect.deleteProperty(out, f); else out[f] = gallery[f];
        });
        tookMine = true;
      }
      if (mergedKey !== mineGallery || gallery.conflicts.length) tookTheirs = true;
      gallery.conflicts.forEach(function (c) { conflicts.push({ rowId: t.id, field: "imageRef", ...c }); });
    }
    const rank: Record<string, number> = { todo: 0, ready: 1, shot: 2 };
    out.status = (rank[m.status as string] || 0) >= (rank[t.status as string] || 0) ? m.status : t.status;
    const ml = setLengthOf(m), tl = setLengthOf(t), bl = b ? setLengthOf(b) : null;
    if (ml !== tl) {
      const useMine = b ? (tl === bl) : (tl === null);
      const len = useMine ? ml : tl;
      if (len === null) delete out.lengthSeconds; else out.lengthSeconds = len;
      if (useMine) tookMine = true; else tookTheirs = true;
    }
    const mp = m.paragraphStart === true, tp = t.paragraphStart === true, bp = b?.paragraphStart === true;
    if (mp !== tp) {
      const useMine = b ? tp === bp : !tp;
      if (useMine ? mp : tp) out.paragraphStart = true; else delete out.paragraphStart;
    }
    if (tookMine) {
      out.updatedAt = ctx.clock.nowIso();
      out.updatedBy = ctx.editor();
      stats.rowsFromMe++;
    } else if (b ? tookTheirs : !rowEditedContentEqual({}, t)) {
      stats.rowsFromThem++;
    }
    return out;
  }

  theirs.rows.forEach(function (t) {
    const b = baseRows[t.id], m = mineRows[t.id];
    if (!m) {
      if (b && rowUnchanged(b, t, "theirs", ctx.text, { original: base ?? {}, kept: theirs })) return;
      merged.push(oneSideCopy(t, "theirs", ctx.text));
      placed[t.id] = true;
      return;
    }
    merged.push(mergeRow(b, m, t));
    placed[t.id] = true;
  });

  mine.rows.forEach(function (m, idxInMine) {
    if (placed[m.id] || theirRows[m.id]) return;
    const b = baseRows[m.id];
    if (b && rowUnchanged(b, m, "mine", ctx.text, { original: base ?? {}, kept: mine })) return;
    if (!b) stats.rowsAddedByMe++;
    let anchorIdx = -1;
    for (let k = idxInMine - 1; k >= 0; k--) {
      const prevId = (mine.rows[k] as MergeRow).id;
      for (let j = 0; j < merged.length; j++) {
        if ((merged[j] as MergeRow).id === prevId) { anchorIdx = j; break; }
      }
      if (anchorIdx !== -1) break;
    }
    const copy = oneSideCopy(m, "mine", ctx.text);
    if (anchorIdx === -1) merged.unshift(copy);
    else merged.splice(anchorIdx + 1, 0, copy);
    placed[m.id] = true;
  });

  theirs.rows.forEach(function (t) { if (!baseRows[t.id] && !mineRows[t.id]) stats.rowsAddedByThem++; });

  if (base) {
    const commonOrder = (side: RowSide): string => JSON.stringify(side.rows
      .filter(row => baseRows[row.id] && mineRows[row.id] && theirRows[row.id]).map(row => row.id));
    const originalOrder = commonOrder(base);
    if (commonOrder(mine) !== originalOrder && commonOrder(theirs) === originalOrder) {
      const survivors = byId(merged);
      const ordered = mine.rows.filter(row => survivors[row.id]).map(row => survivors[row.id] as MergeRow);
      theirs.rows.forEach(function (row, index) {
        const survivor = survivors[row.id];
        if (!survivor || mineRows[row.id]) return;
        let anchor = -1;
        for (let i = index - 1; i >= 0 && anchor === -1; i--) {
          anchor = ordered.findIndex(item => item.id === theirs.rows[i]?.id);
        }
        ordered.splice(anchor + 1, 0, survivor);
      });
      return ordered;
    }
  }
  return merged;
}

export function mergeComments(
  base: RowSide | null | undefined, mine: RowSide, theirs: RowSide, mode?: "prepared-draft", conflicts?: MergeConflict[]
): MergeComment[] {
  const baseC = byId(base && base.comments), mineC = byId(mine.comments), theirC = byId(theirs.comments);
  const mergedComments: MergeComment[] = [];
  const seen = idMap<boolean>();
  const ctx = mode === "prepared-draft" ? null : { mine: threadCards(mine), theirs: threadCards(theirs), conflicts };
  function newer(a: MergeComment, b2: MergeComment): MergeComment {
    return (a.updatedAt || a.createdAt || "") >= (b2.updatedAt || b2.createdAt || "") ? a : b2;
  }
  Object.keys(theirC).concat(Object.keys(mineC)).forEach(function (id) {
    if (seen[id]) return;
    seen[id] = true;
    const m = mineC[id], t = theirC[id], b = baseC[id];
    let pick: MergeComment;
    if (m && t) {
      const preferred = newer(m, t);
      // why: Draft preparation has already saved competing text as replies using recovery's two-way rules.
      if (b && ctx) {
        const merged = mergeFields(b, preferred, preferred === m ? t : m, ["replies", ...RESOLUTION_FIELDS]);
        if (m.kind !== "conflict" && t.kind !== "conflict") merged.body = mergeBody(b, m, t, merged, ctx);
        mergedComments.push(jsonCopy({ ...merged, ...mergeResolution(b, m, t), replies: mergeThreadReplies(b, m, t, merged, ctx) }));
        return;
      }
      pick = jsonCopy(preferred);
      pick.resolved = !!(m.resolved || t.resolved);
      if (m.resolved && t.resolved) {
        if ((t.resolvedAt || "") >= (m.resolvedAt || "")) {
          pick.resolvedBy = t.resolvedBy || null; pick.resolvedAt = t.resolvedAt || null;
        } else {
          pick.resolvedBy = m.resolvedBy || null; pick.resolvedAt = m.resolvedAt || null;
        }
      } else if (m.resolved) {
        pick.resolvedBy = m.resolvedBy || null; pick.resolvedAt = m.resolvedAt || null;
      } else if (t.resolved) {
        pick.resolvedBy = t.resolvedBy || null; pick.resolvedAt = t.resolvedAt || null;
      } else {
        pick.resolvedBy = null; pick.resolvedAt = null;
      }
      const mineAssignee = m.assignee || "", theirAssignee = t.assignee || "";
      if (b && [mineAssignee, theirAssignee].includes(b.assignee || "")) {
        pick.assignee = theirAssignee === (b.assignee || "") ? mineAssignee : theirAssignee;
      } else if (!pick.assignee) pick.assignee = mineAssignee || theirAssignee;
    }
    else if (t && !m) { if (b && commentContentEqual(b, t)) return; pick = jsonCopy(t); }
    else { if (b && commentContentEqual(b, m)) return; pick = jsonCopy(m as MergeComment); }
    if (m && t) {
      if (ctx && m.kind !== "conflict" && t.kind !== "conflict") {
        pick.body = mergeBody(b, m, t, pick, ctx);
        pick.replies = jsonCopy(mergeThreadReplies(b, m, t, pick, ctx));
      } else {
        const replies = byId(m.replies);
        (t.replies || []).forEach(function (r) { replies[r.id] = r; });
        pick.replies = jsonCopy(Object.keys(replies).map(function (k) { return replies[k] as MergeReply; }).sort(byReplyTime));
      }
    }
    mergedComments.push(pick);
  });
  return mergedComments;
}

export function conflictComment(c: MergeConflict, ports: CardPorts): MergeComment {
  const image = c.field === "imageRef";
  const record = c.record, thread = record?.list === "comments";
  const plain = (!!record && !thread) || c.field === "title";
  const label = c.record ? conflictRecordLabel(c.record, c.name) : c.field === "audioText" ? "Audio" : c.field === "visualText" ? "Visual" :
    c.field === "title" ? "Title" : c.name === undefined ? "Visual image" : "Picture name “" + c.name + "”";
  const isEmpty = !c.mine;
  const bodyHtml = image ? storedImageHtml(c.mine)
    : plain ? escapeHtml(c.mine || "").replace(/\n/g, "<br>")
    : (c.mine || "");
  return {
    id: ports.ids.id("c"),
    // why: Older readers treat unknown record cards as audio edits, so only the record carries the beat.
    rowId: thread ? null : c.rowId,
    field: image ? "visualImage" : c.field,
    imageValue: image ? (normalizeImageRef(c.mine) || null) : undefined,
    anchorId: null,
    quotedText: "",
    author: c.author ?? ports.editor(),
    body: bodyHtml,
    resolved: false,
    createdAt: ports.clock.nowIso(),
    updatedAt: ports.clock.nowIso(),
    kind: "conflict",
    conflictField: label,
    emptyValue: isEmpty,
    titleValue: plain ? (c.mine || "") : thread ? undefined : c.name,
    ...(record && { conflictRecord: thread && c.rowId ? { ...record, beatId: c.rowId } : record }),
    replies: []
  };
}
