import type { VideoLink } from "../../core/document/gallery.ts";
import { isOtherFileLink, videoLinkLabel } from "../../core/document/gallery.ts";
import { safeHref } from "../../core/document/text-policy.ts";

export type RowMedia = { readonly picture: string } | { readonly link: VideoLink };

const linkLabel = (href: string) => videoLinkLabel({ href }).replace(/([[\]()])/g, "\\$1");

export function videoLineMarkdown(l: VideoLink): string {
  const address = l.href?.replace(/\s/g, encodeURIComponent).replace(/\](?=\()/g, "%5D");
  const line = address
    ? "▶ [" + linkLabel(address) + "](" + address + ")"
    : "▶ " + (l.name || "").replace(/([\\`*_[\]<>])/g, "\\$1") + (isOtherFileLink(l) ? " _(file)_" : " _(video file)_");
  // why: the reader's media pattern stops at any character "." does not match, so the line holds none.
  return line.replace(/(?!.)\s/g, " ");
}

const FIRST_PICTURE_RE = /^!\[visual for beat [^\]\\]*\]\(data:[^)\s]+\)(?:<br>|$)/;
const MORE_PICTURE_RE = /^!\[visual \d+ for beat [^\]\\]*\]\((data:image\/[^)\s]+)\)(?:<br>|$)/;
const LINK_LINE_RE = /^▶ \[((?:\\.|(?!<br>)[^\]\\])*)\]\((https?:\/\/(?:(?!<br>|\]\()\S)+?)\)(?:<br>|$)/i;
const FILE_LINE_RE = /^▶ ((?:\\.|[^\\<])+) _\((video )?file\)_(?:<br>|$)/;
export const MEDIA_END_MARK = "<!-- -->";
// why: in the same table from an earlier version such a line is typed words, so a file has to say it lists media.
export const MEDIA_LINES_MARK = "<!-- media lines -->";
export const MEDIA_LINES_META_RE = /^_.*<!-- media lines -->/;

function mediaAt(cell: string): { readonly item: RowMedia; readonly length: number } | null {
  const picture = MORE_PICTURE_RE.exec(cell);
  if (picture) return { item: { picture: picture[1] as string }, length: picture[0].length };
  const link = LINK_LINE_RE.exec(cell);
  if (link) {
    const href = link[2] as string;
    // why: the line comes back as a video tile, which has no place for a label someone wrote by hand.
    return safeHref(href) && link[1] === linkLabel(href) ? { item: { link: { href, poster: true } }, length: link[0].length } : null;
  }
  const file = FILE_LINE_RE.exec(cell);
  if (!file) return null;
  const name = (file[1] as string).replace(/\\([\\`*_[\]<>])/g, "$1");
  return { item: { link: file[2] ? { name, poster: true } : { name } }, length: file[0].length };
}

export function takeRowMedia(cell: string): { readonly visualText: string; readonly media: RowMedia[] } {
  const first = FIRST_PICTURE_RE.exec(cell)?.[0] ?? "";
  let rest = cell.slice(first.length);
  const media: RowMedia[] = [];
  for (let next = mediaAt(rest); next; next = mediaAt(rest)) {
    media.push(next.item);
    rest = rest.slice(next.length);
  }
  if (rest.startsWith(MEDIA_END_MARK)) rest = rest.slice(MEDIA_END_MARK.length);
  return { visualText: first + rest, media };
}
