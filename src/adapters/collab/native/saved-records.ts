import * as Y from "yjs";
import type { SavedBeatRecords } from "../../../application/collaboration/offline-clashes.ts";
import { newBrollShot } from "../../../core/document/broll.ts";
import type { BrollProp } from "../../../core/document/broll.ts";
import { archivedBeats } from "../../../core/document/archive.ts";
import { isRuledTagCategory, normalizeTagName } from "../../../core/document/tags.ts";
import type { DocumentShape, DocumentTag } from "../../../core/document/validated.ts";
import { planBrollAnchorsInState } from "../../../core/production/broll.ts";
import { renameTagWords } from "../../../core/production/tag-rename.ts";
import { foldedName } from "../../../core/production/tags.ts";
import { mentionedTagKeys } from "../../../core/production/separate-places.ts";
import { namedTagId, tagNameOf, tagStack, withTagStack } from "../../../core/text/runs.ts";
import type { Run } from "../../../core/text/runs.ts";
import { tagKey } from "./beat-records.ts";
import type { SavedCells } from "./beat-records.ts";
import { nativeRecordId } from "./record-values.ts";
import { append, appendShot, appendTag, planFields, slots, stored } from "./registry-commands.ts";
import { nativeMergedTagId } from "./tag-identity.ts";
import { nativeRegistryProduction } from "./registry-projection.ts";
import type { NativeEditingScript } from "./script.ts";
import { prepareNativeShotProps } from "./shot-prop-commands.ts";
import { NATIVE_SHOT_PROPS, newNativeShotProps, recordedShotProp } from "./shot-props.ts";
import { NATIVE_TAG_FIELDS, nativeTagAlternativesKey, nativeTagCounter, nativeTagCounterKey, nativeTagFields, storedNativeTagAlternatives } from "./tag-fields.ts";
import { mintNativeId, mintNativeTagId, encodeNativeValue, nativeFieldKey, sameNativeValue } from "./values.ts";
import { nativeRankBetween } from "./rank.ts";

type Write = () => void;
type Collection = "people" | "tags" | "shots";
type TagMove = { readonly tag: DocumentTag; readonly current: DocumentTag };

function heldShotIds({ reader }: NativeEditingScript, document: DocumentShape): ReadonlySet<string> {
  const rows = reader.rows(), held = new Set<string>();
  for (const { narration, visual } of rows) for (const run of [...narration, ...visual]) if (run.atom === "broll") held.add(run.id);
  const { readers } = nativeRegistryProduction(rows);
  for (const id of Object.values(planBrollAnchorsInState(document, readers, { id: () => "", docId: () => "" }))) held.add(id);
  const elsewhere: readonly unknown[] = [...archivedBeats(document).flatMap(row => [row.audioText, row.visualText]),
    ...document.comments.flatMap(comment => [comment.body, ...(comment.replies ?? []).map(reply => reply.body)])];
  for (const html of elsewhere) {
    if (typeof html !== "string") continue;
    for (const [, id = ""] of html.matchAll(/data-broll-id="([^"]*)"/g)) held.add(id);
  }
  return held;
}

function misnamedMentions(cell: readonly Run[]): number {
  const stacks = cell.map(run => run.atom ? [] : tagStack(run.marks));
  const within = (at: number, stack: readonly string[], depth: number) => stack.slice(0, depth + 1).every((id, i) => stacks[at]?.[i] === id);
  let count = 0;
  stacks.forEach((stack, at) => stack.forEach((id, depth) => {
    const label = tagNameOf(id);
    if (!label || !isRuledTagCategory(label.cat) || at && within(at - 1, stack, depth)) return;
    let words = "";
    for (let i = at; i < cell.length && within(i, stack, depth); i++) words += cell[i]?.text ?? "";
    if (foldedName(words) !== foldedName(label.name)) count++;
  }));
  return count;
}

function renamedCell(cell: readonly Run[], moves: readonly TagMove[]): readonly Run[] | null {
  let out = cell;
  for (const { tag, current } of moves) {
    const done = renameTagWords(out, tag.cat, tag.name, current.name);
    if (!("cell" in done)) return null;
    out = done.cell;
  }
  // why: a new name inside another item's words would leave those words different from that item's own name
  return moves.length && misnamedMentions(out) > misnamedMentions(cell) ? null : out;
}

function renamedCells({ narration, visual }: SavedCells, moves: readonly TagMove[]): SavedCells | null {
  // why: an item named inside a longer one is renamed first, so the longer one then finds its new words in place
  const ruled = moves.filter(({ tag }) => isRuledTagCategory(tag.cat)).sort((a, b) => a.tag.name.length - b.tag.name.length);
  const audio = renamedCell(narration, ruled), picture = renamedCell(visual, ruled);
  return audio && picture && { narration: audio, visual: picture };
}

