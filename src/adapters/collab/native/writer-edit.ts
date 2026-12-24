import * as Y from "yjs";
import type { VideoFileAttachment } from "../../../application/commands/clipboard.ts";
import type { StoredImageRef } from "../../../core/document/text-policy.ts";
import { appendNativeMedia } from "./record-commands.ts";
import type { NativePastedProduction } from "./registry-commands.ts";
import { planNativePastedProduction } from "./registry-commands.ts";
import { planNativePastedComments } from "./comment-commands.ts";
import type { NativeCommentBodyPorts, NativePastedComments } from "./comment-commands.ts";
import { cellLength } from "../../../core/text/runs.ts";
import type { Run } from "../../../core/text/runs.ts";
import { copyNativeCompoundInput } from "./compound-input.ts";
import { nativeGalleryEncoder } from "./gallery-items.ts";
import { nativeBeatEntries } from "./convert.ts";
import { planNativeFlowMark } from "./format-commands.ts";
import type { NativePlainMark } from "./format-commands.ts";
import { VISUAL_PREFIX, visualPrefixOf } from "./visual-prefix.ts";
import type { NativeVisualPrefix } from "./visual-prefix.ts";
import { carriedJoinUnits, hasInlineJoins, keepBeatStart, keepSplitStart, writeBeatStart } from "./joined-text.ts";
import { nativeCellView, nativeLeftAt, prepareNativeRuns, writeNativeRuns } from "./inline.ts";
import type { NativePreparedRun } from "./inline.ts";
import { nativeAdjacentPlacement } from "./insert-commands.ts";
import { NATIVE_JOIN, SPLIT_FROM, rememberSplitSources, nativeJoinOf, nativeSeparatorOf } from "./join-separators.ts";
import type { NativeNarrationPiece } from "./reader.ts";
import { isValidNativeRank, nativeRankBetween } from "./rank.ts";
import { transactPreparedNativeCommand } from "./script.ts";
import type { NativeScript } from "./script.ts";
import { nativeRowRemoval } from "./structure-commands.ts";
import { encodeNativeEditStamp, nativeAvailability, nativeFlowPieces, nativeSeparatorWrites, planNativeDeletionEdges, planNativeSeparatorEdit, writeNativeEditStamp } from "./text-commands.ts";
import type { NativeEditStamp, NativeLivePiece, NativeSeparatorEdits } from "./text-commands.ts";
import { normalizeDocumentTitle } from "../../../core/document/file-title.ts";
import { encodeNativeValue, mintNativeId, nativeWellFormed } from "./values.ts";

interface FlowInsertion { readonly boundary?: string; readonly before?: boolean; readonly heading?: boolean; readonly runs: readonly Run[] }
interface FlowSplice { readonly id: string; readonly name: boolean; readonly visual?: boolean; readonly from: number; readonly to: number; readonly insert: readonly FlowInsertion[] }
interface JoinedSuffix { readonly piece: NativeNarrationPiece; readonly glue: string }
interface SuffixMember { readonly id: string; readonly into: string; readonly glue: string }

export interface NativeWriterEdit {
  readonly splices: FlowSplice[];
  readonly marks: { id: string; from: number; to: number; mark: NativePlainMark; on: boolean }[];
  readonly removeBeats: string[];
  readonly removeHeadings: string[];
  readonly removeComments: string[];
  readonly pastedVideos?: readonly string[];
  readonly pastedVideoFiles?: readonly VideoFileAttachment[];
  readonly pastedPictures?: readonly { readonly ref: StoredImageRef; readonly name: string }[];
  readonly pastedInto?: string;
  readonly pastedComments?: NativePastedComments;
  readonly pastedProduction?: NativePastedProduction;
  readonly create: { id: string; name?: string; parent?: string; narration: readonly Run[]; visual: readonly Run[]; fields: Readonly<Record<string, unknown>> }[];
  readonly order: { kind: "beat" | "heading"; id: string }[];
  readonly paragraphs: { id: string; start: boolean }[];
  readonly stamped: string[];
  readonly title?: string;
}

function blockKey(kind: "beat" | "heading", id: string): string {
  return (kind === "heading" ? "h:" : "b:") + id;
}

