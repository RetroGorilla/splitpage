import { videoLinkKey } from "../../core/document/gallery.ts";
import type { BrowserClipScope } from "../../application/media/video-files.ts";
import type { VideoLink } from "../../core/document/gallery.ts";

interface BrowserClip {
  readonly file: File;
  readonly key: string;
  readonly docId: string | undefined;
  readonly scope: BrowserClipScope;
  readonly duration: number | undefined;
}

function sameFile(a: BrowserClip, b: BrowserClip): boolean {
  return a.file === b.file || (a.scope.posterSha === b.scope.posterSha && a.file.lastModified === b.file.lastModified);
}

export function createBrowserClips() {
  let clips: BrowserClip[] = [];
  return {
    add(file: File, link: VideoLink, docId: string | undefined, scope: BrowserClipScope): void {
      const key = videoLinkKey(link);
      clips = clips.filter(c => c.key !== key || c.docId !== docId || c.scope.rowId !== scope.rowId ||
        c.scope.posterSha !== scope.posterSha);
      clips.push({ file, key, docId, scope, duration: link.duration });
    },
    // why: a name and size do not identify a file. A first frame follows its clip between beats; without a match, or
    // when two files share one, only the beat a file was dropped on may play it.
    find(link: VideoLink, docId: string | undefined, scope: BrowserClipScope): File | null {
      const key = videoLinkKey(link);
      const named = clips.filter(c => c.key === key);
      const own = (c: BrowserClip) => c.docId === docId && c.scope.rowId === scope.rowId;
      const framed = named.filter(c => scope.posterSha && c.scope.posterSha === scope.posterSha &&
        (!c.duration || !link.duration || c.duration === link.duration));
      const first = framed[0];
      if (!first) return named.filter(own).pop()?.file ?? null;
      const best = framed.filter(own).pop() ?? (framed.every(c => sameFile(c, first)) ? framed.at(-1) : undefined);
      return best?.file ?? null;
    },
    clear(): void { clips = []; }
  };
}
