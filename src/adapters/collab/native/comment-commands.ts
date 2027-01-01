import * as Y from "yjs";
import type { DocumentComment } from "../../../core/document/validated.ts";
import { cappedText, plainName, typedText, textOf } from "../../../core/document/text-policy.ts";
import { conflictRecordOf } from "../../../core/document/record-conflict.ts";
import type { ConflictRecord } from "../../../core/document/record-conflict.ts";
import { renameNativeHeading } from "./heading-commands.ts";
import { changeNativePackaging } from "./packaging.ts";
import { changeNativeRegistry } from "./registry-commands.ts";
import { isValidNativeRank, nativeRankBetween } from "./rank.ts";
import { nativeLiveBeatRecord } from "./live-beat.ts";
import { copyArgument, nativeRecordId, RECORD_UNCHANGED, RECORD_WRITTEN, refuseRecord, transactRecord, writeRecordFields } from "./record-values.ts";
import type { NativeRecordOutcome } from "./record-values.ts";
import type { NativeEditingScript } from "./script.ts";
import type { Run } from "../../../core/text/runs.ts";
import { planNativeCommentMark } from "./format-commands.ts";
import { anchorNativeCell, editNativeTitle, isCapturedNativeComment, nativeAvailability, nativeLiveRange, nativeMovedCommentRange, nativeRangeSnapshot, replaceNativeRowCell } from "./text-commands.ts";
import type { NativeEditStamp, NativeTextRange } from "./text-commands.ts";
import { decodeNativeValue, encodeNativeValue, mintNativeId, nativeFieldKey, nativeWellFormed, plainRecordArgument } from "./values.ts";

export interface NativeCommentTarget {
  readonly comment: string;
  readonly reply?: string;
}

export interface NativeNewReply {
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
}

export interface NativeNewComment extends NativeNewReply {
  readonly field: "title" | "audioText" | "visualText" | "visualImage";
  readonly rowId: string | null;
  readonly anchorId: string | null;
  readonly quotedText: string;
  readonly range?: NativeTextRange | readonly NativeTextRange[];
}

export interface NativeCommentResolution {
  readonly by: string;
  readonly at: string;
}

export interface NativeCommentBodyPorts {
  readonly sanitize: (html: string) => string;
}

export type NativeConflictValue =
  | { readonly kind: "title"; readonly title: string }
  | { readonly kind: "record"; readonly text: string }
  | { readonly kind: "text"; readonly runs: readonly Run[] };

export type NativeThreadCreation = { readonly kind: "written"; readonly created: string } | Extract<NativeRecordOutcome, { kind: "refused" }>;

const BODY = nativeFieldKey("body"), AUTHOR = nativeFieldKey("author"), RESOLVED = nativeFieldKey("resolved");
const RESOLVED_BY = nativeFieldKey("resolvedBy"), RESOLVED_AT = nativeFieldKey("resolvedAt"), ASSIGNEE = nativeFieldKey("assignee");

function named(value: unknown): value is string {
  return nativeWellFormed(value) && !!value.trim();
}

function timestamp(value: unknown): value is string {
  if (!nativeWellFormed(value)) return false;
  const time = new Date(value);
  return Number.isFinite(time.getTime()) && time.toISOString() === value;
}

function fieldsOf(input: NativeNewReply) {
  if (!plainRecordArgument(input)) throw new TypeError("Expected a plain reply");
  const { author, body, createdAt } = input;
  return { author, body, createdAt };
}

function validNew(input: NativeNewReply): boolean {
  return named(input.author) && plainName(input.author) === input.author && timestamp(input.createdAt);
}

function copyBodyArguments<T>(read: () => T, ports: NativeCommentBodyPorts) {
  const input = copyArgument(read), sanitize = copyArgument(() => ports.sanitize);
  return input && sanitize ? { value: { input: input.value, sanitize: sanitize.value } } : null;
}

function keptBody(body: unknown, sanitize: NativeCommentBodyPorts["sanitize"]): boolean {
  return nativeWellFormed(body) && copyArgument(() => sanitize(textOf(body)))?.value === body;
}

function insertRecord(root: Y.Map<Y.Map<unknown>>, key: string, fields: Record<string, unknown>, parent?: string): Extract<NativeRecordOutcome, { kind: "refused" }> | null {
  if (root.has(key)) return refuseRecord("taken");
  let last: string | null = null;
  for (const record of root.values()) {
    if (!(record instanceof Y.Map)) return refuseRecord("stored");
    if (record.get("removed") === true) continue;
    if (parent !== undefined && record.get("commentId") !== parent) continue;
    const rank: unknown = record.get("rank");
    if (!isValidNativeRank(rank)) return refuseRecord("stored");
    if (last === null || rank > last) last = rank;
  }
  const rank = nativeRankBetween(last, null);
  prepareThreadRecord(root, key, fields, rank, parent)();
  return null;
}

