import * as Y from "yjs";
import { joinGeneration } from "../../../../shared/collaboration-schema.ts";
import { scenesInOrder, sceneBeforeBeat } from "../../../core/document/scenes.ts";
import { planStandaloneTagText } from "../native/tag-rename-text.ts";
import { normalizeBrollProps } from "../../../core/document/broll.ts";
import { NATIVE_SHOT_PROPS, newNativeShotProps, recordedShotProp } from "../native/shot-props.ts";
import { nativeCellView, nativeStoredOffset } from "../native/inline.ts";
import { rowSlots, pathVideoLinks, videoLinkKey } from "../../../core/document/gallery.ts";
import type { BundledPathLink, Slot } from "../../../core/document/gallery.ts";
import type { DocumentRow, ValidatedDocument } from "../../../core/document/validated.ts";
import { restoredGallerySlots } from "../../../core/merge/gallery.ts";
import { NAMED_PICTURE_GONE } from "../../../application/commands/comments.ts";
import { enterSharedDocument } from "../../../core/migrate.ts";
import type { Run } from "../../../core/text/runs.ts";
import type { Plan, Replay, Stamp, CommandOutcome } from "../../../application/session/document-session.ts";
import { format4Extras } from "./runtime.ts";
import { applyOwnerSync, planOwnerSync, snapshotOwners } from "../../../core/production/owners.ts";
import { createProductionReaders } from "../../../core/production/readers.ts";
import { archivedTagKeys, mentionedTagKeys, separatePlaces } from "../../../core/production/separate-places.ts";
import { noFreeze } from "../../../core/document/freeze.ts";
import type { ProductionReaders } from "../../../core/production/ports.ts";
import { toHtml } from "../../../core/text/html.ts";
import { addPersonRecord, addTagRecord, readRegistryRecords, updateTagRecord, updateTagUnmergedEdits } from "./records.ts";
import { gallerySize, galleryJoinRefusal, foldGallerySlots } from "../../../core/document/gallery.ts";
import { HEADING_MARKER, SCENE_NAME_MAX, startsParagraph } from "../../../core/flow/flow.ts";
import { headingLine } from "../../../core/text/edits.ts";
import { cellLength, projection } from "../../../core/text/runs.ts";
import { useNativeWriterClientId } from "../native/client-id.ts";
import { renameNativeHeading } from "../native/heading-commands.ts";
import { followNativeShotNames, updateShotNamesAfterReplace } from "../native/broll-names.ts";
import { planNativeSavedRecords } from "../native/saved-records.ts";
import { nativeBusy, nativeCallbackGuard } from "../native/script.ts";
import type { StrandEditingScript } from "../native/script.ts";
import { followCommentCopies } from "./comment-copies.ts";
import { openEditingSession } from "../native/editing-session.ts";
import type { SessionEdits, NativeSessionOptions, NativeSessionSource } from "../native/editing-session.ts";
import { nativeAvailability, nativeLiveRange, nativeRangeSnapshot, encodeNativeEditStamp, writeNativeEditStamp } from "../native/text-commands.ts";
import type { NativeTextRange, NativeEditStamp } from "../native/text-commands.ts";
import { openEditingUndo } from "../native/undo-commands.ts";
import { encodeNativeValue, mintNativeId, nativeFieldKey, nativeGalleryOf, sameNativeValue } from "../native/values.ts";
import type { NativeWriterEdit } from "../native/writer-edit.ts";
import { allocate, beforeBlock, createHeading, joinBeats, mendNarration, moveBlocks, removeHeading, splitBeat } from "./commands.ts";
import { startFormat4Document } from "./convert.ts";
import { cueItems } from "./cue-items.ts";
import { replaceGallery, changeField } from "./live-fields.ts";
import { liveReader } from "./live-reader.ts";
import { writeFlow } from "./live-writer.ts";
import { beatKey, headingKey } from "./order.ts";
import { get, runs, visible } from "./reader.ts";
import { declareFormat4Roots, FORMAT4_VERSION } from "./roots.ts";
import { attachFormat4Session, createFormat4Session } from "./session.ts";
import { currentActor } from "../native/comment-commands.ts";
import type { Format4Session } from "./session.ts";
import { copy, validCut } from "./strand-spans.ts";
import { LOCAL, structure, takeHistory } from "./undo-guard.ts";

type LiveScript = StrandEditingScript & { engine: Format4Session; standalone: boolean; actor: () => string };
const written = { kind: "written" } as const, unchanged = { kind: "unchanged" } as const;
const refused = <T extends string>(reason: T) => ({ kind: "refused", reason } as const);

