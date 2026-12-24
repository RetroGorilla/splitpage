import { archivedBeats, expandArchived, projectArchive } from "../document/archive.ts";
import { SCHEMA_VERSION, STATE_FIELDS } from "../document/fields.ts";
import type { StateField, StrategyId } from "../document/fields.ts";
import { mergedDocId } from "../document/ids.ts";
import { mergePersonColors } from "../document/person-colors.ts";
import type { Clock, IdSource } from "../document/ports.ts";
import { RECORD_CONFLICT_FIELD, conflictRecordOf } from "../document/record-conflict.ts";
import { LIST_MERGERS, personIdRemap, personSurvives, repointOwners } from "./lists.ts";
import type { KeepLostEdit, ListMerger, PersonEntry, PersonList, PersonSurvives, TagEntry, TagList } from "./lists.ts";
import { conflictComment, mergeComments, mergeRows } from "./rows.ts";
import type { MergeComment, MergeConflict, MergeRow, MergeStats, RowSide } from "./rows.ts";
import { mergeChangedSideWins, mergeMaxPlusOne, mergeTargetLength, mergeTheirsWins, mergeTitle } from "./scalars.ts";
import { mergePackaging } from "./packaging.ts";
import { listShapedSide, repairArchiveIds } from "./shape.ts";
import { mergeSceneLayout } from "./scenes.ts";
import type { SceneNameCards } from "./scenes.ts";
import type { DocumentScene } from "../document/scenes.ts";
import { textMergeContext } from "./text-field.ts";
import type { MergeDecoder } from "./text-field.ts";
import type { ValidatedDocument } from "../document/validated.ts";

export interface MergeDoc extends RowSide {
  title?: unknown;
  docId?: unknown;
  productionTags?: TagList;
  targetSeconds?: unknown;
  [key: string]: unknown;
}

export interface MergePorts {
  decode: MergeDecoder;
  ids: IdSource;
  clock: Clock;
  editor: () => string;
  shotsInBeats: (side: MergeDoc) => ReadonlySet<string>;
  fields?: readonly StateField[] | undefined;
  commentMerge?: Parameters<typeof mergeComments>[3];
}

export interface StateMerge {
  merged: Record<string, unknown>;
  conflicts: MergeConflict[];
  stats: MergeStats;
}

interface FieldRun {
  base: MergeDoc | null | undefined;
  mine: MergeDoc;
  theirs: MergeDoc;
  out: Record<string, unknown>;
  tagField: StateField;
  tags: unknown[];
  peopleField: StateField | undefined;
  people: unknown[] | undefined;
  survives: PersonSurvives | undefined;
  archive: unknown;
  rows: MergeRow[];
  sections: DocumentScene[] | undefined;
  comments: MergeComment[];
  title: unknown;
  keepLost: KeepLostEdit;
}

type FieldStrategy = (f: StateField, run: FieldRun) => void;

function listMerger(f: StateField): ListMerger {
  return (Object.prototype.hasOwnProperty.call(LIST_MERGERS, f.key) ? LIST_MERGERS[f.key] : undefined) as ListMerger;
}

const STRATEGY_TABLE: Record<StrategyId, FieldStrategy> = {
  "title": function (f, run) { run.out[f.key] = run.title; },
  "doc-id": function (f, run) { run.out[f.key] = mergedDocId(run.base, run.mine, run.theirs); },
  "rows": function (f, run) { run.out[f.key] = run.rows; },
  "comments": function (f, run) { run.out[f.key] = run.comments; },
  "archive": function (f, run) { if (run.archive) run.out[f.key] = run.archive; },
  "list-union-with-base": function (f, run) {
    if (f === run.tagField) run.out[f.key] = run.tags;
    else if (f === run.peopleField && run.people) run.out[f.key] = run.people;
    else run.out[f.key] = listMerger(f)(run.base && run.base[f.key], run.mine[f.key], run.theirs[f.key], run.survives, run.keepLost);
  },
  "changed-side-wins": function (f, run) { run.out[f.key] = mergeChangedSideWins(f, run.base, run.mine, run.theirs); },
  "optional-changed-side-wins": function (f, run) {
    const mine = run.mine[f.key], theirs = run.theirs[f.key];
    const value = run.base ? (theirs === run.base[f.key] ? mine : theirs) : (theirs ?? mine);
    if (value !== undefined) run.out[f.key] = value;
  },
  "max-plus-one": function (f, run) { run.out[f.key] = mergeMaxPlusOne(f.key, run.mine, run.theirs); },
  "theirs-wins": function (f, run) { run.out[f.key] = mergeTheirsWins(f.key, run.mine, run.theirs); },
  "person-colors": function (f, run) {
    const pc = mergePersonColors(run.base && run.base[f.key], run.mine[f.key], run.theirs[f.key]);
    if (pc) run.out[f.key] = pc;
  },
  "target-length": function (f, run) {
    const tl = mergeTargetLength(run.base, run.mine, run.theirs);
    if (tl !== null) run.out[f.key] = tl;
  },
  "sections": function (f, run) {
    if (run.sections) run.out[f.key] = run.sections;
  },
  "true-if-either": function (f, run) {
    if (run.mine[f.key] === true || run.theirs[f.key] === true) run.out[f.key] = true;
  },
  "packaging": function (f, run) {
    const merged = mergePackaging(run.base ? run.base[f.key] ?? {} : undefined, run.mine[f.key], run.theirs[f.key], run.keepLost);
    if (merged) run.out[f.key] = merged;
  },
  "constant": function (f, run) { run.out[f.key] = SCHEMA_VERSION; }
};