function prepareThreadRecord(root: Y.Map<Y.Map<unknown>>, key: string, fields: Record<string, unknown>, rank: string, parent?: string) {
  const entries = Object.entries(fields).map(([field, value]) => [nativeFieldKey(field), encodeNativeValue(value)] as const);
  return () => {
    const record = new Y.Map<unknown>();
    root.set(key, record);
    record.set("rank", rank);
    if (parent !== undefined) record.set("commentId", parent);
    else if (root.doc?.getMap("meta").get("format") === 4) record.set("replies", true);
    for (const [field, value] of entries) record.set(field, value);
  };
}

function replyKey(comment: string, reply: string): string {
  return JSON.stringify([comment, reply]);
}

export interface NativePastedComments {
  readonly copies: readonly DocumentComment[];
  readonly moves: readonly { id: string; from: string; to: string }[];
}

function threadList<T>(value: readonly T[] | null | undefined): value is readonly T[] {
  return Array.isArray(value);
}

export function planNativePastedComments(script: NativeEditingScript, { copies, moves }: NativePastedComments,
  created: ReadonlyMap<string, { narration: readonly Run[]; visual: readonly Run[] }>,
  ports: NativeCommentBodyPorts) {
  if (!threadList(copies) || !threadList(moves)) return null;
  const { roots, reader } = script;
  const writes: (() => void)[] = [], ids = new Set<string>();
  const location = nativeFieldKey("rowId");
  for (const { id, from, to } of moves) {
    const record = roots.comments.get(id), row = created.get(to);
    if (!nativeRecordId(id) || ids.has(id) || !nativeRecordId(from) || !row
      || !(record instanceof Y.Map) || record.get("removed") === true
      || decodeNativeValue(record.get(location))?.value !== from) return null;
    if (reader.hasBeatMarker(from)) {
      const anchor = decodeNativeValue(record.get(nativeFieldKey("anchorId")))?.value ?? id;
      if (!nativeRecordId(anchor) || reader.commentAnchor(anchor) ||
        ![row.narration, row.visual].some(cell => cell.some(run => run.marks.cmt?.includes(anchor)))) return null;
    }
    ids.add(id);
    const encoded = encodeNativeValue(to);
    writes.push(() => record.set(location, encoded));
  }
  if (!copies.length) return writes;
  let rank: string | null = null;
  for (const record of roots.comments.values()) {
    if (!(record instanceof Y.Map)) return null;
    if (record.get("removed") === true) continue;
    const stored: unknown = record.get("rank");
    if (!isValidNativeRank(stored)) return null;
    if (rank === null || stored > rank) rank = stored;
  }
  const clean = (value: Record<string, unknown>) => nativeWellFormed(value.author) && plainName(value.author) === value.author
    && keptBody(value.body, ports.sanitize);
  for (const { id, replies, ...fields } of copies) {
    const found = roots.comments.get(id), stored = found instanceof Y.Map && found.get("removed") === true ? found : null;
    if (!nativeRecordId(id) || ids.has(id) || !stored && roots.comments.has(id) || reader.commentAnchor(id)
      || fields.anchorId !== id || fields.kind !== "anchor" || !fields.rowId || !created.has(fields.rowId)
      || fields.field !== "audioText" && fields.field !== "visualText" && fields.field !== "visualImage"
      || !clean(fields) || !threadList(replies)) return null;
    ids.add(id);
    if (stored) {
      // why: a co-writer may have edited or resolved the thread before receiving the cut
      const placed = ["rowId", "field", "anchorId"] as const;
      const entries = placed.map(name => [nativeFieldKey(name), encodeNativeValue(fields[name])] as const);
      writes.push(() => { stored.delete("removed"); for (const [key, value] of entries) stored.set(key, value); });
    } else {
      rank = nativeRankBetween(rank, null);
      writes.push(prepareThreadRecord(roots.comments, id, fields, rank));
    }
    const seen = new Set<string>();
    let position: string | null = null;
    for (const { id: reply, ...content } of replies) {
      if (!nativeRecordId(reply) || seen.has(reply) || !clean(content)) return null;
      const key = replyKey(id, reply);
      const kept = roots.replies.get(key);
      seen.add(reply);
      // why: cutting a thread removes only its comment record, so its replies are still stored
      if (stored && kept instanceof Y.Map && kept.get("commentId") === id) continue;
      if (kept) return null;
      position = nativeRankBetween(position, null);
      writes.push(prepareThreadRecord(roots.replies, key, content, position, id));
    }
  }
  return writes;
}