function available(script: LiveScript) {
  const reason = nativeAvailability(script);
  if (reason) return refused(reason);
  script.prepareWrite?.();
  return null;
}

function split(script: LiveScript, range: NativeTextRange, remove: boolean) {
  const denied = available(script);
  if (denied) return denied;
  const checked = nativeRangeSnapshot(range);
  if (!checked || checked.target.cell !== "narration" || !remove && checked.to) return refused("range");
  const live = nativeLiveRange(script, checked);
  if (typeof live === "string") return refused(live);
  const id = checked.target.beat, created = mintNativeId(script.doc, "r");
  const at = script.reader.narrationOffset(id, { type: live.text, index: live.from, assoc: 0 });
  const count = live.pieces.reduce((total, part) => total + part.until - part.from, 0);
  return at !== null && splitBeat(script.engine, id, at, created, false, at + count, script.standalone ? "todo" : undefined)
    ? { kind: "written", created } as const : refused("range");
}

function add(script: LiveScript, index: number, content: Omit<NativeWriterEdit["create"][number], "id">,
  stamp?: NativeEditStamp, transfer?: string, before?: readonly (() => void)[]) {
  const created = mintNativeId(script.doc, "r");
  const order: NativeWriterEdit["order"] = script.reader.rankedOrder().map(({ id, kind }) => ({ id, kind }));
  order.splice(index, 0, { kind: "beat", id: created });
  const result = writeFlow(script.engine, script, { order, create: [{ ...content, id: created }],
    paragraphs: transfer ? [{ id: transfer, start: false }] : [], stamped: [created],
    splices: [], marks: [], removeBeats: [], removeHeadings: [], removeComments: [] }, stamp, undefined, before);
  return result.kind === "written" ? { kind: "written", created } as const : refused("text");
}

// why: a removed heading keeps its place in the stored order, so a beat of that scene returns there, and never
// above the first scene, where it would stand outside every scene
function sceneStart({ engine, reader }: LiveScript, scene: string) {
  const order = reader.outline(), heading = order.findIndex(entry => entry.kind === "heading" && entry.id === scene);
  if (heading >= 0) return heading + 1;
  const keys = [...engine.order.ids()], above = new Set(keys.slice(0, Math.max(0, keys.indexOf(headingKey(scene)))));
  const last = order.findLastIndex(entry => entry.kind === "row" && above.has(beatKey(entry.id)));
  return last >= 0 ? last + 1 : Math.max(0, order.findIndex(entry => entry.kind === "row"));
}

