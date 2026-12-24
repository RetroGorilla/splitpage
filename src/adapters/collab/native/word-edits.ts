import * as Y from "yjs";
import type { OfflineWords } from "../../../application/collaboration/offline-clashes.ts";
import { normalizeTagName } from "../../../core/document/tags.ts";
import type { NativeScriptReader } from "./reader.ts";
import type { NativeRoots } from "./roots.ts";
import { decodeNativeValue, nativeFieldKey, recordBag } from "./values.ts";

const WORD_FIELDS = {
  comments: ["body"], replies: ["body"], people: ["name"], tags: ["name", "notes"], shots: ["notes"], packaging: ["name", "note", "text"]
} as const;
const HEADINGS = "headings";

type WordRoot = keyof typeof WORD_FIELDS;
const WORD_ROOTS = Object.keys(WORD_FIELDS) as WordRoot[];

const RECORD_KINDS = {
  comments: "comment", replies: "reply", people: "person", tags: "item", shots: "shot", headings: "heading"
} as const;

export interface NativeWordEdit {
  readonly id: string;
  readonly first: number;
  readonly last: number;
  readonly before: string | null;
  readonly after: string | null;
  readonly sent?: string | null;
  readonly beat?: string;
  readonly next?: string | null;
}

interface ShownHeading {
  readonly name: string;
  readonly beat: string;
  next: string | null;
}

interface WordScript {
  readonly roots: Pick<NativeRoots, WordRoot>;
  readonly reader: Pick<NativeScriptReader, "outline" | "document"> & { readonly storedOutline?: NativeScriptReader["outline"] };
}

interface WordPlace {
  readonly root: WordRoot | typeof HEADINGS;
  readonly key: string;
  readonly field: string;
}

function wordsId(root: WordPlace["root"], key: string, field: string): string {
  return JSON.stringify([root, key, field]);
}

function wordsPlace(id: string): WordPlace | null {
  const place = decodeNativeValue(id)?.value;
  if (!Array.isArray(place) || place.length !== 3) return null;
  const [root, key, field] = place as unknown[];
  if (typeof root !== "string" || typeof key !== "string" || typeof field !== "string") return null;
  const fields: readonly string[] = root === HEADINGS ? ["name"] : Object.hasOwn(WORD_FIELDS, root) ? WORD_FIELDS[root as WordRoot] : [];
  return fields.includes(field) ? { root: root as WordPlace["root"], key, field } : null;
}

export function isNativeWordEdit(value: unknown): value is NativeWordEdit {
  const words = (text: unknown) => text === null || typeof text === "string";
  const count = (step: unknown) => typeof step === "number" && Number.isSafeInteger(step) && step >= 0;
  return recordBag(value) && typeof value.id === "string" && wordsPlace(value.id) !== null
    && count(value.first) && count(value.last) && words(value.before) && words(value.after)
    && (value.sent === undefined || words(value.sent)) && (value.beat === undefined || typeof value.beat === "string")
    && (value.next === undefined || words(value.next));
}

export function nativeWordsOf({ id, after }: NativeWordEdit): OfflineWords | null {
  const place = wordsPlace(id);
  if (!place || !after) return null;
  const { root, key, field } = place;
  const record = root === "packaging" ? key.startsWith("title:") ? "title" : "thumbnail" : RECORD_KINDS[root];
  return Object.freeze({ id, record, field: field === "note" ? "notes" : field, text: after });
}

// why: an edit that only erased or formatted text left no new words to give back
function wordsAdded({ id, before, after }: NativeWordEdit): boolean {
  const root = wordsPlace(id)?.root, html = root === "comments" || root === "replies";
  const [old, now] = [before ?? "", after ?? ""].map(text => html ? text.replace(/<[^>]*>/g, "") : text) as [string, string];
  let start = 0, end = 0;
  while (start < now.length && now[start] === old[start]) start++;
  while (end < now.length && now[now.length - 1 - end] === old[old.length - 1 - end]) end++;
  return now.length > old.length || start + end < now.length;
}

// why: Format 4 leaves archived beats out of its outline, and a heading above them keeps its name in the archive
function storedOutline(reader: WordScript["reader"]): ReturnType<NativeScriptReader["outline"]> {
  return reader.storedOutline?.() ?? reader.outline();
}

// why: a heading with no beat below it is in the outline but in no scene, so the script does not show its name
function shownHeadings(reader: WordScript["reader"]): ReadonlyMap<string, ShownHeading> {
  const outline = storedOutline(reader), shown = new Map<string, ShownHeading>();
  let above: ShownHeading | undefined;
  for (const [at, entry] of outline.entries()) {
    if (entry.kind !== "heading") continue;
    if (above) above.next = entry.id;
    const below = outline[at + 1];
    above = below?.kind === "row" ? { name: entry.name, beat: below.id, next: null } : undefined;
    if (above) shown.set(entry.id, above);
  }
  return shown;
}

function liveRecord(root: Y.Map<Y.Map<unknown>>, key: unknown): Y.Map<unknown> | null {
  const record = typeof key === "string" ? root.get(key) : undefined;
  return record instanceof Y.Map && record.get("removed") !== true ? record : null;
}

function recordWords(roots: WordScript["roots"], root: WordRoot, key: string, field: string): string | null {
  const record = liveRecord(roots[root], key);
  if (!record || root === "replies" && !liveRecord(roots.comments, record.get("commentId"))) return null;
  const value = decodeNativeValue(record.get(root === "packaging" ? field : nativeFieldKey(field)))?.value;
  return typeof value === "string" ? value : "";
}