export function createNativeComment(script: NativeEditingScript, comment: NativeNewComment, ports: NativeCommentBodyPorts): NativeThreadCreation {
  return transactRecord(script, () => copyBodyArguments(() => {
    const base = fieldsOf(comment), { field, rowId, anchorId, quotedText, range } = comment;
    const ranges = range === undefined ? undefined : "target" in range ? [range] : range;
    const selection = ranges === undefined ? undefined : Array.isArray(ranges) ? Array.from(ranges, nativeRangeSnapshot) : [];
    const follow = ranges !== undefined && isCapturedNativeComment(script, ranges, rowId);
    return { ...base, field, rowId, anchorId, quotedText, selection, follow };
  }, ports), ({ input, sanitize }) => {
    const { field, rowId, anchorId, quotedText, selection, follow, ...base } = input;
    let destination = rowId;
    const id = "standalone" in script && script.standalone && nativeRecordId(anchorId) ? anchorId : mintNativeId(script.doc, "c");
    if (!validNew(input) || !keptBody(base.body, sanitize) || !nativeWellFormed(quotedText) || typedText(quotedText) !== quotedText) return refuseRecord("value");
    if (field === "title") {
      if (rowId !== null || anchorId !== null || !(script.roots.meta.get("title") instanceof Y.Text)) return refuseRecord("missing");
    } else {
      if (field !== "audioText" && field !== "visualText" && field !== "visualImage") return refuseRecord("value");
      if (!nativeRecordId(rowId) || !nativeRecordId(anchorId)) return refuseRecord("missing");
    }
    const cell = field === "audioText" ? "narration" : field === "visualText" ? "visual" : null;
    const marks = [];
    if (selection !== undefined) {
      if (!cell || !rowId || !selection.length) return refuseRecord("anchor");
      const members = script.reader.rowMembers(rowId);
      const start = members.findIndex(member => member.id === selection[0]?.target.beat);
      if (follow && selection.length === 1 && selection[0]?.to && selection[0].target.cell === cell) {
        const original = selection[0];
        const range = ("strandCells" in script ? script.followCommentCopies(original) : null) ?? original;
        const live = nativeLiveRange(script, range);
        const moved = typeof live === "string" ? nativeMovedCommentRange(script, range) : { beat: range.target.beat, pieces: live.pieces };
        if (!moved) return refuseRecord("anchor-gone");
        destination = script.reader.rowMembers(moved.beat)[0]?.id ?? null;
        const mark = planNativeCommentMark(script, moved.pieces, id);
        if (!destination || !mark) return refuseRecord("anchor-gone");
        marks.push(mark);
      } else {
        if (members[0]?.id !== rowId || start < 0) return refuseRecord("anchor");
        for (const [index, range] of selection.entries()) {
          if (!range || range.target.cell !== cell || range.target.beat !== members[start + index]?.id) return refuseRecord("anchor");
          if (!range.to) continue;
          const live = nativeLiveRange(script, range);
          const mark = typeof live === "string" ? null : planNativeCommentMark(script, live.pieces, id);
          if (!mark) return refuseRecord("anchor");
          marks.push(mark);
        }
      }
      if (!marks.length) return refuseRecord("anchor");
    }
    if (field !== "title") {
      if (destination === null || anchorId === null ||
        !("strandCells" in script ? script.reader.hasBeatMarker(destination) : nativeLiveBeatRecord(script, destination))) return refuseRecord("missing");
      const anchor = script.reader.commentAnchor(anchorId);
      if (anchor && (anchor.rowId !== destination || anchor.field !== field)) return refuseRecord("anchor");
    }
    const refused = insertRecord(script.roots.comments, id, {
      ...base, field, rowId: destination, anchorId: marks.length ? id : anchorId, quotedText, kind: "anchor", assignee: "", updatedAt: base.createdAt,
      resolved: false, resolvedAt: null, resolvedBy: null
    });
    if (refused) return refused;
    for (const mark of marks) mark();
    return Object.freeze({ kind: "written", created: id });
  });
}

export function createNativeReply(script: NativeEditingScript, comment: string, reply: NativeNewReply, ports: NativeCommentBodyPorts): NativeThreadCreation {
  return transactRecord(script, () => copyBodyArguments(() => fieldsOf(reply), ports), ({ input, sanitize }) => {
    const id = mintNativeId(script.doc, "rp");
    if (!validNew(input) || !keptBody(input.body, sanitize)) return refuseRecord("value");
    if (!findRecord(script, { comment })) return refuseRecord("missing");
    return insertRecord(script.roots.replies, replyKey(comment, id), input, comment) ?? Object.freeze({ kind: "written", created: id });
  });
}