const edits: SessionEdits<LiveScript> = {
  applyNativeWriterEdit(script, edit, stamp, body) {
    return available(script) ?? writeFlow(script.engine, script, edit, stamp, body);
  },
  createFirstNativeBeat(script, text = "", stamp) {
    return available(script) ?? (script.reader.rows().length ? unchanged
      : add(script, 0, { narration: [{ text, marks: {} }], visual: [], fields: {} }, stamp));
  },
  insertNativeBeatAdjacent(script, beat, side, stamp, transfer, text = "") {
    const denied = available(script);
    if (denied) return denied;
    const index = script.reader.outline().findIndex(entry => entry.kind === "row" && entry.id === beat);
    if (index < 0) return refused("missing");
    const move = side === "above" && transfer && get(script.engine, beatKey(beat), "paraStart");
    return add(script, index + Number(side === "below"), { narration: [{ text, marks: {} }], visual: [],
      fields: move ? { paragraphStart: true } : {} }, stamp, move ? beat : undefined);
  },
  putBackNativeBeat(script, saved) {
    const denied = available(script);
    if (denied) return denied;
    if (!saved) return refused("missing");
    const order = script.reader.outline(), { left, right, scene } = saved.placement;
    const start = scene === null ? 0 : sceneStart(script, scene);
    const known = scene === null ? order[0]?.kind === "row" : script.engine.order.winner.has(headingKey(scene));
    const sceneAt = (at: number) => order.slice(0, at).findLast(entry => entry.kind === "heading")?.id;
    // why: a neighbour that has since moved to another scene would take the beat out of its own
    const beside = (id: string | null) => {
      const at = order.findIndex(entry => entry.kind === "row" && entry.id === id);
      return known && sceneAt(at) !== sceneAt(start) ? -1 : at;
    };
    const after = beside(left), before = beside(right);
    const writes: (() => void)[] = [];
    let beat;
    try { beat = planNativeSavedRecords(script, saved, writes); } catch { return refused("stored"); }
    const { narration, visual, fields } = beat;
    return add(script, after >= 0 ? after + 1 : before >= 0 ? before : start, { narration, visual, fields }, undefined, undefined, writes);
  },
  splitNativeVisual(script, id, expected, shownFrom, shownTo, stamp) {
    const denied = available(script);
    if (denied) return denied;
    const s = script.engine, row = script.reader.row(id), text = s.roots.visuals.get(id);
    const encoded = encodeNativeEditStamp(stamp), items = script.reader.visualItems(id);
    const view = nativeCellView(items);
    if (!text || !row || row.visualText !== expected || encoded === null || !Number.isInteger(shownFrom) ||
        !Number.isInteger(shownTo) || shownFrom < 0 || shownFrom > shownTo || shownTo > view.length) return refused("range");
    const from = nativeStoredOffset(view, shownFrom), to = nativeStoredOffset(view, shownTo);
    if (!validCut(items, from) || !validCut(items, to)) return refused("range");
    const created = mintNativeId(script.doc, "r");
    const tail: (typeof items)[number][] = [];
    let index = 0;
    for (const item of items) {
      const start = index;
      index += typeof item.insert === "string" ? item.insert.length : 1;
      if (index > to) tail.push(typeof item.insert === "string" ? { ...item, insert: item.insert.slice(Math.max(0, to - start)) } : item);
    }
    const next = script.reader.rankedOrder(), at = next.findIndex(block => block.kind === "beat" && block.id === id);
    const lower = next[at + 1];
    const target = lower ? lower.kind === "beat" ? beatKey(lower.id) : headingKey(lower.id) : null;
    allocate(s, beforeBlock(s, target), [created], true);
    const destination = s.roots.visuals.get(created);
    if (!destination) return refused("missing");
    structure(s, () => {
      s.roots.fields.set(beatKey(created) + "/removed", false);
      s.roots.fields.set(beatKey(created) + "/status", "todo");
      copy(destination, 0, tail);
      text.delete(from, text.length - from);
      if (encoded) for (const beat of [id, created]) writeNativeEditStamp(script, beat, encoded);
    });
    return { kind: "written", created };
  },
  splitNativeRow: (script, range) => split(script, range, false),
  deleteAndSplitNativeRow: (script, range) => split(script, range, true),
  joinNativeRow(script, lower, upper, glue) {
    const denied = available(script);
    if (denied) return denied;
    const s = script.engine;
    const issue = galleryJoinRefusal(foldGallerySlots([...s.gallery(upper), ...s.gallery(lower)].map(slot => slot.item)));
    if (issue) return refused(issue);
    return joinBeats(s, upper, lower, glue) ? written : refused("above");
  },
  unjoinNativeRow: script => available(script) ?? refused("missing"),
  removeNativeRows(script, ids) {
    const denied = available(script);
    if (denied) return denied;
    if (!ids.length || new Set(ids).size !== ids.length || ids.some(id => !script.reader.hasBeatMarker(id))) return refused("missing");
    const result = writeFlow(script.engine, script, { order: [], create: [], paragraphs: [], stamped: [],
      splices: [], marks: [], removeBeats: [...ids], removeHeadings: [], removeComments: [] });
    return result.kind === "written" ? written : refused("range");
  },
  createNativeHeading(script, range, id, name) {
    const denied = available(script);
    if (denied) return denied;
    const checked = nativeRangeSnapshot(range);
    return checked && !checked.to && checked.target.cell === "narration" && typeof nativeLiveRange(script, checked) !== "string"
      && createHeading(script.engine, id, name, { kind: "beat", id: checked.target.beat }) ? written : refused("range");
  },
  finalizeNativeHeading(script, beat, offset, enter) {
    const denied = available(script);
    if (denied) return denied;
    const row = script.reader.row(beat), state = script.reader.document(), index = state.rows.findIndex(r => r.id === beat);
    if (!row || index < 0 || !Number.isInteger(offset) || offset < 0 || offset > cellLength(row.narration)) return refused("range");
    if (!startsParagraph(state, index) || !projection(row.narration).startsWith(HEADING_MARKER)) return unchanged;
    const follower = state.rows[index + 1], runOn = !!follower && !startsParagraph(state, index + 1);
    const { name, restStart, notice } = headingLine(row.narration, HEADING_MARKER, SCENE_NAME_MAX, enter ? offset : null, runOn);
    const consumed = restStart ?? HEADING_MARKER.length;
    const heading = restStart === undefined ? undefined : mintNativeId(script.doc, "h");
    const order = script.reader.rankedOrder().map(({ kind, id }) => ({ kind, id }));
    const remove = restStart === cellLength(row.narration) && !cellLength(row.visual) && !gallerySize(row.fields);
    const next = follower && !sceneBeforeBeat(state, follower.id) ? follower.id : null;
    const blank = remove && !next ? mintNativeId(script.doc, "r") : null;
    const preceding = heading && sceneBeforeBeat(state, beat) ? mintNativeId(script.doc, "r") + "-before" : null;
    const landing = remove ? blank ?? next ?? beat : beat;
    const create: NativeWriterEdit["create"][number][] = [];
    let at = order.findIndex(block => block.id === beat && block.kind === "beat");
    function insert(id: string, name?: string) {
      order.splice(at++, 0, { kind: name === undefined ? "beat" : "heading", id });
      create.push({ id, ...(name !== undefined && { name }), fields: {}, narration: [], visual: [] });
    }
    if (preceding) insert(preceding);
    if (heading) insert(heading, name ?? "");
    if (blank) insert(blank);
    const result = writeFlow(script.engine, script, { order, create,
      paragraphs: heading ? [{ id: landing, start: false }] : [], stamped: [],
      splices: remove ? [] : [{ id: beat, name: false, from: 0, to: consumed, insert: [] }],
      marks: [], removeBeats: remove ? [beat] : [], removeHeadings: [], removeComments: [] });
    if (result.kind !== "written") return refused("range");
    return { kind: "written", beat: landing, consumed, offset: heading ? 0 : Math.max(0, offset - consumed),
      ...(heading && { heading }), ...(notice && { notice }) };
  },
  renameNativeHeading,
  removeNativeHeading(script, id) {
    const denied = available(script);
    if (denied) return denied;
    const first = script.standalone ? scenesInOrder(script.reader.document())?.find(scene => scene.id === id)?.firstSceneId : undefined;
    return removeHeading(script.engine, id, first) ? written : refused("missing");
  },
  restoreNativeHeading(script, id) {
    const denied = available(script);
    if (denied) return denied;
    if (!script.engine.roots.headings.has(id)) return refused("missing");
    if (visible(script.engine, headingKey(id))) return unchanged;
    structure(script.engine, () => script.engine.roots.fields.set(headingKey(id) + "/removed", false));
    return written;
  },
  moveNativeBlocks: (script, blocks, target) => available(script) ?? (moveBlocks(script.engine, blocks, target) ? written : unchanged),
  moveNativeHeading(script, id, drop, openingId) {
    const denied = available(script);
    if (denied) return denied;
    const { engine } = script;
    const order = [...engine.order.ids()].filter(key => visible(engine, key, true)).map(key => ({
      kind: key.startsWith("h:") ? "heading" as const : "beat" as const, id: key.slice(2)
    }));
    const index = order.findIndex(block => block.kind === "heading" && block.id === id);
    if (index < 0) return refused("missing");
    const next = order.findIndex((entry, i) => i > index && entry.kind === "heading");
    const blocks = order.slice(index, next < 0 ? undefined : next);
    if (openingId !== undefined && (drop?.kind !== "beat" || order[0]?.kind !== "beat" ||
        script.reader.document().rows[0]?.id !== drop.id)) return refused("missing");
    if (moveBlocks(engine, blocks, drop, openingId, true)) return written;
    return openingId === undefined ? unchanged : refused("missing");
  },
  setNativeField(script, target, value) {
    const before = target.kind === "gallery" ? script.reader.row(target.id)?.fields : undefined;
    const stamp = script.standalone ? { at: new Date().toISOString(), by: script.actor() } : undefined;
    return available(script) ??
      changeField(script.engine, target, value, false, before, script.standalone, stamp);
  },
  clearNativeField: (script, target) => available(script) ??
    changeField(script.engine, target, undefined, true, undefined, script.standalone,
      script.standalone ? { at: new Date().toISOString(), by: script.actor() } : undefined)
};

