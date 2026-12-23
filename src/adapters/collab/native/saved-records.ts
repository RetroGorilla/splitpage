import * as Y from "yjs";
import type { SavedBeatRecords } from "../../../application/collaboration/offline-clashes.ts";
import { newBrollShot } from "../../../core/document/broll.ts";
import type { BrollProp } from "../../../core/document/broll.ts";
import { normalizeTagName } from "../../../core/document/tags.ts";
import type { DocumentTag } from "../../../core/document/validated.ts";
import { mentionedTagKeys } from "../../../core/production/separate-places.ts";
import { namedTagId, tagNameOf, tagStack, withTagStack } from "../../../core/text/runs.ts";
import type { Run } from "../../../core/text/runs.ts";
import { tagKey } from "./beat-records.ts";
import type { SavedCells } from "./beat-records.ts";
import { nativeRecordId } from "./record-values.ts";
import { append, appendShot, appendTag, nativeMergedTagId, planFields, slots, stored } from "./registry-commands.ts";
import type { NativeEditingScript } from "./script.ts";
import { prepareNativeShotProps } from "./shot-prop-commands.ts";
import { NATIVE_SHOT_PROPS, newNativeShotProps } from "./shot-props.ts";
import { NATIVE_TAG_FIELDS, nativeTagAlternativesKey, nativeTagCounter, nativeTagCounterKey, nativeTagFields, storedNativeTagAlternatives } from "./tag-fields.ts";
import { mintNativeId, mintNativeTagId, encodeNativeValue, nativeFieldKey, sameNativeValue } from "./values.ts";
import { nativeRankBetween } from "./rank.ts";

type Write = () => void;
type Collection = "people" | "tags" | "shots";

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
    const last = lastRanks.get(collection) ?? slots(roots[collection], true)?.at(-1)?.rank ?? null;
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

  const relabelled = new Map<string, DocumentTag>(), tags = new Map<string, string>();
  function bringTag(tag: DocumentTag | undefined): void {
    if (!tag?.id || tags.has(tag.id)) return;
    const { id, cat, name } = tag, key = tagKey(tag);
    const shown = document.productionTags.find(item => item && tagKey(item) === key);
    if (shown?.id && isLive("tags", shown.id)) { tags.set(id, shown.id); return; }
    const moved = nativeMergedTagId(script, id), current = moved && document.productionTags.find(item => item?.id === moved);
    if (moved && current) {
      tags.set(id, moved);
      relabelled.set(key, current);
      return;
    }
    const values = Object.fromEntries(nativeTagFields.map(field =>
      [field, field === "owner" ? ownerOf(tag.owner) : tag[field] ?? NATIVE_TAG_FIELDS[field]]));
    const edits = (tag.unmergedEdits ?? []).map(edit => edit.field === "owner" ? { ...edit, value: ownerOf(edit.value) } : edit);
    const record = removedRecord("tags", id);
    if (!record) {
      if (!edits.length && nativeTagFields.every(field => values[field] === NATIVE_TAG_FIELDS[field])) return;
      const fresh = mintNativeTagId(doc, tags.size);
      if (roots.tags.has(fresh)) throw new Error("Shared record already exists");
      appendTag(script, writes, fresh, { cat, name, ...values }, nextRank("tags"));
      for (const field of nativeTagFields) {
        const list = edits.flatMap(edit => edit.field === field ? [edit.value] : []);
        if (list.length) writes.push(() => { roots.tags.get(fresh)?.set(nativeTagAlternativesKey(field), list); });
      }
      tags.set(id, fresh);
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
    tags.set(id, id);
  }

  const pointed = mentionedTagKeys([saved.narration, saved.visual]);
  for (const tag of records.tags) if (pointed.has(tagKey(tag))) bringTag(tag);
  for (const run of [...saved.narration, ...saved.visual]) {
    if (run.atom === "who") ownerOf(records.people.find(({ name }) => normalizeTagName(name) === normalizeTagName(run.name))?.id);
  }

  const shots = new Map<string, string>(), prefix = mintNativeId(doc, "bs");
  for (const [index, { shot: { id, props = [], ...rest }, namesakes }] of records.shots.entries()) {
    if (isLive("shots", id)) continue;
    const source = claims.get(id)?.source, name = normalizeTagName(rest.name);
    const current = document.brollShots.find(shot => isLive("shots", shot.id) && (!!source && claims.get(shot.id)?.source === source ||
      !namesakes.includes(shot.id) && normalizeTagName(shot.name) === name));
    if (current) { shots.set(id, current.id); continue; }
    const placed = tagKey({ cat: "location", name: rest.location ?? "" });
    for (const tag of records.tags) if (tagKey(tag) === placed || props.some(prop => prop?.id === tag.id)) bringTag(tag);
    const wanted: BrollProp[] = props.flatMap(prop => prop?.name ? [{ id: tags.get(prop.id ?? "") ?? prop.id ?? "", name: prop.name }] : []);
    const place = relabelled.get(placed)?.name ?? rest.location ?? "";
    const fields: Record<string, unknown> = { ...newBrollShot(id, rest), owner: ownerOf(rest.owner), location: place };
    delete fields.id;
    delete fields.props;
    const record = removedRecord("shots", id);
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

  function relabel(run: Run): Run {
    if (run.atom === "broll") {
      const id = shots.get(run.id);
      return id ? { ...run, id } : run;
    }
    if (run.atom || !run.marks.tag) return run;
    return { ...run, marks: withTagStack(run.marks, [...new Set(tagStack(run.marks).map(id => {
      const label = tagNameOf(id), current = label && relabelled.get(tagKey(label));
      return current ? namedTagId(current.cat, current.name) : id;
    }))]) };
  }
  return { ...saved, narration: saved.narration.map(relabel), visual: saved.visual.map(relabel) };
}
