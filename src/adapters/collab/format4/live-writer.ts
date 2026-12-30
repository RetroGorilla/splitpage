import * as Y from "yjs";
import { attachToGallery } from "../../../application/commands/clipboard.ts";
import { cloneState } from "../../../core/document/clone.ts";
import type { DocumentTag } from "../../../core/document/validated.ts";
import { tagIds, tagNameOf } from "../../../core/text/runs.ts";
import { newRegistryTag } from "../../../core/production/tags.ts";
import { normalizeDocumentTitle } from "../../../core/document/file-title.ts";
import { addGalleryPicture, addGalleryVideo, normalizeVideoLink, rowSlots, withoutVideoLocations } from "../../../core/document/gallery.ts";
import { planNativePastedComments } from "../native/comment-commands.ts";
import type { NativeCommentBodyPorts } from "../native/comment-commands.ts";
import { copyNativeCompoundInput } from "../native/compound-input.ts";
import { planNativeFlowMark } from "../native/format-commands.ts";
import { prepareNativeRuns, writeNativeRuns } from "../native/inline.ts";
import { planNativePastedProduction } from "../native/registry-commands.ts";
import type { StrandEditingScript } from "../native/script.ts";
import { encodeNativeEditStamp, nativeFlowPieces, writeNativeEditStamp } from "../native/text-commands.ts";
import type { NativeEditStamp } from "../native/text-commands.ts";
import { nativeGalleryOf, nativeWellFormed } from "../native/values.ts";
import type { NativeWriterEdit } from "../native/session-edits.ts";
import { aboveHiddenScenes, allocate, beforeBlock, lowerHiddenScenes } from "./commands.ts";
import { replaceGallery } from "./live-fields.ts";
import { beatKey, headingKey, orderEntry } from "./order.ts";
import { visible } from "./reader.ts";
import type { Format4Text } from "./runtime.ts";
import type { Format4Session } from "./session.ts";
import { handOver, partition } from "./strand-spans.ts";
import type { StrandSpan } from "./strand-spans.ts";
import { ALLOC, structure } from "./undo-guard.ts";

type Write = () => void;
type Addition = NativeWriterEdit["create"][number];
const blockKey = ({ kind, id }: NativeWriterEdit["order"][number]) => kind === "beat" ? beatKey(id) : headingKey(id);

// why: a heading the edit keeps over a beat, new or taken from a removed heading, is shown whatever it held before
function filledHeadings(order: readonly string[]) {
  return new Set(order.filter((key, i) => key.startsWith("h:") && order[i + 1]?.startsWith("b:")));
}