export type Format4StandaloneWrites = ReturnType<typeof standaloneWrites>["writes"];

const STAMP = Symbol("format4-stamp");

function syncVisualOwners(script: LiveScript, beats: readonly string[], readers: ProductionReaders, removed: readonly string[] = []) {
  if (!beats.length && !removed.length) return;
  const stored = script.reader.document();
  const affected = new Set([...beats, ...removed]), deleted = new Set(removed);
  const rows = [...affected].filter(id => !deleted.has(id)).map(id => ({
    id, visualText: toHtml(nativeCellView(runs(script.engine, id, "visual")).runs)
  }));
  if (!rows.some(row => row.visualText.includes("who-anchor")) &&
    !stored.rows.some(row => affected.has(row.id) && row.visualText?.includes("who-anchor"))) return;
  const before = { ...stored, ...readRegistryRecords(script.engine.roots) };
  const plan = planOwnerSync(snapshotOwners(stored, readers), before, readers, { rows, removed });
  if (!plan.fields.length) return;
  const next = { ...before, people: [...before.people], productionTags: before.productionTags.map(tag => tag && { ...tag }) };
  applyOwnerSync(plan, next, { id: prefix => mintNativeId(script.doc, prefix), docId: () => before.docId });
  const { roots } = script.engine;
  next.people.forEach((person, index) => {
    if (index >= before.people.length) addPersonRecord(roots, person, index, new Y.Map());
  });
  next.productionTags.forEach((tag, index) => {
    if (tag && tag.owner !== before.productionTags[index]?.owner) updateTagRecord(roots, tag);
  });
}

