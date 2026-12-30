import * as Y from "yjs";
import { refsIn } from "../../../../shared/blob-policy.ts";
import { format4Extras } from "./runtime.ts";
import { archivedBeats, projectArchive } from "../../../core/document/archive.ts";
import { keepTitleBrackets, sharedSchema } from "../../../core/document/fields.ts";
import type { DocumentRow, DocumentShape } from "../../../core/document/validated.ts";
import { commentIds } from "../../../core/text/runs.ts";
import { nativeBrollClaimField, nativeBrollClaims } from "../native/broll-claims.ts";
import { nativeCellView, removedNativeCommentAnchors } from "../native/inline.ts";
import type { NativeDeltaItem } from "../native/inline.ts";
import { readNativeOnce } from "../native/reader.ts";
import type { NativeReadRow, NativeOutlineEntry } from "../native/reader.ts";
import { NativeRegistryLabels } from "../native/registry-labels.ts";
import { foldNativeBrollRecords, nativeShotLinePlan, nativeShotLinesChanged, projectNativeRegistries, projectNativeTags } from "../native/registry-projection.ts";
import type { StrandEditingScript } from "../native/script.ts";
import { deepFrozen, nativeFieldKey, sameNativeValue } from "../native/values.ts";
import { joinedPlace } from "./comment-copies.ts";
import { projectBeat } from "./convert.ts";
import { beatKey, headingKey } from "./order.ts";
import { get, headingRecord, readBeat, returningHeadings, runs, visible } from "./reader.ts";
import { readCommentRecords, readPackagingRecord, readRegistryRecords } from "./records.ts";
import type { Format4Session } from "./session.ts";
import { delta, locate, size } from "./strand-spans.ts";
import { withNativeSource } from "./upgrade.ts";

type Anchor = { id: string; field: "visualText" | "audioText" };
type Registry = ReturnType<typeof projectNativeRegistries> & {
  records: Pick<DocumentShape, "people" | "productionTags" | "brollShots">;
};

function readMeta({ meta }: Format4Session["roots"]) {
  const fields = format4Extras(meta.get("extra"));
  const title = String(meta.get("title") ?? "");
  keepTitleBrackets(fields, title);
  for (const key of ["docId", "rev", "schema", "wordsPerMinute", "targetSeconds"]) {
    if (meta.has(key)) fields[key] = JSON.parse(String(meta.get(key))) as unknown;
  }
  return deepFrozen({ ...fields, title, docId: String(fields.docId ?? ""),
    rev: Number(fields.rev ?? 0), schema: sharedSchema(Number(fields.schema ?? 0)) });
}

function readLayout(s: Format4Session) {
  const outlineEntries: NativeOutlineEntry[] = [], storedEntries: NativeOutlineEntry[] = [], rows: { id: string }[] = [];
  const sections: { id: string; name: string; firstSceneId: string }[] = [];
  const archived = new Set<string>(), beatArchived = new Map<string, boolean>();
  let heading: { id: string; name: string } | undefined, hiddenHeading: string | undefined;
  const returning = returningHeadings(s);
  for (const key of s.order.ids()) {
    if (!visible(s, key, true)) continue;
    const kept = returning.get(key);
    if (kept && kept !== hiddenHeading) heading = headingRecord(s, kept);
    hiddenHeading = kept;
    const id = key.slice(2);
    if (key.startsWith("h:")) {
      heading = headingRecord(s, key);
      const { name } = heading;
      outlineEntries.push({ kind: "heading", id, name });
      storedEntries.push({ kind: "heading", id, name });
      continue;
    }
    if (heading) sections.push({ ...heading, firstSceneId: id });
    heading = undefined;
    rows.push({ id });
    storedEntries.push({ kind: "row", id });
    const hidden = !!get(s, key, "archived");
    beatArchived.set(id, hidden);
    if (hidden) archived.add(id);
    else outlineEntries.push({ kind: "row", id });
  }
  const layout: { rows: { id: string }[]; sections?: unknown } = { rows };
  if (sections.length || s.roots.meta.has("sections") && !s.roots.headings.size) layout.sections = sections;
  projectArchive(layout, archived);
  const archivedPositions = new Map(archivedBeats(layout).map(row => [row.id, deepFrozen(row.archivePosition)]));
  return {
    outlineEntries: deepFrozen(outlineEntries), storedEntries: deepFrozen(storedEntries), beatArchived, archivedPositions,
    visibleRowIds: layout.rows.map(row => row.id), archivedRowIds: [...archived],
    sections: deepFrozen(layout.sections)
  };
}