export function openNativeWordEdits({ roots, reader }: WordScript, saved: readonly NativeWordEdit[] = []) {
  const edits = new Map(saved.map(edit => [edit.id, edit]));
  const shown = new Map<string, string>(), headings = new Set<string>();
  const touched = Object.fromEntries(WORD_ROOTS.map(root => [root, new Set(roots[root].keys())])) as Record<WordRoot, Set<string>>;
  for (const root of WORD_ROOTS) {
    roots[root].observeDeep(events => {
      for (const { path: [key], keys } of events) {
        if (typeof key === "string") touched[root].add(key);
        else for (const added of keys.keys()) touched[root].add(added);
      }
    });
  }

  function refresh(layout: boolean, changed: (id: string, before: string | null, after: string | null) => void): void {
    function show(id: string, after: string | null): void {
      const before = shown.get(id) ?? null;
      if (before === after) return;
      if (after === null) shown.delete(id); else shown.set(id, after);
      changed(id, before, after);
    }
    if (touched.comments.size) for (const [key, reply] of roots.replies) {
      const comment = reply instanceof Y.Map ? reply.get("commentId") : null;
      if (typeof comment === "string" && touched.comments.has(comment)) touched.replies.add(key);
    }
    for (const root of WORD_ROOTS) {
      for (const key of touched[root]) for (const field of WORD_FIELDS[root]) show(wordsId(root, key, field), recordWords(roots, root, key, field));
      touched[root].clear();
    }
    if (!layout) return;
    const current = shownHeadings(reader);
    for (const id of new Set([...headings, ...current.keys()])) {
      show(wordsId(HEADINGS, id, "name"), current.get(id)?.name ?? null);
      if (current.has(id)) headings.add(id); else headings.delete(id);
    }
  }
  refresh(true, () => {});

  function read({ root, key, field }: WordPlace): string | null {
    return root === HEADINGS ? shownHeadings(reader).get(key)?.name ?? null : recordWords(roots, root, key, field);
  }

  // why: a new heading on the same beat hides this one with nothing removed, but the heading that stood below
  // this scene reaches that beat only once the scene is empty
  function removed({ root, key }: WordPlace, { beat, next }: NativeWordEdit): boolean {
    if (root !== HEADINGS) return true;
    const outline = storedOutline(reader), at = outline.findIndex(entry => entry.kind === "heading" && entry.id === key);
    if (at < 0) return true;
    if (beat === undefined) return false;
    let below = at + 1;
    for (; outline[below]?.kind === "heading"; below++) if (outline[below]?.id === next) return true;
    return outline[below]?.id !== beat;
  }

  // why: an item tagged in a beat stays in the list without a record; a restore can drop the record and its category
  function listsItem(key: string, name: string): boolean {
    const cat = decodeNativeValue(roots.tags.get(key)?.get(nativeFieldKey("cat")))?.value;
    return reader.document().productionTags.some(tag => tag && normalizeTagName(tag.name) === normalizeTagName(name)
      && (typeof cat !== "string" || tag.cat === cat));
  }

  // why: copies that met with the same item or shot added twice store two records and show one
  function held({ root, key: own, field }: WordPlace, text: string): boolean {
    if (root === "tags" && field === "name") return listsItem(own, text);
    return root === HEADINGS ? [...shownHeadings(reader).values()].some(({ name }) => name === text)
      : [...roots[root].keys()].some(key => recordWords(roots, root, key, field) === text);
  }

  return Object.freeze({
    list: (): readonly NativeWordEdit[] => [...edits.values()],
    size: () => edits.size,
    read(id: string, text: string): string | null {
      const place = wordsPlace(id);
      return place && (held(place, text) ? text : read(place));
    },
    lost(added = false): readonly NativeWordEdit[] {
      const listed = new Set<string>();
      return [...edits.values()].filter(edit => {
        const { id, before, after } = edit;
        const place = wordsPlace(id);
        if (!after || after === before || !place || read(place) !== null || !removed(place, edit) || held(place, after) || added && !wordsAdded(edit)) return false;
        const row = JSON.stringify([place.root, place.field, after]);
        return !listed.has(row) && !!listed.add(row);
      });
    },
    sync(layout: boolean, step: number | null): boolean {
      let edited = false;
      refresh(layout, (id, before, after) => {
        const prior = edits.get(id);
        if (step === null || !prior && (before ?? "") === (after ?? "")) return;
        edits.set(id, prior ? { ...prior, last: step, after } : { id, first: step, last: step, before, after });
        edited = true;
      });
      if (!layout || step === null) return edited;
      const current = shownHeadings(reader);
      for (const [id, edit] of edits) {
        const place = wordsPlace(id), heading = place?.root === HEADINGS ? current.get(place.key) : undefined;
        if (heading && (heading.beat !== edit.beat || heading.next !== edit.next)) edits.set(id, { ...edit, beat: heading.beat, next: heading.next });
      }
      return edited;
    },
    markSent(): void {
      for (const [id, edit] of edits) edits.set(id, { ...edit, sent: edit.after });
    },
    clearThrough(confirmed: number, sentConfirmed: boolean): boolean {
      let changed = false;
      for (const [id, { sent, ...edit }] of edits) {
        if (edit.last <= confirmed) {
          edits.delete(id);
          changed = true;
        } else if (edit.first <= confirmed) {
          const settled = sentConfirmed && sent !== undefined;
          edits.set(id, { ...edit, first: confirmed + 1, ...settled ? { before: sent } : sent !== undefined && { sent } });
          changed = true;
        }
      }
      return changed;
    }
  });
}