function standaloneWrites(script: LiveScript) {
  const { engine } = script, { doc, roots, undoManager } = engine, { meta } = roots;
  // why: title undo must not restore older save stamps from the same metadata object.
  const extra = new Y.Map<unknown>(Object.entries(format4Extras(meta.get("extra"))));
  doc.transact(() => meta.set("extra", extra), STAMP);
  const metadataCopy = () => enterSharedDocument({ ...script.reader.document() });
  const tagCopy = () => {
    const current = script.reader.document();
    return enterSharedDocument({ ...current, productionTags: current.productionTags.map(tag => tag ? { ...tag } : tag) });
  };
  const snapshot = () => enterSharedDocument(JSON.parse(JSON.stringify(script.reader.document())));
  const autoThumbs: Array<{ rowId: string; slotKey: string; posterKey: string; ref: NonNullable<Slot["ref"]> }> = [];
  let pendingFills: Array<(draft: ValidatedDocument) => boolean> = [];
  const hasPoster = (slotKey: string, posterKey: string) =>
    !!(roots.fields.get(slotKey + "/link:" + encodeURIComponent(posterKey)) as { link?: { poster?: boolean } } | undefined)?.link?.poster;
  const applyFill = (change: (draft: ValidatedDocument) => boolean, inCommand = false): boolean => {
    if (inCommand ? script.closed() : available(script)) return false;
    const stored = script.reader.document(), draft = snapshot();
    if (!change(draft)) return false;
    const rows = draft.rows.filter((row, index) => !sameNativeValue(nativeGalleryOf(row), nativeGalleryOf(stored.rows[index] ?? {})));
    if (!rows.length) return false;
    const added: typeof autoThumbs = [];
    for (const row of rows) {
      const before = engine.gallery(row.id);
      rowSlots(row).forEach((slot, index) => {
        const existing = before[index], poster = slot.links.find(link => link.poster);
        if (existing && !existing.item.ref && slot.ref && poster) {
          added.push({ rowId: row.id, slotKey: existing.key, posterKey: videoLinkKey(poster), ref: slot.ref });
        }
      });
    }
    // why: outside the undo stack the picture leaves with its pasted link in one Undo and returns with it on Redo.
    doc.transact(() => {
      for (const row of rows) replaceGallery(engine, row.id, rowSlots(row));
    }, STAMP);
    autoThumbs.push(...added);
    return true;
  };
  undoManager.on("stack-item-added", ({ type, origin }) => {
    if (origin !== undoManager && type === "undo" && !undoManager.redoStack.length) pendingFills = [];
  });
  const namedAt = new Map<string, (typeof undoManager.undoStack)[number]>();
  undoManager.on("stack-cleared", ({ undoStackCleared }) => { if (undoStackCleared) namedAt.clear(); });
  function shotsNamed(ids: readonly string[]): void {
    const step = undoManager.undoStack.at(-1);
    if (step) for (const id of ids) namedAt.set(id, step);
  }
  function afterHistory(direction: "undo" | "redo") {
    if (script.closed()) return;
    followNativeShotNames(script, namedAt, undoManager.undoStack);
    if (direction === "undo") {
      const stale = autoThumbs.filter(({ rowId, slotKey, posterKey, ref }) =>
        roots.fields.get(slotKey + "/owner") === rowId && sameNativeValue(roots.fields.get(slotKey + "/ref"), ref) && !hasPoster(slotKey, posterKey));
      if (stale.length) doc.transact(() => {
        for (const { slotKey } of stale) roots.fields.set(slotKey + "/ref", null);
      }, STAMP);
      return;
    }
    const restore = autoThumbs.filter(({ rowId, slotKey, posterKey }) =>
      roots.fields.get(slotKey + "/owner") === rowId && roots.fields.get(slotKey + "/ref") === null && hasPoster(slotKey, posterKey));
    if (restore.length) doc.transact(() => {
      for (const { slotKey, ref } of restore) roots.fields.set(slotKey + "/ref", ref);
    }, STAMP);
    if (pendingFills.length) pendingFills = pendingFills.filter(change => !applyFill(change, true));
  }
  const writes = {
    undoDepth: () => undoManager.undoStack.length,
    redoDepth: () => undoManager.redoStack.length,
    tagCell(plan: Plan, cells: (html: string) => readonly Run[]) {
      const blocked = available(script);
      if (blocked) return blocked;
      const textCells = plan.changes.cells.filter(cell => cell.field === "visualText" || cell.field === "audioText");
      const target = textCells.length === 1 ? textCells[0] : null;
      if (!target || plan.changes.docFields.some(key => key !== "productionTags")) return refused("range");
      const before = script.reader.document(), row = before.rows.find(item => item.id === target.rowId);
      if (!row) return refused("missing");
      const copy = { ...row }, next = enterSharedDocument({ ...before, rows: [copy], productionTags: [...before.productionTags] });
      plan.apply(next);
      const tags = next.productionTags.slice(before.productionTags.length);
      const visual = target.field === "visualText", id = row.id;
      const field = visual ? "visualText" : "audioText";
      const from = cells(row[field] ?? "");
      const places = separatePlaces(before.productionTags, () => new Set([...archivedTagKeys(before), ...mentionedTagKeys(script.reader.rows().flatMap(item => [item.visual, item.narration]))]),
        () => mintNativeId(doc, "t") + "-" + String(places.tags().length));
      const to = places.separate(from, cells(copy[field] ?? ""));
      tags.push(...places.tags());
      return writeFlow(engine, script, {
        order: [], create: [], stamped: [id], removeBeats: [], removeHeadings: [], removeComments: [],
        ...(tags.length ? { pastedProduction: { people: [], tags, shots: [] } } : {}),
        splices: [{ id, name: false, visual, from: 0, to: cellLength(from), insert: [{ runs: to }] }],
        marks: [], paragraphs: []
      }, { at: String(copy.updatedAt), by: String(copy.updatedBy) });
    },
    renameTag(plan: Plan, cells: (html: string) => readonly Run[]) {
      const blocked = available(script);
      if (blocked) return blocked;
      const before = script.reader.document(), next = tagCopy();
      next.rows = before.rows.map(row => ({ ...row }));
      next.brollShots = before.brollShots.map(shot => ({ ...shot }));
      plan.apply(next);
      const rows = new Map(next.rows.map(row => [row.id, row]));
      const changes = plan.changes.cells.flatMap(({ rowId, field }) => {
        const row = rowId && rows.get(rowId);
        return row && (field === "audioText" || field === "visualText")
          ? [{ row: row.id, visual: field === "visualText", runs: cells(row[field] ?? "") }] : [];
      });
      const writes = planStandaloneTagText(script, changes);
      if (typeof writes === "string") return refused(writes);
      const tags = new Map(next.productionTags.flatMap(tag => tag?.id ? [[tag.id, tag] as const] : []));
      structure(engine, () => {
        for (const change of changes) {
          script.preserveTagSource?.(change.row, change.visual);
        }
        for (const write of writes) write();
        for (const id of new Set(changes.map(change => change.row))) {
          const row = rows.get(id);
          if (row) roots.edited.set(id, encodeNativeValue({ updatedAt: row.updatedAt, updatedBy: row.updatedBy }));
        }
        const oldShots = new Map(before.brollShots.map(shot => [shot.id, shot]));
        for (const old of before.productionTags) {
          if (!old?.id) continue;
          const tag = tags.get(old.id);
          const record = roots.tags.get(old.id);
          if (!tag) record?.set("removed", true);
          else if (JSON.stringify(old) !== JSON.stringify(tag)) {
            if (record) {
              updateTagRecord(roots, tag);
              updateTagUnmergedEdits(roots, tag);
            } else addTagRecord(roots, tag, next.productionTags.indexOf(tag), new Y.Map());
          }
        }
        for (const shot of next.brollShots) {
          const old = oldShots.get(shot.id), record = roots.shots.get(shot.id);
          if (shot.props !== old?.props) record?.set(NATIVE_SHOT_PROPS, newNativeShotProps(
            normalizeBrollProps(shot.props, []).map(prop => recordedShotProp(roots.tags, prop))));
          if (shot.location !== old?.location) record?.set(nativeFieldKey("location"), encodeNativeValue(shot.location));
        }
      });
      return written;
    },
    importRows(plan: Plan, cells: (html: string) => readonly Run[], reconcile?: (next: ValidatedDocument, rows: readonly DocumentRow[]) => void) {
      const blocked = available(script);
      if (blocked) return blocked;
      const next = snapshot();
      const beforePeople = next.people.length, beforeTags = next.productionTags.length, beforeShots = next.brollShots.length;
      const headings = plan.changes.docFields.includes("sections") ? scenesInOrder(next)?.map(section => section.id) ?? [] : [];
      plan.apply(next);
      const rows = next.rows.slice(-plan.changes.rowsInserted.length);
      const first = rows[0];
      if (!first) return refused("missing");
      reconcile?.(next, rows);
      const people = next.people.slice(beforePeople);
      const tags = next.productionTags.slice(beforeTags);
      const shots = next.brollShots.slice(beforeShots);
      return writeFlow(engine, script, {
        order: rows.map(({ id }) => ({ kind: "beat", id })),
        create: rows.map(row => ({ id: row.id, narration: cells(row.audioText ?? ""), visual: cells(row.visualText ?? ""), fields: row })),
        stamped: rows.map(row => row.id), removeBeats: [...plan.changes.rowsRemoved], removeHeadings: headings,
        ...(people.length || tags.length || shots.length ? { pastedProduction: { people, tags, shots } } : {}),
        splices: [], marks: [], paragraphs: [], removeComments: []
      }, { at: String(first.updatedAt), by: String(first.updatedBy) });
    },
    restoreImage(id: string, imageRef: unknown, stamp: NativeEditStamp, name?: string) {
      const blocked = available(script);
      if (blocked) return blocked;
      const current = script.reader.document();
      const comment = current.comments.find(item => item.id === id && item.kind === "conflict" && item.field === "visualImage");
      const row = comment && current.rows.find(item => item.id === comment.rowId);
      const record = roots.comments.get(id), encoded = encodeNativeEditStamp(stamp);
      if (!row || !record || !encoded) return refused("missing");
      const slots = restoredGallerySlots(row, imageRef, name);
      if (!slots) return refused(NAMED_PICTURE_GONE);
      structure(engine, () => {
        replaceGallery(engine, row.id, slots);
        writeNativeEditStamp(script, row.id, encoded);
        record.set("removed", true);
      });
      return written;
    },
    stampStandalone(task: Stamp, generation: number): CommandOutcome {
      if (!["attribute", "stamp-edit", "stamp-document-id", "stamp-tag-registry"].includes(task.name)) return { kind: "rejected", reason: "unsupported-stamp" };
      const beforeTags = task.name === "stamp-tag-registry"
        ? new Map(script.reader.document().productionTags.flatMap(tag => tag ? [[tag.id, tag] as const] : []))
        : null;
      const next = task.name === "stamp-tag-registry" ? tagCopy() : metadataCopy();
      const plan = task.plan(next);
      if (!plan) return { kind: "noop" };
      plan.apply(next);
      doc.transact(() => {
        if (task.name === "stamp-tag-registry") {
          next.productionTags.forEach((tag, index) => {
            if (!tag?.id) return;
            if (!roots.tags.has(tag.id)) addTagRecord(roots, tag, index, new Y.Map());
            else if (JSON.stringify(beforeTags?.get(tag.id)) !== JSON.stringify(tag)) updateTagRecord(roots, tag);
          });
        } else if (task.name === "stamp-document-id") meta.set("docId", encodeNativeValue(next.docId));
        else if (task.name === "attribute") extra.set("personColors", next.personColors);
        else {
          if (plan.changes.docFields.includes("rev")) meta.set("rev", encodeNativeValue(next.rev));
          for (const key of ["lastEditedBy", "lastEditedAt"]) extra.set(key, next[key]);
        }
      }, STAMP);
      return { kind: "applied", generation, changes: plan.changes };
    },
    setFileTitle(task: Stamp) {
      const next = metadataCopy(), plan = task.plan(next), title = meta.get("title");
      if (!plan || !(title instanceof Y.Text)) return false;
      plan.apply(next);
      return structure(engine, () => {
        title.delete(0, title.length);
        title.insert(0, next.title);
        extra.set("titleOrigin", next.titleOrigin);
        if (next.titleVersion === undefined) extra.delete("titleVersion");
        else extra.set("titleVersion", next.titleVersion);
      });
    },
    relinkVideoPaths(links: readonly BundledPathLink[]) {
      const rows = snapshot().rows.filter(row => pathVideoLinks([row], links));
      if (!rows.length) return "unchanged" as const;
      doc.transact(() => {
        for (const row of rows) replaceGallery(engine, row.id, rowSlots(row));
      }, STAMP);
      return "applied" as const;
    },
    decideParagraphs(task: Replay) {
      const next = snapshot(), plan = task.plan(next);
      if (!plan || "refused" in plan) return false;
      plan.apply(next);
      doc.transact(() => {
        for (const { rowId, field } of plan.changes.cells) {
          if (rowId && field === "paragraphStart") roots.fields.set(beatKey(rowId) + "/paraStart", true);
        }
        extra.set("paragraphsDecided", next.paragraphsDecided);
      }, STAMP);
      return true;
    },
    fillGallery(change: (draft: ValidatedDocument) => boolean): boolean {
      if (applyFill(change)) return true;
      if (!available(script) && undoManager.redoStack.length) pendingFills.push(change);
      return false;
    },
    clearUndo: () => {
      autoThumbs.length = 0;
      pendingFills = [];
      undoManager.clear();
    }
  };
  return { writes, afterHistory, shotsNamed };
}

