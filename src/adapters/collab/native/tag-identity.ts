import * as Y from "yjs";
import { registryKey } from "../../../core/document/tags.ts";
import type { DocumentShape, DocumentTag } from "../../../core/document/validated.ts";
import { nativeRecordId } from "./record-values.ts";
import type { NativeEditingScript } from "./script.ts";

export function recordlessTag(script: NativeEditingScript, document: DocumentShape, id: string): DocumentTag | null {
  const record = script.roots.tags.get(id);
  if (record instanceof Y.Map ? record.get("removed") !== true : record !== undefined) return null;
  return document.productionTags.find(tag => tag?.id === id) ?? null;
}

export function followShownTag(script: NativeEditingScript, id: string, cat: string, name: unknown): () => void {
  const key = registryKey(cat, name), document = script.reader.document();
  const shown = document.productionTags.find(tag => tag && registryKey(tag.cat, tag.name) === key)?.id;
  const follows = !!shown && shown !== id && !!recordlessTag(script, document, shown);
  return () => {
    const { tags, tagKeys } = script.roots;
    tagKeys.set(id, key);
    if (!follows) return;
    // why: an open box still holds the id its item was shown with before it had a record
    tagKeys.set(shown, key);
    tags.get(shown)?.set("mergedInto", id);
  };
}

function mergedEntry({ tags, tagKeys }: NativeEditingScript["roots"], id: string): string | undefined {
  const key = tagKeys.get(id);
  return key && [...tagKeys].flatMap(([entry, of]) => of === key && nativeRecordId(tags.get(entry)?.get("mergedInto")) ? [entry] : []).sort()[0];
}

export function nativeMergedTagId(script: NativeEditingScript, id: string): string | null {
  const seen = new Set<string>();
  if (recordlessTag(script, script.reader.document(), id)) return id;
  while (!seen.has(id)) {
    seen.add(id);
    const shown = script.reader.tagGroup(id)?.[0];
    if (shown) return shown;
    const record = script.roots.tags.get(id);
    if (record instanceof Y.Map && record.get("removed") !== true) return id;
    const next = record instanceof Y.Map ? record.get("mergedInto") : mergedEntry(script.roots, id);
    if (!nativeRecordId(next)) return null;
    id = next;
  }
  return null;
}

export function nativeTagIdentity(script: NativeEditingScript) {
  return {
    tagGroup: (id: string) => script.reader.tagGroup(id),
    mergedTagId: (id: string) => nativeMergedTagId(script, id)
  };
}