function frozenRows<T>(ids: readonly string[], cache: ReadonlyMap<string, T>): T[] {
  const rows = ids.map(id => {
    const row = cache.get(id);
    if (!row) throw new Error("Missing projected beat: " + id);
    return row;
  });
  Object.freeze(rows);
  return rows;
}

function inFileOrder<T extends object>(value: T, keys?: readonly string[]): T {
  if (!keys) return value;
  const ordered = Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key as keyof T]]));
  return { ...ordered, ...value };
}

export function liveReader(s: Format4Session, isClosed: () => boolean, source?: DocumentShape) {
  const fileKeys = source && Object.keys(source);
  const rowKeys = source && new Map(source.rows.map(row => [row.id, Object.keys(row)]));
  const tagKeys = source && new Map(source.productionTags.flatMap(tag => tag ? [[tag.id, Object.keys(tag)] as const] : []));
  const shotKeys = source && new Map(source.brollShots.map(shot => [shot.id, Object.keys(shot)]));
  const commentKeys = source && new Map(source.comments.map(comment => [comment.id, Object.keys(comment)]));
  const { roots, spans } = s;
  const hasBeatMarker = (id: string) => visible(s, beatKey(id));
  const showsHeading = (id: string) => visible(s, headingKey(id));
  const readRows = new Map<string, NativeReadRow>(), docRows = new Map<string, DocumentRow>();
  const narrationDeltas = new Map<string, readonly NativeDeltaItem[]>();
  const strandMembers = new Map<Y.Text, readonly string[]>();
  const beatAnchors = new Map<string, readonly Anchor[]>(), multiBrollBeats = new Set<string>();
  const dirtyStrands = new Set<Y.Text>(), dirtyBeats = new Set<string>(), noticeChanged = new Set<string>();
  let layoutDirty = true, allBeatsDirty = true, noticeLayout = true;
  let layoutCache: ReturnType<typeof readLayout> | undefined;
  let documentCache: DocumentShape | undefined, archivedCache: DocumentRow[] | undefined;
  let metaCache: ReturnType<typeof readMeta> | undefined, packagingCache: ReturnType<typeof readPackagingRecord> | undefined;
  let rawCommentsCache: DocumentShape["comments"] | undefined, anchoredCommentsCache: DocumentShape["comments"] | undefined;
  let removedCommentAnchors: ReadonlySet<string> | undefined;
  let anchors: Map<string, { rowId: string; field: Anchor["field"] }> | undefined;
  let claimsCache: ReturnType<typeof nativeBrollClaims> | undefined;
  let registryCache: Registry | undefined, registryLabels: NativeRegistryLabels | undefined;
  let tagProjection: ReturnType<typeof projectNativeTags> | undefined, shotFold: ReturnType<typeof foldNativeBrollRecords> | undefined;
  let shotLines: { plan: ReturnType<typeof nativeShotLinePlan>; seeded: ReadonlySet<string> } | undefined;
  const brollClaims = () => claimsCache ??= nativeBrollClaims(roots.shots);
  const visualItems = (id: string) => runs(s, id, "visual", brollClaims());

  function dirty(id: string) {
    dirtyBeats.add(id);
    noticeChanged.add(id);
  }
  function reshape() { layoutDirty = true; }
  function resetBeats() { layoutDirty = allBeatsDirty = true; }

  roots.narration.observeDeep(events => {
    for (const { target } of events) {
      if (!(target instanceof Y.Text)) return resetBeats();
      dirtyStrands.add(target);
    }
  });
  roots.visuals.observeDeep(events => {
    for (const { target } of events) {
      const id = target instanceof Y.Text && s.visualId(target);
      if (!id) return resetBeats();
      dirty(id);
    }
  });
  roots.edited.observe(event => {
    for (const id of event.changes.keys.keys()) dirty(id);
  });
  roots.fields.observe(event => {
    for (const [key, change] of event.changes.keys) {
      const end = key.lastIndexOf("/");
      if (key.startsWith("b:") && end > 2) {
        dirty(key.slice(2, end));
        const prop = key.slice(end + 1);
        if (prop === "removed" || prop === "archived" || prop === "kept") reshape();
      } else if (key.startsWith("gallery/")) {
        if (end <= 8) return resetBeats();
        const owner = roots.fields.get(key.slice(0, end) + "/owner");
        if (typeof owner === "string") dirty(owner);
        if (key.endsWith("/owner") && typeof change.oldValue === "string") dirty(change.oldValue);
      } else if (key.startsWith("h:")) reshape();
      else return resetBeats();
    }
  });
  roots.order.observe(reshape);
  roots.headings.observeDeep(reshape);
  roots.meta.observeDeep(events => {
    metaCache = undefined;
    if (events.some(event => event.keys.has("sections"))) reshape();
    if (events.some(event => event.keys.has("sourceBaseline"))) originals = undefined;
  });
  roots.packaging.observeDeep(() => { packagingCache = undefined; });
  function invalidateComments() {
    rawCommentsCache = anchoredCommentsCache = undefined;
  }
  roots.comments.observeDeep(events => {
    invalidateComments();
    const before = removedCommentAnchors;
    if (!before || !events.some(event => event.path.length === 0 || event.path.length === 1 &&
      (event.keys.has("removed") || event.keys.has(nativeFieldKey("anchorId"))))) return;
    const after = removedNativeCommentAnchors(roots.comments);
    removedCommentAnchors = after;
    if (before.size !== after.size || [...before].some(anchor => !after.has(anchor))) {
      for (const id of docRows.keys()) dirty(id);
    }
  });
  roots.replies.observeDeep(invalidateComments);
  function invalidateTags() {
    registryCache = tagProjection = shotFold = undefined;
  }
  roots.people.observeDeep(invalidateTags);
  roots.tags.observeDeep(invalidateTags);
  roots.tagKeys.observe(invalidateTags);
  roots.shots.observeDeep(events => {
    registryCache = shotFold = shotLines = undefined;
    if (!events.some(event => event.path.length === 0 || event.path.length === 1 && [...event.keys.keys()].some(nativeBrollClaimField))) return;
    claimsCache = undefined;
    for (const id of multiBrollBeats) dirty(id);
  });
  s.doc.on("afterTransaction", transaction => {
    if (transaction.changed.size) documentCache = undefined;
  });

  function syncStrands() {
    if (allBeatsDirty) {
      strandMembers.clear();
      narrationDeltas.clear();
      for (const text of roots.narration.values()) strandMembers.set(text, spans.members(text));
      for (const members of strandMembers.values()) {
        for (const id of members) narrationDeltas.set(id, delta(spans.get(id)));
      }
    } else for (const text of dirtyStrands) {
      const previous = strandMembers.get(text) ?? [], members = spans.members(text);
      if (!sameNativeValue(previous, members)) reshape();
      strandMembers.set(text, members);
      for (const id of new Set([...previous, ...members])) {
        const cells = spans.get(id), next = delta(cells);
        if (!sameNativeValue(narrationDeltas.get(id) ?? [], next)) dirty(id);
        if (cells.length) narrationDeltas.set(id, next);
        else narrationDeltas.delete(id);
      }
    }
    dirtyStrands.clear();
  }

  function invalidateAnchors() {
    anchors = undefined;
    if (anchoredCommentsCache?.length) anchoredCommentsCache = undefined;
  }

  function rebuildBeat(id: string, layout: ReturnType<typeof readLayout>) {
    multiBrollBeats.delete(id);
    const removed = removedCommentAnchors ??= removedNativeCommentAnchors(roots.comments);
    const block = readBeat(s, id, true, brollClaims(), beat => multiBrollBeats.add(beat), removed);
    if (!block) return;
    const docRow = projectBeat(s, block);
    const { id: rowId, audioText, visualText, ...fields } = docRow;
    const previous = readRows.get(id);
    const next = deepFrozen({ id: rowId, members: [id], narration: block.audioRuns, visual: block.visualRuns,
      audioText: audioText ?? "", visualText: visualText ?? "", fields });
    readRows.set(id, next);
    if (layout.beatArchived.get(id)) {
      docRow.archivePosition = layout.archivedPositions.get(id);
      archivedCache = undefined;
    } else if (registryLabels?.update(next, previous)) registryCache = undefined;
    if (previous && nativeShotLinesChanged(shotLines?.seeded, previous, next, brollClaims())) {
      registryCache = shotLines = undefined;
    }
    docRows.set(id, deepFrozen(inFileOrder(docRow, rowKeys?.get(id))));
    const marks: Anchor[] = [];
    for (const [field, runs] of [["visualText", next.visual], ["audioText", next.narration]] as const) {
      for (const anchor of commentIds(runs)) marks.push({ id: anchor, field });
    }
    if (!sameNativeValue(beatAnchors.get(id), marks)) {
      beatAnchors.set(id, marks);
      if (!layout.beatArchived.get(id)) invalidateAnchors();
    }
  }

  function sync() {
    if (dirtyStrands.size || allBeatsDirty) syncStrands();
    if (layoutCache && !layoutDirty) {
      for (const id of dirtyBeats) {
        const key = beatKey(id);
        const archived = visible(s, key, true) ? !!get(s, key, "archived") : undefined;
        if (archived !== layoutCache.beatArchived.get(id)) { reshape(); break; }
      }
    }
    if (!layoutCache || layoutDirty) {
      const previous = layoutCache;
      layoutCache = readLayout(s);
      noticeLayout = true;
      registryCache = registryLabels = shotLines = undefined;
      if (archivedCache && !sameNativeValue(previous?.archivedRowIds, layoutCache.archivedRowIds)) archivedCache = undefined;
      invalidateAnchors();
      for (const id of docRows.keys()) {
        if (layoutCache.beatArchived.has(id)) continue;
        docRows.delete(id);
        readRows.delete(id);
        multiBrollBeats.delete(id);
        beatAnchors.delete(id);
      }
      for (const [id, archived] of layoutCache.beatArchived) {
        if (allBeatsDirty || previous?.beatArchived.get(id) !== archived ||
          archived && !sameNativeValue(previous.archivedPositions.get(id), layoutCache.archivedPositions.get(id))) dirtyBeats.add(id);
      }
    }
    for (const id of dirtyBeats) if (layoutCache.beatArchived.has(id)) rebuildBeat(id, layoutCache);
    dirtyBeats.clear();
    layoutDirty = allBeatsDirty = false;
    return layoutCache;
  }

  function row(id: string) {
    return sync().beatArchived.get(id) === false ? readRows.get(id) ?? null : null;
  }
  const outline = () => sync().outlineEntries;
  const rows = () => frozenRows(sync().visibleRowIds, readRows);
  function noticeBeat(id: string) {
    const r = row(id);
    return r && { id, row: id, narration: r.narration, visual: r.visual, fields: r.fields, joined: null };
  }

  function commentAnchors() {
    const layout = sync();
    if (anchors) return anchors;
    anchors = new Map();
    for (const rowId of layout.visibleRowIds) {
      for (const { id, field } of beatAnchors.get(rowId) ?? []) {
        if (!anchors.has(id)) anchors.set(id, Object.freeze({ rowId, field }));
      }
    }
    return anchors;
  }
  function comments() {
    const raw = rawCommentsCache ??= readCommentRecords(roots);
    return anchoredCommentsCache ??= deepFrozen(raw.map(comment => {
      if (comment.kind === "conflict" || comment.field === "title") return inFileOrder(comment, commentKeys?.get(comment.id));
      const at = commentAnchors().get(comment.anchorId || comment.id) ?? joinedPlace(s, comment);
      return inFileOrder(at ? { ...comment, ...at } : comment, commentKeys?.get(comment.id));
    }));
  }

  function registries(document: DocumentShape): Registry {
    let visibleRows: readonly NativeReadRow[] | undefined;
    const forRegistry = () => visibleRows ??= rows();
    const claims = brollClaims();
    const projected = projectNativeRegistries(document, roots, forRegistry, {
      claims,
      tags: (tags, people) => tagProjection ??= projectNativeTags(tags, roots, people),
      shots: (shots, people) => shotFold ??= foldNativeBrollRecords(shots, people, claims),
      derivedTags: published => (registryLabels ??= new NativeRegistryLabels(forRegistry())).derive(published),
      shotLines: state => {
        if (!shotLines) {
          const plan = nativeShotLinePlan(state, forRegistry(), claims);
          shotLines = { plan, seeded: new Set(plan.create.map(shot => shot.id)) };
        }
        return shotLines.plan;
      }
    });
    const { people } = document;
    const productionTags = tagKeys ? document.productionTags.map(tag => tag ? inFileOrder(tag, tagKeys.get(tag.id)) : tag) : document.productionTags;
    const brollShots = shotKeys ? document.brollShots.map(shot => inFileOrder(shot, shotKeys.get(shot.id))) : document.brollShots;
    return { ...projected, records: deepFrozen({ people, productionTags, brollShots }) };
  }

  function document(): DocumentShape {
    if (documentCache) return documentCache;
    const { visibleRowIds, archivedRowIds, sections } = sync();
    const state: DocumentShape = {
      ...(metaCache ??= readMeta(roots)), rows: frozenRows(visibleRowIds, docRows), comments: comments(),
      ...(registryCache?.records ?? readRegistryRecords(roots)),
      ...(packagingCache ??= deepFrozen(readPackagingRecord(roots))),
      ...(sections !== undefined ? { sections } : {})
    };
    if (archivedRowIds.length) {
      state.archivedBeats = archivedCache ??= frozenRows(archivedRowIds, docRows);
    }
    if (!registryCache) {
      registryCache = registries(state);
      Object.assign(state, registryCache.records);
    }
    return documentCache = Object.freeze(inFileOrder(state, fileKeys));
  }

  const pictureRefs = new WeakMap<DocumentRow, readonly string[]>();
  function pictureReferences() {
    const state = document(), required = new Set<string>();
    function add(row: DocumentRow) {
      let refs = pictureRefs.get(row);
      if (!refs) {
        refs = refsIn({ rows: [row] });
        pictureRefs.set(row, refs);
      }
      for (const sha of refs) required.add(sha);
    }
    state.rows.forEach(add);
    archivedBeats(state).forEach(add);
    for (const sha of refsIn({ comments: state.comments, packaging: state.packaging })) required.add(sha);
    const baseline = roots.meta.get("sourceBaseline");
    const tracked = new Set(required);
    if (baseline instanceof Uint8Array) {
      for (const sha of originalPictures(baseline)) tracked.add(sha);
    }
    return { required: [...required], tracked: [...tracked] };
  }

  const strandCells: StrandEditingScript["strandCells"] = (id, cell) => {
    if (cell === "name" ? !showsHeading(id) : !hasBeatMarker(id)) return [];
    if (cell === "narration") return spans.get(id).map(({ text, start, end, delta }) => ({ text, start, end, items: delta }));
    const text = (cell === "name" ? roots.headings : roots.visuals).get(id);
    if (!text) return [];
    const items = cell === "name" ? [{ insert: text.toString() }] : visualItems(id);
    return [{ text, start: 0, end: text.length, items }];
  };
  function projectedCaret(beat: string, offset: number, visual: boolean) {
    if (!hasBeatMarker(beat) || offset < 0 || !Number.isSafeInteger(offset)) return null;
    const length = visual ? nativeCellView(visualItems(beat)).length : size(spans.get(beat));
    return offset <= length ? { beat, offset } : null;
  }
  let prior = new Set<string>();
  const reader: StrandEditingScript["reader"] = {
    isClosed, row, rows, outline, hasBeatMarker, showsHeading, visualItems, noticeBeat, historyBeat: noticeBeat,
    document(joined) {
      joined?.(new Map());
      return document();
    },
    tagGroup(id) {
      document();
      return registryCache?.groups.get(id);
    },
    shotAlternatives() {
      document();
      return registryCache?.shotAlternatives;
    },
    brollClaims, pictureReferences, storedOutline: () => sync().storedEntries,
    beatBoundary: hasBeatMarker,
    rowMembers: id => hasBeatMarker(id) ? [{ id, glue: "", visualGlue: "" }] : [],
    visualCells: id => strandCells(id, "visual"),
    projectedSeams: () => [],
    joinedNarrationNeighbor: () => null,
    projectedCaret,
    narrationCaret: (id, offset) => projectedCaret(id, offset, false),
    visualCaret: (id, offset) => projectedCaret(id, offset, true),
    visualPoint: (id, offset) => projectedCaret(id, offset, true) && { row: id, offset },
    visualOwner(type, index, assoc) {
      const beat = type instanceof Y.Text && s.visualId(type);
      return beat && hasBeatMarker(beat) ? { beat, inside: assoc < 0 ? index > 0 : index < type.length } : null;
    },
    narrationOwner(type, index, assoc) {
      const point = type instanceof Y.Text && spans.position(type, index);
      return point && hasBeatMarker(point.id) ? { beat: point.id,
        inside: assoc < 0 ? point.offset > 0 : point.offset < size(spans.get(point.id)) } : null;
    },
    narrationOffset(id, point) {
      const at = point.type instanceof Y.Text && spans.position(point.type, point.index);
      return at && at.id === id && hasBeatMarker(id) ? at.offset : null;
    },
    narrationPieces(id, from, to) {
      let offset = 0;
      return spans.get(id).flatMap(({ text, start, end, delta }) => {
        const base = offset;
        offset += end - start;
        const left = Math.max(from, base), right = Math.min(to, offset);
        return left >= right ? [] : [{ member: id, text, start, items: delta, from: start + left - base,
          until: start + right - base, projectedFrom: left, projectedTo: right }];
      });
    },
    narrationPaint(id, retain) {
      const cells = spans.get(id), length = size(cells);
      const point = (offset: number, assoc: 0 | -1) => {
        if (!cells.length || !Number.isSafeInteger(offset) || offset < 0 || offset > length) return null;
        const { text, at } = locate(cells, offset);
        return Y.createRelativePositionFromTypeIndex(text, at, offset === length ? -1 : assoc);
      };
      if (!retain) return point;
      const saved = Array.from({ length: length + 1 }, (_, i) => [point(i, 0), point(i, -1)]);
      return (offset, assoc) => saved[offset]?.[-assoc] ?? null;
    },
    commentAnchor: id => commentAnchors().get(id) ?? null,
    rankedOrder: () => outline().map(({ id, kind }, i) => ({ id, kind: kind === "row" ? "beat" : "heading",
      rank: String(i), head: kind === "row" ? id : null, bound: null })),
    refreshNotice() {
      sync();
      if (noticeLayout) {
        const current = new Set([...roots.visuals.keys()].filter(hasBeatMarker));
        for (const id of prior) noticeChanged.add(id);
        for (const id of current) noticeChanged.add(id);
        prior = current;
      }
      const result = { beats: [...noticeChanged], layout: noticeLayout };
      noticeLayout = false;
      noticeChanged.clear();
      return result;
    }
  };
  let originals: readonly string[] | undefined;
  function originalPictures(bytes: Uint8Array) {
    return originals ??= withNativeSource(bytes, (_, roots) => readNativeOnce(roots, reader => reader.pictureReferences().tracked));
  }
  return { reader, strandCells };
}