export function openFormat4LiveSession(source: Exclude<NativeSessionSource, { kind: "empty" }> | { kind: "loaded"; doc: Y.Doc }, options: NativeSessionOptions,
  standalone?: (writes: Format4StandaloneWrites) => void) {
  return openEditingSession<LiveScript>(options, () => {
    const engine = source.kind === "loaded" ? attachFormat4Session(source.doc, declareFormat4Roots(source.doc))
      : source.kind === "document" ? startFormat4Document(source.document, source.conversion.cells) : createFormat4Session(source.state);
    const { doc, roots, undoManager } = engine;
    try {
      if (roots.meta.get("format") !== FORMAT4_VERSION || "state" in source && !Y.snapshotContainsUpdate(Y.snapshot(doc), source.state) ||
          !joinGeneration(roots.meta.get("generation"))) {
        throw new Error("Incomplete Format 4 state");
      }
      useNativeWriterClientId(doc);
      let closed = false;
      const isClosed = () => closed || doc.isDestroyed;
      const readers = standalone && source.kind === "document" && createProductionReaders(source.conversion.cells, noFreeze);
      const script: LiveScript = {
        ...(standalone && { updateShotNamesAfterReplace: beats => updateShotNamesAfterReplace(script, beats) }),
        ...(readers && {
          syncVisualOwners: (beats, removed) => syncVisualOwners(script, beats, readers, removed),
          preserveTagSource: (row, visual) => {
            const entry = engine.untouched.get((visual ? "visualText" : "audioText") + row);
            if (entry) entry.keepForUndo = true;
          }
        }),
        shotsNamed: ids => { standaloneState?.shotsNamed(ids); },
        engine, standalone: !!standalone, actor: () => currentActor(options.actor), doc, roots, origin: LOCAL, busy: () => nativeBusy(doc), closed: isClosed,
        guardSharedCallback: nativeCallbackGuard(doc), close: () => { closed = true; },
        keepCueItems: cueItems(engine, () => script.reader.rows()),
        followCommentCopies: range => followCommentCopies(engine, range),
        ...liveReader(engine, isClosed, standalone && source.kind === "document" ? source.document : undefined),
        mendNarration: id => { mendNarration(engine, id); },
        removedBeat: id => get(engine, beatKey(id), "removed") === true && !get(engine, beatKey(id), "archived"),
        isStoredScript: () => roots.meta.get("title") instanceof Y.Text && !!script.reader.document().docId
      };
      const standaloneState = standalone ? standaloneWrites(script) : null;
      if (standalone && standaloneState) standalone(standaloneState.writes);
      const undo = openEditingUndo(script, undoManager, (direction, stop) => {
        const result = takeHistory(engine, direction, stop);
        if (result && !("kind" in result)) standaloneState?.afterHistory(direction);
        return result;
      });
      return { script, undo };
    } catch (error) {
      doc.destroy();
      throw error;
    }
  }, edits, script => script);
}