function readTarget(target: NativeCommentTarget): NativeCommentTarget {
  if (!plainRecordArgument(target)) throw new TypeError("Expected a plain comment target");
  const { comment, reply } = target;
  return reply === undefined ? { comment } : { comment, reply };
}

function findRecord(script: NativeEditingScript, { comment, reply }: NativeCommentTarget) {
  if (!nativeRecordId(comment)) return null;
  const parent = script.roots.comments.get(comment);
  if (!(parent instanceof Y.Map) || parent.get("removed") === true) return null;
  if (reply === undefined) return parent;
  if (!nativeRecordId(reply)) return null;
  const root = script.roots.replies, key = replyKey(comment, reply), record = root.get(key);
  return record instanceof Y.Map && record.get("commentId") === comment && record.get("removed") !== true ? record : null;
}

export const currentActor = (actor: string | (() => string)): string => typeof actor === "function" ? actor() : actor;

export function setNativeCommentBody(script: NativeEditingScript, target: NativeCommentTarget, actor: string, body: string, ports: NativeCommentBodyPorts): NativeRecordOutcome {
  return transactRecord(script, () => copyBodyArguments(() => readTarget(target), ports), ({ input, sanitize }) => {
    const found = findRecord(script, input);
    if (!found) return refuseRecord("missing");
    if (!keptBody(body, sanitize)) return refuseRecord("value");
    if (!named(actor) || decodeNativeValue(found.get(AUTHOR))?.value !== actor) return refuseRecord("author");
    return writeRecordFields(found, { [BODY]: body });
  });
}

export function resolveNativeComment(script: NativeEditingScript, target: NativeCommentTarget, resolution: NativeCommentResolution): NativeRecordOutcome {
  return transactRecord(script, () => {
    const copied = copyArgument(() => readTarget(target));
    const stamp = copyArgument(() => {
      if (!plainRecordArgument(resolution)) throw new TypeError("Expected a plain resolution");
      const { by, at } = resolution;
      return { by, at };
    });
    return copied && stamp ? { value: { target: copied.value, ...stamp.value } } : null;
  }, ({ target: copied, by, at }) => {
    const found = findRecord(script, copied);
    if (!found) return refuseRecord("missing");
    if (!named(by) || cappedText(by, 80) !== by || !timestamp(at)) return refuseRecord("value");
    if (decodeNativeValue(found.get(RESOLVED))?.value === true) return RECORD_UNCHANGED;
    return writeRecordFields(found, { [RESOLVED]: true, [RESOLVED_BY]: by, [RESOLVED_AT]: at });
  });
}

export function reopenNativeComment(script: NativeEditingScript, target: NativeCommentTarget): NativeRecordOutcome {
  return transactRecord(script, () => copyArgument(() => readTarget(target)), input => {
    const found = findRecord(script, input);
    if (!found) return refuseRecord("missing");
    if (decodeNativeValue(found.get(RESOLVED))?.value !== true) return RECORD_UNCHANGED;
    return writeRecordFields(found, { [RESOLVED]: false, [RESOLVED_BY]: null, [RESOLVED_AT]: null });
  });
}

export function setNativeCommentAssignee(script: NativeEditingScript, comment: string, assignee: string): NativeRecordOutcome {
  return transactRecord(script, () => copyArgument(() => ({ comment, assignee })), input => {
    const found = findRecord(script, { comment: input.comment });
    if (!found) return refuseRecord("missing");
    if (!nativeWellFormed(input.assignee) || cappedText(input.assignee, 80) !== input.assignee) return refuseRecord("value");
    if ((decodeNativeValue(found.get(ASSIGNEE))?.value ?? "") === input.assignee) return RECORD_UNCHANGED;
    return writeRecordFields(found, { [ASSIGNEE]: input.assignee });
  });
}

function storedField(record: Y.Map<unknown>, field: string): unknown {
  return decodeNativeValue(record.get(nativeFieldKey(field)))?.value;
}

