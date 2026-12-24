import { normalizeTagName, registryKey, tagPlaceWords } from "../../core/document/tags.ts";
import { mergeTextField } from "../../core/merge/text-field.ts";
import { byId, rowFieldKey, rowUnchanged } from "../../core/merge/rows.ts";
import { GALLERY_FIELDS, ROW_FIELDS } from "../../core/document/fields.ts";
import { normalizeDocId } from "../../../shared/doc-id-policy.ts";
import { rowStatus, tagCategory, tagStatus } from "../../core/production/looks.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import { archivedBeats, expandArchived } from "../../core/document/archive.ts";
import { rowImage, rowImageKey } from "../../core/document/media.ts";
import { idMap } from "../../core/document/id-map.ts";
import { safeImageSrc } from "../../core/document/text-policy.ts";
import { deriveDocumentNumbering } from "../../core/document/numbering.ts";
import { wordsLeftNotice } from "../../application/editing/open-boxes.ts";
import { cloneState } from "../../core/document/clone.ts";
import { separateMergeSides } from "../../core/repeated-ids.ts";
import { mergeGalleryThumbnailRemovals } from "../../core/document/gallery.ts";
import { hasSetLength, normalizeWordsPerMinute, targetLengthOf } from "../../core/document/timing.ts";
import { normalizeScenes } from "../../core/document/scenes.ts";
import type { DocumentScene } from "../../core/document/scenes.ts";
import { canonicalSourceJson } from "../../core/document/load-ids.ts";
import { normalizePackaging } from "../../core/document/packaging.ts";
import type { PackagingThumbnail, PackagingTitle } from "../../core/document/packaging.ts";
import { conflictRecordOf } from "../../core/document/record-conflict.ts";
import { formatDuration } from "../../core/production/timing.ts";
import { mergeTargetLength } from "../../core/merge/scalars.ts";
import type { GallerySide } from "../../core/document/gallery.ts";
import type { FileConflict } from "../../application/save/file-conflict.ts";
import type { MergeReviewControl, MergeReviewPorts } from "./ports.ts";
import type { Home } from "../../application/location/document-location.ts";
import type { DocumentComment, DocumentShape, DocumentRow, DocumentShot, DocumentTag, ValidatedDocument } from "../../core/document/validated.ts";
import type { Frozen } from "../../core/document/freeze.ts";

type MergeReviewDocument = Frozen<Pick<DocumentShape, "docId" | "title" | "rows" | "productionTags" | "brollShots" | "people" | "comments" | "targetSeconds">> & { readonly sections?: unknown; readonly packaging?: unknown; readonly wordsPerMinute?: unknown };
type MergeCandidate = { theirs: ValidatedDocument; base: ReturnType<typeof fileMergeBase>; home: Home | null; fileName: string; lastModified: number | null; file: NonNullable<FileConflict["current"]>; rowsDiffer: boolean };
import {
  mergeDiffPairHtml,
  mergeFieldOutcome,
  mergeGalleryMoves,
  mergeGalleryPairHtml,
  mergeGallerySummary,
  mergeItemSummary,
  mergeListEntries,
  mergeRowFate
} from "../../core/merge/review.ts";
import type { ReviewFold, RowUnchanged } from "../../core/merge/review.ts";
import { foldKeepsTag } from "../../core/merge/lists.ts";

type MergeReviewDecision = { outcome: ReturnType<typeof mergeTextField>["outcome"] | ReturnType<typeof mergeFieldOutcome>; marks?: ReturnType<typeof mergeTextField>["marks"] };
type MergeReviewEntry = Omit<ReturnType<typeof mergeListEntries>[number], "outcome"> & { outcome: ReturnType<typeof mergeListEntries>[number]["outcome"] | ReturnType<typeof mergeFieldOutcome>; text?: ReturnType<typeof mergeDiffPairHtml>["mine"] | undefined };
type MergeReviewGroup = Pick<MergeReviewEntry, "label"> & { entries: MergeReviewEntry[]; note?: ReturnType<typeof mergeRowFate>; unlisted?: number };
type LooseRecord = Readonly<Record<string, unknown>>;
type MergedSide = "mine" | "theirs" | "merged";

let ports: MergeReviewPorts | null = null;
let mergeCandidate: MergeCandidate | null = null;
let mergeProbeToken = 0;

function mergeAllowed() { return (ports as MergeReviewPorts).entryCapability.merge().allowed; }

function mergePermitted(): boolean {
  const current = ports as MergeReviewPorts;
  const can = current.entryCapability.merge();
  if (can.allowed) return true;
  current.notices.show(can.reason, "warn");
  return false;
}

function boxesWritten(): boolean {
  const current = ports as MergeReviewPorts;
  if (current.writeOpenBoxes()) return true;
  current.notices.show(wordsLeftNotice(current.openBoxNames()), "warn");
  return false;
}

