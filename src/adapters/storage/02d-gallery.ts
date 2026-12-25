import { isOtherFileLink } from "../../core/document/gallery.ts";

import type { VideoLink } from "../../core/document/gallery.ts";

export function videoLinkText(l: VideoLink) {
  return l.href ? l.href : l.name + (isOtherFileLink(l) ? " (file)" : " (video file)");
}