function restoreRecord(script: NativeEditingScript, record: Exclude<ConflictRecord, { list: "comments" }>, text: string, resolve: () => void): NativeRecordOutcome {
  const { id } = record;
  if (record.list === "brollShots") {
    return changeNativeRegistry(script, { kind: "set", collection: "shots", ids: [id], fields: { [record.field]: text } }, undefined, [resolve]);
  }
  if (record.list === "sections") {
    const anchored = anchorNativeCell(script, { beat: id, cell: "name" });
    const written = anchored.kind === "refused" ? anchored : renameNativeHeading(script, anchored.range, text, resolve);
    return written.kind === "refused" ? refuseRecord(written.reason === "rank" ? "value" : written.reason) : written;
  }
  return changeNativePackaging(script, record.list === "titles" ? { kind: "editTitle", id, text }
    : record.list === "publish" ? { kind: "publish", patch: { [id]: text } }
    : record.field === "name" ? { kind: "renameThumbnail", id, name: text } : { kind: "thumbnailNote", id, note: text }, [resolve]);
}

export function restoreNativeConflict(script: NativeEditingScript, comment: string, value: NativeConflictValue, stamp?: NativeEditStamp): NativeRecordOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refuseRecord(unavailable);
  const input = copyArgument(() => {
    if (!plainRecordArgument(value)) throw new TypeError("Expected a plain conflict value");
    if (value.kind === "title") return { comment, kind: value.kind, title: value.title };
    if (value.kind === "record") return { comment, kind: value.kind, text: value.text };
    return { comment, kind: value.kind, runs: [...value.runs] };
  })?.value;
  if (!input || !["title", "record", "text"].includes(input.kind)) return refuseRecord("value");
  const found = findRecord(script, { comment: input.comment });
  if (!found) return refuseRecord("missing");
  const field = storedField(found, "field"), rowId = storedField(found, "rowId");
  if (storedField(found, "kind") !== "conflict") return refuseRecord("value");
  const resolve = () => { found.set("removed", true); };
  if ("text" in input) {
    const record = conflictRecordOf({ kind: "conflict", field, conflictRecord: storedField(found, "conflictRecord") });
    if (!record || typeof input.text !== "string") return refuseRecord("value");
    if (record.list === "comments") {
      const text = input.text;
      return transactRecord(script, () => copyArgument(() => text), body => {
        const target = findRecord(script, record.replyId === undefined ? { comment: record.id } : { comment: record.id, reply: record.replyId });
        if (!target || target === found || storedField(target, "kind") === "conflict") return refuseRecord("missing");
        if (!nativeWellFormed(body) || body !== (storedField(found, "body") ?? "")) return refuseRecord("value");
        const written = writeRecordFields(target, { [BODY]: body });
        if (written.kind === "refused") return written;
        resolve();
        return RECORD_WRITTEN;
      });
    }
    const written = restoreRecord(script, record, input.text, resolve);
    return written.kind === "unchanged" ? removeNativeComment(script, { comment: input.comment }) : written;
  }
  const cell = field === "audioText" ? "narration" : field === "visualText" ? "visual" : field === "title" ? "title" : null;
  if (!cell || (cell === "title") !== (input.kind === "title")) return refuseRecord("value");
  if ("title" in input) {
    const anchored = anchorNativeCell(script, { beat: "", cell: "title" });
    if (anchored.kind === "refused") return anchored;
    const written = editNativeTitle(script, anchored.range, input.title, resolve);
    if (written.kind === "unchanged") return removeNativeComment(script, { comment: input.comment });
    return written.kind === "written" ? RECORD_WRITTEN : refuseRecord(written.reason);
  }
  if (!nativeRecordId(rowId) || !("strandCells" in script ? script.reader.hasBeatMarker(rowId) : nativeLiveBeatRecord(script, rowId)) || !script.reader.row(rowId)) return refuseRecord("missing");
  const written = replaceNativeRowCell(script, rowId, cell === "visual", input.runs, stamp, resolve);
  if (written.kind === "unchanged") return removeNativeComment(script, { comment: input.comment });
  return written.kind === "written" ? RECORD_WRITTEN : refuseRecord(written.reason);
}

export function removeNativeComment(script: NativeEditingScript, target: NativeCommentTarget): NativeRecordOutcome {
  return transactRecord(script, () => copyArgument(() => readTarget(target)), input => {
    const found = findRecord(script, input);
    if (!found) return refuseRecord("missing");
    if ("strandCells" in script && script.standalone && !input.reply) {
      const anchor = decodeNativeValue(found.get(nativeFieldKey("anchorId")))?.value || input.comment;
      const key = "c:" + String(anchor);
      for (const { id } of script.reader.document().rows) {
        for (const field of ["narration", "visual"] as const) {
          for (const part of script.strandCells(id, field)) {
            if (!part.items.some(item => item.attributes?.[key])) continue;
            script.preserveTagSource?.(id, field === "visual");
            part.text.format(part.start, part.end - part.start, { [key]: null });
          }
        }
      }
    }
    found.set("removed", true);
    return RECORD_WRITTEN;
  });
}
