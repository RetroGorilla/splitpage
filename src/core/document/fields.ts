import { normalizePackaging } from "./packaging.ts";
import { normalizePersonColors } from "./person-colors.ts";
import { normalizeScenes } from "./scenes.ts";
import { cappedName } from "./text-policy.ts";
import { DEFAULT_WPM, normalizeTargetLength, normalizeWordsPerMinute } from "./timing.ts";
import { normalizeTitleOrigin, normalizeTitleVersion } from "./file-title.ts";

export const HTML_CELLS_SCHEMA = 2;
// why: files saved from version 3 on hold typed words exactly, so loading one must not cut "<...>" out of them
export const TYPED_TEXT_SCHEMA = 3;
export const SCHEMA_VERSION = TYPED_TEXT_SCHEMA;

export const STRATEGY_IDS = [
  "title",
  "doc-id",
  "rows",
  "comments",
  "list-union-with-base",
  "changed-side-wins",
  "optional-changed-side-wins",
  "max-plus-one",
  "theirs-wins",
  "person-colors",
  "target-length",
  "archive",
  "sections",
  "true-if-either",
  "packaging",
  "constant"
] as const;

export type StrategyId = (typeof STRATEGY_IDS)[number];

export interface StateField {
  key: string;
  def?: () => unknown;
  normalize?: (value: unknown) => unknown;
  merge: StrategyId;
  undo: boolean;
}

export const EDITOR_NAME_MAX = 30;

export function normalizeEditorName(v: unknown): string | undefined {
  return typeof v === "string" ? cappedName(v, EDITOR_NAME_MAX) || undefined : undefined;
}

const FIELDS: StateField[] = [
  { key: "title",          def: function () { return ""; }, merge: "title", undo: true },
  { key: "titleOrigin", normalize: normalizeTitleOrigin, merge: "optional-changed-side-wins", undo: true },
  { key: "titleVersion", normalize: normalizeTitleVersion, merge: "optional-changed-side-wins", undo: true },
  { key: "docId",          merge: "doc-id", undo: false },
  { key: "rows",           def: function () { return []; }, merge: "rows", undo: false },
  { key: "comments",       def: function () { return []; }, merge: "comments", undo: true },
  { key: "people",         def: function () { return []; }, merge: "list-union-with-base", undo: true },
  { key: "productionTags", def: function () { return []; }, merge: "list-union-with-base", undo: true },
  { key: "brollShots",     def: function () { return []; }, merge: "list-union-with-base", undo: true },
  { key: "wordsPerMinute", def: function () { return DEFAULT_WPM; }, normalize: normalizeWordsPerMinute, merge: "changed-side-wins", undo: true },
  { key: "rev",            def: function () { return 0; }, merge: "max-plus-one", undo: false },
  { key: "lastEditedBy",   normalize: normalizeEditorName, merge: "theirs-wins", undo: false },
  { key: "lastEditedAt",   merge: "theirs-wins", undo: false },
  { key: "personColors",   normalize: function (v) { return normalizePersonColors(v) || undefined; }, merge: "person-colors", undo: false },
  { key: "targetSeconds",  normalize: normalizeTargetLength, merge: "target-length", undo: true },
  { key: "archivedBeats", merge: "archive", undo: true },
  { key: "sections",       normalize: normalizeScenes, merge: "sections", undo: true },
  { key: "paragraphsDecided", normalize: value => value === true ? true : undefined, merge: "true-if-either", undo: true },
  { key: "packaging",      normalize: normalizePackaging, merge: "packaging", undo: true },
  { key: "schema",        merge: "constant", undo: false }
];

export const STATE_FIELDS: readonly StateField[] = Object.freeze(FIELDS.map(function (f) { return Object.freeze(f); }));

export const NO_UNDO_KEYS: Readonly<Record<string, true>> = Object.freeze(noUndoKeys());

function noUndoKeys(): Record<string, true> {
  const out: Record<string, true> = {};
  STATE_FIELDS.forEach(function (f) { if (!f.undo) out[f.key] = true; });
  return out;
}

export const ROW_FIELDS: readonly string[] = Object.freeze(["visualText", "imageRef", "audioText", "imageLinks", "moreImages"]);

export const GALLERY_FIELDS: Readonly<Record<string, boolean>> = Object.freeze({ imageLinks: true, moreImages: true });

export function missingStateFields(s: unknown, fields: readonly StateField[] = STATE_FIELDS): string[] {
  return fields.filter(function (f) {
    return f.def && (!s || !(f.key in (s as object)));
  }).map(function (f) { return f.key; });
}

// why: a shared script begun in an older version keeps its old number, yet its words are stored exactly as typed;
// without this a saved copy would be read as an old file and lose what stands in angle brackets
export function sharedSchema(stored: number): number {
  return stored ? Math.max(stored, SCHEMA_VERSION) : 0;
}

// why: shared titles are plain text. Protect literal brackets from file-title cleanup without putting
// unrelated metadata in the title edit's Undo transaction.
export function keepTitleBrackets(fields: Record<string, unknown>, title: string): void {
  const opening = title.indexOf("<");
  if (opening >= 0 && title.includes(">", opening + 1)) fields.titleOrigin = "user";
}