export function planNativeSavedRecords<Beat extends SavedCells & { readonly records?: SavedBeatRecords | undefined }>(
  script: NativeEditingScript, saved: Beat, writes: Write[]
): Beat {
  const { records } = saved;
  if (!records) return saved;
  const { roots, reader, doc } = script, document = reader.document(), claims = reader.brollClaims();
  const isLive = (collection: Collection, id: string) => {
    const record = roots[collection].get(id);
    return record instanceof Y.Map && record.get("removed") !== true;
  };
  function removedRecord(collection: Collection, id: string): Y.Map<unknown> | null {
    const record = roots[collection].get(id);
    return record instanceof Y.Map && record.get("removed") === true ? record : null;
  }
  const lastRanks = new Map<Collection, string>();
  function nextRank(collection: Collection): string {
    const last = lastRanks.get(collection) ?? slots(roots[collection])?.at(-1)?.rank ?? null;
    const rank = nativeRankBetween(last, null);
    lastRanks.set(collection, rank);
    return rank;
  }
  function restore(record: Y.Map<unknown>, fields: Readonly<Record<string, unknown>>): void {
    if (!planFields(writes, record, fields)) throw new Error("Damaged shared record");
    // why: this person's own mark stops one of two put-backs made at once from undoing the other's too
    writes.push(() => { record.set("removed", true); record.delete("removed"); });
  }

  const people = new Map<string, string>(), savedPeople = new Map(records.people.map(({ id, name }) => [id, name]));
  function ownerOf(id: string | undefined): string {
    const done = id && people.get(id), name = id && savedPeople.get(id);
    if (!id || done || !name) return done || id || "";
    const known = document.people.find(person => person.id === id)
      ?? document.people.find(person => normalizeTagName(person.name) === normalizeTagName(name));
    const record = removedRecord("people", id);
    const back = known?.id ?? (record && !stillNames(id) ? id : freshPerson(id));
    people.set(id, back);
    if (known) return back;
    if (record && back === id) restore(record, { name });
    else append(writes, roots.people, back, { name }, nextRank("people"));
    return back;
  }
  // why: a live item keeps a deleted owner's id and shows as unassigned, so that id coming back would assign it again
  function stillNames(person: string): boolean {
    return (["tags", "shots"] as const).some(collection => [...roots[collection]].some(([id, record]) => isLive(collection, id) &&
      (stored(record, "owner") === person ||
        collection === "tags" && storedNativeTagAlternatives(record).some(edit => edit.field === "owner" && edit.value === person))));
  }
  function freshPerson(id: string): string {
    if (!nativeRecordId(id)) throw new Error("Invalid saved person");
    let fresh = id;
    for (let turn = 1; roots.people.has(fresh); turn++) fresh = id + "-back" + turn;
    return fresh;
  }

  const relabelled = new Map<string, DocumentTag>(), tags = new Map<string, BrollProp>();
  function shownTag(key: string): string | null {
    const id = document.productionTags.find(item => item && tagKey(item) === key)?.id;
    return id && isLive("tags", id) ? id : null;
  }
  function movedTag(tag: DocumentTag): DocumentTag | null {
    const moved = tag.id && !shownTag(tagKey(tag)) && nativeMergedTagId(script, tag.id);
    return moved && document.productionTags.find(item => item?.id === moved) || null;
  }
  const pointed = mentionedTagKeys([saved.narration, saved.visual]);
  const moves = records.tags.flatMap(tag => {
    const current = pointed.has(tagKey(tag)) ? movedTag(tag) : null;
    return current ? [{ tag, current }] : [];
  });
  const cells = renamedCells(saved, moves) ?? { narration: saved.narration, visual: saved.visual };
  const loose = new Map(moves.flatMap(({ tag, current }) => isRuledTagCategory(tag.cat) ? [] : [[tagKey(tag), current] as const]));
  const narration = cells.narration.map(relabelTag), visual = cells.visual.map(relabelTag);
  const kept = mentionedTagKeys([narration, visual]);
  function bringTag(tag: DocumentTag | undefined): void {
    if (!tag?.id || tags.has(tag.id)) return;
    const { id, cat, name } = tag, key = tagKey(tag);
    const shown = shownTag(key), current = movedTag(tag);
    if (shown) { tags.set(id, { id: shown, name }); return; }
    if (current?.id && !kept.has(key)) {
      tags.set(id, recordedShotProp(roots.tags, { id: current.id, name: current.name }));
      relabelled.set(key, current);
      return;
    }
    const values = Object.fromEntries(nativeTagFields.map(field =>
      [field, field === "owner" ? ownerOf(tag.owner) : tag[field] ?? NATIVE_TAG_FIELDS[field]]));
    const edits = (tag.unmergedEdits ?? []).map(edit => edit.field === "owner" ? { ...edit, value: ownerOf(edit.value) } : edit);
    const record = current ? null : removedRecord("tags", id);
    if (!record) {
      if (!edits.length && nativeTagFields.every(field => values[field] === NATIVE_TAG_FIELDS[field])) return;
      const fresh = mintNativeTagId(doc, tags.size);
      if (roots.tags.has(fresh)) throw new Error("Shared record already exists");
      appendTag(script, writes, fresh, { cat, name, ...values }, nextRank("tags"));
      for (const field of nativeTagFields) {
        const list = edits.flatMap(edit => edit.field === field ? [edit.value] : []);
        if (list.length) writes.push(() => { roots.tags.get(fresh)?.set(nativeTagAlternativesKey(field), list); });
      }
      tags.set(id, { id: fresh, name });
      return;
    }
    restore(record, { cat, name });
    writes.push(() => {
      if (record.has("mergedInto")) record.delete("mergedInto");
      if (roots.tagKeys.get(id) !== key) roots.tagKeys.set(id, key);
    });
    const held = storedNativeTagAlternatives(record);
    for (const field of nativeTagFields) {
      const value = values[field], before = held.flatMap(edit => edit.field === field ? [edit.value] : []);
      const list = edits.flatMap(edit => edit.field === field ? [edit.value] : []);
      if (!sameNativeValue(before, list)) writes.push(() => { record.set(nativeTagAlternativesKey(field), list); });
      // why: an equal value is not written again, so a co-writer's edit that has not arrived yet still wins
      if (stored(record, field, NATIVE_TAG_FIELDS[field]) === value) continue;
      const counter = nativeTagCounter(record, field) + 1;
      writes.push(() => {
        if (field === "path" && !value) record.delete(nativeFieldKey(field));
        else record.set(nativeFieldKey(field), encodeNativeValue(value));
        record.set(nativeTagCounterKey(field), counter);
      });
    }
    tags.set(id, { id, name });
  }

  for (const tag of records.tags) if (pointed.has(tagKey(tag))) bringTag(tag);
  for (const run of [...saved.narration, ...saved.visual]) {
    if (run.atom === "who") ownerOf(records.people.find(({ name }) => normalizeTagName(name) === normalizeTagName(run.name))?.id);
  }

  const held = heldShotIds(script, document), claimed = new Set(records.shots.map(({ shot }) => shot.id));
  const shots = new Map<string, string>(), prefix = mintNativeId(doc, "bs");
  for (const [index, { shot: { id, props = [], ...rest }, namesakes }] of records.shots.entries()) {
    if (isLive("shots", id) && !held.has(id)) continue;
    const source = claims.get(id)?.source, name = normalizeTagName(rest.name);
    const current = document.brollShots.find(shot => isLive("shots", shot.id) && !held.has(shot.id) && !claimed.has(shot.id) && (!!source && claims.get(shot.id)?.source === source ||
      !namesakes.includes(shot.id) && normalizeTagName(shot.name) === name));
    if (current) { shots.set(id, current.id); claimed.add(current.id); continue; }
    const placed = tagKey({ cat: "location", name: rest.location ?? "" });
    for (const tag of records.tags) if (tagKey(tag) === placed || props.some(prop => prop?.id === tag.id)) bringTag(tag);
    const wanted: BrollProp[] = props.flatMap(prop => prop?.name
      ? [tags.get(prop.id ?? "") ?? recordedShotProp(roots.tags, { id: prop.id ?? "", name: prop.name })] : []);
    const place = relabelled.get(placed)?.name ?? rest.location ?? "";
    const fields: Record<string, unknown> = { ...newBrollShot(id, rest), owner: ownerOf(rest.owner), location: place };
    delete fields.id;
    delete fields.props;
    const record = held.has(id) ? null : removedRecord("shots", id);
    if (!record) {
      const fresh = prefix + "-" + index.toString(36);
      if (roots.shots.has(fresh)) throw new Error("Shared record already exists");
      appendShot(writes, roots.shots, fresh, { ...fields, props: wanted }, nextRank("shots"));
      shots.set(id, fresh);
      continue;
    }
    restore(record, fields);
    const list = prepareNativeShotProps(record, document.productionTags, tag => reader.tagGroup(tag));
    if (list) list.replace(writes, wanted);
    else writes.push(() => { record.set(NATIVE_SHOT_PROPS, newNativeShotProps(wanted)); });
  }

  function relabelTag(run: Run): Run {
    if (!loose.size || run.atom || !run.marks.tag) return run;
    return { ...run, marks: withTagStack(run.marks, [...new Set(tagStack(run.marks).map(id => {
      const label = tagNameOf(id), current = label && loose.get(tagKey(label));
      return current ? namedTagId(current.cat, current.name) : id;
    }))]) };
  }
  function rekey(run: Run): Run {
    const id = run.atom === "broll" && shots.get(run.id);
    return id ? { ...run, id } : run;
  }
  return { ...saved, narration: narration.map(rekey), visual: visual.map(rekey) };
}