function currentDocument() { return (ports as MergeReviewPorts).document.current(); }
function mergeBase() { return (ports as MergeReviewPorts).session.mergeBase(); }
function fileHome() { return (ports as MergeReviewPorts).place.fileHome(); }
function amendHome(record: Parameters<MergeReviewPorts["homes"]["amendHome"]>[0], fields: Parameters<MergeReviewPorts["homes"]["amendHome"]>[1]) { return (ports as MergeReviewPorts).homes.amendHome(record, fields); }
function migrateRows(raw: Parameters<MergeReviewPorts["entry"]["migrate"]>[0]) { return (ports as MergeReviewPorts).entry.migrate(raw); }
function blobImgHtml(ref: Parameters<MergeReviewPorts["pictures"]["imgHtml"]>[0], cls: Parameters<MergeReviewPorts["pictures"]["imgHtml"]>[1]) { return (ports as MergeReviewPorts).pictures.imgHtml(ref, cls); }
function textMergeContext(base: Parameters<MergeReviewPorts["textMergeContext"]>[0], mine: Parameters<MergeReviewPorts["textMergeContext"]>[1], theirs: Parameters<MergeReviewPorts["textMergeContext"]>[2]) { return (ports as MergeReviewPorts).textMergeContext(base, mine, theirs); }
function parseProjectFileState(file: unknown, opts: Parameters<MergeReviewPorts["files"]["parse"]>[1]) { return (ports as MergeReviewPorts).files.parse(file, opts); }
function fileConflicts() { return (ports as MergeReviewPorts).conflicts; }
function applyStashedWork(disk: Parameters<MergeReviewPorts["recovery"]["applyStashedWork"]>[0], work: Parameters<MergeReviewPorts["recovery"]["applyStashedWork"]>[1], options: Parameters<MergeReviewPorts["recovery"]["applyStashedWork"]>[2]) { return (ports as MergeReviewPorts).recovery.applyStashedWork(disk, work, options); }
function htmlToPlainText(html: Parameters<MergeReviewPorts["text"]["htmlToPlainText"]>[0]) { return (ports as MergeReviewPorts).text.htmlToPlainText(html); }

function fileMergeBase(home: Home | null | undefined) {
  if (home && home.diskBase) return home.diskBase;
  if (home && home === fileHome() && mergeBase() && currentDocument() &&
      normalizeDocId((mergeBase() as MergeReviewDocument).docId) === normalizeDocId((currentDocument() as Pick<MergeReviewDocument, "docId">).docId)) return mergeBase();
  return null;
}

function resetMergeOffer() {
  mergeCandidate = null;
  mergeProbeToken++;
  const btn = document.getElementById("file-conflict-merge");
  if (btn) btn.hidden = true;
}

function offerFileMerge(currentFile: Parameters<MergeReviewControl["offer"]>[0], home: Parameters<MergeReviewControl["offer"]>[1]) {
  return readMergeFile(currentFile, home, true);
}

async function readMergeFile(currentFile: Parameters<MergeReviewControl["offer"]>[0], home: Parameters<MergeReviewControl["offer"]>[1], noAsk: boolean) {
  resetMergeOffer();
  const token = mergeProbeToken;
  if (!currentFile || !mergeAllowed() || !currentDocument()) return;
  let parsed;
  try {
    parsed = await parseProjectFileState(currentFile, { noAsk });
  } catch (e) {
    parsed = null;
  }
  if (token !== mergeProbeToken) return;
  if (!mergeAllowed()) return;
  if (!parsed || parsed.error || !parsed.state) return;

  const theirs = parsed.state;
  const base = fileMergeBase(home);
  const refId = normalizeDocId((base && (base as Pick<MergeReviewDocument, "docId">).docId) || (currentDocument() as Pick<MergeReviewDocument, "docId">).docId);
  if (parsed.docIdEmbedded && refId && normalizeDocId(theirs.docId) !== refId) return;
  if (refId) theirs.docId = refId;

  mergeCandidate = {
    theirs: theirs,
    base: base,
    home: home || null,
    fileName: currentFile.name || "",
    lastModified: currentFile.lastModified || null,
    file: currentFile,
    rowsDiffer: !!parsed.rowsDiffer
  };
  const btn = document.getElementById("file-conflict-merge");
  if (btn) btn.hidden = false;
}

const MERGE_OUTCOME_TEXT = {
  theirs: "The file's version is taken",
  mine: "Your version is kept",
  conflict: "Changed on both sides — the file's version goes live, yours is kept as a comment",
  conflictMarks: "Linked or tagged differently on both sides — the file's link or tag goes live with the rest combined, yours is kept as a comment",
  merged: "Changed on both sides — both sets of changes are combined",
  status: "Whichever got further wins",
  both: "Both sides are kept",
  mergedCards: "Changed on both sides — the file's version goes live where both changed the same thing, with yours kept as a comment, and the rest is combined"
};

const ARCHIVED_NOTE = "Archived — the beat stays in the archive with the merged text.";

const MERGE_MOVE_TEXT = {
  theirs: "Same video in a different folder — the file's location is kept",
  mine: "Same video in a different folder — your location is kept",
  bundled: "Same video in a different folder — the copy beside the script is kept",
  mixed: "Same videos in different folders — the file's location is kept for some, yours for others"
};

function mergeFieldText(row: DocumentRow | null, field: string) {
  if (!row) return "";
  return htmlToPlainText(row[field] || "");
}

function setLengthOf(row: DocumentRow | null) {
  const holder = row ? { lengthSeconds: row.lengthSeconds } : null;
  return hasSetLength(holder) ? holder.lengthSeconds : null;
}

function lengthText(seconds: number | null) {
  return seconds === null ? "" : formatDuration(seconds);
}

