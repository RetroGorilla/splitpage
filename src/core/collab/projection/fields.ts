function bag(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function list(value: unknown): Record<string, unknown>[] { return Array.isArray(value) ? Array.from(value, bag) : []; }
export function sharedProjectionExtra(fields: Readonly<Record<string, unknown>>): Record<string, unknown> {
  try { return typeof fields.extra === "string" ? bag(JSON.parse(fields.extra) as unknown) : {}; } catch { return {}; }
}
function plain(fields: Readonly<Record<string, unknown>>, excluded: readonly string[] = []): Record<string, unknown> {
  const out = sharedProjectionExtra(fields);
  for (const key of Object.keys(fields).filter(key => !["rank", "extra", ...excluded].includes(key)).sort()) Object.defineProperty(out, key, { value: fields[key], enumerable: true, configurable: true, writable: true });
  return out;
}
export function projectSharedGallerySlots(gallery: readonly { readonly fields: Readonly<Record<string, unknown>> }[]): Record<string, unknown>[] {
  return gallery.map(slot => {
    const value = { ...sharedProjectionExtra(slot.fields), ...bag(slot.fields.picture) };
    const links = list(slot.fields.links).map(link => plain(bag(link.fields)));
    if (links.length) value.links = links;
    return value;
  });
}
export function projectSharedGalleryFields(fields: Readonly<Record<string, unknown>>, slots: readonly Readonly<Record<string, unknown>>[]): Record<string, unknown> {
  const out = { ...fields };
  const first = slots[0];
  if (first) for (const [source, target] of [["imageRef", "imageRef"], ["name", "imageName"], ["annotation", "imageAnnotation"], ["links", "imageLinks"]]) {
    if (source && target && Object.hasOwn(first, source)) out[target] = first[source];
  }
  if (slots.length > 1) out.moreImages = slots.slice(1);
  return out;
}
