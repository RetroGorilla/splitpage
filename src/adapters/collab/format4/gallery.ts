import type { Format4Map } from "../native/format4-runtime.ts";
import type { Slot } from "../../../core/document/gallery.ts";
export function galleryIndex(fields: Format4Map<unknown>) {
  const keys = new Map<string, Set<string>>();
  function update(key: string, old?: unknown) {
    if (!key.endsWith("/owner")) return;
    if (typeof old === "string") {
      const group = keys.get(old);
      group?.delete(key);
      if (!group?.size) keys.delete(old);
    }
    const owner = fields.get(key);
    if (typeof owner === "string") {
      const group = keys.get(owner) ?? new Set<string>();
      group.add(key);
      keys.set(owner, group);
    }
  }
  for (const key of fields.keys()) update(key);
  fields.observe((e) => {
    for (const [key, change] of e.changes.keys) update(key, change.oldValue);
  });
  return (id: string) => {
    const entries = [];
    for (const owner of keys.get(id) ?? []) {
      const key = owner.slice(0, -6);
      const item = fields.get(key + "/item") as Slot | null | undefined;
      if (item == null) continue;
      const rank = fields.get(key + "/rank");
      entries.push({ key, item, rank: typeof rank === "number" ? rank : 0 });
    }
    return entries.sort((a, b) => a.rank - b.rank || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  };
}