function mergeStatusLabel(id: unknown) {
  const s = rowStatus(id);
  return s ? s.label : "To do";
}

const NOT_REVIEWED: ReadonlySet<string> = new Set(["docId", "rev", "lastEditedBy", "lastEditedAt", "schema"]);
const BEAT_FIELDS_REVIEWED_ELSEWHERE: ReadonlySet<string> = new Set(["id", "updatedAt", "updatedBy", ...ROW_FIELDS]);
const SCENE_WORDS = 8;

function withoutBlanks(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutBlanks);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => [k, withoutBlanks(v)]));
}

function sameValue(a: unknown, b: unknown): boolean {
  return canonicalSourceJson(withoutBlanks(a ?? null)) === canonicalSourceJson(withoutBlanks(b ?? null));
}

function mergedSide(merged: unknown, mine: unknown, theirs: unknown): MergedSide {
  return sameValue(merged, theirs) ? "theirs" : sameValue(merged, mine) ? "mine" : "merged";
}

function paragraphText(row: DocumentRow | null) {
  if (!row) return "";
  return row.paragraphStart === true ? "Starts a paragraph" : "Runs on from the beat before";
}

function scenesOf(doc: { readonly sections?: unknown }): DocumentScene[] {
  return normalizeScenes(doc.sections) ?? [];
}

function sceneStart(doc: MergeReviewDocument, scene: DocumentScene) {
  const first = doc.rows.find(function (r) { return r.id === scene.firstSceneId; });
  const words = htmlToPlainText((first && (first.audioText || first.visualText)) || "").split(/\s+/).filter(Boolean);
  return words.length
    ? "starts at “" + words.slice(0, SCENE_WORDS).join(" ") + (words.length > SCENE_WORDS ? "…" : "") + "”"
    : "starts at an empty beat";
}

function sceneSummary(doc: MergeReviewDocument, scene: DocumentScene) {
  return mergeItemSummary([scene.name, sceneStart(doc, scene)]);
}

// why: the start text is cut short, so comparing its words would strike words that stay
function sceneSideHtml(doc: MergeReviewDocument, scene: DocumentScene | undefined, nameHtml: string) {
  if (!scene) return '<em class="diff-empty">(empty)</em>';
  return mergeItemSummary([scene.name && nameHtml, escapeHtml(sceneStart(doc, scene))]);
}

function sceneEntries(mine: MergeReviewDocument, theirs: MergeReviewDocument, merged: MergeReviewDocument) {
  const ms = new Map(scenesOf(mine).map(function (s) { return [s.id, s] as const; }));
  const ts = new Map(scenesOf(theirs).map(function (s) { return [s.id, s] as const; }));
  const gs = new Map(scenesOf(merged).map(function (s) { return [s.id, s] as const; }));
  const old = new Set([...theirs.comments, ...mine.comments].map(function (c) { return c.id; }));
  const lost = new Set(merged.comments.filter(function (c) { return !old.has(c.id) && conflictRecordOf(c)?.list === "sections"; }).map(function (c) { return c["titleValue"]; }));
  const entries: MergeReviewEntry[] = [];
  new Set([...ts.keys(), ...ms.keys()]).forEach(function (id) {
    const m = ms.get(id), t = ts.get(id), g = gs.get(id);
    if (m && t && m.name === t.name && m.firstSceneId === t.firstSceneId) return;
    const placed = function (s: DocumentScene | undefined) { return s ? { name: s.name, first: s.firstSceneId } : null; };
    const outcome: MergedSide | "conflict" = m && lost.has(m.name) && g?.name !== m.name ? "conflict" : m && t
      ? mergedSide(placed(g), placed(m), placed(t))
      : m ? (g ? "mine" : "theirs") : (g ? "theirs" : "mine");
    const pair = mergeDiffPairHtml(m?.name ?? "", t?.name ?? "", g?.name ?? "");
    entries.push({
      label: "Scene: " + (g || t || m as DocumentScene).name,
      outcome,
      text: outcome === "merged" && g ? MERGE_OUTCOME_TEXT.merged + ": " + sceneSummary(merged, g) : undefined,
      mineHtml: sceneSideHtml(mine, m, pair.mine),
      theirsHtml: sceneSideHtml(theirs, t, pair.theirs)
    });
  });
  return entries;
}

type PackagingList = "titles" | "thumbnails";
type ReviewedList = "productionTags" | "people" | "brollShots" | "comments" | PackagingList;
const PACKAGING_LISTS: readonly PackagingList[] = ["titles", "thumbnails"];

function reviewedItems(doc: MergeReviewDocument, key: ReviewedList): readonly unknown[] {
  return key === "titles" || key === "thumbnails" ? normalizePackaging(doc.packaging)?.[key] ?? [] : doc[key];
}

function newCardRecords(mine: MergeReviewDocument, theirs: MergeReviewDocument, merged: MergeReviewDocument, key: ReviewedList): ReadonlySet<string> {
  const old = new Set([...theirs.comments, ...mine.comments].map(function (c) { return c.id; }));
  return new Set(merged.comments.flatMap(function (c) {
    const record = old.has(c.id) ? null : conflictRecordOf(c);
    return record?.list === key ? [record.id] : [];
  }));
}