function joinedSuffix(script: NativeScript, id: string, from: number, to: number, first: NativeLivePiece, includeEnd: boolean): JoinedSuffix[] {
  const seams = script.reader.projectedSeams(id, false);
  let previous = from, index = 0;
  return script.reader.narrationPieces(id, from, to, { text: first.text, start: first.start, includeEnd }).map(piece => {
    if (piece.empty) {
      const record = script.roots.beats.get(piece.empty.beat), join = nativeJoinOf(record);
      return { piece, glue: record instanceof Y.Map && join ? nativeSeparatorOf(record, join, false) : "" };
    }
    let seam = seams[index];
    while (seam && seam.end <= previous) seam = seams[++index];
    let glue = "";
    while (seam && seam.start < piece.projectedFrom) {
      glue += seam.glue.slice(Math.max(0, previous - seam.start), Math.min(piece.projectedFrom, seam.end) - seam.start);
      seam = seams[++index];
    }
    previous = piece.projectedTo;
    return { piece, glue };
  });
}

function planFlow(script: NativeScript, edit: NativeWriterEdit, stamp: NativeEditStamp, body?: NativeCommentBodyPorts) {
  const encoded = encodeNativeEditStamp(stamp);
  if (!encoded) return null;
  if (edit.pastedVideoFiles) return null;
  const pictures = edit.pastedPictures, videos = edit.pastedVideos;
  const media = pictures !== undefined || videos !== undefined;
  const caption = media && !edit.pastedInto ? edit.splices[0] : undefined;
  if (media && !edit.pastedInto) {
    if (pictures !== undefined && (!Array.isArray(pictures) || !pictures.length || !caption || videos !== undefined)) return null;
    if (videos !== undefined && (!Array.isArray(videos) || !videos.length)) return null;
    if (edit.order.length || edit.stamped.length !== 1 || !edit.stamped[0] || edit.create.length || edit.removeBeats.length ||
        edit.removeHeadings.length || edit.removeComments.length || edit.marks.length || edit.paragraphs.length ||
        edit.pastedComments || edit.pastedProduction) return null;
    if (edit.splices.length && (edit.splices.length !== 1 || !caption || caption.name || edit.stamped[0] !== caption.id ||
        caption.insert.length !== 1 || !caption.insert[0]?.runs.length || caption.insert[0].boundary !== undefined)) return null;
  }
  const encodeGallery = script.galleryOwnership ? nativeGalleryEncoder(script.doc) : undefined;
  const { roots, reader } = script, writes: (() => void)[] = [];
  const additions = new Map<string, NativeWriterEdit["create"][number]>(), boundaries = new Set<string>();
  const sourcesByKey = new Map<string, string>();
  const splitOrigins = new Map<string, string>();
  const endSources = new Map<string, string[]>();
  const rankedBoundaries = new Set<string>();
  const carried = new Map<string, SuffixMember[]>();
  const ordered = new Set(edit.order.map(block => blockKey(block.kind, block.id)));
  if (ordered.size !== edit.order.length) return null;
  const stored = new Set(roots.order.toArray());
  for (const row of edit.create) {
    const heading = row.name !== undefined, key = blockKey(heading ? "heading" : "beat", row.id);
    if (!nativeWellFormed(row.id) || !row.id || heading && !nativeWellFormed(row.name)
      || additions.has(key) || !ordered.has(key) || roots.segments.has(key) || stored.has(key)
      || (heading ? roots.headings.has(row.id) || roots.names.has(row.id) || reader.hasHeadingMarker(row.id)
        : roots.beats.has(row.id) || roots.visuals.has(row.id) || reader.hasBeatMarker(row.id))) return null;
    additions.set(key, row);
  }
  if (edit.pastedComments !== undefined) {
    if (!body) return null;
    const created = new Map(edit.create.filter(row => row.name === undefined).map(row => [row.id, row]));
    const threads = planNativePastedComments(script, edit.pastedComments, created, body);
    if (!threads) return null;
    writes.push(...threads);
  }
  if (edit.pastedProduction !== undefined) {
    const shots = planNativePastedProduction(script, edit.pastedProduction, writes);
    if (!shots) return null;
    const attached = new Set<string>();
    for (const [key, row] of additions) {
      if (row.name !== undefined) continue;
      const visual: Run[] = [];
      for (const run of row.visual) {
        const fresh = run.atom === "broll" && shots.get(run.id);
        if (!fresh || run.atom !== "broll") visual.push(run);
        else {
          if (attached.has(fresh)) return null;
          attached.add(fresh);
          visual.push({ ...run, id: fresh });
        }
      }
      additions.set(key, { ...row, visual });
    }
    if (attached.size !== shots.size) return null;
  }
  const prefixes = new Map<string, NativeVisualPrefix>();
  const inline = hasInlineJoins(script.doc);
  const byText = new Map<Y.Text, { from: number; to: number; write?: () => void }[]>();
  function splice(text: Y.Text, from: number, to: number, write?: () => void) {
    const list = byText.get(text) ?? [];
    list.push({ from, to, ...(write ? { write } : {}) });
    byText.set(text, list);
  }
  const boundaryStarts = new Map<string, number[]>();
  for (const change of edit.splices) {
    if (!change.insert.some(chunk => chunk.boundary && !chunk.before)) continue;
    const starts = boundaryStarts.get(change.id) ?? [];
    starts.push(change.from);
    boundaryStarts.set(change.id, starts);
  }
  for (const mark of edit.marks) {
    const pieces = nativeFlowPieces(script, mark.id, false, mark.from, mark.to);
    if (!pieces) return null;
    const apply = planNativeFlowMark(script, pieces, mark.mark, mark.on);
    if (apply === undefined) return null;
    if (apply) writes.push(apply);
  }
  const separators: NativeSeparatorEdits = new Map();
  let carrierCount = 0, carrierPrefix: string | undefined;
  function carry(parent: string, piece: NativeNarrationPiece, into: string, glue: string, hasNarration: boolean): SuffixMember | null {
    carrierPrefix ??= mintNativeId(script.doc, "wc");
    const id = carrierPrefix + "-" + (++carrierCount).toString(36), key = blockKey("beat", id);
    if (additions.has(key) || roots.beats.has(id) || roots.visuals.has(id) || roots.segments.has(key)
      || stored.has(key) || reader.hasBeatMarker(id)) return null;
    if (piece.empty) {
      const { beat, place, source } = piece.empty;
      // why: place the carrier before the old insertion anchor so concurrent typing lands after it in either order.
      if (inline) {
        splice(piece.text, piece.start, piece.start, () => {
          writeBeatStart(piece.text, piece.start, beat);
          piece.text.insertEmbed(piece.start + 1, { b: id, emptySource: source }, {});
          writeBeatStart(piece.text, piece.start + 2, id);
        });
      } else if (place.span === 0) {
        const segment = roots.segments.get(place.segment);
        if (!segment || !stored.has(place.segment)) return null;
        writes.push(() => {
          const placeholder = new Y.Map<unknown>();
          roots.segments.set(key, placeholder);
          placeholder.set("head", { b: beat });
          placeholder.set("text", new Y.Text());
          roots.order.insert(roots.order.toArray().indexOf(place.segment), [key]);
          segment.set("head", { b: id });
        });
      } else {
        const at = piece.start - 1;
        splice(piece.text, at, at, () => {
          piece.text.insertEmbed(at, { b: beat }, {});
          piece.text.insertEmbed(at + 1, { b: id }, {});
          piece.text.delete(at + 2, 1);
        });
      }
    } else {
      const runs = !hasNarration && glue ? prepareNativeRuns([{ text: glue, marks: {} }]) : [];
      if (!runs) return null;
      splice(piece.text, piece.from, piece.from, () => {
        const at = inline ? keepBeatStart(piece, piece.member, piece.from) : piece.from;
        piece.text.insertEmbed(at, { b: id, ...carriedJoinUnits(piece.items, piece.start === piece.from ? piece.member : undefined) }, {});
        writeNativeRuns(script.doc, piece.text, writeBeatStart(piece.text, at + 1, id), runs, null);
      });
    }
    additions.set(key, { id, parent, narration: [], visual: [], fields: {} });
    boundaries.add(key);
    if (inline) sourcesByKey.set(key, piece.member);
    else rankedBoundaries.add(key);
    return { id, into, glue: hasNarration || piece.empty ? glue : "" };
  }
  for (const change of edit.splices) {
    const pieces = nativeFlowPieces(script, change.id, change.name, change.from, change.to, change.visual);
    if (!pieces?.[0]) return null;
    const insert = change.insert.length === 1 ? change.insert[0] : undefined;
    if (inline && !change.name && change.insert.some(chunk => chunk.boundary)) {
      const cuts = boundaryStarts.get(change.id)?.length ?? 0;
      // why: pasted paragraphs at one cut share a single suffix. A partial Visual can cut at both ends.
      const dividesText = change.insert.every(chunk => !chunk.heading) && (
        cuts === 1 && !change.visual && change.insert.every(chunk => !chunk.before) ||
        cuts <= 2 && change.insert.every(chunk => !chunk.runs.length) && change.insert.filter(chunk => chunk.boundary).length === 1);
      const split = cuts === 1 && !change.visual && insert?.boundary !== undefined && !insert.before && !insert.runs.length;
      const at = change.from === change.to ? change.from : undefined;
      if (reader.unsafeJoinBoundary(change.id, dividesText, at, split)) return null;
    }
    if (inline && insert?.before) {
      const row = reader.row(change.id), root = insert.boundary, last = row?.members.at(-1);
      if (!row || !root || !last || change.name || change.visual || insert.heading || insert.runs.length ||
          change.from !== change.to || change.from <= 0 || change.to >= cellLength(row.narration)) return null;
      const key = blockKey("beat", root);
      if (additions.get(key)?.parent !== change.id || boundaries.has(key)) return null;
      const length = cellLength(row.narration);
      const prefix = reader.narrationPieces(change.id, 0, change.from), first = prefix.shift();
      const suffix = reader.narrationPieces(change.id, change.from, length);
      if (!first || !suffix.length) return null;
      boundaries.add(key);
      sourcesByKey.set(key, first.member);
      // why: a separate boundary leaves the original beat in place when another author undoes an overlapping Visual.
      splice(first.text, first.from, first.from, () => {
        const at = keepBeatStart(first, first.member, first.from);
        first.text.insertEmbed(at, { b: root, prefixOwner: first.member, ...carriedJoinUnits(first.items) }, {});
        writeBeatStart(first.text, at + 1, root);
      });
      const assignment = { owner: change.id, last, root };
      prefixes.set(root, { ...assignment, kind: "start" });
      const attach = (parts: NativeNarrationPiece[], parent: string, into: string) => {
        const members: SuffixMember[] = [];
        for (const piece of parts) {
          const atStart = piece.from === piece.start + 1 && piece.items[0]?.beatStart;
          const member = carry(change.id, atStart ? { ...piece, from: piece.start } : piece, into, "", true);
          if (!member) return false;
          prefixes.set(member.id, { ...assignment, kind: parent === change.id && !members.length ? "cut" : "part" });
          members.push(member);
          into = member.id;
        }
        if (members.length) carried.set(parent, members);
        return true;
      };
      if (!attach(prefix, root, root) || !attach(suffix, change.id, last)) return null;
      continue;
    }
    const group = !change.name && !change.visual && boundaryStarts.has(change.id) ? reader.row(change.id) : null;
    const grouped = !!group && group.members.length > 1;
    const firstBoundary = change.insert.findIndex(chunk => chunk.boundary !== undefined);
    const leftSeam = grouped && firstBoundary >= 0 && !change.insert[firstBoundary]?.before
      && change.insert.slice(0, firstBoundary).every(chunk => !chunk.runs.length)
      ? reader.projectedSeams(change.id, false).find(seam => seam.glue && seam.end === change.from) : undefined;
    const leftPiece = leftSeam && reader.narrationPieces(change.id, leftSeam.start - 1, leftSeam.start).at(-1);
    if (leftSeam && !leftPiece) return null;
    const first = leftPiece ? { ...leftPiece, from: leftPiece.until } : pieces[0];
    const inserting = change.insert.some(chunk => chunk.runs.length > 0 || chunk.boundary !== undefined);
    if (!change.name && !inserting) writes.push(...planNativeDeletionEdges(script, change.id, change.visual === true, change.from, change.to));
    const prefix = change.name ? "" : planNativeSeparatorEdit(script, separators, change.id, change.visual === true,
      change.from, change.to, inserting);
    if (prefix === null) return null;
    const chunks: { boundary: string | undefined; heading: boolean | undefined; runs: NativePreparedRun[] }[] = [];
    const leading = (leftSeam?.glue ?? "") + prefix;
    if (leading) {
      const runs = prepareNativeRuns([{ text: leading, marks: {} }]);
      if (!runs) return null;
      chunks.push({ boundary: undefined, heading: undefined, runs });
    }
    for (const chunk of change.insert) {
      let boundary = chunk.boundary;
      if (chunk.boundary !== undefined) {
        const key = blockKey(chunk.heading ? "heading" : "beat", chunk.boundary), created = additions.get(key);
        if (change.name || change.visual || created?.parent !== change.id || boundaries.has(key)
          || chunk.heading && chunk.runs.length) return null;
        boundaries.add(key);
        if (grouped && inline && !chunk.heading) {
          const source = reader.narrationCaret(change.id, change.from, true);
          if (!source) return null;
          sourcesByKey.set(key, source.beat);
          splitOrigins.set(chunk.boundary, change.id);
        } else if (grouped && !chunk.before) rankedBoundaries.add(key);
        else if (inline && !chunk.heading && !chunk.before &&
            visualPrefixOf(roots.beats.get(change.id)?.get(VISUAL_PREFIX))?.kind === "start") {
          splitOrigins.set(chunk.boundary, change.id);
        }
        if (chunk.before) {
          const place = reader.beatBoundary(change.id), segment = place && roots.segments.get(place.segment);
          const span = segment && place && reader.liveSegmentSpans(segment)?.[place.span];
          if (!span || !segment || chunk.heading || span.key !== blockKey("beat", change.id)
            || segment.get("text") !== first.text || span.start + 1 > first.from || first.from > span.end) return null;
          const marker = { b: chunk.boundary };
          if (place.span === 0) writes.push(() => segment.set("head", marker));
          else splice(first.text, span.start - 1, span.start, () => first.text.insertEmbed(span.start - 1, marker, {}));
          boundary = change.id;
        }
      }
      const runs = prepareNativeRuns(chunk.runs);
      if (!runs || caption && !runs.length || change.name && runs.some(run => typeof run.insert !== "string" || Object.keys(run.marks).length)) return null;
      chunks.push({ boundary, heading: chunk.heading, runs });
    }
    const left = nativeLeftAt(nativeCellView(first.items), first.from - first.start);
    let carriedPrefix = "";
    if (grouped) {
      const lastBoundary = change.insert.findLast(chunk => chunk.boundary !== undefined);
      if (lastBoundary?.boundary && !lastBoundary.heading && !lastBoundary.before) {
        const next = (boundaryStarts.get(change.id) ?? []).reduce((end, at) => at > change.from ? Math.min(end, at) : end, Infinity);
        const last = next === Infinity;
        const end = last ? cellLength(group.narration) : next;
        if (change.to > end) return null;
        // why: the second cut empties the next member. Earlier empty members can hold Visuals above the first cut,
        // but a peer's unrelated split can also appear at that offset.
        if (inline && !last) {
          const source = reader.narrationCaret(change.id, end, true);
          if (source?.offset === 0 && source.beat !== change.id) {
            const left = reader.narrationCaret(change.id, end);
            const start = left ? group.members.indexOf(left.beat) : -1;
            const stop = group.members.indexOf(source.beat);
            const chain = group.members.slice(start + 1, stop + 1);
            const connected = start >= 0 && chain.length > 1 && chain.every((id, index) => {
              const record = roots.beats.get(id), join = nativeJoinOf(record);
              if (!join || join.into !== group.members[start + index]) return false;
              // why: a split tail or Visual part can carry an earlier join without starting a new separator.
              return join.inline || index + 1 < chain.length &&
                (!!join.tailOf || visualPrefixOf(record?.get(VISUAL_PREFIX))?.kind === "part");
            });
            endSources.set(lastBoundary.boundary, connected ? chain : [source.beat]);
          }
        }
        const carriers: SuffixMember[] = [];
        let into = lastBoundary.boundary;
        let hasNarration = change.insert.slice(change.insert.indexOf(lastBoundary)).some(chunk => chunk.runs.length);
        // why: extra boundaries keep the suffix in its original Y.Text while the joined members keep their Visual cells.
        for (const { piece, glue } of joinedSuffix(script, change.id, change.to, end, first, last)) {
          if (piece.text === first.text && piece.start === first.start) {
            carriedPrefix = glue;
          } else {
            const member = carry(change.id, piece, into, glue, hasNarration);
            if (!member) return null;
            if (inline) splitOrigins.set(member.id, change.id);
            carriers.push(member);
            into = member.id;
          }
          hasNarration ||= !piece.empty;
        }
        if (carriers.length) carried.set(lastBoundary.boundary, carriers);
      }
    }
    const trailing = carriedPrefix ? prepareNativeRuns([{ text: carriedPrefix, marks: {} }]) : [];
    if (!trailing) return null;
    const divided = inline && !change.name && firstBoundary >= 0
      ? reader.projectedCaret(change.id, change.from, false, true)?.beat : undefined;
    const lead = divided && "prefixLead" in first && first.prefixLead === divided && first.from > first.start;
    if (lead) {
      // why: splitting inside peer text needs a boundary before those words so the Visual keeps the first half.
      splice(first.text, first.start, first.start, () => {
        const owner = first.prefixBase?.beatStart;
        const at = owner ? writeBeatStart(first.text, first.start, owner) : first.start;
        first.text.insertEmbed(at, { b: divided, leadOnly: true, ...(owner && { prefixOwner: owner }) }, {});
        writeBeatStart(first.text, at + 1, divided);
      });
    }
    splice(first.text, first.from, first.until, () => {
      let at = divided && !lead ? keepSplitStart(first, divided, first.from, roots.beats.get(divided)) : first.from;
      for (const chunk of chunks) {
        if (chunk.boundary) first.text.insertEmbed(at++, { [chunk.heading ? "h" : "b"]: chunk.boundary, ...carriedJoinUnits(first.items) }, {});
        if (chunk.boundary && !chunk.heading) at = writeBeatStart(first.text, at, chunk.boundary);
        at = writeNativeRuns(script.doc, first.text, at, chunk.runs, chunk === chunks[0] && !chunk.boundary ? left : null);
      }
      writeNativeRuns(script.doc, first.text, at, trailing, null);
    });
    for (const piece of pieces.slice(leftPiece ? 0 : 1)) if (piece.until > piece.from) splice(piece.text, piece.from, piece.until);
  }
  const separatorWrites = nativeSeparatorWrites(separators);
  if (!separatorWrites) return null;
  writes.push(...separatorWrites);
  for (const id of edit.removeBeats) {
    const members = reader.rowMembers(id);
    if (members[0]?.id !== id) return null;
    for (const member of members) {
      const row = nativeRowRemoval(script, member.id);
      if (!row) return null;
      if (script.galleryOwnership) writes.push(script.galleryOwnership.removal(member.id));
      for (const head of row.heads) writes.push(() => head.delete("head"));
      for (const cut of row.cuts) if (cut.to > cut.from) splice(cut.text, cut.from, cut.to);
    }
  }
  for (const [text, edits] of byText) {
    edits.sort((a, b) => b.from - a.from || b.to - a.to);
    let limit = text.length;
    for (const change of edits) {
      if (change.to > limit) return null;
      limit = change.from;
      writes.push(() => {
        if (change.to > change.from) text.delete(change.from, change.to - change.from);
        change.write?.();
      });
    }
  }
  for (const id of edit.removeHeadings) {
    const record = roots.headings.get(id);
    if (!(record instanceof Y.Map) || !reader.headingBoundary(id, false)) return null;
    writes.push(() => record.set("removed", true));
  }
  for (const id of edit.removeComments) {
    const record = roots.comments.get(id);
    if (record === undefined) continue;
    if (!(record instanceof Y.Map)) return null;
    writes.push(() => record.set("removed", true));
  }
  const oldOrder = reader.rankedOrder(), positions = new Map(oldOrder.map((block, i) => [blockKey(block.kind, block.id), i]));
  const ranks = new Map<string, string>(), adjusted = new Map<Y.Map<unknown>, string>();
  let writeBlank: ((record: Y.Map<unknown>) => void) | undefined;
  const carrierJoins = new Map([...carried.values()].flat().map(carrier => [carrier.id, carrier]));
  const order: NativeWriterEdit["order"] = carried.size ? edit.order.flatMap(block => [
    block, ...(carried.get(block.id) ?? []).map(({ id }) => ({ kind: "beat" as const, id }))
  ]) : edit.order;
  const needsRank = (block: NativeWriterEdit["order"][number] | undefined) => {
    if (!block) return false;
    const key = blockKey(block.kind, block.id), row = additions.get(key);
    return row && (!row.parent || rankedBoundaries.has(key));
  };
  for (let index = 0; index < order.length;) {
    const first = order[index];
    if (!needsRank(first)) { index++; continue; }
    let end = index + 1;
    while (needsRank(order[end])) end++;
    const gap = order.slice(end).map(block => positions.get(blockKey(block.kind, block.id)))
      .find(position => position !== undefined) ?? oldOrder.length;
    const blank = edit.create.length === 1 && !edit.splices.length && !edit.removeBeats.length && !edit.removeHeadings.length &&
      first && first.kind === "beat" && !edit.create[0]?.narration.length ? first.id : undefined;
    const placement = nativeAdjacentPlacement(script, oldOrder, gap, blank);
    if (!placement) return null;
    writeBlank = placement.writeBlank;
    for (const [record, rank] of placement.writes ?? []) adjusted.set(record, rank);
    let previous = placement.rank;
    const upper = oldOrder[gap];
    const upperRecord = upper && (upper.kind === "beat" ? roots.beats : roots.headings).get(upper.id);
    const upperRank = placement.after ?? (upperRecord && placement.writes?.get(upperRecord) || upper?.rank || null);
    for (const block of order.slice(index, end)) {
      if (block !== first) previous = nativeRankBetween(previous, upperRank);
      ranks.set(blockKey(block.kind, block.id), previous);
    }
    index = end;
  }
  for (const [record, rank] of adjusted) writes.push(() => record.set("rank", rank));
  for (const [key, row] of additions) {
    const heading = row.name !== undefined;
    const registry = heading ? roots.headings : roots.beats;
    const parent = row.parent && roots.beats.get(row.parent);
    if (row.parent && (!(parent instanceof Y.Map) || !boundaries.has(key))) return null;
    const source = sourcesByKey.get(key), base = source ? roots.beats.get(source) : parent;
    const rank = ranks.get(key) ?? (base ? adjusted.get(base) ?? base.get("rank") : undefined);
    if (rank === undefined ? !parent : !isValidNativeRank(rank)) return null;
    const audio = prepareNativeRuns(row.narration), visual = prepareNativeRuns(row.visual);
    if (!audio || !visual) return null;
    const entries = heading ? [] : nativeBeatEntries(row.fields, encodeGallery);
    writes.push(() => {
      const record = new Y.Map<unknown>();
      registry.set(row.id, record);
      const prefix = prefixes.get(row.id);
      if (prefix) record.set(VISUAL_PREFIX, prefix);
      if (typeof rank === "string") record.set("rank", rank);
      const join = carrierJoins.get(row.id);
      const tailOf = splitOrigins.get(row.id);
      if (tailOf) {
        record.set(SPLIT_FROM, tailOf);
        const sources = (carried.get(row.id) ?? []).map(part => sourcesByKey.get(blockKey("beat", part.id)));
        const end = endSources.get(row.id);
        if (end) for (const id of end) sources.push(id);
        rememberSplitSources(record, roots.beats.get(tailOf), sources);
      } else if (inline && !heading && base) rememberSplitSources(record, base, []);
      if (join) record.set(NATIVE_JOIN, { into: join.into, glue: join.glue, occurrence: row.id, ...(tailOf && { tailOf }) });
      for (const [field, value] of entries) record.set(field, value);
      if (heading) {
        const name = new Y.Text();
        roots.names.set(row.id, name);
        if (row.name) name.insert(0, row.name, {});
      } else {
        const cell = new Y.Text();
        roots.visuals.set(row.id, cell);
        writeNativeRuns(script.doc, cell, 0, visual, null);
      }
      if (writeBlank) writeBlank(record);
      else if (!row.parent) {
        const segment = new Y.Map<unknown>(), cell = new Y.Text();
        roots.segments.set(key, segment);
        segment.set("head", heading ? { h: row.id } : { b: row.id });
        segment.set("text", cell);
        if (!heading) writeNativeRuns(script.doc, cell, writeBeatStart(cell, 0, row.id), audio, null);
        roots.order.push([key]);
      }
    });
  }
  for (const { id, start } of edit.paragraphs) {
    const record = roots.beats.get(id);
    if (!(record instanceof Y.Map) || typeof start !== "boolean") return null;
    // why: Enter replaces the blank with a paragraph break. An interrupted join would otherwise swallow that break.
    const join = inline && start && edit.removeBeats.length === 1 && nativeJoinOf(record);
    if (join) {
      const outline = reader.outline(), at = outline.findIndex(entry => entry.kind === "row" && entry.id === id);
      const blank = outline[at - 1], upper = outline[at - 2];
      if (blank?.kind === "row" && blank.id === edit.removeBeats[0] && upper?.kind === "row" &&
          reader.row(blank.id)?.narration.length === 0 && reader.rowMembers(upper.id).at(-1)?.id === join.into) {
        writes.push(() => record.delete(NATIVE_JOIN));
      }
    }
    writes.push(() => { if (start) record.set("paragraphStart", encodeNativeValue(true)); else record.delete("paragraphStart"); });
  }
  for (const id of edit.stamped) writes.push(() => writeNativeEditStamp(script, id, encoded));
  let titleChanged = false;
  if (edit.title !== undefined) {
    const title = roots.meta.get("title");
    if (!(title instanceof Y.Text) || typeof edit.title !== "string" || !nativeWellFormed(edit.title)
        || /[\r\n]/.test(edit.title) || normalizeDocumentTitle(edit.title, "user") !== edit.title) return null;
    if (title.toString() !== edit.title) {
      const nextTitle = edit.title;
      titleChanged = true;
      writes.push(() => { title.delete(0, title.length); title.insert(0, nextTitle); });
    }
  }
  return { writes, caption, pictures, videos, gallery: media ? edit.pastedInto ?? edit.stamped[0] : undefined, adds: media || edit.create.length > 0 || edit.splices.some(change => change.insert.some(chunk => chunk.runs.length > 0)) || edit.marks.length > 0 || titleChanged };
}

export function applyNativeWriterEdit(script: NativeScript, edit: NativeWriterEdit, stamp: NativeEditStamp, body?: NativeCommentBodyPorts) {
  const refuse = (reason: string) => ({ kind: "refused", reason } as const);
  const unavailable = nativeAvailability(script);
  if (unavailable) return refuse(unavailable);
  return transactPreparedNativeCommand(script, () => {
    try { return planFlow(script, copyNativeCompoundInput(edit) as NativeWriterEdit, stamp, body); }
    catch { return null; }
  }, (plan, transaction) => {
    // why: a peer update in a transaction-entry callback invalidates the offsets prepared for this edit
    if (!plan || transaction.changed.size || transaction.deleteSet.clients.size) return refuse("range");
    if (plan.gallery) {
      const issue = appendNativeMedia(script, plan.gallery, plan.pictures ?? [], plan.videos ?? []);
      if (issue) return refuse(issue);
      if (!plan.caption && !edit.pastedInto && !transaction.changed.size) return { kind: "unchanged" } as const;
    }
    for (const write of plan.writes) write();
    return { kind: plan.writes.length ? "written" : "unchanged" } as const;
  }, refuse, plan => plan?.adds ?? false, true);
}
