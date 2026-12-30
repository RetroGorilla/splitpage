import { MAX_LINKS, MAX_MORE, galleryAtAddLimit, galleryLinkCount, rowSlots } from "../../../core/document/gallery.ts";

export type NativeFieldTarget = {
  readonly kind: "beat" | "heading";
  readonly id: string;
  readonly field: string;
} | {
  readonly kind: "editor-beat";
  readonly id: string;
  readonly field: "status" | "lengthSeconds" | "beatArchived";
} | { readonly kind: "gallery"; readonly id: string };

export function growsPastGalleryLimit(before: unknown, after: unknown): boolean {
  const previous = rowSlots(before), next = rowSlots(after);
  const extraLinks = (slots: ReturnType<typeof rowSlots>) =>
    slots.reduce((extra, slot) => extra + Math.max(0, galleryLinkCount(slot) - MAX_LINKS), 0);
  if (next.length > Math.max(MAX_MORE + 1, previous.length) || extraLinks(next) > extraLinks(previous)) return true;
  if (!galleryAtAddLimit(previous)) return false;
  const pictures = (slots: ReturnType<typeof rowSlots>) => slots.filter(slot => slot.ref).length;
  const links = (slots: ReturnType<typeof rowSlots>) => slots.reduce((total, slot) => total + slot.links.length, 0);
  return next.length > previous.length || pictures(next) > pictures(previous) || links(next) > links(previous);
}