interface ListReview {
  readonly key: ReviewedList;
  readonly group: string;
  readonly entries: (mine: MergeReviewDocument, theirs: MergeReviewDocument, merged: MergeReviewDocument) => MergeReviewEntry[];
  readonly shown: (mine: MergeReviewDocument, theirs: MergeReviewDocument) => ReadonlySet<string>;
  readonly keyOf: (item: unknown) => string;
}

function listReview<T>(key: ReviewedList, group: string, label: string,
  keyOf: (it: T) => string, nameOf: (it: T) => string, summaryOf: (it: T) => string,
  foldOf?: (mine: MergeReviewDocument, theirs: MergeReviewDocument, merged: MergeReviewDocument) => ReviewFold<T>): ListReview {
  const items = function (doc: MergeReviewDocument) { return reviewedItems(doc, key) as readonly (T | null | undefined)[]; };
  const indexed = function (doc: MergeReviewDocument) {
    const out = new Map<string, T>();
    items(doc).forEach(function (it) { if (it) out.set(keyOf(it), it); });
    return out;
  };
  const summaries = function (doc: MergeReviewDocument) {
    const out = new Map<string, string>();
    items(doc).forEach(function (it) { if (it) out.set(keyOf(it), summaryOf(it)); });
    return out;
  };
  return {
    key, group,
    entries: function (mine, theirs, merged) {
      const folded = foldOf?.(mine, theirs, merged);
      if (folded) return mergeListEntries(label, items(mine), items(theirs), items(merged), keyOf, nameOf, summaryOf, folded);
      const m = indexed(mine), t = indexed(theirs), g = indexed(merged), cards = newCardRecords(mine, theirs, merged, key);
      return [...new Set([...t.keys(), ...m.keys()])].flatMap(function (k): MergeReviewEntry[] {
        const entries: MergeReviewEntry[] = mergeListEntries(label, [m.get(k)], [t.get(k)], [g.get(k)], keyOf, nameOf, summaryOf);
        if (!cards.has(k)) return entries;
        return entries.map(function (e) {
          return e.outcome === "theirs" ? { ...e, outcome: "conflict" } : { ...e, text: MERGE_OUTCOME_TEXT.mergedCards };
        });
      });
    },
    shown: function (mine, theirs) {
      const m = summaries(mine), t = summaries(theirs);
      return new Set([...m.keys(), ...t.keys()].filter(function (k) { return (m.get(k) ?? "") !== (t.get(k) ?? ""); }));
    },
    keyOf: function (it) { return keyOf(it as T); }
  };
}

const REVIEWED_LISTS: readonly ListReview[] = [
  listReview<DocumentTag>("productionTags", "Production breakdown", "Breakdown",
    function (t) { return t.id || registryKey(t.cat, t.name); },
    function (t) { const c = tagCategory(t.cat); return (c ? c.label + " " : "") + tagPlaceWords(t.name); },
    function (t) {
      const st = tagStatus(t.status);
      // why: a merged tag keeps the losing side's edit as an unmerged edit, so its summary must differ from the file's
      return mergeItemSummary([tagPlaceWords(t.name), st ? st.label : "Needed", t.owner, t.notes, t.path,
        ...(t.unmergedEdits ?? []).map(function (edit) { return edit.value; })]);
    },
    function (mine, theirs, merged) {
      return {
        keyOf: function (t) { return registryKey(t.cat, t.name); },
        keeps: function (folded, into) { return foldKeepsTag(folded, into, [...theirs.people, ...mine.people], merged.people); }
      };
    }),
  listReview<DocumentShape["people"][number]>("people", "Crew", "Crew",
    function (p) { return normalizeTagName(p.name); },
    function (p) { return p.name; },
    function (p) { return p.name; }),
  listReview<DocumentShot>("brollShots", "B-roll", "B-roll",
    function (s) { return s.id; },
    function (s) { return s.name || "Filmed"; },
    function (s) {
      return mergeItemSummary([s.name, s.desc, s.location, s.owner, s.audioRef, s.notes,
        s.status === "shot" ? "Filmed" : "To film", s.reshoot ? "Flagged" : "",
        (Array.isArray(s.props) ? s.props : []).map(function (p: NonNullable<DocumentShot["props"]>[number]) { return p && p.name; }).filter(Boolean).join(", ")]);
    }),
  listReview<DocumentComment>("comments", "Comments", "Comment",
    function (c) { return c.id; },
    function (c) { return typeof c.author === "string" && c.author ? c.author : htmlToPlainText(c.body || ""); },
    function (c) {
      return mergeItemSummary([htmlToPlainText(c.body || ""), c.resolved ? "Resolved" : "", c.assignee,
        (c.replies || []).map(function (r) { return htmlToPlainText(r.body || ""); }).filter(Boolean).join(", ")]);
    }),
  listReview<PackagingTitle>("titles", "Packaging titles", "Title",
    function (t) { return t.id; }, function (t) { return t.text; }, function (t) { return t.text; }),
  listReview<PackagingThumbnail>("thumbnails", "Packaging thumbnails", "Thumbnail",
    function (t) { return t.id; },
    function (t) { return t.name || "Unnamed"; },
    function (t) { return mergeItemSummary([t.name || "Unnamed", t.note, t.favourite ? "Favourite" : ""]); })
];

interface ShownChanges {
  readonly fields: ReadonlySet<string>;
  readonly beats: ReadonlySet<string>;
  readonly items: ReadonlyMap<ReviewedList, ReadonlySet<string>>;
}

