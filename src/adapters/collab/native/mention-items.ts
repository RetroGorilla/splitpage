import * as Y from "yjs";
import { isTagPlaceName, registryKey, sameTagPlaceStem, tagCategoryId, tagRepeatName } from "../../../core/document/tags.ts";
import type { DocumentShape } from "../../../core/document/validated.ts";
import { isPlaceCategory } from "../../../core/production/places.ts";
import { archivedTagKeys, mentionedTagKeys } from "../../../core/production/separate-places.ts";
import { tagIds, tagNameOf } from "../../../core/text/runs.ts";
import type { Run } from "../../../core/text/runs.ts";
import { refuseRecord } from "./record-values.ts";
import type { NativeRecordOutcome } from "./record-values.ts";
import { namedTag, planCreatedTagFields, slots, tagAppender, trimmed } from "./registry-commands.ts";
import type { NativeEditingScript } from "./script.ts";
import { NATIVE_TAG_COPIED, NATIVE_TAG_FIELDS } from "./tag-fields.ts";

type Refused = Extract<NativeRecordOutcome, { kind: "refused" }>;
type Write = () => void;

export interface NativeMentionPlace {
  readonly row: string;
  readonly visual: boolean;
  readonly offset: number;
  readonly text: Y.Text;
  readonly index: number;
}

// why: two people labelling the same words must name one item, so its key comes from the first letter's own id; two
// copies of a saved file hold different ids, so there the letter's position names it
function placeSeed(solo: boolean, { row, visual, offset, text, index }: NativeMentionPlace, turn: number): string {
  const letter = solo ? null : Y.createRelativePositionFromTypeIndex(text, index).item;
  return JSON.stringify([letter ? [letter.client, letter.clock] : [row, visual, offset], turn]);
}

// why: an effect is done once per beat, so each repeat has its own item from the start; while two people work at
// once, no change to one can then show on another
export function nativeMentionNames(script: NativeEditingScript, cat: string, name: string, places: readonly NativeMentionPlace[]): readonly string[] {
  if (!isPlaceCategory(cat)) return places.map(() => name);
  const document = script.reader.document(), solo = "strandCells" in script && !!script.standalone;
  const taken = mentionedTagKeys(script.reader.rows().flatMap(row => [row.visual, row.narration]));
  for (const key of archivedTagKeys(document)) taken.add(key);
  const prior = namedTag(document, cat, name)?.name ?? name;
  const stored = new Set(solo ? document.productionTags.flatMap(tag => tag ? [registryKey(tag.cat, tag.name)] : []) : []);
  return places.map(place => {
    let next = name;
    for (let turn = 0; taken.has(registryKey(cat, next)) || next !== name && stored.has(registryKey(cat, next)); turn++) {
      next = tagRepeatName(cat, prior, placeSeed(solo, place, turn));
    }
    taken.add(registryKey(cat, next));
    return next;
  });
}

// why: words that already carry the effect are the same mention, so labelling them again must not start another item
export function nativeHeldMention(runs: readonly Run[], cat: string, name: string): string | undefined {
  if (!isPlaceCategory(cat)) return undefined;
  const key = registryKey(cat, name);
  return tagIds(runs).map(tagNameOf).find(tag => tag?.cat === cat &&
    (registryKey(cat, tag.name) === key || isTagPlaceName(tag.name) && sameTagPlaceStem(tag.name, name)))?.name;
}

function planItem(script: NativeEditingScript, document: DocumentShape, add: ReturnType<typeof tagAppender>, writes: Write[],
  cat: string, name: string, like: string): Refused | null {
  const prior = namedTag(document, cat, name), existing = prior?.id ? script.roots.tags.get(prior.id) : undefined;
  if (existing !== undefined) {
    if (!(existing instanceof Y.Map)) return refuseRecord("stored");
    if (existing.get("removed") !== true) return null;
  }
  const source = like === name ? undefined : namedTag(document, cat, like);
  const id = add({ ...NATIVE_TAG_FIELDS, cat, name });
  if (typeof id !== "string") return id;
  if (!source) return null;
  planCreatedTagFields(writes, script.roots.tags, id, { owner: source.owner ?? "", notes: source.notes ?? "", ...(source.path ? { path: source.path } : {}) });
  // why: both writers copy these details, so a detail nobody changed must not read as a value they disagree on
  writes.push(() => { script.roots.tags.get(id)?.set(NATIVE_TAG_COPIED, true); });
  return null;
}

export function planNativeProductionTags(script: NativeEditingScript, cat: string, names: readonly string[], like: string):
  ReadonlyMap<string, Write> | Refused {
  const order = slots(script.roots.tags), document = script.reader.document(), plans = new Map<string, Write>();
  if (!tagCategoryId(cat)) return refuseRecord("value");
  if (!order) return refuseRecord("stored");
  const writes: Write[] = [], add = tagAppender(script, writes, order.at(-1)?.rank ?? null);
  for (const name of new Set(names)) {
    if (!trimmed(name, 80)) return refuseRecord("value");
    const from = writes.length, refused = planItem(script, document, add, writes, cat, name, like);
    if (refused) return refused;
    const own = writes.slice(from);
    if (own.length) plans.set(name, () => { for (const write of own) write(); });
  }
  return plans;
}
