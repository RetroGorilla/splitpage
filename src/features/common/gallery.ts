import type { Slot, VideoLink } from "../../core/document/gallery.ts";
import type { SharedMediaLink } from "../../../shared/shared-media.d.ts";
import { bundledNameProblem } from "../../../shared/video-path.ts";

export function slotPoster(slot: Pick<Slot, "links">): VideoLink | null {
  return slot.links.filter(function (l) { return l.poster; })[0] || null;
}

export function localFileLabel(link: VideoLink): string {
  return (link.name ?? "") + (link.size === undefined ? "" : " · " + link.size.toLocaleString() + " bytes");
}

export function sharedMediaLink(link: VideoLink): SharedMediaLink | null {
  const { name, size } = link;
  return !link.href && typeof name === "string" && bundledNameProblem(name) === null &&
    (size === undefined || Number.isSafeInteger(size) && size >= 0)
    ? { name, ...(size !== undefined && { size }) } : null;
}

export const LOCAL_FILE_BROWSER_GUIDANCE = " — local file. Open in Splitpage Desktop or add a web link.";