function beatResidue(row: LooseRecord | undefined) {
  return row ? Object.fromEntries(Object.entries(row).filter(function ([k]) { return !BEAT_FIELDS_REVIEWED_ELSEWHERE.has(k); })) : null;
}

function unlistedBeats(mineRows: readonly LooseRecord[], otherRows: readonly LooseRecord[], shown: ShownChanges, out: Set<string>) {
  const m = new Map(mineRows.map(function (r) { return [r.id as string, r] as const; }));
  const g = new Map(otherRows.map(function (r) { return [r.id as string, r] as const; }));
  new Set([...m.keys(), ...g.keys()]).forEach(function (id) {
    if (!shown.beats.has(id) && !sameValue(beatResidue(m.get(id)), beatResidue(g.get(id)))) out.add("beat\n" + id);
  });
  const common = function (rows: readonly LooseRecord[]) {
    return rows.filter(function (r) { return m.has(r.id as string) && g.has(r.id as string); }).map(function (r) { return r.id; }).join("\n");
  };
  if (common(mineRows) !== common(otherRows)) out.add("order");
}

function isConflictCard(item: unknown) {
  return !!item && typeof item === "object" && (item as LooseRecord).kind === "conflict";
}

function unlistedItems(list: ListReview, mineList: unknown, otherList: unknown, shown: ReadonlySet<string>, out: Set<string>) {
  const index = function (v: unknown) {
    return new Map((Array.isArray(v) ? v as unknown[] : []).filter(Boolean).map(function (it) { return [list.keyOf(it), it] as const; }));
  };
  const m = index(mineList), g = index(otherList);
  new Set([...m.keys(), ...g.keys()]).forEach(function (key) {
    const a = m.get(key), b = g.get(key);
    if (shown.has(key) || (!a && isConflictCard(b))) return;
    if (!sameValue(a, b)) out.add(list.key + "\n" + key);
  });
}

function unlistedPackaging(mine: MergeReviewDocument, other: MergeReviewDocument, shown: ShownChanges, out: Set<string>) {
  const ids = function (doc: MergeReviewDocument, key: PackagingList) { return (reviewedItems(doc, key) as { id: string }[]).map(function (it) { return it.id; }); };
  let moved = false;
  PACKAGING_LISTS.forEach(function (key) {
    const list = REVIEWED_LISTS.find(function (l) { return l.key === key; }) as ListReview;
    unlistedItems(list, reviewedItems(mine, key), reviewedItems(other, key), shown.items.get(key) ?? new Set(), out);
    const m = ids(mine, key), g = ids(other, key);
    if (m.filter(function (id) { return g.includes(id); }).join() !== g.filter(function (id) { return m.includes(id); }).join()) moved = true;
  });
  const pairs = function (doc: MergeReviewDocument) { return normalizePackaging(doc.packaging)?.pairs ?? []; };
  if (moved || !sameValue(pairs(mine), pairs(other))) out.add("field\npackaging");
}

function unlistedChanges(mine: MergeReviewDocument, other: MergeReviewDocument, shown: ShownChanges): ReadonlySet<string> {
  const m = mine as unknown as LooseRecord, g = other as unknown as LooseRecord;
  const out = new Set<string>();
  new Set([...Object.keys(m), ...Object.keys(g)]).forEach(function (key) {
    if (NOT_REVIEWED.has(key) || sameValue(m[key], g[key])) return;
    const list = REVIEWED_LISTS.find(function (l) { return l.key === key; });
    if (key === "rows") unlistedBeats(mine.rows as readonly LooseRecord[], other.rows as readonly LooseRecord[], shown, out);
    else if (key === "packaging") unlistedPackaging(mine, other, shown, out);
    else if (list) unlistedItems(list, m[key], g[key], shown.items.get(list.key) ?? new Set(), out);
    else if (!shown.fields.has(key)) out.add("field\n" + key);
  });
  return out;
}

function otherChangesNote(applied: number, kept: number) {
  const notes: string[] = [];
  if (applied) {
    notes.push(applied === 1 ? "One more change that this list has no row for — the merge applies it."
      : applied + " more changes that this list has no row for — the merge applies them.");
  }
  if (kept) {
    notes.push(kept === 1 ? "One more difference that this list has no row for — your version is kept."
      : kept + " more differences that this list has no row for — your versions are kept.");
  }
  return notes.join(" ");
}