const STRATEGIES: Readonly<Record<StrategyId, FieldStrategy>> = Object.freeze(STRATEGY_TABLE);

function strategyFor(f: StateField): FieldStrategy {
  if (!Object.prototype.hasOwnProperty.call(STRATEGIES, f.merge)) throw new Error("no merge strategy for state field " + f.key);
  return STRATEGIES[f.merge];
}

function sceneNameCards(base: MergeDoc | null | undefined, mine: MergeDoc, theirs: MergeDoc, conflicts: MergeConflict[]): SceneNameCards {
  const old = new Set(base?.comments?.map(card => card.id));
  const held = [mine, theirs].flatMap(doc => doc.comments ?? []).flatMap(card => {
    const record = old.has(card.id) ? null : conflictRecordOf(card);
    return record?.list === "sections" ? [{ id: record.id, name: card["titleValue"] }] : [];
  });
  return {
    holds: (id, name) => held.some(card => card.id === id && (name === undefined || card.name === name)),
    lose: (id, lost, live, was) => {
      if (held.some(card => card.name === lost)) return;
      conflicts.push({ rowId: null, field: RECORD_CONFLICT_FIELD, mine: lost, theirs: live, ...(was !== undefined && { base: was }), name: live,
        record: { list: "sections", id, field: "name" } });
    }
  };
}

export function mergeStateFields(baseSide: ValidatedDocument | null | undefined, mineSide: ValidatedDocument, theirSide: ValidatedDocument, ports: MergePorts): StateMerge {
  const fields = ports.fields || STATE_FIELDS;
  const base = baseSide ? listShapedSide(baseSide, fields) : baseSide;
  const mine = listShapedSide(mineSide, fields), theirs = listShapedSide(theirSide, fields);
  repairArchiveIds(base ? [base, mine, theirs] : [mine, theirs]);
  const conflicts: MergeConflict[] = [];
  const stats: MergeStats = { rowsFromThem: 0, rowsFromMe: 0, rowsAddedByMe: 0, rowsAddedByThem: 0 };

  const tagField = fields.filter(function (f) { return f.key === "productionTags"; })[0] as StateField;
  const peopleField = fields.filter(function (f) { return f.key === "people" && f.merge === "list-union-with-base"; })[0];
  const sidePeople = [theirs.people, mine.people].flatMap(function (l) { return Array.isArray(l) ? l as PersonEntry[] : []; });
  const mergedPeople = peopleField ? listMerger(peopleField)(base && base.people, mine.people, theirs.people) : undefined;
  const survives = mergedPeople ? personSurvives(sidePeople, mergedPeople as PersonList) : undefined;
  const mergedTags = listMerger(tagField)(base && base.productionTags, mine.productionTags, theirs.productionTags, survives);
  const original = base && expandArchived(base), left = expandArchived(mine), right = expandArchived(theirs);
  const textCtx = textMergeContext(ports.decode, original, left, right, mergedTags as TagEntry[]);
  const layout = mergeSceneLayout(original, left, right,
    mergeRows(original, left, right, { text: textCtx, conflicts: conflicts, stats: stats, clock: ports.clock, editor: ports.editor }),
    sceneNameCards(base, mine, theirs, conflicts));
  const mineHidden = new Set(archivedBeats(mine).map(row => row.id));
  const theirHidden = new Set(archivedBeats(theirs).map(row => row.id));
  const hidden = new Set([...mineHidden, ...theirHidden]);
  if (base && hidden.size) {
    const restored = new Set([...mine.rows, ...theirs.rows].map(row => row.id));
    for (const row of archivedBeats(base)) if (restored.has(row.id)) hidden.delete(row.id);
  }
  const projected = { rows: layout.rows, sections: layout.sections, archivedBeats: undefined as unknown };
  if (hidden.size) projectArchive(projected, hidden);
  const comments = mergeComments(base, mine, theirs, ports.commentMerge, conflicts);
  const title = mergeTitle(base, mine, theirs, conflicts);

  let mineInBeats: ReadonlySet<string> | null = null;
  const run: FieldRun = {
    base: base, mine: mine, theirs: theirs, out: {},
    tagField: tagField, tags: mergedTags, peopleField: peopleField, people: mergedPeople, survives: survives,
    rows: projected.rows, archive: projected.archivedBeats, sections: projected.sections, comments: comments, title: title,
    keepLost: function (record, m, t, name) {
      // why: a shot with a line here took its name and description from that beat, which merges them and keeps a lost edit
      if ((record.field === "name" || record.field === "desc") && record.list === "brollShots" && (mineInBeats ??= ports.shotsInBeats(left)).has(record.id)) return;
      conflicts.push({ rowId: null, field: RECORD_CONFLICT_FIELD, mine: m, theirs: t, name: String(name || ""), record });
    }
  };
  fields.forEach(function (f) { strategyFor(f)(f, run); });
  conflicts.forEach(function (c) {
    const card = conflictComment(c, ports);
    if ((c.record?.list !== "comments" && c.record?.list !== "sections") || !comments.some(existing => existing.id === card.id)) comments.push(card);
  });
  repointOwners([run.out.productionTags, run.out.brollShots], personIdRemap(sidePeople, run.out.people as PersonList));
  return { merged: run.out, conflicts: conflicts, stats: stats };
}