function plan(s: Format4Session, script: StrandEditingScript, edit: NativeWriterEdit, stamp: NativeEditStamp | undefined, body?: NativeCommentBodyPorts,
  before: readonly Write[] = []) {
  const encoded = encodeNativeEditStamp(stamp);
  if (encoded === null) return null;
  const { roots, doc } = s;
  const writes: Write[] = [...before], allocations: Write[] = [];
  const additions = new Map<string, Addition>(), boundaries = new Set<string>();
  const order = edit.order.map(blockKey);
  if (new Set(order).size !== order.length) return null;
  for (const row of edit.create) {
    const key = row.name === undefined ? beatKey(row.id) : headingKey(row.id);
    if (!row.id || !nativeWellFormed(row.id) || !order.includes(key) || additions.has(key) ||
        (row.name === undefined ? roots.visuals.has(row.id) : !nativeWellFormed(row.name) || roots.headings.has(row.id))) return null;
    additions.set(key, row);
  }
  if (edit.pastedComments) {
    const created = new Map(edit.create.filter(row => row.name === undefined).map(row => [row.id, row]));
    const threads = body && planNativePastedComments(script, edit.pastedComments, created, body);
    if (!threads) return null;
    writes.push(...threads);
  }
  let production = edit.pastedProduction;
  if (script.standalone) {
    const tags: (DocumentTag | null | undefined)[] = [...production?.tags ?? []], given = tags.length;
    for (const change of edit.splices) for (const chunk of change.insert) for (const id of tagIds(chunk.runs)) {
      const name = tagNameOf(id);
      const tag = name && newRegistryTag([...script.reader.document().productionTags, ...tags], name.cat, name.name);
      if (tag) tags.push(tag);
    }
    if (tags.length > given) production = { people: production?.people ?? [], tags, shots: production?.shots ?? [] };
  }
  const shots = production ? planNativePastedProduction(script, production, writes) : new Map<string, string>();
  if (!shots) return null;
  if (edit.pastedPictures || edit.pastedVideos || edit.pastedVideoFiles) {
    const id = edit.pastedInto ?? edit.stamped[0], row = id && script.reader.row(id);
    if (!row || !edit.pastedInto && edit.stamped.length !== 1) return null;
    const gallery = nativeGalleryOf(row.fields);
    for (const { ref, name } of edit.pastedPictures ?? []) if (addGalleryPicture(gallery, ref, name) < 0) return "gallery-full";
    for (const href of edit.pastedVideos ?? [])
      if (normalizeVideoLink({ href }) && addGalleryVideo(gallery, { href }) < 0) return "gallery-full";
    const files = script.standalone ? edit.pastedVideoFiles : edit.pastedVideoFiles?.map(file => ({ ...file, path: undefined }));
    if (files && attachToGallery(gallery, files).full) return "gallery-full";
    writes.push(() => replaceGallery(s, row.id, rowSlots(gallery)));
  }
  for (const mark of edit.marks) {
    const pieces = nativeFlowPieces(script, mark.id, false, mark.from, mark.to);
    if (!pieces) return null;
    const apply = planNativeFlowMark(script, pieces, mark.mark, mark.on);
    if (apply === undefined) return null;
    if (apply) writes.push(apply);
  }
  const changes = new Map<Format4Text, { from: number; until: number; insert?: Write }[]>();
  function splice(text: Format4Text, from: number, until: number, insert?: Write) {
    const list = changes.get(text) ?? [];
    list.push({ from, until, ...(insert && { insert }) });
    changes.set(text, list);
  }
  const below = new Map<StrandSpan, string>();
  for (const change of edit.splices) {
    const pieces = nativeFlowPieces(script, change.id, change.name, change.from, change.to, change.visual);
    const first = pieces?.[0];
    if (!pieces || !first) return null;
    const chunks = [];
    for (const chunk of change.insert) {
      const prepared = prepareNativeRuns(chunk.runs);
      if (!prepared) return null;
      if (chunk.boundary !== undefined) {
        const key = chunk.heading ? headingKey(chunk.boundary) : beatKey(chunk.boundary);
        if (change.name || change.visual || additions.get(key)?.parent !== change.id || boundaries.has(key)) return null;
        boundaries.add(key);
        if (chunk.before) {
          if (change.from !== change.to || chunk.heading || prepared.length || change.insert.length !== 1) return null;
          const spans = s.spans.get(change.id), id = chunk.boundary;
          writes.push(() => partition(spans, id, [{ offset: change.from, id: change.id }]));
          continue;
        }
      }
      chunks.push({ boundary: chunk.heading ? undefined : chunk.boundary, prepared });
    }
    if (!chunks.length && change.from === change.to) continue;
    const insertions = chunks, lowest = chunks.findLast(chunk => chunk.boundary)?.boundary;
    if (lowest) {
      const spans = s.spans.get(change.id);
      const cut = spans.findIndex(span => span.text === first.text && span.start <= first.from && first.from <= span.end);
      if (cut < 0) return null;
      for (const span of spans.slice(cut + 1)) below.set(span, lowest);
    }
    splice(first.text, first.from, first.until, () => {
      let at = first.from;
      for (const chunk of insertions) {
        if (chunk.boundary) first.text.insertEmbed(at++, { b: chunk.boundary }, {});
        at = writeNativeRuns(doc, first.text, at, chunk.prepared, null);
      }
    });
    for (const piece of pieces.slice(1)) splice(piece.text, piece.from, piece.until);
  }
  for (const [span, id] of below) {
    const at = Math.max(0, span.marker);
    // why: writes at one place run in list order, and a cut at the end of the piece above would move this marker
    changes.set(span.text, [{ from: at, until: at, insert: () => handOver(span, id) }, ...changes.get(span.text) ?? []]);
  }
  for (const id of edit.removeBeats) {
    if (!script.reader.hasBeatMarker(id)) return null;
    for (const span of s.spans.get(id)) splice(span.text, span.start, span.end);
    const visual = roots.visuals.get(id);
    if (!visual) return null;
    splice(visual, 0, visual.length);
    writes.push(() => {
      for (const { key } of s.gallery(id)) roots.fields.delete(key + "/owner");
      roots.fields.set(beatKey(id) + "/removed", true);
    });
  }
  for (const [text, list] of changes) {
    let limit = text.length;
    for (const { from, until, insert } of list.sort((a, b) => b.from - a.from || b.until - a.until)) {
      if (until > limit) return null;
      limit = from;
      writes.push(() => {
        if (until > from) text.delete(from, until - from);
        insert?.();
      });
    }
  }
  for (const id of edit.removeHeadings) {
    if (!script.reader.showsHeading(id)) return null;
    writes.push(() => roots.fields.set(headingKey(id) + "/removed", true));
  }
  const leaving = new Set([...edit.removeBeats.map(beatKey), ...edit.removeHeadings.map(headingKey)]);
  if (edit.removeHeadings.length) {
    writes.push(lowerHiddenScenes(s, new Set(edit.removeHeadings.map(headingKey)), leaving, filledHeadings(order)));
  }
  for (const id of edit.removeComments) writes.push(() => roots.comments.get(id)?.set("removed", true));
  const listed = new Set(order);
  for (const [i, key] of order.entries()) {
    const row = additions.get(key);
    if (!row) continue;
    const { id, name, fields } = row;
    const before = aboveHiddenScenes(s, order.slice(i + 1).find(id => visible(s, id)) ?? null, listed, leaving);
    const parent = row.parent ? s.order.winner.get(beatKey(row.parent)) : undefined;
    if (row.parent && (!parent || !boundaries.has(key))) return null;
    if (name !== undefined) {
      allocations.push(() => doc.transact(() => {
        const { index, preceding } = beforeBlock(s, before);
        roots.headings.set(id, new Y.Text(name));
        roots.fields.set(key + "/removed", true);
        roots.order.insert(index, [...preceding, orderEntry(key)]);
      }, ALLOC));
    } else {
      const audio = prepareNativeRuns(row.narration);
      const video = prepareNativeRuns(row.visual.map(run => run.atom === "broll" && shots.has(run.id)
        ? { ...run, id: shots.get(run.id) ?? run.id } : run));
      if (!audio || !video || parent && audio.length) return null;
      allocations.push(() => allocate(s, beforeBlock(s, before), [id], !parent, parent));
      const gallery = cloneState(nativeGalleryOf(fields));
      if (!script.standalone) withoutVideoLocations([gallery]);
      const slots = rowSlots(gallery);
      writes.push(() => {
        const strand = roots.narration.get("roll/" + id), visual = roots.visuals.get(id);
        if (strand) writeNativeRuns(doc, strand, 1, audio, null);
        if (visual) writeNativeRuns(doc, visual, 0, video, null);
        if (fields.paragraphStart) roots.fields.set(key + "/paraStart", true);
        roots.fields.set(key + "/status", fields.status ?? "todo");
        if (fields.lengthSeconds !== undefined) roots.fields.set(key + "/duration", fields.lengthSeconds);
        if (slots.length) replaceGallery(s, id, slots);
      });
    }
    writes.push(() => roots.fields.set(key + "/removed", false));
  }
  for (const { id, start } of edit.paragraphs) {
    if (!script.reader.hasBeatMarker(id) && !additions.has(beatKey(id))) return null;
    writes.push(() => roots.fields.set(beatKey(id) + "/paraStart", start));
  }
  if (encoded) for (const id of edit.stamped) writes.push(() => writeNativeEditStamp(script, id, encoded));
  if (edit.title !== undefined) {
    const title = roots.meta.get("title");
    if (!(title instanceof Y.Text) || typeof edit.title !== "string" || !nativeWellFormed(edit.title)
        || /[\r\n]/.test(edit.title) || normalizeDocumentTitle(edit.title, "user") !== edit.title) return null;
    if (title.toString() !== edit.title) {
      const nextTitle = edit.title;
      writes.push(() => { title.delete(0, title.length); title.insert(0, nextTitle); });
    }
  }
  return () => {
    for (const allocate of allocations) allocate();
    if (!writes.length) return false;
    const keepCues = script.keepCueItems(edit.splices.filter(change => !change.visual && !change.name).map(change => change.id), edit.removeBeats);
    return structure(s, () => {
      for (const write of writes) write();
      keepCues?.();
      script.syncVisualOwners?.([
        ...edit.splices.filter(change => change.visual).map(change => change.id),
        ...edit.create.filter(row => row.name === undefined).map(row => row.id)
      ], edit.removeBeats);
    });
  };
}

export function writeFlow(s: Format4Session, script: StrandEditingScript, input: NativeWriterEdit,
  stamp?: NativeEditStamp, body?: NativeCommentBodyPorts, before?: readonly Write[]) {
  let apply;
  try { apply = plan(s, script, copyNativeCompoundInput(input) as NativeWriterEdit, stamp, body, before); }
  catch { apply = null; }
  if (typeof apply === "string") return { kind: "refused", reason: "gallery-full" } as const;
  if (!apply) return { kind: "refused", reason: "range" } as const;
  return { kind: apply() ? "written" : "unchanged" } as const;
}