function mergeDiffModel(base: MergeReviewDocument | null | undefined, mine: MergeReviewDocument | null, theirs: MergeReviewDocument, merged: MergeReviewDocument) {
  const groups: MergeReviewGroup[] = [];
  const b = base || null;
  const shownFields = new Set<string>(), shownBeats = new Set<string>();

  const mineTitle = (mine as MergeReviewDocument).title || "", theirTitle = theirs.title || "";
  if (mineTitle !== theirTitle) {
    shownFields.add("title");
    const titleOutcome = mergeFieldOutcome(b ? ((b as MergeReviewDocument).title || "") : null, mineTitle, theirTitle);
    const titlePair = mergeDiffPairHtml(mineTitle, theirTitle, merged.title || "", titleOutcome === "conflict");
    groups.push({ label: "Title", entries: [{
      label: "Script title",
      outcome: titleOutcome,
      mineHtml: titlePair.mine,
      theirsHtml: titlePair.theirs
    }] });
  }

  const mineTarget = targetLengthOf(mine), theirTarget = targetLengthOf(theirs);
  if (mineTarget !== theirTarget) {
    shownFields.add("targetSeconds");
    const targetPair = mergeDiffPairHtml(lengthText(mineTarget), lengthText(theirTarget), lengthText(targetLengthOf(merged)));
    groups.push({ label: "Target length", entries: [{
      label: "Target length",
      outcome: mergeTargetLength(b, mine as MergeReviewDocument, theirs) === mineTarget ? "mine" : "theirs",
      mineHtml: targetPair.mine,
      theirsHtml: targetPair.theirs
    }] });
  }

  const mineWpm = normalizeWordsPerMinute((mine as MergeReviewDocument).wordsPerMinute), theirWpm = normalizeWordsPerMinute(theirs.wordsPerMinute);
  if (mineWpm !== theirWpm) {
    shownFields.add("wordsPerMinute");
    const wpmPair = mergeDiffPairHtml(mineWpm + " words a minute", theirWpm + " words a minute",
      normalizeWordsPerMinute(merged.wordsPerMinute) + " words a minute");
    groups.push({ label: "Reading speed", entries: [{
      label: "Reading speed",
      outcome: mergedSide(normalizeWordsPerMinute(merged.wordsPerMinute), mineWpm, theirWpm),
      mineHtml: wpmPair.mine,
      theirsHtml: wpmPair.theirs
    }] });
  }

  const baseRows = byId(b && (b as MergeReviewDocument).rows), mineRows = byId((mine as MergeReviewDocument).rows), theirRows = byId(theirs.rows);
  const archived = archivedBeats(merged as unknown as LooseRecord);
  const mergedRows = byId([...merged.rows, ...archived]);
  const archivedIds = new Set(archived.map(function (r) { return r.id; }));
  const oldCards = new Set([...theirs.comments, ...(mine as MergeReviewDocument).comments].map(function (c) { return c.id; }));
  const coverCards = new Set(merged.comments.filter(function (c) {
    return c.kind === "conflict" && c.field === "visualImage" && c["titleValue"] === undefined && !oldCards.has(c.id);
  }).map(function (c) { return c.rowId; }));
  const textCtx = textMergeContext(b, mine, theirs);
  const expanded = function (d: unknown) { return d ? expandArchived(d as Parameters<typeof expandArchived>[0]) : {}; };
  const original = expanded(b), left = expanded(mine), right = expanded(theirs);
  const unchanged: RowUnchanged = (bb, row, side) => rowUnchanged(bb, row, side, textCtx,
    { original, kept: side === "mine" ? left : right, other: side === "mine" ? right : left });
  const order: string[] = [], seen = idMap<boolean>();
  theirs.rows.forEach(function (r) { order.push(r.id); seen[r.id] = true; });
  (mine as MergeReviewDocument).rows.forEach(function (r) { if (!seen[r.id]) { order.push(r.id); seen[r.id] = true; } });

  const mineNumbers = deriveDocumentNumbering(mine ?? { rows: [] });
  const theirNumbers = deriveDocumentNumbering(theirs);
  order.forEach(function (id) {
    const m = mineRows[id] || null, t = theirRows[id] || null, bb = baseRows[id] || null;
    const rowOutcome = m && t ? null : bb && unchanged(bb, (m || t) as DocumentRow, m ? "mine" : "theirs")
      ? (m ? "theirs" : "mine") : (m ? "mine" : "theirs");
    const entries: MergeReviewEntry[] = [];
    ROW_FIELDS.forEach(function (f) {
      if (GALLERY_FIELDS[f]) {
        if (rowFieldKey(m, f) === rowFieldKey(t, f)) return;
        const moves = m && t ? mergeGalleryMoves(f, bb, m, t, mergedRows[id]) : null;
        const gm = mergeGallerySummary(m, f, moves?.keys), gt = mergeGallerySummary(t, f, moves?.keys);
        const gPair = mergeGalleryPairHtml(gm, gt, mergeGallerySummary(mergedRows[id], f, moves?.keys));
        const moved = moves && moves.only && moves.kept ? moves : null;
        const combined = f === "moreImages" && m && t && mergeGalleryThumbnailRemovals(bb as GallerySide | null, m as GallerySide, t as GallerySide);
        entries.push({
          label: f === "imageLinks" ? "Video links" : "More pictures",
          outcome: rowOutcome ?? (combined ? "merged" : moved && moved.kept !== "mixed" ? moved.kept : "both"),
          text: moved ? MERGE_MOVE_TEXT[moved.bundled ? "bundled" : moved.kept as keyof typeof MERGE_MOVE_TEXT] : undefined,
          mineHtml: gPair.mine,
          theirsHtml: gPair.theirs
        });
        return;
      }
      if (f === "imageRef") {
        const mi = rowImageKey(m), ti = rowImageKey(t);
        if (mi === ti) return;
        entries.push({
          label: "Visual image",
          outcome: rowOutcome ?? (coverCards.has(id) ? "conflict" : mergedSide(rowImageKey(mergedRows[id] || null), mi, ti)),
          mineHtml: mergeDiffImageHtml(m),
          theirsHtml: mergeDiffImageHtml(t)
        });
        return;
      }
      const decided: MergeReviewDecision = m && t
        ? mergeTextField(bb ? (bb[f] || "") : undefined, m[f], t[f], textCtx)
        : { outcome: rowOutcome };
      const outcome = decided.outcome;
      if (outcome === "same" || outcome === null) return;
      const mv = mergeFieldText(m, f), tv = mergeFieldText(t, f);
      if (mv === tv && outcome !== "conflict" && !(rowOutcome && f === "audioText")) return;
      const pair = mergeDiffPairHtml(mv, tv, mergeFieldText(mergedRows[id] || null, f), outcome === "conflict");
      entries.push({
        label: f === "audioText" ? "Audio" : "Visual",
        outcome: outcome,
        text: decided.marks ? MERGE_OUTCOME_TEXT.conflictMarks : undefined,
        mineHtml: pair.mine,
        theirsHtml: pair.theirs
      });
    });
    const ml = setLengthOf(m), tl = setLengthOf(t);
    if (ml !== tl) {
      const useMine = bb ? tl === setLengthOf(bb) : tl === null;
      const lengthPair = mergeDiffPairHtml(lengthText(ml), lengthText(tl), lengthText(setLengthOf(mergedRows[id] || null)));
      entries.push({ label: "Beat length", outcome: rowOutcome ?? (useMine ? "mine" : "theirs"), mineHtml: lengthPair.mine, theirsHtml: lengthPair.theirs });
    }
    if (m && t && m.status !== t.status) {
      const statusPair = mergeDiffPairHtml(mergeStatusLabel(m.status), mergeStatusLabel(t.status), mergeStatusLabel(mergedRows[id]?.status));
      entries.push({ label: "Status", outcome: "status", mineHtml: statusPair.mine, theirsHtml: statusPair.theirs });
    }
    const mp = m?.paragraphStart === true, tp = t?.paragraphStart === true;
    if (mp !== tp) {
      shownFields.add("paragraphsDecided");
      const paragraphPair = mergeDiffPairHtml(paragraphText(m), paragraphText(t), paragraphText(mergedRows[id] || null));
      entries.push({ label: "Paragraph", outcome: rowOutcome ?? mergedSide(mergedRows[id]?.paragraphStart === true, mp, tp),
        mineHtml: paragraphPair.mine, theirsHtml: paragraphPair.theirs });
    }
    if (!entries.length) return;
    shownBeats.add(id);
    const here = mineNumbers.beats[id]?.full, disk = theirNumbers.beats[id]?.full;
    const label = here && disk && here !== disk
      ? "Beat " + here + " (Open here) / " + disk + " (On disk)" : "Beat " + (here ?? disk ?? "");
    const note = archivedIds.has(id) && !(m && t) ? ARCHIVED_NOTE : mergeRowFate(bb, m, t, unchanged);
    groups.push({ label, note, entries: entries });
  });

  const scenes = sceneEntries(mine as MergeReviewDocument, theirs, merged);
  if (scenes.length) {
    shownFields.add("sections");
    groups.push({ label: "Scenes", entries: scenes });
  }

  const shownItems = new Map<ReviewedList, ReadonlySet<string>>();
  REVIEWED_LISTS.forEach(function (list) {
    const entries = list.entries(mine as MergeReviewDocument, theirs, merged);
    shownItems.set(list.key, list.shown(mine as MergeReviewDocument, theirs));
    if (entries.length) groups.push({ label: list.group, entries: entries });
  });

  const shown = { fields: shownFields, beats: shownBeats, items: shownItems };
  const applied = unlistedChanges(mine as MergeReviewDocument, merged, shown);
  const kept = [...unlistedChanges(mine as MergeReviewDocument, theirs, shown)].filter(function (change) { return !applied.has(change); }).length;
  if (applied.size || kept) {
    groups.push({ label: "Other changes", entries: [], unlisted: applied.size + kept, note: otherChangesNote(applied.size, kept) });
  }

  return groups;
}

