import type { SavedBeatRecords } from "../../../application/collaboration/offline-clashes.ts";
import { normalizeTagName, registryKey } from "../../../core/document/tags.ts";
import type { DocumentShape, DocumentShot, DocumentTag } from "../../../core/document/validated.ts";
import { mentionedTagKeys } from "../../../core/production/separate-places.ts";
import type { Run } from "../../../core/text/runs.ts";

export type SavedCells = { readonly narration: readonly Run[]; readonly visual: readonly Run[] };
type KeyedTag = DocumentTag & { id: string };

export const tagKey = (tag: { readonly cat: string; readonly name: string }) => registryKey(tag.cat, tag.name);

export function nativeSavedRecords(document: DocumentShape): (beat: SavedCells) => SavedBeatRecords | null {
  const byKey = new Map(document.productionTags.flatMap(tag => tag?.id ? [[tagKey(tag), tag as KeyedTag] as const] : []));
  const byId = new Map([...byKey.values()].map(tag => [tag.id, tag]));
  const shotsById = new Map(document.brollShots.map(shot => [shot.id, shot]));
  const idsByName = new Map<string, string[]>();
  for (const shot of document.brollShots) {
    const name = normalizeTagName(shot.name), ids = idsByName.get(name);
    if (ids) ids.push(shot.id); else idsByName.set(name, [shot.id]);
  }
  return ({ narration, visual }) => {
    const runs = [...narration, ...visual], shots = new Map<string, DocumentShot>(), tags = new Map<string, KeyedTag>();
    const people = new Set<string>(), named = new Set<string>();
    const add = (tag: KeyedTag | undefined) => { if (tag) tags.set(tag.id, tag); };
    for (const run of runs) {
      if (run.atom === "who") named.add(normalizeTagName(run.name));
      const shot = run.atom === "broll" ? shotsById.get(run.id) : undefined;
      if (!shot) continue;
      shots.set(shot.id, shot);
      if (shot.owner) people.add(shot.owner);
      if (shot.location) add(byKey.get(registryKey("location", shot.location)));
      for (const prop of shot.props ?? []) add(prop?.id ? byId.get(prop.id) : undefined);
    }
    for (const key of mentionedTagKeys([narration, visual])) add(byKey.get(key));
    for (const tag of tags.values()) {
      if (tag.owner) people.add(tag.owner);
      for (const edit of tag.unmergedEdits ?? []) if (edit.field === "owner") people.add(edit.value);
    }
    const owners = document.people.filter(person => people.has(person.id) || named.has(normalizeTagName(person.name)));
    if (!shots.size && !tags.size && !owners.length) return null;
    return { people: owners.map(({ id, name }) => ({ id, name })), tags: [...tags.values()],
      shots: [...shots.values()].map(shot => ({ shot, namesakes: idsByName.get(normalizeTagName(shot.name)) ?? [] })) };
  };
}