function mergeDiffImageHtml(row: DocumentRow | null) {
  const img = rowImage(row);
  if (img && img.ref) return blobImgHtml(img.ref, "diff-img");
  const ok = img ? safeImageSrc(img.dataUrl) : null;
  return ok ? '<img class="diff-img" src="' + escapeHtml(ok) + '" alt="">'
            : '<em class="diff-empty">(no image)</em>';
}

function mergeEntryHtml(e: ReturnType<typeof mergeDiffModel>[number]["entries"][number]) {
  return '<div class="merge-entry" data-outcome="' + escapeHtml(e.outcome || "both") + '">' +
    '<div class="merge-entry-head">' + escapeHtml(e.label) +
      '<span class="merge-entry-outcome">' + escapeHtml(e.text || MERGE_OUTCOME_TEXT[e.outcome as keyof typeof MERGE_OUTCOME_TEXT] || "") + "</span></div>" +
    '<div class="merge-sides">' +
      '<div class="merge-side"><div class="merge-side-head">Open here</div>' +
        '<div class="merge-side-body">' + e.mineHtml + "</div></div>" +
      '<div class="merge-side"><div class="merge-side-head">On disk</div>' +
        '<div class="merge-side-body">' + e.theirsHtml + "</div></div>" +
    "</div></div>";
}

function mergeGroupHtml(g: ReturnType<typeof mergeDiffModel>[number]) {
  return '<div class="merge-group">' +
    '<div class="merge-group-head">' + escapeHtml(g.label) +
      (g.note ? '<span class="merge-group-note">' + escapeHtml(g.note) + "</span>" : "") + "</div>" +
    g.entries.map(mergeEntryHtml).join("") +
  "</div>";
}

async function readAgain(handle: NonNullable<Home["handle"]>) {
  try {
    return await (ports as MergeReviewPorts).files.read(handle);
  } catch (e) {
    return null;
  }
}

async function openMergeReview() {
  if (!mergePermitted()) return;
  const cand = mergeCandidate;
  if (!cand) return;
  const token = mergeProbeToken;
  const handle = cand.home && cand.home.handle;
  const now = handle ? await readAgain(handle) : null;
  if (token !== mergeProbeToken || !ports) return;
  const changed = !!now && (now.lastModified || null) !== cand.lastModified;
  if (changed || cand.rowsDiffer) {
    const again = readMergeFile(changed ? now : cand.file, cand.home ?? undefined, false);
    const probe = mergeProbeToken;
    await again;
    if (probe !== mergeProbeToken || !ports) return;
    if (!mergeCandidate) {
      if (mergePermitted()) {
        ports.notices.show((cand.fileName || "The file on disk") +
          (changed ? " changed on disk again and can no longer be merged into what you have open." : " could not be read, so it was not merged."), "warn");
      }
      return;
    }
  }
  showMergeReview();
}

function showMergeReview() {
  if (!mergePermitted()) return;
  if (!mergeCandidate) return;
  if (!boxesWritten()) return;
  const mine = currentDocument();
  if (!mine) return;
  const merged = (ports as MergeReviewPorts).merge.preview({ base: mergeCandidate.base, mine: mine, theirs: mergeCandidate.theirs }).merged;
  // why: the merge gives repeated ids their own, so the list has to compare the sides under the same ids.
  const sides = separateMergeSides(mergeCandidate.base as DocumentShape | null, mine as unknown as DocumentShape, mergeCandidate.theirs,
    (ports as MergeReviewPorts).entry.cell);
  const groups = mergeDiffModel(sides.base, sides.mine, sides.theirs, merged);
  const count = groups.reduce(function (n, g) { return n + g.entries.length + (g.unlisted ?? 0); }, 0);
  (document.getElementById("merge-review-detail") as HTMLElement).textContent = count
    ? (count === 1 ? "One field differs" : count + " fields differ") +
      " between " + (mergeCandidate.fileName || "the file on disk") + " and what you have open" +
      (mergeCandidate.base ? "" : ", and there is no earlier version of this file to compare both against, " +
        "so every one of them is treated as changed on both sides") +
      ". Nothing is written until you merge."
    : "Nothing differs between " + (mergeCandidate.fileName || "the file on disk") +
      " and what you have open.";
  (document.getElementById("merge-review-list") as HTMLElement).innerHTML = count
    ? groups.map(mergeGroupHtml).join("")
    : '<div class="comments-empty">The two versions say the same thing.</div>';
  (document.getElementById("file-conflict-modal") as HTMLElement).hidden = true;
  (document.getElementById("merge-review-modal") as HTMLElement).hidden = false;
}

function cancelMergeReview() {
  (document.getElementById("merge-review-modal") as HTMLElement).hidden = true;
  (document.getElementById("merge-review-list") as HTMLElement).innerHTML = "";
  if (mergeCandidate && (ports as MergeReviewPorts).capability.merge().allowed) (document.getElementById("file-conflict-modal") as HTMLElement).hidden = false;
}

function confirmFileMerge() {
  if (!mergePermitted()) { cancelMergeReview(); return; }
  const cand = mergeCandidate;
  if (!cand || !currentDocument() || !boxesWritten()) { cancelMergeReview(); return; }
  (document.getElementById("merge-review-modal") as HTMLElement).hidden = true;
  (document.getElementById("merge-review-list") as HTMLElement).innerHTML = "";
  fileConflicts().close();

  const diskCopy = cloneState(cand.theirs);
  const prevDocId = (currentDocument() as Pick<MergeReviewDocument, "docId">).docId;
  if (cand.home) {
    amendHome(cand.home, cand.lastModified
      ? { diskBase: diskCopy, lastModified: cand.lastModified }
      : { diskBase: diskCopy });
  }
  applyStashedWork(migrateRows(cloneState(cand.theirs)), {
    base: cand.base, mine: cloneState(currentDocument())
  }, {
    newBase: cloneState(diskCopy),
    historyFrom: prevDocId,
    chips: true,
    noAutoSave: true,
    toast: {
      text: "Merged " + (cand.fileName || "the file on disk") + " into what you have open. " +
        "Nothing has been saved yet — press Save when you have looked it over.",
      tone: "warn",
      sticky: true
    }
  });
  mergeCandidate = null;
}

export function startLocalMerge(given: MergeReviewPorts) {
  ports = given;
  let disposed = false;
  return {
    offer: offerFileMerge,
    reset: resetMergeOffer,
    open: openMergeReview,
    cancel: cancelMergeReview,
    confirm: confirmFileMerge,
    dispose: function () {
      if (disposed) return;
      disposed = true;
      resetMergeOffer();
      ports = null;
    }
  };
}
